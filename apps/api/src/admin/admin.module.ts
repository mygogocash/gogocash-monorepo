import {
  ReferralFunnelDay,
  ReferralFunnelDaySchema,
} from 'src/user/schemas/referral-funnel-day.schema';
import {
  ReferralVisit,
  ReferralVisitSchema,
} from 'src/user/schemas/referral-visit.schema';
import {
  ReferralClaim,
  ReferralClaimSchema,
} from 'src/user/schemas/referral-claim.schema';
import {
  ReferralLinkOpen,
  ReferralLinkOpenSchema,
} from 'src/user/schemas/referral-link-open.schema';
import {
  QuestOutbox,
  QuestOutboxSchema,
} from 'src/quest-task-engine/schemas/quest-outbox.schema';
import {
  QuestTaskProgress,
  QuestTaskProgressSchema,
} from 'src/quest-task-engine/schemas/quest-task-progress.schema';
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { CacheModule } from '@nestjs/cache-manager';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { RolesGuard } from './roles.guard';
import { AuthAdminGuard } from './jwt-auth-admin.guard';

import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { ADMIN_BANNERS_PORT_PROVIDER } from './admin-banners.mongo.adapter';
import { AdminCategoryPort } from './admin-category.port';
import { MongoAdminCategoryAdapter } from './admin-category.mongo.adapter';
import { PostgresAdminCategoryAdapter } from './admin-category.postgres.adapter';
import { ADMIN_CONVERSION_PORT_PROVIDER } from './admin-conversion.mongo.adapter';
import { ADMIN_CURATED_LISTS_PORT_PROVIDER } from './admin-curated-lists.mongo.adapter';
import { ADMIN_DEEP_LINK_LIST_PORT_PROVIDER } from './admin-deep-link-list.mongo.adapter';
import { ADMIN_MYCASHBACK_USERS_PORT_PROVIDER } from './admin-mycashback-users.mongo.adapter';
import { ADMIN_OFFER_REVIEW_PORT_PROVIDER } from './admin-offer-review.mongo.adapter';
import { ADMIN_MONEY_PORT_PROVIDER } from './admin-money.mongo.adapter';
import { ADMIN_WITHDRAW_PORT_PROVIDER } from './admin-withdraw.mongo.adapter';
import { ADMIN_OFFER_SAVE_PORT_PROVIDER } from './admin-offer-save.mongo.adapter';
import { ADMIN_TOP_BRANDS_PORT_PROVIDER } from './admin-top-brands.mongo.adapter';
import { UserAdminService } from './user-admin/user-admin-service';
import { ADMIN_ACCOUNTS_PORT_PROVIDER } from './user-admin/admin-accounts.mongo.adapter';
import { AdminLoginLockout } from './user-admin/admin-login-lockout';
import { ADMIN_LOGIN_LOCKOUT_PORT_PROVIDER } from './user-admin/admin-login-lockout.mongo.adapter';
import { ADMIN_INVITE_PORT_PROVIDER } from './admin-invite.mongo.adapter';
import { AdminInviteService } from './admin-invite.service';
import { CLOSED_BETA_INVITE_PORT_PROVIDER } from './closed-beta-invite.mongo.adapter';
import { ClosedBetaInviteService } from './closed-beta-invite.service';
import { EmailModule } from 'src/email/email.module';
import { AdminToken, AdminTokenSchema } from './schemas/admin-token.schema';
import {
  AdminInviteState,
  AdminInviteStateSchema,
} from './schemas/admin-invite-state.schema';
import { DashboardController } from './dashboard/dashboard.controller';
import { DASHBOARD_ENGAGEMENT_PORT_PROVIDER } from './dashboard/dashboard-engagement.mongo.adapter';
import { DASHBOARD_MEMBERS_PORT_PROVIDER } from './dashboard/dashboard-members.mongo.adapter';
import { DASHBOARD_MONEY_PORT_PROVIDER } from './dashboard/dashboard-money.mongo.adapter';
import { DashboardService } from './dashboard/dashboard.service';
import { MemberSummaryController } from './member-summary/member-summary.controller';
import { MEMBER_SUMMARY_PORT_PROVIDER } from './member-summary/member-summary.mongo.adapter';
import { MemberSummaryService } from './member-summary/member-summary.service';
import { WithdrawalDetailController } from './withdrawal-detail/withdrawal-detail.controller';
import { WITHDRAWAL_DETAIL_PORT_PROVIDER } from './withdrawal-detail/withdrawal-detail.mongo.adapter';
import { WithdrawalDetailService } from './withdrawal-detail/withdrawal-detail.service';

// Phase 2A: Transactions
import { TransactionsController } from './transactions/transactions.controller';
import { TRANSACTIONS_PORT_PROVIDER } from './transactions/transactions.mongo.adapter';
import { TransactionsService } from './transactions/transactions.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from './activity/schemas/admin-activity-event.schema';

// Phase 2B: Wallets
import { WalletsController } from './wallets/wallets.controller';
import { WALLETS_PORT_PROVIDER } from './wallets/wallets.mongo.adapter';
import { WalletsService } from './wallets/wallets.service';
import { RewardsController } from './rewards/rewards.controller';
import { REWARDS_READ_PORT_PROVIDER } from './rewards/rewards-read.mongo.adapter';
import { RewardsService } from './rewards/rewards.service';
import { RewardGiveController } from './rewards/reward-give.controller';
import { RewardListService } from './rewards/reward-list.service';
import { REWARD_LIST_PORT_PROVIDER } from './rewards/reward-list.mongo.adapter';
import { ScheduledRewardPayoutService } from './rewards/scheduled-reward-payout.service';
import { SCHEDULED_REWARD_PAYOUT_PORT_PROVIDER } from './rewards/scheduled-reward-payout.mongo.adapter';
import { ScheduledRewardPayoutCron } from './rewards/scheduled-reward-payout.cron';
import { ScheduledRewardCancelService } from './rewards/scheduled-reward-cancel.service';
import { SCHEDULED_REWARD_CANCEL_PORT_PROVIDER } from './rewards/scheduled-reward-cancel.mongo.adapter';
import { RewardKeyReleaseService } from './rewards/reward-key-release.service';
import { REWARD_KEY_RELEASE_PORT_PROVIDER } from './rewards/reward-key-release.mongo.adapter';
import { COMPENSATION_ORDER_PORT_PROVIDER } from './rewards/compensation-order.mongo.adapter';

