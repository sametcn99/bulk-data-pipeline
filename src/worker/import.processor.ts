import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { UnrecoverableError, type Job } from 'bullmq';
import { z } from 'zod';
import {
  IMPORT_JOB_NAME,
  IMPORT_QUEUE_NAME,
  IMPORT_WORKER_OPTIONS,
} from '../queue/import-queue.module.js';
import { ImportProcessorService } from './import-processor.service.js';

const jobData = z.strictObject({ importId: z.uuid() });

@Processor(IMPORT_QUEUE_NAME, IMPORT_WORKER_OPTIONS)
export class ImportProcessor extends WorkerHost {
  private readonly logger = new Logger(ImportProcessor.name);

  constructor(private readonly imports: ImportProcessorService) {
    super();
  }

  async process(job: Job<unknown>) {
    const parsed = jobData.safeParse(job.data);
    if (
      job.name !== IMPORT_JOB_NAME ||
      !parsed.success ||
      job.id !== parsed.data.importId ||
      !Number.isSafeInteger(job.attemptsStarted) ||
      job.attemptsStarted < 1
    ) {
      throw new UnrecoverableError('INVALID_IMPORT_JOB');
    }

    const { importId } = parsed.data;
    try {
      return {
        status: await this.imports.process(importId, job.attemptsStarted),
      };
    } catch {
      this.logger.error(`IMPORT_PROCESSING_FAILED ${importId}`);
      throw new Error('IMPORT_PROCESSING_FAILED');
    }
  }

  @OnWorkerEvent('error')
  onWorkerError(): void {
    this.logger.error('IMPORT_WORKER_ERROR');
  }
}
