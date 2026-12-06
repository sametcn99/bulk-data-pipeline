export function formatCsvRecord(
  fields: readonly (string | number)[],
  lineEnding: '\r\n' | '\n' = '\r\n',
): string {
  return (
    fields
      .map(String)
      .map((value) =>
        /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value,
      )
      .join(',') + lineEnding
  );
}