// Phase 3A: Missing Orders
import { MissingOrdersController } from './missing-orders/missing-orders.controller';
import { MissingOrdersService } from './missing-orders/missing-orders.service';
import { MongoMissingOrdersAdapter } from './missing-orders/missing-orders.mongo.adapter';
import { MissingOrdersPort } from './missing-orders/missing-orders.port';
import { PostgresMissingOrdersAdapter } from './missing-orders/missing-orders.postgres.adapter';
import { MissingOrderPartnerTracer } from './missing-orders/missing-order-partner-tracer.service';
import { MissingOrderPartnerRecordSync } from './missing-orders/missing-order-partner-record.sync';
import { MissingOrderPartnerRecordCron } from './missing-orders/missing-order-partner-record.cron';
import { PAYOUT_DETAILS_EXPIRY_PORT_PROVIDER } from './payout-details-expiry/payout-details-expiry.mongo.adapter';
import { PayoutDetailsExpiryService } from './payout-details-expiry/payout-details-expiry.service';
import { PayoutDetailsExpiryCron } from './payout-details-expiry/payout-details-expiry.cron';

// Phase 3B: Referrals
import { REFERRAL_PORT_PROVIDER } from 'src/user/referral.mongo.adapter';
import { ADMIN_REFERRALS_PORT_PROVIDER } from './referrals/admin-referrals.mongo.adapter';
import { REFERRAL_ATTRIBUTION_REPAIR_PORT_PROVIDER } from './referrals/referral-attribution-repair.mongo.adapter';
import { ReferralsController } from './referrals/referrals.controller';
import { ReferralAttributionRepairController } from './referrals/referral-attribution-repair.controller';
import { ReferralAttributionRepairService } from './referrals/referral-attribution-repair.service';
import {
  ReferralAttributionRepair,
  ReferralAttributionRepairSchema,
} from './referrals/schemas/referral-attribution-repair.schema';
import { ReferralsService } from './referrals/referrals.service';

// Phase 4A: Credit Scores
import { CreditScoresController } from './credit-scores/credit-scores.controller';

// Phase 4B: Membership
import { MembershipController } from './membership/membership.controller';
import { MembershipService } from './membership/membership.service';
import { MEMBERSHIP_SUMMARY_PORT_PROVIDER } from './membership/membership-summary.mongo.adapter';
import { MembershipSummaryService } from './membership/membership-summary.service';
import { MongoMembershipAdapter } from './membership/membership.mongo.adapter';
import { MembershipPort } from './membership/membership.port';
import { PostgresMembershipAdapter } from './membership/membership.postgres.adapter';
import { TrackingLinksController } from './tracking-links/tracking-links.controller';
import { TrackingLinksService } from './tracking-links/tracking-links.service';
import { TRACKING_LINKS_PORT_PROVIDER } from './tracking-links/tracking-links.mongo.adapter';
import { FeatureStatusController } from './feature-status/feature-status.controller';
import { FeatureStatusService } from './feature-status/feature-status.service';

// Phase 5: Subscriptions
import { SubscriptionsController } from './subscriptions/subscriptions.controller';
import { SubscriptionsService } from './subscriptions/subscriptions.service';
import { SUBSCRIPTION_PLANS_PORT_PROVIDER } from './subscriptions/subscription-plans.mongo.adapter';
import { SUBSCRIPTIONS_PORT_PROVIDER } from './subscriptions/subscriptions.mongo.adapter';

