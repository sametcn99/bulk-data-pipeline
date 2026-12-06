import { Readable, pipeline } from 'node:stream';
import { CsvError, parse, type Options } from 'csv-parse';
import { MAX_IMPORT_RECORDS } from '../import-limits.js';

export const csvColumns = {
  'Customer ID': 'customerId',
  'First Name': 'firstName',
  'Last Name': 'lastName',
  'National ID': 'nationalId',
  Email: 'email',
  Phone: 'phone',
  'Birth Date': 'birthDate',
  'Created Date': 'createdDate',
} as const;
const columnByHeader = new Map(Object.entries(csvColumns));
const utf8Bom = Buffer.from([0xef, 0xbb, 0xbf]);
const maxRecordBytes = 16_384;
// eslint-disable-next-line no-control-regex -- The range includes NUL to identify non-ASCII code points.
const nonAscii = /[^\x00-\x7f]/;

export type CsvColumn = (typeof csvColumns)[keyof typeof csvColumns];
export type CsvFields = Record<CsvColumn, string>;

interface CsvPosition {
  recordNumber: number;

  lineNumber: number;
}

interface ParsedRecord extends CsvPosition {
  values: string[];
  byteOffset: number;
  nextLineNumber: number;
}

export interface CsvCheckpoint {
  byteOffset: number;
  nextLineNumber: number;
  columns: CsvColumn[];
}

interface CsvReadOptions {
  resume?: CsvCheckpoint & { lastRecordNumber: number };
  onRecord?: (
    byteOffset: number,
    nextLineNumber: number,
    columns: CsvColumn[],
  ) => void;
}

export type CsvRow = CsvPosition &
  (
    | { kind: 'valid'; fields: CsvFields }
    | { kind: 'invalid'; reason: 'CSV_COLUMN_COUNT'; values: string[] }
  );

const errorMessages = {
  CSV_INVALID_HEADER:
    'The CSV must contain each of the eight expected headers exactly once.',
  CSV_INVALID_ENCODING: 'The CSV must contain valid UTF-8 bytes.',
  CSV_INVALID_SYNTAX: 'The CSV record structure is invalid.',
  CSV_RECORD_TOO_LARGE: 'A CSV record exceeds the 16,384-byte limit.',
  CSV_TOO_MANY_RECORDS: 'The CSV exceeds the limit of 1,000,000 data records.',
} as const;

export class CsvReadError extends Error {
  constructor(
    readonly code: keyof typeof errorMessages,
    readonly lineNumber: number,
  ) {
    super(errorMessages[code]);
    this.name = 'CsvReadError';
  }
}

/** Validates the header and closes the source stream. Reopen the file to read records. */
export async function readCsvHeader(source: Readable): Promise<CsvColumn[]> {
  for await (const record of readRecords(source, true)) {
    return validateHeader(record.values);
  }
  throw new CsvReadError('CSV_INVALID_HEADER', 1);
}

/** Reads a UTF-8 file as a stream and reports the position of each record. */
export async function* readCsv(
  source: Readable,
  { resume, onRecord }: CsvReadOptions = {},
): AsyncGenerator<CsvRow> {
  let columns = resume?.columns;

  for await (const {
    values,
    lineNumber,
    recordNumber,
    byteOffset,
    nextLineNumber,
  } of readRecords(source, false, resume)) {
    if (!columns) {
      columns = validateHeader(values);
      continue;
    }

    if (recordNumber > MAX_IMPORT_RECORDS + 1) {
      throw new CsvReadError('CSV_TOO_MANY_RECORDS', lineNumber);
    }

    onRecord?.(byteOffset, nextLineNumber, columns);
    if (values.length !== columnByHeader.size) {
      yield {
        kind: 'invalid',
        reason: 'CSV_COLUMN_COUNT',
        lineNumber,
        recordNumber,
        values,
      };
      continue;
    }

    const fields = {} as CsvFields;
    for (let index = 0; index < columns.length; index++) {
      fields[columns[index]] = values[index];
    }
    yield { kind: 'valid', lineNumber, recordNumber, fields };
  }

  if (!columns) {
    throw new CsvReadError('CSV_INVALID_HEADER', 1);
  }
}

