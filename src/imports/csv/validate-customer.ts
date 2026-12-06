import type { CsvFields, CsvRow } from './csv-reader.js';
import { customerFormats } from './customer-formats.js';

export const customerValidationMessages = {
  CSV_COLUMN_COUNT: 'The row must contain all eight expected columns.',
  CUSTOMER_ID_REQUIRED: 'Customer ID is required.',
  CUSTOMER_ID_INVALID_CHARACTER: 'Customer ID contains an invalid character.',
  FIRST_NAME_REQUIRED: 'First name is required.',
  FIRST_NAME_INVALID_CHARACTER: 'First name contains an invalid character.',
  LAST_NAME_REQUIRED: 'Last name is required.',
  LAST_NAME_INVALID_CHARACTER: 'Last name contains an invalid character.',
  NATIONAL_ID_REQUIRED: 'National ID is required.',
  NATIONAL_ID_INVALID_FORMAT:
    'National ID must contain 11 digits and cannot start with zero.',
  EMAIL_REQUIRED: 'Email is required.',
  EMAIL_INVALID_FORMAT: 'Email must use a valid format.',
  PHONE_REQUIRED: 'Phone number is required.',
  PHONE_INVALID_FORMAT:
    'Phone number must contain 8–15 digits after the + sign.',
  BIRTH_DATE_REQUIRED: 'Birth date is required.',
  BIRTH_DATE_INVALID_FORMAT:
    'Birth date must be a valid date in YYYY-MM-DD format.',
  CREATED_DATE_REQUIRED: 'Created date is required.',
  CREATED_DATE_INVALID_FORMAT:
    'Created date must be a valid date in YYYY-MM-DD format.',
  BIRTH_DATE_AFTER_CREATED_DATE: 'Birth date cannot be after the created date.',
} as const;

export type CustomerValidationCode = keyof typeof customerValidationMessages;

export type CustomerValidationResult = Pick<
  CsvRow,
  'lineNumber' | 'recordNumber'
> &
  (
    | { kind: 'valid'; customer: CsvFields }
    | { kind: 'invalid'; reasonCodes: CustomerValidationCode[] }
  );

interface FieldRule {
  required: CustomerValidationCode;
  invalid: CustomerValidationCode;
  accepts: (value: string) => boolean;
}

const fieldRules: Record<keyof CsvFields, FieldRule> = {
  customerId: {
    required: 'CUSTOMER_ID_REQUIRED',
    invalid: 'CUSTOMER_ID_INVALID_CHARACTER',
    accepts: hasText,
  },
  firstName: {
    required: 'FIRST_NAME_REQUIRED',
    invalid: 'FIRST_NAME_INVALID_CHARACTER',
    accepts: hasText,
  },
  lastName: {
    required: 'LAST_NAME_REQUIRED',
    invalid: 'LAST_NAME_INVALID_CHARACTER',
    accepts: hasText,
  },
  nationalId: {
    required: 'NATIONAL_ID_REQUIRED',
    invalid: 'NATIONAL_ID_INVALID_FORMAT',
    accepts: (value) => customerFormats.nationalId.test(value),
  },
  email: {
    required: 'EMAIL_REQUIRED',
    invalid: 'EMAIL_INVALID_FORMAT',
    accepts: isEmail,
  },
  phone: {
    required: 'PHONE_REQUIRED',
    invalid: 'PHONE_INVALID_FORMAT',
    accepts: (value) => customerFormats.phone.test(value),
  },
  birthDate: {
    required: 'BIRTH_DATE_REQUIRED',
    invalid: 'BIRTH_DATE_INVALID_FORMAT',
    accepts: isIsoDate,
  },
  createdDate: {
    required: 'CREATED_DATE_REQUIRED',
    invalid: 'CREATED_DATE_INVALID_FORMAT',
    accepts: isIsoDate,
  },
};
const fieldNames = Object.keys(fieldRules) as (keyof CsvFields)[];
const unsafeControl = /[\p{Cc}\p{Bidi_Control}]/u;

/** Validates a CSV row and collects reasons for each invalid field. */
export function validateCustomer(row: CsvRow): CustomerValidationResult {
  const { lineNumber, recordNumber } = row;
  if (row.kind === 'invalid') {
    return {
      kind: 'invalid',
      lineNumber,
      recordNumber,
      reasonCodes: [row.reason],
    };
  }

  const customer = { ...row.fields };
  const reasonCodes: CustomerValidationCode[] = [];
  for (const field of fieldNames) {
    const raw = customer[field];
    const value = raw.trim();
    customer[field] = value;
    const rule = fieldRules[field];

    if (containsUnsupportedControl(raw)) {
      reasonCodes.push(rule.invalid);
    } else if (!value) {
      reasonCodes.push(rule.required);
    } else if (!rule.accepts(value)) {
      reasonCodes.push(rule.invalid);
    }
  }

  // Valid ISO dates can be compared lexicographically.
  if (
    customer.birthDate > customer.createdDate &&
    isIsoDate(customer.birthDate) &&
    isIsoDate(customer.createdDate)
  ) {
    reasonCodes.push('BIRTH_DATE_AFTER_CREATED_DATE');
  }

  return reasonCodes.length
    ? { kind: 'invalid', lineNumber, recordNumber, reasonCodes }
    : { kind: 'valid', lineNumber, recordNumber, customer };
}

function hasText(value: string): boolean {
  return /[^\s\p{Default_Ignorable_Code_Point}]/u.test(value);
}

function containsUnsupportedControl(value: string): boolean {
  // Tabs and LF/CRLF line breaks inside CSV fields are allowed.
  return (
    unsafeControl.test(value) &&
    unsafeControl.test(value.replaceAll(/\r\n|[\n\t]/g, ''))
  );
}

function isEmail(value: string): boolean {
  return (
    value.length <= customerFormats.maxEmailLength &&
    value.indexOf('@') <= customerFormats.maxEmailLocalLength &&
    customerFormats.email.test(value)
  );
}

function isIsoDate(value: string): boolean {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) || value.startsWith('0000')) {
    return false;
  }

  const date = new Date(`${value}T00:00:00.000Z`);
  return (
    Number.isFinite(date.getTime()) && date.toISOString().startsWith(value)
  );
}
