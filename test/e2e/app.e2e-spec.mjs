import { Buffer } from 'node:buffer';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { request as sendHttp } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from 'vitest';
import { AppModule } from '../../dist/app.module.js';
import { readApiConfig } from '../../dist/config/env.js';
import { DatabaseModule } from '../../dist/database/database.module.js';
import { configureHttp } from '../../dist/http/configure-http.js';
import { IMPORT_STORAGE_OPTIONS } from '../../dist/imports/import-storage.service.js';
import { BullMqMigrations } from '../../dist/queue/bullmq-migrations.js';

const env = {
  DEMO_AUTH_USERNAME: 'sample',
  DEMO_AUTH_PASSWORD: 'sample:password',
  API_PORT: '4000',
  DEMO_ALLOWED_ORIGINS: 'https://demo.example.test, http://127.0.0.1:5174/',
};
const credentialToken = Buffer.from(
  `${env.DEMO_AUTH_USERNAME}:${env.DEMO_AUTH_PASSWORD}`,
).toString('base64');
const authorization = `Basic ${credentialToken}`;
const csvHeader =
  'Customer ID,First Name,Last Name,National ID,Email,Phone,Birth Date,Created Date\n';
const maxBytes = 128;
const insert = vi.fn();
const transaction = vi.fn();
const query = vi.fn();
let app;
let directory;
let http;

beforeAll(async () => {
  class TestDatabaseModule {}
  Module({
    providers: [{ provide: DataSource, useValue: { transaction, query } }],
    exports: [DataSource],
  })(TestDatabaseModule);
  directory = await mkdtemp(join(tmpdir(), 'bulk-data-uploads-e2e-'));
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideModule(DatabaseModule)
    .useModule(TestDatabaseModule)
    .overrideProvider(BullMqMigrations)
    .useValue({})
    .overrideProvider(IMPORT_STORAGE_OPTIONS)
    .useValue({ directory, maxBytes })
    .compile();

  app = moduleRef.createNestApplication({ logger: false });
  configureHttp(app, readApiConfig(env).demoAuth);

  await app.listen(0, '127.0.0.1');
  http = request(app.getHttpServer());
});

beforeEach(() => {
  insert.mockReset().mockResolvedValue({});
  query.mockReset().mockResolvedValue([]);
  transaction.mockReset().mockImplementation((run) => run({ insert }));
});

afterEach(async () => {
  for (const file of await readdir(directory)) {
    await rm(join(directory, file));
  }
});

