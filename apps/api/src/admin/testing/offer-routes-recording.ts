import { Module, type Provider, type Type } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { CountriesModule } from 'src/countries/countries.module';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { InvolveService } from 'src/involve/involve.service';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import {
  InvolveShop,
  InvolveShopSchema,
} from 'src/involve-xtra/schemas/involve-shop.schema';
import { MediaModule } from 'src/media/media.module';
import {
  ALL_BRAND_BANNER_COLLECTION,
  ALL_BRAND_BANNER_MODEL,
  Banner,
  BannerSchema,
} from 'src/offer/schemas/banner.schema';
import { Category, CategorySchema } from 'src/offer/schemas/category.schema';
import {
  LandingRailConfig,
  LandingRailConfigSchema,
} from 'src/offer/schemas/landing-rail-config.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  SPECIFIC_PAGE_BANNER_COLLECTION,
  SPECIFIC_PAGE_BANNER_MODEL,
  SpecificPageBannerSchema,
} from 'src/offer/schemas/specific-page-banner.schema';
import {
  TopBrandConfig,
  TopBrandConfigSchema,
} from 'src/offer/schemas/top-brand-config.schema';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { CategoryIntegrityModule } from 'src/policy/category-integrity.module';
import { PROGRAMME_RULES_PORT_PROVIDER } from 'src/programme-rules/programme-rules.mongo.adapter';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { ProgrammeRulesService } from 'src/programme-rules/programme-rules.service';
import {
  ProgrammeRulesRecord,
  ProgrammeRulesRecordSchema,
} from 'src/programme-rules/schemas/programme-rules-record.schema';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from 'src/user/schemas/user-my-cashback.schema';
import { UserService } from 'src/user/user.service';
import { JobService } from 'src/withdraw/cronjob/job.service';
import {
  BrandTermsVersion,
  BrandTermsVersionSchema,
} from 'src/withdraw/schemas/brand-terms-version.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';
import {
  GoGoPassBenefitRedemption,
  GoGoPassBenefitRedemptionSchema,
} from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';
import {
  WithdrawFeeCoupon,
  WithdrawFeeCouponSchema,
} from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import {
  WithdrawFeeCouponRedemption,
  WithdrawFeeCouponRedemptionSchema,
} from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import {
  WithdrawMethod,
  WithdrawMethodSchema,
} from 'src/withdraw/schemas/withdrawMethod.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import { AdminActivityModule } from '../activity/admin-activity.module';
import { AdminInviteService } from '../admin-invite.service';
import { AdminController } from '../admin.controller';
import { ADMIN_BANNERS_PORT_PROVIDER } from '../admin-banners.mongo.adapter';
import { ADMIN_CATEGORY_PORT_PROVIDER } from '../admin-category.mongo.adapter';
import { ADMIN_CONVERSION_PORT_PROVIDER } from '../admin-conversion.mongo.adapter';
import { ADMIN_CURATED_LISTS_PORT_PROVIDER } from '../admin-curated-lists.mongo.adapter';
import { ADMIN_DEEP_LINK_LIST_PORT_PROVIDER } from '../admin-deep-link-list.mongo.adapter';
import { ADMIN_MONEY_PORT_PROVIDER } from '../admin-money.mongo.adapter';
import { ADMIN_MYCASHBACK_USERS_PORT_PROVIDER } from '../admin-mycashback-users.mongo.adapter';
import { ADMIN_OFFER_REVIEW_PORT_PROVIDER } from '../admin-offer-review.mongo.adapter';
import { ADMIN_OFFER_SAVE_PORT_PROVIDER } from '../admin-offer-save.mongo.adapter';
import { ADMIN_TOP_BRANDS_PORT_PROVIDER } from '../admin-top-brands.mongo.adapter';
import { ADMIN_WITHDRAW_PORT_PROVIDER } from '../admin-withdraw.mongo.adapter';
import { ADMIN_ACCOUNTS_PORT_PROVIDER } from '../user-admin/admin-accounts.mongo.adapter';
import { AdminService } from '../admin.service';
import { ClosedBetaInviteService } from '../closed-beta-invite.service';
import { AdminMyCashbackClaimService } from '../mycashback-claim/admin-mycashback-claim.service';
import { AdminRoleModule } from '../roles/admin-role.module';
import { RolesGuard } from '../roles.guard';
import { AdminScopeModule } from '../scope/admin-scope.module';
import { AdminSessionService } from '../session/admin-session.service';
import { UserAdminService } from '../user-admin/user-admin-service';
import {
  UserAdmin,
  UserAdminSchema,
} from '../user-admin/schemas/user-admin.schema';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';

