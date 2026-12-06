import { importErrorPageSchema } from '../../../../../src/imports/imports.contract';
import { requestJson } from '../../../lib/api-client';

export function fetchImportErrors(
  id: string,
  cursor: number | null,
  signal: AbortSignal,
) {
  const query = new URLSearchParams({ limit: '20' });
  if (cursor !== null) query.set('cursor', String(cursor));
  return requestJson(`/imports/${id}/errors?${query}`, importErrorPageSchema, {
    signal,
    cache: 'no-store',
  });
}

export function importErrorReportUrl(id: string) {
  return `/api/imports/${id}/errors.csv`;
}
