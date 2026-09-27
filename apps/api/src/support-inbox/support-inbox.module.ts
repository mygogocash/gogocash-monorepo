import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AdminActivityModule } from '../admin/activity/admin-activity.module';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { AdminRoleModule } from '../admin/roles/admin-role.module';
import { RateLimitGuard } from '../auth/rate-limit.guard';
import {
  MissionOrder,
  MissionOrderSchema,
} from '../offer/schemas/missing-order.schema';
import { User, UserSchema } from '../user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from '../withdraw/schemas/conversion.schema';

import { AdminSupportInboxController } from './admin-support-inbox.controller';
import {
  SupportMessage,
  SupportMessageSchema,
} from './schemas/support-message.schema';
import {
  SupportThread,
  SupportThreadSchema,
} from './schemas/support-thread.schema';
import { SupportInboxService } from './support-inbox.service';
import { SupportWebhookController } from './support-webhook.controller';

@Module({
  imports: [
    JwtModule.register({ secret: process.env.JWT_SECRET }),
    // G4: lets RolesGuard resolve a custom role's catalog permissions
    // (`inbox:view` / `inbox:manage`); without it custom roles are refused.
    AdminRoleModule,
    // Audit rows for inbox writes (ids and lengths only).
    AdminActivityModule,
    MongooseModule.forFeature([
      { name: SupportThread.name, schema: SupportThreadSchema },
      { name: SupportMessage.name, schema: SupportMessageSchema },
      { name: User.name, schema: UserSchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: MissionOrder.name, schema: MissionOrderSchema },
    ]),
  ],
  controllers: [SupportWebhookController, AdminSupportInboxController],
  providers: [SupportInboxService, AuthAdminGuard, RolesGuard, RateLimitGuard],
  exports: [SupportInboxService],
})
export class SupportInboxModule {}