/**
 * #6402 Part 36: the root admin controller, booted for the recordings of its
 * offer routes. `AdminModule` imports the rest of the app (the Point ledger,
 * Involve, users, email), so these specs build the controller and the real
 * `AdminService` here, with the modules the offer routes run through: the
 * admin scope, roles and audit log, the category integrity switch, the
 * country registry and the programme rules gate.
 *
 * Every other service the controller or `AdminService` injects is a stand-in
 * that refuses any call by name: no offer route reaches them, and a step that
 * did would record the refusal (a 500 naming the service), not pass quietly.
 * Test-only: no production file imports this.
 */
const LIFECYCLE = new Set([
  'onModuleInit',
  'onApplicationBootstrap',
  'onModuleDestroy',
  'beforeApplicationShutdown',
  'onApplicationShutdown',
  'then',
  'constructor',
  'toJSON',
]);

function refusingStandIn(name: string): object {
  return new Proxy(
    {},
    {
      get(_target, key) {
        if (typeof key !== 'string' || LIFECYCLE.has(key)) return undefined;
        return () => {
          throw new Error(
            `${name}.${key} is a stand-in in this recorded spec: no offer route calls it`,
          );
        };
      },
    },
  );
}

const refusing = (token: Type<unknown>, name: string): Provider => ({
  provide: token,
  useValue: refusingStandIn(name),
});

@Module({
  imports: [
    // #6402 Part 15: the admin auth guard's port, global as AppModule has it.
    AdminGuardAccountsModule,
    AdminScopeModule,
    AdminActivityModule,
    AdminRoleModule,
    CategoryIntegrityModule,
    CountriesModule,
    MediaModule,
    MongooseModule.forFeature([
      { name: UserAdmin.name, schema: UserAdminSchema },
      { name: Withdraw.name, schema: WithdrawSchema },
      { name: WithdrawFeeCoupon.name, schema: WithdrawFeeCouponSchema },
      {
        name: WithdrawFeeCouponRedemption.name,
        schema: WithdrawFeeCouponRedemptionSchema,
      },
      {
        name: GoGoPassBenefitRedemption.name,
        schema: GoGoPassBenefitRedemptionSchema,
      },
      { name: User.name, schema: UserSchema },
      { name: FeeRate.name, schema: FeeRateSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: Brand.name, schema: BrandSchema },
      { name: Category.name, schema: CategorySchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: UserMyCashback.name, schema: UserMyCashbackSchema },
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
      { name: BrandTermsVersion.name, schema: BrandTermsVersionSchema },
      { name: InvolveShop.name, schema: InvolveShopSchema },
      { name: ProgrammeRulesRecord.name, schema: ProgrammeRulesRecordSchema },
    ]),
  ],
  controllers: [AdminController],
  providers: [
    AdminService,
    ADMIN_BANNERS_PORT_PROVIDER,
    ADMIN_CATEGORY_PORT_PROVIDER,
    ADMIN_CONVERSION_PORT_PROVIDER,
    ADMIN_CURATED_LISTS_PORT_PROVIDER,
    ADMIN_DEEP_LINK_LIST_PORT_PROVIDER,
    ADMIN_MONEY_PORT_PROVIDER,
    ADMIN_MYCASHBACK_USERS_PORT_PROVIDER,
    ADMIN_OFFER_REVIEW_PORT_PROVIDER,
    ADMIN_OFFER_SAVE_PORT_PROVIDER,
    ADMIN_TOP_BRANDS_PORT_PROVIDER,
    ADMIN_WITHDRAW_PORT_PROVIDER,
    // #6402 Part 19: AdminService takes the accounts port and the
    // transaction runner, as AdminModule provides them.
    ADMIN_ACCOUNTS_PORT_PROVIDER,
    TRANSACTION_PORT_PROVIDER,
    RolesGuard,
    ProgrammeRulesService,
    PROGRAMME_RULES_PORT_PROVIDER,
    refusing(OpsAlertService, 'OpsAlertService'),
    refusing(UserAdminService, 'UserAdminService'),
    refusing(AdminInviteService, 'AdminInviteService'),
    refusing(ClosedBetaInviteService, 'ClosedBetaInviteService'),
    refusing(AdminSessionService, 'AdminSessionService'),
    refusing(AdminMyCashbackClaimService, 'AdminMyCashbackClaimService'),
    refusing(InvolveService, 'InvolveService'),
    refusing(ConversionIngestService, 'ConversionIngestService'),
    refusing(UserService, 'UserService'),
    refusing(JobService, 'JobService'),
  ],
})
export class AdminOfferRoutesRecordedModule {}
