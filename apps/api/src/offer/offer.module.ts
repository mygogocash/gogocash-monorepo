import { Module } from '@nestjs/common';
import { BRAND_NAME_LOOKUP_PORT_PROVIDER } from './brand-name-lookup.mongo.adapter';
import { OFFER_CASHBACK_ALLOWED_PORT_PROVIDER } from './offer-cashback-allowed.mongo.adapter';
import { OfferService } from './offer.service';
import { OfferController } from './offer.controller';
import { MongooseModule } from '@nestjs/mongoose';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { BrandReadModule } from 'src/brand/brand-read.module';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import {
  TrackingTap,
  TrackingTapSchema,
} from 'src/tracking-tap/schemas/tracking-tap.schema';
import { JwtService } from '@nestjs/jwt';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { TasksService } from './tasksService';
import { Category, CategorySchema } from './schemas/category.schema';
import {
  FavoriteOffer,
  FavoriteOfferSchema,
} from './schemas/favorite-offer.schema';
import {
  ALL_BRAND_BANNER_COLLECTION,
  ALL_BRAND_BANNER_MODEL,
  Banner,
  BannerSchema,
} from './schemas/banner.schema';
import {
  SPECIFIC_PAGE_BANNER_COLLECTION,
  SPECIFIC_PAGE_BANNER_MODEL,
  SpecificPageBannerSchema,
} from './schemas/specific-page-banner.schema';
import {
  TopBrandConfig,
  TopBrandConfigSchema,
} from './schemas/top-brand-config.schema';
import { MongoTopBrandMembershipAdapter } from './top-brand-membership.mongo.adapter';
import { TopBrandMembershipPort } from './top-brand-membership.port';
import { PostgresTopBrandMembershipAdapter } from './top-brand-membership.postgres.adapter';
import {
  LandingRailConfig,
  LandingRailConfigSchema,
} from './schemas/landing-rail-config.schema';
import { LandingRailMarketIndexReporter } from './landing-rail-market-index.reporter';
import { MISSING_ORDER_CLAIM_PORT_PROVIDER } from './missing-order-claim.mongo.adapter';
import { MongoOfferBrowseReadAdapter } from './offer-browse-read.mongo.adapter';
import { OfferBrowseReadPort } from './offer-browse-read.port';
import { PostgresOfferBrowseReadAdapter } from './offer-browse-read.postgres.adapter';
import { OFFER_CATALOGUE_READ_PORT_PROVIDER } from './offer-catalogue-read.mongo.adapter';
import { MongoOfferCategoryReadAdapter } from './offer-category-read.mongo.adapter';
import { OfferCategoryReadPort } from './offer-category-read.port';
import { PostgresOfferCategoryReadAdapter } from './offer-category-read.postgres.adapter';
import { OFFER_COUPON_READ_PORT_PROVIDER } from './offer-coupon-read.mongo.adapter';
import { OFFER_COUPON_WRITE_PORT_PROVIDER } from './offer-coupon-write.mongo.adapter';
import { OFFER_CREATE_PORT_PROVIDER } from './offer-create.mongo.adapter';
import { OFFER_DELETE_PORT_PROVIDER } from './offer-delete.mongo.adapter';
import { OFFER_FAVORITE_PORT_PROVIDER } from './offer-favorite.mongo.adapter';
import { OFFER_PUBLIC_CMS_READ_PORT_PROVIDER } from './offer-public-cms-read.mongo.adapter';
import { OFFER_SEARCH_CATALOGUE_READ_PORT_PROVIDER } from './offer-search-catalogue-read.mongo.adapter';
import { OFFER_STORAGE_PORT_PROVIDER } from './offer-storage.mongo.adapter';
import { SpecificPageBannerMarketIndexReporter } from './specific-page-banner-market-index.reporter';
import { AffiliateModule } from 'src/affiliate/affiliate.module';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { CacheModule } from '@nestjs/cache-manager';
import { CountriesModule } from 'src/countries/countries.module';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { Coupon, CouponSchema } from './schemas/coupon.schema';
import {
  CouponActivity,
  CouponActivitySchema,
} from './schemas/coupon-activity.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';
import {
  MissionOrder,
  MissionOrderSchema,
} from './schemas/missing-order.schema';
import { MediaModule } from 'src/media/media.module';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import {
  FeaturedSearchTerm,
  FeaturedSearchTermSchema,
} from 'src/admin/search/schemas/featured-term.schema';
import {
  SearchBoostRule,
  SearchBoostRuleSchema,
} from 'src/admin/search/schemas/boost-rule.schema';
import {
  SearchBlacklist,
  SearchBlacklistSchema,
} from 'src/admin/search/schemas/blacklist.schema';
import { CouponInsightsController } from './coupon-insights.controller';
import { MongoCouponInsightsAdapter } from './coupon-insights.mongo.adapter';
import { CouponInsightsPort } from './coupon-insights.port';
import { PostgresCouponInsightsAdapter } from './coupon-insights.postgres.adapter';
import { CouponInsightsService } from './coupon-insights.service';
import { HomeFeedController } from './home-feed.controller';
import { MongoHomeFeedAdapter } from './home-feed.mongo.adapter';
import { HomeFeedPort } from './home-feed.port';
import { PostgresHomeFeedAdapter } from './home-feed.postgres.adapter';
import { HomeFeedService } from './home-feed.service';
import {
  InvolveCampaign,
  InvolveCampaignSchema,
} from 'src/involve-xtra/schemas/involve-campaign.schema';
import { UserDataModule } from 'src/user/user-data.module';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { CategoryIntegrityModule } from 'src/policy/category-integrity.module';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';

