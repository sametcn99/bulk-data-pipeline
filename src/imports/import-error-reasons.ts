import { customerValidationMessages } from './csv/validate-customer.js';

export const NATIONAL_ID_DUPLICATE = 'NATIONAL_ID_DUPLICATE';

const reasonMessages = new Map(
  Object.entries({
    ...customerValidationMessages,
    [NATIONAL_ID_DUPLICATE]: 'This National ID has already been recorded.',
  }),
);

export function describeImportErrorReason(code: string): {
  code: string;
  message: string;
} {
  const message = reasonMessages.get(code);
  return message
    ? { code, message }
    : {
        code: 'UNKNOWN_IMPORT_ERROR',
        message: 'The recorded error reason is not recognized.',
      };
}
