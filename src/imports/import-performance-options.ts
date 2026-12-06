import { z } from 'zod';
import { IMPORT_BATCH_SIZE } from './import-limits.js';

const settings = z.object({
  IMPORT_BATCH_SIZE: z
    .string()
    .regex(/^[0-9]+$/)
    .transform(Number)
    .pipe(z.int().min(1).max(4_000))
    .optional(),
  IMPORT_WRITE_METHOD: z.enum(['unnest', 'values', 'copy']).optional(),
  ERROR_REPORT_PAGE_SIZE: z
    .enum(['100', '500', '1000'])
    .transform(Number)
    .optional(),
  IMPORT_PROFILE: z.enum(['0', '1']).optional(),
});

export function readImportPerformanceOptions(env: NodeJS.ProcessEnv) {
  const result = settings.safeParse(env);
  if (!result.success) {
    throw new Error(
      `Invalid import setting: ${result.error.issues.map(({ path }) => path[0]).join(', ')}.`,
    );
  }
  return {
    batchSize: result.data.IMPORT_BATCH_SIZE ?? IMPORT_BATCH_SIZE,
    writeMethod: result.data.IMPORT_WRITE_METHOD ?? 'unnest',
    reportPageSize: result.data.ERROR_REPORT_PAGE_SIZE ?? 500,
    profile: result.data.IMPORT_PROFILE === '1',
  };
}

export const importBatchBytes = 2 * 1024 * 1024;
