import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AdminActivityModule } from '../admin/activity/admin-activity.module';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { AdminRoleModule } from '../admin/roles/admin-role.module';
import { AdminScopeModule } from '../admin/scope/admin-scope.module';
import { FirebaseAuthGuard } from '../auth/firebase-auth.guard';
import { RateLimitGuard } from '../auth/rate-limit.guard';
import { DataAccessModule } from '../data-access/data-access.module';
import { createStorePortProvider } from '../data-access/postgres/store-provider';
import {
  CampaignInboxCursor,
  CampaignInboxCursorSchema,
} from '../notification-campaign/schemas/campaign-inbox-cursor.schema';
import {
  CampaignInboxItem,
  CampaignInboxItemSchema,
} from '../notification-campaign/schemas/campaign-inbox-item.schema';
import { NotificationModule } from '../notification/notification.module';
import {
  MissionOrder,
  MissionOrderSchema,
} from '../offer/schemas/missing-order.schema';
import { User, UserSchema } from '../user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from '../withdraw/schemas/conversion.schema';
import { Withdraw, WithdrawSchema } from '../withdraw/schemas/withdraw.schema';

import { AdminSupportInboxNotesController } from './admin-support-inbox-notes.controller';
import { AdminSupportInboxController } from './admin-support-inbox.controller';
import {
  SupportMemberNote,
  SupportMemberNoteSchema,
} from './schemas/support-member-note.schema';
import {
  SupportMessage,
  SupportMessageSchema,
} from './schemas/support-message.schema';
import {
  SupportSavedReply,
  SupportSavedReplySchema,
} from './schemas/support-saved-reply.schema';
import {
  SupportThread,
  SupportThreadSchema,
} from './schemas/support-thread.schema';
import { MongoSupportCampaignInboxPurgeAdapter } from './support-campaign-inbox-purge.mongo.adapter';
import { SupportCampaignInboxPurgePort } from './support-campaign-inbox-purge.port';
import { PostgresSupportCampaignInboxPurgeAdapter } from './support-campaign-inbox-purge.postgres.adapter';
import { SupportChatContextService } from './support-chat-context.service';
import { SupportChatController } from './support-chat.controller';
import { MongoSupportChatAdapter } from './support-chat.mongo.adapter';
import { SupportChatPort } from './support-chat.port';
import { PostgresSupportChatAdapter } from './support-chat.postgres.adapter';
import { SupportChatService } from './support-chat.service';
import { MongoSupportInboxListAdapter } from './support-inbox-list.mongo.adapter';
import { SupportInboxListPort } from './support-inbox-list.port';
import { PostgresSupportInboxListAdapter } from './support-inbox-list.postgres.adapter';
import { SUPPORT_INBOX_MEMBER_RECORDS_PORT_PROVIDER } from './support-inbox-member-records.mongo.adapter';
import { SUPPORT_INBOX_MEMBER_PORT_PROVIDER } from './support-inbox-member.mongo.adapter';
import { MongoSupportInboxNotesAdapter } from './support-inbox-notes.mongo.adapter';
import { SupportInboxNotesPort } from './support-inbox-notes.port';
import { PostgresSupportInboxNotesAdapter } from './support-inbox-notes.postgres.adapter';
import { SupportInboxNotesService } from './support-inbox-notes.service';
import { MongoSupportInboxSendAdapter } from './support-inbox-send.mongo.adapter';
import { SupportInboxSendPort } from './support-inbox-send.port';
import { PostgresSupportInboxSendAdapter } from './support-inbox-send.postgres.adapter';
import { MongoSupportInboxStoreAdapter } from './support-inbox-store.mongo.adapter';
import { SupportInboxStorePort } from './support-inbox-store.port';
import { PostgresSupportInboxStoreAdapter } from './support-inbox-store.postgres.adapter';
import { MongoSupportInboxThreadAdapter } from './support-inbox-thread.mongo.adapter';
import { SupportInboxThreadPort } from './support-inbox-thread.port';
import { PostgresSupportInboxThreadAdapter } from './support-inbox-thread.postgres.adapter';
import { SupportInboxService } from './support-inbox.service';
import { MongoSupportLineAutoAckAdapter } from './support-line-auto-ack.mongo.adapter';
import { SupportLineAutoAckPort } from './support-line-auto-ack.port';
import { PostgresSupportLineAutoAckAdapter } from './support-line-auto-ack.postgres.adapter';
import { SupportRetentionCron } from './support-retention.cron';
import { MongoSupportRetentionAdapter } from './support-retention.mongo.adapter';
import { SupportRetentionPort } from './support-retention.port';
import { PostgresSupportRetentionAdapter } from './support-retention.postgres.adapter';
import { SupportRetentionService } from './support-retention.service';
import { SupportWakePushService } from './support-wake-push';
import { MongoSupportWakePushAdapter } from './support-wake-push.mongo.adapter';
import { SupportWakePushPort } from './support-wake-push.port';
import { PostgresSupportWakePushAdapter } from './support-wake-push.postgres.adapter';
import { SupportWebhookController } from './support-webhook.controller';

