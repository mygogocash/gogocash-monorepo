import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { DataAccessModule } from 'src/data-access/data-access.module';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import {
  MissionOrder,
  MissionOrderSchema,
} from 'src/offer/schemas/missing-order.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { AdminScopeModule } from '../scope/admin-scope.module';
import { AdminNotificationController } from './admin-notification.controller';
import { ADMIN_NOTIFICATION_PORT_PROVIDER } from './admin-notification.mongo.adapter';
import { AdminNotificationService } from './admin-notification.service';
import {
  AdminNotificationRead,
  AdminNotificationReadSchema,
} from './schemas/admin-notification-read.schema';

/**
 * The admin notification inbox. Structured like `AdminActivityModule` — its own
 * controller, service, schema and guards — so the bell is self-contained rather
 * than another branch of the already-large AdminService.
 *
 * Registers its own `forFeature` for the collections it READS. Re-declaring
 * a model name in a feature module is the established pattern here (`Withdraw` is
 * registered in both WithdrawModule and TasksModule); it yields the same
 * connection-bound model, not a second one. Since #6402 Part 9 only
 * `MongoAdminNotificationAdapter` injects them; the service sees the port.
 */
@Module({
  imports: [
    JwtModule.register({ secret: process.env.JWT_ADMIN_SECRET }),
    DataAccessModule,
    AdminScopeModule,
    MongooseModule.forFeature([
      { name: AdminNotificationRead.name, schema: AdminNotificationReadSchema },
      { name: Withdraw.name, schema: WithdrawSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: User.name, schema: UserSchema },
      // Three more blocked-work sources. Reservations have no model of their
      // own — the native collection is reached through `Deeplink`'s connection,
      // the same route the stuck-reservation sweep uses.
      { name: Deeplink.name, schema: DeeplinkSchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: MissionOrder.name, schema: MissionOrderSchema },
    ]),
  ],
  controllers: [AdminNotificationController],
  providers: [
    AdminNotificationService,
    ADMIN_NOTIFICATION_PORT_PROVIDER,
    AuthAdminGuard,
    RolesGuard,
  ],
  exports: [AdminNotificationService],
})
export class AdminNotificationModule {}
