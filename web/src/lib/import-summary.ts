import {
  importSummarySchema,
  type ImportSummary,
} from '../../../src/imports/imports.contract';
import { requestJson } from './api-client';

export function fetchImportSummary(id: string, signal: AbortSignal) {
  return requestJson(`/imports/${id}`, importSummarySchema, {
    signal,
    cache: 'no-store',
  });
}

export function isActiveImport({ status }: ImportSummary) {
  return status === 'pending' || status === 'processing';
}
