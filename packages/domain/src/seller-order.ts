/**
 * Lifecycle of the part of an order one store fulfils. Every status change goes through
 * `transitionSellerOrder`, so who may do what, and when, is defined in one place.
 */

export type SellerOrderStatus =
  | 'AWAITING_PAYMENT'
  | 'NEW'
  | 'CONFIRMED'
  | 'READY_FOR_PICKUP'
  | 'COURIER_REQUESTED'
  | 'HANDED_TO_COURIER'
  | 'COMPLETED'
  | 'CANCELLED';
export type Fulfillment = 'PICKUP' | 'DELIVERY';
export type OrderActor = 'CUSTOMER' | 'STORE' | 'SYSTEM' | 'ADMIN';
export type SellerOrderAction =
  | 'paid'
  | 'confirm'
  | 'readyForPickup'
  | 'requestCourier'
  | 'handToCourier'
  | 'complete'
  | 'cancel';

/** What happens to reserved stock on a transition. */
export type StockEffect = 'release' | 'commit' | null;

export const FINAL_STATUSES: readonly SellerOrderStatus[] = ['COMPLETED', 'CANCELLED'];

interface Rule {
  from: readonly SellerOrderStatus[];
  to: SellerOrderStatus;
  actors: readonly OrderActor[];
  fulfillment?: Fulfillment;
}

const RULES: Record<Exclude<SellerOrderAction, 'cancel'>, Rule> = {
  // The buyer paid online: only now does the store see the order.
  paid: { from: ['AWAITING_PAYMENT'], to: 'NEW', actors: ['SYSTEM'] },
  confirm: { from: ['NEW'], to: 'CONFIRMED', actors: ['STORE', 'ADMIN'] },
  readyForPickup: {
    from: ['CONFIRMED'],
    to: 'READY_FOR_PICKUP',
    actors: ['STORE', 'ADMIN'],
    fulfillment: 'PICKUP',
  },
  requestCourier: {
    from: ['CONFIRMED'],
    to: 'COURIER_REQUESTED',
    actors: ['STORE', 'ADMIN'],
    fulfillment: 'DELIVERY',
  },
  handToCourier: {
    from: ['COURIER_REQUESTED'],
    to: 'HANDED_TO_COURIER',
    actors: ['STORE', 'ADMIN'],
    fulfillment: 'DELIVERY',
  },
  complete: {
    from: ['READY_FOR_PICKUP', 'HANDED_TO_COURIER'],
    to: 'COMPLETED',
    actors: ['STORE', 'ADMIN'],
  },
};

/**
 * Who may cancel from which status: the buyer only before the store has confirmed. An unpaid
 * order is paid as a whole or not at all, so only the system cancels it, when payment time
 * runs out; a part cancelled on its own would leave the payment with the wrong amount.
 */
const CANCEL_FROM: Record<OrderActor, readonly SellerOrderStatus[]> = {
  CUSTOMER: ['NEW'],
  STORE: ['NEW', 'CONFIRMED', 'READY_FOR_PICKUP', 'COURIER_REQUESTED'],
  // Not paid, not confirmed, or not picked up in time.
  SYSTEM: ['AWAITING_PAYMENT', 'NEW', 'READY_FOR_PICKUP'],
  ADMIN: ['NEW', 'CONFIRMED', 'READY_FOR_PICKUP', 'COURIER_REQUESTED', 'HANDED_TO_COURIER'],
};

export interface Transition {
  to: SellerOrderStatus;
  stock: StockEffect;
}

/**
 * The next status, or null when the action is not allowed for this actor, status and
 * fulfillment. Stock leaves the shelf when the goods leave the store: on hand-over to a
 * courier or on pickup.
 */
export function transitionSellerOrder(
  action: SellerOrderAction,
  current: { status: SellerOrderStatus; fulfillment: Fulfillment },
  actor: OrderActor,
): Transition | null {
  if (action === 'cancel') {
    if (!CANCEL_FROM[actor].includes(current.status)) return null;
    // Goods handed to a courier are already off our stock; nothing to release.
    return {
      to: 'CANCELLED',
      stock: current.status === 'HANDED_TO_COURIER' ? null : 'release',
    };
  }
  const rule = RULES[action];
  if (!rule.actors.includes(actor) || !rule.from.includes(current.status)) return null;
  if (rule.fulfillment && rule.fulfillment !== current.fulfillment) return null;
  const leavesStore =
    action === 'handToCourier' || (action === 'complete' && current.status === 'READY_FOR_PICKUP');
  return { to: rule.to, stock: leavesStore ? 'commit' : null };
}