@Module({
  imports: [
    JwtModule.register({ secret: process.env.JWT_SECRET }),
    DataAccessModule,
    // G4: lets RolesGuard resolve a custom role's catalog permissions
    // (`inbox:view` / `inbox:manage`); without it custom roles are refused.
    AdminRoleModule,
    // Audit rows for inbox writes (ids and lengths only).
    AdminActivityModule,
    // S14: market scope on every inbox read and write (T3).
    AdminScopeModule,
    // S10: `PushDispatcherService` + `NotificationPreferenceService` for the
    // text-free wake push after a staff reply on an in-app thread.
    // NotificationModule imports nothing from here, so there is no cycle.
    NotificationModule,
    MongooseModule.forFeature([
      { name: SupportThread.name, schema: SupportThreadSchema },
      { name: SupportMessage.name, schema: SupportMessageSchema },
      { name: User.name, schema: UserSchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: MissionOrder.name, schema: MissionOrderSchema },
      // S10: ownership-checked withdrawal context cards (read-only).
      { name: Withdraw.name, schema: WithdrawSchema },
      // S14: the retention sweep also purges 12-month-old "GoGoCash updates"
      // items and read cursors (schemas only; no campaign module import),
      // through the purge adapter since #6468 Part 10c.
      { name: CampaignInboxItem.name, schema: CampaignInboxItemSchema },
      { name: CampaignInboxCursor.name, schema: CampaignInboxCursorSchema },
      // #4273 slice 2: notes for admins about a member, and saved replies.
      { name: SupportMemberNote.name, schema: SupportMemberNoteSchema },
      { name: SupportSavedReply.name, schema: SupportSavedReplySchema },
    ]),
  ],
  controllers: [
    SupportWebhookController,
    // #4273 slice 2: before AdminSupportInboxController, so its static
    // `members` and `saved-replies` paths win over that controller's
    // `:threadId`.
    AdminSupportInboxNotesController,
    AdminSupportInboxController,
    // Member routes at /support/chat (Firebase → Terms → rate limit).
    SupportChatController,
  ],
  providers: [
    ...createStorePortProvider(
      SupportInboxNotesPort,
      MongoSupportInboxNotesAdapter,
      (pool) => new PostgresSupportInboxNotesAdapter(pool),
    ),
    ...createStorePortProvider(
      SupportWakePushPort,
      MongoSupportWakePushAdapter,
      (pool) => new PostgresSupportWakePushAdapter(pool),
    ),
    ...createStorePortProvider(
      SupportRetentionPort,
      MongoSupportRetentionAdapter,
      (pool) => new PostgresSupportRetentionAdapter(pool),
    ),
    ...createStorePortProvider(
      SupportChatPort,
      MongoSupportChatAdapter,
      (pool) => new PostgresSupportChatAdapter(pool),
    ),
    ...createStorePortProvider(
      SupportLineAutoAckPort,
      MongoSupportLineAutoAckAdapter,
      (pool) => new PostgresSupportLineAutoAckAdapter(pool),
    ),
    ...createStorePortProvider(
      SupportInboxListPort,
      MongoSupportInboxListAdapter,
      (pool) => new PostgresSupportInboxListAdapter(pool),
    ),
    ...createStorePortProvider(
      SupportInboxThreadPort,
      MongoSupportInboxThreadAdapter,
      (pool) => new PostgresSupportInboxThreadAdapter(pool),
    ),
    ...createStorePortProvider(
      SupportInboxSendPort,
      MongoSupportInboxSendAdapter,
      (pool) => new PostgresSupportInboxSendAdapter(pool),
    ),
    ...createStorePortProvider(
      SupportInboxStorePort,
      MongoSupportInboxStoreAdapter,
      (pool) => new PostgresSupportInboxStoreAdapter(pool),
    ),
    // #6468 Part 10a: the services' member reads.
    SUPPORT_INBOX_MEMBER_PORT_PROVIDER,
    // #6468 Part 10b: the members' claims, withdrawals and conversions.
    SUPPORT_INBOX_MEMBER_RECORDS_PORT_PROVIDER,
    // #6468 Part 10c: the retention sweep's "GoGoCash updates" purge.
    ...createStorePortProvider(
      SupportCampaignInboxPurgePort,
      MongoSupportCampaignInboxPurgeAdapter,
      (pool) => new PostgresSupportCampaignInboxPurgeAdapter(pool),
    ),
    SupportInboxService,
    SupportInboxNotesService,
    SupportChatService,
    SupportChatContextService,
    SupportWakePushService,
    // S14: retention sweep (off by default; SUPPORT_RETENTION_SWEEP_ENABLED).
    SupportRetentionService,
    SupportRetentionCron,
    AuthAdminGuard,
    RolesGuard,
    RateLimitGuard,
    FirebaseAuthGuard,
  ],
  exports: [SupportInboxService],
})
export class SupportInboxModule {}
