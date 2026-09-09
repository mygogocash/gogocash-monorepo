import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import {
  UserAdmin,
  UserAdminSchema,
} from 'src/admin/user-admin/schemas/user-admin.schema';
import { CountriesModule } from 'src/countries/countries.module';
import { EmailModule } from 'src/email/email.module';
import { NotificationModule } from 'src/notification/notification.module';
import {
  NotificationPreference,
  NotificationPreferenceSchema,
} from 'src/notification/schemas/notification-preference.schema';
import {
  PushDevice,
  PushDeviceSchema,
} from 'src/notification/schemas/push-device.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { AdminEmailsController } from './admin-emails.controller';
import { AdminEmailsService } from './admin-emails.service';
import { CampaignOutboxConsumerService } from './campaign-outbox-consumer.service';
import { NotificationCampaignAdminController } from './notification-campaign-admin.controller';
import { NotificationCampaignService } from './notification-campaign.service';
import {
  CampaignOutbox,
  CampaignOutboxSchema,
} from './schemas/campaign-outbox.schema';
import {
  CampaignRecipient,
  CampaignRecipientSchema,
} from './schemas/campaign-recipient.schema';
import {
  NotificationCampaignDoc,
  NotificationCampaignSchema,
} from './schemas/notification-campaign.schema';

/**
 * Campaign composition (admin HTTP) and campaign fan-out (leased outbox drain).
 *
 * `NotificationModule` is imported for `PushDispatcherService` only — one
 * member per call, from inside a leased batch. The lower-level transports stay
 * private to that module on purpose: nothing here should be able to address a
 * list of device tokens directly.
 */
@Module({
  imports: [
    ConfigModule,
    AdminActivityModule,
    AdminRoleModule,
    AdminScopeModule,
    CountriesModule,
    EmailModule,
    NotificationModule,
    MongooseModule.forFeature([
      {
        name: NotificationCampaignDoc.name,
        schema: NotificationCampaignSchema,
      },
      { name: CampaignOutbox.name, schema: CampaignOutboxSchema },
      { name: CampaignRecipient.name, schema: CampaignRecipientSchema },
      { name: User.name, schema: UserSchema },
      { name: UserAdmin.name, schema: UserAdminSchema },
      {
        name: NotificationPreference.name,
        schema: NotificationPreferenceSchema,
      },
      { name: PushDevice.name, schema: PushDeviceSchema },
    ]),
  ],
  controllers: [NotificationCampaignAdminController, AdminEmailsController],
  providers: [
    NotificationCampaignService,
    AdminEmailsService,
    // Drains `campaign_outbox` on an @Interval. Gated by CRON_ENABLED (which
    // stack owns scheduled work) and NOTIFICATION_CAMPAIGNS_ENABLED (may
    // campaigns send at all). PUSH_ENABLED is per-channel after lease.
    CampaignOutboxConsumerService,
    // JwtService backs AuthAdminGuard; both guards are declared on the
    // controller, so this module must be able to construct them.
    AuthAdminGuard,
    RolesGuard,
    JwtService,
  ],
})
export class NotificationCampaignModule {}
