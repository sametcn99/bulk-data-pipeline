import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { z } from 'zod';
import { WORKER_DATA_SOURCE } from '../database/data-source.js';
import {
  ImportEntity,
  type ImportStatus,
  type ImportResumeState,
} from '../database/entities/import.entity.js';
import {
  CsvReadError,
  csvColumns,
  readCsv,
  type CsvRow,
} from '../imports/csv/csv-reader.js';
import { ImportStorageService } from '../imports/import-storage.service.js';
import { MAX_IMPORT_RECORDS } from '../imports/import-limits.js';
import {
  importBatchBytes,
  readImportPerformanceOptions,
} from '../imports/import-performance-options.js';
import { ImportBatchesRepository } from '../imports/repositories/import-batches.repository.js';

const resumeSchema = z.object({
  byteOffset: z.int().positive(),
  nextLineNumber: z.int().positive(),
  columns: z
    .array(z.enum(Object.values(csvColumns)))
    .length(8)
    .refine((columns) => new Set(columns).size === columns.length),
  fileIdentity: z.string().min(1),
});

type ProcessingResult =
  Exclude<ImportStatus, 'pending' | 'processing'> | 'stale' | 'missing';

interface FileFailure {
  code:
    | CsvReadError['code']
    | 'IMPORT_FILE_MISSING'
    | 'IMPORT_FILE_UNREADABLE'
    | 'IMPORT_FILE_CHANGED';
  lineNumber?: number;
}

class ImportFileError extends Error {
  constructor(readonly failure: FileFailure) {
    super(failure.code);
  }
}

@Injectable()
export class ImportProcessorService {
  private readonly batchSize = readImportPerformanceOptions(process.env)
    .batchSize;

  constructor(
    @InjectDataSource(WORKER_DATA_SOURCE)
    private readonly dataSource: DataSource,
    private readonly storage: ImportStorageService,
    private readonly batches: ImportBatchesRepository,
  ) {}

  async process(importId: string, attempt: number): Promise<ProcessingResult> {
    const claim = await this.claim(importId, attempt);
    if (typeof claim === 'string') return claim;

    let position = claim.lastRecordNumber;
    let lastRead = claim.resumeState ? position : 1;
    let lastCheckpoint: ImportResumeState | undefined;
    let firstByte: number | undefined;
    let rows: CsvRow[] = [];

    const commit = async () => {
      if (!lastCheckpoint) return 'stale';
      const metadata = await this.identifyFile(claim.storageKey);
      if (metadata.identity !== lastCheckpoint.fileIdentity) {
        throw new ImportFileError({ code: 'IMPORT_FILE_CHANGED' });
      }
      const result = await this.batches.writeBatch({
        importId,
        attempt,
        expectedLastRecordNumber: position,
        rows,
        resumeState: lastCheckpoint,
      });
      if (result === 'committed') {
        position = rows[rows.length - 1].recordNumber;
        rows = [];
        firstByte = lastCheckpoint.byteOffset;
      }
      return result;
    };

    try {
      for await (const { row, checkpoint, startByte } of this.readRows(claim)) {
        lastRead = row.recordNumber;
        if (lastRead <= position) continue;

        firstByte ??= startByte;
        if (
          rows.length &&
          checkpoint.byteOffset - firstByte > importBatchBytes
        ) {
          if ((await commit()) === 'stale') return 'stale';
        }
        lastCheckpoint = checkpoint;
        rows.push(row);
        if (
          rows.length === this.batchSize ||
          lastRead === MAX_IMPORT_RECORDS + 1
        ) {
          if ((await commit()) === 'stale') return 'stale';
        }
      }

      if (lastRead < position) {
        return this.finish(importId, attempt, position, {
          code: 'IMPORT_FILE_CHANGED',
        });
      }
      if (rows.length && (await commit()) === 'stale') return 'stale';
    } catch (error) {
      if (!(error instanceof ImportFileError)) throw error;
      return this.finish(importId, attempt, position, error.failure);
    } finally {
      this.batches.reportProfile(importId, attempt);
    }

    return this.finish(importId, attempt, position);
  }

