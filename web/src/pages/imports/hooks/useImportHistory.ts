import { useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { ApiError } from '../../../lib/api-client';
import {
  fetchImportSummary,
  isActiveImport,
} from '../../../lib/import-summary';
import { pollImports } from '../../../lib/poll-imports';
import { useImportsStore } from '../../../stores/imports.store';
import { fetchImportHistory } from '../actions/import-actions';

type CursorTrail = readonly (string | null)[];
type PageResult =
  | { kind: 'ready'; ids: string[]; nextCursor: string | null }
  | { kind: 'failed'; message: string };

export function useImportHistory() {
  const [request, setRequest] = useState<CursorTrail>([null]);
  const [trackedId, setTrackedId] = useState<string>();
  const [response, setResponse] = useState<{
    request: CursorTrail;
    result: PageResult;
  }>();
  const upsertImports = useImportsStore((state) => state.upsertImports);
  const result =
    response?.request === request
      ? response.result
      : { kind: 'loading' as const };
  const pageItems = useImportsStore(
    useShallow((state) => {
      if (result.kind !== 'ready') return [];
      return result.ids.flatMap((id) => state.importsById.get(id) ?? []);
    }),
  );

  useEffect(() => {
    let hasPage = false;
    let pageActive = false;
    let trackedUnavailable = false;

    return pollImports(async (signal) => {
      try {
        const page = await fetchImportHistory(request.at(-1) ?? null, signal);
        if (signal.aborted) return false;
        upsertImports(page.items);
        hasPage = true;
        pageActive = page.items.some(isActiveImport);
        setResponse({
          request,
          result: {
            kind: 'ready',
            ids: page.items.map(({ id }) => id),
            nextCursor: page.nextCursor,
          },
        });
        if (page.items.some((entry) => entry.id === trackedId)) {
          return pageActive;
        }
      } catch (error) {
        if (signal.aborted) return false;
        if (!hasPage) {
          setResponse({
            request,
            result: {
              kind: 'failed',
              message:
                error instanceof ApiError
                  ? error.message
                  : 'The import history could not be loaded.',
            },
          });
        }
      }

      if (!trackedId || trackedUnavailable) return pageActive;
      const tracked = useImportsStore.getState().importsById.get(trackedId);
      if (tracked && !isActiveImport(tracked)) return pageActive;
      try {
        const entry = await fetchImportSummary(trackedId, signal);
        if (signal.aborted) return false;
        upsertImports([entry]);
        return pageActive || isActiveImport(entry);
      } catch (error) {
        if (signal.aborted) return false;
        trackedUnavailable =
          error instanceof ApiError &&
          error.status !== null &&
          error.status >= 400 &&
          error.status < 500;
        return pageActive || !trackedUnavailable;
      }
    });
  }, [request, trackedId, upsertImports]);

  const nextCursor = result.kind === 'ready' ? result.nextCursor : null;
  return {
    result,
    pageItems,
    pageNumber: request.length,
    hasNextPage: nextCursor !== null,
    previousPage: () =>
      setRequest((current) =>
        current.length > 1 ? current.slice(0, -1) : current,
      ),
    nextPage: () => {
      if (nextCursor !== null) setRequest([...request, nextCursor]);
    },
    retry: () => setRequest((current) => [...current]),
    trackImport: (id: string) => {
      setTrackedId(id);
      setRequest([null]);
    },
  };
}
