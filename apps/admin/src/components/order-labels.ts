import type { PillTone } from '@lastsize/ui';

export const ORDER_STATUS: Record<string, { label: string; tone: PillTone }> = {
  AWAITING_PAYMENT: { label: 'Ждёт оплаты', tone: 'muted' },
  NEW: { label: 'Ждёт подтверждения', tone: 'warn' },
  CONFIRMED: { label: 'Подтверждён', tone: 'info' },
  READY_FOR_PICKUP: { label: 'Готов к выдаче', tone: 'info' },
  COURIER_REQUESTED: { label: 'Вызван курьер', tone: 'info' },
  HANDED_TO_COURIER: { label: 'У курьера', tone: 'info' },
  COMPLETED: { label: 'Выполнен', tone: 'ok' },
  CANCELLED: { label: 'Отменён', tone: 'muted' },
};

export const CANCEL_REASON: Record<string, string> = {
  'customer.cancelled': 'Отменил покупатель',
  'system.notConfirmed': 'Магазин не подтвердил за 24 ч',
  'system.notPickedUp': 'Не забрали за 48 ч',
  'store.outOfStock': 'Магазин: нет в наличии',
  'store.customerUnreachable': 'Магазин: не дозвонились',
  'store.customerRefused': 'Магазин: покупатель отказался',
  'store.other': 'Магазин: другая причина',
  'admin.cancelled': 'Отменила поддержка',
  'payment.expired': 'Не оплатили за 30 мин',
};

export const PAYMENT_STATUS: Record<string, { label: string; tone: PillTone }> = {
  PENDING: { label: 'Начат', tone: 'muted' },
  PAID: { label: 'Оплачен', tone: 'ok' },
  FAILED: { label: 'Отклонён', tone: 'muted' },
  EXPIRED: { label: 'Брошен', tone: 'muted' },
};

export const REFUND_STATUS: Record<string, { label: string; tone: PillTone }> = {
  PENDING: { label: 'В очереди', tone: 'info' },
  SUCCEEDED: { label: 'Выполнен', tone: 'ok' },
  FAILED: { label: 'Ошибка', tone: 'warn' },
};

export const REFUND_REASON: Record<string, string> = {
  'order.cancelled': 'отмена заказа',
  'return.accepted': 'возврат товара',
  'payment.notNeeded': 'оплата пришла после отмены или дважды',
};

const dateTime = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Almaty',
});
export const formatDateTime = (iso: string) => dateTime.format(new Date(iso));
export const percent = (rate: number) => `${Math.round(rate * 1000) / 10}%`;
