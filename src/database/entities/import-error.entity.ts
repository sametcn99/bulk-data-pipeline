import { ApiProperty } from '@nestjs/swagger';
import {
  Check,
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { csvColumns } from '../../imports/csv/csv-reader.js';
import { customerValidationMessages } from '../../imports/csv/validate-customer.js';
import { NATIONAL_ID_DUPLICATE } from '../../imports/import-error-reasons.js';
import { MAX_IMPORT_RECORDS } from '../../imports/import-limits.js';
import { ImportEntity } from './import.entity.js';

const payloadKeys = Object.values(csvColumns);
const invalidCodes = Object.keys(customerValidationMessages)
  .map((code) => `'${code}'`)
  .join(', ');
const columnCountError = `ARRAY['CSV_COLUMN_COUNT']::text[]`;
const payloadFieldChecks = payloadKeys
  .map(
    (key) =>
      `jsonb_typeof("rejected_record" -> '${key}') IS NOT DISTINCT FROM 'string'`,
  )
  .join(' AND ');

@Entity('import_errors')
@Check(
  'import_errors_position_bounds_check',
  `"record_number" BETWEEN 2 AND ${MAX_IMPORT_RECORDS + 1}
    AND "line_number" >= "record_number"`,
)
@Check('import_errors_category_check', `"category" IN ('invalid', 'duplicate')`)
@Check(
  'import_errors_reasons_match_category_check',
  `CASE "category"
    WHEN 'duplicate' THEN "reason_codes" = ARRAY['${NATIONAL_ID_DUPLICATE}']::text[]
    WHEN 'invalid' THEN cardinality("reason_codes") > 0 AND array_ndims("reason_codes") = 1
      AND "reason_codes" <@ ARRAY[${invalidCodes}]::text[]
      AND (NOT ('CSV_COLUMN_COUNT' = ANY("reason_codes")) OR "reason_codes" = ${columnCountError})
    ELSE FALSE
  END`,
)
@Check(
  'import_errors_payload_check',
  `CASE
    WHEN "reason_codes" = ${columnCountError} THEN
      CASE WHEN jsonb_typeof("rejected_record") = 'array' THEN
        jsonb_array_length("rejected_record") <> ${payloadKeys.length}
        AND NOT jsonb_path_exists("rejected_record", '$[*] ? (@.type() != "string")')
      ELSE FALSE END
    ELSE jsonb_typeof("rejected_record") = 'object' AND ${payloadFieldChecks}
  END`,
)
export class ImportErrorEntity {
  @PrimaryColumn('uuid', { name: 'import_id' })
  importId!: string;

  @ManyToOne(() => ImportEntity, { nullable: false })
  @JoinColumn({ name: 'import_id' })
  import!: ImportEntity;

  @ApiProperty({
    type: 'integer',
    minimum: 2,
    maximum: MAX_IMPORT_RECORDS + 1,
    description:
      'Logical CSV record number with the header counted as 1. The first data record is 2.',
    example: 3,
  })
  @PrimaryColumn('integer', { name: 'record_number' })
  recordNumber!: number;

  @ApiProperty({
    type: 'integer',
    minimum: 2,
    description:
      'Source line where the record begins. It can be greater than the record number when earlier fields span multiple lines.',
    example: 3,
  })
  @Column('integer', { name: 'line_number' })
  lineNumber!: number;

  @ApiProperty({
    enum: ['invalid', 'duplicate'],
    description:
      'invalid means a validation error; duplicate means the National ID was already recorded.',
    example: 'invalid',
  })
  @Column('text')
  category!: 'invalid' | 'duplicate';

  @Column('text', { name: 'reason_codes', array: true })
  reasonCodes!: string[];

  @Column('jsonb', { name: 'rejected_record' })
  rejectedRecord!: Record<string, string> | string[];
}
