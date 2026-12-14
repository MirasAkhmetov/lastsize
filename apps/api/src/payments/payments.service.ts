import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  and,
  asc,
  type Database,
  eq,
  inArray,
  lt,
  orders,
  payments,
  refunds,
  sellerOrders,
  sql,
  type Transaction,
} from '@lastsize/db';
import { CONFIRM_WITHIN_HOURS } from '@lastsize/domain';
import type { Logger } from '@lastsize/logger';
import { API_ENV, type ApiEnv } from '../config/api-env';
import { DATABASE } from '../infrastructure/infrastructure.module';
import { APP_LOGGER } from '../logging';
import { NotificationsService } from '../notifications/notifications.service';
import { applySellerOrderTransition } from '../orders/seller-order-transitions';
import { RateLimiterService } from '../security/rate-limiter.service';
import {
  InvalidCallbackError,
  PAYMENT_PROVIDER,
  type PaymentProvider,
  ProviderError,
} from './payment-provider';

type Notice = Awaited<ReturnType<NotificationsService['create']>>;

/** A buyer may open the bank's page this often per order (each opening is a new attempt). */
const PAY_ATTEMPTS = { name: 'pay:order', limit: 10, windowSeconds: 60 * 60 };
const CHECKS = { name: 'pay:check', limit: 30, windowSeconds: 60 * 60 };
/** Attempts the buyer left unfinished are asked about after this long, then given up on. */
const RECONCILE_AFTER = '2 minutes';
const ABANDON_AFTER = '24 hours';
const BATCH = 50;
/** Refund retries: 1, 2, 4 … minutes, at most 6 hours apart; after 10 tries a person looks. */
const MAX_REFUND_ATTEMPTS = 10;

/**
 * Online card payments. The flow: an attempt is written here first, then registered with the
 * provider; the buyer pays on the provider's page; a callback (or the buyer coming back, or
 * the periodic check) makes us ask the provider for the result and apply it once.
 *
 * Money is applied exactly once per attempt (row lock + status check). A payment that is no
 * longer needed (the order expired meanwhile, or was paid twice) is refunded automatically.
 */
