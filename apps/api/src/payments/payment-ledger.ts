import {
  and,
  desc,
  eq,
  orderItems,
  payments,
  refunds,
  sellerOrders,
  sql,
  storeLedger,
  type Transaction,
} from '@lastsize/db';
import { commissionRefundFor, RETURN_WINDOW_DAYS } from '@lastsize/domain';

/**
 * Money movements that belong to an order's status change. They run inside the caller's
 * transaction, so a cancellation and its refund, or a completion and the store's earnings,
 * are written together or not at all. Refund rows are sent to the bank later by the worker.
 */

async function paidPayment(
  tx: Transaction,
  orderId: string,
  purpose: 'GOODS' | 'DELIVERY',
  sellerOrderId: string | null,
) {
  const [payment] = await tx
    .select({ id: payments.id })
    .from(payments)
    .where(
      and(
        eq(payments.orderId, orderId),
        eq(payments.purpose, purpose),
        eq(payments.status, 'PAID'),
        sellerOrderId ? eq(payments.sellerOrderId, sellerOrderId) : undefined,
      ),
    )
    .orderBy(desc(payments.paidAt))
    .limit(1);
  return payment ?? null;
}

async function onlinePart(tx: Transaction, sellerOrderId: string) {
  const [part] = await tx
    .select({
      orderId: sellerOrders.orderId,
      storeId: sellerOrders.storeId,
      paymentStatus: sellerOrders.paymentStatus,
      itemsTotal: sellerOrders.itemsTotal,
      platformFee: sellerOrders.platformFee,
      courierFee: sellerOrders.courierFee,
      deliveryPaidAt: sellerOrders.deliveryPaidAt,
    })
    .from(sellerOrders)
    .where(eq(sellerOrders.id, sellerOrderId));
  return part?.paymentStatus === 'PAID_ONLINE' ? part : null;
}

/** A store part the buyer paid online was cancelled: its goods and paid courier go back. */
export async function refundCancelledPart(tx: Transaction, sellerOrderId: string): Promise<void> {
  const part = await onlinePart(tx, sellerOrderId);
  if (!part) return;
  const goods = await paidPayment(tx, part.orderId, 'GOODS', null);
  if (goods)
    await tx.insert(refunds).values({
      paymentId: goods.id,
      sellerOrderId,
      amount: part.itemsTotal,
      reason: 'order.cancelled',
    });
  if (part.deliveryPaidAt && (part.courierFee ?? 0) > 0) {
    const delivery = await paidPayment(tx, part.orderId, 'DELIVERY', sellerOrderId);
    if (delivery)
      await tx.insert(refunds).values({
        paymentId: delivery.id,
        sellerOrderId,
        amount: part.courierFee!,
        reason: 'order.cancelled',
      });
  }
}

/**
 * The buyer got the goods: the store is owed the goods minus commission, plus the courier
 * it paid for. It can be paid out once the 14-day return window is over.
 */
export async function recordSale(tx: Transaction, sellerOrderId: string): Promise<void> {
  const part = await onlinePart(tx, sellerOrderId);
  if (!part) return;
  const availableAt = sql`now() + make_interval(days => ${RETURN_WINDOW_DAYS})`;
  const add = (type: 'SALE' | 'COMMISSION' | 'DELIVERY', amount: number) =>
    tx
      .insert(storeLedger)
      .values({ storeId: part.storeId, sellerOrderId, type, amount, availableAt });
  await add('SALE', part.itemsTotal);
  if (part.platformFee > 0) await add('COMMISSION', -part.platformFee);
  if (part.deliveryPaidAt && (part.courierFee ?? 0) > 0) await add('DELIVERY', part.courierFee!);
}

/**
 * The store took goods back: the buyer's card gets their price, the store's balance loses it,
 * and the matching share of the commission goes back to the store. Returns false for orders
 * paid at the store (the store refunded them itself).
 */
export async function refundReturnedGoods(
  tx: Transaction,
  sellerOrderId: string,
  items: { orderItemId: string; quantity: number }[],
): Promise<boolean> {
  const part = await onlinePart(tx, sellerOrderId);
  if (!part) return false;
  const prices = await tx
    .select({ id: orderItems.id, unitPrice: orderItems.unitPrice })
    .from(orderItems)
    .where(eq(orderItems.sellerOrderId, sellerOrderId));
  const amount = items.reduce(
    (sum, item) =>
      sum + prices.find((row) => row.id === item.orderItemId)!.unitPrice * item.quantity,
    0,
  );
  const goods = await paidPayment(tx, part.orderId, 'GOODS', null);
  if (!goods) throw new Error(`online order part ${sellerOrderId} has no paid payment`);
  await tx.insert(refunds).values({
    paymentId: goods.id,
    sellerOrderId,
    amount,
    reason: 'return.accepted',
  });

  // Commission back in proportion to everything returned so far, minus what was given back.
  const [totals] = (
    await tx.execute<{ refunded: string; commission_back: string }>(sql`
      SELECT
        coalesce(sum(-amount) FILTER (WHERE type = 'REFUND'), 0) AS refunded,
        coalesce(sum(amount) FILTER (WHERE type = 'COMMISSION_REFUND'), 0) AS commission_back
      FROM store_ledger WHERE seller_order_id = ${sellerOrderId}`)
  ).rows;
  const refundedBefore = Number(totals?.refunded ?? 0);
  const commissionBack =
    commissionRefundFor(refundedBefore + amount, part.itemsTotal, part.platformFee) -
    Number(totals?.commission_back ?? 0);
  // Returns come within the return window, while the sale is still pending: they reduce it.
  const availableAt = sql`coalesce((SELECT available_at FROM store_ledger WHERE seller_order_id = ${sellerOrderId} AND type = 'SALE' LIMIT 1), now())`;
  await tx.insert(storeLedger).values([
    { storeId: part.storeId, sellerOrderId, type: 'REFUND', amount: -amount, availableAt },
    ...(commissionBack > 0
      ? [
          {
            storeId: part.storeId,
            sellerOrderId,
            type: 'COMMISSION_REFUND' as const,
            amount: commissionBack,
            availableAt,
          },
        ]
      : []),
  ]);
  return true;
}