@Module({
  imports: [
    // The pool the transaction port needs when DATA_STORE=postgres (#6463
    // Part 15); a module that registers the port imports it.
    DataAccessModule,
    CacheModule.register(),
    MediaModule,
    CategoryIntegrityModule,
    AdminScopeModule,
    AdminRoleModule,
    AdminActivityModule,
    // The offer-sync cron (TasksService) dispatches through the affiliate seam.
    AffiliateModule,
    // TasksService (the offer-sync cron) injects OfferPendingReviewAlertService.
    OpsAlertModule,
    CountriesModule,
    BrandReadModule,
    // The member check of `POST /offer/my-offers` reads through UserReadPort
    // (#6463 Part 11, #6399 Part 0).
    UserDataModule,
    MongooseModule.forFeature([
      { name: Offer.name, schema: OfferSchema },
      {
        name: Deeplink.name,
        schema: DeeplinkSchema,
      },
      { name: User.name, schema: UserSchema },
      { name: Category.name, schema: CategorySchema },
      { name: FavoriteOffer.name, schema: FavoriteOfferSchema },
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
      { name: Conversion.name, schema: ConversionSchema },
      { name: Coupon.name, schema: CouponSchema },
      { name: CouponActivity.name, schema: CouponActivitySchema },
      { name: FeeRate.name, schema: FeeRateSchema },
      { name: MissionOrder.name, schema: MissionOrderSchema },
      { name: Quest.name, schema: QuestSchema },
      { name: FeaturedSearchTerm.name, schema: FeaturedSearchTermSchema },
      { name: SearchBoostRule.name, schema: SearchBoostRuleSchema },
      { name: SearchBlacklist.name, schema: SearchBlacklistSchema },
      // Read-only, for the home feed's deal pool (same model InvolveXtraModule
      // registers; one connection model, two module-scoped providers).
      { name: InvolveCampaign.name, schema: InvolveCampaignSchema },
      // Read-only, for the programme delete guard (#3112): a programme with
      // Shop now taps is switched off, not deleted. TrackingTapModule owns it.
      { name: TrackingTap.name, schema: TrackingTapSchema },
    ]),
  ],
  // HomeFeedController MUST precede OfferController: both use the `offer`
  // prefix and Nest matches routes in registration order, so OfferController's
  // `@Get(':id')` would otherwise swallow `GET /offer/home-feed`.
  controllers: [HomeFeedController, OfferController, CouponInsightsController],
  // InvolveService removed here: it was a second, module-local instance. The
  // offer-sync cron now reaches Involve through the AffiliateModule registry
  // (which shares the InvolveModule singleton), so no duplicate is needed.
  providers: [
    OfferService,
    // The curated Top brands config and the offers' `extra_store` flag
    // (#6463 Part 6). AdminService still reaches them through the model-first
    // bridge in top-brand-membership.ts until #6402.
    ...createStorePortProvider(
      TopBrandMembershipPort,
      MongoTopBrandMembershipAdapter,
      (pool) => new PostgresTopBrandMembershipAdapter(pool),
    ),
    // Startup index backfill and the legacy offer_id_1 drop (#6463 Part 7).
    OFFER_STORAGE_PORT_PROVIDER,
    // The category lists, the extra-store and extra-point lists, the
    // claim-brand options and the category summary counts (#6463 Part 9). The
    // catalogue port also answers the shown names of a member's linked offers
    // (Part 11), and the current GGQ quest and a member's links page (Part 18).
    ...createStorePortProvider(
      OfferCategoryReadPort,
      MongoOfferCategoryReadAdapter,
      (pool) => new PostgresOfferCategoryReadAdapter(pool),
    ),
    OFFER_CATALOGUE_READ_PORT_PROVIDER,
    // The browse list and its count, the market dedupe candidates, the
    // mintability lookup, the shop page and the admin detail (#6463 Part 10).
    ...createStorePortProvider(
      OfferBrowseReadPort,
      MongoOfferBrowseReadAdapter,
      (pool) => new PostgresOfferBrowseReadAdapter(pool),
    ),
    // A member's favorites: the toggle, the list and its count (#6463 Part 11).
    OFFER_FAVORITE_PORT_PROVIDER,
    // A member's missing-order claims: the open-claim check, the tap a claim
    // copies, the write, and the list with its count (#6463 Part 12); also the
    // member a claim is filed for and the member's conversions that may hold
    // the order (#3094, Part 18).
    MISSING_ORDER_CLAIM_PORT_PROVIDER,
    // The coupon reads that open no transaction: the admin list and its
    // country scope, a shop's public coupons, the browse and the brand card
    // tags' coupons (#6463 Part 13).
    OFFER_COUPON_READ_PORT_PROVIDER,
    // The coupon create, edit and archive, each in one transaction with its
    // Platform activity event (#6463 Part 15, #3960).
    OFFER_COUPON_WRITE_PORT_PROVIDER,
    // The programme delete: the offer reads, the guarded deletes, the
    // cascade and the history guard reads, in the fenced run or before the
    // latch outside any (#6463 Part 17, #3112).
    OFFER_DELETE_PORT_PROVIDER,
    // The admin offer create: the legacy create, the fenced create in its
    // run and the durable media write's owner read (#6463 Part 16).
    OFFER_CREATE_PORT_PROVIDER,
    // The public home CMS: the banners, the curated top brands and landing
    // rails with their cards, and the conversion ranking (#6463 Part 8).
    OFFER_PUBLIC_CMS_READ_PORT_PROVIDER,
    // The search ranking's blacklist, boost-rule and featured-term reads and
    // the market dedupe's brand read (#6463).
    OFFER_SEARCH_CATALOGUE_READ_PORT_PROVIDER,
    TRANSACTION_PORT_PROVIDER,
    LandingRailMarketIndexReporter,
    SpecificPageBannerMarketIndexReporter,
    // The coupon insights: the public view and copy facts, a confirmed
    // redemption with its counter, and the admin's metrics page (#6463 Part 14).
    ...createStorePortProvider(
      CouponInsightsPort,
      MongoCouponInsightsAdapter,
      (pool) => new PostgresCouponInsightsAdapter(pool),
    ),
    CouponInsightsService,
    AuthAdminGuard,
    RolesGuard,
    RateLimitGuard,
    JwtService,
    TasksService,
    ...createStorePortProvider(
      HomeFeedPort,
      MongoHomeFeedAdapter,
      (pool) => new PostgresHomeFeedAdapter(pool),
    ),
    HomeFeedService,
    OFFER_CASHBACK_ALLOWED_PORT_PROVIDER,
    BRAND_NAME_LOOKUP_PORT_PROVIDER,
  ],
  // ShareModule's shop cards read through findOne, so a smart link is gated
  // exactly like `GET /offer/:id`. TopBrandMembershipPort is exported for
  // AdminService to inject once #6402 moves it off the model-first bridge.
  exports: [OfferService, TopBrandMembershipPort],
})
export class OfferModule {}
