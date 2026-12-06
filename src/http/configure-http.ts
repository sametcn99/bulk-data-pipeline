import type { NestExpressApplication } from '@nestjs/platform-express';
import compression from 'compression';
import type { NextFunction, Request, Response } from 'express';
import { fileURLToPath } from 'node:url';
import type { DemoAuthConfig } from '../config/env.js';
import { createApiReference } from './api-reference.js';
import { createDemoAuthMiddleware } from './demo-auth.middleware.js';

export function configureHttp(
  app: NestExpressApplication,
  demoAuth: DemoAuthConfig,
): void {
  app.use(createDemoAuthMiddleware(demoAuth));
  app.use(
    '/api/imports',
    (_request: Request, response: Response, next: NextFunction) => {
      response.setHeader('Cache-Control', 'no-store');
      next();
    },
  );
  app.use('/assets', compression());
  app.useStaticAssets(
    fileURLToPath(new URL('../web/assets/', import.meta.url)),
    {
      prefix: '/assets/',
      index: false,
      redirect: false,
      setHeaders(response, path) {
        if (/-[A-Za-z0-9_-]{8,}\.[^/]+$/.test(path)) {
          response.setHeader(
            'Cache-Control',
            'private, max-age=31536000, immutable',
          );
          response.setHeader('Vary', 'Authorization');
        }
      },
    },
  );

  const webIndex = fileURLToPath(new URL('../web/index.html', import.meta.url));
  const express = app.getHttpAdapter().getInstance();
  express.get(['/', '/imports/:id'], (_request, response) => {
    response.set('Cache-Control', 'private, no-cache');
    response.sendFile(webIndex, { cacheControl: false });
  });
  app.setGlobalPrefix('api');

  const referenceHtml = createApiReference(app);
  express.get('/api/docs', (_request, response) => {
    response.type('html').send(referenceHtml);
  });
}
