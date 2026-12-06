import { afterEach, expect, test } from 'vitest';
import type { ImportSummary } from '../../../src/imports/imports.contract';
import { useImportsStore } from './imports.store';

afterEach(() => {
  useImportsStore.setState(useImportsStore.getInitialState(), true);
});

test('updates the same UUID while preserving other summaries and the previous state', () => {
  const pending: ImportSummary = {
    id: '735f4805-5dbf-491d-ac3f-155ced5d86ab',
    fileName: 'sample.csv',
    uploadedAt: '2026-01-01T10:00:00.000Z',
    startedAt: null,
    finishedAt: null,
    status: 'pending',
    totalRecords: null,
    processedRecords: 0,
    successfulRecords: 0,
    invalidRecords: 0,
    duplicateRecords: 0,
    failureCode: null,
    failureLineNumber: null,
  };
  const other = {
    ...pending,
    id: '6e93b692-4bec-4bf3-92c6-45111f74eaf4',
    fileName: 'other.csv',
  };
  const completed: ImportSummary = {
    ...pending,
    startedAt: '2026-01-01T10:00:01.000Z',
    finishedAt: '2026-01-01T10:00:03.000Z',
    status: 'partially_completed',
    totalRecords: 8,
    processedRecords: 8,
    successfulRecords: 6,
    invalidRecords: 1,
    duplicateRecords: 1,
  };

  const { upsertImports } = useImportsStore.getState();
  upsertImports([pending, other]);
  const previous = useImportsStore.getState().importsById;
  upsertImports([completed]);
  const current = useImportsStore.getState().importsById;

  expect(current).not.toBe(previous);
  expect(current.size).toBe(2);
  expect(current.get(pending.id)).toBe(completed);
  expect(current.get(other.id)).toBe(other);
  expect(previous.get(pending.id)).toBe(pending);
});
