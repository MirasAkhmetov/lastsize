import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, id, updatedAt } from './columns.js';
import { users } from './identity.js';
import { orders, sellerOrders } from './orders.js';
import { stores } from './stores.js';

/** What a payment is for: the goods of a whole order, or one store's courier. */
export const paymentPurpose = pgEnum('payment_purpose', ['GOODS', 'DELIVERY']);
export const paymentAttemptStatus = pgEnum('payment_attempt_status', [
  'PENDING',
  'PAID',
  'FAILED',
  'EXPIRED',
]);
export const refundStatus = pgEnum('refund_status', ['PENDING', 'SUCCEEDED', 'FAILED']);
export const ledgerEntryType = pgEnum('ledger_entry_type', [
  'SALE',
  'COMMISSION',
  'DELIVERY',
  'REFUND',
  'COMMISSION_REFUND',
  'PAYOUT',
]);

/**
 * One attempt to pay online at the payment provider. Card data never reaches us: the buyer
 * pays on the provider's page and we only learn the outcome. A new attempt is created when
 * the buyer retries; a late success on an attempt that is no longer needed is refunded.
 */
export const payments = pgTable(
  'payments',
  {
    id: id(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    /** Set for DELIVERY: the store part whose courier this pays. */
    sellerOrderId: uuid('seller_order_id').references(() => sellerOrders.id, {
      onDelete: 'restrict',
    }),
    purpose: paymentPurpose('purpose').notNull(),
    provider: text('provider').notNull(),
    /** The provider's id, known once the attempt is registered with it. */
    providerPaymentId: text('provider_payment_id'),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    status: paymentAttemptStatus('status').notNull().default('PENDING'),
    /** Sum of successful refunds. */
    refundedAmount: bigint('refunded_amount', { mode: 'number' }).notNull().default(0),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('payments_provider_id_key').on(t.provider, t.providerPaymentId),
    index('payments_order_idx').on(t.orderId, t.createdAt),
    index('payments_pending_idx')
      .on(t.createdAt)
      .where(sql`${t.status} = 'PENDING'`),
    check('payments_amount_positive', sql`${t.amount} > 0`),
    check(
      'payments_refunded_range',
      sql`${t.refundedAmount} >= 0 AND ${t.refundedAmount} <= ${t.amount}`,
    ),
    check('payments_purpose_target', sql`(${t.purpose} = 'GOODS') = (${t.sellerOrderId} IS NULL)`),
  ],
);

/**
 * Money going back to the buyer's card: a cancelled store part, accepted returns, or a payment
 * that arrived after the order was gone. Written in the same transaction as the reason for
 * it and sent to the provider by the worker, with retries, so none is lost.
 */
export const refunds = pgTable(
  'refunds',
  {
    id: id(),
    paymentId: uuid('payment_id')
      .notNull()
      .references(() => payments.id, { onDelete: 'restrict' }),
    sellerOrderId: uuid('seller_order_id').references(() => sellerOrders.id, {
      onDelete: 'restrict',
    }),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    /** Code, e.g. "order.cancelled", "return.accepted", "payment.notNeeded". */
    reason: text('reason').notNull(),
    status: refundStatus('status').notNull().default('PENDING'),
    providerRefundId: text('provider_refund_id'),
    attempts: integer('attempts').notNull().default(0),
    /** The provider's error code of the last failed attempt (never card data). */
    lastError: text('last_error'),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('refunds_payment_idx').on(t.paymentId),
    index('refunds_seller_order_idx').on(t.sellerOrderId),
    index('refunds_due_idx')
      .on(t.nextAttemptAt)
      .where(sql`${t.status} = 'PENDING'`),
    check('refunds_amount_positive', sql`${t.amount} > 0`),
  ],
);

/**
 * What the platform owes each store, as an append-only list of movements. A sale counts from
 * the end of its return window (`availableAt`); refunds and payouts count at once. The
 * balance is the sum; nothing is ever edited.
 */
export const storeLedger = pgTable(
  'store_ledger',
  {
    id: id(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id, { onDelete: 'restrict' }),
    sellerOrderId: uuid('seller_order_id').references(() => sellerOrders.id, {
      onDelete: 'restrict',
    }),
    payoutId: uuid('payout_id').references(() => payouts.id, { onDelete: 'restrict' }),
    type: ledgerEntryType('type').notNull(),
    /** Positive: owed to the store. Negative: taken off (commission, refund, payout). */
    amount: bigint('amount', { mode: 'number' }).notNull(),
    availableAt: timestamp('available_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('store_ledger_store_idx').on(t.storeId, t.createdAt),
    index('store_ledger_seller_order_idx').on(t.sellerOrderId),
    check('store_ledger_amount_nonzero', sql`${t.amount} <> 0`),
  ],
);

/** A bank transfer to a store, recorded by an admin after it was sent. Append-only. */
export const payouts = pgTable(
  'payouts',
  {
    id: id(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id, { onDelete: 'restrict' }),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    /** Where the money went, as it was at the time. */
    iban: text('iban').notNull(),
    recipient: text('recipient').notNull(),
    /** Number of the payment order in the bank. */
    reference: text('reference').notNull(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    index('payouts_store_idx').on(t.storeId, t.createdAt),
    check('payouts_amount_positive', sql`${t.amount} > 0`),
  ],
);
