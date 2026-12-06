export const INVALID_CSV_FILENAME_MESSAGE =
  'The file name must use the .csv extension and be at most 255 UTF-8 bytes. Do not use path separators, control characters, or leading or trailing spaces.';
export const EMPTY_CSV_FILE_MESSAGE = 'The CSV file is empty.';

const filenameEncoder = new TextEncoder();

/** Applies the same file name rules in the API and browser. */
export function isCsvFilename(filename: string): boolean {
  return (
    filename === filename.trim() &&
    /\.csv$/i.test(filename) &&
    filename.slice(0, -4).trim().length > 0 &&
    !/[/\\\p{Cc}\p{Bidi_Control}]/u.test(filename) &&
    filenameEncoder.encode(filename).length <= 255
  );
}
