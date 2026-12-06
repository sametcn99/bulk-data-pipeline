import { ApiParam, ApiQuery, getSchemaPath } from '@nestjs/swagger';
import { describeImportErrorReason } from './import-error-reasons.js';
import type { ImportErrorPage, ImportSummary } from './imports.dto.js';
import { ApiErrorModel } from './imports.openapi-models.js';

export const exampleId = '735f4805-5dbf-491d-ac3f-155ced5d86ab';
export const exampleCsv = [
  'Customer ID,First Name,Last Name,National ID,Email,Phone,Birth Date,Created Date',
  '1,Sample,Customer,12345678901,sample@example.test,+12025550123,2000-01-01,2026-01-01',
  '2,Sample,Customer,12345678902,,+12025550123,2000-01-01,2026-01-01',
  '3,Sample,Repeat,12345678901,again@example.test,+12025550123,2000-01-01,2026-01-01',
  '4,Sample,Record,12345678903,record@example.test,+12025550123,2000-01-01,2026-01-01',
].join('\n');
export const exampleSummary = {
  id: exampleId,
  fileName: 'sample-customers.csv',
  uploadedAt: '2026-01-01T10:00:00.000Z',
  startedAt: '2026-01-01T10:00:02.000Z',
  finishedAt: '2026-01-01T10:00:03.000Z',
  status: 'partially_completed',
  totalRecords: 4,
  processedRecords: 4,
  successfulRecords: 2,
  invalidRecords: 1,
  duplicateRecords: 1,
  failureCode: null,
  failureLineNumber: null,
} satisfies ImportSummary;
export const exampleErrors = [
  {
    recordNumber: 3,
    lineNumber: 3,
    category: 'invalid',
    reasons: [describeImportErrorReason('EMAIL_REQUIRED')],
  },
  {
    recordNumber: 4,
    lineNumber: 4,
    category: 'duplicate',
    reasons: [describeImportErrorReason('NATIONAL_ID_DUPLICATE')],
  },
] satisfies ImportErrorPage['items'];
export const exampleReport =
  [
    'Source Line,Logical Record,category,Reason Codes,Descriptions',
    ...exampleErrors.map(({ lineNumber, recordNumber, category, reasons }) =>
      [
        lineNumber,
        recordNumber,
        category,
        reasons[0].code,
        reasons[0].message,
      ].join(','),
    ),
  ].join('\r\n') + '\r\n';

export const ApiImportId = () =>
  ApiParam({
    name: 'id',
    description:
      'UUID of the import whose summary, error list, or report is requested.',
    schema: { type: 'string', format: 'uuid' },
    example: exampleId,
  });

export const ApiImportPageLimit = () =>
  ApiQuery({
    name: 'limit',
    required: false,
    description: 'Maximum number of records returned on one page.',
    schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
    example: 20,
  });

export function apiErrorResponse(
  description: string,
  ...errors: ApiErrorModel[]
) {
  return {
    description,
    content: {
      'application/json': {
        schema: { $ref: getSchemaPath(ApiErrorModel) },
        examples: Object.fromEntries(
          errors.map((value) => [
            value.errorCode,
            { summary: value.message, value },
          ]),
        ),
      },
    },
  };
}

export const invalidImportId = {
  errorCode: 'INVALID_IMPORT_ID',
  message: 'The import ID must be a valid UUID.',
};

export const importNotFoundResponse = apiErrorResponse(
  'No import was found for this UUID.',
  { errorCode: 'IMPORT_NOT_FOUND', message: 'Import not found.' },
);

export const demoAuthResponse = {
  ...apiErrorResponse('Demo authentication is required.', {
    statusCode: 401,
    errorCode: 'DEMO_AUTH_REQUIRED',
    message: 'Demo authentication is required.',
  }),
  headers: {
    'WWW-Authenticate': {
      description: 'Indicates that the browser must use Basic Auth.',
      schema: { type: 'string' },
      example: 'Basic realm="Bulk Data Pipeline Demo", charset="UTF-8"',
    },
  },
};