afterAll(async () => {
  await app?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

function authorizedUpload() {
  return http.post('/api/imports').set('Authorization', authorization);
}

function attachCsv(testRequest, content = csvHeader, filename = 'sample.csv') {
  return testRequest.attach('file', Buffer.from(content), filename);
}

test('applies the same Basic Auth check to REST and static file routes', async () => {
  await http.get('/api/imports').expect(401);
  await http
    .get('/api/imports/735f4805-5dbf-491d-ac3f-155ced5d86ab')
    .expect(401);
  await http
    .get('/api/imports/735f4805-5dbf-491d-ac3f-155ced5d86ab/errors')
    .expect(401);
  await http
    .get('/api/imports/735f4805-5dbf-491d-ac3f-155ced5d86ab/errors.csv')
    .expect(401);
  for (const path of ['/', '/imports/735f4805-5dbf-491d-ac3f-155ced5d86ab']) {
    await http
      .get(path)
      .expect(401)
      .expect(
        'WWW-Authenticate',
        'Basic realm="Bulk Data Pipeline Demo", charset="UTF-8"',
      )
      .expect('Cache-Control', 'no-store')
      .expect(({ body }) => expect(body.errorCode).toBe('DEMO_AUTH_REQUIRED'));
  }
});

test('serves compiled React routes and protected static files from NestJS', async () => {
  const home = await http
    .get('/')
    .set('Authorization', authorization)
    .expect(200)
    .expect('Content-Type', /^text\/html/)
    .expect('Cache-Control', 'private, no-cache');
  const detail = await http
    .get('/imports/735f4805-5dbf-491d-ac3f-155ced5d86ab')
    .set('Authorization', authorization)
    .expect(200)
    .expect('Content-Type', /^text\/html/);
  expect(detail.text).toBe(home.text);
  expect(home.text).toContain('<html lang="en">');
  const script = home.text.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
  const stylesheet = home.text.match(/href="(\/assets\/[^"]+\.css)"/)?.[1];
  expect(script).toBeDefined();
  expect(stylesheet).toBeDefined();
  for (const path of [script, stylesheet]) {
    await http.get(path).expect(401);
    await http
      .get(path)
      .set('Authorization', authorization)
      .set('Accept-Encoding', 'gzip')
      .expect(200)
      .expect('Content-Encoding', 'gzip')
      .expect('Vary', /Authorization.*Accept-Encoding/)
      .expect('Cache-Control', 'private, max-age=31536000, immutable');
  }
  for (const path of ['/unknown', '/assets/unknown.js', '/api/unknown']) {
    await http.get(path).set('Authorization', authorization).expect(404);
  }
  await http.get('/api/health').expect(200, { status: 'ok' });
});

test('serves the OpenAPI document through Scalar after authentication', async () => {
  await http.get('/api/docs').expect(401);
  const { text } = await http
    .get('/api/docs')
    .set('Authorization', authorization)
    .expect(200)
    .expect('Content-Type', /^text\/html/);

  expect(text).toContain('Scalar.createApiReference');
  expect(text).toContain('Check service health');

  const config = text.match(
    /Scalar\.createApiReference\('#app', (\{[\s\S]+\})\)\s*<\/script>/,
  );
  expect(config).not.toBeNull();
  const { content: document } = JSON.parse(config[1]);
  expect(document.openapi).toBe('3.1.0');
  expect(document.security).toEqual([{ DemoBasic: [] }]);
  expect(document.components.securitySchemes.DemoBasic).toMatchObject({
    type: 'http',
    scheme: 'basic',
  });
  expect(document.paths['/api/health'].get.security).toEqual([]);

  for (const [path, method, status, codes] of [
    ['/api/imports', 'post', 202, [202, 400, 401, 403, 413, 422, 500]],
    ['/api/imports', 'get', 200, [200, 400, 401]],
    ['/api/imports/{id}', 'get', 200, [200, 400, 401, 404]],
    ['/api/imports/{id}/errors', 'get', 200, [200, 400, 401, 404]],
    ['/api/imports/{id}/errors.csv', 'get', 200, [200, 400, 401, 404, 409]],
  ]) {
    const operation = document.paths[path][method];
    expect(Object.keys(operation.responses).map(Number)).toEqual(codes);
    const [media] = Object.values(operation.responses[status].content);
    expect(media).toHaveProperty('schema');
    expect(media).toHaveProperty('example');
  }

  const upload = document.paths['/api/imports'].post;
  expect(
    upload.requestBody.content['multipart/form-data'].schema,
  ).toMatchObject({
    required: ['file'],
    properties: { file: { type: 'string', format: 'binary' } },
  });
  expect(upload.responses[202].headers.Location.example).toMatch(
    /^\/api\/imports\//,
  );
  expect(document.paths['/api/imports'].get.parameters).toContainEqual(
    expect.objectContaining({
      name: 'cursor',
      schema: expect.objectContaining({ type: 'string', format: 'uuid' }),
    }),
  );
  expect(
    document.paths['/api/imports/{id}/errors'].get.parameters,
  ).toContainEqual(
    expect.objectContaining({
      name: 'cursor',
      schema: expect.objectContaining({
        type: 'integer',
        minimum: 2,
        maximum: 1_000_001,
      }),
    }),
  );
  expect(
    document.paths['/api/imports/{id}/errors.csv'].get.responses[200].headers[
      'Content-Disposition'
    ].example,
  ).toMatch(/^attachment; filename="import-/);

  const schemas = document.components.schemas;
  expect(schemas.CustomerCsvRow.required).toEqual(csvHeader.trim().split(','));
  expect(schemas.CustomerCsvRow.properties['National ID']).toMatchObject({
    type: 'string',
    pattern: '^[1-9][0-9]{10}$',
  });
  expect(Object.keys(schemas.CustomerCsvRow.properties)).toEqual(
    schemas.CustomerCsvRow.required,
  );
  const summaryMedia =
    document.paths['/api/imports/{id}'].get.responses[200].content[
      'application/json'
    ];
  expect(Object.keys(schemas.ImportSummary.properties).sort()).toEqual(
    Object.keys(summaryMedia.example).sort(),
  );
  expect(schemas.ImportSummary.properties.startedAt).toMatchObject({
    type: ['string', 'null'],
    format: 'date-time',
  });
  expect(Object.keys(schemas.ImportRowError.properties).sort()).toEqual([
    'category',
    'lineNumber',
    'reasons',
    'recordNumber',
  ]);
  expect(schemas.ImportRowError.properties.reasons).toMatchObject({
    minItems: 1,
    items: { $ref: '#/components/schemas/ImportErrorReason' },
  });
  expect(
    upload.responses[422].content['application/json'].examples,
  ).toHaveProperty('CSV_INVALID_HEADER.value.lineNumber', 1);
  expect(upload.responses[202].links.getImport.operationId).toBe(
    document.paths['/api/imports/{id}'].get.operationId,
  );
});

test('returns the same 401 response for invalid credentials and malformed authorization headers', async () => {
  for (const invalid of [
    'Basic ' + Buffer.from('sample:wrong').toString('base64'),
    'Bearer ' + credentialToken,
    'Basic ' + credentialToken + '=',
    'Basic ???',
  ]) {
    const { text, body } = await http
      .get('/')
      .set('Authorization', invalid)
      .expect(401);
    expect(body.errorCode).toBe('DEMO_AUTH_REQUIRED');
    expect(text).not.toContain(invalid);
    expect(text).not.toContain(env.DEMO_AUTH_PASSWORD);
  }

  await http
    .get('/')
    .set('Authorization', `basic ${credentialToken}`)
    .expect(200)
    .expect('Content-Type', /^text\/html/);
});

test('allows unauthenticated GET and HEAD requests to the health check', async () => {
  await http
    .get('/api/health')
    .set('Authorization', 'Basic invalid')
    .expect(200, { status: 'ok' });
  await http.head('/api/health').expect(200);
  await http.post('/api/health').expect(401);
});

test('accepts local API, Vite, and configured origins for uploads', async () => {
  for (const origin of [
    'http://localhost:4000',
    'http://127.0.0.1:4000',
    'http://localhost:5173',
    'http://127.0.0.1:5174',
    'https://demo.example.test',
  ]) {
    await attachCsv(authorizedUpload().set('Origin', origin)).expect(202);
  }

  await attachCsv(authorizedUpload()).expect(202);
});

test('rejects unauthorized uploads and untrusted browser origins', async () => {
  await http
    .post('/api/imports')
    .set('Origin', 'http://localhost:5173')
    .expect(401);

  for (const [header, value] of [
    ['Origin', 'https://anything.example.test'],
    ['Origin', 'http://localhost:3000'],
    ['Origin', 'null'],
    ['Origin', 'http://localhost:5173, https://anything.example.test'],
    ['Sec-Fetch-Site', 'cross-site'],
    ['Sec-Fetch-Site', 'same-site'],
  ]) {
    await http
      .post('/API/IMPORTS/?test=1')
      .set('Authorization', authorization)
      .set(header, value)
      .expect(403)
      .expect(({ body }) =>
        expect(body.errorCode).toBe('DEMO_ORIGIN_FORBIDDEN'),
      );
  }
});

test('stores a valid file at the exact size limit using a UUID', async () => {
  const content =
    csvHeader + 'x'.repeat(maxBytes - Buffer.byteLength(csvHeader));
  const { body } = await attachCsv(
    authorizedUpload(),
    content,
    'Customers.CSV',
  ).expect(202);
  expect(body.id).toMatch(/^[0-9a-f-]{36}$/);
  expect(query).toHaveBeenCalledWith('SELECT pg_notify($1, $2)', [
    'bulk_data_import_ready',
    '',
  ]);
  const key = `${body.id}.csv`;
  expect(insert).toHaveBeenCalledWith(expect.any(Function), {
    id: body.id,
    storageKey: key,
    fileName: 'Customers.CSV',
    fileSizeBytes: String(maxBytes),
    status: 'pending',
    queuedAt: null,
  });
  expect(await readdir(directory)).toEqual([key]);
  expect(await readFile(join(directory, key), 'utf8')).toBe(content);
});

test('cleans up invalid multipart requests and extra form fields', async () => {
  const malformed = authorizedUpload()
    .set('Content-Type', 'multipart/form-data; boundary=broken')
    .send(
      '--broken\r\nContent-Disposition: form-data; name="file"; filename="a.csv"\r\n\r\n' +
        csvHeader,
    );
  for (const upload of [
    authorizedUpload().send('plain'),
    malformed,
    authorizedUpload().attach('other', Buffer.from(csvHeader), 'sample.csv'),
    attachCsv(attachCsv(authorizedUpload())),
    attachCsv(authorizedUpload()).field('extra', 'x'),
  ]) {
    const { body } = await upload.expect(400);
    expect(body.errorCode).toBe('INVALID_MULTIPART');
    expect(await readdir(directory)).toEqual([]);
  }
  expect(transaction).not.toHaveBeenCalled();
});

test('returns 413 for oversized files and 422 for invalid headers', async () => {
  const oversized = await attachCsv(
    authorizedUpload(),
    csvHeader + 'x'.repeat(maxBytes + 1 - Buffer.byteLength(csvHeader)),
  ).expect(413);
  expect(oversized.body.errorCode).toBe('FILE_TOO_LARGE');
  expect(await readdir(directory)).toEqual([]);

  const invalid = await attachCsv(
    authorizedUpload(),
    'invalid,header\n',
  ).expect(422);
  expect(invalid.body.errorCode).toBe('CSV_INVALID_HEADER');
  expect(invalid.body.lineNumber).toBe(1);
  expect(await readdir(directory)).toEqual([]);
  expect(transaction).not.toHaveBeenCalled();
});

test('rejects empty files and invalid CSV names without creating an import', async () => {
  const empty = await attachCsv(authorizedUpload(), '').expect(422);
  expect(empty.body.errorCode).toBe('CSV_EMPTY_FILE');

  for (const name of ['customers.txt', '.csv', `${'é'.repeat(126)}.csv`]) {
    const rejected = await attachCsv(
      authorizedUpload(),
      csvHeader,
      name,
    ).expect(422);
    expect(rejected.body.errorCode).toBe('CSV_INVALID_FILENAME');
  }

  const withPath = await authorizedUpload()
    .set('Content-Type', 'multipart/form-data; boundary=file')
    .send(
      '--file\r\nContent-Disposition: form-data; name="file"; filename="folder/sample.csv"\r\n\r\n' +
        csvHeader +
        '\r\n--file--\r\n',
    )
    .expect(422);
  expect(withPath.body.errorCode).toBe('CSV_INVALID_FILENAME');
  expect(await readdir(directory)).toEqual([]);
  expect(transaction).not.toHaveBeenCalled();
});

test('removes a partial file when the connection is interrupted', async () => {
  const uploading = sendHttp(`${await app.getUrl()}/api/imports`, {
    method: 'POST',
    headers: {
      authorization,
      'content-type': 'multipart/form-data; boundary=interruption',
    },
  });
  uploading.on('error', () => {});
  try {
    uploading.write(
      '--interruption\r\nContent-Disposition: form-data; name="file"; filename="a.csv"\r\n\r\n' +
        csvHeader,
    );
    await expect
      .poll(() => readdir(directory))
      .toEqual([expect.stringMatching(/\.part$/)]);
  } finally {
    uploading.destroy();
  }

  await expect.poll(() => readdir(directory)).toEqual([]);
  expect(transaction).not.toHaveBeenCalled();
});

test('removes files after rejected inserts and preserves them when commit status is unknown', async () => {
  insert.mockRejectedValueOnce(new Error('record rejected'));
  const rejected = await attachCsv(authorizedUpload()).expect(500);
  expect(rejected.body.errorCode).toBe('IMPORT_REGISTRATION_FAILED');
  expect(await readdir(directory)).toEqual([]);

  transaction.mockImplementationOnce(async (run) => {
    await run({ insert });
    throw new Error('commit response was not received');
  });
  const uncertain = await attachCsv(authorizedUpload()).expect(500);
  expect(uncertain.body.errorCode).toBe('IMPORT_COMMIT_UNKNOWN');
  const { storageKey } = insert.mock.lastCall[1];
  expect(await readdir(directory)).toEqual([storageKey]);
  expect(await readFile(join(directory, storageKey), 'utf8')).toBe(csvHeader);
});

test('returns 413 when the upload exceeds the size limit before completion', async () => {
  const { promise, resolve, reject } = Promise.withResolvers();
  const uploading = sendHttp(`${await app.getUrl()}/api/imports`, {
    method: 'POST',
    headers: {
      authorization,
      'content-type': 'multipart/form-data; boundary=limit',
    },
  });
  uploading.once('response', (response) => {
    response.resume();
    resolve(response.statusCode);
  });
  uploading.once('error', reject);
  uploading.setTimeout(2_000, () =>
    uploading.destroy(new Error('413 response was not received.')),
  );

  try {
    uploading.write(
      '--limit\r\nContent-Disposition: form-data; name="file"; filename="a.csv"\r\n\r\n' +
        'x'.repeat(maxBytes + 64),
    );
    expect(await promise).toBe(413);
    expect(await readdir(directory)).toEqual([]);
    expect(transaction).not.toHaveBeenCalled();
  } finally {
    uploading.destroy();
  }
});

test('returns 400 for invalid history queries and UUIDs', async () => {
  for (const query of [
    'limit=0',
    'limit=101',
    'limit=1.5',
    'limit=01',
    'limit=1&limit=2',
    'cursor=invalid',
    'limt=20',
  ]) {
    const { body } = await http
      .get(`/api/imports?${query}`)
      .set('Authorization', authorization)
      .expect(400);
    expect(body.errorCode).toBe('INVALID_IMPORTS_QUERY');
  }

  const { body } = await http
    .get('/api/imports/invalid')
    .set('Authorization', authorization)
    .expect(400);
  expect(body.errorCode).toBe('INVALID_IMPORT_ID');
});

test('returns 400 for invalid cursors, limits, and UUIDs in row-error queries', async () => {
  const path = '/api/imports/735f4805-5dbf-491d-ac3f-155ced5d86ab/errors';
  for (const query of [
    'cursor=',
    'cursor=1',
    'cursor=2.5',
    'cursor=02',
    'cursor=1000002',
    'cursor=2147483648',
    'cursor=2&cursor=3',
    'limit=0',
    'limit=101',
    'limit=20&limit=30',
    'page=2',
  ]) {
    const { body } = await http
      .get(`${path}?${query}`)
      .set('Authorization', authorization)
      .expect(400);
    expect(body.errorCode).toBe('INVALID_IMPORT_ERRORS_QUERY');
  }

  const { body } = await http
    .get('/api/imports/invalid/errors')
    .set('Authorization', authorization)
    .expect(400);
  expect(body.errorCode).toBe('INVALID_IMPORT_ID');
});
