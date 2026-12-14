'use client';

import { ApiError, apiRequest } from '@lastsize/contracts';
import { Button, formatPrice, TextField, useToast } from '@lastsize/ui';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';

const MESSAGES: Record<string, string> = {
  'payout.noDetails': 'Магазин не указал счёт для выплат',
  'payout.exceedsAvailable': 'Больше, чем можно выплатить',
  'amount.tooSmall': 'Минимум 1 ₸',
  'amount.tooLarge': 'Слишком большая сумма',
  'reference.required': 'Укажите номер платёжного поручения',
  'reference.tooLong': 'Слишком длинно',
  'commission.range': 'От 0 до 50%',
  'commission.precision': 'Не больше одного знака после запятой',
};

function useSubmit() {
  const router = useRouter();
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  async function run(path: string, method: 'POST' | 'PUT', body: unknown, done: string) {
    setPending(true);
    setErrors({});
    try {
      await apiRequest(method, path, body);
      toast({ title: done });
      router.refresh();
      return true;
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 422) {
        setErrors(
          Object.fromEntries(
            Object.entries(caught.fieldErrors()).map(([field, code]) => [
              field,
              MESSAGES[code] ?? 'Проверьте значение',
            ]),
          ),
        );
      } else {
        toast({
          title:
            caught instanceof ApiError
              ? (caught.problem?.detail ?? 'Не получилось')
              : 'Нет соединения с сервером',
        });
      }
      return false;
    } finally {
      setPending(false);
    }
  }
  return { pending, errors, run };
}

/** Tenge as typed ("12 500,50") to tiyn; null when it is not a number. */
function toTiyn(value: string): number | null {
  const number = Number(value.replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(number) ? Math.round(number * 100) : null;
}

export function PayoutForm({
  storeId,
  available,
  hasDetails,
}: {
  storeId: string;
  available: number;
  hasDetails: boolean;
}) {
  const { pending, errors, run } = useSubmit();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const amount = toTiyn(String(data.get('amount') ?? '')) ?? -1;
    if (
      !window.confirm(`Записать выплату ${formatPrice(Math.max(0, amount))}? Отменить её нельзя.`)
    )
      return;
    const ok = await run(
      `/admin/payouts/${storeId}`,
      'POST',
      { amount, reference: String(data.get('reference') ?? '') },
      'Выплата записана',
    );
    if (ok) form.reset();
  }

  if (!hasDetails || available < 100)
    return (
      <p className="text-[13px] text-muted">
        {hasDetails ? 'Нечего выплачивать.' : 'Выплата появится, когда магазин укажет счёт.'}
      </p>
    );
  return (
    <form onSubmit={submit} className="grid gap-2" noValidate>
      <p className="font-semibold">Записать выплату</p>
      <TextField
        label="Сумма, ₸"
        name="amount"
        inputMode="decimal"
        defaultValue={String(available / 100)}
        error={errors.amount}
      />
      <TextField label="№ платёжного поручения" name="reference" error={errors.reference} />
      <Button type="submit" size="sm" disabled={pending} className="justify-self-start">
        Записать
      </Button>
    </form>
  );
}

export function CommissionForm({ storeId, rate }: { storeId: string; rate: number }) {
  const { pending, errors, run } = useSubmit();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const raw = String(new FormData(event.currentTarget).get('percent') ?? '').replace(',', '.');
    await run(
      `/admin/stores/${storeId}/commission`,
      'PUT',
      { percent: Number(raw) },
      'Комиссия изменена',
    );
  }

  return (
    <form onSubmit={submit} className="grid gap-2" noValidate>
      <p className="font-semibold">Комиссия</p>
      <TextField
        label="Процент с онлайн-продаж"
        name="percent"
        inputMode="decimal"
        defaultValue={String(Math.round(rate * 1000) / 10)}
        error={errors.percent}
      />
      <p className="text-[12px] text-muted">Только для новых заказов.</p>
      <Button
        type="submit"
        size="sm"
        variant="ghost"
        disabled={pending}
        className="justify-self-start"
      >
        Сохранить
      </Button>
    </form>
  );
}
