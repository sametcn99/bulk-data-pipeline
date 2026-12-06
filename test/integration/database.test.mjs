import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { fork } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { Readable } from 'node:stream';
import { URL, fileURLToPath } from 'node:url';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import { parse } from 'csv-parse/sync';
import request from 'supertest';
import { DataSource, In } from 'typeorm';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from 'vitest';
import { AppModule } from '../../dist/app.module.js';
import { readApiConfig } from '../../dist/config/env.js';
import { WORKER_DATA_SOURCE } from '../../dist/database/data-source.js';
import { CustomerEntity } from '../../dist/database/entities/customer.entity.js';
import { ImportErrorEntity } from '../../dist/database/entities/import-error.entity.js';
import { ImportEntity } from '../../dist/database/entities/import.entity.js';
import { configureHttp } from '../../dist/http/configure-http.js';
import { createOpenApiDocument } from '../../dist/http/openapi.document.js';
import {
  IMPORT_STORAGE_OPTIONS,
  ImportStorageService,
} from '../../dist/imports/import-storage.service.js';
import { ImportBatchesRepository } from '../../dist/imports/repositories/import-batches.repository.js';
import {
  IMPORT_JOB_NAME,
  IMPORT_QUEUE_NAME,
  ImportQueueModule,
} from '../../dist/queue/import-queue.module.js';
import { ImportQueueService } from '../../dist/worker/import-queue.service.js';
import { ImportProcessorService } from '../../dist/worker/import-processor.service.js';
import { ImportProcessor } from '../../dist/worker/import.processor.js';
import { WorkerModule } from '../../dist/worker/worker.module.js';

