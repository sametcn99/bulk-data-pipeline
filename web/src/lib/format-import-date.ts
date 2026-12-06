const importTime = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'short',
  timeStyle: 'short',
});

export function formatImportDate(timestamp: string) {
  return importTime.format(new Date(timestamp));
}
