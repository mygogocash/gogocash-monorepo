import { Module } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { CountriesModule } from 'src/countries/countries.module';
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
    AdminRoleModule,
    AdminScopeModule,
    CountriesModule,
    NotificationModule,
    MongooseModule.forFeature([
      {
        name: NotificationCampaignDoc.name,
        schema: NotificationCampaignSchema,
      },
      { name: CampaignOutbox.name, schema: CampaignOutboxSchema },
      { name: CampaignRecipient.name, schema: CampaignRecipientSchema },
      { name: User.name, schema: UserSchema },
      {
        name: NotificationPreference.name,
        schema: NotificationPreferenceSchema,
      },
      { name: PushDevice.name, schema: PushDeviceSchema },
    ]),
  ],
  controllers: [NotificationCampaignAdminController],
  providers: [
    NotificationCampaignService,
    // Drains `campaign_outbox` on an @Interval. Gated by CRON_ENABLED (which
    // stack owns scheduled work), NOTIFICATION_CAMPAIGNS_ENABLED (may campaigns
    // send at all), and PUSH_ENABLED (is push itself on) — all re-read per tick.
    CampaignOutboxConsumerService,
    // JwtService backs AuthAdminGuard; both guards are declared on the
    // controller, so this module must be able to construct them.
    AuthAdminGuard,
    RolesGuard,
    JwtService,
  ],
})
export class NotificationCampaignModule {}