const auth = { DEMO_AUTH_USERNAME: 'test', DEMO_AUTH_PASSWORD: 'test-local' };
let app;
let dataSource;
let directory;
const batchImportIds = new Set();

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'bulk-data-uploads-integration-'));
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(IMPORT_STORAGE_OPTIONS)
    .useValue({ directory, maxBytes: 256 * 1024 })
    .compile();
  app = moduleRef.createNestApplication();
  configureHttp(app, readApiConfig(auth).demoAuth);
  await app.init();
  dataSource = moduleRef.get(DataSource);
});
afterAll(async () => {
  await app?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

afterEach(async () => {
  if (!batchImportIds.size) return;

  const ids = In([...batchImportIds]);
  await dataSource.transaction(async (manager) => {
    await manager.delete(ImportErrorEntity, { importId: ids });
    await manager.delete(CustomerEntity, { importId: ids });
    await manager.delete(ImportEntity, { id: ids });
  });
  batchImportIds.clear();
});

async function assertConstraint(queryRunner, operation, expected) {
  await queryRunner.startTransaction();

  try {
    await assert.rejects(operation, (error) => {
      for (const [key, value] of Object.entries(expected)) {
        assert.equal(error.driverError?.[key], value);
      }
      return true;
    });
  } finally {
    await queryRunner.rollbackTransaction();
  }
}

test('enforces entity identity, status, and counter rules in PostgreSQL', async () => {
  const importId = randomUUID();
  const nationalId = randomInt(10_000_000_000, 98_999_999_999);
  const rollback = new Error('Test verilerini geri al.');
  const customer = {
    importId,
    customerId: 'ortak-referans',
    firstName: 'Sample',
    lastName: 'Customer',
    nationalId: String(nationalId),
    email: 'sample@example.test',
    phone: '+12025550123',
    birthDate: '2000-01-01',
    createdDate: '2026-01-01',
  };

  await assert.rejects(
    dataSource.transaction(async (manager) => {
      const imports = manager.getRepository(ImportEntity);
      const customers = manager.getRepository(CustomerEntity);
      await imports.insert({
        id: importId,
        fileName: 'test.csv',
        storageKey: `${importId}.csv`,
        fileSizeBytes: '128',
      });
      await customers.insert({ ...customer });
      await assertConstraint(
        manager.queryRunner,
        () => customers.insert({ ...customer }),
        { code: '23505', constraint: 'customers_national_id_key' },
      );
      await assertConstraint(
        manager.queryRunner,
        () => customers.insert({ ...customer, nationalId: null }),
        { code: '23502', column: 'national_id' },
      );
      await customers.insert({
        ...customer,
        nationalId: String(nationalId + 1),
        email: "O'Hara+test@example.test",
      });
      const rows = await customers.find({
        where: { importId },
        select: { customerId: true },
      });
      assert.deepEqual(
        rows.map((row) => row.customerId),
        [customer.customerId, customer.customerId],
      );

      await assertConstraint(
        manager.queryRunner,
        () =>
          imports.update(importId, {
            lastRecordNumber: 2,
            processedRecords: 1,
          }),
        { code: '23514', constraint: 'imports_count_balance_check' },
      );
      await assertConstraint(
        manager.queryRunner,
        () => imports.update(importId, { status: 'invalid_status' }),
        { code: '23514', constraint: 'imports_status_check' },
      );

      const nextCustomer = { ...customer, nationalId: String(nationalId + 2) };
      for (const [fields, constraint] of [
        [{ customerId: '\u00a0' }, 'customers_required_text_check'],
        [{ firstName: 'Sample\t' }, 'customers_required_text_check'],
        [{ nationalId: '01234567890' }, 'customers_national_id_format_check'],
        [{ email: 'a..b@example.test' }, 'customers_email_format_check'],
        [
          { email: `${'a'.repeat(65)}@example.test` },
          'customers_email_format_check',
        ],
        [{ phone: '+1234567' }, 'customers_phone_format_check'],
        [{ birthDate: '2027-01-01' }, 'customers_date_order_check'],
        [{ createdDate: 'infinity' }, 'customers_dates_range_check'],
      ]) {
        await assertConstraint(
          manager.queryRunner,
          () => customers.insert({ ...nextCustomer, ...fields }),
          { code: '23514', constraint },
        );
      }

      for (const [fields, constraint] of [
        [{ storageKey: 'other.csv' }, 'imports_file_metadata_check'],
        [{ fileName: '../test.csv' }, 'imports_file_metadata_check'],
        [{ fileSizeBytes: '536870913' }, 'imports_file_metadata_check'],
        [{ lastRecordNumber: 2 }, 'imports_checkpoint_check'],
        [{ queuedAt: new Date('2000-01-01') }, 'imports_times_check'],
        [{ status: 'processing' }, 'imports_workflow_check'],
        [{ status: 'completed' }, 'imports_workflow_check'],
        [{ failureLineNumber: 2 }, 'imports_failure_metadata_check'],
      ]) {
        await assertConstraint(
          manager.queryRunner,
          () => imports.update(importId, fields),
          { code: '23514', constraint },
        );
      }

      const { importId: owner, ...rejectedRecord } = customer;
      const errors = manager.getRepository(ImportErrorEntity);
      const rowError = {
        importId: owner,
        recordNumber: 3,
        lineNumber: 4,
        category: 'invalid',
        reasonCodes: ['EMAIL_REQUIRED'],
        rejectedRecord: { ...rejectedRecord, email: '' },
      };
      for (const [fields, constraint] of [
        [{ lineNumber: 2 }, 'import_errors_position_bounds_check'],
        [{ reasonCodes: [null] }, 'import_errors_reasons_match_category_check'],
        [
          { reasonCodes: ['UNKNOWN_CODE'] },
          'import_errors_reasons_match_category_check',
        ],
        [
          { category: 'duplicate' },
          'import_errors_reasons_match_category_check',
        ],
        [{ rejectedRecord: { email: '' } }, 'import_errors_payload_check'],
        [
          { rejectedRecord: { ...rejectedRecord, email: null } },
          'import_errors_payload_check',
        ],
        [
          {
            reasonCodes: ['CSV_COLUMN_COUNT'],
            rejectedRecord: ['missing', 42],
          },
          'import_errors_payload_check',
        ],
      ]) {
        await assertConstraint(
          manager.queryRunner,
          () => errors.insert({ ...rowError, ...fields }),
          { code: '23514', constraint },
        );
      }
      await errors.insert(rowError);
      throw rollback;
    }),
    (error) => error === rollback,
  );

  assert.equal(
    await dataSource.getRepository(ImportEntity).findOneBy({ id: importId }),
    null,
  );
});

test('makes the database row and same-UUID file available after a CSV upload', async () => {
  const content =
    'Customer ID,First Name,Last Name,National ID,Email,Phone,Birth Date,Created Date\n' +
    '001,Sample,Customer,12345678901,sample@example.test,+12025550123,2000-01-01,2026-01-01\n';
  const { body, headers } = await request(app.getHttpServer())
    .post('/api/imports')
    .auth(auth.DEMO_AUTH_USERNAME, auth.DEMO_AUTH_PASSWORD)
    .attach('file', Buffer.from(content), 'customer.csv')
    .expect(202);
  assert.match(body.id, /^[0-9a-f-]{36}$/);
  const imports = dataSource.getRepository(ImportEntity);

  try {
    const row = await imports.findOneByOrFail({ id: body.id });
    assert.equal(row.status, 'pending');
    assert.equal(row.queuedAt, null);
    assert.equal(row.fileName, 'customer.csv');
    assert.equal(row.fileSizeBytes, String(Buffer.byteLength(content)));
    assert.equal(row.storageKey, `${body.id}.csv`);
    assert.deepEqual(await readdir(directory), [row.storageKey]);
    assert.equal(
      await readFile(join(directory, row.storageKey), 'utf8'),
      content,
    );

    assert.equal(headers.location, `/api/imports/${body.id}`);
    await authorizedGet(headers.location).expect(200, {
      id: body.id,
      fileName: 'customer.csv',
      uploadedAt: row.uploadedAt.toISOString(),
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
    });
    const { body: list } = await authorizedGet('/api/imports').expect(200);
    assert.ok(list.items.some((entry) => entry.id === body.id));
  } finally {
    await imports.delete(body.id);
  }
});

function authorizedGet(path) {
  return request(app.getHttpServer())
    .get(path)
    .auth(auth.DEMO_AUTH_USERNAME, auth.DEMO_AUTH_PASSWORD);
}

test('paginates recent uploads deterministically across matching and microsecond timestamps', async () => {
  const imports = dataSource.getRepository(ImportEntity);
  const [firstId, secondId, thirdId, fourthId, newId] = Array.from(
    { length: 5 },
    () => randomUUID(),
  )
    .sort()
    .reverse();
  const startedAt = new Date('2100-01-01T00:00:01Z');
  const finishedAt = new Date('2100-01-01T01:00:00Z');
  const fixtures = [
    {
      id: firstId,
      uploadedAt: '2100-01-01T00:00:00.000003Z',
      status: 'completed',
      totalRecords: 3,
      processedRecords: 3,
      successfulRecords: 3,
      finishedAt,
    },
    {
      id: secondId,
      uploadedAt: '2100-01-01T00:00:00.000002Z',
      status: 'partially_completed',
      totalRecords: 3,
      processedRecords: 3,
      successfulRecords: 1,
      invalidRecords: 1,
      duplicateRecords: 1,
      finishedAt,
    },
    {
      id: thirdId,
      uploadedAt: '2100-01-01T00:00:00.000002Z',
      status: 'failed',
      failureCode: 'CSV_INVALID_SYNTAX',
      failureLineNumber: 21,
      finishedAt,
    },
    {
      id: fourthId,
      uploadedAt: '2100-01-01T00:00:00.000001Z',
      status: 'processing',
    },
    {
      id: newId,
      uploadedAt: '2100-01-01T00:00:00.000004Z',
      status: 'pending',
    },
  ];

  async function insertFixture({ id, uploadedAt, ...fields }) {
    await imports
      .createQueryBuilder()
      .insert()
      .values({
        id,
        uploadedAt: () => ':fixtureTime',
        storageKey: `${id}.csv`,
        fileName: 'test.csv',
        fileSizeBytes: '123',
        lastRecordNumber: (fields.processedRecords ?? 0) + 1,
        ...(fields.status !== 'pending' && { startedAt, activeAttempt: 1 }),
        ...fields,
      })
      .setParameter('fixtureTime', uploadedAt)
      .execute();
  }

  try {
    for (const fixture of fixtures.slice(0, 4)) await insertFixture(fixture);
    const { body: first } = await authorizedGet('/api/imports?limit=2').expect(
      200,
    );
    assert.deepEqual(
      first.items.map(({ id }) => id),
      [firstId, secondId],
    );
    assert.equal(first.nextCursor, secondId);
    assert.equal(first.items[0].status, 'completed');
    assert.equal(first.items[1].status, 'partially_completed');
    assert.equal(first.items[1].duplicateRecords, 1);

    await insertFixture(fixtures[4]);
    const newest = await authorizedGet('/api/imports?limit=1').expect(200);
    assert.equal(newest.body.items[0].id, newId);

    const { body: second } = await authorizedGet(
      `/api/imports?limit=2&cursor=${first.nextCursor}`,
    ).expect(200);
    assert.deepEqual(
      second.items.map(({ id }) => id),
      [thirdId, fourthId],
    );
    assert.equal(second.items[0].status, 'failed');
    assert.equal(second.items[0].failureCode, 'CSV_INVALID_SYNTAX');
    assert.equal(second.items[0].failureLineNumber, 21);
    assert.equal(second.items[1].status, 'processing');
    assert.equal(second.items[1].startedAt, '2100-01-01T00:00:01.000Z');
    assert.ok(
      second.items.every((entry) => !Object.hasOwn(entry, 'storageKey')),
    );

    await expect(
      imports.update(thirdId, {
        failureCode: 'Temporary file under /app/uploads.',
      }),
    ).rejects.toMatchObject({
      driverError: {
        code: '23514',
        constraint: 'imports_failure_metadata_check',
      },
    });
  } finally {
    await imports.delete({ id: In(fixtures.map(({ id }) => id)) });
  }
});

test('returns 404 for unknown import UUIDs and 400 for unknown cursors', async () => {
  const id = randomUUID();
  const detail = await authorizedGet(`/api/imports/${id}`).expect(404);
  assert.equal(detail.body.errorCode, 'IMPORT_NOT_FOUND');
  const errors = await authorizedGet(`/api/imports/${id}/errors`).expect(404);
  assert.equal(errors.body.errorCode, 'IMPORT_NOT_FOUND');
  const csv = await authorizedGet(`/api/imports/${id}/errors.csv`).expect(404);
  assert.equal(csv.body.errorCode, 'IMPORT_NOT_FOUND');

  const page = await authorizedGet(`/api/imports?cursor=${id}`).expect(400);
  assert.equal(page.body.errorCode, 'INVALID_IMPORT_CURSOR');
});

test('creates one PostgreSQL queue job after two publish interruptions', async () => {
  const imports = dataSource.getRepository(ImportEntity);
  const id = randomUUID();
  const queueName = `publication-test-${id}`;
  const queueToken = getQueueToken(queueName);
  const repository = {
    find: (options) =>
      imports.find({ ...options, where: { ...options.where, id } }),
    update: vi.fn((criteria, values) => imports.update(criteria, values)),
  };
  const context = await Test.createTestingModule({
    imports: [ImportQueueModule, BullModule.registerQueue({ name: queueName })],
    providers: [
      ImportQueueService,
      { provide: getQueueToken(IMPORT_QUEUE_NAME), useExisting: queueToken },
      {
        provide: getDataSourceToken(WORKER_DATA_SOURCE),
        useValue: { getRepository: () => repository },
      },
    ],
  })
    .setLogger({ log() {}, error() {}, warn() {} })
    .compile();

  const queue = context.get(queueToken);
  const publisher = context.get(ImportQueueService);
  const add = vi.spyOn(queue, 'add');

  try {
    await imports.insert({
      id,
      storageKey: `${id}.csv`,
      fileName: 'yayin.csv',
      fileSizeBytes: '128',
    });
    await queue.waitUntilReady();

    add.mockRejectedValueOnce(
      new Error('Connection interrupted before reaching the queue.'),
    );
    await publisher.synchronize();
    expect((await imports.findOneByOrFail({ id })).queuedAt).toBeNull();
    expect(await queue.getJob(id)).toBeUndefined();

    repository.update.mockRejectedValueOnce(
      new Error('Connection interrupted before marking the job.'),
    );
    await publisher.synchronize();
    expect((await imports.findOneByOrFail({ id })).queuedAt).toBeNull();
    const firstJob = await queue.getJob(id);
    expect(firstJob.name).toBe(IMPORT_JOB_NAME);
    expect(firstJob.data).toEqual({ importId: id });
    expect(firstJob.opts).toMatchObject({
      jobId: id,
      removeOnComplete: false,
      removeOnFail: false,
    });

    await Promise.all([publisher.synchronize(), publisher.synchronize()]);
    const published = await imports.findOneByOrFail({ id });
    expect(published.queuedAt).toBeInstanceOf(Date);
    expect(published.status).toBe('pending');
    expect(await queue.getWaitingCount()).toBe(1);
    expect((await queue.getJob(id)).timestamp).toBe(firstJob.timestamp);
    expect(add).toHaveBeenCalledTimes(3);

    await publisher.synchronize();
    expect(add).toHaveBeenCalledTimes(3);
    expect((await imports.findOneByOrFail({ id })).queuedAt).toEqual(
      published.queuedAt,
    );
  } finally {
    try {
      await queue.obliterate({ force: true });
    } finally {
      await context.close();
      await imports.delete(id);
    }
  }
});

async function createProcessingImport(fields = {}) {
  const id = randomUUID();
  await dataSource.getRepository(ImportEntity).insert({
    id,
    storageKey: `${id}.csv`,
    fileName: 'batch.csv',
    fileSizeBytes: '128',
    status: 'processing',
    activeAttempt: 1,
    startedAt: () => 'clock_timestamp()',
    ...fields,
  });
  batchImportIds.add(id);
  return id;
}

function customerRow(recordNumber, nationalId, fields = {}) {
  return {
    kind: 'valid',
    recordNumber,
    lineNumber: recordNumber + 1,
    fields: {
      customerId: 'ortak-referans',
      firstName: 'Sample',
      lastName: 'Customer',
      nationalId,
      email: 'sample@example.test',
      phone: '+12025550123',
      birthDate: '2000-01-01',
      createdDate: '2026-01-01',
      ...fields,
    },
  };
}

function importProgress(id) {
  return dataSource.getRepository(ImportEntity).findOneByOrFail({ id });
}

test('distinguishes duplicates within and across batches while keeping the first valid customer', async () => {
  const importId = await createProcessingImport();
  const repository = new ImportBatchesRepository(dataSource);
  const nationalId = String(randomInt(10_000_000_000, 98_999_999_999));
  const otherNationalId = String(Number(nationalId) + 1);
  const invalid = customerRow(2, nationalId, { firstName: 'Raw\0Name' });
  const winner = customerRow(3, nationalId, {
    firstName: '  First customer  ',
  });
  const duplicate = customerRow(4, nationalId, { firstName: 'Repeat' });
  const malformed = {
    kind: 'invalid',
    recordNumber: 6,
    lineNumber: 9,
    reason: 'CSV_COLUMN_COUNT',
    values: ['missing', 'alan'],
  };
  const firstBatch = {
    importId,
    attempt: 1,
    expectedLastRecordNumber: 1,
    rows: [invalid, winner, duplicate, customerRow(5, otherNationalId)],
  };
  const firstWrites = await Promise.all([
    repository.writeBatch(firstBatch),
    repository.writeBatch(firstBatch),
  ]);
  expect(firstWrites.sort()).toEqual(['committed', 'stale']);
  expect(await repository.writeBatch(firstBatch)).toBe('stale');
  expect(
    await repository.writeBatch({
      ...firstBatch,
      expectedLastRecordNumber: 5,
      rows: [malformed, { ...customerRow(7, nationalId), lineNumber: 12 }],
    }),
  ).toBe('committed');

  const customers = await dataSource.getRepository(CustomerEntity).find({
    where: { importId },
    order: { nationalId: 'ASC' },
  });
  expect(
    customers.map(({ nationalId, firstName, customerId }) => ({
      nationalId,
      firstName,
      customerId,
    })),
  ).toEqual([
    { nationalId, firstName: 'First customer', customerId: 'ortak-referans' },
    {
      nationalId: otherNationalId,
      firstName: 'Sample',
      customerId: 'ortak-referans',
    },
  ]);
  const errors = await dataSource.getRepository(ImportErrorEntity).find({
    where: { importId },
    order: { recordNumber: 'ASC' },
  });
  expect(errors).toMatchObject([
    {
      recordNumber: 2,
      lineNumber: 3,
      category: 'invalid',
      reasonCodes: ['FIRST_NAME_INVALID_CHARACTER'],
      rejectedRecord: { firstName: 'Raw�Name' },
    },
    {
      recordNumber: 4,
      lineNumber: 5,
      category: 'duplicate',
      reasonCodes: ['NATIONAL_ID_DUPLICATE'],
      rejectedRecord: duplicate.fields,
    },
    {
      recordNumber: 6,
      lineNumber: 9,
      category: 'invalid',
      reasonCodes: ['CSV_COLUMN_COUNT'],
      rejectedRecord: malformed.values,
    },
    {
      recordNumber: 7,
      lineNumber: 12,
      category: 'duplicate',
      reasonCodes: ['NATIONAL_ID_DUPLICATE'],
    },
  ]);
  expect(await importProgress(importId)).toMatchObject({
    lastRecordNumber: 7,
    processedRecords: 6,
    successfulRecords: 2,
    invalidRecords: 2,
    duplicateRecords: 2,
  });
});

test('writes one customer for a shared National ID across concurrent transactions', async () => {
  const first = await createProcessingImport();
  const second = await createProcessingImport();
  const repository = new ImportBatchesRepository(dataSource);
  const nationalId = String(randomInt(10_000_000_000, 98_999_999_999));
  const otherNationalId = String(Number(nationalId) + 1);
  const arrivals = new Set();
  const ready = new EventEmitter();
  const subscriber = {
    async afterQuery({ query, parameters, queryRunner }) {
      if (
        !query.endsWith('FOR UPDATE') ||
        !parameters?.some((id) => id === first || id === second)
      )
        return;
      expect(queryRunner.isTransactionActive).toBe(true);
      arrivals.add(queryRunner);
      if (arrivals.size === 2) {
        ready.emit('bothTransactions');
      } else {
        await once(ready, 'bothTransactions', {
          signal: globalThis.AbortSignal.timeout(3000),
        });
      }
    },
  };
  dataSource.subscribers.push(subscriber);
  try {
    const results = await Promise.allSettled([
      repository.writeBatch({
        importId: first,
        attempt: 1,
        expectedLastRecordNumber: 1,
        rows: [customerRow(2, nationalId), customerRow(3, otherNationalId)],
      }),
      repository.writeBatch({
        importId: second,
        attempt: 1,
        expectedLastRecordNumber: 1,
        rows: [customerRow(2, otherNationalId), customerRow(3, nationalId)],
      }),
    ]);
    expect(results).toEqual([
      { status: 'fulfilled', value: 'committed' },
      { status: 'fulfilled', value: 'committed' },
    ]);
    expect(arrivals.size).toBe(2);
  } finally {
    dataSource.subscribers.splice(
      dataSource.subscribers.indexOf(subscriber),
      1,
    );
  }

  const ids = In([first, second]);
  const customers = await dataSource
    .getRepository(CustomerEntity)
    .find({ where: { importId: ids } });
  expect(customers.map((row) => row.nationalId).sort()).toEqual([
    nationalId,
    otherNationalId,
  ]);
  const winner = customers[0].importId;
  const loser = winner === first ? second : first;
  expect(await importProgress(winner)).toMatchObject({
    processedRecords: 2,
    successfulRecords: 2,
    duplicateRecords: 0,
  });
  expect(await importProgress(loser)).toMatchObject({
    processedRecords: 2,
    successfulRecords: 0,
    duplicateRecords: 2,
  });
  expect(
    await dataSource.getRepository(ImportErrorEntity).findBy({ importId: ids }),
  ).toMatchObject([
    { importId: loser, category: 'duplicate' },
    { importId: loser, category: 'duplicate' },
  ]);
});

test('prevents stale attempts from writing and rolls back all writes when counter updates fail', async () => {
  const importId = await createProcessingImport({
    activeAttempt: 2,
  });
  const repository = new ImportBatchesRepository(dataSource);
  const nationalId = String(randomInt(10_000_000_000, 99_999_999_999));
  const batch = {
    importId,
    attempt: 2,
    expectedLastRecordNumber: 1,
    rows: [
      customerRow(2, nationalId),
      customerRow(3, nationalId, { email: '' }),
    ],
  };
  const assertNoWrites = async () => {
    expect(
      await dataSource.getRepository(CustomerEntity).countBy({ importId }),
    ).toBe(0);
    expect(
      await dataSource.getRepository(ImportErrorEntity).countBy({ importId }),
    ).toBe(0);
    expect(await importProgress(importId)).toMatchObject({
      activeAttempt: 2,
      lastRecordNumber: 1,
      processedRecords: 0,
      successfulRecords: 0,
      invalidRecords: 0,
      duplicateRecords: 0,
    });
  };

  expect(await repository.writeBatch({ ...batch, attempt: 1 })).toBe('stale');
  await assertNoWrites();

  const rejectProgress = {
    listenTo: () => ImportEntity,
    beforeUpdate({ entity }) {
      if (entity?.processedRecords === 2) entity.successfulRecords = 0;
    },
  };
  dataSource.subscribers.push(rejectProgress);
  try {
    await expect(repository.writeBatch(batch)).rejects.toMatchObject({
      driverError: { code: '23514', constraint: 'imports_count_balance_check' },
    });
    await assertNoWrites();
  } finally {
    dataSource.subscribers.splice(
      dataSource.subscribers.indexOf(rejectProgress),
      1,
    );
  }
  expect(await repository.writeBatch(batch)).toBe('committed');
  expect(await importProgress(importId)).toMatchObject({
    lastRecordNumber: 3,
    processedRecords: 2,
    successfulRecords: 1,
    invalidRecords: 1,
    duplicateRecords: 0,
  });
});

describe('BullMQ CSV consumer', () => {
  const header =
    'Customer ID,First Name,Last Name,National ID,Email,Phone,Birth Date,Created Date\n';
  const uploaded = new Set();
  let worker;
  let queue;
  let processor;

  beforeAll(async () => {
    worker = await Test.createTestingModule({ imports: [WorkerModule] })
      .overrideProvider(IMPORT_STORAGE_OPTIONS)
      .useValue({ directory, maxBytes: 256 * 1024 })
      .overrideProvider(ImportQueueService)
      .useValue({})
      .compile();
    await worker.init();
    queue = worker.get(getQueueToken(IMPORT_QUEUE_NAME));
    processor = worker.get(ImportProcessor);
  });

  afterEach(async () => {
    for (const id of uploaded) {
      await queue.remove(id);
      await rm(join(directory, `${id}.csv`), { force: true });
    }
    uploaded.clear();
  });

  afterAll(async () => {
    await worker?.close();
  });

  function csvLine(nationalId, email = 'test@example.test') {
    return `1,Sample,Customer,${nationalId},${email},+12025550123,2000-01-01,2026-01-01\n`;
  }

  async function upload(content, fileName = 'worker.csv') {
    const { body } = await request(app.getHttpServer())
      .post('/api/imports')
      .auth(auth.DEMO_AUTH_USERNAME, auth.DEMO_AUTH_PASSWORD)
      .attach('file', Buffer.from(content), fileName)
      .expect(202);
    uploaded.add(body.id);
    batchImportIds.add(body.id);
    return body.id;
  }

  function enqueue(importId) {
    return queue.add(IMPORT_JOB_NAME, { importId }, { jobId: importId });
  }

  async function summary(id) {
    return (await authorizedGet(`/api/imports/${id}`).expect(200)).body;
  }

  async function completedJob(job) {
    await expect
      .poll(() => job.getState(), { timeout: 4_000 })
      .toBe('completed');
    const entry = await summary(job.id);
    expect((await queue.getJob(job.id)).returnvalue).toEqual({
      status: entry.status,
    });
    expect(Date.parse(entry.startedAt)).toBeGreaterThanOrEqual(
      Date.parse(entry.uploadedAt),
    );
    expect(Date.parse(entry.finishedAt)).toBeGreaterThanOrEqual(
      Date.parse(entry.startedAt),
    );
    return entry;
  }

  test('processes concurrent CSV imports and writes multiple batches', async () => {
    const seed = randomInt(10_000_000_000, 98_999_990_000);
    const shared = csvLine(seed);
    const many = Array.from({ length: 1_000 }, (_, index) =>
      csvLine(seed + index + 1),
    ).join('');
    const firstId = await upload(header + shared + many);
    const secondId = await upload(
      header + shared + csvLine(seed + 1_001) + csvLine(seed + 1_002, ''),
    );
    const batches = worker.get(ImportBatchesRepository);
    const writeBatch = batches.writeBatch.bind(batches);
    const entered = new Set();
    const release = Promise.withResolvers();
    const observed = vi
      .spyOn(batches, 'writeBatch')
      .mockImplementation(async (batch) => {
        if (
          [firstId, secondId].includes(batch.importId) &&
          !entered.has(batch.importId)
        ) {
          entered.add(batch.importId);
          await release.promise;
        }
        return writeBatch(batch);
      });

    try {
      const jobs = await Promise.all([enqueue(firstId), enqueue(secondId)]);
      try {
        expect(processor.worker.concurrency).toBe(2);
        await expect.poll(() => entered.size, { timeout: 4_000 }).toBe(2);
        const progress = await Promise.all([
          summary(firstId),
          summary(secondId),
        ]);
        for (const entry of progress) {
          expect(entry).toMatchObject({
            status: 'processing',
            processedRecords: 0,
            totalRecords: null,
            finishedAt: null,
          });
          expect(entry.startedAt).toBeTypeOf('string');
        }
        const { body } = await authorizedGet(
          `/api/imports/${firstId}/errors.csv`,
        ).expect(409);
        expect(body.errorCode).toBe('IMPORT_ERROR_REPORT_NOT_READY');
      } finally {
        release.resolve();
      }

      const [first, second] = await Promise.all(jobs.map(completedJob));
      expect(first).toMatchObject({
        totalRecords: 1_001,
        processedRecords: 1_001,
        invalidRecords: 0,
      });
      expect(second).toMatchObject({
        status: 'partially_completed',
        totalRecords: 3,
        processedRecords: 3,
        invalidRecords: 1,
      });
      expect(first.successfulRecords + second.successfulRecords).toBe(1_002);
      expect(first.duplicateRecords + second.duplicateRecords).toBe(1);
      const customers = dataSource.getRepository(CustomerEntity);
      expect(
        await customers.countBy({
          importId: In([firstId, secondId]),
          nationalId: String(seed),
        }),
      ).toBe(1);
      expect(
        observed.mock.calls.map(([batch]) => [
          batch.importId,
          batch.rows.length,
        ]),
      ).toEqual(
        expect.arrayContaining([
          [firstId, 1_000],
          [firstId, 1],
          [secondId, 3],
        ]),
      );
    } finally {
      release.resolve();
      observed.mockRestore();
    }
  });

  test.each([
    ['all valid', 'completed', null, 1, 1, 0, null],
    ['all rejected', 'failed', 'CSV_NO_SUCCESSFUL_RECORDS', 1, 0, 1, null],
    ['empty after header', 'failed', 'CSV_EMPTY', 0, 0, 0, null],
    ['invalid later', 'failed', 'CSV_INVALID_SYNTAX', null, 0, 0, 2],
    ['deleted file', 'failed', 'IMPORT_FILE_MISSING', null, 0, 0, null],
  ])(
    '%s writes the result to the API for the file',
    async (
      _,
      status,
      failureCode,
      totalRecords,
      successfulRecords,
      invalidRecords,
      failureLineNumber,
    ) => {
      const nationalId = randomInt(10_000_000_000, 99_999_999_999);
      let content = header + csvLine(nationalId);
      if (failureCode === 'CSV_EMPTY') content = header;
      if (failureCode === 'CSV_NO_SUCCESSFUL_RECORDS')
        content = header + csvLine(nationalId, 'invalid');

      const id = await upload(content);
      const filePath = join(directory, `${id}.csv`);
      if (failureCode === 'CSV_INVALID_SYNTAX')
        await writeFile(filePath, header + '"unterminated');
      if (failureCode === 'IMPORT_FILE_MISSING') await rm(filePath);

      const job = await enqueue(id);
      expect(await completedJob(job)).toMatchObject({
        status,
        failureCode,
        totalRecords,
        successfulRecords,
        invalidRecords,
        failureLineNumber,
        processedRecords: successfulRecords + invalidRecords,
        duplicateRecords: 0,
      });
    },
  );

  test('preserves batches committed before a file error', async () => {
    const seed = randomInt(10_000_000_000, 98_999_990_000);
    const firstBatch = Array.from({ length: 1_000 }, (_, index) =>
      csvLine(seed + index),
    ).join('');
    const longRow = csvLine(seed + 1_001).replace('Sample', 'X'.repeat(15_000));
    const content = header + firstBatch + longRow.repeat(8);
    const id = await upload(content);
    await writeFile(join(directory, `${id}.csv`), content + '"unterminated');

    expect(await completedJob(await enqueue(id))).toMatchObject({
      status: 'failed',
      totalRecords: null,
      processedRecords: 1_000,
      successfulRecords: 1_000,
      failureCode: 'CSV_INVALID_SYNTAX',
      failureLineNumber: 1_010,
    });
    expect(
      await dataSource.getRepository(CustomerEntity).countBy({ importId: id }),
    ).toBe(1_000);
  });

  test('paginates multiline CSV errors completely in record order with safe fields', async () => {
    const nationalId = randomInt(10_000_000_000, 99_999_999_999);
    const validRow = csvLine(nationalId);
    const multiLine = csvLine(nationalId, '')
      .replace('Sample', '"Hidden name\nSecond row"')
      .replace('+12025550123', '');
    const id = await upload(
      header + validRow + multiLine + validRow + 'missing,column\n',
    );
    const other = await upload(header + 'other,import\n'.repeat(21));
    const path = `/api/imports/${id}/errors`;
    await authorizedGet(path).expect(200, { items: [], nextCursor: null });
    await completedJob(await enqueue(id));
    await completedJob(await enqueue(other));

    const expected = [
      {
        recordNumber: 3,
        lineNumber: 3,
        category: 'invalid',
        reasons: [
          { code: 'EMAIL_REQUIRED', message: 'Email is required.' },
          { code: 'PHONE_REQUIRED', message: 'Phone number is required.' },
        ],
      },
      {
        recordNumber: 4,
        lineNumber: 5,
        category: 'duplicate',
        reasons: [
          {
            code: 'NATIONAL_ID_DUPLICATE',
            message: 'This National ID has already been recorded.',
          },
        ],
      },
      {
        recordNumber: 5,
        lineNumber: 6,
        category: 'invalid',
        reasons: [
          {
            code: 'CSV_COLUMN_COUNT',
            message: 'The row must contain all eight expected columns.',
          },
        ],
      },
    ];
    const { body: first } = await authorizedGet(`${path}?limit=1`).expect(200);
    expect(first).toEqual({ items: [expected[0]], nextCursor: 3 });
    const { body: second } = await authorizedGet(
      `${path}?limit=1&cursor=${first.nextCursor}`,
    ).expect(200);
    expect(second).toEqual({ items: [expected[1]], nextCursor: 4 });
    await authorizedGet(`${path}?limit=1&cursor=${second.nextCursor}`).expect(
      200,
      {
        items: [expected[2]],
        nextCursor: null,
      },
    );
    await authorizedGet(`${path}?cursor=5`).expect(200, {
      items: [],
      nextCursor: null,
    });
    await authorizedGet(`${path}?limit=100&cursor=2`).expect(200, {
      items: expected,
      nextCursor: null,
    });

    const otherPath = `/api/imports/${other}/errors`;
    const { body: defaultPage } = await authorizedGet(otherPath).expect(200);
    expect(defaultPage.items.map(({ recordNumber }) => recordNumber)).toEqual(
      Array.from({ length: 20 }, (_, index) => index + 2),
    );
    expect(defaultPage.nextCursor).toBe(21);
    const { body: defaultLast } = await authorizedGet(
      `${otherPath}?cursor=21`,
    ).expect(200);
    expect(defaultLast.items.map(({ recordNumber }) => recordNumber)).toEqual([
      22,
    ]);
    expect(defaultLast.nextCursor).toBeNull();
  });

  test('streams paginated CSV errors in order with English reasons', async () => {
    const nationalId = randomInt(10_000_000_000, 99_999_999_999);
    const valid = csvLine(nationalId);
    const invalid = csvLine(nationalId, '')
      .replace('Sample', '"Hidden name\nSecond row"')
      .replace('+12025550123', 'invalid');
    const id = await upload(
      header + valid + invalid + valid + 'raw,record\n'.repeat(1_103),
    );
    const path = `/api/imports/${id}/errors`;
    const pending = await authorizedGet(`${path}.csv`).expect(409);
    expect(pending.body.errorCode).toBe('IMPORT_ERROR_REPORT_NOT_READY');
    expect(pending.headers['content-disposition']).toBeUndefined();
    expect((await completedJob(await enqueue(id))).status).toBe(
      'partially_completed',
    );

    const items = [];
    let search = '?limit=100';
    for (let page = 0; page < 12; page++) {
      const { body } = await authorizedGet(path + search).expect(200);
      items.push(...body.items);
      if (page === 11) expect(body.nextCursor).toBeNull();
      else expect(body.nextCursor).toBeTypeOf('number');
      search = `?limit=100&cursor=${body.nextCursor}`;
    }
    expect(items).toHaveLength(1_105);

    const { text } = await authorizedGet(`${path}.csv`)
      .expect(200)
      .expect('Content-Type', 'text/csv; charset=utf-8')
      .expect(
        'Content-Disposition',
        `attachment; filename="import-${id}-errors.csv"`,
      )
      .expect('Cache-Control', 'no-store')
      .expect('Transfer-Encoding', 'chunked');
    const [columns, ...rows] = parse(text);
    expect(columns).toEqual([
      'Source Line',
      'Logical Record',
      'category',
      'Reason Codes',
      'Descriptions',
    ]);
    expect(rows).toEqual(
      items.map((item) => [
        String(item.lineNumber),
        String(item.recordNumber),
        item.category,
        item.reasons.map(({ code }) => code).join(', '),
        item.reasons.map(({ message }) => message).join(', '),
      ]),
    );
    expect(text).toContain('"EMAIL_REQUIRED, PHONE_INVALID_FORMAT"');
    expect(text).toContain(
      'Phone number must contain 8–15 digits after the + sign.',
    );
    expect(text).toMatch(/\r\n$/);
    expect(text).not.toContain('Hidden name');
    expect(text).not.toContain('raw,record');
    expect(text).not.toContain(String(nationalId));

    const clean = await upload(header + csvLine(nationalId + 1));
    expect((await completedJob(await enqueue(clean))).status).toBe('completed');
    const empty = await authorizedGet(
      `/api/imports/${clean}/errors.csv`,
    ).expect(200);
    expect(parse(empty.text)).toEqual([columns]);
  });

  test('allows saved errors from a failed import to be downloaded as CSV', async () => {
    const id = await upload(header + 'missing,column\n');
    expect((await completedJob(await enqueue(id))).status).toBe('failed');
    const { text } = await authorizedGet(
      `/api/imports/${id}/errors.csv`,
    ).expect(200);
    expect(parse(text).slice(1)).toEqual([
      [
        '2',
        '2',
        'invalid',
        'CSV_COLUMN_COUNT',
        'The row must contain all eight expected columns.',
      ],
    ]);
  });

  test('keeps the Scalar example aligned with its summary, paginated errors, and CSV', async () => {
    const { paths } = createOpenApiDocument(app);
    const description = paths['/api/imports'].post.requestBody.description;
    const content = description.match(/```csv\n([\s\S]+)\n```/)[1];
    const documentedSummary =
      paths['/api/imports/{id}'].get.responses[200].content['application/json']
        .example;

    await upload(header);
    const id = await upload(content, documentedSummary.fileName);
    const actual = await completedJob(await enqueue(id));
    expect(actual).toEqual({
      ...documentedSummary,
      id,
      uploadedAt: actual.uploadedAt,
      startedAt: actual.startedAt,
      finishedAt: actual.finishedAt,
    });
    const { body: history } = await authorizedGet(
      '/api/imports?limit=1',
    ).expect(200);
    expect(history).toEqual({ items: [actual], nextCursor: id });

    const errorsPath = '/api/imports/{id}/errors';
    const { body: errors } = await authorizedGet(
      `/api/imports/${id}/errors?limit=1`,
    ).expect(200);
    expect(errors).toEqual(
      paths[errorsPath].get.responses[200].content['application/json'].example,
    );
    const { text } = await authorizedGet(
      `/api/imports/${id}/errors.csv`,
    ).expect(200);
    expect(text).toBe(
      paths[`${errorsPath}.csv`].get.responses[200].content['text/csv'].example,
    );
  });

  test('retries transient errors after a delay and reports queue failure at the limit', async () => {
    const seed = randomInt(10_000_000_000, 98_999_990_000);
    const firstBatch = Array.from({ length: 1_000 }, (_, index) =>
      csvLine(seed + index),
    ).join('');
    const id = await upload(header + firstBatch + csvLine(seed + 1_000));
    const batches = worker.get(ImportBatchesRepository);
    const original = batches.writeBatch.bind(batches);
    const attempts = [];
    const writeBatch = vi
      .spyOn(batches, 'writeBatch')
      .mockImplementation((batch) => {
        if (batch.importId === id && batch.expectedLastRecordNumber === 1_001) {
          attempts.push(batch.attempt);
          return Promise.reject(new Error('Sample customer content'));
        }
        return original(batch);
      });

    try {
      const synchronizer = new ImportQueueService(dataSource, queue);
      await synchronizer.synchronize();
      const job = await queue.getJob(id);
      expect(job.opts).toMatchObject({
        attempts: 3,
        backoff: { type: 'exponential', delay: 1_000 },
      });
      await expect
        .poll(() => job.getState(), { timeout: 4_000 })
        .toBe('delayed');
      await synchronizer.synchronize();
      const intermediate = await summary(id);
      expect(intermediate).toMatchObject({
        status: 'processing',
        processedRecords: 1_000,
        finishedAt: null,
      });
      await expect
        .poll(() => job.getState(), { timeout: 8_000 })
        .toBe('failed');
      expect(attempts).toEqual([1, 2, 3]);
      expect((await queue.getJob(id)).failedReason).toBe(
        'IMPORT_PROCESSING_FAILED',
      );
      expect((await summary(id)).status).toBe('processing');

      await new ImportQueueService(dataSource, queue).synchronize();
      const failed = await summary(id);
      expect(failed).toMatchObject({
        status: 'failed',
        failureCode: 'IMPORT_QUEUE_FAILED',
        processedRecords: 1_000,
        successfulRecords: 1_000,
        totalRecords: null,
        startedAt: intermediate.startedAt,
      });
      expect(failed.finishedAt).toBeTypeOf('string');
    } finally {
      writeBatch.mockRestore();
    }
  }, 14_000);

  test('prevents a stale attempt from writing EOF after a new attempt takes over', async () => {
    const id = await upload(header);
    const service = worker.get(ImportProcessorService);
    const storage = worker.get(ImportStorageService);
    const { promise: reached, resolve: ready } = Promise.withResolvers();
    const { promise: released, resolve: release } = Promise.withResolvers();
    const originalOpen = storage.open.bind(storage);
    const open = vi.spyOn(storage, 'open').mockImplementationOnce((key) => {
      const original = originalOpen(key);
      return Readable.from(
        (async function* () {
          for await (const chunk of original) yield chunk;
          ready();
          await released;
        })(),
      );
    });

    const first = service.process(id, 1);
    try {
      await Promise.race([reached, first]);
      const firstStart = (await summary(id)).startedAt;
      expect(firstStart).toBeTypeOf('string');
      expect(await service.process(id, 2)).toBe('failed');
      const terminal = await summary(id);
      expect(terminal).toMatchObject({
        status: 'failed',
        failureCode: 'CSV_EMPTY',
        startedAt: firstStart,
      });
      release();
      expect(await first).toBe('stale');
      expect(await summary(id)).toEqual(terminal);
    } finally {
      release();
      await first;
      open.mockRestore();
    }
  });

  test.each(['same file', 'old checkpoint', 'changed file'])(
    'Resume from byte checkpoint: %s',
    async (scenario) => {
      const changed = scenario === 'changed file';
      const legacy = scenario === 'old checkpoint';
      const seed = randomInt(10_000_000_000, 98_999_990_000);
      const rows = Array.from({ length: 1_001 }, (_, index) =>
        csvLine(seed + index).replace(
          'Sample',
          index === 0 ? '"First\r\nRow"' : 'Sample',
        ),
      );
      const content = '\uFEFF' + header.replace('\n', '\r\n') + rows.join('');
      const id = await upload(content);
      const service = worker.get(ImportProcessorService);
      const batches = worker.get(ImportBatchesRepository);
      const storage = worker.get(ImportStorageService);
      const write = batches.writeBatch.bind(batches);
      const interrupted = vi
        .spyOn(batches, 'writeBatch')
        .mockImplementationOnce(async (batch) => {
          expect(await write(batch)).toBe('committed');
          throw new Error('Interrupted');
        });
      try {
        await expect(service.process(id, 1)).rejects.toThrow('Interrupted');
      } finally {
        interrupted.mockRestore();
      }
      if (changed)
        await writeFile(
          join(directory, `${id}.csv`),
          content.replace('First', 'Final'),
        );

      if (legacy) {
        await dataSource
          .getRepository(ImportEntity)
          .update(id, { resumeState: null });
      }

      const open = vi.spyOn(storage, 'open');
      try {
        expect(await service.process(id, 2)).toBe(
          changed ? 'failed' : 'completed',
        );
        if (changed) {
          expect(open).not.toHaveBeenCalled();
          expect(await summary(id)).toMatchObject({
            processedRecords: 1_000,
            failureCode: 'IMPORT_FILE_CHANGED',
          });
        } else {
          expect(open).toHaveBeenCalledWith(
            `${id}.csv`,
            legacy
              ? 0
              : Buffer.byteLength(content) - Buffer.byteLength(rows[1_000]),
          );
          expect(await summary(id)).toMatchObject({
            processedRecords: 1_001,
            successfulRecords: 1_001,
          });
        }
      } finally {
        open.mockRestore();
      }
    },
  );

  const realRecoveryTiming = process.env.RECOVERY_REAL_LOCK === '1';
  test(
    'Checkpoint and unreported result are preserved in the new worker after SIGKILL',
    {
      timeout: realRecoveryTiming ? 140_000 : 22_000,
    },
    async () => {
      const seed = randomInt(10_000_000_000, 98_999_990_000);
      const rows = Array.from({ length: 1_000 }, (_, index) =>
        csvLine(seed + index, index === 0 ? '' : undefined),
      ).join('');
      const batchId = await upload(
        header + rows + csvLine(seed + 1) + csvLine(seed + 1_000),
      );
      const finishedId = await upload(header + csvLine(seed + 1_001));
      const children = [];
      const startWorker = (...checkpoints) => {
        const path = fileURLToPath(
          new URL('./fixtures/recovery-worker.mjs', import.meta.url),
        );
        const child = fork(path, [directory, ...checkpoints], { execArgv: [] });
        const signals = new Set();
        child.on('message', (message) => signals.add(message));
        children.push(child);
        return { child, signals };
      };
      const waitForSignal = ({ signals }, message) =>
        expect.poll(() => signals.has(message), { timeout: 6_000 }).toBe(true);
      const terminate = async (child, signal) => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const exited = once(child, 'exit');
        child.kill(signal);
        return exited;
      };

      await processor.worker.pause();
      try {
        const interrupted = startWorker(batchId, finishedId);
        await waitForSignal(interrupted, 'ready');
        const batchJob = await enqueue(batchId);
        const finishedJob = await enqueue(finishedId);
        await Promise.all([
          waitForSignal(interrupted, 'batch-committed'),
          waitForSignal(interrupted, 'result-committed'),
        ]);
        const checkpoint = await summary(batchId);
        const terminal = await summary(finishedId);
        expect(checkpoint).toMatchObject({
          status: 'processing',
          processedRecords: 1_000,
          successfulRecords: 999,
          invalidRecords: 1,
          duplicateRecords: 0,
          totalRecords: null,
        });
        expect(terminal).toMatchObject({
          status: 'completed',
          processedRecords: 1,
        });
        expect(await batchJob.getState()).toBe('active');
        expect(await finishedJob.getState()).toBe('active');
        expect(await terminate(interrupted.child, 'SIGKILL')).toEqual([
          null,
          'SIGKILL',
        ]);

        const restarted = startWorker();
        expect(restarted.child.pid).not.toBe(interrupted.child.pid);
        await waitForSignal(restarted, 'ready');
        await Promise.all(
          [batchJob, finishedJob].map((job) =>
            expect
              .poll(() => job.getState(), {
                timeout: realRecoveryTiming ? 120_000 : 10_000,
              })
              .toBe('completed'),
          ),
        );

        expect(await summary(batchId)).toMatchObject({
          status: 'partially_completed',
          startedAt: checkpoint.startedAt,
          totalRecords: 1_002,
          processedRecords: 1_002,
          successfulRecords: 1_000,
          invalidRecords: 1,
          duplicateRecords: 1,
        });
        expect(await importProgress(batchId)).toMatchObject({
          activeAttempt: 2,
          lastRecordNumber: 1_003,
        });
        expect(await summary(finishedId)).toEqual(terminal);
        expect((await queue.getJob(finishedId)).returnvalue).toEqual({
          status: 'completed',
        });
        expect((await queue.getJob(finishedId)).attemptsStarted).toBe(2);
        expect(
          await dataSource
            .getRepository(CustomerEntity)
            .countBy({ importId: batchId }),
        ).toBe(1_000);
        const errors = await dataSource.getRepository(ImportErrorEntity).find({
          where: { importId: batchId },
          order: { recordNumber: 'ASC' },
        });
        expect(errors).toMatchObject([
          { recordNumber: 2, category: 'invalid' },
          { recordNumber: 1_002, category: 'duplicate' },
        ]);
        expect(await terminate(restarted.child, 'SIGTERM')).toEqual([
          null,
          'SIGTERM',
        ]);
      } finally {
        for (const child of children) await terminate(child, 'SIGKILL');
        await processor.worker.resume();
      }
    },
  );
});
