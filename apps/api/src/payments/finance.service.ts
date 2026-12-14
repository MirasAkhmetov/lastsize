import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type {
  AdminPayoutList,
  CreatePayoutRequest,
  StoreFinance,
  UpdatePayoutDetailsRequest,
} from '@lastsize/contracts';
import {
  type Database,
  desc,
  eq,
  orders,
  payouts,
  refunds,
  sellerOrders,
  sql,
  storeLedger,
  stores,
} from '@lastsize/db';
import type { FastifyRequest } from 'fastify';
import { AuditService } from '../audit/audit.service';
import { API_ENV, type ApiEnv } from '../config/api-env';
import { DATABASE } from '../infrastructure/infrastructure.module';
import { NotificationsService } from '../notifications/notifications.service';
import { ValidationFailedException } from '../security/zod-validation.pipe';

type Actor = { userId: string; request: FastifyRequest };
const ENTRIES_SHOWN = 200;

/** Sums of a store's ledger: what can be paid out now, and what waits for the return window. */
const balanceOf = (storeId: string) => sql<{ available: string; pending: string }>`
  SELECT
    coalesce(sum(amount) FILTER (WHERE available_at <= now()), 0) AS available,
    coalesce(sum(amount) FILTER (WHERE available_at > now()), 0) AS pending
  FROM store_ledger WHERE store_id = ${storeId}`;

/**
 * What the platform owes stores for online sales, and the payouts that settle it. Payouts are
 * bank transfers made outside this system; recording one here takes it off the balance.
 */
