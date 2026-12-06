import { create } from 'zustand';
import type { ImportSummary } from '../../../src/imports/imports.contract';

interface ImportsState {
  importsById: ReadonlyMap<string, ImportSummary>;
  upsertImports: (summaries: readonly ImportSummary[]) => void;
}

export const useImportsStore = create<ImportsState>()((set) => ({
  importsById: new Map(),
  upsertImports: (summaries) => {
    if (!summaries.length) return;

    set((state) => {
      const importsById = new Map(state.importsById);
      for (const summary of summaries) importsById.set(summary.id, summary);
      return { importsById };
    });
  },
}));

export function useImportSummary(id: string) {
  return useImportsStore((state) => state.importsById.get(id));
}
