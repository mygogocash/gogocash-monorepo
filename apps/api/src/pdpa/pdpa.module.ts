import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { OptionalFirebaseAuthGuard } from 'src/auth/optional-firebase-auth.guard';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { EmailModule } from 'src/email/email.module';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { MediaModule } from 'src/media/media.module';
import {
  FavoriteOffer,
  FavoriteOfferSchema,
} from 'src/offer/schemas/favorite-offer.schema';
import {
  MissionOrder,
  MissionOrderSchema,
} from 'src/offer/schemas/missing-order.schema';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import {
  SocialReward,
  SocialRewardSchema,
} from 'src/point/schemas/social-reward.schema';
import {
  GototrackActivationEvent,
  GototrackActivationEventSchema,
} from 'src/gototrack/schemas/gototrack-activation-event.schema';
import {
  GototrackUserSettings,
  GototrackUserSettingsSchema,
} from 'src/gototrack/schemas/gototrack-user-settings.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from 'src/user/schemas/user-my-cashback.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';
import {
  TermsAcceptance,
  TermsAcceptanceSchema,
} from 'src/legal-documents/schemas/terms-acceptance.schema';
import {
  TermsDecision,
  TermsDecisionSchema,
} from 'src/legal-documents/schemas/terms-decision.schema';
import {
  WithdrawMethod,
  WithdrawMethodSchema,
} from 'src/withdraw/schemas/withdrawMethod.schema';
import { ConsentDecisionCacheService } from './consent-decision-cache.service';
import { PdpaController } from './pdpa.controller';
import { PdpaExportRetentionCron } from './pdpa-export-retention.cron';
import { PdpaExportRetentionService } from './pdpa-export-retention.service';
import { PdpaExportService } from './pdpa-export.service';
import { PdpaGatherService } from './pdpa-gather.service';
import { PDPA_GATHER_PORT_PROVIDER } from './pdpa-gather.mongo.adapter';
import { MongoPdpaConsentAdapter } from './pdpa-consent.mongo.adapter';
import { PdpaConsentPort } from './pdpa-consent.port';
import { PostgresPdpaConsentAdapter } from './pdpa-consent.postgres.adapter';
import { PdpaConsentService } from './pdpa-consent.service';
import { MongoPdpaExportAdapter } from './pdpa-export.mongo.adapter';
import { PdpaExportPort } from './pdpa-export.port';
import { PostgresPdpaExportAdapter } from './pdpa-export.postgres.adapter';
import {
  DataExportClaim,
  DataExportClaimSchema,
} from './schemas/data-export-claim.schema';
import {
  DataExportRequest,
  DataExportRequestSchema,
} from './schemas/data-export-request.schema';
import { PdpaConsent, PdpaConsentSchema } from './schemas/pdpa-consent.schema';
import {
  AffiliateMintReservation,
  AffiliateMintReservationSchema,
} from 'src/involve/schemas/affiliate-mint-reservation.schema';
import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import {
  GoGoPassEnrollmentPermit,
  GoGoPassEnrollmentPermitSchema,
} from 'src/customer-billing/schemas/gogopass-enrollment-permit.schema';
import {
  SpendWallet,
  SpendWalletSchema,
} from 'src/spend-data/schemas/spend-wallet.schema';
import {
  SpendCategory,
  SpendCategorySchema,
} from 'src/spend-data/schemas/spend-category.schema';
import { SpendTx, SpendTxSchema } from 'src/spend-data/schemas/spend-tx.schema';
import {
  CommerceOrder,
  CommerceOrderSchema,
} from 'src/catalog/schemas/order.schema';
import { SupportInboxModule } from 'src/support-inbox/support-inbox.module';
import { PlayIntegrityModule } from 'src/play-integrity/play-integrity.module';
import { SavedItemsDataModule } from 'src/saved/saved-items-data.module';
import { CampaignInboxDataModule } from 'src/notification-campaign/campaign-inbox-data.module';
import { DailyCheckinDataModule } from 'src/daily-checkin/daily-checkin-data.module';
import { TrackingTapModule } from 'src/tracking-tap/tracking-tap.module';
import { GoGoPassBillingLedgerDataModule } from 'src/customer-billing/gogopass-billing-ledger-data.module';
import { MemberSignInModule } from 'src/member-sign-in/member-sign-in.module';

