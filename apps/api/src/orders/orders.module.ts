import { Module } from '@nestjs/common';
import { CustomerModule } from '../customer/customer.module';
import { PaymentsModule } from '../payments/payments.module';
import { CartService } from './cart.service';
import { CheckoutService } from './checkout.service';
import { OrderSecrets } from './order-secrets';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';
import { SellerOrdersController } from './seller-orders.controller';
import { StoreOrdersService } from './store-orders.service';

@Module({
  imports: [CustomerModule, PaymentsModule],
  controllers: [OrdersController, SellerOrdersController],
  providers: [CartService, CheckoutService, OrderSecrets, OrdersService, StoreOrdersService],
  exports: [OrdersService, PaymentsModule],
})
export class OrdersModule {}
