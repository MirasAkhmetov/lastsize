/**
 * The bank or payment service that takes card payments. The buyer types card details on the
 * provider's own page, so card data never reaches this server. Everything a provider says
 * about money is checked by asking it again (`getPayment`), never taken from a callback alone.
 */
export const PAYMENT_PROVIDER = Symbol('PAYMENT_PROVIDER');

export type ProviderPaymentState = 'PENDING' | 'PAID' | 'FAILED';

export interface PaymentProvider {
  /** Stored with every payment, e.g. "mock" or "halyk". */
  readonly name: string;

  /** Registers a payment; the buyer is sent to `redirectUrl` to pay. */
  createPayment(input: {
    paymentId: string;
    amount: number;
    description: string;
    returnUrl: string;
  }): Promise<{ providerPaymentId: string; redirectUrl: string }>;

  /** The provider's own record: the only source of truth for whether money was taken. */
  getPayment(providerPaymentId: string): Promise<{ state: ProviderPaymentState; amount: number }>;

  /**
   * Authenticates a server-to-server notification and says which payment it is about.
   * Throws `InvalidCallbackError` when the signature does not match.
   */
  parseCallback(
    headers: Record<string, string | string[] | undefined>,
    rawBody: Buffer,
  ): { providerPaymentId: string };

  /**
   * Sends `amount` back to the card. `refundId` is our id, passed as the idempotency key, so
   * a retry after a timeout never refunds twice. Throws `ProviderError` when refused.
   */
  refund(input: {
    providerPaymentId: string;
    amount: number;
    refundId: string;
  }): Promise<{ providerRefundId: string }>;
}

export class InvalidCallbackError extends Error {}

/** A refusal or failure reported by the provider; `code` is safe to store and show admins. */
export class ProviderError extends Error {
  constructor(readonly code: string) {
    super(`payment provider error: ${code}`);
  }
}

/** Used when online payments are switched off: every call is a programming error. */
export class DisabledPaymentProvider implements PaymentProvider {
  readonly name = 'none';
  createPayment(): never {
    throw new ProviderError('disabled');
  }
  getPayment(): never {
    throw new ProviderError('disabled');
  }
  parseCallback(): never {
    throw new InvalidCallbackError('online payments are switched off');
  }
  refund(): never {
    throw new ProviderError('disabled');
  }
}
