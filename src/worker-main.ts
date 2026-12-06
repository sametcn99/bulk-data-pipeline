import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ImportQueueService } from './worker/import-queue.service.js';
import { WorkerModule } from './worker/worker.module.js';

const worker = await NestFactory.createApplicationContext(WorkerModule);
worker.enableShutdownHooks();
await worker.get(ImportQueueService).enableNotifications();

Logger.log('Worker queue connection is ready.', 'Worker');
