import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DemoAuthConfig } from '../config/env.js';

type HttpRequest = IncomingMessage & { path: string };

const challenge = 'Basic realm="Bulk Data Pipeline Demo", charset="UTF-8"';

export function createDemoAuthMiddleware(config: DemoAuthConfig) {
  const expectedDigest = digest(`${config.username}:${config.password}`);
  const allowedOrigins = config.allowedOrigins;

  return (request: HttpRequest, response: ServerResponse, next: () => void) => {
    const path = request.path.toLowerCase().replace(/\/$/, '');
    const method = request.method;
    if (path === '/api/health' && (method === 'GET' || method === 'HEAD')) {
      next();
      return;
    }

    if (!hasValidCredentials(request.headers.authorization, expectedDigest)) {
      response.setHeader('WWW-Authenticate', challenge);
      sendError(
        response,
        401,
        'DEMO_AUTH_REQUIRED',
        'Demo authentication is required.',
      );
      return;
    }

    if (
      method === 'POST' &&
      path === '/api/imports' &&
      !hasAllowedUploadOrigin(request, allowedOrigins)
    ) {
      sendError(
        response,
        403,
        'DEMO_ORIGIN_FORBIDDEN',
        'The upload request origin is not allowed.',
      );
      return;
    }

    next();
  };
}

function hasValidCredentials(
  authorization: string | undefined,
  expectedDigest: Buffer,
): boolean {
  const token = /^Basic +([a-z0-9+/]+={0,2})$/i.exec(authorization ?? '')?.[1];
  if (!token) return false;

  const credentials = Buffer.from(token, 'base64');
  return (
    credentials.toString('base64') === token &&
    timingSafeEqual(digest(credentials), expectedDigest)
  );
}

function digest(value: string | Buffer): Buffer {
  return createHash('sha256').update(value).digest();
}

function hasAllowedUploadOrigin(
  request: HttpRequest,
  allowedOrigins: ReadonlySet<string>,
): boolean {
  const { origin, 'sec-fetch-site': fetchSite } = request.headers;
  if (origin !== undefined) return allowedOrigins.has(origin);

  return fetchSite !== 'cross-site' && fetchSite !== 'same-site';
}

function sendError(
  response: ServerResponse,
  status: number,
  errorCode: string,
  message: string,
): void {
  response.statusCode = status;
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.end(JSON.stringify({ statusCode: status, errorCode, message }));
}
