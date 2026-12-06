import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { Client } from 'pg';
import { In, IsNull, MoreThan, Not, type DataSource } from 'typeorm';
import { WORKER_DATA_SOURCE } from '../database/data-source.js';
import { ImportEntity } from '../database/entities/import.entity.js';
import { importReadyChannel } from '../queue/import-ready-channel.js';
import {
  IMPORT_JOB_NAME,
  IMPORT_QUEUE_NAME,
  type ImportJobData,
} from '../queue/import-queue.module.js';

const publicationPageSize = 100;

@Injectable()
export class ImportQueueService implements OnModuleDestroy {
  private readonly logger = new Logger(ImportQueueService.name);
  private currentScan?: Promise<void>;
  private stopping = false;
  private reconciliationCursor?: string;
  private notifications = false;
  private listener?: Client;
  private listenerConnection?: Promise<void>;
  private wakePending = false;

  constructor(
    @InjectDataSource(WORKER_DATA_SOURCE)
    private readonly dataSource: DataSource,
    @InjectQueue(IMPORT_QUEUE_NAME)
    private readonly queue: Queue<ImportJobData>,
  ) {}

  async enableNotifications(): Promise<void> {
    this.notifications = true;
    await this.connectListener();
  }

  private async connectListener(): Promise<void> {
    if (this.stopping || !this.notifications || this.listener) return;
    if (this.listenerConnection) return this.listenerConnection;

    const listener = new Client({
      connectionTimeoutMillis: 2_000,
      keepAlive: true,
    });
    listener.on('notification', ({ channel }) => {
      if (channel === importReadyChannel) this.wake();
    });
    listener.on('error', () => {
      if (this.listener === listener) {
        this.listener = undefined;
        this.logger.warn('IMPORT_QUEUE_LISTENER_DISCONNECTED');
        void listener.end().catch(() => {});
      }
    });

    listener.on('end', () => {
      if (this.listener === listener) this.listener = undefined;
    });

    this.listenerConnection = (async () => {
      try {
        await listener.connect();
        await listener.query(`LISTEN ${importReadyChannel}`);
        if (this.stopping) await listener.end();
        else this.listener = listener;
      } catch {
        this.logger.warn('IMPORT_QUEUE_LISTENER_UNAVAILABLE');
        await listener.end().catch(() => {});
      }
    })();

    try {
      await this.listenerConnection;
    } finally {
      this.listenerConnection = undefined;
    }
  }

  private wake(): void {
    if (this.wakePending || this.stopping) return;
    this.wakePending = true;
    void Promise.resolve(this.currentScan)
      .catch(() => {})
      .then(async () => {
        this.wakePending = false;
        await this.synchronize();
      })
      .catch(() => this.logger.error('IMPORT_QUEUE_WAKE_SCAN_FAILED'));
  }

  @Cron('*/2 * * * * *', { waitForCompletion: true })
  async synchronize(): Promise<void> {
    if (this.stopping) return;
    void this.connectListener();
    if (this.currentScan) return this.currentScan;

    this.currentScan = this.synchronizePage();
    try {
      await this.currentScan;
    } finally {
      this.currentScan = undefined;
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    await Promise.all([
      this.currentScan,
      this.listenerConnection,
      this.listener?.end(),
    ]);
  }

  private async synchronizePage(): Promise<void> {
    await this.publishPage();
    if (!this.stopping) await this.reconcileFailures();
  }

  private async publishPage(): Promise<void> {
    const imports = this.dataSource.getRepository(ImportEntity);
    let pending: Pick<ImportEntity, 'id'>[];
    try {
      pending = await imports.find({
        select: { id: true },
        where: { queuedAt: IsNull(), status: In(['pending', 'processing']) },
        order: { uploadedAt: 'ASC', id: 'ASC' },
        take: publicationPageSize,
      });
    } catch {
      this.logger.error('IMPORT_QUEUE_SCAN_FAILED');
      return;
    }

    for (const { id } of pending) {
      if (this.stopping) break;

      try {
        await this.queue.add(
          IMPORT_JOB_NAME,
          { importId: id },
          {
            jobId: id,
            removeOnComplete: false,
            removeOnFail: false,
          },
        );
        await imports.update(
          { id, queuedAt: IsNull() },
          { queuedAt: () => 'clock_timestamp()' },
        );
      } catch {
        this.logger.error(`IMPORT_QUEUE_PUBLICATION_FAILED ${id}`);
      }
    }
  }

  private async reconcileFailures(): Promise<void> {
    const imports = this.dataSource.getRepository(ImportEntity);
    const openStatuses = In(['pending', 'processing']);
    let published: Pick<ImportEntity, 'id' | 'activeAttempt'>[];
    try {
      published = await imports.find({
        select: { id: true, activeAttempt: true },
        where: {
          ...(this.reconciliationCursor
            ? { id: MoreThan(this.reconciliationCursor) }
            : {}),
          queuedAt: Not(IsNull()),
          status: openStatuses,
        },
        order: { id: 'ASC' },
        take: publicationPageSize,
      });
    } catch {
      this.logger.error('IMPORT_QUEUE_RECONCILIATION_SCAN_FAILED');
      return;
    }
    this.reconciliationCursor =
      published.length === publicationPageSize
        ? published.at(-1)?.id
        : undefined;

    for (const { id, activeAttempt } of published) {
      if (this.stopping) break;

      try {
        if ((await this.queue.getJobState(id)) !== 'failed') continue;

        await imports.update(
          { id, activeAttempt, status: openStatuses },
          {
            status: 'failed',
            finishedAt: () => 'clock_timestamp()',
            failureCode: 'IMPORT_QUEUE_FAILED',
          },
        );
      } catch {
        this.logger.error(`IMPORT_QUEUE_RECONCILIATION_FAILED ${id}`);
      }
    }
  }
}
