import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import {
  type AdminPayoutList,
  adminPayoutListSchema,
  createPayoutRequestSchema,
  setCommissionRequestSchema,
  type StoreFinance,
  storeFinanceSchema,
  updatePayoutDetailsRequestSchema,
} from '@lastsize/contracts';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AuthContext } from '../auth/auth.types';
import { CurrentAuth, Public, RequirePermissions, RequireStoreAccess } from '../auth/decorators';
import { RateLimiterService } from '../security/rate-limiter.service';
import { ZodValidationPipe } from '../security/zod-validation.pipe';
import { FinanceService } from './finance.service';
import { MockBankProvider } from './mock-bank';
import { PAYMENT_PROVIDER, type PaymentProvider } from './payment-provider';
import { PaymentsService } from './payments.service';

const uuid = new ParseUUIDPipe({ errorHttpStatusCode: 404 });
const CALLBACKS_PER_IP = { name: 'pay:callback', limit: 600, windowSeconds: 60 };

/**
 * Server-to-server notifications from the payment provider. CSRF checks skip /webhooks/;
 * authenticity comes from the provider's signature, and the outcome is read back from the
 * provider anyway.
 */
@Controller('webhooks/payments')
export class PaymentWebhooksController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly rateLimiter: RateLimiterService,
  ) {}

  @Public()
  @Post(':provider')
  @HttpCode(200)
  async callback(
    @Param('provider') provider: string,
    @Req() request: FastifyRequest & { rawBody?: Buffer },
  ): Promise<{ ok: true }> {
    await this.rateLimiter.consume(CALLBACKS_PER_IP, request.ip);
    await this.payments.handleCallback(
      provider,
      request.headers,
      request.rawBody ?? Buffer.alloc(0),
    );
    return { ok: true };
  }
}

const mockOutcomeSchema = z.strictObject({ outcome: z.enum(['pay', 'decline']) });

/** The test bank's page (/pay/mock/<id> on the site). Only exists with PAYMENTS_PROVIDER=mock. */
@Controller('mock-bank')
export class MockBankController {
  constructor(
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly payments: PaymentsService,
  ) {}

  private get bank(): MockBankProvider {
    if (!(this.provider instanceof MockBankProvider)) throw new NotFoundException();
    return this.provider;
  }

  @Public()
  @Get(':id')
  async show(@Param('id') id: string) {
    const payment = await this.bank.find(id);
    if (!payment) throw new NotFoundException('Платёж не найден');
    return {
      amount: payment.amount,
      description: payment.description,
      state: payment.state,
      returnUrl: payment.returnUrl,
    };
  }

  @Public()
  @Post(':id')
  @HttpCode(200)
  async complete(
    @Param('id') id: string,
    @Body(new ZodValidationPipe(mockOutcomeSchema)) body: z.output<typeof mockOutcomeSchema>,
  ): Promise<{ returnUrl: string }> {
    const done = await this.bank.complete(id, body.outcome);
    if (!done) throw new NotFoundException('Платёж не найден или уже завершён');
    // Exactly what a real bank does: a signed server-to-server notification.
    await this.payments.handleCallback('mock', done.callback.headers, done.callback.body);
    return { returnUrl: done.payment.returnUrl };
  }
}

/** The store owner's money from online sales and where it is paid to. */
@Controller('seller/stores/:storeId/finance')
export class SellerFinanceController {
  constructor(private readonly finance: FinanceService) {}

  @Get()
  @RequireStoreAccess('finance:manage')
  async show(@Param('storeId') storeId: string): Promise<StoreFinance> {
    return storeFinanceSchema.parse(await this.finance.storeFinance(storeId));
  }

  @Put('payout-details')
  @HttpCode(204)
  @RequireStoreAccess('finance:manage')
  async payoutDetails(
    @Param('storeId') storeId: string,
    @Body(new ZodValidationPipe(updatePayoutDetailsRequestSchema))
    body: z.output<typeof updatePayoutDetailsRequestSchema>,
    @CurrentAuth() auth: AuthContext,
    @Req() request: FastifyRequest,
  ): Promise<void> {
    await this.finance.updatePayoutDetails(storeId, body, { userId: auth.user.id, request });
  }
}

/** Payouts to stores, commissions and stuck refunds. */
@Controller('admin')
export class AdminFinanceController {
  constructor(
    private readonly finance: FinanceService,
    private readonly payments: PaymentsService,
  ) {}

  @Get('payouts')
  @RequirePermissions('admin:access', 'payment:read')
  async list(): Promise<AdminPayoutList> {
    return adminPayoutListSchema.parse(await this.finance.adminList());
  }

  @Post('payouts/:storeId')
  @HttpCode(204)
  @RequirePermissions('admin:access', 'payout:manage')
  async payout(
    @Param('storeId', uuid) storeId: string,
    @Body(new ZodValidationPipe(createPayoutRequestSchema))
    body: z.output<typeof createPayoutRequestSchema>,
    @CurrentAuth() auth: AuthContext,
    @Req() request: FastifyRequest,
  ): Promise<void> {
    await this.finance.createPayout(storeId, body, { userId: auth.user.id, request });
  }

  @Put('stores/:storeId/commission')
  @HttpCode(204)
  @RequirePermissions('admin:access', 'payout:manage')
  async commission(
    @Param('storeId', uuid) storeId: string,
    @Body(new ZodValidationPipe(setCommissionRequestSchema))
    body: z.output<typeof setCommissionRequestSchema>,
    @CurrentAuth() auth: AuthContext,
    @Req() request: FastifyRequest,
  ): Promise<void> {
    await this.finance.setCommission(storeId, body.percent, { userId: auth.user.id, request });
  }

  @Post('refunds/:refundId/retry')
  @HttpCode(204)
  @RequirePermissions('admin:access', 'payment:manage')
  async retryRefund(@Param('refundId', uuid) refundId: string): Promise<void> {
    await this.payments.retryRefund(refundId);
  }
}
