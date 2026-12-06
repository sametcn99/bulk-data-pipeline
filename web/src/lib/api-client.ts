import { z } from 'zod';

const apiErrorSchema = z.object({
  errorCode: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/),
  message: z.string().trim().min(1).max(512),
  lineNumber: z.int().min(1).optional(),
});

export class ApiError extends Error {
  constructor(
    readonly status: number | null,
    readonly errorCode: string,
    message: string,
    readonly lineNumber?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function requestJson<T>(
  path: `/${string}`,
  schema: z.ZodType<T>,
  options: RequestInit = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set('Accept', 'application/json');

  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      ...options,
      headers,
      credentials: 'same-origin',
      mode: 'same-origin',
    });
  } catch {
    options.signal?.throwIfAborted();
    throw new ApiError(null, 'NETWORK_ERROR', 'Could not connect to the API.');
  }

  const contentType = response.headers.get('Content-Type');
  let rawBody: string | undefined;
  if (isJson(contentType)) {
    try {
      rawBody = await response.text();
    } catch {
      // Keep processing with an empty body and let the response decoder handle it.
    }
  }
  options.signal?.throwIfAborted();
  return decodeResponse(response.status, contentType, rawBody, schema);
}

export type UploadProgress = { sent: false; percent: number } | { sent: true };

export function uploadFormJson<T>(
  path: `/${string}`,
  schema: z.ZodType<T>,
  body: FormData,
  signal: AbortSignal,
  onProgress: (progress: UploadProgress) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    xhr.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress({
          sent: false,
          percent: Math.min(
            100,
            Math.floor((event.loaded / event.total) * 100),
          ),
        });
      }
    });
    xhr.upload.addEventListener('load', () => onProgress({ sent: true }));
    xhr.addEventListener('load', () => {
      try {
        resolve(
          decodeResponse(
            xhr.status,
            xhr.getResponseHeader('Content-Type'),
            xhr.responseText,
            schema,
          ),
        );
      } catch (error) {
        reject(error);
      }
    });
    xhr.addEventListener('error', () => {
      reject(
        new ApiError(null, 'NETWORK_ERROR', 'Could not connect to the API.'),
      );
    });
    xhr.addEventListener('abort', () => reject(signal.reason));
    xhr.addEventListener('loadend', () =>
      signal.removeEventListener('abort', abort),
    );
    xhr.open('POST', `/api${path}`);
    xhr.setRequestHeader('Accept', 'application/json');
    signal.addEventListener('abort', abort, { once: true });
    xhr.send(body);
  });
}

function isJson(header: string | null) {
  const contentType = header?.split(';', 1)[0].trim().toLowerCase();
  return contentType === 'application/json' || contentType?.endsWith('+json');
}

function decodeResponse<T>(
  status: number,
  contentType: string | null,
  rawBody: string | undefined,
  schema: z.ZodType<T>,
): T {
  let data: unknown;
  if (rawBody && isJson(contentType)) {
    try {
      data = JSON.parse(rawBody);
    } catch {
      // Ignore malformed JSON and let the response decoder create a safe error.
    }
  }
  if (status < 200 || status >= 300) {
    const failure = apiErrorSchema.safeParse(data);
    if (!failure.success) {
      throw new ApiError(
        status,
        'HTTP_ERROR',
        'The request could not be completed.',
      );
    }
    const { errorCode, message, lineNumber } = failure.data;
    throw new ApiError(status, errorCode, message, lineNumber);
  }

  const result = schema.safeParse(data);
  if (!result.success) {
    throw new ApiError(
      status,
      'INVALID_API_RESPONSE',
      'The server returned an unexpected response.',
    );
  }
  return result.data;
}
