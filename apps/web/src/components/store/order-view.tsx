'use client';

import {
  ApiError,
  apiRequest,
  NetworkError,
  type OrderDetail,
  type PaymentRedirect,
} from '@lastsize/contracts';
import {
  Button,
  DiscountBadge,
  formatPrice,
  Notice,
  Pill,
  type PillTone,
  ProductImage,
  useToast,
} from '@lastsize/ui';
import { useFormatter, useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Link } from '@/i18n/navigation';

const PART_TONES: Record<OrderDetail['parts'][number]['status'], PillTone> = {
  AWAITING_PAYMENT: 'warn',
  NEW: 'warn',
  CONFIRMED: 'info',
  READY_FOR_PICKUP: 'ok',
  COURIER_REQUESTED: 'info',
  HANDED_TO_COURIER: 'info',
  COMPLETED: 'ok',
  CANCELLED: 'muted',
};

const tokenKey = (number: number) => `lastsize:order-token:${number}`;

/** Keeps the order link's token in this tab while the buyer is away paying at the bank. */
export function rememberOrderToken(number: number, token: string) {
  try {
    sessionStorage.setItem(tokenKey(number), token);
  } catch {
    // Private mode without storage: the device cookie still opens the order.
  }
}

/**
 * A buyer's order, one block per store; each store confirms and hands over its part.
 * `returnedFromBank` is set when the bank sent the buyer back here: the payment is checked
 * at once rather than waiting for the bank's notification.
 */
