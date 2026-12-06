import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { createPostgresBackend, type PostgresPoolConfig } from 'bullmq';
import { IMPORT_CONCURRENCY } from '../imports/import-limits.js';

export const IMPORT_QUEUE_NAME = 'csv-imports';
export const IMPORT_JOB_NAME = 'process-import';
export type ImportJobData = { importId: string };

const maximumAttempts = 3;
export const IMPORT_WORKER_OPTIONS = {
  autorun: false,
  concurrency: IMPORT_CONCURRENCY,
  lockDuration: 60_000,
  maxStartedAttempts: maximumAttempts,
  maxStalledCount: 2,
};

const connection: PostgresPoolConfig = {
  connectionTimeoutMillis: 5_000,
  keepAlive: true,
  min: 1,
};

@Module({
  imports: [
    BullModule.forRoot({ backendFactory: createPostgresBackend, connection }),
    BullModule.registerQueue({
      name: IMPORT_QUEUE_NAME,
      defaultJobOptions: {
        attempts: maximumAttempts,
        backoff: { type: 'exponential', delay: 1_000 },
      },
    }),
  ],
  exports: [BullModule],
})
export class ImportQueueModule {}
