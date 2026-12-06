import { InjectQueue } from '@nestjs/bullmq';
import { Logger, Module, type OnModuleInit } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import {
  WORKER_DATA_SOURCE,
  dataSourceOptions,
} from '../database/data-source.js';
import { IMPORT_CONCURRENCY } from '../imports/import-limits.js';
import { ImportStorageModule } from '../imports/import-storage.module.js';
import { ImportBatchesRepository } from '../imports/repositories/import-batches.repository.js';
import {
  IMPORT_QUEUE_NAME,
  ImportQueueModule,
} from '../queue/import-queue.module.js';
import { ImportQueueService } from './import-queue.service.js';
import { ImportProcessor } from './import.processor.js';
import { ImportProcessorService } from './import-processor.service.js';

@Module({
  imports: [
    TypeOrmModule.forRoot({
      ...dataSourceOptions,
      name: WORKER_DATA_SOURCE,
      retryAttempts: 1,
    }),
    ImportQueueModule,
    ImportStorageModule,
    ScheduleModule.forRoot(),
  ],
  providers: [
    ImportBatchesRepository,
    ImportQueueService,
    ImportProcessor,
    ImportProcessorService,
  ],
})
export class WorkerModule implements OnModuleInit {
  private readonly logger = new Logger(WorkerModule.name);

  constructor(
    @InjectQueue(IMPORT_QUEUE_NAME) private readonly queue: Queue,
    private readonly processor: ImportProcessor,
  ) {}

  async onModuleInit(): Promise<void> {
    this.queue.on('error', () =>
      this.logger.error('IMPORT_QUEUE_CONNECTION_ERROR'),
    );
    await this.queue.waitUntilReady();
    await this.queue.setGlobalConcurrency(IMPORT_CONCURRENCY);
    await this.processor.worker.waitUntilReady();
    void this.processor.worker
      .run()
      .catch(() => this.logger.error('IMPORT_QUEUE_WORKER_RUN_FAILED'));
  }
}
