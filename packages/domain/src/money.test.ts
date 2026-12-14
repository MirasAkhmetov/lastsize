import { describe, expect, it } from 'vitest';
import { commissionFor, commissionRefundFor, storeBalance } from './money.js';

describe('commission', () => {
  it('rounds to whole tiyn and is zero without a rate', () => {
    expect(commissionFor(1_999_900, 0.1)).toBe(199_990);
    expect(commissionFor(333, 0.1)).toBe(33);
    expect(commissionFor(1_000_000, 0)).toBe(0);
  });

  it('gives back the returned share, never more than was charged', () => {
    expect(commissionRefundFor(500_000, 1_000_000, 100_000)).toBe(50_000);
    expect(commissionRefundFor(1_000_000, 1_000_000, 100_000)).toBe(100_000);
    expect(commissionRefundFor(2_000_000, 1_000_000, 100_000)).toBe(100_000);
    expect(commissionRefundFor(500_000, 1_000_000, 0)).toBe(0);
  });
});

describe('storeBalance', () => {
  it('splits money that can be paid out from money still in the return window', () => {
    const now = new Date('2026-12-01T00:00:00Z');
    expect(
      storeBalance(
        [
          { amount: 1_000_000, availableAt: new Date('2026-11-20T00:00:00Z') },
          { amount: -100_000, availableAt: new Date('2026-11-20T00:00:00Z') },
          { amount: 500_000, availableAt: new Date('2026-12-10T00:00:00Z') },
          { amount: -900_000, availableAt: new Date('2026-11-25T00:00:00Z') },
        ],
        now,
      ),
    ).toEqual({ available: 0, pending: 500_000 });
  });
});