@Injectable()
export class PaymentsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(API_ENV) private readonly env: ApiEnv,
    @Inject(APP_LOGGER) private readonly logger: Logger,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly notifications: NotificationsService,
    private readonly rateLimiter: RateLimiterService,
  ) {}

  get enabled(): boolean {
    return this.env.PAYMENTS_PROVIDER !== 'none';
  }

  // ───────────────────────── starting a payment ─────────────────────────

  /** The goods of an order waiting for payment. Returns the bank page to send the buyer to. */
  async payForOrder(orderId: string): Promise<string> {
    await this.rateLimiter.consume(PAY_ATTEMPTS, orderId);
    const [order] = await this.db
      .select({ number: orders.number })
      .from(orders)
      .where(eq(orders.id, orderId));
    const [due] = (
      await this.db.execute<{ amount: string | null }>(sql`
        SELECT sum(items_total) AS amount FROM seller_orders
        WHERE order_id = ${orderId} AND status = 'AWAITING_PAYMENT'`)
    ).rows;
    const amount = Number(due?.amount ?? 0);
    if (!order || amount <= 0) throw new ConflictException('Заказ уже оплачен или отменён');
    return this.start({
      orderId,
      sellerOrderId: null,
      purpose: 'GOODS',
      amount,
      description: `LastSize, заказ №${order.number}`,
      returnUrl: `${this.env.PUBLIC_SITE_URL}/orders/${order.number}?paid=1`,
    });
  }

  /** The courier price a store entered for an online order. */
  async payForDelivery(orderId: string, sellerOrderId: string): Promise<string> {
    await this.rateLimiter.consume(PAY_ATTEMPTS, sellerOrderId);
    const [part] = await this.db
      .select({
        number: orders.number,
        status: sellerOrders.status,
        courierFee: sellerOrders.courierFee,
        deliveryPaidAt: sellerOrders.deliveryPaidAt,
        paymentMode: orders.paymentMode,
      })
      .from(sellerOrders)
      .innerJoin(orders, eq(orders.id, sellerOrders.orderId))
      .where(and(eq(sellerOrders.id, sellerOrderId), eq(sellerOrders.orderId, orderId)));
    if (!part) throw new NotFoundException('Заказ не найден');
    if (
      part.paymentMode !== 'ONLINE' ||
      part.status !== 'CONFIRMED' ||
      !part.courierFee ||
      part.deliveryPaidAt
    )
      throw new ConflictException('Доставка уже оплачена или не нужна');
    return this.start({
      orderId,
      sellerOrderId,
      purpose: 'DELIVERY',
      amount: part.courierFee,
      description: `LastSize, доставка заказа №${part.number}`,
      returnUrl: `${this.env.PUBLIC_SITE_URL}/orders/${part.number}?paid=1`,
    });
  }

  private async start(input: {
    orderId: string;
    sellerOrderId: string | null;
    purpose: 'GOODS' | 'DELIVERY';
    amount: number;
    description: string;
    returnUrl: string;
  }): Promise<string> {
    // Our row first: whatever happens at the provider, the attempt can be found and checked.
    const [attempt] = await this.db
      .insert(payments)
      .values({
        orderId: input.orderId,
        sellerOrderId: input.sellerOrderId,
        purpose: input.purpose,
        provider: this.provider.name,
        amount: input.amount,
      })
      .returning({ id: payments.id });
    try {
      const created = await this.provider.createPayment({
        paymentId: attempt!.id,
        amount: input.amount,
        description: input.description,
        returnUrl: input.returnUrl,
      });
      await this.db
        .update(payments)
        .set({ providerPaymentId: created.providerPaymentId })
        .where(eq(payments.id, attempt!.id));
      return created.redirectUrl;
    } catch (error) {
      await this.db.update(payments).set({ status: 'FAILED' }).where(eq(payments.id, attempt!.id));
      this.logger.warn(
        { err: error, paymentId: attempt!.id, provider: this.provider.name },
        'payment provider refused to create a payment',
      );
      throw new ServiceUnavailableException('Оплата временно недоступна');
    }
  }

  // ───────────────────────── learning the outcome ─────────────────────────

  /**
   * A provider's server-to-server notification. Only authenticates and identifies the
   * payment; the outcome is then read from the provider itself.
   */
  async handleCallback(
    providerName: string,
    headers: Record<string, string | string[] | undefined>,
    rawBody: Buffer,
  ): Promise<void> {
    if (!this.enabled || providerName !== this.provider.name)
      throw new NotFoundException('Неизвестный платёжный сервис');
    let providerPaymentId: string;
    try {
      ({ providerPaymentId } = this.provider.parseCallback(headers, rawBody));
    } catch (error) {
      if (error instanceof InvalidCallbackError || error instanceof SyntaxError) {
        this.logger.warn({ provider: providerName }, 'payment callback with a bad signature');
        throw new UnauthorizedException('Подпись не прошла проверку');
      }
      throw error;
    }
    const [attempt] = await this.db
      .select({ id: payments.id })
      .from(payments)
      .where(
        and(
          eq(payments.provider, this.provider.name),
          eq(payments.providerPaymentId, providerPaymentId),
        ),
      );
    if (!attempt) throw new NotFoundException('Платёж не найден');
    await this.sync(attempt.id);
  }

  /** The buyer came back from the bank's page: check their order's open attempts now. */
  async checkOrder(orderId: string): Promise<void> {
    if (!this.enabled) return;
    await this.rateLimiter.consume(CHECKS, orderId);
    const open = await this.db
      .select({ id: payments.id })
      .from(payments)
      .where(and(eq(payments.orderId, orderId), eq(payments.status, 'PENDING')));
    for (const attempt of open) await this.sync(attempt.id);
  }

  /**
   * Worker: attempts nobody told us about yet (lost callbacks, closed tabs) are asked about;
   * very old ones are given up on.
   */
  async reconcile(): Promise<number> {
    if (!this.enabled) return 0;
    await this.db
      .update(payments)
      .set({ status: 'EXPIRED' })
      .where(
        and(
          eq(payments.status, 'PENDING'),
          lt(payments.createdAt, sql`now() - ${sql.raw(`interval '${ABANDON_AFTER}'`)}`),
        ),
      );
    const open = await this.db
      .select({ id: payments.id })
      .from(payments)
      .where(
        and(
          eq(payments.status, 'PENDING'),
          lt(payments.createdAt, sql`now() - ${sql.raw(`interval '${RECONCILE_AFTER}'`)}`),
        ),
      )
      .orderBy(asc(payments.createdAt))
      .limit(BATCH);
    let changed = 0;
    for (const attempt of open) if (await this.sync(attempt.id).catch(() => false)) changed += 1;
    return changed;
  }

  /** Asks the provider about one attempt and applies the answer. True when something changed. */
  async sync(paymentId: string): Promise<boolean> {
    const [attempt] = await this.db.select().from(payments).where(eq(payments.id, paymentId));
    if (!attempt || attempt.status !== 'PENDING' || !attempt.providerPaymentId) return false;
    const result = await this.provider.getPayment(attempt.providerPaymentId);
    if (result.state === 'PENDING') return false;
    if (result.state === 'FAILED') {
      await this.db
        .update(payments)
        .set({ status: 'FAILED' })
        .where(and(eq(payments.id, paymentId), eq(payments.status, 'PENDING')));
      return true;
    }
    if (result.amount !== attempt.amount)
      this.logger.error(
        { paymentId, expected: attempt.amount, received: result.amount },
        'payment amount differs from the provider record; refunding it',
      );
    const notices = await this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select({ status: payments.status })
        .from(payments)
        .where(eq(payments.id, paymentId))
        .for('update');
      if (locked?.status !== 'PENDING') return null;
      await tx
        .update(payments)
        .set({ status: 'PAID', paidAt: sql`now()` })
        .where(eq(payments.id, paymentId));
      const created: Notice[] = [];
      const applied =
        result.amount === attempt.amount &&
        (attempt.purpose === 'GOODS'
          ? await this.applyGoods(tx, attempt.orderId, created)
          : await this.applyDelivery(tx, attempt.sellerOrderId!, attempt.amount, created));
      if (!applied)
        await tx.insert(refunds).values({
          paymentId,
          sellerOrderId: attempt.sellerOrderId,
          // Whatever the bank actually took goes back.
          amount: result.amount,
          reason: 'payment.notNeeded',
        });
      return created;
    });
    if (notices) await this.notifications.published(notices);
    return notices !== null;
  }

  /** Goods paid: every part of the order goes to its store as a new order. */
  private async applyGoods(tx: Transaction, orderId: string, created: Notice[]): Promise<boolean> {
    const parts = await tx
      .select({
        id: sellerOrders.id,
        storeId: sellerOrders.storeId,
        fulfillment: sellerOrders.fulfillment,
        itemsTotal: sellerOrders.itemsTotal,
      })
      .from(sellerOrders)
      .where(and(eq(sellerOrders.orderId, orderId), eq(sellerOrders.status, 'AWAITING_PAYMENT')))
      .for('update');
    if (parts.length === 0) return false;
    const [order] = await tx
      .select({ number: orders.number, customerId: orders.customerId })
      .from(orders)
      .where(eq(orders.id, orderId));
    for (const part of parts) {
      const result = await applySellerOrderTransition(
        tx,
        part.id,
        'paid',
        { type: 'SYSTEM', id: null },
        undefined,
        this.notifications,
      );
      created.push(...result.notifications);
      await tx
        .update(sellerOrders)
        .set({
          paymentStatus: 'PAID_ONLINE',
          expiresAt: sql`now() + make_interval(hours => ${CONFIRM_WITHIN_HOURS})`,
        })
        .where(eq(sellerOrders.id, part.id));
      created.push(
        await this.notifications.create(
          tx,
          { type: 'STORE', id: part.storeId },
          'order.new',
          { number: order!.number, total: part.itemsTotal, fulfillment: part.fulfillment },
          `/seller/orders/${part.id}`,
        ),
      );
    }
    created.push(
      await this.notifications.create(
        tx,
        { type: 'CUSTOMER', id: order!.customerId },
        'order.paid',
        { number: order!.number },
        `/orders/${order!.number}`,
      ),
    );
    return true;
  }

  /** Courier paid: the store may now call it. */
  private async applyDelivery(
    tx: Transaction,
    sellerOrderId: string,
    amount: number,
    created: Notice[],
  ): Promise<boolean> {
    const [part] = await tx
      .select({
        status: sellerOrders.status,
        storeId: sellerOrders.storeId,
        courierFee: sellerOrders.courierFee,
        deliveryPaidAt: sellerOrders.deliveryPaidAt,
        number: orders.number,
      })
      .from(sellerOrders)
      .innerJoin(orders, eq(orders.id, sellerOrders.orderId))
      .where(eq(sellerOrders.id, sellerOrderId))
      .for('update', { of: sellerOrders });
    if (
      !part ||
      part.status !== 'CONFIRMED' ||
      part.deliveryPaidAt !== null ||
      part.courierFee !== amount
    )
      return false;
    await tx
      .update(sellerOrders)
      .set({ deliveryPaidAt: sql`now()` })
      .where(eq(sellerOrders.id, sellerOrderId));
    created.push(
      await this.notifications.create(
        tx,
        { type: 'STORE', id: part.storeId },
        'order.deliveryPaid',
        { number: part.number },
        `/seller/orders/${sellerOrderId}`,
      ),
    );
    return true;
  }

  // ───────────────────────── refunds ─────────────────────────

  /** Worker: sends due refunds to the provider. Returns how many succeeded. */
  async processRefunds(): Promise<number> {
    if (!this.enabled) return 0;
    const due = await this.db
      .select({ id: refunds.id })
      .from(refunds)
      .where(and(eq(refunds.status, 'PENDING'), lt(refunds.nextAttemptAt, sql`now()`)))
      .orderBy(asc(refunds.nextAttemptAt))
      .limit(BATCH);
    let done = 0;
    for (const { id } of due) if (await this.sendRefund(id)) done += 1;
    return done;
  }

  private async sendRefund(refundId: string): Promise<boolean> {
    // Claim it: the next try is pushed back first, so two workers never send it at once.
    const [claimed] = await this.db
      .update(refunds)
      .set({
        attempts: sql`${refunds.attempts} + 1`,
        nextAttemptAt: sql`now() + least(interval '1 minute' * power(2, ${refunds.attempts}), interval '6 hours')`,
      })
      .where(
        and(
          eq(refunds.id, refundId),
          eq(refunds.status, 'PENDING'),
          lt(refunds.nextAttemptAt, sql`now()`),
        ),
      )
      .returning();
    if (!claimed) return false;
    const [payment] = await this.db
      .select({
        orderId: payments.orderId,
        providerPaymentId: payments.providerPaymentId,
      })
      .from(payments)
      .where(eq(payments.id, claimed.paymentId));
    try {
      const result = await this.provider.refund({
        providerPaymentId: payment!.providerPaymentId!,
        amount: claimed.amount,
        refundId: claimed.id,
      });
      const notice = await this.db.transaction(async (tx) => {
        await tx
          .update(refunds)
          .set({
            status: 'SUCCEEDED',
            providerRefundId: result.providerRefundId,
            processedAt: sql`now()`,
            lastError: null,
          })
          .where(eq(refunds.id, claimed.id));
        await tx
          .update(payments)
          .set({
            refundedAmount: sql`least(${payments.amount}, ${payments.refundedAmount} + ${claimed.amount})`,
          })
          .where(eq(payments.id, claimed.paymentId));
        const [order] = await tx
          .select({ number: orders.number, customerId: orders.customerId })
          .from(orders)
          .where(eq(orders.id, payment!.orderId));
        return this.notifications.create(
          tx,
          { type: 'CUSTOMER', id: order!.customerId },
          'refund.succeeded',
          { number: order!.number, amount: claimed.amount },
          `/orders/${order!.number}`,
        );
      });
      await this.notifications.published([notice]);
      return true;
    } catch (error) {
      const code = error instanceof ProviderError ? error.code : 'unavailable';
      const final = claimed.attempts >= MAX_REFUND_ATTEMPTS;
      await this.db
        .update(refunds)
        .set({ lastError: code, ...(final ? { status: 'FAILED' } : {}) })
        .where(eq(refunds.id, claimed.id));
      this.logger.warn(
        { err: error, refundId: claimed.id, attempt: claimed.attempts, final },
        'refund was not accepted by the payment provider',
      );
      return false;
    }
  }

  /** Admin: send a refund the provider kept refusing once more (after fixing the cause). */
  async retryRefund(refundId: string): Promise<void> {
    const [updated] = await this.db
      .update(refunds)
      .set({ status: 'PENDING', attempts: 0, nextAttemptAt: sql`now()`, lastError: null })
      .where(and(eq(refunds.id, refundId), eq(refunds.status, 'FAILED')))
      .returning({ id: refunds.id });
    if (!updated) throw new ConflictException('Этот возврат не в статусе «ошибка»');
  }

  /** Online payments and refunds of an order, for the admin's order page. */
  async forOrder(orderId: string, sellerOrderId: string) {
    const [attempts, returned] = await Promise.all([
      this.db
        .select()
        .from(payments)
        .where(eq(payments.orderId, orderId))
        .orderBy(asc(payments.createdAt)),
      this.db
        .select()
        .from(refunds)
        .where(
          inArray(
            refunds.paymentId,
            this.db.select({ id: payments.id }).from(payments).where(eq(payments.orderId, orderId)),
          ),
        )
        .orderBy(asc(refunds.createdAt)),
    ]);
    return {
      payments: attempts
        .filter((row) => row.sellerOrderId === null || row.sellerOrderId === sellerOrderId)
        .map((row) => ({
          id: row.id,
          purpose: row.purpose,
          amount: row.amount,
          refundedAmount: row.refundedAmount,
          status: row.status,
          createdAt: row.createdAt.toISOString(),
          paidAt: row.paidAt?.toISOString() ?? null,
        })),
      refunds: returned
        .filter((row) => row.sellerOrderId === null || row.sellerOrderId === sellerOrderId)
        .map((row) => ({
          id: row.id,
          amount: row.amount,
          status: row.status,
          reason: row.reason,
          attempts: row.attempts,
          lastError: row.lastError,
          createdAt: row.createdAt.toISOString(),
        })),
    };
  }
}
