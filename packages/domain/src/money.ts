/**
 * Money of online orders. Amounts are whole tiyn (1 ₸ = 100 tiyn); every split rounds to whole
 * tiyn so the parts always add up to what the buyer paid.
 */

/** The platform's commission on a store's goods, at the store's rate (0.1 = 10%). */
export function commissionFor(itemsTotal: number, rate: number): number {
  if (rate <= 0) return 0;
  return Math.round(itemsTotal * rate);
}

/**
 * The share of the commission that goes back to the store when part of the goods is
 * returned: in proportion to the refunded amount, never more than was charged.
 */
export function commissionRefundFor(
  refunded: number,
  itemsTotal: number,
  commission: number,
): number {
  if (itemsTotal <= 0 || commission <= 0) return 0;
  return Math.min(commission, Math.round((commission * refunded) / itemsTotal));
}

/** A store's money: what can be paid out now and what is still within the return window. */
export function storeBalance(
  entries: readonly { amount: number; availableAt: Date }[],
  now = new Date(),
): { available: number; pending: number } {
  let available = 0;
  let pending = 0;
  for (const entry of entries) {
    if (entry.availableAt <= now) available += entry.amount;
    else pending += entry.amount;
  }
  return { available, pending };
}
