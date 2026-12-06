import type { INestApplication } from '@nestjs/common';
import { renderApiReference } from '@scalar/client-side-rendering';
import { createOpenApiDocument } from './openapi.document.js';

export function createApiReference(app: INestApplication): string {
  return renderApiReference({
    cdn: 'https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.86.0',
    pageTitle: 'Bulk Data Pipeline API docs',
    config: {
      forceDarkModeState: 'dark',
      hideDarkModeToggle: true,
      content: createOpenApiDocument(app),
    },
  });
}
