import { z } from 'zod';
import { isValidKzIban, normalizeIban } from './iban.js';

/** Amounts are whole tiyn (1 ₸ = 100 tiyn). */
const money = z.number().int();

export const LEDGER_ENTRY_TYPES = [
  'SALE',
  'COMMISSION',
  'DELIVERY',
  'REFUND',
  'COMMISSION_REFUND',
  'PAYOUT',
] as const;

export const ledgerEntrySchema = z.object({
  id: z.uuid(),
  type: z.enum(LEDGER_ENTRY_TYPES),
  amount: money,
  /** Order number for sales, refunds and commissions. */
  orderNumber: z.number().int().nullable(),
  sellerOrderId: z.uuid().nullable(),
  /** From when the money can be paid out (end of the return window for sales). */
  availableAt: z.iso.datetime({ offset: true }),
  createdAt: z.iso.datetime({ offset: true }),
});

export const payoutSchema = z.object({
  id: z.uuid(),
  amount: money,
  iban: z.string(),
  recipient: z.string(),
  reference: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
});
export type Payout = z.infer<typeof payoutSchema>;

export const payoutDetailsSchema = z.object({ iban: z.string(), recipient: z.string() });

/** A store's money from online sales, for the store owner. */
export const storeFinanceSchema = z.object({
  /** Online payments are switched on for the platform. */
  onlinePayments: z.boolean(),
  /** Can be paid out now. */
  available: money,
  /** Sales still within their 14-day return window. */
  pending: money,
  /** The platform's share of online sales, e.g. 0.1 = 10%. */
  commissionRate: z.number(),
  payoutDetails: payoutDetailsSchema.nullable(),
  entries: z.array(ledgerEntrySchema),
  payouts: z.array(payoutSchema),
});
export type StoreFinance = z.infer<typeof storeFinanceSchema>;

export const updatePayoutDetailsRequestSchema = z.strictObject({
  iban: z
    .string()
    .trim()
    .max(40, 'iban.invalid')
    .refine(isValidKzIban, { message: 'iban.invalid' })
    .transform(normalizeIban),
  /** The account holder exactly as the bank has it: the store's IP or TOO name. */
  recipient: z.string().trim().min(3, 'recipient.tooShort').max(200, 'recipient.tooLong'),
});
export type UpdatePayoutDetailsRequest = z.input<typeof updatePayoutDetailsRequestSchema>;

// ───────────────────────── admin ─────────────────────────

export const adminPayoutRowSchema = z.object({
  storeId: z.uuid(),
  storeName: z.string(),
  binIin: z.string(),
  available: money,
  pending: money,
  commissionRate: z.number(),
  payoutDetails: payoutDetailsSchema.nullable(),
  lastPayoutAt: z.iso.datetime({ offset: true }).nullable(),
});
export const adminPayoutListSchema = z.object({
  onlinePayments: z.boolean(),
  stores: z.array(adminPayoutRowSchema),
  /** Refunds the provider refused after all retries: someone has to look. */
  failedRefunds: z.number().int(),
  /** Their orders (the latest 20), to open and retry. */
  failedRefundOrders: z.array(
    z.object({ sellerOrderId: z.uuid(), number: z.number().int(), amount: money }),
  ),
});
export type AdminPayoutList = z.infer<typeof adminPayoutListSchema>;

export const createPayoutRequestSchema = z.strictObject({
  amount: z.number().int().min(100, 'amount.tooSmall').max(100_000_000_00, 'amount.tooLarge'),
  /** Number of the payment order in the bank, so the transfer can be found later. */
  reference: z.string().trim().min(1, 'reference.required').max(100, 'reference.tooLong'),
});
export type CreatePayoutRequest = z.input<typeof createPayoutRequestSchema>;

export const setCommissionRequestSchema = z.strictObject({
  /** Percent, up to one decimal: 12.5 means 12.5%. */
  percent: z
    .number()
    .min(0, 'commission.range')
    .max(50, 'commission.range')
    .refine((value) => Math.abs(value * 10 - Math.round(value * 10)) < 1e-9, {
      message: 'commission.precision',
    }),
});
