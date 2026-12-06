import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'vitest';
import { readCsv, type CsvFields, type CsvRow } from './csv-reader.js';
import {
  customerValidationMessages,
  validateCustomer,
  type CustomerValidationCode,
} from './validate-customer.js';

const validFields = {
  customerId: '0007',
  firstName: 'Avery Nur',
  lastName: 'Customer',
  nationalId: '10000000000',
  email: 'OykU.Nur+demo@sub.example.test',
  phone: '+0012345678',
  birthDate: '2000-02-29',
  createdDate: '2026-01-01',
};
const position = { recordNumber: 3, lineNumber: 5 };

function rowWith(
  fields: Partial<CsvFields>,
): Extract<CsvRow, { kind: 'valid' }> {
  return { kind: 'valid', ...position, fields: { ...validFields, ...fields } };
}

function assertReasons(
  fields: Partial<CsvFields>,
  reasonCodes: CustomerValidationCode[],
) {
  assert.deepEqual(validateCustomer(rowWith(fields)), {
    kind: 'invalid',
    ...position,
    reasonCodes,
  });
}

test('trims values while preserving text content', () => {
  const source = rowWith(
    Object.fromEntries(
      Object.entries(validFields).map(([field, value]) => [
        field,
        ` \t${value} \n`,
      ]),
    ),
  );

  assert.deepEqual(validateCustomer(source), {
    kind: 'valid',
    ...position,
    customer: validFields,
  });
  assert.equal(source.fields.customerId, ' \t0007 \n');
});

test('reports required-field errors for all eight fields in one pass', () => {
  const emptyFields = Object.fromEntries(
    Object.keys(validFields).map((field) => [field, ' \t\n']),
  );
  assertReasons(emptyFields, [
    'CUSTOMER_ID_REQUIRED',
    'FIRST_NAME_REQUIRED',
    'LAST_NAME_REQUIRED',
    'NATIONAL_ID_REQUIRED',
    'EMAIL_REQUIRED',
    'PHONE_REQUIRED',
    'BIRTH_DATE_REQUIRED',
    'CREATED_DATE_REQUIRED',
  ]);
});

test('requires eleven ASCII digits without a leading zero for the National ID', () => {
  for (const nationalId of [
    '01234567890',
    '1234567890',
    '123456789012',
    '1１２３４５６７８９０',
  ]) {
    assertReasons({ nationalId }, ['NATIONAL_ID_INVALID_FORMAT']);
  }
});

test('validates the local part and domain format of email addresses', () => {
  for (const email of [
    'kod.example.test',
    'kod@local',
    'kod@@example.test',
    'kod..two@example.test',
    'kod@example..test',
    'kod@-example.test',
    'kod two@example.test',
  ]) {
    assertReasons({ email }, ['EMAIL_INVALID_FORMAT']);
  }
});

test('accepts a plus sign and 8 to 15 ASCII digits for phone numbers', () => {
  for (const phone of ['+12345678', '+123456789012345']) {
    const result = validateCustomer(rowWith({ phone }));
    assert.equal(result.kind, 'valid');
    assert.equal(result.customer.phone, phone);
  }

  for (const phone of [
    '12345678',
    '+1234567',
    '+1234567890123456',
    '+12 345678',
    '+１２３４５６７８',
  ]) {
    assertReasons({ phone }, ['PHONE_INVALID_FORMAT']);
  }
});

test('validates date formats, leap years, and calendar days', () => {
  for (const birthDate of [
    '2001-02-29',
    '1900-02-29',
    '2000-04-31',
    '2000-2-01',
    '0000-01-01',
    '2000-12-01T00:00:00Z',
  ]) {
    assertReasons({ birthDate }, ['BIRTH_DATE_INVALID_FORMAT']);
  }

  assertReasons({ createdDate: '2026-13-01' }, ['CREATED_DATE_INVALID_FORMAT']);
  assert.equal(
    validateCustomer(rowWith({ birthDate: '2000-02-29' })).kind,
    'valid',
  );
});

test('checks valid dates in order and allows equal dates', () => {
  assertReasons({ birthDate: '2026-01-02' }, ['BIRTH_DATE_AFTER_CREATED_DATE']);
  assertReasons({ createdDate: '1900-02-29' }, ['CREATED_DATE_INVALID_FORMAT']);
  assert.equal(
    validateCustomer(rowWith({ birthDate: '2026-01-01' })).kind,
    'valid',
  );
});

test('rejects null bytes in text fields that PostgreSQL cannot store', () => {
  assertReasons(
    { customerId: '00\0', firstName: '\0Ad', lastName: 'Soy\0ad' },
    [
      'CUSTOMER_ID_INVALID_CHARACTER',
      'FIRST_NAME_INVALID_CHARACTER',
      'LAST_NAME_INVALID_CHARACTER',
    ],
  );
});

test('rejects control characters and text containing only invisible marks', () => {
  assertReasons(
    {
      customerId: '\u000b0007',
      firstName: 'Avery\u202etest',
      lastName: '\u200b\ufe0f',
      email: 'kod@example.test\u0085',
      phone: '+12025550123\r',
    },
    [
      'CUSTOMER_ID_INVALID_CHARACTER',
      'FIRST_NAME_INVALID_CHARACTER',
      'LAST_NAME_INVALID_CHARACTER',
      'EMAIL_INVALID_FORMAT',
      'PHONE_INVALID_FORMAT',
    ],
  );

  const multiline = 'Avery\r\nNur';
  assert.deepEqual(validateCustomer(rowWith({ firstName: multiline })), {
    kind: 'valid',
    ...position,
    customer: { ...validFields, firstName: multiline },
  });
});

test('preserves parser errors and multiline locations in the shared result', async () => {
  const source = Readable.from([
    'Customer ID,First Name,Last Name,National ID,Email,Phone,Birth Date,Created Date\r\n',
    '001,"First\r\nSecond",Last Name,00000000000,invalid,123,2001-01-01,2000-01-01\r\n',
    'missing,column\r\n',
  ]);
  const results = [];
  for await (const row of readCsv(source)) {
    results.push(validateCustomer(row));
  }

  assert.deepEqual(results, [
    {
      kind: 'invalid',
      recordNumber: 2,
      lineNumber: 2,
      reasonCodes: [
        'NATIONAL_ID_INVALID_FORMAT',
        'EMAIL_INVALID_FORMAT',
        'PHONE_INVALID_FORMAT',
        'BIRTH_DATE_AFTER_CREATED_DATE',
      ],
    },
    {
      kind: 'invalid',
      recordNumber: 3,
      lineNumber: 4,
      reasonCodes: ['CSV_COLUMN_COUNT'],
    },
  ]);
  for (const result of results) {
    assert.equal(result.kind, 'invalid');
    for (const code of result.reasonCodes) {
      assert.ok(customerValidationMessages[code]);
    }
  }
});
