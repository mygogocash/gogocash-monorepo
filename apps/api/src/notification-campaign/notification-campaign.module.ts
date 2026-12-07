import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import {
  UserAdmin,
  UserAdminSchema,
} from 'src/admin/user-admin/schemas/user-admin.schema';
import { CountriesModule } from 'src/countries/countries.module';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { EmailModule } from 'src/email/email.module';
import { NOTIFICATION_DELIVERY_PORT_PROVIDER } from 'src/notification/notification-delivery.mongo.adapter';
import { NOTIFICATION_PREFERENCE_PORT_PROVIDER } from 'src/notification/notification-preference.mongo.adapter';
import { NOTIFICATION_SKIP_COUNT_PORT_PROVIDER } from 'src/notification/notification-skip-count.mongo.adapter';
import { NotificationModule } from 'src/notification/notification.module';
import {
  NotificationDelivery,
  NotificationDeliverySchema,
} from 'src/notification/schemas/notification-delivery.schema';
import {
  NotificationPreference,
  NotificationPreferenceSchema,
} from 'src/notification/schemas/notification-preference.schema';
import {
  NotificationSkipCount,
  NotificationSkipCountSchema,
} from 'src/notification/schemas/notification-skip-count.schema';
import {
  PushDevice,
  PushDeviceSchema,
} from 'src/notification/schemas/push-device.schema';
import {
  OpsAlertDelivery,
  OpsAlertDeliverySchema,
} from 'src/ops-alert/schemas/ops-alert-delivery.schema';
import { MongoOpsAlertDeliveryAdapter } from 'src/ops-alert/ops-alert-delivery.mongo.adapter';
import { OpsAlertDeliveryPort } from 'src/ops-alert/ops-alert-delivery.port';
import { PostgresOpsAlertDeliveryAdapter } from 'src/ops-alert/ops-alert-delivery.postgres.adapter';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { AdminEmailRosterPort } from './admin-email-roster.port';
import { MongoAdminEmailRosterAdapter } from './admin-email-roster.mongo.adapter';
import { PostgresAdminEmailRosterAdapter } from './admin-email-roster.postgres.adapter';
import { AdminEmailCountsController } from './admin-email-counts.controller';
import { AdminEmailCountsService } from './admin-email-counts.service';
import { AdminEmailPreviewService } from './admin-email-preview.service';
import { AdminEmailsController } from './admin-emails.controller';
import { AdminEmailsService } from './admin-emails.service';
import { MongoCampaignInboxCursorAdapter } from './campaign-inbox-cursor.mongo.adapter';
import { CampaignInboxCursorPort } from './campaign-inbox-cursor.port';
import { PostgresCampaignInboxCursorAdapter } from './campaign-inbox-cursor.postgres.adapter';
import { MongoCampaignInboxItemAdapter } from './campaign-inbox-item.mongo.adapter';
import { CampaignInboxItemPort } from './campaign-inbox-item.port';
import { PostgresCampaignInboxItemAdapter } from './campaign-inbox-item.postgres.adapter';
import { MongoCampaignMemberReadAdapter } from './campaign-member-read.mongo.adapter';
import { CampaignMemberReadPort } from './campaign-member-read.port';
import { PostgresCampaignMemberReadAdapter } from './campaign-member-read.postgres.adapter';
import { MongoCampaignOutboxAdapter } from './campaign-outbox.mongo.adapter';
import { CampaignOutboxPort } from './campaign-outbox.port';
import { PostgresCampaignOutboxAdapter } from './campaign-outbox.postgres.adapter';
import { MongoCampaignRecipientAdapter } from './campaign-recipient.mongo.adapter';
import { CampaignRecipientPort } from './campaign-recipient.port';
import { PostgresCampaignRecipientAdapter } from './campaign-recipient.postgres.adapter';
import { CampaignOutboxConsumerService } from './campaign-outbox-consumer.service';
import { CampaignUpdatesController } from './campaign-updates.controller';
import { CampaignUpdatesService } from './campaign-updates.service';
import { NotificationCampaignAdminController } from './notification-campaign-admin.controller';
import { MongoNotificationCampaignAdapter } from './notification-campaign.mongo.adapter';
import { NotificationCampaignPort } from './notification-campaign.port';
import { PostgresNotificationCampaignAdapter } from './notification-campaign.postgres.adapter';
import { NotificationCampaignService } from './notification-campaign.service';
import {
  CampaignInboxCursor,
  CampaignInboxCursorSchema,
} from './schemas/campaign-inbox-cursor.schema';
import {
  CampaignInboxItem,
  CampaignInboxItemSchema,
} from './schemas/campaign-inbox-item.schema';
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
 * Campaign composition (admin HTTP), campaign fan-out (leased outbox drain),
 * and the member "GoGoCash updates" feed (`/notifications/updates`).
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
    DataAccessModule,
    EmailModule,
    NotificationModule,
    MongooseModule.forFeature([
      {
        name: NotificationCampaignDoc.name,
        schema: NotificationCampaignSchema,
      },
      { name: CampaignOutbox.name, schema: CampaignOutboxSchema },
      { name: CampaignRecipient.name, schema: CampaignRecipientSchema },
      { name: CampaignInboxItem.name, schema: CampaignInboxItemSchema },
      { name: CampaignInboxCursor.name, schema: CampaignInboxCursorSchema },
      { name: User.name, schema: UserSchema },
      { name: UserAdmin.name, schema: UserAdminSchema },
      {
        name: NotificationPreference.name,
        schema: NotificationPreferenceSchema,
      },
      { name: PushDevice.name, schema: PushDeviceSchema },
      // The promotional push daily cap claims its slots in this ledger, for the
      // unique idempotency key it already carries.
      { name: NotificationDelivery.name, schema: NotificationDeliverySchema },
      // Transactional emails' 30-day counts (#5723 slice 2.3) read both
      // delivery ledgers; this module never writes the ops one.
      { name: OpsAlertDelivery.name, schema: OpsAlertDeliverySchema },
      // #5813: and the skip counter, by reason. Read only here: the counter
      // is written by NotificationService and OpsAlertService.
      { name: NotificationSkipCount.name, schema: NotificationSkipCountSchema },
    ]),
  ],
  controllers: [
    NotificationCampaignAdminController,
    AdminEmailsController,
    AdminEmailCountsController,
    // Member feed at /notifications/updates. Same guard trio as the other
    // member routes: FirebaseAuthGuard, TermsAcceptanceGuard (global module),
    // RateLimitGuard.
    CampaignUpdatesController,
  ],
  providers: [
    NotificationCampaignService,
    AdminEmailsService,
    AdminEmailCountsService,
    // The counts read both delivery ledgers and the skip counter through these
    // ports (#6400 Part 6); the models behind them stay registered above for
    // the other services of this module.
    NOTIFICATION_DELIVERY_PORT_PROVIDER,
    // The outbox consumer takes and gives back its promotional push cap slots
    // through the delivery port above, and reads the members' push, email and
    // in-app marketing choices through this port (#6400 Part 18); the models
    // behind both stay registered above for the adapters.
    NOTIFICATION_PREFERENCE_PORT_PROVIDER,
    ...createStorePortProvider(
      OpsAlertDeliveryPort,
      MongoOpsAlertDeliveryAdapter,
      (pool) => new PostgresOpsAlertDeliveryAdapter(pool),
    ),
    NOTIFICATION_SKIP_COUNT_PORT_PROVIDER,
    AdminEmailPreviewService,
    // The member feed reads the inbox items, the cursor and the campaign copy
    // through these ports (#6400 Part 9); the models behind them stay
    // registered above for the other services of this module. The member
    // data module (CampaignInboxDataModule) provides its own instances of the
    // same stateless adapters: no state is shared, and both send the same
    // queries.
    ...createStorePortProvider(
      CampaignInboxItemPort,
      MongoCampaignInboxItemAdapter,
      (pool) => new PostgresCampaignInboxItemAdapter(pool),
    ),
    ...createStorePortProvider(
      CampaignInboxCursorPort,
      MongoCampaignInboxCursorAdapter,
      (pool) => new PostgresCampaignInboxCursorAdapter(pool),
    ),
    ...createStorePortProvider(
      NotificationCampaignPort,
      MongoNotificationCampaignAdapter,
      (pool) => new PostgresNotificationCampaignAdapter(pool),
    ),
    // The outbox consumer claims and settles its batches through this port
    // (#6400 Part 15), and NotificationCampaignService sets up its indexes,
    // enqueues its batches and ends a cancelled campaign's rows through it
    // (Part 16); the model behind it stays registered above for the adapter.
    ...createStorePortProvider(
      CampaignOutboxPort,
      MongoCampaignOutboxAdapter,
      (pool) => new PostgresCampaignOutboxAdapter(pool),
    ),
    // The outbox consumer claims each member and records what was sent through
    // this port, and NotificationCampaignService builds its index (#6400
    // Part 17); the model behind it stays registered above for the adapter.
    ...createStorePortProvider(
      CampaignRecipientPort,
      MongoCampaignRecipientAdapter,
      (pool) => new PostgresCampaignRecipientAdapter(pool),
    ),
    // The outbox consumer's audience page and email rows, the member feed's
    // locale read and the admin email member list read `users` through this
    // port, and the ops routing roster reads `useradmins` through the next
    // (#6400 Part 24b); the User and UserAdmin models stay registered above
    // for the adapters and NotificationCampaignService.
    ...createStorePortProvider(
      CampaignMemberReadPort,
      MongoCampaignMemberReadAdapter,
      (pool) => new PostgresCampaignMemberReadAdapter(pool),
    ),
    ...createStorePortProvider(
      AdminEmailRosterPort,
      MongoAdminEmailRosterAdapter,
      (pool) => new PostgresAdminEmailRosterAdapter(pool),
    ),
    // Writes inbox items during fan-out and serves every member read of them.
    CampaignUpdatesService,
    // Drains `campaign_outbox` on an @Interval. Gated by CRON_ENABLED (which
    // stack owns scheduled work) and NOTIFICATION_CAMPAIGNS_ENABLED (may
    // campaigns send at all). PUSH_ENABLED is per-channel after lease.
    CampaignOutboxConsumerService,
    // JwtService backs AuthAdminGuard; both guards are declared on the
    // controller, so this module must be able to construct them.
    AuthAdminGuard,
    RolesGuard,
    FirebaseAuthGuard,
    RateLimitGuard,
    JwtService,
  ],
})
export class NotificationCampaignModule {}
