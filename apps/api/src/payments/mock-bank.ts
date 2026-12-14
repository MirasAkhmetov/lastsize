import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Redis } from 'ioredis';
import {
  InvalidCallbackError,
  type PaymentProvider,
  ProviderError,
  type ProviderPaymentState,
} from './payment-provider';

const TTL_SECONDS = 2 * 24 * 60 * 60;
const SIGNATURE_HEADER = 'x-mock-bank-signature';

export interface MockBankPayment {
  id: string;
  amount: number;
  refunded: number;
  state: ProviderPaymentState;
  description: string;
  returnUrl: string;
}

/**
 * A test bank for development and automated tests (PAYMENTS_PROVIDER=mock, refused in
 * production). It keeps payments in Redis, shows its own payment page on the site
 * (/pay/mock/<id>) and notifies the API with a signed callback, like a real provider.
 */
export class MockBankProvider implements PaymentProvider {
  readonly name = 'mock';
  private readonly callbackKey: Buffer;

  constructor(
    private readonly redis: Redis,
    private readonly keyPrefix: string,
    private readonly siteUrl: string,
    encryptionKey: string,
  ) {
    this.callbackKey = Buffer.from(
      hkdfSync(
        'sha256',
        Buffer.from(encryptionKey, 'base64'),
        Buffer.alloc(0),
        'lastsize/mock-bank-callback',
        32,
      ),
    );
  }

  async createPayment(input: {
    paymentId: string;
    amount: number;
    description: string;
    returnUrl: string;
  }): Promise<{ providerPaymentId: string; redirectUrl: string }> {
    const id = `mock_${randomBytes(12).toString('hex')}`;
    const payment: MockBankPayment = {
      id,
      amount: input.amount,
      refunded: 0,
      state: 'PENDING',
      description: input.description,
      returnUrl: input.returnUrl,
    };
    await this.save(payment);
    return { providerPaymentId: id, redirectUrl: `${this.siteUrl}/pay/mock/${id}` };
  }

  async getPayment(id: string): Promise<{ state: ProviderPaymentState; amount: number }> {
    const payment = await this.find(id);
    if (!payment) throw new ProviderError('not_found');
    return { state: payment.state, amount: payment.amount };
  }

  parseCallback(
    headers: Record<string, string | string[] | undefined>,
    rawBody: Buffer,
  ): { providerPaymentId: string } {
    const given = headers[SIGNATURE_HEADER];
    const expected = this.sign(rawBody);
    if (
      typeof given !== 'string' ||
      given.length !== expected.length ||
      !timingSafeEqual(Buffer.from(given), Buffer.from(expected))
    )
      throw new InvalidCallbackError('bad signature');
    const body = JSON.parse(rawBody.toString('utf8')) as { id?: unknown };
    if (typeof body.id !== 'string') throw new InvalidCallbackError('no payment id');
    return { providerPaymentId: body.id };
  }

  async refund(input: {
    providerPaymentId: string;
    amount: number;
    refundId: string;
  }): Promise<{ providerRefundId: string }> {
    const key = this.key(`refund:${input.refundId}`);
    // Idempotent like a real provider: the same refund id is refunded once.
    const done = await this.redis.get(key);
    if (done) return { providerRefundId: done };
    const payment = await this.find(input.providerPaymentId);
    if (!payment) throw new ProviderError('not_found');
    if (payment.state !== 'PAID') throw new ProviderError('not_paid');
    if (payment.refunded + input.amount > payment.amount)
      throw new ProviderError('amount_exceeds_payment');
    payment.refunded += input.amount;
    await this.save(payment);
    const providerRefundId = `mockrf_${randomBytes(8).toString('hex')}`;
    await this.redis.set(key, providerRefundId, 'EX', TTL_SECONDS);
    return { providerRefundId };
  }

  // ───────── the test bank's own page ─────────

  find(id: string): Promise<MockBankPayment | null> {
    if (!/^mock_[0-9a-f]{24}$/.test(id)) return Promise.resolve(null);
    return this.redis
      .get(this.key(`payment:${id}`))
      .then((value) => (value ? (JSON.parse(value) as MockBankPayment) : null));
  }

  /** The buyer pressed "pay" or "decline" on the test page. Returns the signed callback. */
  async complete(
    id: string,
    outcome: 'pay' | 'decline',
  ): Promise<{
    payment: MockBankPayment;
    callback: { headers: Record<string, string>; body: Buffer };
  } | null> {
    const payment = await this.find(id);
    if (!payment || payment.state !== 'PENDING') return null;
    payment.state = outcome === 'pay' ? 'PAID' : 'FAILED';
    await this.save(payment);
    const body = Buffer.from(JSON.stringify({ id }));
    return { payment, callback: { headers: { [SIGNATURE_HEADER]: this.sign(body) }, body } };
  }

  sign(body: Buffer): string {
    return createHmac('sha256', this.callbackKey).update(body).digest('hex');
  }

  private save(payment: MockBankPayment) {
    return this.redis.set(
      this.key(`payment:${payment.id}`),
      JSON.stringify(payment),
      'EX',
      TTL_SECONDS,
    );
  }

  private key(suffix: string) {
    return `${this.keyPrefix}mockbank:${suffix}`;
  }
}
