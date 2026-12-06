import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

/** Builds the OpenAPI document shown by Scalar from NestJS decorators. */
export function createOpenApiDocument(app: INestApplication) {
  const config = new DocumentBuilder()
    .setOpenAPIVersion('3.1.0')
    .setTitle('Bulk Data Pipeline API')
    .setVersion('0.1.0')
    .setDescription(
      'Upload CSV files, monitor background imports, and review row errors.',
    )
    .addServer('/', 'Application URL')
    .addBasicAuth(
      {
        type: 'http',
        description: 'Demo account username and password.',
      },
      'DemoBasic',
    )
    .addSecurityRequirements('DemoBasic')
    .addTag(
      'Imports',
      'CSV uploads, import history, progress, and error reports.',
    )
    .addTag('System', 'API availability check.')
    .build();

  return SwaggerModule.createDocument(app, config);
}
