import { ApiProperty } from '@nestjs/swagger';
import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
} from 'typeorm';
import {
  MAX_IMPORT_FILE_BYTES,
  MAX_IMPORT_RECORDS,
} from '../../imports/import-limits.js';
import type { CsvCheckpoint } from '../../imports/csv/csv-reader.js';
import { csvWhitespace, matchesAscii } from './postgres-checks.js';

const importStatuses = [
  'pending',
  'processing',
  'completed',
  'partially_completed',
  'failed',
] as const;

export type ImportStatus = (typeof importStatuses)[number];
export type ImportResumeState = CsvCheckpoint & { fileIdentity: string };

@Entity('imports')
@Index('imports_history_idx', ['uploadedAt', 'id'])
@Index('imports_unqueued_idx', ['uploadedAt', 'id'], {
  where: `"queued_at" IS NULL AND "status" IN ('pending', 'processing')`,
})
@Index('imports_open_queued_idx', ['id'], {
  where: `"queued_at" IS NOT NULL AND "status" IN ('pending', 'processing')`,
})
@Check(
  'imports_status_check',
  `"status" IN (${importStatuses.map((status) => `'${status}'`).join(', ')})`,
)
@Check(
  'imports_count_balance_check',
  `"processed_records" = "successful_records"::bigint + "invalid_records" + "duplicate_records"`,
)
@Check(
  'imports_progress_values_check',
  `"active_attempt" >= 0 AND "processed_records" BETWEEN 0 AND ${MAX_IMPORT_RECORDS}
    AND "successful_records" >= 0
    AND "invalid_records" >= 0 AND "duplicate_records" >= 0
    AND ("failure_line_number" IS NULL OR "failure_line_number" >= 1)`,
)
@Check(
  'imports_checkpoint_check',
  `"last_record_number" = "processed_records"::bigint + 1
    AND ("total_records" IS NULL OR "total_records" = "processed_records")`,
)
@Check(
  'imports_file_metadata_check',
  `"storage_key" = "id"::text || '.csv'
    AND btrim("file_name", ${csvWhitespace}) <> ''
    AND strpos("file_name", '/') = 0 AND strpos("file_name", chr(92)) = 0
    AND "file_size_bytes" BETWEEN 1 AND ${MAX_IMPORT_FILE_BYTES}`,
)
@Check(
  'imports_times_check',
  `isfinite("uploaded_at")
    AND ("started_at" IS NULL OR (isfinite("started_at") AND "started_at" >= date_trunc('milliseconds', "uploaded_at")))
    AND ("queued_at" IS NULL OR (isfinite("queued_at") AND "queued_at" >= date_trunc('milliseconds', "uploaded_at")))
    AND ("finished_at" IS NULL OR (isfinite("finished_at")
      AND "finished_at" >= COALESCE("started_at", date_trunc('milliseconds', "uploaded_at"))))`,
)
@Check(
  'imports_failure_metadata_check',
  `("failure_code" IS NULL OR ${matchesAscii('failure_code', /^[A-Z][A-Z0-9_]{0,63}$/)})
    AND ("failure_line_number" IS NULL OR "failure_code" IS NOT NULL)`,
)
@Check(
  'imports_workflow_check',
  `("started_at" IS NULL) = ("active_attempt" = 0)
    AND ("finished_at" IS NULL) = ("status" IN ('pending', 'processing'))
    AND ("failure_code" IS NOT NULL) = ("status" = 'failed')
    AND CASE "status"
      WHEN 'pending' THEN "started_at" IS NULL AND "processed_records" = 0 AND "total_records" IS NULL
      WHEN 'processing' THEN "started_at" IS NOT NULL AND "total_records" IS NULL
      WHEN 'completed' THEN "started_at" IS NOT NULL AND "total_records" IS NOT NULL
        AND "successful_records" > 0 AND "successful_records" = "processed_records"
      WHEN 'partially_completed' THEN "started_at" IS NOT NULL AND "total_records" IS NOT NULL
        AND "successful_records" > 0 AND "successful_records" < "processed_records"
      WHEN 'failed' THEN
        ("started_at" IS NOT NULL OR ("processed_records" = 0 AND "total_records" IS NULL))
        AND ("total_records" IS NULL OR "successful_records" = 0)
      ELSE FALSE
    END`,
)
export class ImportEntity {
  @ApiProperty({ format: 'uuid', description: 'Unique ID of the import.' })
  @PrimaryColumn('uuid')
  id!: string;