export type OrderOverallStatus =
  | 'AWAITING_PAYMENT'
  | 'AWAITING_CONFIRMATION'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'PARTIALLY_COMPLETED'
  | 'CANCELLED';

/** What the buyer sees for the whole order, from the statuses of its store parts. */
export function overallOrderStatus(statuses: readonly SellerOrderStatus[]): OrderOverallStatus {
  if (statuses.includes('AWAITING_PAYMENT')) return 'AWAITING_PAYMENT';
  const open = statuses.filter((status) => !FINAL_STATUSES.includes(status));
  const completed = statuses.filter((status) => status === 'COMPLETED').length;
  if (open.length === 0) {
    if (completed === 0) return 'CANCELLED';
    return completed === statuses.length ? 'COMPLETED' : 'PARTIALLY_COMPLETED';
  }
  return open.every((status) => status === 'NEW') && completed === 0
    ? 'AWAITING_CONFIRMATION'
    : 'IN_PROGRESS';
}

/** A store has this long to confirm a new order before it is cancelled and stock released. */
export const CONFIRM_WITHIN_HOURS = 24;
/** A ready pickup order waits this long; then it is cancelled and the goods go back on sale. */
export const PICKUP_WINDOW_HOURS = 48;
/** Buyers can bring goods back to the store within this many days of receiving them. */
export const RETURN_WINDOW_DAYS = 14;

/** Why a store cancels; shown to the buyer as a translated text. */
export const STORE_CANCEL_REASONS = [
  'store.outOfStock',
  'store.customerUnreachable',
  'store.customerRefused',
  'store.other',
] as const;
export type StoreCancelReason = (typeof STORE_CANCEL_REASONS)[number];

/**
 * DIRECT: the buyer pays the store (cash, card or Kaspi at the counter, a Kaspi invoice for
 * delivery). ONLINE: the buyer pays the platform by card at checkout; the platform refunds
 * cancellations and returns and pays the store out after the return window.
 */
export type PaymentMode = 'DIRECT' | 'ONLINE';
export type PaymentStatus = 'UNPAID' | 'PAID_TO_SELLER' | 'PAID_ONLINE';
export type StoreAction = Exclude<SellerOrderAction, 'paid'> | 'markPaid' | 'billDelivery';

/** An online order not paid within this time is cancelled and its sizes go back on sale. */
export const PAYMENT_WINDOW_MINUTES = 30;

export function returnDeadline(completedAt: Date): Date {
  return new Date(completedAt.getTime() + RETURN_WINDOW_DAYS * 86_400_000);
}

export function canAcceptReturn(completedAt: Date | null, now = new Date()): boolean {
  return completedAt !== null && now < returnDeadline(completedAt);
}

/**
 * What the store can do now.
 *
 * DIRECT delivery: the store bills the buyer (goods + courier, Kaspi Pay), marks the order
 * paid and only then calls a courier. Pickup orders are paid at the counter.
 *
 * ONLINE delivery: the goods are already paid. The store enters the courier's price, the buyer
 * pays it on the order page, and only then the store calls the courier. A price of zero
 * (free delivery) counts as paid at once.
 */
export function storeActions(current: {
  status: SellerOrderStatus;
  fulfillment: Fulfillment;
  paymentStatus: PaymentStatus;
  paymentMode?: PaymentMode;
  courierFee?: number | null;
  deliveryPaid?: boolean;
}): StoreAction[] {
  const online = current.paymentMode === 'ONLINE';
  const deliveryPaid = online
    ? current.deliveryPaid === true
    : current.paymentStatus === 'PAID_TO_SELLER';
  const actions: StoreAction[] = [];
  for (const action of [
    'confirm',
    'readyForPickup',
    'requestCourier',
    'handToCourier',
    'complete',
    'cancel',
  ] as const) {
    if (!transitionSellerOrder(action, current, 'STORE')) continue;
    if (action === 'requestCourier' && !deliveryPaid) continue;
    actions.push(action);
  }
  const awaitingDeliveryPrice =
    current.fulfillment === 'DELIVERY' && current.status === 'CONFIRMED';
  if (online) {
    if (awaitingDeliveryPrice && (current.courierFee ?? null) === null)
      actions.push('billDelivery');
  } else if (awaitingDeliveryPrice && current.paymentStatus === 'UNPAID') actions.push('markPaid');
  return actions;
}
