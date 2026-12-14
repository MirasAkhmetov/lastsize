import { randomUUID } from 'node:crypto';
import { and, eq, payments, refunds, sellerOrders, sql, storeLedger, stores } from '@lastsize/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OrdersService } from '../src/orders/orders.service';
import { type MockBankProvider } from '../src/payments/mock-bank';
import { PAYMENT_PROVIDER } from '../src/payments/payment-provider';
import { PaymentsService } from '../src/payments/payments.service';
import { createClient } from './client';
import { type Harness, startHarness, storageEnabled } from './harness';
import { shopHelpers, tenge } from './shop';

describe.runIf(storageEnabled)('online payments', { timeout: 60_000 }, () => {
  let h: Harness;
  let c: ReturnType<typeof createClient>;
  let shop: Awaited<ReturnType<typeof shopHelpers>>;
  let bank: MockBankProvider;
  let paymentsService: PaymentsService;

  beforeAll(async () => {
    h = await startHarness({ env: { PAYMENTS_PROVIDER: 'mock' } });
    c = createClient(h);
    shop = await shopHelpers(h, c);
    bank = h.app.get(PAYMENT_PROVIDER);
    paymentsService = h.app.get(PaymentsService);
  });
  afterAll(async () => {
    await h?.close();
  });

  const bankId = (url: string) => url.split('/pay/mock/')[1]!;
  const payAtBank = (url: string, outcome: 'pay' | 'decline' = 'pay') =>
    c.json('POST', `/api/v1/mock-bank/${bankId(url)}`, { body: { outcome } });

  /** An online order of two pairs (30 000 ₸ each) from a store taking 10% commission. */
  async function placeOnline(type: 'PICKUP' | 'DELIVERY' = 'PICKUP') {
    const s = await shop.storeWithProduct({ 40: 3 });
    await h.database.db
      .update(stores)
      .set({ commissionRate: '0.1000' })
      .where(eq(stores.id, s.storeId));
    const b = shop.buyer();
    await b.call('POST', '/cart/items', { variantId: s.variants[40]! });
    await b.call('POST', '/cart/items', { variantId: s.variants[40]! });
    const placed = await shop.checkout(
      b,
      [
        type === 'PICKUP'
          ? { storeId: s.storeId, type }
          : { storeId: s.storeId, type, address: 'Абая 10, кв 5' },
      ],
      randomUUID(),
      `+7705${String(Date.now()).slice(-7)}`,
    );
    expect(placed.statusCode).toBe(201);
    const { number, paymentUrl } = placed.json() as { number: number; paymentUrl: string };
    const view = () => b.call('GET', `/orders/${number}`).then((r) => r.json());
    const partId = (await view()).parts[0].id as string;
    const base = `/api/v1/seller/stores/${s.storeId}/orders/${partId}`;
    const act = (body: unknown) =>
      c.json('POST', `${base}/actions`, { cookie: s.seller.cookie, body });
    return { s, b, number, paymentUrl, view, partId, base, act };
  }

  it('holds the order until the card is paid, then sends it to the store', async () => {
    const o = await placeOnline();
    expect(o.paymentUrl).toMatch(/\/pay\/mock\/mock_[0-9a-f]{24}$/);
    const before = await o.view();
    expect(before).toMatchObject({ status: 'AWAITING_PAYMENT', paymentMode: 'ONLINE' });
    expect(Date.parse(before.payBy) - Date.now()).toBeGreaterThan(29 * 60_000);
    expect(before.parts[0].canCancel).toBe(false);
    expect(await shop.stockOf(o.s.variants[40]!)).toEqual({ quantity: 3, reserved: 2 });

    // The store does not see an unpaid order at all.
    expect((await c.json('GET', o.base, { cookie: o.s.seller.cookie })).statusCode).toBe(404);
    const list = await c.json('GET', `/api/v1/seller/stores/${o.s.storeId}/orders`, {
      cookie: o.s.seller.cookie,
    });
    expect(list.json().items).toHaveLength(0);

    // The bank page shows the amount; a decline changes nothing.
    const page = await c.json('GET', `/api/v1/mock-bank/${bankId(o.paymentUrl)}`);
    expect(page.json()).toMatchObject({ amount: tenge(60000), state: 'PENDING' });
    expect((await payAtBank(o.paymentUrl, 'decline')).statusCode).toBe(200);
    expect((await o.view()).status).toBe('AWAITING_PAYMENT');

    // A new attempt, paid.
    const again = await o.b.call('POST', `/orders/${o.number}/pay`);
    expect(again.statusCode).toBe(200);
    const paid = await payAtBank(again.json().redirectUrl);
    expect(paid.json().returnUrl).toMatch(new RegExp(`/orders/${o.number}\\?paid=1$`));
    const after = await o.view();
    expect(after).toMatchObject({ status: 'AWAITING_CONFIRMATION', payBy: null });
    expect(after.parts[0]).toMatchObject({ paymentStatus: 'PAID_ONLINE', canCancel: true });

    const seller = (await c.json('GET', o.base, { cookie: o.s.seller.cookie })).json();
    expect(seller).toMatchObject({
      status: 'NEW',
      paymentMode: 'ONLINE',
      paymentStatus: 'PAID_ONLINE',
      platformFee: tenge(6000),
      actions: ['confirm', 'cancel'],
    });
    // Paying again is refused: nothing is due.
    expect((await o.b.call('POST', `/orders/${o.number}/pay`)).statusCode).toBe(409);
  });

  it('accepts only signed callbacks and applies each payment once', async () => {
    const o = await placeOnline();
    const forged = await h.app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/payments/mock',
      headers: { 'content-type': 'application/json', 'x-mock-bank-signature': 'f'.repeat(64) },
      payload: JSON.stringify({ id: bankId(o.paymentUrl) }),
    });
    expect(forged.statusCode).toBe(401);
    expect((await o.view()).status).toBe('AWAITING_PAYMENT');

    const done = await bank.complete(bankId(o.paymentUrl), 'pay');
    const send = () =>
      h.app.inject({
        method: 'POST',
        url: '/api/v1/webhooks/payments/mock',
        headers: { 'content-type': 'application/json', ...done!.callback.headers },
        payload: done!.callback.body,
      });
    expect((await send()).statusCode).toBe(200);
    expect((await send()).statusCode).toBe(200);
    expect((await o.view()).status).toBe('AWAITING_CONFIRMATION');
    const history = await h.database.db.execute<{ total: number }>(
      sql`SELECT count(*)::int AS total FROM seller_order_status_history WHERE seller_order_id = ${o.partId} AND to_status = 'NEW'`,
    );
    expect(history.rows[0]!.total).toBe(1);
    // Unknown providers are not there.
    expect(
      (
        await h.app.inject({
          method: 'POST',
          url: '/api/v1/webhooks/payments/halyk',
          headers: { 'content-type': 'application/json' },
          payload: '{}',
        })
      ).statusCode,
    ).toBe(404);
  });

  it('cancels unpaid orders after 30 minutes and refunds a payment that comes too late', async () => {
    const o = await placeOnline();
    await h.database.db
      .update(sellerOrders)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(sellerOrders.id, o.partId));
    expect(await h.app.get(OrdersService).expireOverdue()).toBeGreaterThanOrEqual(1);
    const cancelled = await o.view();
    expect(cancelled.parts[0]).toMatchObject({
      status: 'CANCELLED',
      cancelReason: 'payment.expired',
    });
    expect(await shop.stockOf(o.s.variants[40]!)).toEqual({ quantity: 3, reserved: 0 });

    // The buyer still paid on the open bank page: the money goes straight back.
    await payAtBank(o.paymentUrl);
    expect((await o.view()).parts[0].status).toBe('CANCELLED');
    const [refund] = await h.database.db
      .select()
      .from(refunds)
      .where(eq(refunds.reason, 'payment.notNeeded'));
    expect(refund).toMatchObject({ amount: tenge(60000), status: 'PENDING' });
    await paymentsService.processRefunds();
    const [sent] = await h.database.db.select().from(refunds).where(eq(refunds.id, refund!.id));
    expect(sent!.status).toBe('SUCCEEDED');
  });

  it('refunds the card when a paid order is cancelled', async () => {
    const o = await placeOnline();
    await payAtBank(o.paymentUrl);
    expect(
      (await o.b.call('POST', `/orders/${o.number}/parts/${o.partId}/cancel`)).statusCode,
    ).toBe(200);
    const view = await o.view();
    expect(view.parts[0].refunds).toEqual([
      expect.objectContaining({ amount: tenge(60000), status: 'PENDING' }),
    ]);
    await paymentsService.processRefunds();
    expect((await o.view()).parts[0].refunds[0].status).toBe('SUCCEEDED');
    const [payment] = await h.database.db
      .select()
      .from(payments)
      .where(and(eq(payments.status, 'PAID'), eq(payments.orderId, (await orderId(o.number))!)));
    expect(payment!.refundedAmount).toBe(tenge(60000));
    // Nothing is owed to the store for a cancelled order.
    expect(
      await h.database.db.select().from(storeLedger).where(eq(storeLedger.sellerOrderId, o.partId)),
    ).toHaveLength(0);
  });

  async function orderId(number: number) {
    const rows = await h.database.db.execute<{ id: string }>(
      sql`SELECT id FROM orders WHERE number = ${number}`,
    );
    return rows.rows[0]?.id;
  }

  it('owes the store its sale minus commission, less returns, and records payouts', async () => {
    const o = await placeOnline();
    await payAtBank(o.paymentUrl);
    await o.act({ action: 'confirm' });
    await o.act({ action: 'readyForPickup' });
    const code = (await o.view()).parts[0].pickupCode;
    const done = await o.act({ action: 'complete', pickupCode: code });
    expect(done.json()).toMatchObject({ status: 'COMPLETED', paymentStatus: 'PAID_ONLINE' });

    const finance = () =>
      c.json('GET', `/api/v1/seller/stores/${o.s.storeId}/finance`, { cookie: o.s.seller.cookie });
    expect((await finance()).json()).toMatchObject({
      onlinePayments: true,
      available: 0,
      pending: tenge(54000),
      commissionRate: 0.1,
      payoutDetails: null,
    });

    // One pair comes back: no refund method asked, the card gets 30 000 ₸, the store gets
    // back half the commission.
    const itemId = done.json().items[0].id;
    const accepted = await c.json('POST', `${o.base}/returns`, {
      cookie: o.s.seller.cookie,
      body: { items: [{ orderItemId: itemId, quantity: 1 }], decision: 'accept' },
    });
    expect(accepted.statusCode).toBe(200);
    expect((await finance()).json().pending).toBe(tenge(54000 - 30000 + 3000));
    expect((await o.view()).parts[0].refunds).toEqual([
      expect.objectContaining({ amount: tenge(30000), reason: 'return.accepted' }),
    ]);

    // All of it waits for the return window to end.
    const rows = await h.database.db
      .select()
      .from(storeLedger)
      .where(eq(storeLedger.storeId, o.s.storeId));
    expect(rows.map((row) => row.type).sort()).toEqual(
      ['COMMISSION', 'COMMISSION_REFUND', 'REFUND', 'SALE'].sort(),
    );
    expect(rows.every((row) => row.availableAt.getTime() > Date.now() + 13 * 86_400_000)).toBe(
      true,
    );
  });

  it('lets the store set its bank account and the super admin pay it out', async () => {
    const o = await placeOnline();
    await payAtBank(o.paymentUrl);
    // A sale old enough to be paid out.
    await h.database.db.insert(storeLedger).values({
      storeId: o.s.storeId,
      sellerOrderId: o.partId,
      type: 'SALE',
      amount: tenge(60000),
      availableAt: new Date(Date.now() - 60_000),
    });
    const details = `/api/v1/seller/stores/${o.s.storeId}/finance/payout-details`;
    const bad = await c.json('PUT', details, {
      cookie: o.s.seller.cookie,
      body: { iban: 'KZ00 1234', recipient: 'ТОО Ромашка' },
    });
    expect(bad.statusCode).toBe(422);
    const good = await c.json('PUT', details, {
      cookie: o.s.seller.cookie,
      body: { iban: 'kz86 125k zt5 0041 0010 0', recipient: 'ТОО Ромашка' },
    });
    expect(good.statusCode).toBe(204);

    const admin = await c.makeVerifiedStaff('ADMIN');
    const boss = await c.makeVerifiedStaff('SUPER_ADMIN');
    const list = await c.json('GET', '/api/v1/admin/payouts', { cookie: admin.cookie });
    expect(list.statusCode).toBe(200);
    const row = list.json().stores.find((s: { storeId: string }) => s.storeId === o.s.storeId);
    expect(row).toMatchObject({
      available: tenge(60000),
      payoutDetails: { iban: 'KZ86125KZT5004100100', recipient: 'ТОО Ромашка' },
    });

    const payout = (cookie: string, amount: number) =>
      c.json('POST', `/api/v1/admin/payouts/${o.s.storeId}`, {
        cookie,
        body: { amount, reference: 'п/п 42' },
      });
    expect((await payout(admin.cookie, tenge(1000))).statusCode).toBe(403);
    expect((await payout(boss.cookie, tenge(70000))).json().errors).toEqual([
      { path: 'amount', message: 'payout.exceedsAvailable' },
    ]);
    expect((await payout(boss.cookie, tenge(60000))).statusCode).toBe(204);
    const finance = await c.json('GET', `/api/v1/seller/stores/${o.s.storeId}/finance`, {
      cookie: o.s.seller.cookie,
    });
    expect(finance.json()).toMatchObject({ available: 0 });
    expect(finance.json().payouts[0]).toMatchObject({ amount: tenge(60000), reference: 'п/п 42' });

    // Commission is the super admin's call and applies to new orders.
    const commission = (cookie: string) =>
      c.json('PUT', `/api/v1/admin/stores/${o.s.storeId}/commission`, {
        cookie,
        body: { percent: 7.5 },
      });
    expect((await commission(admin.cookie)).statusCode).toBe(403);
    expect((await commission(boss.cookie)).statusCode).toBe(204);
    const [store] = await h.database.db.select().from(stores).where(eq(stores.id, o.s.storeId));
    expect(Number(store!.commissionRate)).toBe(0.075);

    // Another store's owner cannot read this store's money.
    const stranger = await shop.storeWithProduct({ 41: 1 });
    expect(
      (
        await c.json('GET', `/api/v1/seller/stores/${o.s.storeId}/finance`, {
          cookie: stranger.seller.cookie,
        })
      ).statusCode,
    ).toBe(404);
  });

  it('has the buyer pay for the courier before the store may call it', async () => {
    const o = await placeOnline('DELIVERY');
    await payAtBank(o.paymentUrl);
    expect((await o.act({ action: 'confirm' })).json().actions).toEqual(['cancel', 'billDelivery']);
    expect((await o.act({ action: 'requestCourier' })).statusCode).toBe(422);
    const billed = await o.act({ action: 'billDelivery', courierFee: tenge(1500) });
    expect(billed.json()).toMatchObject({ courierFee: tenge(1500), deliveryPaid: false });
    expect(billed.json().actions).toEqual(['cancel']);
    expect((await o.view()).parts[0].deliveryPaymentDue).toBe(true);

    const pay = await o.b.call('POST', `/orders/${o.number}/parts/${o.partId}/pay-delivery`);
    expect(pay.statusCode).toBe(200);
    await payAtBank(pay.json().redirectUrl);
    expect((await o.view()).parts[0].deliveryPaymentDue).toBe(false);
    const seller = (await c.json('GET', o.base, { cookie: o.s.seller.cookie })).json();
    expect(seller).toMatchObject({ deliveryPaid: true });
    expect(seller.actions).toContain('requestCourier');
    expect((await o.act({ action: 'requestCourier' })).json().status).toBe('COURIER_REQUESTED');

    // Cancelled now: goods and courier both go back.
    await o.act({ action: 'cancel', reason: 'store.outOfStock' });
    const back = (await o.view()).parts[0].refunds.map((r: { amount: number }) => r.amount);
    expect(back.sort()).toEqual([tenge(1500), tenge(60000)].sort());
  });

  it('shows the admin the payments of an order', async () => {
    const o = await placeOnline();
    await payAtBank(o.paymentUrl);
    const admin = await c.makeVerifiedStaff('ADMIN');
    const detail = await c.json('GET', `/api/v1/admin/orders/${o.partId}`, {
      cookie: admin.cookie,
    });
    expect(detail.json().payments).toEqual([
      expect.objectContaining({ purpose: 'GOODS', amount: tenge(60000), status: 'PAID' }),
    ]);
  });
});
