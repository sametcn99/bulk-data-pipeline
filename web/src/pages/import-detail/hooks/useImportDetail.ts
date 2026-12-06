import { useEffect, useState } from 'react';
import { ApiError } from '../../../lib/api-client';
import {
  fetchImportSummary,
  isActiveImport,
} from '../../../lib/import-summary';
import { pollImports } from '../../../lib/poll-imports';
import {
  useImportsStore,
  useImportSummary,
} from '../../../stores/imports.store';

type SummaryResult =
  | { kind: 'loading' }
  | { kind: 'ready' }
  | { kind: 'failed'; message: string; retrying: boolean };

export function useImportDetail(id: string) {
  const summary = useImportSummary(id);
  const upsertImports = useImportsStore((state) => state.upsertImports);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [result, setResult] = useState<SummaryResult>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = false;
    return pollImports(async (signal) => {
      try {
        const entry = await fetchImportSummary(id, signal);
        if (signal.aborted) return false;

        upsertImports([entry]);
        setHasLoaded(true);
        setResult({ kind: 'ready' });
        active = isActiveImport(entry);
      } catch (error) {
        if (signal.aborted) return false;
        if (
          error instanceof ApiError &&
          error.status !== null &&
          error.status >= 400 &&
          error.status < 500
        ) {
          active = false;
        }
        setResult({
          kind: 'failed',
          message:
            error instanceof ApiError
              ? error.message
              : 'The import summary could not be loaded.',
          retrying: active,
        });
      }
      return active;
    });
  }, [attempt, id, upsertImports]);

  return {
    summary: hasLoaded ? summary : undefined,
    result,
    retry: () => {
      setResult({ kind: 'loading' });
      setAttempt((current) => current + 1);
    },
  };
}
