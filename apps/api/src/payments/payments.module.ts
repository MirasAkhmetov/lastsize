import { Module } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { API_ENV, type ApiEnv } from '../config/api-env';
import { REDIS } from '../infrastructure/infrastructure.module';
import { FinanceService } from './finance.service';
import { MockBankProvider } from './mock-bank';
import { DisabledPaymentProvider, PAYMENT_PROVIDER } from './payment-provider';
import {
  AdminFinanceController,
  MockBankController,
  PaymentWebhooksController,
  SellerFinanceController,
} from './payments.controller';
import { PaymentsService } from './payments.service';

@Module({
  controllers: [
    PaymentWebhooksController,
    MockBankController,
    SellerFinanceController,
    AdminFinanceController,
  ],
  providers: [
    {
      provide: PAYMENT_PROVIDER,
      inject: [API_ENV, REDIS],
      useFactory: (env: ApiEnv, redis: Redis) =>
        env.PAYMENTS_PROVIDER === 'mock'
          ? new MockBankProvider(
              redis,
              env.REDIS_KEY_PREFIX,
              env.PUBLIC_SITE_URL,
              env.SECRETS_ENCRYPTION_KEY,
            )
          : new DisabledPaymentProvider(),
    },
    PaymentsService,
    FinanceService,
  ],
  exports: [PaymentsService, PAYMENT_PROVIDER],
})
export class PaymentsModule {}
