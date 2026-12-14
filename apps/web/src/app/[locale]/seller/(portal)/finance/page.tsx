import { EmptyState, formatPrice } from '@lastsize/ui';
import { getFormatter, getTranslations, setRequestLocale } from 'next-intl/server';
import { PayoutDetailsForm } from '@/components/seller/payout-details-form';
import { Link } from '@/i18n/navigation';
import { getMyStores, getStoreFinance } from '@/server/api';

/** What LastSize owes the store for card payments, and where it is paid to. */
export default async function SellerFinancePage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  setRequestLocale((await params).locale);
  const t = await getTranslations('finance');
  const format = await getFormatter();
  const [store] = (await getMyStores()).filter((s) => s.status !== 'BLOCKED');
  const finance = store ? await getStoreFinance(store.id) : null;
  if (!store || !finance) {
    return <EmptyState title={t('title')} description={t('ownerOnly')} />;
  }
  const date = (iso: string) =>
    format.dateTime(new Date(iso), { day: 'numeric', month: 'long', year: 'numeric' });

  return (
    <div className="grid max-w-3xl gap-6">
      <div>
        <h1 className="text-2xl font-bold">{t('title')}</h1>
        <p className="max-w-prose text-[13.5px] text-muted">
          {finance.onlinePayments ? t('lead') : t('offline')}
        </p>
      </div>

      <section className="grid gap-3 sm:grid-cols-3">
        <Stat label={t('available')} value={formatPrice(finance.available)} strong />
        <Stat label={t('pending')} value={formatPrice(finance.pending)} hint={t('pendingHint')} />
        <Stat
          label={t('commission')}
          value={`${(finance.commissionRate * 100).toLocaleString('ru-RU', { maximumFractionDigits: 1 })}%`}
          hint={t('commissionHint')}
        />
      </section>

      <section className="grid gap-3 rounded-2xl border border-line bg-surface p-4">
        <h2 className="font-bold">{t('detailsTitle')}</h2>
        <p className="text-[13px] text-muted">{t('detailsHint')}</p>
        <PayoutDetailsForm storeId={store.id} initial={finance.payoutDetails} />
      </section>

      <section className="grid gap-2">
        <h2 className="font-bold">{t('payouts')}</h2>
        {finance.payouts.length === 0 ? (
          <p className="text-[13px] text-muted">{t('noPayouts')}</p>
        ) : (
          <ul className="grid gap-1 text-[13.5px]">
            {finance.payouts.map((payout) => (
              <li key={payout.id} className="flex flex-wrap justify-between gap-2">
                <span>
                  {date(payout.createdAt)} · {t('to', { iban: `…${payout.iban.slice(-4)}` })} ·{' '}
                  {payout.reference}
                </span>
                <span className="font-semibold tabular-nums">{formatPrice(payout.amount)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="grid gap-2">
        <h2 className="font-bold">{t('entries')}</h2>
        {finance.entries.length === 0 ? (
          <p className="text-[13px] text-muted">{t('noEntries')}</p>
        ) : (
          <ul className="grid gap-1 text-[13.5px]">
            {finance.entries.map((entry) => (
              <li key={entry.id} className="flex flex-wrap justify-between gap-2">
                <span>
                  {date(entry.createdAt)} · {t(`types.${entry.type}`)}
                  {entry.orderNumber !== null && entry.sellerOrderId && (
                    <>
                      {' · '}
                      <Link
                        href={`/seller/orders/${entry.sellerOrderId}`}
                        className="underline underline-offset-2"
                      >
                        №{entry.orderNumber}
                      </Link>
                    </>
                  )}
                  {Date.parse(entry.availableAt) > Date.now() && (
                    <span className="text-muted">
                      {' · '}
                      {t('availableFrom', { date: date(entry.availableAt) })}
                    </span>
                  )}
                </span>
                <span
                  className={`tabular-nums ${entry.amount < 0 ? 'text-muted' : 'font-semibold'}`}
                >
                  {entry.amount > 0 ? '+' : '−'}
                  {formatPrice(Math.abs(entry.amount))}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Stat({
  label,
  value,
  hint,
  strong = false,
}: {
  label: string;
  value: string;
  hint?: string;
  strong?: boolean;
}) {
  return (
    <div className="grid gap-1 rounded-2xl border border-line bg-surface p-4">
      <p className="text-[12.5px] text-muted">{label}</p>
      <p className={`font-display text-2xl tabular-nums ${strong ? 'font-bold' : 'font-semibold'}`}>
        {value}
      </p>
      {hint && <p className="text-[12px] text-muted">{hint}</p>}
    </div>
  );
}