// Phase 6: Discover & Search
import { DiscoverController } from './discover/discover.controller';
import { MongoDiscoverSectionAdapter } from './discover/discover-section.mongo.adapter';
import { DiscoverSectionPort } from './discover/discover-section.port';
import { PostgresDiscoverSectionAdapter } from './discover/discover-section.postgres.adapter';
import { DiscoverService } from './discover/discover.service';
import { SearchController } from './search/search.controller';
import { SEARCH_RULES_PORT_PROVIDER } from './search/search-rules.mongo.adapter';
import { MongoSearchTermsAdapter } from './search/search-terms.mongo.adapter';
import { SearchTermsPort } from './search/search-terms.port';
import { PostgresSearchTermsAdapter } from './search/search-terms.postgres.adapter';
import { SearchService } from './search/search.service';
import { CommissionManagementController } from './commission-management/commission-management.controller';
import { CommissionManagementService } from './commission-management/commission-management.service';
import { COMMISSION_MANAGEMENT_PORT_PROVIDER } from './commission-management/commission-management.mongo.adapter';
import { WithdrawFeeCouponsController } from './withdraw-fee-coupons/withdraw-fee-coupons.controller';
import { WithdrawFeeCouponsService } from './withdraw-fee-coupons/withdraw-fee-coupons.service';
import { WITHDRAW_FEE_COUPONS_PORT_PROVIDER } from './withdraw-fee-coupons/withdraw-fee-coupons.mongo.adapter';
import { AdminActivityModule } from './activity/admin-activity.module';
import { AdminScopeModule } from './scope/admin-scope.module';
import { AdminRoleModule } from './roles/admin-role.module';
import { AdminNotificationModule } from './notifications/admin-notification.module';
import { BrandGroupingModule } from './brand-grouping/brand-grouping.module';
import { PartnerListsModule } from './partner-lists/partner-lists.module';
import { TrackingTestOrdersModule } from './tracking-test-orders/tracking-test-orders.module';
import { CountriesModule } from 'src/countries/countries.module';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { TrackingLivenessController } from './tracking-liveness/tracking-liveness.controller';
import { BrandPagesController } from './brand-pages/brand-pages.controller';
import { BRAND_PAGES_PORT_PROVIDER } from './brand-pages/brand-pages.mongo.adapter';
import { BrandPagesService } from './brand-pages/brand-pages.service';
import { ProgramTakeoverService } from './brand-pages/program-takeover';
import { MainLinkAutoPickCron } from './brand-pages/main-link-auto-pick.cron';
import { FindCampaignController } from './find-campaign/find-campaign.controller';
import { FindCampaignService } from './find-campaign/find-campaign.service';
import { FIND_CAMPAIGN_PORT_PROVIDER } from './find-campaign/find-campaign.mongo.adapter';
import { BrandMatchController } from './brand-match/brand-match.controller';
import { BrandMatchService } from './brand-match/brand-match.service';
import { BRAND_MATCH_PORT_PROVIDER } from './brand-match/brand-match.mongo.adapter';
import { CategoryOrderController } from './category-order/category-order.controller';
import { CategoryOrderService } from './category-order/category-order.service';
import { CATEGORY_ORDER_PORT_PROVIDER } from './category-order/category-order.mongo.adapter';
import {
  ShopLink,
  ShopLinkSchema,
} from './shop-links/schemas/shop-link.schema';
import { ShopLinksController } from './shop-links/shop-links.controller';
import { SHOP_LINKS_PORT_PROVIDER } from './shop-links/shop-links.mongo.adapter';
import { ShopLinksService } from './shop-links/shop-links.service';
import { ShopLinksXtraImportService } from './shop-links/shop-links-xtra-import.service';
import {
  InvolveShop,
  InvolveShopSchema,
} from 'src/involve-xtra/schemas/involve-shop.schema';
import { StuckReservationAdminController } from './stuck-reservations/stuck-reservation-admin.controller';
import { AdminMoneyOperationsController } from './money-operations/admin-money-operations.controller';
import { RejectionReasonsAdminController } from './rejection-reasons/rejection-reasons-admin.controller';
import { UniversalSearchController } from './universal-search/universal-search.controller';
import { UNIVERSAL_SEARCH_PORT_PROVIDER } from './universal-search/universal-search.mongo.adapter';
import { UniversalSearchService } from './universal-search/universal-search.service';
import { MemberActivityController } from './member-activity/member-activity.controller';
import { MEMBER_ACTIVITY_PORT_PROVIDER } from './member-activity/member-activity.mongo.adapter';
import { MemberActivityService } from './member-activity/member-activity.service';
import { MEMBER_MESSAGES_PORT_PROVIDER } from './member-activity/member-messages.mongo.adapter';
import { MemberMessagesService } from './member-activity/member-messages.service';
import { MemberLookupController } from './member-lookup/member-lookup.controller';
import { MemberLookupService } from './member-lookup/member-lookup.service';
import { AdminLookupController } from './lookup/admin-lookup.controller';
import { ADMIN_LOOKUP_PORT_PROVIDER } from './lookup/admin-lookup.mongo.adapter';
import { AdminLookupService } from './lookup/admin-lookup.service';
import { AdminGoGoPassController } from './gogopass/admin-gogopass.controller';
import { ADMIN_GOGOPASS_PORT_PROVIDER } from './gogopass/admin-gogopass.mongo.adapter';
import { AdminGoGoPassService } from './gogopass/admin-gogopass.service';
import { MemberMergeController } from './member-merge/member-merge.controller';
import { MEMBER_MERGE_PORT_PROVIDER } from './member-merge/member-merge.mongo.adapter';
import { MEMBER_MERGE_WRITE_PORT_PROVIDER } from './member-merge/member-merge-write.mongo.adapter';
import { MemberMergePreviewService } from './member-merge/member-merge-preview.service';
import { MEMBER_MERGE_LATE_SWEEP_PORT_PROVIDER } from './member-merge/member-merge-late-sweep.mongo.adapter';
import { MemberMergeLateSweepCron } from './member-merge/member-merge-late-sweep.cron';
import {
  MemberMerge,
  MemberMergeSchema,
} from './member-merge/schemas/member-merge.schema';
import { UntaggedOrdersAdminController } from './untagged-orders/untagged-orders-admin.controller';
import { ShopOrdersWatchAdminController } from './shop-orders-watch/shop-orders-watch-admin.controller';
import { ADMIN_MONEY_OPERATIONS_PORT_PROVIDER } from './money-operations/admin-money-operations.mongo.adapter';
import { AdminMoneyOperationsService } from './money-operations/admin-money-operations.service';
import {
  AdminMoneyOperation,
  AdminMoneyOperationPreview,
  AdminMoneyOperationPreviewSchema,
  AdminMoneyOperationSchema,
} from './money-operations/schemas/admin-money-operation.schema';
import { InvolveQuotaAdminController } from './involve-quota/involve-quota-admin.controller';
import { AffiliateCatalogAdminController } from './affiliate-catalog/affiliate-catalog-admin.controller';
import { AffiliateCatalogAdminService } from './affiliate-catalog/affiliate-catalog-admin.service';
import { AFFILIATE_CATALOG_PORT_PROVIDER } from './affiliate-catalog/affiliate-catalog.mongo.adapter';
import { AdminSessionController } from './session/admin-session.controller';
import { AdminSessionService } from './session/admin-session.service';
import { ADMIN_SESSION_PORT_PROVIDER } from './session/admin-session.mongo.adapter';
import { AdminAccessRequestsController } from './access-requests/admin-access-requests.controller';
import { AdminAccessRequestsService } from './access-requests/admin-access-requests.service';
import { AdminAccessRequestsPort } from './access-requests/admin-access-requests.port';
import { PostgresAdminAccessRequestsAdapter } from './access-requests/admin-access-requests.postgres.adapter';
import { UnsupportedMongoAdminAccessRequestsAdapter } from './access-requests/admin-access-requests.unsupported-mongo.adapter';
import { StuckReservationAdminService } from './stuck-reservations/stuck-reservation-admin.service';
import { STUCK_RESERVATIONS_PORT_PROVIDER } from './stuck-reservations/stuck-reservations.mongo.adapter';
import { StuckReservationAutoClearCron } from './stuck-reservations/stuck-reservation-autoclear.cron';
import {
  WithdrawFeeCoupon,
  WithdrawFeeCouponSchema,
} from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import {
  WithdrawFeeCouponRedemption,
  WithdrawFeeCouponRedemptionSchema,
} from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import {
  GoGoPassBenefitRedemption,
  GoGoPassBenefitRedemptionSchema,
} from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';
import { RevenueCatConfigurationModule } from 'src/customer-billing/revenuecat-configuration.module';

