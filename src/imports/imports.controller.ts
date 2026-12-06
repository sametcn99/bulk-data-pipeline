import {
  BadRequestException,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Logger,
  Param,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiExtraModels,
  ApiForbiddenResponse,
  ApiInternalServerErrorResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiPayloadTooLargeResponse,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { CustomerEntity } from '../database/entities/customer.entity.js';
import {
  EMPTY_CSV_FILE_MESSAGE,
  INVALID_CSV_FILENAME_MESSAGE,
} from './import-file-validation.js';
import { MAX_IMPORT_FILE_BYTES, MAX_IMPORT_RECORDS } from './import-limits.js';
import type { ImportAccepted } from './imports.contract.js';
import {
  parseImportErrorQuery,
  parseImportHistoryQuery,
  parseImportId,
  type ImportErrorPage,
  type ImportHistoryPage,
  type ImportSummary,
} from './imports.dto.js';
import {
  ApiErrorModel,
  ImportAcceptedModel,
  ImportErrorPageModel,
  ImportHistoryPageModel,
  ImportSummaryModel,
} from './imports.openapi-models.js';
import {
  ApiImportId,
  ApiImportPageLimit,
  apiErrorResponse,
  demoAuthResponse,
  exampleCsv,
  exampleErrors,
  exampleId,
  exampleReport,
  exampleSummary,
  importNotFoundResponse,
  invalidImportId,
} from './imports.openapi.js';
import { ImportsService } from './imports.service.js';

@ApiTags('Imports')
@ApiExtraModels(ApiErrorModel, CustomerEntity)
@ApiUnauthorizedResponse(demoAuthResponse)
@Controller('imports')
export class ImportsController {
  private readonly logger = new Logger(ImportsController.name);

  constructor(private readonly imports: ImportsService) {}

  @Get()
  @ApiOperation({
    operationId: 'listImports',
    summary: 'List import history',
    description:
      'Imports are sorted by upload time and UUID, newest first. Omit the cursor on the first page and use the returned nextCursor value on later pages.',
  })
  @ApiImportPageLimit()
  @ApiQuery({
    name: 'cursor',
    required: false,
    description: 'Import UUID from the previous response nextCursor value.',
    schema: { type: 'string', format: 'uuid' },
    example: exampleId,
  })
  @ApiOkResponse({
    description: 'Paginated import history.',
    type: ImportHistoryPageModel,
    example: { items: [exampleSummary], nextCursor: exampleId },
  })
  @ApiBadRequestResponse(
    apiErrorResponse(
      'Pagination parameters are invalid or the import for the cursor could not be found.',
      {
        errorCode: 'INVALID_IMPORTS_QUERY',
        message:
          'Only limit and cursor are supported. Limit must be 1–100 and cursor must be an import UUID.',
      },
      {
        errorCode: 'INVALID_IMPORT_CURSOR',
        message: 'The import at the pagination cursor could not be found.',
      },
    ),
  )
  list(@Query() query: unknown): Promise<ImportHistoryPage> {
    return this.imports.list(parseImportHistoryQuery(query));
  }

  @Get(':id')
  @ApiOperation({
    operationId: 'getImport',
    summary: 'Get import summary',
    description:
      'Shows import status, timestamps, saved counters, and any error that stopped processing. The exact total is recorded after the end of the CSV is reached.',
  })
  @ApiImportId()
  @ApiOkResponse({
    description: 'Import summary.',
    type: ImportSummaryModel,
    example: exampleSummary,
  })
  @ApiBadRequestResponse(
    apiErrorResponse('The import ID is invalid.', invalidImportId),
  )
  @ApiNotFoundResponse(importNotFoundResponse)
  getSummary(@Param('id') id: string): Promise<ImportSummary> {
    return this.imports.getSummary(parseImportId(id));
  }

  @Get(':id/errors')
  @ApiOperation({
    operationId: 'listImportErrors',
    summary: 'List row errors',
    description:
      'Lists saved errors in ascending logical record order. A row can be rejected for multiple reasons. Omit the cursor on the first page and use the returned nextCursor value on subsequent pages.',
  })
  @ApiImportId()
  @ApiImportPageLimit()
  @ApiQuery({
    name: 'cursor',
    required: false,
    description:
      'Logical record number from the previous response nextCursor value.',
    schema: { type: 'integer', minimum: 2, maximum: MAX_IMPORT_RECORDS + 1 },
    example: 3,
  })
  @ApiOkResponse({
    description:
      'Paginated row errors. Returns an empty items array when there are no errors.',
    type: ImportErrorPageModel,
    example: { items: [exampleErrors[0]], nextCursor: 3 },
  })
  @ApiBadRequestResponse(
    apiErrorResponse(
      'The import ID or pagination parameters are invalid.',
      invalidImportId,
      {
        errorCode: 'INVALID_IMPORT_ERRORS_QUERY',
        message:
          'Only limit and cursor are supported. Limit must be 1–100 and cursor must be between 2 and 1,000,001.',
      },
    ),
  )
  @ApiNotFoundResponse(importNotFoundResponse)
  listErrors(
    @Param('id') id: string,
    @Query() query: unknown,
  ): Promise<ImportErrorPage> {
    return this.imports.listErrors(
      parseImportId(id),
      parseImportErrorQuery(query),
    );
  }

  @Get(':id/errors.csv')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    operationId: 'downloadImportErrors',
    summary: 'Download the error report as CSV',
    description:
      'Streams the error report for an import in a terminal state as UTF-8. The report includes the source line, logical record number, category, reason codes, and English descriptions. Multiple reasons are separated by commas in one cell.',
  })
  @ApiImportId()
  @ApiOkResponse({
    description:
      'Downloadable CSV. Returns only the header when there are no row errors.',
    headers: {
      'Content-Disposition': {
        description: 'File name generated from the import UUID.',
        schema: { type: 'string' },
        example: `attachment; filename="import-${exampleId}-errors.csv"`,
      },
      'Cache-Control': {
        description:
          'Prevents the browser and intermediary caches from storing the report.',
        schema: { type: 'string' },
        example: 'no-store',
      },
    },
    content: {
      'text/csv': { schema: { type: 'string' }, example: exampleReport },
    },
  })
  @ApiBadRequestResponse(
    apiErrorResponse('The import ID is invalid.', invalidImportId),
  )
  @ApiNotFoundResponse(importNotFoundResponse)
  @ApiConflictResponse(
    apiErrorResponse('The import is pending or processing.', {
      errorCode: 'IMPORT_ERROR_REPORT_NOT_READY',
      message:
        'The error report is available when the import reaches a terminal state.',
    }),
  )
  async downloadErrors(
    @Param('id') id: string,
    @Res({ passthrough: true }) response: ServerResponse,
  ): Promise<StreamableFile> {
    const importId = parseImportId(id);
    const stream = await this.imports.openErrorReport(importId);
    const cancel = () => stream.destroy();
    if (response.destroyed) cancel();
    else {
      response.once('close', cancel);
      stream.once('close', () => response.removeListener('close', cancel));
    }
    return new StreamableFile(stream, {
      type: 'text/csv; charset=utf-8',
      disposition: `attachment; filename="import-${importId}-errors.csv"`,
    }).setErrorLogger(() =>
      this.logger.error(`IMPORT_ERROR_REPORT_STREAM_FAILED ${importId}`),
    );
  }

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    operationId: 'uploadImport',
    summary: 'Start CSV import',
    description:
      'Upload one UTF-8 CSV file up to 512 MiB. The API validates the file name and header. The worker processes up to 1,000,000 data records. Track row errors and import progress in the summary.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    required: true,
    description:
      'The CSV must contain each of the eight headers in the customer row model exactly once. The sample includes synthetic valid, invalid, and duplicate rows.\n\n```csv\n' +
      exampleCsv +
      '\n```',
    schema: {
      type: 'object',
      required: ['file'],
      additionalProperties: false,
      properties: {
        file: {
          type: 'string',
          format: 'binary',
          description: 'A non-empty file with the .csv extension.',
        },
      },
    },
  })
  @ApiAcceptedResponse({
    description: 'File saved and import queued.',
    type: ImportAcceptedModel,
    example: { id: exampleId },
    headers: {
      Location: {
        description: 'Path to the import summary.',
        schema: { type: 'string' },
        example: `/api/imports/${exampleId}`,
      },
    },
    links: {
      getImport: {
        operationId: 'getImport',
        description: 'Link to the accepted import summary.',
        parameters: { id: '$response.body#/id' },
      },
    },
  })
  @ApiBadRequestResponse(
    apiErrorResponse(
      'The multipart request is invalid or the upload was interrupted.',
      {
        errorCode: 'INVALID_MULTIPART',
        message:
          'A multipart/form-data request must contain exactly one file field.',
      },
      {
        errorCode: 'UPLOAD_INTERRUPTED',
        message: 'The upload connection was interrupted.',
      },
    ),
  )
  @ApiForbiddenResponse(
    apiErrorResponse('The browser upload origin is not allowed.', {
      statusCode: 403,
      errorCode: 'DEMO_ORIGIN_FORBIDDEN',
      message: 'The upload request origin is not allowed.',
    }),
  )
  @ApiPayloadTooLargeResponse(
    apiErrorResponse('The file exceeds the size limit.', {
      errorCode: 'FILE_TOO_LARGE',
      message: `The file cannot exceed ${MAX_IMPORT_FILE_BYTES} bytes.`,
    }),
  )
  @ApiUnprocessableEntityResponse(
    apiErrorResponse(
      'The CSV name, content, or header is invalid.',
      {
        errorCode: 'CSV_INVALID_FILENAME',
        message: INVALID_CSV_FILENAME_MESSAGE,
      },
      { errorCode: 'CSV_EMPTY_FILE', message: EMPTY_CSV_FILE_MESSAGE },
      {
        errorCode: 'CSV_INVALID_HEADER',
        message:
          'The CSV must contain each of the eight expected headers exactly once.',
        lineNumber: 1,
      },
      {
        errorCode: 'CSV_INVALID_ENCODING',
        message: 'The CSV must contain valid UTF-8 bytes.',
        lineNumber: 1,
      },
      {
        errorCode: 'CSV_INVALID_SYNTAX',
        message: 'The CSV record structure is invalid.',
        lineNumber: 1,
      },
      {
        errorCode: 'CSV_RECORD_TOO_LARGE',
        message: 'A CSV record exceeds the 16,384-byte limit.',
        lineNumber: 1,
      },
    ),
  )
  @ApiInternalServerErrorResponse(
    apiErrorResponse(
      'The file could not be saved or the import record could not be verified.',
      {
        errorCode: 'UPLOAD_STORAGE_FAILED',
        message: 'The uploaded file could not be saved.',
      },
      {
        errorCode: 'IMPORT_REGISTRATION_FAILED',
        message: 'The import record could not be verified.',
      },
      {
        errorCode: 'IMPORT_COMMIT_UNKNOWN',
        message: 'The import record could not be verified.',
      },
    ),
  )
  async upload(
    @Req() request: IncomingMessage,
    @Res({ passthrough: true }) response: ServerResponse,
  ): Promise<ImportAccepted> {
    const controller = new AbortController();
    const cancel = () =>
      controller.abort(
        new BadRequestException({
          errorCode: 'UPLOAD_INTERRUPTED',
          message: 'The upload connection was interrupted.',
        }),
      );
    const onRequestClose = () => {
      if (!request.complete) cancel();
    };
    const onResponseClose = () => {
      if (!response.writableEnded) cancel();
    };

    request.once('close', onRequestClose);
    response.once('close', onResponseClose);
    try {
      if (request.destroyed) onRequestClose();
      if (response.destroyed) onResponseClose();
      const accepted = await this.imports.acceptUpload(
        request,
        controller.signal,
      );
      response.setHeader('Location', `/api/imports/${accepted.id}`);
      return accepted;
    } finally {
      request.removeListener('close', onRequestClose);
      response.removeListener('close', onResponseClose);
    }
  }
}
