'use client';

import { ApiError, apiRequest, NetworkError } from '@lastsize/contracts';
import { Button, Notice, TextField, useToast } from '@lastsize/ui';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useRouter } from '@/i18n/navigation';

/** The store's bank account (KZ IBAN) and its holder, where payouts are sent. */
export function PayoutDetailsForm({
  storeId,
  initial,
}: {
  storeId: string;
  initial: { iban: string; recipient: string } | null;
}) {
  const t = useTranslations('finance');
  const errors = useTranslations('errors');
  const toast = useToast();
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setPending(true);
    setFieldErrors({});
    setFormError(null);
    try {
      await apiRequest(
        'PUT',
        `/seller/stores/${encodeURIComponent(storeId)}/finance/payout-details`,
        {
          iban: String(data.get('iban') ?? ''),
          recipient: String(data.get('recipient') ?? ''),
        },
      );
      toast({ title: t('saved') });
      router.refresh();
    } catch (error) {
      if (error instanceof ApiError && error.status === 422) {
        setFieldErrors(
          Object.fromEntries(
            Object.entries(error.fieldErrors()).map(([path, code]) => [
              path,
              t.has(`errors.${code}`) ? t(`errors.${code}`) : errors('generic'),
            ]),
          ),
        );
      } else if (error instanceof ApiError) {
        setFormError(error.problem?.detail ?? errors('generic'));
      } else {
        setFormError(error instanceof NetworkError ? errors('network') : errors('generic'));
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-3" noValidate>
      {formError && <Notice>{formError}</Notice>}
      <TextField
        label={t('iban')}
        name="iban"
        defaultValue={initial?.iban ?? ''}
        placeholder="KZ00 000K ZT00 0000 0000"
        autoComplete="off"
        spellCheck={false}
        error={fieldErrors.iban}
        required
      />
      <TextField
        label={t('recipient')}
        name="recipient"
        defaultValue={initial?.recipient ?? ''}
        placeholder={t('recipientHint')}
        error={fieldErrors.recipient}
        required
      />
      <Button type="submit" disabled={pending} className="justify-self-start">
        {t('save')}
      </Button>
    </form>
  );
}
