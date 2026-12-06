import { z } from 'zod';

export const importIdSchema = z.uuid();

const count = z.int().nonnegative();
const timestamp = z.iso.datetime();
const recordPosition = z.int().min(2);

export const importAcceptedSchema = z.object({ id: importIdSchema });

export const importSummarySchema = z.object({
  id: importIdSchema,
  fileName: z.string(),
  uploadedAt: timestamp,
  startedAt: timestamp.nullable(),
  finishedAt: timestamp.nullable(),
  status: z.enum([
    'pending',
    'processing',
    'completed',
    'partially_completed',
    'failed',
  ]),
  totalRecords: count.nullable(),
  processedRecords: count,
  successfulRecords: count,
  invalidRecords: count,
  duplicateRecords: count,
  failureCode: z.string().nullable(),
  failureLineNumber: z.int().min(1).nullable(),
});

export const importHistoryPageSchema = z.object({
  items: z.array(importSummarySchema),
  nextCursor: importIdSchema.nullable(),
});

const importRowErrorSchema = z.object({
  recordNumber: recordPosition,
  lineNumber: recordPosition,
  category: z.enum(['invalid', 'duplicate']),
  reasons: z.array(z.object({ code: z.string(), message: z.string() })).min(1),
});

export const importErrorPageSchema = z.object({
  items: z.array(importRowErrorSchema),
  nextCursor: recordPosition.nullable(),
});

export type ImportAccepted = z.infer<typeof importAcceptedSchema>;
export type ImportSummary = z.infer<typeof importSummarySchema>;
export type ImportHistoryPage = z.infer<typeof importHistoryPageSchema>;
export type ImportRowError = z.infer<typeof importRowErrorSchema>;
export type ImportErrorPage = z.infer<typeof importErrorPageSchema>;
