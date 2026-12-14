'use client';

import { ApiError, apiRequest } from '@lastsize/contracts';
import { Button, formatPrice, Notice } from '@lastsize/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';

interface MockPayment {
  amount: number;
  description: string;
  state: 'PENDING' | 'PAID' | 'FAILED';
  returnUrl: string;
}

/** Stands in for a bank's card page during development. No card data is asked for. */
export function MockBankPage({ id }: { id: string }) {
  const t = useTranslations('mockBank');
  const errors = useTranslations('errors');
  const [payment, setPayment] = useState<MockPayment | null>(null);
  const [missing, setMissing] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiRequest<MockPayment>('GET', `/mock-bank/${encodeURIComponent(id)}`)
      .then(setPayment)
      .catch(() => setMissing(true));
  }, [id]);

  async function finish(outcome: 'pay' | 'decline') {
    setPending(true);
    setError(null);
    try {
      const { returnUrl } = await apiRequest<{ returnUrl: string }>(
        'POST',
        `/mock-bank/${encodeURIComponent(id)}`,
        { outcome },
      );
      window.location.assign(returnUrl);
    } catch (cause) {
      setError(
        cause instanceof ApiError
          ? (cause.problem?.detail ?? errors('generic'))
          : errors('network'),
      );
      setPending(false);
    }
  }

  return (
    <section className="grid gap-4 rounded-2xl border border-line bg-surface p-5">
      <h1 className="font-display text-2xl font-bold">{t('title')}</h1>
      <Notice tone="info">{t('warning')}</Notice>
      {missing && <Notice>{t('notFound')}</Notice>}
      {error && <Notice>{error}</Notice>}
      {payment && (
        <>
          <div>
            <p className="text-[13px] text-muted">{payment.description}</p>
            <p className="text-[13px] text-muted">{t('amount')}</p>
            <p className="font-display text-3xl font-bold tabular-nums">
              {formatPrice(payment.amount)}
            </p>
          </div>
          {payment.state === 'PENDING' ? (
            <div className="grid gap-2">
              <Button block disabled={pending} onClick={() => void finish('pay')}>
                {t('pay')}
              </Button>
              <Button
                block
                variant="ghost"
                disabled={pending}
                onClick={() => void finish('decline')}
              >
                {t('decline')}
              </Button>
            </div>
          ) : (
            <>
              <p className="text-[13.5px]">{t('done')}</p>
              <a href={payment.returnUrl} className="font-semibold underline underline-offset-4">
                {t('back')}
              </a>
            </>
          )}
        </>
      )}
    </section>
  );
}
