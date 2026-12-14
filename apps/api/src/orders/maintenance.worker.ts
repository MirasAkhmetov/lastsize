import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { Logger } from '@lastsize/logger';
import { type Job, Queue, UnrecoverableError, Worker } from 'bullmq';
import { API_ENV, type ApiEnv } from '../config/api-env';
import { APP_LOGGER } from '../logging';
import { PaymentsService } from '../payments/payments.service';
import { bullOptions } from '../sync/sync-queue';
import { OrdersService } from './orders.service';

export const MAINTENANCE_QUEUE = 'maintenance';
const EXPIRE_EVERY_MS = 5 * 60 * 1000;
const PAYMENTS_EVERY_MS = 60 * 1000;

/**
 * Periodic order housekeeping: cancels orders not paid or not confirmed in time, asks the
 * bank about payments it did not report, and sends refunds.
 */
@Injectable()
export class MaintenanceWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private queue: Queue | null = null;
  private worker: Worker | null = null;

  constructor(
    @Inject(API_ENV) private readonly env: ApiEnv,
    @Inject(APP_LOGGER) private readonly logger: Logger,
    private readonly orders: OrdersService,
    private readonly payments: PaymentsService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    this.queue = new Queue(MAINTENANCE_QUEUE, bullOptions(this.env));
    await this.queue.upsertJobScheduler(
      'expire-orders',
      { every: EXPIRE_EVERY_MS },
      { name: 'expire-orders', data: {}, opts: { removeOnComplete: 10, removeOnFail: 50 } },
    );
    if (this.payments.enabled)
      await this.queue.upsertJobScheduler(
        'payments',
        { every: PAYMENTS_EVERY_MS },
        { name: 'payments', data: {}, opts: { removeOnComplete: 10, removeOnFail: 50 } },
      );
    else await this.queue.removeJobScheduler('payments');
    this.worker = new Worker(MAINTENANCE_QUEUE, (job) => this.process(job), {
      ...bullOptions(this.env),
      concurrency: 1,
    });
    this.worker.on('error', (error) =>
      this.logger.warn({ err: error }, 'maintenance worker error'),
    );
    this.worker.on('failed', (job, error) =>
      this.logger.warn({ err: error, name: job?.name }, 'maintenance job failed'),
    );
  }

  async onApplicationShutdown(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
  }

  async process(job: Job): Promise<unknown> {
    if (job.name === 'payments') {
      const synced = await this.payments.reconcile();
      const refunded = await this.payments.processRefunds();
      if (synced || refunded) this.logger.info({ synced, refunded }, 'payments reconciled');
      return { synced, refunded };
    }
    if (job.name !== 'expire-orders') throw new UnrecoverableError(`unknown job ${job.name}`);
    // A payment the bank finished but did not report yet must count before unpaid orders go.
    await this.payments.reconcile();
    const reminded = await this.orders.remindUnconfirmed();
    const cancelled = await this.orders.expireOverdue();
    if (reminded) this.logger.info({ reminded }, 'stores reminded about new orders');
    if (cancelled) this.logger.info({ cancelled }, 'unconfirmed orders cancelled');
    return { cancelled };
  }
}
