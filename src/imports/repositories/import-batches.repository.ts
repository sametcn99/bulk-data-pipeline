import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { PoolClient } from 'pg';
import type { DataSource } from 'typeorm';
import { WORKER_DATA_SOURCE } from '../../database/data-source.js';
import { ImportErrorEntity } from '../../database/entities/import-error.entity.js';
import {
  ImportEntity,
  type ImportResumeState,
} from '../../database/entities/import.entity.js';
import type { CsvFields, CsvRow } from '../csv/csv-reader.js';
import {
  validateCustomer,
  type CustomerValidationResult,
} from '../csv/validate-customer.js';
import { NATIONAL_ID_DUPLICATE } from '../import-error-reasons.js';
import { readImportPerformanceOptions } from '../import-performance-options.js';
import { BatchProfile } from './batch-profile.js';
import {
  prepareCustomerStaging,
  prepareCustomerWrite,
} from './customer-bulk-write.js';

interface ImportBatch {
  importId: string;
  attempt: number;
  expectedLastRecordNumber: number;
  rows: readonly CsvRow[];
  resumeState?: ImportResumeState;
}

@Injectable()
export class ImportBatchesRepository {
  private readonly logger = new Logger(ImportBatchesRepository.name);
  private readonly options = readImportPerformanceOptions(process.env);
  private readonly profiles = new Map<string, BatchProfile>();

  reportProfile(importId: string, attempt: number): void {
    const key = `${importId}:${attempt}`;
    const profile = this.profiles.get(key);
    if (!profile) return;
    this.profiles.delete(key);
    this.logger.log(
      `IMPORT_BATCH_PROFILE ${JSON.stringify({ importId, attempt, phases: profile })}`,
    );
  }

  constructor(
    @InjectDataSource(WORKER_DATA_SOURCE)
    private readonly dataSource: DataSource,
  ) {}

  async writeBatch({
    importId,
    attempt,
    expectedLastRecordNumber,
    rows,
    resumeState,
  }: ImportBatch): Promise<'committed' | 'stale'> {
    if (
      rows.length === 0 ||
      rows.length > this.options.batchSize ||
      rows.some(
        (row, i) => row.recordNumber !== expectedLastRecordNumber + i + 1,
      )
    ) {
      throw new RangeError(
        'The import batch must be consecutive and stay within its size limit.',
      );
    }

    const profileKey = `${importId}:${attempt}`;
    let profile: BatchProfile | undefined;
    if (this.options.profile) {
      profile = this.profiles.get(profileKey) ?? new BatchProfile();
      this.profiles.set(profileKey, profile);
    }
    let started = performance.now();
    const validated = rows.map(validateCustomer);
    const firstCandidates = new Map<
      string,
      Extract<CustomerValidationResult, { kind: 'valid' }>
    >();
    for (const result of validated) {
      if (
        result.kind === 'valid' &&
        !firstCandidates.has(result.customer.nationalId)
      ) {
        firstCandidates.set(result.customer.nationalId, result);
      }
    }

    profile?.record('validation', started);
    started = performance.now();
    const customers = [...firstCandidates.values()].map(
      ({ customer }) => customer,
    );
    customers.sort((a, b) =>
      a.nationalId < b.nationalId ? -1 : Number(a.nationalId > b.nationalId),
    );
    profile?.record('sort', started);

    const runner = this.dataSource.createQueryRunner();
    try {
      started = performance.now();
      const client = (await runner.connect()) as PoolClient;
      profile?.record('connection', started);
      if (this.options.writeMethod === 'copy')
        await prepareCustomerStaging(client);

      started = performance.now();
      const insert = customers.length
        ? prepareCustomerWrite(
            runner,
            client,
            this.options.writeMethod,
            importId,
            customers,
          )
        : undefined;
      profile?.record('sqlBuild', started);

      const transactionStart = performance.now();
      await runner.startTransaction();
      const manager = runner.manager;
      const imports = manager.getRepository(ImportEntity);

      started = performance.now();
      const current = await imports.findOne({
        select: {
          id: true,
          status: true,
          activeAttempt: true,
          lastRecordNumber: true,
          processedRecords: true,
          successfulRecords: true,
          invalidRecords: true,
          duplicateRecords: true,
        },
        where: { id: importId },
        lock: { mode: 'pessimistic_write' },
      });
      profile?.record('lock', started);
      if (
        !current ||
        current.status !== 'processing' ||
        current.activeAttempt < 1 ||
        current.activeAttempt !== attempt ||
        current.lastRecordNumber !== expectedLastRecordNumber
      ) {
        await runner.rollbackTransaction();
        return 'stale';
      }

      started = performance.now();
      const inserted = insert ? await insert() : [];
      const insertedNationalIds = new Set(
        inserted.map(({ national_id }) => national_id),
      );
      if (insert) profile?.record('customerInsert', started);

      const errors: Pick<
        ImportErrorEntity,
        | 'importId'
        | 'lineNumber'
        | 'recordNumber'
        | 'category'
        | 'reasonCodes'
        | 'rejectedRecord'
      >[] = [];
      let invalid = 0;
      for (const [index, result] of validated.entries()) {
        if (result.kind === 'valid') {
          const { nationalId } = result.customer;
          if (
            firstCandidates.get(nationalId) === result &&
            insertedNationalIds.has(nationalId)
          ) {
            continue;
          }
        } else {
          invalid++;
        }

        errors.push({
          importId,
          lineNumber: result.lineNumber,
          recordNumber: result.recordNumber,
          category: result.kind === 'invalid' ? 'invalid' : 'duplicate',
          reasonCodes:
            result.kind === 'invalid'
              ? result.reasonCodes
              : [NATIONAL_ID_DUPLICATE],
          rejectedRecord: rejectedRecord(rows[index]),
        });
      }

      started = performance.now();
      if (errors.length > 0) await manager.insert(ImportErrorEntity, errors);
      await imports.update(importId, {
        processedRecords: current.processedRecords + rows.length,
        successfulRecords: current.successfulRecords + insertedNationalIds.size,
        invalidRecords: current.invalidRecords + invalid,
        duplicateRecords: current.duplicateRecords + errors.length - invalid,
        lastRecordNumber: expectedLastRecordNumber + rows.length,
        resumeState: resumeState ?? null,
      });
      profile?.record('checkpoint', started);

      started = performance.now();
      await runner.commitTransaction();
      profile?.record('commit', started);
      profile?.record('transaction', transactionStart);
      return 'committed';
    } catch (error) {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
      throw error;
    } finally {
      await runner.release();
    }
  }
}

function rejectedRecord(row: CsvRow): CsvFields | string[] {
  const replaceNull = (value: string) => value.replaceAll('\0', '\uFFFD');
  if (row.kind === 'invalid') return row.values.map(replaceNull);
  return Object.fromEntries(
    Object.entries(row.fields).map(([key, value]) => [key, replaceNull(value)]),
  ) as CsvFields;
}
