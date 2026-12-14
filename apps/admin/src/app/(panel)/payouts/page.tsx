import { formatPrice, Notice } from '@lastsize/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { formatDateTime, percent } from '@/components/order-labels';
import { CommissionForm, PayoutForm } from '@/components/payout-actions';
import { getMe, getPayouts } from '@/server/api';

export const metadata: Metadata = { title: 'Выплаты' };

/**
 * What the platform owes each store for card payments. A payout is a bank transfer made in
 * the bank's own app; recording it here takes it off the store's balance.
 */
export default async function PayoutsPage() {
  const [list, me] = await Promise.all([getPayouts(), getMe()]);
  if (!list) notFound();
  const canPay = me?.permissions.includes('payout:manage') ?? false;
  const owed = list.stores.reduce((sum, store) => sum + Math.max(0, store.available), 0);

  return (
    <div className="grid max-w-5xl gap-5">
      <div>
        <h1 className="text-2xl font-bold">Выплаты магазинам</h1>
        <p className="max-w-prose text-[13.5px] text-muted">
          Деньги за выданный заказ можно выплатить через 14 дней (срок возврата). Переведите сумму в
          банке на счёт магазина, затем запишите выплату здесь с номером платёжного поручения.
        </p>
      </div>
      {!list.onlinePayments && (
        <Notice tone="info">
          Онлайн-оплата выключена (PAYMENTS_PROVIDER=none): покупатели платят магазинам напрямую.
        </Notice>
      )}
      {list.failedRefunds > 0 && (
        <Notice>
          Банк не принял возвратов покупателям: {list.failedRefunds}. Откройте заказ и отправьте
          возврат ещё раз, когда причина устранена:{' '}
          {list.failedRefundOrders.map((row, index) => (
            <span key={`${row.sellerOrderId}-${index}`}>
              {index > 0 && ', '}
              <Link href={`/orders/${row.sellerOrderId}`} className="underline">
                №{row.number} ({formatPrice(row.amount)})
              </Link>
            </span>
          ))}
        </Notice>
      )}
      <p className="text-[14px]">
        К выплате всего: <span className="font-bold tabular-nums">{formatPrice(owed)}</span>
      </p>

      {list.stores.length === 0 ? (
        <p className="text-[13.5px] text-muted">Пока нет магазинов с онлайн-продажами.</p>
      ) : (
        <ul className="grid gap-3">
          {list.stores.map((store) => (
            <li
              key={store.storeId}
              className="grid gap-3 rounded-xl border border-line bg-surface p-4 text-[13.5px]"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <Link href={`/sellers/${store.storeId}`} className="font-bold underline">
                    {store.storeName}
                  </Link>
                  <p className="text-muted">БИН/ИИН {store.binIin}</p>
                  <p className="text-muted">
                    {store.payoutDetails
                      ? `${store.payoutDetails.recipient} · ${store.payoutDetails.iban}`
                      : 'Счёт для выплат не указан'}
                  </p>
                  {store.lastPayoutAt && (
                    <p className="text-muted">
                      Последняя выплата: {formatDateTime(store.lastPayoutAt)}
                    </p>
                  )}
                </div>
                <dl className="grid grid-cols-3 gap-4 text-right tabular-nums">
                  <div>
                    <dt className="text-[12px] text-muted">Можно выплатить</dt>
                    <dd className="font-bold">{formatPrice(store.available)}</dd>
                  </div>
                  <div>
                    <dt className="text-[12px] text-muted">Ожидает</dt>
                    <dd>{formatPrice(store.pending)}</dd>
                  </div>
                  <div>
                    <dt className="text-[12px] text-muted">Комиссия</dt>
                    <dd>{percent(store.commissionRate)}</dd>
                  </div>
                </dl>
              </div>
              {canPay && (
                <div className="grid gap-3 border-t border-dashed border-line pt-3 md:grid-cols-2">
                  <PayoutForm
                    storeId={store.storeId}
                    available={store.available}
                    hasDetails={store.payoutDetails !== null}
                  />
                  <CommissionForm storeId={store.storeId} rate={store.commissionRate} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
