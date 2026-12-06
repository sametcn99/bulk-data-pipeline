import { useEffect, useState } from 'react';
import type { ImportErrorPage } from '../../../../../src/imports/imports.contract';
import { ApiError } from '../../../lib/api-client';
import { fetchImportErrors } from '../actions/import-detail-actions';

type CursorTrail = readonly (number | null)[];
type ErrorPageResult =
  | { kind: 'loading' }
  | { kind: 'ready'; page: ImportErrorPage }
  | { kind: 'failed'; message: string };

export function useImportErrors(id: string, errorCount: number) {
  const [request, setRequest] = useState<CursorTrail>([null]);
  const [attempt, setAttempt] = useState(0);
  const [response, setResponse] = useState<{
    request: CursorTrail;
    attempt: number;
    result: ErrorPageResult;
  }>();
  const result =
    response?.request === request && response.attempt === attempt
      ? response.result
      : { kind: 'loading' as const };

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void fetchImportErrors(id, request.at(-1) ?? null, signal)
      .then((page) => {
        if (signal.aborted) return;
        setResponse({ request, attempt, result: { kind: 'ready', page } });
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        setResponse({
          request,
          attempt,
          result: {
            kind: 'failed',
            message:
              error instanceof ApiError
                ? error.message
                : 'Row errors could not be loaded.',
          },
        });
      });

    return () => controller.abort();
  }, [attempt, errorCount, id, request]);

  const nextCursor = result.kind === 'ready' ? result.page.nextCursor : null;
  return {
    result,
    pageNumber: request.length,
    hasNextPage: nextCursor !== null,
    previousPage: () =>
      setRequest((current) =>
        current.length > 1 ? current.slice(0, -1) : current,
      ),
    nextPage: () => {
      if (nextCursor !== null) setRequest([...request, nextCursor]);
    },
    retry: () => setAttempt((current) => current + 1),
  };
}