function validateHeader(values: string[]): CsvColumn[] {
  const columns = values.flatMap((value) => columnByHeader.get(value) ?? []);
  if (
    values.length !== columnByHeader.size ||
    new Set(columns).size !== columnByHeader.size
  ) {
    throw new CsvReadError('CSV_INVALID_HEADER', 1);
  }
  return columns;
}

async function* readRecords(
  source: Readable,
  headerOnly = false,
  resume?: CsvReadOptions['resume'],
): AsyncGenerator<ParsedRecord> {
  const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let nextLine = resume?.nextLineNumber ?? 1;
  let lastRecordEnd = 0;
  let baseOffset = resume?.byteOffset ?? 0;
  const baseRecord = resume?.lastRecordNumber ?? 0;
  const options: Options<ParsedRecord, string[]> = {
    // Preserve Latin-1 bytes so malformed UTF-8 can be reported during decoding.
    encoding: 'latin1',
    record_delimiter: ['\r\n', '\n'],
    relax_column_count: true,
    max_record_size: maxRecordBytes,
    cast(value, { bytes }) {
      // Include quotes and delimiters in the record size limit.
      if (bytes - lastRecordEnd > maxRecordBytes) {
        throw new CsvReadError('CSV_RECORD_TOO_LARGE', nextLine);
      }

      if (!nonAscii.test(value)) return value;
      try {
        return utf8.decode(Buffer.from(value, 'latin1'));
      } catch {
        throw new CsvReadError('CSV_INVALID_ENCODING', nextLine);
      }
    },
    on_record(values, { bytes, records }) {
      const lineNumber = nextLine;
      lastRecordEnd = bytes;
      nextLine++;
      // Count CRLF once and preserve LF characters in quoted fields.
      for (const value of values) {
        for (
          let index = value.indexOf('\n');
          index !== -1;
          index = value.indexOf('\n', index + 1)
        ) {
          nextLine++;
        }
      }
      return {
        values,
        recordNumber: baseRecord + records,
        lineNumber,
        byteOffset: baseOffset + bytes,
        nextLineNumber: nextLine,
      };
    },
  };
  // The library stream type narrows the on_record return type when columns are disabled.
  const parser = parse(options as Options<unknown, string[]> as Options);

  pipeline(
    Readable.from(
      csvBytes(
        source,
        headerOnly,
        resume
          ? undefined
          : () => {
              baseOffset = utf8Bom.length;
            },
      ),
    ),
    parser,
    () => {},
  );
  try {
    for await (const record of parser) {
      yield record as ParsedRecord;
    }
  } catch (error) {
    if (error instanceof CsvError) {
      const code =
        error.code === 'CSV_MAX_RECORD_SIZE'
          ? 'CSV_RECORD_TOO_LARGE'
          : 'CSV_INVALID_SYNTAX';
      throw new CsvReadError(code, nextLine);
    }
    throw error;
  } finally {
    parser.destroy();
  }
}

async function* csvBytes(
  source: Readable,
  headerOnly: boolean,
  onBom?: () => void,
): AsyncGenerator<Buffer> {
  let prefix = Buffer.alloc(0);
  let firstChunk = onBom !== undefined;
  for await (const chunk of source) {
    let bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);

    if (firstChunk) {
      if (prefix.length) bytes = Buffer.concat([prefix, bytes]);
      if (bytes.length < utf8Bom.length) {
        prefix = bytes;
        continue;
      }
      firstChunk = false;
      if (bytes.subarray(0, utf8Bom.length).equals(utf8Bom)) {
        onBom?.();
        bytes = bytes.subarray(utf8Bom.length);
      }
    }

    if (headerOnly) {
      const end = bytes.indexOf(0x0a);
      if (end !== -1) {
        yield bytes.subarray(0, end + 1);
        return;
      }
    }

    yield bytes;
  }

  if (firstChunk && prefix.length) yield prefix;
}