@Injectable()
export class FinanceService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(API_ENV) private readonly env: ApiEnv,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  async storeFinance(storeId: string): Promise<StoreFinance> {
    const [store] = await this.db
      .select({
        commissionRate: stores.commissionRate,
        payoutIban: stores.payoutIban,
        payoutRecipient: stores.payoutRecipient,
      })
      .from(stores)
      .where(eq(stores.id, storeId));
    if (!store) throw new NotFoundException('Магазин не найден');
    const [balance, entries, sent] = await Promise.all([
      this.db.execute<{ available: string; pending: string }>(balanceOf(storeId)),
      this.db
        .select({
          id: storeLedger.id,
          type: storeLedger.type,
          amount: storeLedger.amount,
          orderNumber: orders.number,
          sellerOrderId: storeLedger.sellerOrderId,
          availableAt: storeLedger.availableAt,
          createdAt: storeLedger.createdAt,
        })
        .from(storeLedger)
        .leftJoin(sellerOrders, eq(sellerOrders.id, storeLedger.sellerOrderId))
        .leftJoin(orders, eq(orders.id, sellerOrders.orderId))
        .where(eq(storeLedger.storeId, storeId))
        .orderBy(desc(storeLedger.createdAt))
        .limit(ENTRIES_SHOWN),
      this.db
        .select()
        .from(payouts)
        .where(eq(payouts.storeId, storeId))
        .orderBy(desc(payouts.createdAt))
        .limit(50),
    ]);
    return {
      onlinePayments: this.env.PAYMENTS_PROVIDER !== 'none',
      available: Number(balance.rows[0]?.available ?? 0),
      pending: Number(balance.rows[0]?.pending ?? 0),
      commissionRate: Number(store.commissionRate),
      payoutDetails:
        store.payoutIban && store.payoutRecipient
          ? { iban: store.payoutIban, recipient: store.payoutRecipient }
          : null,
      entries: entries.map((entry) => ({
        ...entry,
        orderNumber: entry.orderNumber ?? null,
        availableAt: entry.availableAt.toISOString(),
        createdAt: entry.createdAt.toISOString(),
      })),
      payouts: sent.map((payout) => ({
        id: payout.id,
        amount: payout.amount,
        iban: payout.iban,
        recipient: payout.recipient,
        reference: payout.reference,
        createdAt: payout.createdAt.toISOString(),
      })),
    };
  }

  async updatePayoutDetails(
    storeId: string,
    body: UpdatePayoutDetailsRequest & { iban: string },
    actor: Actor,
  ): Promise<void> {
    await this.db
      .update(stores)
      .set({ payoutIban: body.iban, payoutRecipient: body.recipient })
      .where(eq(stores.id, storeId));
    // The account number is not a secret, but a changed one is what a takeover would do first.
    await this.audit.record(
      {
        action: 'store.payout_details_changed',
        actorType: 'USER',
        actorId: actor.userId,
        entityType: 'store',
        entityId: storeId,
        metadata: { ibanEnding: body.iban.slice(-4) },
      },
      actor.request,
    );
  }

  // ───────────────────────── admin ─────────────────────────

  async adminList(): Promise<AdminPayoutList> {
    const rows = await this.db.execute<{
      id: string;
      name: string;
      bin_iin: string;
      commission_rate: string;
      payout_iban: string | null;
      payout_recipient: string | null;
      available: string;
      pending: string;
      last_payout_at: Date | null;
    }>(sql`
      SELECT s.id, s.name, s.bin_iin, s.commission_rate, s.payout_iban, s.payout_recipient,
             coalesce(sum(l.amount) FILTER (WHERE l.available_at <= now()), 0) AS available,
             coalesce(sum(l.amount) FILTER (WHERE l.available_at > now()), 0) AS pending,
             (SELECT max(p.created_at) FROM payouts p WHERE p.store_id = s.id) AS last_payout_at
      FROM stores s LEFT JOIN store_ledger l ON l.store_id = s.id
      WHERE s.status = 'VERIFIED' OR l.id IS NOT NULL
      GROUP BY s.id
      ORDER BY available DESC, s.name`);
    const [failed] = (
      await this.db.execute<{ total: number }>(
        sql`SELECT count(*)::int AS total FROM ${refunds} WHERE status = 'FAILED'`,
      )
    ).rows;
    const failedOrders = await this.db.execute<{
      seller_order_id: string;
      number: number;
      amount: string;
    }>(sql`
      SELECT r.seller_order_id, o.number, r.amount
      FROM refunds r JOIN payments p ON p.id = r.payment_id JOIN orders o ON o.id = p.order_id
      WHERE r.status = 'FAILED' AND r.seller_order_id IS NOT NULL
      ORDER BY r.created_at DESC LIMIT 20`);
    return {
      onlinePayments: this.env.PAYMENTS_PROVIDER !== 'none',
      failedRefunds: failed?.total ?? 0,
      failedRefundOrders: failedOrders.rows.map((row) => ({
        sellerOrderId: row.seller_order_id,
        number: Number(row.number),
        amount: Number(row.amount),
      })),
      stores: rows.rows.map((row) => ({
        storeId: row.id,
        storeName: row.name,
        binIin: row.bin_iin,
        available: Number(row.available),
        pending: Number(row.pending),
        commissionRate: Number(row.commission_rate),
        payoutDetails:
          row.payout_iban && row.payout_recipient
            ? { iban: row.payout_iban, recipient: row.payout_recipient }
            : null,
        lastPayoutAt: row.last_payout_at ? new Date(row.last_payout_at).toISOString() : null,
      })),
    };
  }

  /**
   * Records a transfer the admin made in the bank. The store row is locked so two admins
   * cannot pay out the same money; the amount may not exceed what is available.
   */
  async createPayout(storeId: string, body: CreatePayoutRequest, actor: Actor): Promise<void> {
    const notice = await this.db.transaction(async (tx) => {
      const [store] = await tx
        .select({ iban: stores.payoutIban, recipient: stores.payoutRecipient })
        .from(stores)
        .where(eq(stores.id, storeId))
        .for('update');
      if (!store) throw new NotFoundException('Магазин не найден');
      if (!store.iban || !store.recipient)
        throw new ValidationFailedException([{ path: 'form', message: 'payout.noDetails' }]);
      const [balance] = (
        await tx.execute<{ available: string; pending: string }>(balanceOf(storeId))
      ).rows;
      if (body.amount > Number(balance?.available ?? 0))
        throw new ValidationFailedException([
          { path: 'amount', message: 'payout.exceedsAvailable' },
        ]);
      const [payout] = await tx
        .insert(payouts)
        .values({
          storeId,
          amount: body.amount,
          iban: store.iban,
          recipient: store.recipient,
          reference: body.reference,
          createdBy: actor.userId,
        })
        .returning({ id: payouts.id });
      await tx.insert(storeLedger).values({
        storeId,
        payoutId: payout!.id,
        type: 'PAYOUT',
        amount: -body.amount,
        availableAt: sql`now()`,
      });
      return this.notifications.create(
        tx,
        { type: 'STORE', id: storeId },
        'payout.sent',
        { amount: body.amount },
        '/seller/finance',
      );
    });
    await this.notifications.published([notice]);
    await this.audit.record(
      {
        action: 'payout.created',
        actorType: 'USER',
        actorId: actor.userId,
        entityType: 'store',
        entityId: storeId,
        metadata: { amount: body.amount, reference: body.reference },
      },
      actor.request,
    );
  }

  /** Applies to orders placed from now on; placed orders keep the commission they were made with. */
  async setCommission(storeId: string, percent: number, actor: Actor): Promise<void> {
    const rate = (Math.round(percent * 10) / 1000).toFixed(4);
    const [updated] = await this.db
      .update(stores)
      .set({ commissionRate: rate })
      .where(eq(stores.id, storeId))
      .returning({ id: stores.id });
    if (!updated) throw new NotFoundException('Магазин не найден');
    await this.audit.record(
      {
        action: 'store.commission_changed',
        actorType: 'USER',
        actorId: actor.userId,
        entityType: 'store',
        entityId: storeId,
        metadata: { percent },
      },
      actor.request,
    );
  }
}