export function OrderView({
  initial,
  token,
  returnedFromBank = false,
}: {
  initial: OrderDetail;
  token?: string;
  returnedFromBank?: boolean;
}) {
  const t = useTranslations('orders');
  const errors = useTranslations('errors');
  const format = useFormatter();
  const toast = useToast();
  const [order, setOrder] = useState(initial);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedToken, setSavedToken] = useState<string | null>(null);
  const checked = useRef(false);
  const query = token ? `?t=${encodeURIComponent(token)}` : '';

  const problem = (cause: unknown) =>
    cause instanceof ApiError
      ? (cause.problem?.detail ?? errors('generic'))
      : cause instanceof NetworkError
        ? errors('network')
        : errors('generic');

  useEffect(() => {
    if (token) return;
    try {
      setSavedToken(sessionStorage.getItem(tokenKey(initial.number)));
    } catch {
      // No storage: nothing was saved.
    }
  }, [initial.number, token]);

  // Back from the bank: ask for the result a few times while the bank finishes.
  useEffect(() => {
    if (!returnedFromBank || checked.current) return;
    checked.current = true;
    const waiting = (detail: OrderDetail) =>
      detail.status === 'AWAITING_PAYMENT' || detail.parts.some((part) => part.deliveryPaymentDue);
    if (!waiting(initial)) return;
    let cancelled = false;
    void (async () => {
      setPending('check');
      try {
        for (let attempt = 0; attempt < 4 && !cancelled; attempt += 1) {
          const detail = await apiRequest<OrderDetail>(
            'POST',
            `/orders/${initial.number}/payment/check${query}`,
          );
          if (cancelled) return;
          setOrder(detail);
          if (!waiting(detail)) {
            toast({ title: t('paidNow') });
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 2000));
        }
        if (!cancelled) setError(t('notPaidYet'));
      } catch (cause) {
        if (!cancelled) setError(problem(cause));
      } finally {
        if (!cancelled) setPending(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [returnedFromBank]);

  async function cancel(partId: string) {
    if (!window.confirm(t('cancelConfirm'))) return;
    setPending(partId);
    setError(null);
    try {
      setOrder(
        await apiRequest<OrderDetail>(
          'POST',
          `/orders/${order.number}/parts/${partId}/cancel${query}`,
        ),
      );
      toast({ title: t('cancelled') });
    } catch (cause) {
      setError(problem(cause));
    } finally {
      setPending(null);
    }
  }

  /** Opens the bank's page; the bank sends the buyer back to this order. */
  async function pay(path: string, key: string) {
    setPending(key);
    setError(null);
    try {
      const { redirectUrl } = await apiRequest<PaymentRedirect>('POST', `${path}${query}`);
      if (token) rememberOrderToken(order.number, token);
      window.location.assign(redirectUrl);
    } catch (cause) {
      setError(problem(cause));
      setPending(null);
    }
  }

  const awaitingTotal = order.parts
    .filter((part) => part.status === 'AWAITING_PAYMENT')
    .reduce((sum, part) => sum + part.itemsTotal, 0);

  const time = (iso: string) =>
    format.dateTime(new Date(iso), {
      day: 'numeric',
      month: 'long',
      hour: '2-digit',
      minute: '2-digit',
    });

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight">
            {t('number', { number: order.number })}
          </h1>
          <p className="text-[13px] text-muted">{t('from', { date: time(order.createdAt) })}</p>
        </div>
        <Pill
          tone={
            order.status === 'CANCELLED' ? 'muted' : order.status === 'COMPLETED' ? 'ok' : 'warn'
          }
        >
          {t(`statuses.${order.status}`)}
        </Pill>
      </div>
      {error && <Notice>{error}</Notice>}
      {savedToken && <OrderLink number={order.number} token={savedToken} />}

      {order.status === 'AWAITING_PAYMENT' && order.payBy && (
        <section className="grid gap-3 rounded-2xl border border-line bg-surface p-4">
          <div>
            <h2 className="font-bold">{t('payTitle')}</h2>
            <p className="text-[13px] text-muted">{t('payText', { time: time(order.payBy) })}</p>
          </div>
          <Button
            block
            disabled={pending !== null}
            onClick={() => void pay(`/orders/${order.number}/pay`, 'pay')}
          >
            {pending === 'pay'
              ? t('paying')
              : pending === 'check'
                ? t('checking')
                : t('payButton', { price: formatPrice(awaitingTotal) })}
          </Button>
        </section>
      )}

      {order.parts.map((part) => (
        <section key={part.id} className="grid gap-3 rounded-2xl border border-line bg-surface p-4">
          <header className="flex flex-wrap items-center justify-between gap-2">
            <Link href={`/store/${part.store.slug}`} className="font-bold hover:underline">
              {part.store.name}
            </Link>
            <div className="flex items-center gap-2">
              <span className="text-[12.5px] text-muted">
                {part.fulfillment === 'PICKUP' ? t('pickup') : t('delivery')}
              </span>
              <Pill tone={PART_TONES[part.status]}>{t(`partStatuses.${part.status}`)}</Pill>
            </div>
          </header>

          {part.pickupCode && (
            <div className="flex items-center justify-between gap-3 rounded-xl bg-soft px-4 py-3">
              <div>
                <p className="text-[12.5px] font-semibold">{t('pickupCode')}</p>
                <p className="text-[12px] text-muted">{t('pickupCodeHint')}</p>
              </div>
              <p className="font-display text-3xl font-bold tracking-[0.2em] tabular-nums">
                {part.pickupCode}
              </p>
            </div>
          )}
          {part.confirmBy && (
            <p className="text-[13px] text-muted">
              {t('callNote', { phone: order.contactPhone })}{' '}
              {t('confirmBy', { time: time(part.confirmBy) })}
            </p>
          )}
          {part.pickupBy && (
            <Notice tone="info">{t('pickupBy', { time: time(part.pickupBy) })}</Notice>
          )}
          {part.paymentStatus === 'PAID_ONLINE' && (
            <p className="text-[13px] text-muted">{t('paidOnline')}</p>
          )}
          {order.paymentMode === 'DIRECT' &&
            part.fulfillment === 'DELIVERY' &&
            part.status === 'CONFIRMED' && (
              <p className="text-[13px] text-muted">
                {part.paymentStatus === 'PAID_TO_SELLER' ? t('paid') : t('unpaid')}
              </p>
            )}
          {part.deliveryPaymentDue && part.courierFee !== null && (
            <div className="grid gap-2 rounded-xl bg-soft px-4 py-3">
              <p className="text-[13.5px] font-semibold">{t('deliveryDueTitle')}</p>
              <p className="text-[12.5px] text-muted">
                {t('deliveryDueText', { price: formatPrice(part.courierFee) })}
              </p>
              <Button
                size="sm"
                className="justify-self-start"
                disabled={pending !== null}
                onClick={() =>
                  void pay(`/orders/${order.number}/parts/${part.id}/pay-delivery`, part.id)
                }
              >
                {pending === part.id
                  ? t('paying')
                  : t('payDelivery', { price: formatPrice(part.courierFee) })}
              </Button>
            </div>
          )}
          {part.courierTrackingUrl && (
            <a
              href={part.courierTrackingUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="justify-self-start text-[13.5px] font-semibold underline underline-offset-4"
            >
              {t('track')}
            </a>
          )}
          {part.cancelReason && (
            <Notice tone="info">
              {t.has(`cancelReasons.${part.cancelReason}`)
                ? t(`cancelReasons.${part.cancelReason}`)
                : part.cancelReason}
            </Notice>
          )}

          <ul className="grid gap-3">
            {part.items.map((item, index) => (
              <li key={index} className="grid grid-cols-[56px_1fr_auto] gap-3 text-[13.5px]">
                <Link
                  href={`/product/${item.productPath}`}
                  className="aspect-[3/4] overflow-hidden rounded-img bg-photo-1"
                >
                  {item.image && <ProductImage url={item.image.url} alt="" sizes="56px" />}
                </Link>
                <div>
                  {item.brand && <p className="font-bold">{item.brand}</p>}
                  <p className="text-muted">{item.title}</p>
                  <p className="tabular-nums">
                    {item.size ? `EU ${item.size} · ` : ''}× {item.quantity}
                  </p>
                </div>
                <div className="grid content-start justify-items-end gap-1 tabular-nums">
                  <span className="font-bold">{formatPrice(item.unitPrice * item.quantity)}</span>
                  {item.originalPrice > item.unitPrice && (
                    <DiscountBadge
                      percent={Math.floor(
                        ((item.originalPrice - item.unitPrice) * 100) / item.originalPrice,
                      )}
                    />
                  )}
                </div>
              </li>
            ))}
          </ul>

          <dl className="grid gap-1 border-t border-dashed border-line pt-3 text-[13px]">
            <div className="flex justify-between gap-3">
              <dt className="text-muted">
                {part.fulfillment === 'PICKUP' ? t('storeAddress') : t('deliveryAddress')}
              </dt>
              <dd className="text-right">
                {part.fulfillment === 'PICKUP' ? part.store.address : part.deliveryAddress}
              </dd>
            </div>
            {part.courierFee !== null && (
              <div className="flex justify-between">
                <dt className="text-muted">
                  {t('courierFee', { price: formatPrice(part.courierFee) })}
                </dt>
              </div>
            )}
            <div className="flex justify-between font-bold tabular-nums">
              <dt>{t('total')}</dt>
              <dd>{formatPrice(part.itemsTotal)}</dd>
            </div>
          </dl>

          {(part.returnBy || part.returns.length > 0) && (
            <div className="grid gap-1 text-[13px]">
              {part.returnBy && (
                <p className="text-muted">
                  {t('returnBy', {
                    date: format.dateTime(new Date(part.returnBy), {
                      day: 'numeric',
                      month: 'long',
                    }),
                  })}
                </p>
              )}
              {part.returns.map((entry, index) => (
                <p key={index}>
                  {entry.status === 'ACCEPTED'
                    ? t('returnAccepted', { title: entry.title, quantity: entry.quantity })
                    : t('returnRejected', { title: entry.title, reason: entry.reason ?? '' })}
                </p>
              ))}
            </div>
          )}
          {part.refunds.length > 0 && (
            <ul className="grid gap-1 text-[13px]">
              {part.refunds.map((refund, index) => (
                <li key={index} className="flex flex-wrap justify-between gap-2">
                  <span>{t('refund', { price: formatPrice(refund.amount) })}</span>
                  <span className="text-muted">{t(`refundStatus.${refund.status}`)}</span>
                </li>
              ))}
            </ul>
          )}

          {part.canCancel && (
            <Button
              size="sm"
              variant="ghost"
              className="justify-self-start"
              disabled={pending !== null}
              onClick={() => void cancel(part.id)}
            >
              {t('cancel')}
            </Button>
          )}
        </section>
      ))}
    </div>
  );
}

/** The order link with a copy button; the token is shown only right after checkout. */
export function OrderLink({ number, token }: { number: number; token: string }) {
  const t = useTranslations('orders');
  const toast = useToast();
  const [url, setUrl] = useState('');
  useEffect(() => setUrl(`${window.location.origin}/orders/${number}?t=${token}`), [number, token]);
  return (
    <div className="grid gap-2 rounded-2xl border border-line bg-surface p-4">
      <p className="font-bold">{t('link')}</p>
      <p className="text-[13px] text-muted">{t('linkHint')}</p>
      <div className="flex gap-2">
        <input
          readOnly
          value={url}
          aria-label={t('link')}
          onFocus={(event) => event.currentTarget.select()}
          className="min-w-0 flex-1 rounded-ctl border border-line bg-soft px-3 py-2 text-[13px]"
        />
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            void navigator.clipboard.writeText(url).then(() => toast({ title: t('copied') }))
          }
        >
          {t('copy')}
        </Button>
      </div>
    </div>
  );
}
