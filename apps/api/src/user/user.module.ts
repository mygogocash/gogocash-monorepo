import { Module } from '@nestjs/common';
import { UserService } from './user.service';
import { UserController } from './user.controller';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from './schemas/user.schema';
import {
  ReferralLinkOpen,
  ReferralLinkOpenSchema,
} from './schemas/referral-link-open.schema';
import {
  ReferralVisit,
  ReferralVisitSchema,
} from './schemas/referral-visit.schema';
import {
  ReferralFunnelDay,
  ReferralFunnelDaySchema,
} from './schemas/referral-funnel-day.schema';
import {
  ReferralShare,
  ReferralShareSchema,
} from './schemas/referral-share.schema';
import {
  ReferralClaim,
  ReferralClaimSchema,
} from './schemas/referral-claim.schema';
import {
  ReferralCodeEntry,
  ReferralCodeEntrySchema,
} from './schemas/referral-code-entry.schema';
import { JwtService } from '@nestjs/jwt';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from './schemas/user-my-cashback.schema';
import { MediaModule } from 'src/media/media.module';
import { EmailModule } from 'src/email/email.module';
import { MyCashbackClaimService } from './mycashback-claim.service';
import { UserDataModule } from './user-data.module';
import {
  MyCashbackClaimOtp,
  MyCashbackClaimOtpSchema,
} from './schemas/mycashback-claim-otp.schema';
import {
  QuestTaskActivity,
  QuestTaskActivitySchema,
} from 'src/point/schemas/quest-task-activity.schema';
import {
  UserIdentity,
  UserIdentitySchema,
} from './schemas/user-identity.schema';
import { UserIdentityService } from './user-identity.service';
import { MyCashbackLinkingClosedGuard } from './mycashback-linking-closed.guard';
import { LegalDocumentModule } from 'src/legal-documents/legal-document.module';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import {
  GoGoPassBillingEvent,
  GoGoPassBillingEventSchema,
} from 'src/customer-billing/schemas/gogopass-billing-ledger.schema';
import {
  GoGoPassEnrollmentPermit,
  GoGoPassEnrollmentPermitSchema,
} from 'src/customer-billing/schemas/gogopass-enrollment-permit.schema';
import { MongoGoGoPassAccountLifecycleAdapter } from './gogopass-account-lifecycle.mongo.adapter';
import { GoGoPassAccountLifecyclePort } from './gogopass-account-lifecycle.port';
import { PostgresGoGoPassAccountLifecycleAdapter } from './gogopass-account-lifecycle.postgres.adapter';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import { USER_ACCOUNT_PORT_PROVIDER } from './user-account.mongo.adapter';
import { MongoMyCashbackClaimAdapter } from './mycashback-claim.mongo.adapter';
import { MyCashbackClaimPort } from './mycashback-claim.port';
import { PostgresMyCashbackClaimAdapter } from './mycashback-claim.postgres.adapter';
import { MongoUserErasureAdapter } from './user-erasure.mongo.adapter';
import { UserErasurePort } from './user-erasure.port';
import { PostgresUserErasureAdapter } from './user-erasure.postgres.adapter';
import { REFERRAL_PORT_PROVIDER } from './referral.mongo.adapter';
import { MongoUserIdentityAdapter } from './user-identity.mongo.adapter';
import { UserIdentityPort } from './user-identity.port';
import { PostgresUserIdentityAdapter } from './user-identity.postgres.adapter';
import { REFERRAL_RECONCILE_PORT_PROVIDER } from './referral-reconcile.mongo.adapter';
import { ReferralReconcileCron } from './referral-reconcile.cron';
import { ReferralReconcileService } from './referral-reconcile.service';
import { USER_SERVICE_AUX_PORT_PROVIDER } from './user-service-aux.mongo.adapter';
import { ProductAccessModule } from 'src/product-access/product-access.module';
import { SupportInboxModule } from 'src/support-inbox/support-inbox.module';
import { PdpaModule } from 'src/pdpa/pdpa.module';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { PlayIntegrityModule } from 'src/play-integrity/play-integrity.module';
import { SavedItemsDataModule } from 'src/saved/saved-items-data.module';
import { CampaignInboxDataModule } from 'src/notification-campaign/campaign-inbox-data.module';
import { DailyCheckinDataModule } from 'src/daily-checkin/daily-checkin-data.module';
import { QuestOutboxDataModule } from 'src/quest-task-engine/quest-outbox-data.module';
import { TrackingTapModule } from 'src/tracking-tap/tracking-tap.module';
import { MemberSignInModule } from 'src/member-sign-in/member-sign-in.module';
import {
  WithdrawMethod,
  WithdrawMethodSchema,
} from 'src/withdraw/schemas/withdrawMethod.schema';
import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import {
  QuestOutbox,
  QuestOutboxSchema,
} from 'src/quest-task-engine/schemas/quest-outbox.schema';
import {
  ReferralProgramme,
  ReferralProgrammeSchema,
} from 'src/point/schemas/referral-programme.schema';
import {
  NotificationDelivery,
  NotificationDeliverySchema,
} from 'src/notification/schemas/notification-delivery.schema';
import {
  NotificationPreference,
  NotificationPreferenceSchema,
} from 'src/notification/schemas/notification-preference.schema';
import {
  PushDevice,
  PushDeviceSchema,
} from 'src/notification/schemas/push-device.schema';
import {
  PushOutbox,
  PushOutboxSchema,
} from 'src/notification/schemas/push-outbox.schema';
import {
  DataExportClaim,
  DataExportClaimSchema,
} from 'src/pdpa/schemas/data-export-claim.schema';
import {
  SpendBankConnection,
  SpendBankConnectionSchema,
} from 'src/spend-data/schemas/spend-bank-connection.schema';
import {
  SpendCategory,
  SpendCategorySchema,
} from 'src/spend-data/schemas/spend-category.schema';
import {
  SpendImportJob,
  SpendImportJobSchema,
} from 'src/spend-data/schemas/spend-import-job.schema';
import { SpendTx, SpendTxSchema } from 'src/spend-data/schemas/spend-tx.schema';
import {
  SpendWallet,
  SpendWalletSchema,
} from 'src/spend-data/schemas/spend-wallet.schema';
import { SPEND_DATA_ERASURE_PORT_PROVIDER } from './spend-data-erasure.mongo.adapter';
import { SpendDataErasureService } from './spend-data-erasure.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: UserMyCashback.name, schema: UserMyCashbackSchema },
      { name: MyCashbackClaimOtp.name, schema: MyCashbackClaimOtpSchema },
      { name: QuestTaskActivity.name, schema: QuestTaskActivitySchema },
      { name: UserIdentity.name, schema: UserIdentitySchema },
      { name: Membership.name, schema: MembershipSchema },
      {
        name: GoGoPassEnrollmentPermit.name,
        schema: GoGoPassEnrollmentPermitSchema,
      },
      {
        name: GoGoPassBillingEvent.name,
        schema: GoGoPassBillingEventSchema,
      },
      { name: WithdrawMethod.name, schema: WithdrawMethodSchema },
      // #2345 — claimVerifiedPhone enqueues a recovery QuestOutbox without
      // importing QuestTaskEngineModule (avoids a user↔quest cycle). Same
      // shallow pattern PartnerModule uses for identity reattribution.
      { name: QuestOutbox.name, schema: QuestOutboxSchema },
      // #2608 — the invite-link funnel. Written from the public landing
      // endpoint, which is the only moment the server learns a link was opened.
      { name: ReferralLinkOpen.name, schema: ReferralLinkOpenSchema },
      // The same landing, threaded. `ReferralLinkOpen` counts opens and names
      // nobody, so it cannot say how FAR one friend got; these two can, and
      // pay for it with a pseudonymous id that deletes itself after 90 days.
      { name: ReferralVisit.name, schema: ReferralVisitSchema },
      { name: ReferralFunnelDay.name, schema: ReferralFunnelDaySchema },
      // The top of the same funnel: an invite link a member actually SENT.
      // Without it, "shared ten, nobody opened" and "never shared at all" are
      // the same empty space above the first bar.
      { name: ReferralShare.name, schema: ReferralShareSchema },
      { name: ReferralClaim.name, schema: ReferralClaimSchema },
      {
        name: ReferralCodeEntry.name,
        schema: ReferralCodeEntrySchema,
      },
      // #3101 — read for the payout hold only, so the invite-code answer can
      // say whether the member's own purchases pay their inviter. Registered
      // here as PointModule and QuestTaskEngineModule do, rather than
      // importing PointModule into UserModule.
      { name: ReferralProgramme.name, schema: ReferralProgrammeSchema },
      // P-L2 (#5862): account erasure deletes the member's notification
      // ledger rows. Registered here, as AdminModule does, rather than
      // importing NotificationModule into UserModule.
      { name: NotificationDelivery.name, schema: NotificationDeliverySchema },
      // #5862 review round 1: account erasure also deletes the member's push
      // devices, notification preferences and pending push retries
      // (follow-up B) and a data export claim a crash left (R1-L3).
      // Registered here for the same reason as the ledger above.
      {
        name: NotificationPreference.name,
        schema: NotificationPreferenceSchema,
      },
      { name: PushDevice.name, schema: PushDeviceSchema },
      { name: PushOutbox.name, schema: PushOutboxSchema },
      { name: DataExportClaim.name, schema: DataExportClaimSchema },
      // #6834 step 2: the GoGoSpend routes are gone, but its five collections
      // stay until the founder decides what happens to the data, so account
      // erasure still deletes the member's rows (SpendDataErasureService).
      // Registered here, as PdpaModule registers three of them for the export.
      { name: SpendImportJob.name, schema: SpendImportJobSchema },
      { name: SpendTx.name, schema: SpendTxSchema },
      { name: SpendWallet.name, schema: SpendWalletSchema },
      { name: SpendCategory.name, schema: SpendCategorySchema },
      {
        name: SpendBankConnection.name,
        schema: SpendBankConnectionSchema,
      },
    ]),
    DataAccessModule,
    MediaModule,
    EmailModule,
    LegalDocumentModule,
    AdminScopeModule,
    SupportInboxModule,
    PdpaModule,
    ProductAccessModule,
    AdminActivityModule,
    // #2781 — a night whose account erasure could not finish emails ops.
    // OpsAlertModule imports nothing from here, so this adds no cycle.
    OpsAlertModule,
    // Account erasure also deletes Play Integrity records. PlayIntegrityModule
    // imports nothing from here, so this adds no cycle.
    PlayIntegrityModule,
    // ...and the member's saved shops and products. SavedItemsDataModule
    // registers only its own schema, so this adds no cycle either.
    SavedItemsDataModule,
    // ...and the member's "GoGoCash updates" rows. CampaignInboxDataModule
    // registers only its own schemas, so this adds no cycle either.
    CampaignInboxDataModule,
    // Read-only User lookups for this module and for callers that must
    // not import UserModule. It registers only the User model.
    UserDataModule,
    // ...and the member's Daily Rewards check-ins. DailyCheckinDataModule
    // registers only its own schema, so this adds no cycle either.
    DailyCheckinDataModule,
    // Phone-verified recovery writes QuestOutbox through the port. The
    // schema registration below stays: referral credit still injects the
    // model (founder-locked).
    QuestOutboxDataModule,
    // ...and the member's tracking-tap rows (#2873). TrackingTapModule is a
    // Mongoose-only leaf, so this adds no cycle either.
    TrackingTapModule,
    // ...and the member's sign-in log (#3478). MemberSignInModule is a
    // Mongoose-only leaf, so this adds no cycle either.
    MemberSignInModule,
  ],
  controllers: [UserController],
  providers: [
    UserService,
    JwtService,
    MyCashbackClaimService,
    ...createStorePortProvider(
      MyCashbackClaimPort,
      MongoMyCashbackClaimAdapter,
      (pool) => new PostgresMyCashbackClaimAdapter(pool),
    ),
    MyCashbackLinkingClosedGuard,
    ...createStorePortProvider(
      UserIdentityPort,
      MongoUserIdentityAdapter,
      (pool) => new PostgresUserIdentityAdapter(pool),
    ),
    USER_ACCOUNT_PORT_PROVIDER,
    ...createStorePortProvider(
      UserErasurePort,
      MongoUserErasureAdapter,
      (pool) => new PostgresUserErasureAdapter(pool),
    ),
    REFERRAL_PORT_PROVIDER,
    UserIdentityService,
    ...createStorePortProvider(
      GoGoPassAccountLifecyclePort,
      MongoGoGoPassAccountLifecycleAdapter,
      (pool) => new PostgresGoGoPassAccountLifecycleAdapter(pool),
    ),
    GoGoPassAccountLifecycleService,
    REFERRAL_RECONCILE_PORT_PROVIDER,
    ReferralReconcileService,
    ReferralReconcileCron,
    USER_SERVICE_AUX_PORT_PROVIDER,
    SPEND_DATA_ERASURE_PORT_PROVIDER,
    SpendDataErasureService,
  ],
  exports: [UserService, UserIdentityService],
})
export class UserModule {}
