import {
  ApiProperty,
  ApiPropertyOptional,
  ApiSchema,
  PickType,
} from '@nestjs/swagger';
import { ImportErrorEntity } from '../database/entities/import-error.entity.js';
import { ImportEntity } from '../database/entities/import.entity.js';
import { importSummarySchema } from './imports.contract.js';
import { MAX_IMPORT_RECORDS } from './import-limits.js';

@ApiSchema({ name: 'ImportAccepted', title: 'Accepted import' })
export class ImportAcceptedModel extends PickType(ImportEntity, ['id']) {}

@ApiSchema({
  name: 'ImportSummary',
  title: 'Import summary',
  description: 'Import status, timestamps, and most recently saved progress.',
})
export class ImportSummaryModel extends PickType(
  ImportEntity,
  importSummarySchema.keyof().options,
) {}

@ApiSchema({ name: 'ImportHistoryPage', title: 'Import history page' })
export class ImportHistoryPageModel {
  @ApiProperty({
    type: [ImportSummaryModel],
    description: 'Import summaries starting with the most recent upload.',
  })
  items!: ImportSummaryModel[];

  @ApiProperty({
    type: 'string',
    format: 'uuid',
    nullable: true,
    description:
      'Import ID to use as the cursor in the next request. Null on the last page.',
  })
  nextCursor!: string | null;
}

@ApiSchema({ name: 'ImportErrorReason', title: 'Row error reason' })
export class ImportErrorReasonModel {
  @ApiProperty({
    description: 'Stable error code for client-side handling.',
    example: 'EMAIL_REQUIRED',
  })
  code!: string;

  @ApiProperty({
    description: 'Human-readable error message.',
    example: 'Email is required.',
  })
  message!: string;
}

@ApiSchema({ name: 'ImportRowError', title: 'CSV row error' })
export class ImportRowErrorModel extends PickType(ImportErrorEntity, [
  'recordNumber',
  'lineNumber',
  'category',
]) {
  @ApiProperty({
    type: [ImportErrorReasonModel],
    minItems: 1,
    description: 'Reasons why the row was rejected.',
  })
  reasons!: ImportErrorReasonModel[];
}

@ApiSchema({ name: 'ImportErrorPage', title: 'Row errors page' })
export class ImportErrorPageModel {
  @ApiProperty({
    type: [ImportRowErrorModel],
    description: 'Errors ordered by logical record number.',
  })
  items!: ImportRowErrorModel[];

  @ApiProperty({
    type: 'integer',
    minimum: 2,
    maximum: MAX_IMPORT_RECORDS + 1,
    nullable: true,
    description:
      'Logical record number to use as the cursor in the next request. Null on the last page.',
  })
  nextCursor!: number | null;
}

@ApiSchema({ name: 'ApiError', title: 'API error response' })
export class ApiErrorModel {
  @ApiProperty({
    description: 'Stable error code for client-side handling.',
    example: 'IMPORT_NOT_FOUND',
  })
  errorCode!: string;

  @ApiProperty({
    description: 'Human-readable error message.',
    example: 'Import not found.',
  })
  message!: string;

  @ApiPropertyOptional({
    type: 'integer',
    minimum: 1,
    description: 'Physical CSV line where the error occurred, if known.',
    example: 1,
  })
  lineNumber?: number;

  @ApiPropertyOptional({
    type: 'integer',
    description:
      'HTTP status code for authentication and origin check responses.',
    example: 401,
  })
  statusCode?: number;
}
