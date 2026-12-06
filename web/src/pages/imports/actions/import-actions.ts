import {
  importAcceptedSchema,
  importHistoryPageSchema,
} from '../../../../../src/imports/imports.contract';
import {
  requestJson,
  uploadFormJson,
  type UploadProgress,
} from '../../../lib/api-client';

export function uploadImport(
  file: File,
  signal: AbortSignal,
  onProgress: (progress: UploadProgress) => void,
) {
  const body = new FormData();
  body.set('file', file);
  return uploadFormJson(
    '/imports',
    importAcceptedSchema,
    body,
    signal,
    onProgress,
  );
}

export function fetchImportHistory(cursor: string | null, signal: AbortSignal) {
  const query = new URLSearchParams({ limit: '20' });
  if (cursor !== null) query.set('cursor', cursor);
  return requestJson(`/imports?${query}`, importHistoryPageSchema, {
    signal,
    cache: 'no-store',
  });
}
