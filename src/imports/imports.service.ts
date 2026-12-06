import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import { MoreThan, type DataSource } from 'typeorm';
import { ImportErrorEntity } from '../database/entities/import-error.entity.js';
import { ImportEntity } from '../database/entities/import.entity.js';
import { importReadyChannel } from '../queue/import-ready-channel.js';
import { formatCsvRecord } from './csv/csv-writer.js';
import { readImportPerformanceOptions } from './import-performance-options.js';
import { ImportStorageService } from './import-storage.service.js';
import {
  toImportError,
  toImportSummary,
  type ImportErrorPage,
  type ImportErrorQuery,
  type ImportHistoryPage,
  type ImportHistoryQuery,
  type ImportSummary,
} from './imports.dto.js';

const reportChunkBytes = 64 * 1024;
const reportHeader = [
  'Source Line',
  'Logical Record',
  'category',
  'Reason Codes',
  'Descriptions',
];

@Injectable()
export class ImportsService {
  private readonly logger = new Logger(ImportsService.name);
  private readonly reportPageSize = readImportPerformanceOptions(process.env)
    .reportPageSize;

  constructor(
    private readonly storage: ImportStorageService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  async list({
    cursor,
    limit,
  }: ImportHistoryQuery): Promise<ImportHistoryPage> {
    const imports = this.dataSource.getRepository(ImportEntity);
    const query = imports
      .createQueryBuilder('entry')
      .orderBy('entry.uploadedAt', 'DESC')
      .addOrderBy('entry.id', 'DESC')
      .take(limit + 1);

    if (cursor) {
      const anchor = query
        .subQuery()
        .select(['anchor.uploadedAt', 'anchor.id'])
        .from(ImportEntity, 'anchor')
        .where({ id: cursor })
        .getQuery();
      query.where(`(entry.uploadedAt, entry.id) <= ${anchor}`).take(limit + 2);
    }

    const rows = await query.getMany();
    if (cursor && rows.shift()?.id !== cursor) {
      throw new BadRequestException({
        errorCode: 'INVALID_IMPORT_CURSOR',
        message: 'The import at the pagination cursor could not be found.',
      });
    }
    const items = rows.slice(0, limit).map(toImportSummary);
    return {
      items,
      nextCursor: rows.length > limit ? items[limit - 1].id : null,
    };
  }

  async getSummary(id: string): Promise<ImportSummary> {
    const entry = await this.dataSource
      .getRepository(ImportEntity)
      .findOneBy({ id });
    if (!entry) throw importNotFound();
    return toImportSummary(entry);
  }

  async listErrors(
    importId: string,
    query: ImportErrorQuery,
  ): Promise<ImportErrorPage> {
    if (
      !(await this.dataSource
        .getRepository(ImportEntity)
        .existsBy({ id: importId }))
    ) {
      throw importNotFound();
    }
    return this.readErrorPage(importId, query);
  }

  async openErrorReport(importId: string): Promise<Readable> {
    const entry = await this.dataSource.getRepository(ImportEntity).findOne({
      select: { status: true },
      where: { id: importId },
    });
    if (!entry) throw importNotFound();
    if (entry.status === 'pending' || entry.status === 'processing') {
      throw new ConflictException({
        errorCode: 'IMPORT_ERROR_REPORT_NOT_READY',
        message:
          'The error report is available when the import reaches a terminal state.',
      });
    }

    return Readable.from(this.errorReportChunks(importId), {
      objectMode: false,
    });
  }

  private async readErrorPage(
    importId: string,
    { limit, cursor }: ImportErrorQuery,
  ): Promise<ImportErrorPage> {
    const rows = await this.dataSource.getRepository(ImportErrorEntity).find({
      select: {
        recordNumber: true,
        lineNumber: true,
        category: true,
        reasonCodes: true,
      },
      where: {
        importId,
        ...(cursor === undefined ? {} : { recordNumber: MoreThan(cursor) }),
      },
      order: { recordNumber: 'ASC' },
      take: limit + 1,
    });
    const items = rows.slice(0, limit).map(toImportError);
    return {
      items,
      nextCursor: rows.length > limit ? items[limit - 1].recordNumber : null,
    };
  }

  private async *errorReportChunks(importId: string): AsyncGenerator<string> {
    yield formatCsvRecord(reportHeader);
    let cursor: number | undefined;
    while (true) {
      const page = await this.readErrorPage(importId, {
        limit: this.reportPageSize,
        cursor,
      });
      let chunk = '';
      let bytes = 0;

      for (const item of page.items) {
        const row = formatCsvRecord([
          item.lineNumber,
          item.recordNumber,
          item.category,
          item.reasons.map(({ code }) => code).join(', '),
          item.reasons.map(({ message }) => message).join(', '),
        ]);
        const rowBytes = Buffer.byteLength(row);
        if (bytes + rowBytes > reportChunkBytes && chunk) {
          yield chunk;
          chunk = '';
          bytes = 0;
        }
        chunk += row;
        bytes += rowBytes;
      }
      if (chunk) yield chunk;
      if (page.nextCursor === null) return;
      cursor = page.nextCursor;
    }
  }

  async acceptUpload(
    request: IncomingMessage,
    signal: AbortSignal,
  ): Promise<{ id: string }> {
    const file = await this.storage.save(request, signal);
    let readyToCommit = false;

    try {
      signal.throwIfAborted();
      await this.dataSource.transaction(async (manager) => {
        await manager.insert(ImportEntity, {
          ...file,
          fileSizeBytes: String(file.fileSizeBytes),
          status: 'pending',
          queuedAt: null,
        });
        signal.throwIfAborted();
        readyToCommit = true;
      });
    } catch {
      if (!readyToCommit) {
        await this.storage.remove(file.storageKey);
        signal.throwIfAborted();
      }

      const errorCode = readyToCommit
        ? 'IMPORT_COMMIT_UNKNOWN'
        : 'IMPORT_REGISTRATION_FAILED';
      this.logger.error(`${errorCode} ${file.id}`);
      throw new InternalServerErrorException({
        errorCode,
        message: 'The import record could not be verified.',
      });
    }

    void this.dataSource
      .query('SELECT pg_notify($1, $2)', [importReadyChannel, ''])
      .catch(() => this.logger.warn('IMPORT_QUEUE_WAKE_FAILED'));
    return { id: file.id };
  }
}

function importNotFound(): NotFoundException {
  return new NotFoundException({
    errorCode: 'IMPORT_NOT_FOUND',
    message: 'Import not found.',
  });
}