import {
  UserAdmin,
  UserAdminSchema,
} from './user-admin/schemas/user-admin.schema';
import {
  AdminRefreshChain,
  AdminRefreshChainSchema,
} from './session/schemas/admin-refresh-chain.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';
import {
  BrandTermsVersion,
  BrandTermsVersionSchema,
} from 'src/withdraw/schemas/brand-terms-version.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import {
  FavoriteOffer,
  FavoriteOfferSchema,
} from 'src/offer/schemas/favorite-offer.schema';
import { Category, CategorySchema } from 'src/offer/schemas/category.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from 'src/user/schemas/user-my-cashback.schema';
import {
  MyCashbackClaimOtp,
  MyCashbackClaimOtpSchema,
} from 'src/user/schemas/mycashback-claim-otp.schema';
import { AdminMyCashbackClaimService } from './mycashback-claim/admin-mycashback-claim.service';
import { ADMIN_MYCASHBACK_CLAIM_PORT_PROVIDER } from './mycashback-claim/admin-mycashback-claim.mongo.adapter';
import {
  ALL_BRAND_BANNER_COLLECTION,
  ALL_BRAND_BANNER_MODEL,
  Banner,
  BannerSchema,
} from 'src/offer/schemas/banner.schema';
import {
  SPECIFIC_PAGE_BANNER_COLLECTION,
  SPECIFIC_PAGE_BANNER_MODEL,
  SpecificPageBannerSchema,
} from 'src/offer/schemas/specific-page-banner.schema';
import {
  TopBrandConfig,
  TopBrandConfigSchema,
} from 'src/offer/schemas/top-brand-config.schema';
import {
  LandingRailConfig,
  LandingRailConfigSchema,
} from 'src/offer/schemas/landing-rail-config.schema';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import {
  GototrackActivationEvent,
  GototrackActivationEventSchema,
} from 'src/gototrack/schemas/gototrack-activation-event.schema';
import {
  TrackingTap,
  TrackingTapSchema,
} from 'src/tracking-tap/schemas/tracking-tap.schema';
import {
  WithdrawMethod,
  WithdrawMethodSchema,
} from 'src/withdraw/schemas/withdrawMethod.schema';
import { Coupon, CouponSchema } from 'src/offer/schemas/coupon.schema';
import {
  RewardList,
  RewardListSchema,
} from 'src/withdraw/schemas/rewardList.schema';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import {
  SocialReward,
  SocialRewardSchema,
} from 'src/point/schemas/social-reward.schema';
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from './wallets/schemas/wallet-adjustment.schema';
import {
  ScheduledReward,
  ScheduledRewardSchema,
} from './rewards/schemas/scheduled-reward.schema';
import {
  RewardKeyRefusal,
  RewardKeyRefusalSchema,
  RewardKeyRelease,
  RewardKeyReleaseSchema,
} from './rewards/schemas/reward-key.schema';
import {
  MissionOrder,
  MissionOrderSchema,
} from 'src/offer/schemas/missing-order.schema';
import {
  ReferralPayout,
  ReferralPayoutSchema,
} from 'src/point/schemas/referral-payout.schema';
import {
  CreditScoreConfig,
  CreditScoreConfigSchema,
} from './credit-scores/schemas/credit-score-config.schema';
import {
  CreditScoreAudit,
  CreditScoreAuditSchema,
} from './credit-scores/schemas/credit-score-audit.schema';
import {
  MembershipTier,
  MembershipTierSchema,
} from './membership/schemas/membership-tier.schema';
import {
  Membership,
  MembershipSchema,
} from './membership/schemas/membership.schema';
import {
  SubscriptionPlan,
  SubscriptionPlanSchema,
} from './subscriptions/schemas/subscription-plan.schema';
import {
  Subscription,
  SubscriptionSchema,
} from './subscriptions/schemas/subscription.schema';
import {
  DiscoverSection,
  DiscoverSectionSchema,
} from './discover/schemas/discover-section.schema';
import {
  FeaturedSearchTerm,
  FeaturedSearchTermSchema,
} from './search/schemas/featured-term.schema';
import {
  SearchBoostRule,
  SearchBoostRuleSchema,
} from './search/schemas/boost-rule.schema';
import {
  SearchBlacklist,
  SearchBlacklistSchema,
} from './search/schemas/blacklist.schema';

import { InvolveModule } from 'src/involve/involve.module';
import { OptimiseModule } from 'src/optimise/optimise.module';
import { AffiliateModule } from 'src/affiliate/affiliate.module';
import { UserDataModule } from 'src/user/user-data.module';
import { UserModule } from 'src/user/user.module';
import { RatingModule } from 'src/rating/rating.module';
import { MediaModule } from 'src/media/media.module';
import { JobService } from 'src/withdraw/cronjob/job.service';
import { WITHDRAW_CRONJOB_PORT_PROVIDER } from 'src/withdraw/cronjob/withdraw-cronjob.mongo.adapter';
import { PointModule } from 'src/point/point.module';
import { MarketAvailabilityModule } from 'src/market-availability/market-availability.module';
import { WithdrawService } from 'src/withdraw/withdraw.service';
import { WITHDRAW_READ_PORT_PROVIDER } from 'src/withdraw/withdraw-read.mongo.adapter';
import { WITHDRAW_STORE_PORT_PROVIDER } from 'src/withdraw/withdraw-store.mongo.adapter';
import { AnalyticsModule } from 'src/analytics/analytics.module';
import { CategoryIntegrityModule } from 'src/policy/category-integrity.module';
import { NotificationModule } from 'src/notification/notification.module';
import {
  NotificationDelivery,
  NotificationDeliverySchema,
} from 'src/notification/schemas/notification-delivery.schema';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { ProgrammeRulesModule } from 'src/programme-rules/programme-rules.module';
import { GoGoPassBillingLedgerDataModule } from 'src/customer-billing/gogopass-billing-ledger-data.module';
import { MemberSignInModule } from 'src/member-sign-in/member-sign-in.module';
import {
  GoGoPassBillingEvent,
  GoGoPassBillingEventSchema,
} from 'src/customer-billing/schemas/gogopass-billing-ledger.schema';

