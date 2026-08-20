import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { AdminScopeModule } from '../scope/admin-scope.module';
import { AdminNotificationController } from './admin-notification.controller';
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
 * Registers its own `forFeature` for the three collections it READS. Re-declaring
 * a model name in a feature module is the established pattern here (`Withdraw` is
 * registered in both WithdrawModule and TasksModule); it yields the same
 * connection-bound model, not a second one.
 */
@Module({
  imports: [
    JwtModule.register({ secret: process.env.JWT_ADMIN_SECRET }),
    AdminScopeModule,
    MongooseModule.forFeature([
      { name: AdminNotificationRead.name, schema: AdminNotificationReadSchema },
      { name: Withdraw.name, schema: WithdrawSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: User.name, schema: UserSchema },
    ]),
  ],
  controllers: [AdminNotificationController],
  providers: [AdminNotificationService, AuthAdminGuard, RolesGuard],
  exports: [AdminNotificationService],
})
export class AdminNotificationModule {}
