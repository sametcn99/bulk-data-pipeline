import { randomUUID } from 'node:crypto';
import {
  BullModule,
  Processor,
  WorkerHost,
  getQueueToken,
} from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import {
  createPostgresBackend,
  PostgresQueueBackend,
  Queue,
  Worker,
} from 'bullmq';
import { expect, test } from 'vitest';
import { BullMqMigrations } from '../../dist/queue/bullmq-migrations.js';
import { IMPORT_CONCURRENCY } from '../../dist/imports/import-limits.js';
import { ImportQueueModule } from '../../dist/queue/import-queue.module.js';

test('the NestJS processor completes a job added to the PostgreSQL queue', async () => {
  const migration = await Test.createTestingModule({
    providers: [BullMqMigrations],
  }).compile();
  try {
    await migration.init();
  } finally {
    await migration.close();
  }

  const queueName = `queue-test-${randomUUID()}`;
  class ProbeProcessor extends WorkerHost {
    async process(job) {
      return { result: job.data.value + 1 };
    }
  }
  Processor(queueName)(ProbeProcessor);

  const worker = await Test.createTestingModule({
    imports: [ImportQueueModule, BullModule.registerQueue({ name: queueName })],
    providers: [ProbeProcessor],
  }).compile();

  try {
    await worker.init();
    const queue = worker.get(getQueueToken(queueName));
    const processor = worker.get(ProbeProcessor);
    try {
      expect(queue.getBackend()).toBeInstanceOf(PostgresQueueBackend);
      await processor.worker.waitUntilReady();

      const job = await queue.add('probe', { value: 41 });
      await expect
        .poll(() => job.getState(), { timeout: 4_000 })
        .toBe('completed');
      const completed = await queue.getJob(job.id);
      expect(completed.returnvalue).toEqual({ result: 42 });
    } finally {
      await processor.worker.close();
      await queue.obliterate({ force: true });
    }
  } finally {
    await worker.close();
  }
});

test('two workers share the queue limit of two jobs', async () => {
  const name = `queue-test-${randomUUID()}`;
  const options = { connection: {} };
  const queue = new Queue(name, options, createPostgresBackend);
  const hold = Promise.withResolvers();
  const workers = [];
  let running = 0;
  let peak = 0;
  try {
    await queue.waitUntilReady();
    await queue.setGlobalConcurrency(IMPORT_CONCURRENCY);
    for (let index = 0; index < 2; index++) {
      workers.push(
        new Worker(
          name,
          async () => {
            running++;
            peak = Math.max(peak, running);
            await hold.promise;
            running--;
          },
          { ...options, concurrency: 2 },
          createPostgresBackend,
        ),
      );
    }
    const jobs = await Promise.all(
      Array.from({ length: 4 }, () => queue.add('probe', {})),
    );
    await expect.poll(() => running, { timeout: 4_000 }).toBe(2);
    expect(await queue.getActiveCount()).toBe(2);
    expect(await queue.getWaitingCount()).toBe(2);
    hold.resolve();
    await expect
      .poll(() => queue.getCompletedCount(), { timeout: 4_000 })
      .toBe(jobs.length);
    expect(peak).toBe(2);
  } finally {
    hold.resolve();
    await Promise.all(workers.map((worker) => worker.close()));
    await queue.obliterate({ force: true });
    await queue.close();
  }
});