@Module({
  imports: [
    DataAccessModule,
    EmailModule,
    MediaModule,
    SupportInboxModule,
    // The member's Play Integrity verdicts belong in their export. That module
    // imports nothing from here, so this adds no cycle.
    PlayIntegrityModule,
    // The member's saved shops and products. Registers only its own schema,
    // so this adds no cycle.
    SavedItemsDataModule,
    // The "GoGoCash updates" the member received. Registers only its own
    // schemas, so this adds no cycle.
    CampaignInboxDataModule,
    // The member's Daily Rewards check-ins. Registers only its own schema,
    // so this adds no cycle.
    DailyCheckinDataModule,
    // The member's tracking-tap rows (#2873). A Mongoose-only leaf, so this
    // adds no cycle.
    TrackingTapModule,
    // The member's GoGoPass billing rows (#4069). A Mongoose-only leaf, so
    // this adds no cycle.
    GoGoPassBillingLedgerDataModule,
    // The member's sign-in log (#3478). A Mongoose-only leaf, so this adds
    // no cycle.
    MemberSignInModule,
    JwtModule.register({ secret: process.env.JWT_SECRET }),
    MongooseModule.forFeature([
      { name: DataExportRequest.name, schema: DataExportRequestSchema },
      { name: DataExportClaim.name, schema: DataExportClaimSchema },
      { name: PdpaConsent.name, schema: PdpaConsentSchema },
      { name: User.name, schema: UserSchema },
      { name: UserMyCashback.name, schema: UserMyCashbackSchema },
      { name: WithdrawMethod.name, schema: WithdrawMethodSchema },
      { name: Withdraw.name, schema: WithdrawSchema },
      { name: FavoriteOffer.name, schema: FavoriteOfferSchema },
      { name: MissionOrder.name, schema: MissionOrderSchema },
      { name: Point.name, schema: PointSchema },
      { name: SocialReward.name, schema: SocialRewardSchema },
      { name: Deeplink.name, schema: DeeplinkSchema },
      {
        name: AffiliateMintReservation.name,
        schema: AffiliateMintReservationSchema,
      },
      {
        name: GototrackActivationEvent.name,
        schema: GototrackActivationEventSchema,
      },
      { name: GototrackUserSettings.name, schema: GototrackUserSettingsSchema },
      { name: TermsAcceptance.name, schema: TermsAcceptanceSchema },
      { name: TermsDecision.name, schema: TermsDecisionSchema },
      { name: Membership.name, schema: MembershipSchema },
      {
        name: GoGoPassEnrollmentPermit.name,
        schema: GoGoPassEnrollmentPermitSchema,
      },
      { name: SpendWallet.name, schema: SpendWalletSchema },
      { name: SpendCategory.name, schema: SpendCategorySchema },
      { name: SpendTx.name, schema: SpendTxSchema },
      { name: CommerceOrder.name, schema: CommerceOrderSchema },
    ]),
  ],
  controllers: [PdpaController],
  providers: [
    PDPA_GATHER_PORT_PROVIDER,
    PdpaGatherService,
    ...createStorePortProvider(
      PdpaExportPort,
      MongoPdpaExportAdapter,
      (pool) => new PostgresPdpaExportAdapter(pool),
    ),
    PdpaExportService,
    PdpaExportRetentionService,
    PdpaExportRetentionCron,
    ConsentDecisionCacheService,
    ...createStorePortProvider(
      PdpaConsentPort,
      MongoPdpaConsentAdapter,
      (pool) => new PostgresPdpaConsentAdapter(pool),
    ),
    PdpaConsentService,
    FirebaseAuthGuard,
    OptionalFirebaseAuthGuard,
  ],
  exports: [PdpaConsentService, PdpaExportRetentionService],
})
export class PdpaModule {}