  @ApiProperty({
    description: 'Name of the uploaded CSV file.',
    example: 'sample-customers.csv',
  })
  @Column('text', { name: 'file_name' })
  fileName!: string;

  @Column('text', { name: 'storage_key', unique: true })
  storageKey!: string;

  @Column('bigint', { name: 'file_size_bytes' })
  fileSizeBytes!: string;

  @ApiProperty({
    enum: [...importStatuses],
    description:
      'pending means waiting, processing means in progress, completed means all records succeeded, partially_completed means some records were rejected, and failed means the import failed.',
    example: 'partially_completed',
  })
  @Column('text', { default: 'pending' })
  status!: ImportStatus;

  @ApiProperty({
    type: 'string',
    format: 'date-time',
    description: 'Time the file was accepted, returned in UTC.',
  })
  @CreateDateColumn({ name: 'uploaded_at', type: 'timestamptz' })
  uploadedAt!: Date;

  @ApiProperty({
    type: 'string',
    format: 'date-time',
    nullable: true,
    description:
      'Time processing started, or null if processing has not started.',
  })
  @Column('timestamptz', { name: 'started_at', nullable: true })
  startedAt!: Date | null;

  @ApiProperty({
    type: 'string',
    format: 'date-time',
    nullable: true,
    description:
      'Time the import reached a terminal state, or null while it is active.',
  })
  @Column('timestamptz', { name: 'finished_at', nullable: true })
  finishedAt!: Date | null;

  @Column('timestamptz', { name: 'queued_at', nullable: true })
  queuedAt!: Date | null;

  @Column('integer', { name: 'active_attempt', default: 0 })
  activeAttempt!: number;

  @Column('integer', { name: 'last_record_number', default: 1 })
  lastRecordNumber!: number;

  @Column('jsonb', { name: 'resume_state', nullable: true, select: false })
  resumeState!: ImportResumeState | null;

  @ApiProperty({
    type: 'integer',
    minimum: 0,
    maximum: MAX_IMPORT_RECORDS,
    nullable: true,
    description:
      'Exact number of data records excluding the header. Null if the file was interrupted before its end or processing is still active.',
  })
  @Column('integer', { name: 'total_records', nullable: true })
  totalRecords!: number | null;

  @ApiProperty({
    type: 'integer',
    minimum: 0,
    maximum: MAX_IMPORT_RECORDS,
    description:
      'Total number of saved, successful, invalid, and duplicate records.',
  })
  @Column('integer', { name: 'processed_records', default: 0 })
  processedRecords!: number;

  @ApiProperty({
    type: 'integer',
    minimum: 0,
    maximum: MAX_IMPORT_RECORDS,
    description: 'Number of records saved as new customers.',
  })
  @Column('integer', { name: 'successful_records', default: 0 })
  successfulRecords!: number;

  @ApiProperty({
    type: 'integer',
    minimum: 0,
    maximum: MAX_IMPORT_RECORDS,
    description:
      'Number of records rejected for column count or field validation errors.',
  })
  @Column('integer', { name: 'invalid_records', default: 0 })
  invalidRecords!: number;

  @ApiProperty({
    type: 'integer',
    minimum: 0,
    maximum: MAX_IMPORT_RECORDS,
    description:
      'Number of records rejected because the National ID was already recorded.',
  })
  @Column('integer', { name: 'duplicate_records', default: 0 })
  duplicateRecords!: number;

  @ApiProperty({
    type: 'string',
    nullable: true,
    pattern: '^[A-Z][A-Z0-9_]{0,63}$',
    description: 'Safe error code when an import-level error occurs.',
  })
  @Column('text', { name: 'failure_code', nullable: true })
  failureCode!: string | null;

  @ApiProperty({
    type: 'integer',
    minimum: 1,
    nullable: true,
    description: 'Source CSV line for an import error, or null when unknown.',
  })
  @Column('integer', { name: 'failure_line_number', nullable: true })
  failureLineNumber!: number | null;
}
