import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { BrandReadModule } from '../brand/brand-read.module';
import { BRAND_WRITE_PORT_PROVIDER } from '../brand/brand-write.mongo.adapter';
import { Brand, BrandSchema } from '../brand/schemas/brand.schema';
import { Offer, OfferSchema } from '../offer/schemas/offer.schema';
import { AdminScopeModule } from '../admin/scope/admin-scope.module';
import { AdminRoleModule } from '../admin/roles/admin-role.module';
import { AdminActivityModule } from '../admin/activity/admin-activity.module';
import { FirebaseAuthGuard } from '../auth/firebase-auth.guard';
import { RateLimitGuard } from '../auth/rate-limit.guard';
import { DataAccessModule } from '../data-access/data-access.module';
import { MediaModule } from '../media/media.module';
import { User, UserSchema } from '../user/schemas/user.schema';
import { UserDataModule } from '../user/user-data.module';
import {
  AdminCatalogController,
  AdminCommerceController,
  CatalogController,
  CommerceController,
  CommercePaymentsController,
} from './catalog.controller';
import { CATALOG_BANNERS_PORT_PROVIDER } from './catalog-banners.mongo.adapter';
import { CATALOG_PRODUCTS_PORT_PROVIDER } from './catalog-products.mongo.adapter';
import { COMMERCE_CART_PORT_PROVIDER } from './commerce-cart.mongo.adapter';
import { COMMERCE_ORDERS_PORT_PROVIDER } from './commerce-orders.mongo.adapter';
import { CatalogMediaService } from './media.service';
import { CatalogService } from './catalog.service';
import { CommerceService } from './commerce.service';
import { COMMERCE_PAYMENT_PROVIDER } from './providers/commerce-payment.provider';
import { StripeCommercePaymentProvider } from './providers/stripe-commerce-payment.provider';
import { Cart, CartSchema } from './schemas/cart.schema';
import {
  CatalogBanner,
  CatalogBannerSchema,
} from './schemas/catalog-banner.schema';
import {
  CatalogProduct,
  CatalogProductSchema,
} from './schemas/catalog-product.schema';
import { CommerceOrder, CommerceOrderSchema } from './schemas/order.schema';
import {
  InventoryReservation,
  InventoryReservationSchema,
} from './schemas/inventory-reservation.schema';
import {
  PaymentAttempt,
  PaymentAttemptSchema,
} from './schemas/payment-attempt.schema';

@Module({
  imports: [
    JwtModule.register({ secret: process.env.JWT_ADMIN_SECRET }),
    AdminScopeModule,
    AdminRoleModule,
    AdminActivityModule,
    BrandReadModule,
    DataAccessModule,
    MediaModule,
    // #6464 Part K6: the order owner's market read goes through UserReadPort.
    UserDataModule,
    MongooseModule.forFeature([
      { name: Brand.name, schema: BrandSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: User.name, schema: UserSchema },
      { name: CatalogBanner.name, schema: CatalogBannerSchema },
      { name: CatalogProduct.name, schema: CatalogProductSchema },
      { name: Cart.name, schema: CartSchema },
      { name: CommerceOrder.name, schema: CommerceOrderSchema },
      { name: InventoryReservation.name, schema: InventoryReservationSchema },
      { name: PaymentAttempt.name, schema: PaymentAttemptSchema },
    ]),
  ],
  controllers: [
    CatalogController,
    AdminCatalogController,
    CommerceController,
    AdminCommerceController,
    CommercePaymentsController,
  ],
  providers: [
    CatalogService,
    CATALOG_BANNERS_PORT_PROVIDER,
    CATALOG_PRODUCTS_PORT_PROVIDER,
    // #6464 Part K5: the shop save writes the brand through BrandWritePort,
    // over the Brand model registered in the imports above.
    BRAND_WRITE_PORT_PROVIDER,
    CommerceService,
    COMMERCE_CART_PORT_PROVIDER,
    COMMERCE_ORDERS_PORT_PROVIDER,
    CatalogMediaService,
    AuthAdminGuard,
    RolesGuard,
    FirebaseAuthGuard,
    RateLimitGuard,
    {
      provide: COMMERCE_PAYMENT_PROVIDER,
      useClass: StripeCommercePaymentProvider,
    },
  ],
  exports: [CatalogService, CommerceService],
})
export class CatalogModule {}
