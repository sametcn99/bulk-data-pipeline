import 'reflect-metadata';
import process from 'node:process';
import { Processor } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { IMPORT_STORAGE_OPTIONS } from '../../../dist/imports/import-storage.service.js';
import { ImportBatchesRepository } from '../../../dist/imports/repositories/import-batches.repository.js';
import {
  IMPORT_QUEUE_NAME,
  IMPORT_WORKER_OPTIONS,
} from '../../../dist/queue/import-queue.module.js';
import { ImportProcessorService } from '../../../dist/worker/import-processor.service.js';
import { ImportQueueService } from '../../../dist/worker/import-queue.service.js';
import { ImportProcessor } from '../../../dist/worker/import.processor.js';
import { WorkerModule } from '../../../dist/worker/worker.module.js';

const [directory, batchId, finishedId] = process.argv.slice(2);
if (process.env.RECOVERY_REAL_LOCK !== '1') {
  Processor(IMPORT_QUEUE_NAME, {
    ...IMPORT_WORKER_OPTIONS,
    lockDuration: 3_000,
    stalledInterval: 500,
  })(ImportProcessor);
}

const worker = await Test.createTestingModule({ imports: [WorkerModule] })
  .overrideProvider(IMPORT_STORAGE_OPTIONS)
  .useValue({ directory, maxBytes: 256 * 1024 })
  .overrideProvider(ImportQueueService)
  .useValue({})
  .compile();

const batches = worker.get(ImportBatchesRepository);
const writeBatch = batches.writeBatch.bind(batches);
batches.writeBatch = async (batch) => {
  const result = await writeBatch(batch);
  if (batch.importId === batchId && result === 'committed') {
    await waitForTermination('batch-committed');
  }
  return result;
};

const service = worker.get(ImportProcessorService);
const processImport = service.process.bind(service);
service.process = async (id, attempt) => {
  const result = await processImport(id, attempt);
  if (id === finishedId) await waitForTermination('result-committed');
  return result;
};

function waitForTermination(checkpoint) {
  process.send(checkpoint);
  return new Promise(() => {});
}

await worker.init();
worker.enableShutdownHooks();
process.send('ready');
