import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import type { ImportErrorEntity } from '../database/entities/import-error.entity.js';
import type { ImportEntity } from '../database/entities/import.entity.js';
import { describeImportErrorReason } from './import-error-reasons.js';
import { MAX_IMPORT_RECORDS } from './import-limits.js';
import {
  importIdSchema,
  type ImportRowError,
  type ImportSummary,
} from './imports.contract.js';

export type {
  ImportErrorPage,
  ImportHistoryPage,
  ImportSummary,
} from './imports.contract.js';

const pageLimit = z
  .string()
  .regex(/^[1-9][0-9]{0,2}$/)
  .transform(Number)
  .pipe(z.int().min(1).max(100))
  .default(20);
const historyQuery = z.strictObject({
  cursor: importIdSchema.optional(),
  limit: pageLimit,
});
const errorQuery = z.strictObject({
  cursor: z
    .string()
    .regex(/^[1-9][0-9]{0,6}$/)
    .transform(Number)
    .pipe(
      z
        .int()
        .min(2)
        .max(MAX_IMPORT_RECORDS + 1),
    )
    .optional(),
  limit: pageLimit,
});

export type ImportHistoryQuery = z.output<typeof historyQuery>;
export type ImportErrorQuery = z.output<typeof errorQuery>;

export function parseImportHistoryQuery(value: unknown): ImportHistoryQuery {
  const result = historyQuery.safeParse(value);
  if (!result.success) {
    throw new BadRequestException({
      errorCode: 'INVALID_IMPORTS_QUERY',
      message:
        'Only limit and cursor are supported. Limit must be 1–100 and cursor must be an import UUID.',
    });
  }
  return result.data;
}

export function parseImportId(value: string): string {
  const result = importIdSchema.safeParse(value);
  if (!result.success) {
    throw new BadRequestException({
      errorCode: 'INVALID_IMPORT_ID',
      message: 'The import ID must be a valid UUID.',
    });
  }
  return result.data;
}

export function parseImportErrorQuery(value: unknown): ImportErrorQuery {
  const result = errorQuery.safeParse(value);
  if (!result.success) {
    throw new BadRequestException({
      errorCode: 'INVALID_IMPORT_ERRORS_QUERY',
      message:
        'Only limit and cursor are supported. Limit must be 1–100 and cursor must be between 2 and 1,000,001.',
    });
  }
  return result.data;
}

export function toImportSummary(entry: ImportEntity): ImportSummary {
  const failureCode =
    entry.failureCode && /^[A-Z][A-Z0-9_]{0,63}$/.test(entry.failureCode)
      ? entry.failureCode
      : null;
  return {
    id: entry.id,
    fileName: entry.fileName,
    uploadedAt: entry.uploadedAt.toISOString(),
    startedAt: entry.startedAt?.toISOString() ?? null,
    finishedAt: entry.finishedAt?.toISOString() ?? null,
    status: entry.status,
    totalRecords: entry.totalRecords,
    processedRecords: entry.processedRecords,
    successfulRecords: entry.successfulRecords,
    invalidRecords: entry.invalidRecords,
    duplicateRecords: entry.duplicateRecords,
    failureCode,
    failureLineNumber: entry.failureLineNumber,
  };
}

export function toImportError(
  entry: Pick<
    ImportErrorEntity,
    'recordNumber' | 'lineNumber' | 'category' | 'reasonCodes'
  >,
): ImportRowError {
  return {
    recordNumber: entry.recordNumber,
    lineNumber: entry.lineNumber,
    category: entry.category,
    reasons: entry.reasonCodes.map(describeImportErrorReason),
  };
}
