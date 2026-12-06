import { afterEach, expect, test, vi } from 'vitest';
import {
  importAcceptedSchema,
  importHistoryPageSchema,
  type ImportHistoryPage,
} from '../../../src/imports/imports.contract';
import { ApiError, requestJson } from './api-client';

const id = '735f4805-5dbf-491d-ac3f-155ced5d86ab';

afterEach(() => {
  vi.unstubAllGlobals();
});

test('returns JSON summaries and counters from the same origin unchanged', async () => {
  const page: ImportHistoryPage = {
    items: [
      {
        id,
        fileName: 'customerler.csv',
        uploadedAt: '2026-01-01T10:00:00.000Z',
        startedAt: '2026-01-01T10:00:01.000Z',
        finishedAt: null,
        status: 'processing',
        totalRecords: null,
        processedRecords: 1_000,
        successfulRecords: 975,
        invalidRecords: 20,
        duplicateRecords: 5,
        failureCode: null,
        failureLineNumber: null,
      },
    ],
    nextCursor: id,
  };
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(page));
  vi.stubGlobal('fetch', fetcher);

  await expect(
    requestJson('/imports?limit=1', importHistoryPageSchema),
  ).resolves.toEqual(page);
  expect(fetcher).toHaveBeenCalledWith('/api/imports?limit=1', {
    headers: new Headers({ Accept: 'application/json' }),
    credentials: 'same-origin',
    mode: 'same-origin',
  });
});

test('passes multipart bodies, extra headers, and abort signals to fetch', async () => {
  const form = new FormData();
  form.set(
    'file',
    new Blob(['Customer ID\n'], { type: 'text/csv' }),
    'sample.csv',
  );
  const signal = new AbortController().signal;
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ id }, { status: 202 }));
  vi.stubGlobal('fetch', fetcher);

  await expect(
    requestJson('/imports', importAcceptedSchema, {
      method: 'POST',
      body: form,
      signal,
      headers: { 'X-Request-Test': 'sample' },
    }),
  ).resolves.toEqual({ id });
  expect(fetcher).toHaveBeenCalledWith(
    '/api/imports',
    expect.objectContaining({
      method: 'POST',
      body: form,
      signal,
      headers: new Headers({
        Accept: 'application/json',
        'X-Request-Test': 'sample',
      }),
    }),
  );
});

test('preserves the HTTP status, code, and line from a structured API error', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      Response.json(
        {
          statusCode: 500,
          errorCode: 'CSV_INVALID_HEADER',
          message: 'The CSV header is invalid.',
          lineNumber: 1,
        },
        { status: 422 },
      ),
    ),
  );

  const result = requestJson('/imports', importAcceptedSchema);
  await expect(result).rejects.toBeInstanceOf(ApiError);
  await expect(result).rejects.toMatchObject({
    status: 422,
    errorCode: 'CSV_INVALID_HEADER',
    message: 'The CSV header is invalid.',
    lineNumber: 1,
  });
});

test.each([
  [
    'HTML',
    () =>
      new Response('<p>Server details</p>', {
        status: 502,
        headers: { 'Content-Type': 'text/html' },
      }),
  ],
  [
    'kodsuz JSON',
    () => Response.json({ message: 'Server details' }, { status: 502 }),
  ],
])(
  '%s returns a stable English message instead of the error body',
  async (_, response) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response()));

    await expect(
      requestJson('/imports', importAcceptedSchema),
    ).rejects.toMatchObject({
      status: 502,
      errorCode: 'HTTP_ERROR',
      message: 'The request could not be completed.',
    });
  },
);

test.each([
  [
    'invalid JSON',
    () =>
      new Response('{', { headers: { 'Content-Type': 'application/json' } }),
  ],
  ['JSON outside the contract', () => Response.json({ id: 'invalid' })],
  [
    'HTML',
    () =>
      new Response('<p>Unexpected response</p>', {
        headers: { 'Content-Type': 'text/html' },
      }),
  ],
])('%s rejects successful responses', async (_, response) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response()));

  await expect(
    requestJson('/imports', importAcceptedSchema),
  ).rejects.toMatchObject({
    status: 200,
    errorCode: 'INVALID_API_RESPONSE',
  });
});

test('uses a safe network error message and preserves the abort reason', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn<typeof fetch>()
      .mockRejectedValue(new TypeError('Connection details')),
  );
  await expect(
    requestJson('/imports', importAcceptedSchema),
  ).rejects.toMatchObject({
    status: null,
    errorCode: 'NETWORK_ERROR',
    message: 'Could not connect to the API.',
  });

  const controller = new AbortController();
  const reason = new DOMException('Request cancelled.', 'AbortError');
  controller.abort(reason);
  await expect(
    requestJson('/imports', importAcceptedSchema, {
      signal: controller.signal,
    }),
  ).rejects.toBe(reason);
});