@Module({
  imports: [
    CacheModule.register(),
    AnalyticsModule,
    CategoryIntegrityModule,
    EmailModule,
    MediaModule,
    PointModule,
    // UserService gains nest models over time (QuestTaskActivity for PDPA
    // purge). Re-providing it here without those models crashes Railway boot.
    // Import the owning module instead of duplicating the provider.
    UserModule,
    UserDataModule,
    RatingModule,
    RevenueCatConfigurationModule,
    // InvolveModule stays: JobService / WithdrawService (providers here) inject
    // InvolveService. AffiliateModule adds the seam CommissionManagementService
    // dispatches offer-refresh through.
    InvolveModule,
    // #3890: FindCampaignService calls OptimiseService.findOfferByOfferId for
    // the Optimise cashback rule. AffiliateModule imports OptimiseModule but
    // does not re-export OptimiseService.
    OptimiseModule,
    AffiliateModule,
    // WithdrawService is a provider of THIS module (see providers below) and now
    // injects NotificationService, so AdminModule needs its exporting module too
    // — withdraw.module and tasks.module already import it. Without this, Nest
    // fails at bootstrap with UnknownDependenciesException on WithdrawService
    // (index 16, NotificationService), which took the staging api down.
    NotificationModule,
    OpsAlertModule,
    // #3130 slice D: the go-live gate reads programme rules records.
    ProgrammeRulesModule,
    // Exactly that failure mode again (#1953): WithdrawService now reads the
    // per-market launch and brake state from `market_availability`, so the
    // module exporting MarketAvailabilityService has to be resolvable wherever
    // WithdrawService is re-provided.
    MarketAvailabilityModule,
    CountriesModule,
    // #6402 Part 22: the pool the transaction port reads when the store is
    // Postgres, as every module that provides the port imports it.
    DataAccessModule,
    MongooseModule.forFeature([
      { name: UserAdmin.name, schema: UserAdminSchema },
      { name: AdminRefreshChain.name, schema: AdminRefreshChainSchema },
      { name: AdminToken.name, schema: AdminTokenSchema },
      { name: AdminInviteState.name, schema: AdminInviteStateSchema },
      { name: User.name, schema: UserSchema },
      { name: Withdraw.name, schema: WithdrawSchema },
      { name: FeeRate.name, schema: FeeRateSchema },
      { name: BrandTermsVersion.name, schema: BrandTermsVersionSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: Brand.name, schema: BrandSchema },
      { name: ShopLink.name, schema: ShopLinkSchema },
      // Read only here: the Xtra import reads the nightly Xtra shop feed.
      { name: InvolveShop.name, schema: InvolveShopSchema },
      { name: FavoriteOffer.name, schema: FavoriteOfferSchema },
      { name: Category.name, schema: CategorySchema },
      { name: Conversion.name, schema: ConversionSchema },
      // #4336 slice B2 review M1: the merge record, for the late sweep.
      // `autoIndex: false`: registering it builds nothing on deploy.
      { name: MemberMerge.name, schema: MemberMergeSchema },
      { name: UserMyCashback.name, schema: UserMyCashbackSchema },
      // #6405 Part 2: the Transactions port's adapter reads the flag events
      // the flag-market backfill stamps. AdminActivityModule registers the
      // model for itself and exports only its service.
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
      { name: MyCashbackClaimOtp.name, schema: MyCashbackClaimOtpSchema },
      { name: Banner.name, schema: BannerSchema },
      {
        name: ALL_BRAND_BANNER_MODEL,
        schema: BannerSchema,
        collection: ALL_BRAND_BANNER_COLLECTION,
      },
      {
        name: SPECIFIC_PAGE_BANNER_MODEL,
        schema: SpecificPageBannerSchema,
        collection: SPECIFIC_PAGE_BANNER_COLLECTION,
      },
      { name: TopBrandConfig.name, schema: TopBrandConfigSchema },
      { name: LandingRailConfig.name, schema: LandingRailConfigSchema },
      { name: Deeplink.name, schema: DeeplinkSchema },
      { name: WithdrawMethod.name, schema: WithdrawMethodSchema },
      { name: Coupon.name, schema: CouponSchema },
      { name: RewardList.name, schema: RewardListSchema },
      { name: Quest.name, schema: QuestSchema },
      { name: Point.name, schema: PointSchema },
      { name: SocialReward.name, schema: SocialRewardSchema },
      // Phase 2B
      { name: WalletAdjustment.name, schema: WalletAdjustmentSchema },
      // #3504 S2: later reward payouts (indexes built by createIndexes() at first use).
      { name: ScheduledReward.name, schema: ScheduledRewardSchema },
      // #5484: the reward key store every reward grant reads and writes.
      { name: RewardKeyRefusal.name, schema: RewardKeyRefusalSchema },
      { name: RewardKeyRelease.name, schema: RewardKeyReleaseSchema },
      // Phase 3A
      { name: MissionOrder.name, schema: MissionOrderSchema },
      // Claim tracing reads the customer's GoGoTrack and manual-shop taps.
      {
        name: GototrackActivationEvent.name,
        schema: GototrackActivationEventSchema,
      },
      // Read only here: claim tracing counts the customer's failed taps (#3096).
      { name: TrackingTap.name, schema: TrackingTapSchema },
      // Phase 3B
      // The Referrals table reads what an inviter was actually paid for one
      // friend straight from the payout ledger.
      { name: ReferralPayout.name, schema: ReferralPayoutSchema },
      // The invite funnel (B4). Read-only here — everything in these three is
      // written by the customer app's landing and step beacons.
      { name: ReferralFunnelDay.name, schema: ReferralFunnelDaySchema },
      { name: ReferralVisit.name, schema: ReferralVisitSchema },
      { name: ReferralClaim.name, schema: ReferralClaimSchema },
      {
        name: ReferralAttributionRepair.name,
        schema: ReferralAttributionRepairSchema,
      },
      { name: ReferralLinkOpen.name, schema: ReferralLinkOpenSchema },
      // An approved missing-inviter claim (#2819) and an inviter repair
      // (#2608 D17) queue the inviter's quest join points here; the repair's
      // undo also reads it for an account event still waiting.
      { name: QuestOutbox.name, schema: QuestOutboxSchema },
      // Read, not written: an inviter repair's undo asks whether the repaired
      // inviter was ever paid quest points for the friend (#2608 D17).
      { name: QuestTaskProgress.name, schema: QuestTaskProgressSchema },
      // Phase 4A
      { name: CreditScoreConfig.name, schema: CreditScoreConfigSchema },
      { name: CreditScoreAudit.name, schema: CreditScoreAuditSchema },
      // Phase 4B
      { name: MembershipTier.name, schema: MembershipTierSchema },
      { name: Membership.name, schema: MembershipSchema },
      // #4361 (BE-02, page 26): read only, by the membership summary's paid
      // count. GoGoPassBillingLedgerDataModule keeps its own registration to
      // itself; the indexes stay migration-owned (autoIndex: false).
      { name: GoGoPassBillingEvent.name, schema: GoGoPassBillingEventSchema },
      // Phase 5
      { name: SubscriptionPlan.name, schema: SubscriptionPlanSchema },
      { name: Subscription.name, schema: SubscriptionSchema },
      // Phase 6
      { name: DiscoverSection.name, schema: DiscoverSectionSchema },
      { name: FeaturedSearchTerm.name, schema: FeaturedSearchTermSchema },
      { name: SearchBoostRule.name, schema: SearchBoostRuleSchema },
      { name: SearchBlacklist.name, schema: SearchBlacklistSchema },
      { name: WithdrawFeeCoupon.name, schema: WithdrawFeeCouponSchema },
      {
        name: WithdrawFeeCouponRedemption.name,
        schema: WithdrawFeeCouponRedemptionSchema,
      },
      {
        name: GoGoPassBenefitRedemption.name,
        schema: GoGoPassBenefitRedemptionSchema,
      },
      // #5723 slice 2.4: read only, by the member page's Messages tab
      // (MemberMessagesService). Its indexes are declared on the schema and
      // already registered by NotificationModule; nothing new is built.
      { name: NotificationDelivery.name, schema: NotificationDeliverySchema },
      // #2889: previewed, idempotent admin money operations.
      { name: AdminMoneyOperation.name, schema: AdminMoneyOperationSchema },
      {
        name: AdminMoneyOperationPreview.name,
        schema: AdminMoneyOperationPreviewSchema,
      },
    ]),
    JwtModule.register({
      secret: process.env.JWT_ADMIN_SECRET,
      signOptions: { expiresIn: '7d' },
    }),
    AdminActivityModule,
    AdminScopeModule,
    AdminRoleModule,
    AdminNotificationModule,
    // Group links into a brand with preview and undo (#2875): /admin/brand-grouping/*.
    BrandGroupingModule,
    // #3112 accept this list: the short-list guard's state and the super
    // admin accept of a refused partner list, /admin/partner-lists/*.
    PartnerListsModule,
    // #3133 B4: the admin test-order log, /admin/tracking-test-orders/*.
    TrackingTestOrdersModule,
    // #4069: the member page's GoGoPass billing read (MemberActivityService).
    GoGoPassBillingLedgerDataModule,
    // #3478: the member page's sign-ins read (MemberActivityService).
    MemberSignInModule,
  ],
  controllers: [
    AdminController,
    DashboardController,
    // #5708 S18 slice 2: one redacted withdrawal for the admin agent.
    WithdrawalDetailController,
    // #5708 S18 slice 3: one redacted member summary for the admin agent.
    MemberSummaryController,
    TransactionsController,
    WalletsController,
    // #3483: the server-side Rewards and compensation history (read only).
    RewardsController,
    // #3504 S1: give a list of rewards (Super Admin with money approval, head
    // office only), behind REWARD_BATCH_ENABLED.
    RewardGiveController,
    MissingOrdersController,
    ReferralsController,
    ReferralAttributionRepairController,
    CreditScoresController,
    MembershipController,
    TrackingLinksController,
    FeatureStatusController,
    SubscriptionsController,
    DiscoverController,
    SearchController,
    CommissionManagementController,
    WithdrawFeeCouponsController,
    StuckReservationAdminController,
    AdminMoneyOperationsController,
    // #3131 / #3127 D4: the HQ list of unsorted rejection notes (API only).
    RejectionReasonsAdminController,
    // #3132: one admin search box across members, partner records, claims,
    // taps and payouts (read-only, country-scoped, access-logged).
    UniversalSearchController,
    // #3477: one member's activity timeline (read-only, country-scoped,
    // access-logged).
    MemberActivityController,
    // #4363: the member lookup the v2 pages share (exact email, phone or
    // member ID; read-only, country-scoped, rate limited, access-logged).
    MemberLookupController,
    // #5796 slice 2: the command palette's member and record lookup (by
    // name, email, phone, order number or ID; read-only, country-scoped,
    // rate limited, access-logged).
    AdminLookupController,
    // #4209 (BE-10): the GoGoPass pilot members, their fee waivers and Quest
    // bonus points for page 28 (read-only, country-scoped, access-logged).
    AdminGoGoPassController,
    // #4336 (BE-09) slice A: the merge compare sheet (Super Admin, read-only,
    // country-scoped, access-logged) and the write's guarded stub, behind
    // MEMBER_MERGE_ENABLED, which moves nothing until slice B.
    MemberMergeController,
    // #3130 slice C: read-only untagged-order counts; the service comes from
    // OpsAlertModule, which also runs the alert.
    UntaggedOrdersAdminController,
    // #3133 F2: the saved shop orders watch runs, head office only. The
    // service comes from OpsAlertModule, which also runs the watch.
    ShopOrdersWatchAdminController,
    InvolveQuotaAdminController,
    AffiliateCatalogAdminController,
    TrackingLivenessController,
    BrandPagesController,
    FindCampaignController,
    // #5486 slice B: brand match per country for Create brand (read only).
    BrandMatchController,
    // #4216: category display order (own controller so it does not collide
    // with #3982 edits on AdminController).
    CategoryOrderController,
    ShopLinksController,
    AdminSessionController,
    AdminAccessRequestsController,
  ],
  providers: [
    AdminService,
    // #6402 Part 27: the admin banners' port (the Banner, SpecificPageBanner
    // and AllBrandBanner models).
    ADMIN_BANNERS_PORT_PROVIDER,
    // #6402 Part 27b: the landing rails' and curated-list check's port (the
    // LandingRailConfig and Offer models).
    ADMIN_CURATED_LISTS_PORT_PROVIDER,
    // #6402 Part 42: the offer review's port (the Offer, FeeRate, InvolveShop
    // and BrandTermsVersion models).
    ADMIN_OFFER_REVIEW_PORT_PROVIDER,
    // #6402 Part 27c: the Top brands' port (the TopBrandConfig, Offer and
    // Brand models).
    ADMIN_TOP_BRANDS_PORT_PROVIDER,
    // #6402 Part 43: the offer save's port (the Offer and BrandTermsVersion
    // models).
    ADMIN_OFFER_SAVE_PORT_PROVIDER,
    // #6405 Part 32: the money half's port, first slice (the FeeRate and
    // BrandTermsVersion models). Nothing injects it until Part 33 moves
    // AdminService's fee calls onto it.
    ADMIN_MONEY_PORT_PROVIDER,
    // #6405 Part 32d: the withdrawal list and summary reads' port (the
    // Withdraw and User models). Nothing injects it until Part 33c moves
    // AdminService's list and summary reads onto it.
    ADMIN_WITHDRAW_PORT_PROVIDER,
    // #6405 Part 32b: the conversion reads' port, first slice (the
    // Conversion model). Nothing injects it until Part 33a moves
    // AdminService's conversion list and export reads onto it.
    ADMIN_CONVERSION_PORT_PROVIDER,
    // #6405 Part 17c: the compensation order helper's port (the Offer,
    // WalletAdjustment, Conversion and MissionOrder models). Nothing injects
    // it until Part 17c PR C moves the helper's four reads onto it.
    COMPENSATION_ORDER_PORT_PROVIDER,
    // #6402 Part 28: the category update methods' port (the Category model).
    ...createStorePortProvider(
      AdminCategoryPort,
      MongoAdminCategoryAdapter,
      (pool) => new PostgresAdminCategoryAdapter(pool),
    ),
    // #6402 Part 31: the deep-link list's port (the Deeplink model).
    ADMIN_DEEP_LINK_LIST_PORT_PROVIDER,
    // #6402 Part 12: the MyCashback-user methods' port (the UserMyCashback
    // and User models).
    ADMIN_MYCASHBACK_USERS_PORT_PROVIDER,
    BrandPagesService,
    // #6402 Part 40a: the brand pages' port (the Offer, Brand, Coupon and
    // FeeRate models).
    BRAND_PAGES_PORT_PROVIDER,
    // #4537: writes the system's line when a takeover happens.
    ProgramTakeoverService,
    // #3883: the daily auto-pick of a Primary where none is chosen.
    MainLinkAutoPickCron,
    FindCampaignService,
    BrandMatchService,
    // #6402 Part 41: Find a campaign's and the brand match's reads' ports
    // (Offer and Brand models).
    FIND_CAMPAIGN_PORT_PROVIDER,
    BRAND_MATCH_PORT_PROVIDER,
    CategoryOrderService,
    // #6402 Part 26: the category order's port (Category model).
    CATEGORY_ORDER_PORT_PROVIDER,
    ShopLinksService,
    ShopLinksXtraImportService,
    // #6402 Part 30: the shop links' port (ShopLink, Offer, Conversion and
    // InvolveShop models); the Xtra import's apply runs in
    // TRANSACTION_PORT_PROVIDER, listed below.
    SHOP_LINKS_PORT_PROVIDER,
    AffiliateCatalogAdminService,
    // #6402 Part 41: the catalogue coverage read's port (Offer model).
    AFFILIATE_CATALOG_PORT_PROVIDER,
    UserAdminService,
    // #6402 Part 14: the admin accounts store (UserAdmin model) of the sign-in,
    // the profile, changing one's own password and the rejection-reason saver
    // labels; changing a password runs in TRANSACTION_PORT_PROVIDER, listed below.
    ADMIN_ACCOUNTS_PORT_PROVIDER,
    AdminLoginLockout,
    // #6402 Part 16: the sign-in lockout's streaks (its raw collection).
    ADMIN_LOGIN_LOCKOUT_PORT_PROVIDER,
    AdminMyCashbackClaimService,
    // #6405 Part Q1b, PR B: the MyCashback claim's port (MyCashbackClaimOtp,
    // User and UserMyCashback models); a verify runs in
    // TRANSACTION_PORT_PROVIDER, listed below.
    ADMIN_MYCASHBACK_CLAIM_PORT_PROVIDER,
    AdminSessionService,
    // #6402 Part 16: the session store (UserAdmin and AdminRefreshChain models).
    ADMIN_SESSION_PORT_PROVIDER,
    AdminAccessRequestsService,
    ...createStorePortProvider(
      AdminAccessRequestsPort,
      UnsupportedMongoAdminAccessRequestsAdapter,
      (pool) => new PostgresAdminAccessRequestsAdapter(pool),
    ),
    AdminInviteService,
    // #6402 Part 17: the invite and reset store (UserAdmin, AdminToken and
    // AdminInviteState models); a reset runs on TRANSACTION_PORT_PROVIDER.
    ADMIN_INVITE_PORT_PROVIDER,
    ClosedBetaInviteService,
    // #6402 Part 8: the closed-beta invite's member read (User model).
    CLOSED_BETA_INVITE_PORT_PROVIDER,
    DashboardService,
    // #6402 Part 10: the dashboard's member counts, member mix and growth
    // reads' port (User, UserMyCashback, Deeplink, Conversion, Point and
    // Withdraw models).
    DASHBOARD_MEMBERS_PORT_PROVIDER,
    // #6402 Part 11: the dashboard's money reads' port (Conversion,
    // Withdraw and FeeRate models).
    DASHBOARD_MONEY_PORT_PROVIDER,
    // #6402 Part 11b: the dashboard's catalogue and engagement reads' port
    // (Quest, Deeplink, Offer, FavoriteOffer and Point models).
    DASHBOARD_ENGAGEMENT_PORT_PROVIDER,
    WithdrawalDetailService,
    MemberSummaryService,
    // #6402 Part 6: the withdrawal detail's and the member summary's reads'
    // ports (Withdraw and Conversion models).
    WITHDRAWAL_DETAIL_PORT_PROVIDER,
    MEMBER_SUMMARY_PORT_PROVIDER,
    TransactionsService,
    // #6405 Part 2: the Transactions port (Conversion, Withdraw,
    // UserMyCashback and AdminActivityEvent models).
    TRANSACTIONS_PORT_PROVIDER,
    WalletsService,
    WALLETS_PORT_PROVIDER,
    RewardsService,
    // #6405 Part 15c: the rewards reads port (WalletAdjustment and User
    // models).
    REWARDS_READ_PORT_PROVIDER,
    RewardListService,
    REWARD_LIST_PORT_PROVIDER,
    // #3504 S2: pays later reward payouts on the stack that owns crons.
    ScheduledRewardPayoutService,
    SCHEDULED_REWARD_PAYOUT_PORT_PROVIDER,
    ScheduledRewardPayoutCron,
    // #3504 S2b: cancels a later payout before it pays (no switch).
    ScheduledRewardCancelService,
    SCHEDULED_REWARD_CANCEL_PORT_PROVIDER,
    // #5484: a money approver releases a refused reward key that never paid.
    RewardKeyReleaseService,
    // #6405 Part 15b: the release's port (RewardKeyRefusal, RewardKeyRelease,
    // User, Conversion, WalletAdjustment and ScheduledReward models); a
    // release runs in TRANSACTION_PORT_PROVIDER, listed below.
    REWARD_KEY_RELEASE_PORT_PROVIDER,
    MissingOrdersService,
    // #6402 Part 33: the missing-order claims' port (MissionOrder, Offer,
    // User, Conversion, FeeRate, Deeplink, GototrackActivationEvent and
    // TrackingTap models / PostgreSQL 0031, 0033, 0005, 0006, 0034, 0027,
    // 0038 and 0022). Each hand-off and note runs in
    // TRANSACTION_PORT_PROVIDER, listed below.
    ...createStorePortProvider(
      MissingOrdersPort,
      MongoMissingOrdersAdapter,
      (pool) => new PostgresMissingOrdersAdapter(pool),
    ),
    MissingOrderPartnerTracer,
    MissingOrderPartnerRecordSync,
    MissingOrderPartnerRecordCron,
    PayoutDetailsExpiryService,
    PAYOUT_DETAILS_EXPIRY_PORT_PROVIDER,
    PayoutDetailsExpiryCron,
    ReferralsService,
    ADMIN_REFERRALS_PORT_PROVIDER,
    REFERRAL_PORT_PROVIDER,
    ReferralAttributionRepairService,
    REFERRAL_ATTRIBUTION_REPAIR_PORT_PROVIDER,
    MembershipService,
    MembershipSummaryService,
    // #6402 Part 21b: the membership summary's port (Membership and
    // GoGoPassBillingEvent models).
    MEMBERSHIP_SUMMARY_PORT_PROVIDER,
    // #6402 Part 21: the membership tiers' and memberships' port (User,
    // MembershipTier and Membership models / PostgreSQL 0021_memberships). Each
    // tier save, delete and change runs in TRANSACTION_PORT_PROVIDER, listed below.
    ...createStorePortProvider(
      MembershipPort,
      MongoMembershipAdapter,
      (pool) => new PostgresMembershipAdapter(pool),
    ),
    TrackingLinksService,
    // #6402 Part 31: the tracking links' port (the Deeplink and Offer models;
    // its populate reads members through the User model registered here).
    TRACKING_LINKS_PORT_PROVIDER,
    FeatureStatusService,
    SubscriptionsService,
    // #6402 Part 22: the subscription plans' port (SubscriptionPlan model), and
    // the transaction port each plan save and its activity event run in.
    SUBSCRIPTION_PLANS_PORT_PROVIDER,
    TRANSACTION_PORT_PROVIDER,
    // #6402 Part 22b: the subscriptions' port (Subscription model).
    SUBSCRIPTIONS_PORT_PROVIDER,
    DiscoverService,
    ...createStorePortProvider(
      DiscoverSectionPort,
      MongoDiscoverSectionAdapter,
      (pool) => new PostgresDiscoverSectionAdapter(pool),
    ),
    SearchService,
    ...createStorePortProvider(
      SearchTermsPort,
      MongoSearchTermsAdapter,
      (pool) => new PostgresSearchTermsAdapter(pool),
    ),
    // #6402 Part 25b: the search rules, the boost rules and their shop reads
    // (SearchBoostRule and Offer models).
    SEARCH_RULES_PORT_PROVIDER,
    CommissionManagementService,
    // #6402 Part 41: the commission brand list, Get best rate and Save link
    // port (Offer and FeeRate models).
    COMMISSION_MANAGEMENT_PORT_PROVIDER,
    WithdrawFeeCouponsService,
    // #6405 Part Q1a, PR B: the withdrawal fee coupons' port (the
    // WithdrawFeeCoupon model, and the redemption and Withdraw models for the
    // summary); a create and an edit run in TRANSACTION_PORT_PROVIDER, listed
    // above.
    WITHDRAW_FEE_COUPONS_PORT_PROVIDER,
    StuckReservationAdminService,
    // #6402 Part 32: the stuck mint reservations and their cached links' port
    // (the Deeplink model and its connection's raw reservation collection);
    // an adoption and a clear run in TRANSACTION_PORT_PROVIDER, listed above.
    STUCK_RESERVATIONS_PORT_PROVIDER,
    AdminMoneyOperationsService,
    // #6405 Part 3: the money-operation run journal and previews' port
    // (AdminMoneyOperation and AdminMoneyOperationPreview models). Nothing
    // injects it until Part 4 moves AdminMoneyOperationsService onto it.
    ADMIN_MONEY_OPERATIONS_PORT_PROVIDER,
    UniversalSearchService,
    // #6402 Part 8: the universal search reads' port (Conversion, MissionOrder,
    // TrackingTap, Withdraw and WalletAdjustment models).
    UNIVERSAL_SEARCH_PORT_PROVIDER,
    MemberActivityService,
    // #5723 slice 2.4: the member's delivery ledger rows (MemberActivityService).
    MemberMessagesService,
    // #6402 Part 7: the member page's timeline and Messages reads' ports (User,
    // UserMyCashback, Withdraw, Conversion, WalletAdjustment, Point, FeeRate
    // and NotificationDelivery models).
    MEMBER_ACTIVITY_PORT_PROVIDER,
    MEMBER_MESSAGES_PORT_PROVIDER,
    MemberLookupService,
    AdminLookupService,
    // #6402 Part 6: the palette lookup's record reads' port (Conversion,
    // Withdraw and MissionOrder models).
    ADMIN_LOOKUP_PORT_PROVIDER,
    AdminGoGoPassService,
    // #6402 Part 9b: the GoGoPass reads' port (Membership, waiver and point models).
    ADMIN_GOGOPASS_PORT_PROVIDER,
    MemberMergePreviewService,
    // #6405 Part 5: the member-merge compare sheet's reads' port (User,
    // Withdraw, WithdrawMethod, Conversion, Point, Membership, MembershipTier
    // and UserAdmin models). Nothing injects it until Part 6 moves the
    // preview service onto it.
    MEMBER_MERGE_PORT_PROVIDER,
    // #6405 Part 5, PR B: the merge write's port (User, MemberMerge, Withdraw
    // and Membership models), beside TRANSACTION_PORT_PROVIDER, listed above.
    // Nothing injects it until Part 6 moves the write onto it.
    MEMBER_MERGE_WRITE_PORT_PROVIDER,
    // #4336 slice B2 review M1: worker only; runs whatever MEMBER_MERGE_ENABLED
    // says (founder, 6 Nov 2026).
    MEMBER_MERGE_LATE_SWEEP_PORT_PROVIDER,
    MemberMergeLateSweepCron,
    StuckReservationAutoClearCron,
    JwtService,
    JobService,
    // #6405 Part 18: JobService's Conversion and MissionOrder reads.
    WITHDRAW_CRONJOB_PORT_PROVIDER,
    WithdrawService,
    WITHDRAW_STORE_PORT_PROVIDER,
    // #6405 Part 25a: WithdrawService's balance gate reads through it.
    WITHDRAW_READ_PORT_PROVIDER,
    RateLimitGuard,
    AuthAdminGuard,
    RolesGuard,
  ],
  exports: [AdminService, UserAdminService, AdminActivityModule],
})
export class AdminModule {}
