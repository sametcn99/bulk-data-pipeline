import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { Readable } from 'node:stream';
import { test } from 'vitest';
import {
  CsvReadError,
  readCsv,
  readCsvHeader,
  type CsvRow,
} from './csv-reader.js';

const header =
  'Customer ID,First Name,Last Name,National ID,Email,Phone,Birth Date,Created Date';
const data =
  '007,Sample,Customer,12345678901,e@example.test,+12025550123,2000-01-01,2026-01-01';

function csv(...chunks: (Buffer | string)[]) {
  return Readable.from(
    chunks.map((chunk) =>
      typeof chunk === 'string' ? Buffer.from(chunk) : chunk,
    ),
  );
}

async function readAll(source: Readable): Promise<CsvRow[]> {
  const rows: CsvRow[] = [];
  for await (const row of readCsv(source)) rows.push(row);
  return rows;
}

function csvError(code: CsvReadError['code'], lineNumber: number) {
  return { name: 'CsvReadError', code, lineNumber };
}

test('uses header order and reads fields after a split UTF-8 BOM', async () => {
  const bytes = Buffer.from(
    '\ufeff"First Name",Customer ID,Last Name,National ID,Email,Phone,Birth Date,Created Date\n' +
      'Avery,007,Customer,12345678901,e@example.test,+12025550123,2000-01-01,2026-01-01',
  );
  const source = Readable.from(Array.from(bytes, (byte) => Buffer.of(byte)));

  assert.deepEqual(await readAll(source), [
    {
      kind: 'valid',
      recordNumber: 2,
      lineNumber: 2,
      fields: {
        customerId: '007',
        firstName: 'Avery',
        lastName: 'Customer',
        nationalId: '12345678901',
        email: 'e@example.test',
        phone: '+12025550123',
        birthDate: '2000-01-01',
        createdDate: '2026-01-01',
      },
    },
  ]);
});

test('rejects missing, repeated, and unknown headers', async () => {
  for (const invalid of [
    '',
    header.replace(',Phone', ''),
    header.replace('Phone', 'Email'),
    header.replace('Phone', '__proto__'),
    header + ',Version',
  ]) {
    await assert.rejects(
      readCsvHeader(csv(invalid)),
      csvError('CSV_INVALID_HEADER', 1),
    );
  }
});

test('closes the source without reading malformed bytes after the header', async () => {
  let readCount = 0;
  const input = Readable.from(
    (function* () {
      readCount++;
      yield Buffer.concat([Buffer.from(header + '\r\n'), Buffer.of(0xff)]);
      while (readCount < 100) {
        readCount++;
        yield Buffer.from(data + '\n');
      }
    })(),
  );

  assert.deepEqual(await readCsvHeader(input), [
    'customerId',
    'firstName',
    'lastName',
    'nationalId',
    'email',
    'phone',
    'birthDate',
    'createdDate',
  ]);
  assert.ok(input.destroyed);
  assert.ok(readCount <= 2);
});

for (const eol of ['\n', '\r\n']) {
  test(`locates multiline records and the following invalid row (${JSON.stringify(eol)})`, async () => {
    const multi = data.replace(
      'Sample',
      `"Sample,${eol}${eol}""continued row"""`,
    );
    const rows = await readAll(
      csv([header, multi, 'missing,column', data].join(eol)),
    );
    assert.equal(rows[0].kind, 'valid');
    assert.equal(
      rows[0].fields.firstName,
      `Sample,${eol}${eol}"continued row"`,
    );
    assert.deepEqual(
      rows.map(({ kind, recordNumber, lineNumber }) => [
        kind,
        recordNumber,
        lineNumber,
      ]),
      [
        ['valid', 2, 2],
        ['invalid', 3, 5],
        ['valid', 4, 6],
      ],
    );
    assert.equal(rows[1].kind, 'invalid');
    assert.equal(rows[1].reason, 'CSV_COLUMN_COUNT');
  });
}

test('returns safe errors for malformed UTF-8 and unterminated quotes', async () => {
  const invalid = Buffer.concat([
    Buffer.from(header + '\n' + data + '\n'),
    Buffer.of(0xc4, 0x20),
  ]);
  await assert.rejects(
    readAll(csv(invalid)),
    csvError('CSV_INVALID_ENCODING', 3),
  );
  await assert.rejects(
    readAll(csv(header + '\r\n"special\r\ndata')),
    (error) => {
      assert.ok(error instanceof CsvReadError);
      assert.equal(error.code, 'CSV_INVALID_SYNTAX');
      assert.equal(error.lineNumber, 2);
      assert.doesNotMatch(error.message, /special|data/);
      return true;
    },
  );
});

test('enforces the 16,384-byte limit for fields and delimiters', async () => {
  const rows = await readAll(csv(header + '\n' + ','.repeat(16_384)));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'invalid');

  for (const oversized of ['é'.repeat(8_193), ','.repeat(16_385)]) {
    await assert.rejects(
      readAll(csv(header + '\n', oversized)),
      csvError('CSV_RECORD_TOO_LARGE', 2),
    );
  }
});

test(
  'stops reading after reaching 1,000,001 data records',
  { timeout: 30_000 },
  async () => {
    const line = '1,a,b,12345678901,e,p,b,c\n';
    const block = Buffer.from(line.repeat(1_000));
    const source = Readable.from(
      (function* () {
        yield Buffer.from(header + '\n');
        for (let index = 0; index < 1_000; index++) yield block;
        yield Buffer.from(line);
      })(),
    );
    let count = 0;
    await assert.rejects(
      async () => {
        for await (const row of readCsv(source)) {
          count = row.recordNumber - 1;
        }
      },
      csvError('CSV_TOO_MANY_RECORDS', 1_000_002),
    );
    assert.equal(count, 1_000_000);
  },
);

test('returns to the same line using byte offsets after a BOM and multiline CRLF record', async () => {
  const prefix = Buffer.from(`\uFEFF${header}\r\n`);
  const first = Buffer.from(data.replace('Sample', '"First\r\nRow"') + '\r\n');
  const rest = Buffer.from(data + '\n' + data);
  const source = Buffer.concat([prefix, first, rest]);
  type Cursor = NonNullable<Parameters<typeof readCsv>[1]>['resume'];
  let resume: Cursor;
  const iterator = readCsv(csv(source.subarray(0, 1), source.subarray(1)), {
    onRecord(byteOffset, nextLineNumber, columns) {
      resume = { byteOffset, nextLineNumber, columns, lastRecordNumber: 2 };
    },
  });
  const committed = await iterator.next();
  assert.equal(committed.value?.recordNumber, 2);
  assert.equal(resume?.byteOffset, prefix.length + first.length);
  await iterator.return(undefined);
  const actual: CsvRow[] = [];
  for await (const row of readCsv(csv(source.subarray(resume?.byteOffset)), {
    resume,
  })) {
    actual.push(row);
  }
  assert.deepEqual(actual, (await readAll(csv(source))).slice(1));
});