  private async claim(
    importId: string,
    attempt: number,
  ): Promise<ImportEntity | ProcessingResult> {
    return this.dataSource.transaction(async (manager) => {
      const imports = manager.getRepository(ImportEntity);
      const entry = await imports
        .createQueryBuilder('entry')
        .addSelect('entry.resumeState')
        .where({ id: importId })
        .setLock('pessimistic_write')
        .getOne();
      if (!entry) return 'missing';
      if (entry.status !== 'pending' && entry.status !== 'processing')
        return entry.status;
      if (attempt <= entry.activeAttempt) return 'stale';

      await imports.update(importId, {
        activeAttempt: attempt,
        status: 'processing',
        startedAt: () => 'COALESCE("started_at", clock_timestamp())',
      });
      return entry;
    });
  }

  private async *readRows({
    id,
    storageKey,
    resumeState,
    lastRecordNumber,
  }: ImportEntity): AsyncGenerator<{
    row: CsvRow;
    checkpoint: ImportResumeState;
    startByte: number;
  }> {
    if (storageKey !== `${id}.csv`) {
      throw new ImportFileError({ code: 'IMPORT_FILE_UNREADABLE' });
    }

    try {
      const { identity: fileIdentity, size } =
        await this.identifyFile(storageKey);
      let resume:
        (ImportResumeState & { lastRecordNumber: number }) | undefined;
      if (resumeState) {
        const parsed = resumeSchema.safeParse(resumeState);
        if (
          !parsed.success ||
          parsed.data.fileIdentity !== fileIdentity ||
          parsed.data.byteOffset > size ||
          parsed.data.nextLineNumber <= lastRecordNumber
        ) {
          throw new ImportFileError({ code: 'IMPORT_FILE_CHANGED' });
        }
        resume = { ...parsed.data, lastRecordNumber };
      }

      let checkpoint!: ImportResumeState;
      let startByte = resume?.byteOffset ?? 0;
      for await (const row of readCsv(
        this.storage.open(storageKey, startByte),
        {
          resume,
          onRecord(byteOffset, nextLineNumber, columns) {
            checkpoint = { byteOffset, nextLineNumber, columns, fileIdentity };
          },
        },
      )) {
        yield { row, checkpoint, startByte };
        startByte = checkpoint.byteOffset;
      }
      if ((await this.identifyFile(storageKey)).identity !== fileIdentity) {
        throw new ImportFileError({ code: 'IMPORT_FILE_CHANGED' });
      }
    } catch (error) {
      if (error instanceof CsvReadError) {
        throw new ImportFileError({
          code: error.code,
          lineNumber: error.lineNumber,
        });
      }
      this.rethrowFileError(error);
    }
  }

  private async identifyFile(storageKey: string) {
    try {
      return await this.storage.identify(storageKey);
    } catch (error) {
      this.rethrowFileError(error);
    }
  }

  private rethrowFileError(error: unknown): never {
    if (error instanceof Error && 'code' in error) {
      if (error.code === 'ENOENT') {
        throw new ImportFileError({ code: 'IMPORT_FILE_MISSING' });
      }
      if (
        ['EACCES', 'EISDIR', 'ELOOP', 'ENOTDIR', 'EPERM'].some(
          (code) => code === error.code,
        )
      ) {
        throw new ImportFileError({ code: 'IMPORT_FILE_UNREADABLE' });
      }
    }
    throw error;
  }

  private async finish(
    importId: string,
    attempt: number,
    position: number,
    fileFailure?: FileFailure,
  ): Promise<ProcessingResult> {
    return this.dataSource.transaction(async (manager) => {
      const imports = manager.getRepository(ImportEntity);
      const entry = await imports.findOne({
        where: { id: importId },
        lock: { mode: 'pessimistic_write' },
      });
      if (
        !entry ||
        entry.status !== 'processing' ||
        entry.activeAttempt !== attempt ||
        entry.lastRecordNumber !== position
      ) {
        return 'stale';
      }

      const failure =
        fileFailure?.code ??
        (entry.processedRecords === 0
          ? 'CSV_EMPTY'
          : entry.successfulRecords === 0
            ? 'CSV_NO_SUCCESSFUL_RECORDS'
            : null);
      let status: 'failed' | 'completed' | 'partially_completed' = 'failed';
      if (failure === null) {
        status =
          entry.successfulRecords === entry.processedRecords
            ? 'completed'
            : 'partially_completed';
      }

      await imports.update(importId, {
        status,
        finishedAt: () => 'clock_timestamp()',
        totalRecords: fileFailure ? null : entry.processedRecords,
        failureCode: failure,
        failureLineNumber: fileFailure?.lineNumber ?? null,
      });
      return status;
    });
  }
}
