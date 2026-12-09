import { Test, TestingModule } from '@nestjs/testing';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createConnection, Types } from 'mongoose';
import {
  mongoSessionOf,
  mongoTokenFor,
  TRANSACTION_PORT_PROVIDER,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  ADMIN_V2_DASHBOARD_UNSENT_WITHDRAW_STATUSES,
  ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_MESSAGE,
  ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_REQUIRED_CODE,
  ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_REQUIRED_MESSAGE,
  SEEDED_COUNTRY_CODES,
} from '@gogocash/contracts';
import { HQ_ACCESS, SEA_ADMIN_REGION } from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { WITHDRAW_KNOWN_STATUSES } from 'src/withdraw/withdraw-status';
import {
  conversionCapTimeExpression,
  resolveMaxCapEnforceFrom,
} from 'src/withdraw/withdraw-conversion-cap';
import { SYNTHETIC_PAYOUT_OFFER_NAMES } from 'src/withdraw/synthetic-payout-conversion';
import { buildConversionPayoutStages } from 'src/withdraw/conversion-payout-stages';
import {
  PAYOUT_PARITY_CASES,
  PAYOUT_PARITY_FEE,
  payoutNewOf,
} from 'src/test-support/payout-new-evaluator';
import { AdminController } from './admin.controller';
import { ADMIN_BANNERS_PORT_PROVIDER } from './admin-banners.mongo.adapter';
import { ADMIN_CONVERSION_PORT_PROVIDER } from './admin-conversion.mongo.adapter';
import { ADMIN_CURATED_LISTS_PORT_PROVIDER } from './admin-curated-lists.mongo.adapter';
import { ADMIN_DEEP_LINK_LIST_PORT_PROVIDER } from './admin-deep-link-list.mongo.adapter';
import { ADMIN_MONEY_PORT_PROVIDER } from './admin-money.mongo.adapter';
import { ADMIN_MYCASHBACK_USERS_PORT_PROVIDER } from './admin-mycashback-users.mongo.adapter';
import {
  ADMIN_OFFER_REVIEW_PORT_PROVIDER,
  MongoAdminOfferReviewAdapter,
} from './admin-offer-review.mongo.adapter';
import { ADMIN_TOP_BRANDS_PORT_PROVIDER } from './admin-top-brands.mongo.adapter';
import { ADMIN_OFFER_SAVE_PORT_PROVIDER } from './admin-offer-save.mongo.adapter';
import { ADMIN_CATEGORY_PORT_PROVIDER } from './admin-category.mongo.adapter';
import { ADMIN_WITHDRAW_PORT_PROVIDER } from './admin-withdraw.mongo.adapter';
import { ADMIN_ACCOUNTS_PORT_PROVIDER } from './user-admin/admin-accounts.mongo.adapter';
import { AdminService } from './admin.service';
import { FakeTopBrandStore } from './testing/fake-admin-top-brands-models';
import { ROLE_GRANT_FORBIDDEN_MESSAGE } from './admin-role-grant';
import { SELF_APPROVAL_FORBIDDEN_MESSAGE } from './two-person-approval';
import { UserAdmin } from './user-admin/schemas/user-admin.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { WithdrawFeeCoupon } from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import { WithdrawFeeCouponRedemption } from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import { GoGoPassBenefitRedemption } from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';
import { MERGED_ACCOUNT_REFUSED_MESSAGE } from 'src/user/merged-account-lock';
import { User } from 'src/user/schemas/user.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { Brand } from 'src/brand/schemas/brand.schema';
import { Category } from 'src/offer/schemas/category.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { Banner } from 'src/offer/schemas/banner.schema';
import { SPECIFIC_PAGE_BANNER_MODEL } from 'src/offer/schemas/specific-page-banner.schema';
import { TopBrandConfig } from 'src/offer/schemas/top-brand-config.schema';
import { LandingRailConfig } from 'src/offer/schemas/landing-rail-config.schema';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { StoredMediaService } from 'src/media/stored-media.service';
import { MEDIA_FOLDER } from 'src/media/media-folders.config';
import { InvolveService } from 'src/involve/involve.service';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { UserService } from 'src/user/user.service';
import { JobService } from 'src/withdraw/cronjob/job.service';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { PolicyMediaCleanupService } from 'src/policy/policy-media-cleanup.service';
import { PolicyMediaWriteService } from 'src/policy/policy-media-write.service';
import { PolicyMediaAssetRegistryService } from 'src/policy/policy-media-asset-registry.service';
import { AdminActivityService } from './activity/admin-activity.service';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { CountriesService } from 'src/countries/countries.service';
import { NotificationService } from 'src/notification/notification.service';
import { WITHDRAW_MCB_HALF_INCOMPLETE } from 'src/withdraw/withdraw-dual-payout';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';
import { BrandTermsVersion } from 'src/withdraw/schemas/brand-terms-version.schema';
import { ProgrammeRulesService } from 'src/programme-rules/programme-rules.service';
import { InvolveShop } from 'src/involve-xtra/schemas/involve-shop.schema';
import {
  programmeRulesConflict,
  programmeRulesGoLiveBlock,
} from 'src/programme-rules/programme-rules.policy';

/** A chainable Mongoose query stub whose terminal `.exec()` resolves to `value`. */
function makeQuery<T>(value: T) {
  const query: Record<string, jest.Mock> & {
    then?: (
      onfulfilled?: ((value: T) => unknown) | null,
      onrejected?: ((reason: unknown) => unknown) | null,
    ) => Promise<unknown>;
  } = {};
  for (const method of [
    'find',
    'findById',
    'findOne',
    'findByIdAndUpdate',
    'findOneAndUpdate',
    'skip',
    'limit',
    'select',
    'sort',
    'populate',
    'session',
    'read',
  ]) {
    query[method] = jest.fn().mockReturnValue(query);
  }
  query.exec = jest.fn().mockResolvedValue(value);
  // lean() stays chainable (e.g. .lean().exec()) and thenable so
  // `await model.findOne().lean()` resolves to the document.
  query.lean = jest.fn().mockReturnValue(query);
  query.then = (onfulfilled, onrejected) =>
    Promise.resolve(value).then(onfulfilled, onrejected);
  return query;
}

/**
 * Review round 3, finding L1 (mutant R3-06): the program read as Mongo
 * answers it. A `.select('a b')` gets only the fields it names (and
 * `_id`), so a check that reads the program without `currency` sees a
 * blank currency, as it would in production. Any other select (an
 * exclusion, an object) and no select get the whole document. #5525: at
 * module level, so the member-rate reads (`source`, P12 and P13) use it too.
 */
const readAsMongo = (doc: Record<string, unknown>) => () => {
  let named: string[] | null = null;
  const answer = () =>
    named === null
      ? doc
      : Object.fromEntries(
          Object.entries(doc).filter(
            ([key]) => key === '_id' || named!.includes(key),
          ),
        );
  const query: Record<string, unknown> = {};
  for (const method of ['session', 'read', 'lean', 'sort']) {
    query[method] = jest.fn(() => query);
  }
  query.select = jest.fn((spec: unknown) => {
    const fields =
      typeof spec === 'string' ? spec.split(/\s+/).filter(Boolean) : [];
    named =
      fields.length > 0 && fields.every((field) => !field.startsWith('-'))
        ? fields
        : null;
    return query;
  });
  query.exec = jest.fn(() => Promise.resolve(answer()));
  query.then = (
    onfulfilled?: (value: unknown) => unknown,
    onrejected?: (reason: unknown) => unknown,
  ) => Promise.resolve(answer()).then(onfulfilled, onrejected);
  return query;
};

/**
 * #4809: a MyCashback companion read as Mongo answers it, for
 * `withdrawModel.find.mockImplementationOnce`. It keeps the halves of the
 * parents in `parent_withdraw_id.$in`, in stored order. With
 * `mycashback_voided_at: null` (Mongo matches it on null and on a missing
 * field) a voided half is left out; without it every half comes back. Any
 * other key or void value throws, so a changed filter cannot pass unnoticed.
 */
function companionRead(halves: Record<string, unknown>[]) {
  const routed = new Set(['parent_withdraw_id', 'mycashback_voided_at']);
  return (filter: Record<string, any>) => {
    const extra = Object.keys(filter).filter((key) => !routed.has(key));
    if (extra.length > 0) {
      throw new Error(`unrouted companion filter: ${extra.join(',')}`);
    }
    const voidClause = 'mycashback_voided_at' in filter;
    if (voidClause && filter.mycashback_voided_at !== null) {
      throw new Error('unrouted void clause');
    }
    const parents = ((filter.parent_withdraw_id?.$in ?? []) as unknown[]).map(
      (id) => String(id),
    );
    return makeQuery(
      halves.filter(
        (half) =>
          parents.includes(String(half.parent_withdraw_id)) &&
          (!voidClause || half.mycashback_voided_at == null),
      ),
    );
  };
}

/**
 * #3129: a query over real Mongoose offer documents. Without `.lean()` it
 * resolves hydrated documents, as `find().exec()` does at runtime (their
 * fields are prototype getters, not own properties); after `.lean()` it
 * resolves the raw stored rows, as Mongo returns them.
 */
function makeOfferDocumentQuery(rows: Record<string, unknown>[]) {
  const OfferDocumentModel = createConnection().model(Offer.name, OfferSchema);
  const documents = rows.map((row) => OfferDocumentModel.hydrate(row));
  const query = makeQuery(documents);
  query.lean = jest.fn().mockReturnValue(makeQuery(rows));
  return query;
}

/**
 * #6402 Part 28: a stand-in session whose transaction is open, as the durable
 * media write's run hands its owner commit one (the category commit bridges
 * it to a token with `mongoTokenFor`). The open transaction is a property
 * that is not enumerable, so the session still equals the stand-in session
 * the specs expect wherever the adapter hands it on.
 */
function withOpenTransaction<T extends object>(session: T): T {
  if (!(session as { transaction?: unknown }).transaction) {
    Object.defineProperty(session, 'transaction', {
      value: { isActive: true },
      enumerable: false,
    });
  }
  return session;
}

/**
 * #6402 Part 43: a run token for a stand-in session, as `mongoTokenFor`
 * makes one for a session whose transaction is open.
 */
function standInToken(session: object): TransactionToken {
  return mongoTokenFor(withOpenTransaction(session) as never);
}

/** Matches a run token whose session (`mongoSessionOf`) matches `session`. */
function tokenOf(session: unknown) {
  return {
    asymmetricMatch: (actual: unknown) => {
      try {
        return expect
          .objectContaining(session as object)
          .asymmetricMatch(mongoSessionOf(actual as TransactionToken));
      } catch {
        return false;
      }
    },
    toAsymmetricMatcher: () => 'a run token of the stand-in session',
  };
}

describe('AdminService', () => {
  let service: AdminService;
  // The live regions an invite or edit names a region against (#5650).
  let adminScope: { listRegions: jest.Mock };

  // Model + injected-service mocks, recreated per test for isolation.
  let userAdminModel: any;
  let withdrawModel: any;
  let withdrawFeeCouponModel: any;
  let withdrawFeeCouponRedemptionModel: any;
  let goGoPassBenefitRedemptionModel: any;
  let userModel: any;
  let feeRateModel: any;
  let involveShopModel: { find: jest.Mock };
  let offerModel: any;
  let brandModel: any;
  let categoryModel: any;
  let conversionModel: any;
  let userMyCashbackModel: any;
  let bannerModel: any;
  let allBrandBannerModel: any;
  let specificPageBannerModel: any;
  let topBrandConfigModel: any;
  let landingRailConfigModel: any;
  let deeplinkModel: any;
  let storedMediaService: {
    upload: jest.Mock;
    replace: jest.Mock;
    deleteStored: jest.Mock;
    getReadableStream: jest.Mock;
  };
  let involveService: { getConversionAll: jest.Mock };
  let userService: { getBalanceMyCashback: jest.Mock };
  let jobService: { syncConversionByConversionId: jest.Mock };
  let categoryIntegrity: {
    withNormalWrite: jest.Mock;
    assertPolicyCategoryAssignmentReady: jest.Mock;
    withPolicyCategoryAssignment: jest.Mock;
    createLegacyCategory: jest.Mock;
    updateLegacyCategoryMetadata: jest.Mock;
    reserveLegacyCategoryRenameInSession: jest.Mock;
    withIntegrityMutation: jest.Mock;
    policyCategoryAssignmentInSession: jest.Mock;
    withIntegrityMutationWithTx: jest.Mock;
    withPolicyCategoryAssignmentWithTx: jest.Mock;
    policyCategoryAssignment: jest.Mock;
  };
  let policyMediaCleanup: {
    journalLegacyReplacements: jest.Mock;
    journalUncertainUploads: jest.Mock;
    processRequest: jest.Mock;
  };
  let policyMediaWrite: { execute: jest.Mock; executeWithTx: jest.Mock };
  let policyMediaRegistry: {
    touchAttachInSession: jest.Mock;
    touchAttach: jest.Mock;
  };
  let adminActivity: {
    append: jest.Mock;
    appendRequired: jest.Mock;
    appendRequiredInTx: jest.Mock;
    list: jest.Mock;
  };
  /** #3130 slice D: the go-live gate; resolves (allowed) unless a test refuses. */
  let programmeRules: { assertGoLiveAllowed: jest.Mock };
  let analytics: { capture: jest.Mock };
  let notifications: { dispatch: jest.Mock };
  let withdrawMethodModel: any;
  // #3106: the brand-terms history the fee and brand saves append to.
  let brandTermsVersionModel: {
    create: jest.Mock;
    find: jest.Mock;
    countDocuments: jest.Mock;
  };
  let connection: {
    startSession: jest.Mock;
    collection: jest.Mock;
  };
  let session: {
    withTransaction: jest.Mock;
    endSession: jest.Mock;
  };

  beforeEach(async () => {
    userAdminModel = {
      find: jest.fn(),
      findById: jest.fn(),
      findByIdAndUpdate: jest.fn(),
      findOneAndUpdate: jest.fn(),
      findOneAndDelete: jest.fn(),
      countDocuments: jest.fn(),
    };
    withdrawModel = {
      find: jest.fn().mockReturnValue(makeQuery([])),
      findById: jest.fn().mockReturnValue(
        makeQuery({
          status: 'pending',
          method: 'bank_transfer',
          user_id: new Types.ObjectId(),
          slip_file: 'stored-evidence',
        }),
      ),
      findByIdAndUpdate: jest.fn(),
      findOneAndUpdate: jest.fn(),
      updateMany: jest
        .fn()
        .mockReturnValue(
          makeQuery({ acknowledged: true, matchedCount: 0, modifiedCount: 0 }),
        ),
      countDocuments: jest.fn(),
      // Search resolves username/email to ids, and scopes that lookup to the
      // users who actually have withdrawals — see `getWithdrawAll`.
      distinct: jest.fn().mockResolvedValue([]),
    };
    withdrawFeeCouponModel = {
      updateOne: jest
        .fn()
        .mockReturnValue(
          makeQuery({ acknowledged: true, matchedCount: 1, modifiedCount: 1 }),
        ),
    };
    withdrawFeeCouponRedemptionModel = {
      findOne: jest.fn().mockReturnValue(makeQuery(null)),
      findOneAndDelete: jest.fn().mockReturnValue(makeQuery(null)),
      deleteOne: jest.fn().mockReturnValue(makeQuery({ deletedCount: 1 })),
    };
    goGoPassBenefitRedemptionModel = {
      findOneAndDelete: jest.fn().mockReturnValue(makeQuery(null)),
    };
    programmeRules = {
      assertGoLiveAllowed: jest.fn().mockResolvedValue(undefined),
    };
    adminActivity = {
      append: jest.fn().mockResolvedValue(undefined),
      appendRequired: jest.fn().mockResolvedValue(undefined),
      // #6402 / #6407: token calls forward to appendRequired with the run's session.
      appendRequiredInTx: jest.fn((entry, tx) =>
        adminActivity.appendRequired(
          entry,
          tx ? mongoSessionOf(tx) : undefined,
        ),
      ),
      list: jest
        .fn()
        .mockResolvedValue({ data: [], total: 0, page: 1, limit: 10 }),
    };
    analytics = {
      capture: jest.fn().mockResolvedValue(undefined),
    };
    notifications = {
      dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
    };
    brandTermsVersionModel = {
      create: jest.fn().mockResolvedValue([]),
      find: jest.fn(() => makeQuery([])),
      countDocuments: jest.fn(() => makeQuery(0)),
    };
    withdrawMethodModel = {
      // A returned transfer flags the member's saved methods for that account
      // (#3113); no saved method unless a test arranges one.
      find: jest.fn().mockReturnValue(makeQuery([])),
      updateMany: jest
        .fn()
        .mockReturnValue(
          makeQuery({ acknowledged: true, matchedCount: 1, modifiedCount: 1 }),
        ),
    };
    session = {
      withTransaction: jest.fn(async (work: () => Promise<void>) => work()),
      endSession: jest.fn().mockResolvedValue(undefined),
    };
    connection = {
      startSession: jest.fn().mockResolvedValue(session),
      collection: jest.fn().mockReturnValue({
        findOneAndUpdate: jest.fn().mockResolvedValue({
          _id: 'superadmin-roster',
          sequence: 1,
        }),
      }),
    };
    userModel = {
      findById: jest.fn().mockReturnValue(makeQuery({ market: 'TH' })),
      find: jest.fn().mockReturnValue(makeQuery([])),
      findOne: jest.fn(),
      findOneAndUpdate: jest.fn(),
      findByIdAndUpdate: jest.fn(),
      // A returned transfer bumps the member's withdraw lock (#3113).
      updateOne: jest
        .fn()
        .mockReturnValue(makeQuery({ acknowledged: true, modifiedCount: 1 })),
    };
    feeRateModel = jest.fn() as any;
    feeRateModel.find = jest.fn();
    feeRateModel.findOne = jest.fn();
    feeRateModel.findOneAndUpdate = jest.fn();
    involveShopModel = { find: jest.fn().mockReturnValue(makeQuery([])) };
    offerModel = {
      find: jest.fn(),
      findById: jest.fn(),
      findByIdAndUpdate: jest.fn(),
      updateMany: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({ acknowledged: true }),
      }),
    };
    brandModel = {
      find: jest.fn(),
    };
    categoryModel = {
      create: jest.fn(),
      findById: jest.fn(),
      findOne: jest.fn().mockReturnValue(
        makeQuery({
          _id: new Types.ObjectId('507f1f77bcf86cd799439011'),
          lifecycle_status: 'active',
          revision: 1,
        }),
      ),
      findByIdAndUpdate: jest.fn(),
      findOneAndUpdate: jest.fn().mockReturnValue(
        makeQuery({
          _id: new Types.ObjectId('507f1f77bcf86cd799439011'),
          lifecycle_status: 'active',
          revision: 2,
        }),
      ),
    };
    conversionModel = {
      find: jest.fn(),
      findOne: jest.fn().mockReturnValue(makeQuery(null)),
      countDocuments: jest.fn(),
      aggregate: jest.fn(),
    };
    userMyCashbackModel = {};
    bannerModel = {
      findOne: jest.fn(),
      findOneAndUpdate: jest.fn(),
      updateOne: jest.fn(),
    };
    allBrandBannerModel = {
      findOne: jest.fn(),
      findOneAndUpdate: jest.fn(),
    };
    specificPageBannerModel = {
      findOne: jest.fn(),
      findOneAndUpdate: jest.fn(),
    };
    topBrandConfigModel = {
      updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
      findOne: jest.fn().mockReturnValue(makeQuery(null)),
      findOneAndUpdate: jest.fn().mockReturnValue(makeQuery(null)),
    };
    landingRailConfigModel = {
      find: jest.fn().mockReturnValue(makeQuery([])),
      findOne: jest.fn().mockReturnValue(makeQuery(null)),
      updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
      deleteMany: jest.fn().mockReturnValue(makeQuery({ deletedCount: 0 })),
    };
    deeplinkModel = { aggregate: jest.fn() };
    storedMediaService = {
      upload: jest
        .fn()
        .mockResolvedValue(
          'https://storage.googleapis.com/gogocash-catalog-staging/withdraw-slips/slip.png',
        ),
      replace: jest
        .fn()
        .mockResolvedValue(
          'https://storage.googleapis.com/gogocash-catalog-staging/banner-home/new.png',
        ),
      deleteStored: jest.fn().mockResolvedValue(undefined),
      getReadableStream: jest.fn(),
    };
    involveService = { getConversionAll: jest.fn() };
    userService = { getBalanceMyCashback: jest.fn() };
    jobService = { syncConversionByConversionId: jest.fn() };
    categoryIntegrity = {
      withNormalWrite: jest.fn(({ enforced }) => enforced()),
      assertPolicyCategoryAssignmentReady: jest
        .fn()
        .mockResolvedValue(undefined),
      withPolicyCategoryAssignment: jest.fn(
        (policyCategoryId, rawCategory, writer) =>
          writer(
            {
              ...(String(policyCategoryId ?? '').trim()
                ? { policy_category_id: String(policyCategoryId).trim() }
                : {}),
              categories_normalized:
                String(rawCategory ?? '')
                  .trim()
                  .toLowerCase() || null,
            },
            undefined,
          ),
      ),
      createLegacyCategory: jest.fn(async (name) => ({
        _id: 'cat-1',
        name,
        image: '',
      })),
      updateLegacyCategoryMetadata: jest.fn(async (id, update) => ({
        _id: id,
        ...update,
      })),
      reserveLegacyCategoryRenameInSession: jest.fn(
        async (_id, name, _session) => ({
          name,
          name_normalized: String(name).trim().toLowerCase(),
        }),
      ),
      withIntegrityMutation: jest.fn((writer) =>
        writer({ id: 'integrity-session' }),
      ),
      policyCategoryAssignmentInSession: jest.fn(
        async (policyCategoryId, rawCategory) =>
          categoryIntegrity.withPolicyCategoryAssignment(
            policyCategoryId,
            rawCategory,
            (assignment) => assignment,
          ),
      ),
      // #6402 Part 43: the offer save speaks the token forms. Each one runs
      // through its session form above and hands on a run token whose session
      // is the stand-in session that form hands over, so the specs'
      // overrides and expectations of the session forms stay as they were.
      withIntegrityMutationWithTx: jest.fn((fn) =>
        categoryIntegrity.withIntegrityMutation((session: object) =>
          fn(standInToken(session)),
        ),
      ),
      withPolicyCategoryAssignmentWithTx: jest.fn(
        (policyCategoryId, rawCategory, writer) =>
          categoryIntegrity.withPolicyCategoryAssignment(
            policyCategoryId,
            typeof rawCategory === 'function'
              ? (session: object) => rawCategory(standInToken(session))
              : rawCategory,
            (assignment: unknown, session?: object) =>
              writer(
                assignment,
                session === undefined ? undefined : standInToken(session),
              ),
          ),
      ),
      policyCategoryAssignment: jest.fn((policyCategoryId, rawCategory, tx) =>
        categoryIntegrity.policyCategoryAssignmentInSession(
          policyCategoryId,
          rawCategory,
          mongoSessionOf(tx),
        ),
      ),
    };
    policyMediaCleanup = {
      journalLegacyReplacements: jest.fn().mockResolvedValue([]),
      journalUncertainUploads: jest.fn().mockResolvedValue([]),
      processRequest: jest.fn().mockResolvedValue({ deleted: 0, pending: 0 }),
    };
    policyMediaRegistry = {
      touchAttachInSession: jest.fn().mockResolvedValue({ tracked: false }),
      // #6402 Part 43: the token form runs through the session form.
      touchAttach: jest.fn((url, tx) =>
        policyMediaRegistry.touchAttachInSession(url, mongoSessionOf(tx)),
      ),
    };
    policyMediaWrite = {
      execute: jest.fn(async (input) => {
        const assets: Record<string, any> = {};
        for (const upload of input.uploads) {
          const url = await storedMediaService.upload(
            upload.file,
            upload.folder,
          );
          assets[upload.role] = { url };
        }
        return categoryIntegrity.withIntegrityMutation((session) =>
          input.commit(assets, withOpenTransaction(session)),
        );
      }),
      // #6402 Part 43: the token form runs through the session form, its
      // owner commit handed the run token of the stand-in session.
      executeWithTx: jest.fn((input) =>
        policyMediaWrite.execute({
          ...input,
          commit: (assets: unknown, session: object) =>
            input.commit(assets, standInToken(session)),
        }),
      ),
    };

    adminScope = {
      listRegions: jest
        .fn()
        .mockResolvedValue([
          SEA_ADMIN_REGION,
          { slug: 'mekong', label: 'Mekong', countryCodes: ['VN', 'LA'] },
        ]),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        AdminService,
        // #6402 Part 27: the real banners adapter over the model stand-ins
        // below, so the banner specs keep their stand-ins and expectations.
        ADMIN_BANNERS_PORT_PROVIDER,
        // #6402 Part 27b: the real curated-lists adapter over the rail and
        // offer model stand-ins below, so the rail specs keep theirs.
        ADMIN_CURATED_LISTS_PORT_PROVIDER,
        // #6402 Part 42: the real offer review adapter over the offer, Fee
        // Structure, Xtra shop and terms history stand-ins below, so the
        // offer review specs keep their stand-ins and expectations.
        ADMIN_OFFER_REVIEW_PORT_PROVIDER,
        // #6402 Part 27c: the real Top brands adapter over the Top brand
        // config, offer and brand model stand-ins below, so the Top brands
        // specs keep their stand-ins and expectations.
        ADMIN_TOP_BRANDS_PORT_PROVIDER,
        // #6402 Part 43: the real offer save adapter over the offer and
        // terms history model stand-ins below, so the offer save specs keep
        // their stand-ins and expectations.
        ADMIN_OFFER_SAVE_PORT_PROVIDER,
        // #6402 Part 28: the real category adapter over the category model
        // stand-in below, so the category specs keep their stand-in and
        // expectations.
        ADMIN_CATEGORY_PORT_PROVIDER,
        // #6402 Part 31: the real deep-link list adapter over the deeplink
        // model stand-in below, so the deep-link list specs keep their
        // stand-in and expectations.
        ADMIN_DEEP_LINK_LIST_PORT_PROVIDER,
        // #6402 Part 12: the real MyCashback-users adapter over the
        // UserMyCashback and User model stand-ins below, so the MyCashback
        // user specs keep their stand-ins and expectations.
        ADMIN_MYCASHBACK_USERS_PORT_PROVIDER,
        // #6402 Part 19: the real accounts adapter over the UserAdmin model
        // and connection stand-ins below, and the real transaction runner
        // over the session stand-in, so the roster specs keep their
        // stand-ins and expectations.
        ADMIN_ACCOUNTS_PORT_PROVIDER,
        ADMIN_CONVERSION_PORT_PROVIDER,
        ADMIN_MONEY_PORT_PROVIDER,
        ADMIN_WITHDRAW_PORT_PROVIDER,
        TRANSACTION_PORT_PROVIDER,
        { provide: AdminScopeService, useValue: adminScope },
        { provide: getModelToken(UserAdmin.name), useValue: userAdminModel },
        { provide: getModelToken(Withdraw.name), useValue: withdrawModel },
        {
          provide: getModelToken(WithdrawFeeCoupon.name),
          useValue: withdrawFeeCouponModel,
        },
        {
          provide: getModelToken(WithdrawFeeCouponRedemption.name),
          useValue: withdrawFeeCouponRedemptionModel,
        },
        {
          provide: getModelToken(GoGoPassBenefitRedemption.name),
          useValue: goGoPassBenefitRedemptionModel,
        },
        { provide: getModelToken(User.name), useValue: userModel },
        { provide: getModelToken(FeeRate.name), useValue: feeRateModel },
        {
          provide: getModelToken(InvolveShop.name),
          useValue: involveShopModel,
        },
        { provide: getModelToken(Offer.name), useValue: offerModel },
        { provide: getModelToken(Brand.name), useValue: brandModel },
        { provide: getModelToken(Category.name), useValue: categoryModel },
        { provide: getModelToken(Conversion.name), useValue: conversionModel },
        {
          provide: getModelToken(UserMyCashback.name),
          useValue: userMyCashbackModel,
        },
        { provide: getModelToken(Banner.name), useValue: bannerModel },
        {
          provide: getModelToken('AllBrandBanner'),
          useValue: allBrandBannerModel,
        },
        {
          provide: getModelToken(SPECIFIC_PAGE_BANNER_MODEL),
          useValue: specificPageBannerModel,
        },
        {
          provide: getModelToken(TopBrandConfig.name),
          useValue: topBrandConfigModel,
        },
        {
          provide: getModelToken(LandingRailConfig.name),
          useValue: landingRailConfigModel,
        },
        { provide: getModelToken(Deeplink.name), useValue: deeplinkModel },
        { provide: StoredMediaService, useValue: storedMediaService },
        { provide: InvolveService, useValue: involveService },
        // addManualConversion writes through this rather than the model, so
        // the stub is a jest.fn: any spec that calls it asserts on the call.
        {
          provide: ConversionIngestService,
          useValue: {
            upsertConversion: jest.fn(),
            resolveMerchantId: jest.fn(),
          },
        },
        { provide: UserService, useValue: userService },
        { provide: JobService, useValue: jobService },
        { provide: CategoryIntegrityService, useValue: categoryIntegrity },
        { provide: PolicyMediaCleanupService, useValue: policyMediaCleanup },
        { provide: PolicyMediaWriteService, useValue: policyMediaWrite },
        {
          provide: PolicyMediaAssetRegistryService,
          useValue: policyMediaRegistry,
        },
        { provide: AdminActivityService, useValue: adminActivity },
        { provide: ProgrammeRulesService, useValue: programmeRules },
        {
          provide: CountriesService,
          useValue: {
            assertRegistered: jest.fn(async (iso2: string) =>
              iso2.trim().toUpperCase(),
            ),
            list: jest.fn().mockResolvedValue({ countries: [] }),
            // The CMS accept gates read the live registry. These cases predate
            // that call and assume the seeded tenants, which is what
            // `requireAdminCmsMarket` defaulted to before the registry landed.
            listIso2Codes: jest.fn().mockResolvedValue(SEEDED_COUNTRY_CODES),
          },
        },
        { provide: AnalyticsService, useValue: analytics },
        { provide: NotificationService, useValue: notifications },
        {
          provide: getModelToken(WithdrawMethod.name),
          useValue: withdrawMethodModel,
        },
        {
          provide: getModelToken(BrandTermsVersion.name),
          useValue: brandTermsVersionModel,
        },
        { provide: getConnectionToken(), useValue: connection },
      ],
    }).compile();

    service = moduleRef.get<AdminService>(AdminService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('admin scaffold mutations > given request data > then they do not print payloads or ids to stdout', async () => {
    const logSpy = jest
      .spyOn(console, 'log')
      .mockImplementation(() => undefined);

    try {
      service.create({
        email: 'admin@example.com',
        password: 'secret',
      } as never);
      userAdminModel.findOneAndDelete.mockReturnValue(
        makeQuery({
          _id: new Types.ObjectId(),
          email: 'old-admin@gogocash.co',
          role: 'viewer',
        }),
      );
      userAdminModel.findById.mockReturnValue(
        makeQuery({
          _id: new Types.ObjectId(),
          email: 'old-admin@gogocash.co',
          role: 'viewer',
        }),
      );
      await service.remove(
        new Types.ObjectId().toHexString(),
        {
          id: 'root-1',
          label: 'Root Admin',
        },
        HQ_ACCESS,
      );

      expect(logSpy).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
    }
  });

  describe('findAll', () => {
    it('findAll > given a search term > then it builds a case-insensitive regex over username and email', async () => {
      userAdminModel.find.mockReturnValue(makeQuery([{ _id: 'a' }]));
      userAdminModel.countDocuments.mockReturnValue(makeQuery(1));

      await service.findAll(1, 10, 'alice', HQ_ACCESS);

      expect(userAdminModel.find).toHaveBeenCalledWith({
        $or: [
          { username: { $regex: 'alice', $options: 'i' } },
          { email: { $regex: 'alice', $options: 'i' } },
        ],
      });
    });

    it('findAll > given regex metacharacters > then search input is escaped literally', async () => {
      userAdminModel.find.mockReturnValue(makeQuery([{ _id: 'a' }]));
      userAdminModel.countDocuments.mockReturnValue(makeQuery(1));

      await service.findAll(1, 10, 'a.*', HQ_ACCESS);

      expect(userAdminModel.find).toHaveBeenCalledWith({
        $or: [
          { username: { $regex: 'a\\.\\*', $options: 'i' } },
          { email: { $regex: 'a\\.\\*', $options: 'i' } },
        ],
      });
    });

    // Pagination math (skip + totalPages) feeds admin table navigation; an off-by-one
    // here silently drops or duplicates rows across pages.
    it('findAll > given page 3 with limit 10 and 25 total > then skip is 20 and totalPages is 3', async () => {
      const findQuery = makeQuery([{ _id: 'x' }]);
      userAdminModel.find.mockReturnValue(findQuery);
      userAdminModel.countDocuments.mockReturnValue(makeQuery(25));

      const result = await service.findAll(3, 10, undefined, HQ_ACCESS);

      expect(findQuery.skip).toHaveBeenCalledWith(20);
      expect(findQuery.limit).toHaveBeenCalledWith(10);
      expect(result.pagination).toEqual({
        page: 3,
        limit: 10,
        total: 25,
        totalPages: 3,
      });
    });

    it('findAll > given no search term > then it queries with an empty filter', async () => {
      const findQuery = makeQuery([]);
      userAdminModel.find.mockReturnValue(findQuery);
      userAdminModel.countDocuments.mockReturnValue(makeQuery(0));

      await service.findAll(undefined, undefined, undefined, HQ_ACCESS);

      expect(userAdminModel.find).toHaveBeenCalledWith({});
      expect(findQuery.select).toHaveBeenCalledWith('-password');
    });
  });

  describe('getWithdrawAll', () => {
    // The admin withdraw table's Status/Method dropdowns must actually filter
    // the result set. Before #25 these params were dropped and every status
    // returned the full list, so the filter looked broken.
    it('getWithdrawAll > given status and method > then it filters the query by both (exact match)', async () => {
      const findQuery = makeQuery([]);
      withdrawModel.find.mockReturnValue(findQuery);
      withdrawModel.countDocuments.mockReturnValue(makeQuery(0));

      await service.getWithdrawAll(
        1,
        10,
        undefined,
        'approved',
        'bank_transfer',
        undefined,
        undefined,
        HQ_ACCESS,
      );

      expect(withdrawModel.find).toHaveBeenCalledWith({
        status: 'approved',
        method: 'bank_transfer',
        parent_withdraw_id: null,
      });
    });

    it('getWithdrawAll > given method=promptpay > then it filters bank_transfer rows with PromptPay bank_name (#3524)', async () => {
      const findQuery = makeQuery([]);
      withdrawModel.find.mockReturnValue(findQuery);
      withdrawModel.countDocuments.mockReturnValue(makeQuery(0));

      await service.getWithdrawAll(
        1,
        10,
        undefined,
        undefined,
        'promptpay',
        undefined,
        undefined,
        HQ_ACCESS,
      );

      expect(withdrawModel.find).toHaveBeenCalledWith({
        method: 'bank_transfer',
        bank_name: /^PromptPay/i,
        parent_withdraw_id: null,
      });
    });

    it('getWithdrawAll > given method=bank > then it filters bank_transfer rows excluding PromptPay (#3524)', async () => {
      const findQuery = makeQuery([]);
      withdrawModel.find.mockReturnValue(findQuery);
      withdrawModel.countDocuments.mockReturnValue(makeQuery(0));

      await service.getWithdrawAll(
        1,
        10,
        undefined,
        undefined,
        'bank',
        undefined,
        undefined,
        HQ_ACCESS,
      );

      expect(withdrawModel.find).toHaveBeenCalledWith({
        method: 'bank_transfer',
        bank_name: { $not: /^PromptPay/i },
        parent_withdraw_id: null,
      });
    });

    it('getWithdrawAll > given sort=oldest > then it sorts ascending by createdAt (#3524)', async () => {
      const findQuery = makeQuery([]);
      withdrawModel.find.mockReturnValue(findQuery);
      withdrawModel.countDocuments.mockReturnValue(makeQuery(0));

      await service.getWithdrawAll(
        1,
        10,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        HQ_ACCESS,
        'oldest',
      );

      expect(findQuery.sort).toHaveBeenCalledWith({ createdAt: 1 });
    });

    // A status filter and a free-text search should intersect (AND), not
    // replace each other — status pins the bucket, search narrows within it.
    // #3113: the return reason and evidence are `select: false` so no member
    // read can return them. The admin list is where the operator reads them,
    // so it opts in explicitly.
    it('getWithdrawAll > given a returned transfer > then the admin list opts in to the admin-only return fields', async () => {
      const findQuery = makeQuery([]);
      withdrawModel.find.mockReturnValue(findQuery);
      withdrawModel.countDocuments.mockReturnValue(makeQuery(0));

      await service.getWithdrawAll(
        1,
        10,
        undefined,
        'returned',
        undefined,
        undefined,
        undefined,
        HQ_ACCESS,
      );

      expect(findQuery.select).toHaveBeenCalledWith(
        '+return_reason +return_evidence_file',
      );
    });

    it('getWithdrawAll > given a status filter plus a search term > then both narrow the query', async () => {
      const findQuery = makeQuery([]);
      withdrawModel.find.mockReturnValue(findQuery);
      withdrawModel.countDocuments.mockReturnValue(makeQuery(0));

      await service.getWithdrawAll(
        1,
        10,
        'abc',
        'pending',
        undefined,
        undefined,
        undefined,
        HQ_ACCESS,
      );

      expect(withdrawModel.find).toHaveBeenCalledWith({
        status: 'pending',
        parent_withdraw_id: null,
        $or: [
          { method: { $regex: 'abc', $options: 'i' } },
          { status: { $regex: 'abc', $options: 'i' } },
          { address: { $regex: 'abc', $options: 'i' } },
          { bank_name: { $regex: 'abc', $options: 'i' } },
          { account_number: { $regex: 'abc', $options: 'i' } },
          { account_name: { $regex: 'abc', $options: 'i' } },
        ],
      });
    });

    // The operator table prints Bank Name / Account Number / Account Name on
    // every row and the search box has always claimed to match "bank" — but
    // only method/status/address were ever queried, so typing a bank name
    // returned nothing. These three live on the withdrawal itself: no join.
    describe('search covers the payout details shown on the row', () => {
      it.each(['bank_name', 'account_number', 'account_name'] as const)(
        'getWithdrawAll > given a search term > then %s is matched',
        async (field) => {
          withdrawModel.find.mockReturnValue(makeQuery([]));
          withdrawModel.countDocuments.mockReturnValue(makeQuery(0));

          await service.getWithdrawAll(
            1,
            10,
            'Kasikorn',
            undefined,
            undefined,
            undefined,
            undefined,
            HQ_ACCESS,
          );

          const query = withdrawModel.find.mock.calls[0][0] as {
            $or: Record<string, unknown>[];
          };
          expect(query.$or).toContainEqual({
            [field]: { $regex: 'Kasikorn', $options: 'i' },
          });
        },
      );
    });

    // The table prints the customer's username, email and id, so the search box
    // has to reach them — but they live on `users`, not on the withdrawal.
    describe('search reaches the customer behind the row', () => {
      const withdrawerA = new Types.ObjectId();
      const withdrawerB = new Types.ObjectId();

      function arrangeWithdrawers(matched: Types.ObjectId[]) {
        withdrawModel.find.mockReturnValue(makeQuery([]));
        withdrawModel.countDocuments.mockReturnValue(makeQuery(0));
        withdrawModel.distinct.mockResolvedValue([withdrawerA, withdrawerB]);
        userModel.find.mockReturnValue(
          makeQuery(matched.map((_id) => ({ _id }))),
        );
      }

      it('getWithdrawAll > given part of an email > then rows for that customer are matched', async () => {
        arrangeWithdrawers([withdrawerA]);

        await service.getWithdrawAll(
          1,
          10,
          'narongdad',
          undefined,
          undefined,
          undefined,
          undefined,
          HQ_ACCESS,
        );

        expect(userModel.find).toHaveBeenCalledWith(
          expect.objectContaining({
            $or: [
              { email: { $regex: 'narongdad', $options: 'i' } },
              { username: { $regex: 'narongdad', $options: 'i' } },
            ],
          }),
        );
        const query = withdrawModel.find.mock.calls[0][0] as {
          $or: Record<string, unknown>[];
        };
        expect(query.$or).toContainEqual({
          user_id: { $in: [withdrawerA] },
        });
      });

      // The whole point of the `distinct` hop: an unanchored regex must never
      // be turned loose on the full users collection. Only customers who
      // actually have a withdrawal in the current scope are ever examined.
      it('getWithdrawAll > given a search term > then only customers with withdrawals are scanned', async () => {
        arrangeWithdrawers([]);

        await service.getWithdrawAll(
          1,
          10,
          'a',
          undefined,
          undefined,
          undefined,
          undefined,
          HQ_ACCESS,
        );

        expect(withdrawModel.distinct).toHaveBeenCalledWith(
          'user_id',
          expect.objectContaining({ parent_withdraw_id: null }),
        );
        expect(userModel.find).toHaveBeenCalledWith(
          expect.objectContaining({
            _id: { $in: [withdrawerA, withdrawerB] },
          }),
        );
      });

      // The row prints the id and offers a copy button, so a pasted id is the
      // most precise search there is — matched exactly, not by regex.
      it('getWithdrawAll > given a full customer id > then it matches that customer exactly', async () => {
        arrangeWithdrawers([]);
        const id = new Types.ObjectId();

        await service.getWithdrawAll(
          1,
          10,
          id.toHexString(),
          undefined,
          undefined,
          undefined,
          undefined,
          HQ_ACCESS,
        );

        const query = withdrawModel.find.mock.calls[0][0] as {
          $or: Record<string, unknown>[];
        };
        const idClause = query.$or.find((clause) => 'user_id' in clause) as
          { user_id: Types.ObjectId } | undefined;
        expect(String(idClause?.user_id)).toBe(id.toHexString());
      });

      // No customer matched is not the same as "no filter": leaving the clause
      // out entirely would widen the search back to every row.
      it('getWithdrawAll > given a term no customer matches > then no user clause is added', async () => {
        arrangeWithdrawers([]);

        await service.getWithdrawAll(
          1,
          10,
          'zzzznobody',
          undefined,
          undefined,
          undefined,
          undefined,
          HQ_ACCESS,
        );

        const query = withdrawModel.find.mock.calls[0][0] as {
          $or: Record<string, unknown>[];
        };
        expect(query.$or.some((clause) => 'user_id' in clause)).toBe(false);
      });

      // A search-free listing must not pay for the join at all.
      it('getWithdrawAll > given no search term > then the customer lookup is skipped', async () => {
        arrangeWithdrawers([]);

        await service.getWithdrawAll(
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          HQ_ACCESS,
        );

        expect(withdrawModel.distinct).not.toHaveBeenCalled();
        expect(userModel.find).not.toHaveBeenCalled();
      });
    });

    it('getWithdrawAll > given no filters > then it lists only parent rows', async () => {
      const findQuery = makeQuery([]);
      withdrawModel.find.mockReturnValue(findQuery);
      withdrawModel.countDocuments.mockReturnValue(makeQuery(0));

      await service.getWithdrawAll(
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        HQ_ACCESS,
      );

      expect(withdrawModel.find).toHaveBeenCalledWith({
        parent_withdraw_id: null,
      });
    });

    // #5041: the withdrawal list sends each member's email and payout details
    // to the viewer tier. The route hands over `limit` and `page` as the
    // global ValidationPipe leaves them (`limit=abc` is NaN, `limit=` is 0)
    // and MongoDB reads a limit of 0 as no limit, so the page is held to
    // 1-100 rows inside the service.
    describe('row cap (#5041)', () => {
      const EMPTY_ASSIGNMENT = {
        scope: { kind: 'region' as const, regionIds: ['missing-region'] },
        countrySet: [] as const,
      };

      it.each([
        ['limit=0', 1, 0, { page: 1, limit: 10, skip: 0 }],
        ['limit=1000000', 1, 1_000_000, { page: 1, limit: 100, skip: 0 }],
        [
          'limit=abc (NaN after the pipe)',
          1,
          Number.NaN,
          { page: 1, limit: 10, skip: 0 },
        ],
        ['limit=-5', 1, -5, { page: 1, limit: 1, skip: 0 }],
        ['page=0', 0, 10, { page: 1, limit: 10, skip: 0 }],
        ['page=-1', -1, 10, { page: 1, limit: 10, skip: 0 }],
        [
          'page=abc (NaN after the pipe)',
          Number.NaN,
          10,
          { page: 1, limit: 10, skip: 0 },
        ],
      ])(
        'getWithdrawAll > given %s > then it reads at most 100 rows from a real page (#5041)',
        async (_label, page, limit, expected) => {
          const findQuery = makeQuery([]);
          withdrawModel.find.mockReturnValue(findQuery);
          withdrawModel.countDocuments.mockReturnValue(makeQuery(250));

          const result = await service.getWithdrawAll(
            page,
            limit,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            HQ_ACCESS,
          );

          expect(findQuery.limit).toHaveBeenCalledWith(expected.limit);
          expect(findQuery.skip).toHaveBeenCalledWith(expected.skip);
          expect(result.pagination).toEqual({
            page: expected.page,
            limit: expected.limit,
            total: 250,
            totalPages: Math.ceil(250 / expected.limit),
          });
        },
      );

      // PIN: what today's screens and the admin MCP ask for.
      it.each([
        ['the Withdraw page (10 rows)', 1, 10, 0, 10],
        ['the Withdraw page at 50 rows, page 2', 2, 50, 50, 50],
        ['the pending queue and the dashboard (100 rows)', 1, 100, 0, 100],
        ['the awaiting-details count (1 row)', 1, 1, 0, 1],
        ['the activity panel (20 rows)', 1, 20, 0, 20],
        ['recent activity and the dashboard search (5 rows)', 1, 5, 0, 5],
        ['the admin MCP list_withdrawals (page only)', 3, undefined, 20, 10],
      ])(
        'getWithdrawAll > %s > then it reads exactly the rows asked for (#5041 PIN)',
        async (_label, page, limit, skip, rows) => {
          const findQuery = makeQuery([]);
          withdrawModel.find.mockReturnValue(findQuery);
          withdrawModel.countDocuments.mockReturnValue(makeQuery(250));

          const result = await service.getWithdrawAll(
            page,
            limit,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            HQ_ACCESS,
          );

          expect(findQuery.limit).toHaveBeenCalledWith(rows);
          expect(findQuery.skip).toHaveBeenCalledWith(skip);
          expect(result.pagination).toEqual({
            page,
            limit: rows,
            total: 250,
            totalPages: Math.ceil(250 / rows),
          });
        },
      );

      it('getWithdrawAll > given an empty country assignment and bad paging > then the empty page echoes the paging it would have served (#5041)', async () => {
        const result = await service.getWithdrawAll(
          0,
          0,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          EMPTY_ASSIGNMENT,
        );

        expect(result).toEqual({
          data: [],
          pagination: { page: 1, limit: 10, total: 0, totalPages: 0 },
        });
        expect(withdrawModel.find).not.toHaveBeenCalled();
      });
    });

    // The admin withdraw screen splits into a standalone Pending work queue and
    // a "everything already handled" list. The second list is this endpoint
    // minus pending, which an exact-match `status` cannot express.
    describe('excludeStatus filter', () => {
      function arrangeEmptyList() {
        withdrawModel.find.mockReturnValue(makeQuery([]));
        withdrawModel.countDocuments.mockReturnValue(makeQuery(0));
      }

      it('getWithdrawAll > given excludeStatus=pending > then pending rows are excluded', async () => {
        arrangeEmptyList();

        await service.getWithdrawAll(
          1,
          10,
          undefined,
          undefined,
          undefined,
          undefined,
          'pending',
          HQ_ACCESS,
        );

        expect(withdrawModel.find).toHaveBeenCalledWith({
          status: { $nin: ['pending'] },
          parent_withdraw_id: null,
        });
      });

      // $nin (not $in over a fixed settled list) is the load-bearing choice: it
      // MATCHES documents with no status field at all, so legacy rows carrying a
      // missing or unrecognised status keep showing up in the handled list. An
      // include-list would silently swallow them — the badge renderer keeps a
      // neutral "unknown status" case precisely because such rows exist.
      it('getWithdrawAll > given excludeStatus > then it uses $nin so status-less legacy rows survive', async () => {
        arrangeEmptyList();

        await service.getWithdrawAll(
          1,
          10,
          undefined,
          undefined,
          undefined,
          undefined,
          'pending',
          HQ_ACCESS,
        );

        const query = withdrawModel.find.mock.calls[0][0] as {
          status: Record<string, unknown>;
        };
        expect(query.status).toHaveProperty('$nin');
        expect(query.status).not.toHaveProperty('$in');
      });

      it('getWithdrawAll > given several excluded statuses > then all are excluded', async () => {
        arrangeEmptyList();

        await service.getWithdrawAll(
          1,
          10,
          undefined,
          undefined,
          undefined,
          undefined,
          'pending, Rejected ',
          HQ_ACCESS,
        );

        expect(withdrawModel.find).toHaveBeenCalledWith({
          status: { $nin: ['pending', 'rejected'] },
          parent_withdraw_id: null,
        });
      });

      // An exact status is the more specific request (the operator picked one
      // from the dropdown); it must not be silently widened by a leftover
      // exclusion travelling in the same query string.
      it('getWithdrawAll > given both status and excludeStatus > then the exact status wins', async () => {
        arrangeEmptyList();

        await service.getWithdrawAll(
          1,
          10,
          undefined,
          'paid',
          undefined,
          undefined,
          'pending',
          HQ_ACCESS,
        );

        expect(withdrawModel.find).toHaveBeenCalledWith({
          status: 'paid',
          parent_withdraw_id: null,
        });
      });

      // #540 — same hardening as `status`: a crafted object must never reach
      // Mongo as a query operator.
      it('getWithdrawAll > given an object-shaped excludeStatus > then no operator is injected', async () => {
        arrangeEmptyList();

        await service.getWithdrawAll(
          1,
          10,
          undefined,
          undefined,
          undefined,
          undefined,
          { $ne: null } as never,
          HQ_ACCESS,
        );

        const query = withdrawModel.find.mock.calls[0][0] as {
          status?: { $nin?: unknown[] };
        };
        for (const value of query.status?.$nin ?? []) {
          expect(typeof value).toBe('string');
        }
      });

      it('getWithdrawAll > given an empty excludeStatus > then no status clause is added', async () => {
        arrangeEmptyList();

        await service.getWithdrawAll(
          1,
          10,
          undefined,
          undefined,
          undefined,
          undefined,
          '   ',
          HQ_ACCESS,
        );

        expect(withdrawModel.find).toHaveBeenCalledWith({
          parent_withdraw_id: null,
        });
      });
    });

    // #1890 — scope the payout queue to one launch market. `market` is
    // DENORMALISED onto the withdraw row at creation (the value is immutable
    // per row and this list is hot), so the filter is a plain field match, not
    // a $lookup into users.
    describe('market filter', () => {
      function arrangeEmptyList() {
        withdrawModel.find.mockReturnValue(makeQuery([]));
        withdrawModel.countDocuments.mockReturnValue(makeQuery(0));
      }

      it('getWithdrawAll > given a non-default market > then only that market is queried', async () => {
        arrangeEmptyList();

        await service.getWithdrawAll(
          1,
          10,
          undefined,
          undefined,
          undefined,
          'VN',
          undefined,
          HQ_ACCESS,
        );

        expect(withdrawModel.find).toHaveBeenCalledWith({
          market: 'VN',
          parent_withdraw_id: null,
        });
        expect(withdrawModel.countDocuments).toHaveBeenCalledWith({
          market: 'VN',
          parent_withdraw_id: null,
        });
      });

      it('getWithdrawAll > given a lowercase market > then it canonicalises before matching', async () => {
        arrangeEmptyList();

        await service.getWithdrawAll(
          1,
          10,
          undefined,
          undefined,
          undefined,
          ' ph ',
          undefined,
          HQ_ACCESS,
        );

        expect(withdrawModel.find).toHaveBeenCalledWith({
          market: 'PH',
          parent_withdraw_id: null,
        });
      });

      // Every withdrawal written before this field existed carries no market.
      // They are TH rows by the storage contract, so the home-market view must
      // not lose the entire payout history.
      it('getWithdrawAll > given the default market > then legacy rows with no market still match', async () => {
        arrangeEmptyList();

        await service.getWithdrawAll(
          1,
          10,
          undefined,
          undefined,
          undefined,
          'TH',
          undefined,
          HQ_ACCESS,
        );

        expect(withdrawModel.find).toHaveBeenCalledWith({
          market: { $in: ['TH', null] },
          parent_withdraw_id: null,
        });
      });

      it('getWithdrawAll > given a market plus status and search > then all three narrow the query', async () => {
        arrangeEmptyList();

        await service.getWithdrawAll(
          1,
          10,
          'abc',
          'pending',
          undefined,
          'VN',
          undefined,
          HQ_ACCESS,
        );

        expect(withdrawModel.find).toHaveBeenCalledWith({
          status: 'pending',
          market: 'VN',
          parent_withdraw_id: null,
          $or: [
            { method: { $regex: 'abc', $options: 'i' } },
            { status: { $regex: 'abc', $options: 'i' } },
            { address: { $regex: 'abc', $options: 'i' } },
            { bank_name: { $regex: 'abc', $options: 'i' } },
            { account_number: { $regex: 'abc', $options: 'i' } },
            { account_name: { $regex: 'abc', $options: 'i' } },
          ],
        });
      });

      // The customer lookup must inherit the market scope, or searching an
      // email inside VN could surface a TH customer's withdrawals.
      it('getWithdrawAll > given a market plus a search term > then the customer lookup is scoped to that market too', async () => {
        arrangeEmptyList();
        withdrawModel.distinct.mockResolvedValue([]);

        await service.getWithdrawAll(
          1,
          10,
          'abc',
          undefined,
          undefined,
          'VN',
          undefined,
          HQ_ACCESS,
        );

        expect(withdrawModel.distinct).toHaveBeenCalledWith(
          'user_id',
          expect.objectContaining({ market: 'VN' }),
        );
      });

      it.each([undefined, '', '   '])(
        'getWithdrawAll > given no market %p > then the query is byte-identical to the legacy unfiltered query',
        async (market) => {
          arrangeEmptyList();

          await service.getWithdrawAll(
            1,
            10,
            undefined,
            undefined,
            undefined,
            market,
            undefined,
            HQ_ACCESS,
          );

          expect(withdrawModel.find).toHaveBeenCalledWith({
            parent_withdraw_id: null,
          });
        },
      );

      it.each(['SG', 'MY'])(
        'getWithdrawAll > given ISO-2 %p > then it filters that market, not TH',
        async (market) => {
          arrangeEmptyList();

          await service.getWithdrawAll(
            1,
            10,
            undefined,
            undefined,
            undefined,
            market,
            undefined,
            HQ_ACCESS,
          );

          expect(withdrawModel.find).toHaveBeenCalledWith({
            parent_withdraw_id: null,
            market,
          });
        },
      );

      it.each(['SEA', 'not-a-place'])(
        'getWithdrawAll > given non-ISO-2 %p > then the filter is ignored, not folded to TH',
        async (market) => {
          arrangeEmptyList();

          await service.getWithdrawAll(
            1,
            10,
            undefined,
            undefined,
            undefined,
            market,
            undefined,
            HQ_ACCESS,
          );

          expect(withdrawModel.find).toHaveBeenCalledWith({
            parent_withdraw_id: null,
          });
        },
      );

      const TH_ACCESS = {
        scope: { kind: 'country' as const, countryCodes: ['TH'] },
        countrySet: ['TH'] as const,
      };

      it('getWithdrawAll > given a TH token and market=VN > then it returns an empty page', async () => {
        withdrawModel.find.mockClear();
        const result = await service.getWithdrawAll(
          1,
          10,
          undefined,
          undefined,
          undefined,
          'VN',
          undefined,
          TH_ACCESS,
        );

        expect(result).toEqual({
          data: [],
          pagination: { page: 1, limit: 10, total: 0, totalPages: 0 },
        });
        expect(withdrawModel.find).not.toHaveBeenCalled();
      });

      it('getWithdrawAll > given a TH token and no market > then it scopes to TH', async () => {
        arrangeEmptyList();

        await service.getWithdrawAll(
          1,
          10,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          TH_ACCESS,
        );

        expect(withdrawModel.find).toHaveBeenCalledWith({
          market: { $in: ['TH', null] },
          parent_withdraw_id: null,
        });
        expect(withdrawModel.countDocuments).toHaveBeenCalledWith({
          market: { $in: ['TH', null] },
          parent_withdraw_id: null,
        });
      });
    });

    // A MyCashback companion is a SEPARATE withdraw row. Listing it top-level
    // showed the operator two requests for one payout, and pagination could put
    // the pair on different pages. It is folded into its parent instead, so one
    // row states the whole request. `parent_withdraw_id: null` matches both null
    // and a missing field, so pre-companion rows still list normally.
    it('getWithdrawAll > given a companion row > then it is folded into its parent instead of listed', async () => {
      const parentId = new Types.ObjectId();
      const parent = {
        _id: parentId,
        amount_total: 2233.94,
        toObject() {
          return { _id: parentId, amount_total: 2233.94 };
        },
      };
      const companion = {
        _id: new Types.ObjectId(),
        parent_withdraw_id: parentId,
        amount_total: 58.29,
      };

      withdrawModel.find
        .mockReturnValueOnce(makeQuery([parent]))
        .mockReturnValueOnce(makeQuery([companion]));
      withdrawModel.countDocuments.mockReturnValue(makeQuery(1));

      const result = await service.getWithdrawAll(
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        HQ_ACCESS,
      );

      expect(withdrawModel.find).toHaveBeenNthCalledWith(2, {
        parent_withdraw_id: { $in: [parentId] },
        mycashback_voided_at: null,
      });
      expect(result.data).toHaveLength(1);
      expect(result.data[0]).toMatchObject({
        amount_total: 2233.94,
        mycashback_companion: { amount_total: 58.29 },
      });
    });

    it('getWithdrawAll > given a parent with no companion > then no companion field is attached', async () => {
      const parentId = new Types.ObjectId();
      const parent = {
        _id: parentId,
        amount_total: 500,
        toObject() {
          return { _id: parentId, amount_total: 500 };
        },
      };

      withdrawModel.find
        .mockReturnValueOnce(makeQuery([parent]))
        .mockReturnValueOnce(makeQuery([]));
      withdrawModel.countDocuments.mockReturnValue(makeQuery(1));

      const result = await service.getWithdrawAll(
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        HQ_ACCESS,
      );

      expect(result.data[0]).not.toHaveProperty('mycashback_companion');
    });

    it('PIN (#4661): getWithdrawAll > given a manual row with the payout-wallet fields > then the admin row carries them as stored', async () => {
      const id = new Types.ObjectId();
      const endsAt = new Date('2026-11-01T00:00:00.000Z');
      const stored = {
        _id: id,
        method: 'minipay_manual',
        payout_address_differs_from_signin_wallet: true,
        payout_wallet_step_up_method: 'minipay',
        payout_wallet_cooldown_ends_at: endsAt,
      };

      withdrawModel.find
        .mockReturnValueOnce(
          makeQuery([{ ...stored, toObject: () => ({ ...stored }) }]),
        )
        .mockReturnValueOnce(makeQuery([]));
      withdrawModel.countDocuments.mockReturnValue(makeQuery(1));

      const result = await service.getWithdrawAll(
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        HQ_ACCESS,
      );

      expect(result.data[0]).toMatchObject({
        payout_address_differs_from_signin_wallet: true,
        payout_wallet_step_up_method: 'minipay',
        payout_wallet_cooldown_ends_at: endsAt,
      });
    });

    // #4809: a voided MyCashback half no longer settles (#810), so the amount
    // cell, built from the attached half, must not use it. The list keeps one
    // half per parent and the last one read wins, so the voided half comes
    // back LAST here.
    it('getWithdrawAll > given a live half and a voided half read last > then only the live half is attached (#4809)', async () => {
      const parentId = new Types.ObjectId();
      const parent = {
        _id: parentId,
        amount_total: 500,
        toObject() {
          return { _id: parentId, amount_total: 500 };
        },
      };
      withdrawModel.find
        .mockReturnValueOnce(makeQuery([parent]))
        .mockImplementationOnce(
          companionRead([
            {
              parent_withdraw_id: parentId,
              amount_total: 40,
              mycashback_voided_at: null,
            },
            {
              parent_withdraw_id: parentId,
              amount_total: 25,
              mycashback_voided_at: new Date('2026-10-30T00:00:00.000Z'),
            },
          ]),
        );
      withdrawModel.countDocuments.mockReturnValue(makeQuery(1));

      const result = await service.getWithdrawAll(
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        HQ_ACCESS,
      );

      expect(result.data[0]).toMatchObject({
        mycashback_companion: { amount_total: 40 },
      });
      expect(withdrawModel.find).toHaveBeenNthCalledWith(2, {
        parent_withdraw_id: { $in: [parentId] },
        mycashback_voided_at: null,
      });
    });

    it('getWithdrawAll > given only a voided half > then no companion is attached (#4809)', async () => {
      const parentId = new Types.ObjectId();
      const parent = {
        _id: parentId,
        amount_total: 500,
        toObject() {
          return { _id: parentId, amount_total: 500 };
        },
      };
      withdrawModel.find
        .mockReturnValueOnce(makeQuery([parent]))
        .mockImplementationOnce(
          companionRead([
            {
              parent_withdraw_id: parentId,
              amount_total: 25,
              mycashback_voided_at: new Date('2026-10-30T00:00:00.000Z'),
            },
          ]),
        );
      withdrawModel.countDocuments.mockReturnValue(makeQuery(1));

      const result = await service.getWithdrawAll(
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        HQ_ACCESS,
      );

      expect(result.data[0]).not.toHaveProperty('mycashback_companion');
    });

    // #4809, with the rule #4965 set for page 7: while a request's own money
    // is still to be sent (pending or awaiting payout details), the amount
    // cell adds a live MyCashback half only while the half's money is still
    // to be sent too (`ADMIN_V2_DASHBOARD_UNSENT_WITHDRAW_STATUSES`, any case
    // or spacing), as the SLA reminder and page 7 add it. A half rejected or
    // returned on its own is back in the member's balance; one approved, paid
    // or completed on its own has already left GoGoCash. A request settled or
    // released keeps its live half, as before.
    describe('a MyCashback half whose money is no longer to be sent (#4809, the #4965 rule)', () => {
      const listOne = async (
        requestStatus: string | undefined,
        halves: Record<string, unknown>[],
      ) => {
        const parentId = new Types.ObjectId();
        const stored = {
          _id: parentId,
          amount_total: 500,
          withdraw_fee_final: 10,
          ...(requestStatus === undefined ? {} : { status: requestStatus }),
        };
        withdrawModel.find
          .mockReturnValueOnce(
            makeQuery([{ ...stored, toObject: () => ({ ...stored }) }]),
          )
          .mockImplementationOnce(
            companionRead(
              halves.map((half) => ({
                _id: new Types.ObjectId(),
                parent_withdraw_id: parentId,
                mycashback_voided_at: null,
                ...half,
              })),
            ),
          );
        withdrawModel.countDocuments.mockReturnValue(makeQuery(1));
        const result = await service.getWithdrawAll(
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          HQ_ACCESS,
        );
        return result.data[0] as Record<string, any>;
      };

      it('getWithdrawAll > given a pending request with a pending half of 40 and a half of 25 rejected on its own, read last > then the pending half is attached, not the rejected one', async () => {
        const listed = await listOne('pending', [
          { status: 'pending', amount_total: 40 },
          { status: 'rejected', amount_total: 25 },
        ]);

        expect(listed.mycashback_companion).toMatchObject({
          status: 'pending',
          amount_total: 40,
        });
      });

      it.each([
        ['pending', 'rejected'],
        ['pending', 'returned'],
        ['pending', 'approved'],
        ['pending', 'paid'],
        ['pending', 'completed'],
        ['pending', 'cancelled'],
        ['pending', undefined],
        ['awaiting_payout_details', 'rejected'],
        ['awaiting_payout_details', 'approved'],
        [' Pending ', 'paid'],
        ['AWAITING_PAYOUT_DETAILS', ' Rejected '],
      ])(
        'getWithdrawAll > given a request stored as %p with its only live half stored as %p > then no half is attached',
        async (requestStatus, halfStatus) => {
          const listed = await listOne(requestStatus, [
            halfStatus === undefined ? {} : { status: halfStatus },
          ]);

          expect(listed).not.toHaveProperty('mycashback_companion');
        },
      );

      it.each([
        ['pending', 'pending'],
        ['pending', 'awaiting_payout_details'],
        ['pending', ' Pending '],
        ['awaiting_payout_details', 'awaiting_payout_details'],
        ['awaiting_payout_details', 'pending'],
        [' Awaiting_Payout_Details ', 'AWAITING_PAYOUT_DETAILS '],
      ])(
        'getWithdrawAll > given a request stored as %p with a half stored as %p > then the half is attached',
        async (requestStatus, halfStatus) => {
          const listed = await listOne(requestStatus, [
            { status: halfStatus, amount_total: 40 },
          ]);

          expect(listed.mycashback_companion).toMatchObject({
            amount_total: 40,
          });
        },
      );

      it.each([
        ['approved', 'approved'],
        ['paid', 'paid'],
        ['completed', 'completed'],
        ['approved', 'pending'],
        ['rejected', 'rejected'],
        ['returned', 'returned'],
        ['cancelled', 'cancelled'],
        [undefined, undefined],
      ])(
        'getWithdrawAll > given a request stored as %p, settled, released or unknown, with a half stored as %p > then its live half is attached as before',
        async (requestStatus, halfStatus) => {
          const listed = await listOne(requestStatus, [
            {
              ...(halfStatus === undefined ? {} : { status: halfStatus }),
              amount_total: 40,
            },
          ]);

          expect(listed.mycashback_companion).toMatchObject({
            amount_total: 40,
          });
        },
      );

      it('getWithdrawAll > given a pending request and each status the API knows > then a half is attached exactly when page 7 counts its money as still to be sent', async () => {
        const unsent =
          ADMIN_V2_DASHBOARD_UNSENT_WITHDRAW_STATUSES as readonly string[];
        for (const status of WITHDRAW_KNOWN_STATUSES) {
          const listed = await listOne('pending', [
            { status, amount_total: 40 },
          ]);
          expect([status, 'mycashback_companion' in listed]).toEqual([
            status,
            unsent.includes(status),
          ]);
        }
      });
    });
  });

  describe('updateRequestWithdraw', () => {
    const bankWithdraw = (overrides: Record<string, unknown> = {}) => ({
      _id: new Types.ObjectId(),
      user_id: new Types.ObjectId(),
      method: 'bank_transfer',
      status: 'pending',
      ...overrides,
    });

    // A rejection is the one outcome that ends a member's request with no money
    // and no explanation. Until now nothing was recorded about WHY, so support
    // answering "my withdrawal was refused" had only the status to go on.
    // Required server-side, not merely in the admin form: the form is one caller,
    // and a reason enforced only there is not a guarantee about the data.
    describe('rejection reason', () => {
      const arrangeRejectable = (id: string) => {
        const ownerId = new Types.ObjectId();
        withdrawModel.findById.mockReturnValue(
          makeQuery(bankWithdraw({ _id: id, user_id: ownerId })),
        );
        userModel.findOneAndUpdate.mockReturnValue(
          makeQuery({ _id: ownerId, wallet_frozen: false }),
        );
        withdrawModel.findOneAndUpdate.mockReturnValue(
          makeQuery(
            bankWithdraw({ _id: id, user_id: ownerId, status: 'rejected' }),
          ),
        );
        withdrawModel.updateMany.mockReturnValue(
          makeQuery({ acknowledged: true, matchedCount: 0, modifiedCount: 0 }),
        );
        goGoPassBenefitRedemptionModel.findOneAndDelete.mockReturnValue(
          makeQuery(null),
        );
        return ownerId;
      };

      it('given a rejection with a reason > then it is persisted with the status', async () => {
        const id = new Types.ObjectId().toString();
        arrangeRejectable(id);

        await service.updateRequestWithdraw(
          {
            id,
            status: 'rejected',
            rejection_reason: '  Account name does not match the member.  ',
          },
          undefined as never,
          { id: 'admin-1', label: 'Reviewer' },
          HQ_ACCESS,
        );

        const [, update] = withdrawModel.findOneAndUpdate.mock.calls[0];
        expect(update.$set.status).toBe('rejected');
        // Trimmed on write — an operator's stray whitespace must not become the
        // stored record.
        expect(update.$set.rejection_reason).toBe(
          'Account name does not match the member.',
        );
      });

      it('given a rejection with no reason > then it is refused before anything is written', async () => {
        const id = new Types.ObjectId().toString();
        arrangeRejectable(id);

        await expect(
          service.updateRequestWithdraw(
            // Deliberately NO rejection_reason — that absence is the subject.
            { id, status: 'rejected' } as never,
            undefined as never,
            { id: 'admin-1', label: 'Reviewer' },
            HQ_ACCESS,
          ),
        ).rejects.toMatchObject({
          status: 400,
          message: 'A reason is required when rejecting a withdrawal request.',
        });

        expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      });

      it('given a rejection whose reason is only whitespace > then it is refused', async () => {
        const id = new Types.ObjectId().toString();
        arrangeRejectable(id);

        await expect(
          service.updateRequestWithdraw(
            { id, status: 'rejected', rejection_reason: '    ' },
            undefined as never,
            { id: 'admin-1', label: 'Reviewer' },
            HQ_ACCESS,
          ),
        ).rejects.toMatchObject({
          status: 400,
          message: 'A reason is required when rejecting a withdrawal request.',
        });

        expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      });

      // Approval is unchanged: requiring a reason there would block the
      // ordinary path, and the $set must not carry an empty field.
      it('given an approval > then no rejection reason is required or written', async () => {
        const id = new Types.ObjectId().toString();
        const ownerId = new Types.ObjectId();
        withdrawModel.findById.mockReturnValue(
          makeQuery(
            bankWithdraw({
              _id: id,
              user_id: ownerId,
              slip_file: 'stored-evidence',
            }),
          ),
        );
        userModel.findOneAndUpdate.mockReturnValue(
          makeQuery({ _id: ownerId, wallet_frozen: false }),
        );
        withdrawModel.findOneAndUpdate.mockReturnValue(
          makeQuery(
            bankWithdraw({ _id: id, user_id: ownerId, status: 'approved' }),
          ),
        );
        withdrawModel.updateMany.mockReturnValue(
          makeQuery({ acknowledged: true, matchedCount: 0, modifiedCount: 0 }),
        );

        await service.updateRequestWithdraw(
          { id, status: 'approved' },
          undefined as never,
          { id: 'admin-1', label: 'Approver' },
          HQ_ACCESS,
        );

        const [, update] = withdrawModel.findOneAndUpdate.mock.calls[0];
        expect(update.$set).not.toHaveProperty('rejection_reason');
      });

      // Unbounded free text reaches Mongo on a money record; every other admin
      // string on this path is length-checked, and this one must be too.
      it('given an over-long reason > then it is refused', async () => {
        const id = new Types.ObjectId().toString();
        arrangeRejectable(id);

        await expect(
          service.updateRequestWithdraw(
            { id, status: 'rejected', rejection_reason: 'x'.repeat(5000) },
            undefined as never,
            { id: 'admin-1', label: 'Reviewer' },
            HQ_ACCESS,
          ),
        ).rejects.toMatchObject({ status: 400 });

        expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      });
    });

    it('given settlement is paused > rejects approval before uploads or database work', async () => {
      const previousFlag = process.env.WITHDRAWAL_SETTLEMENTS_ENABLED;
      process.env.WITHDRAWAL_SETTLEMENTS_ENABLED = 'false';
      const file = { originalname: 'slip.png' } as Express.Multer.File;

      try {
        await expect(
          service.updateRequestWithdraw(
            { id: new Types.ObjectId().toString(), status: 'approved' },
            file,
            { id: 'admin-1', label: 'Approver' },
            HQ_ACCESS,
          ),
        ).rejects.toMatchObject({
          status: 503,
          message:
            'Withdrawal settlement is temporarily paused. Please try again shortly.',
        });
      } finally {
        if (previousFlag === undefined) {
          delete process.env.WITHDRAWAL_SETTLEMENTS_ENABLED;
        } else {
          process.env.WITHDRAWAL_SETTLEMENTS_ENABLED = previousFlag;
        }
      }

      expect(storedMediaService.upload).not.toHaveBeenCalled();
      expect(connection.startSession).not.toHaveBeenCalled();
      expect(withdrawModel.findById).not.toHaveBeenCalled();
      expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    // The withdraw id arrives as a string from the request; it must be cast to an
    // ObjectId or the update silently matches nothing.
    it('given stored payout evidence > approves the bank withdrawal and its companions atomically', async () => {
      const id = new Types.ObjectId().toString();
      const ownerId = new Types.ObjectId();
      withdrawModel.findById.mockReturnValue(
        makeQuery(
          bankWithdraw({
            _id: id,
            user_id: ownerId,
            slip_file: 'stored-evidence',
            mycashback_companion_amount: 88,
          }),
        ),
      );
      userModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: ownerId, wallet_frozen: false }),
      );
      withdrawModel.findOneAndUpdate.mockReturnValue(
        makeQuery(
          bankWithdraw({ _id: id, user_id: ownerId, status: 'approved' }),
        ),
      );
      withdrawModel.find.mockReturnValue(
        makeQuery([
          {
            amount_net: 88,
            status: 'pending',
            mycashback_voided_at: null,
          },
        ]),
      );
      withdrawModel.updateMany.mockReturnValue(
        makeQuery({ acknowledged: true, matchedCount: 1, modifiedCount: 1 }),
      );

      await service.updateRequestWithdraw(
        { id, status: 'approved' },
        undefined as never,
        { id: 'admin-1', label: 'Approver' },
        HQ_ACCESS,
      );

      const [arg0, arg1] = withdrawModel.findOneAndUpdate.mock.calls[0];
      expect(arg0._id).toBeInstanceOf(Types.ObjectId);
      expect(arg0._id.toString()).toBe(id);
      expect(arg0.status).toBe('pending');
      expect(arg1).toEqual({
        $set: {
          status: 'approved',
          approved_by: 'admin-1',
          approved_at: expect.any(Date),
        },
      });
      expect(withdrawModel.updateMany).toHaveBeenCalledWith(
        {
          parent_withdraw_id: expect.any(Types.ObjectId),
          mycashback_voided_at: null,
          status: 'pending',
        },
        { $set: { status: 'approved' } },
        { session },
      );
      expect(storedMediaService.upload).not.toHaveBeenCalled();
    });

    it('updateRequestWithdraw > given expected MCB half and no companion (#2766) > then refuses and does not mark complete', async () => {
      const id = new Types.ObjectId().toString();
      const ownerId = new Types.ObjectId();
      withdrawModel.findById.mockReturnValue(
        makeQuery(
          bankWithdraw({
            _id: id,
            user_id: ownerId,
            slip_file: 'stored-evidence',
            mycashback_companion_amount: 88,
          }),
        ),
      );
      userModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: ownerId, wallet_frozen: false }),
      );
      withdrawModel.find.mockReturnValue(makeQuery([]));

      await expect(
        service.updateRequestWithdraw(
          { id, status: 'approved' },
          undefined as never,
          { id: 'admin-1', label: 'Approver' },
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: WITHDRAW_MCB_HALF_INCOMPLETE,
          reason: 'missing_companion',
          expected_mcb: 88,
          actual_mcb: 0,
        }),
      });
      expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('updateRequestWithdraw > given companion update matches nothing (#2766) > then refuses to mark complete', async () => {
      const id = new Types.ObjectId().toString();
      const ownerId = new Types.ObjectId();
      withdrawModel.findById.mockReturnValue(
        makeQuery(
          bankWithdraw({
            _id: id,
            user_id: ownerId,
            slip_file: 'stored-evidence',
            mycashback_companion_amount: 40,
          }),
        ),
      );
      userModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: ownerId, wallet_frozen: false }),
      );
      withdrawModel.findOneAndUpdate.mockReturnValue(
        makeQuery(
          bankWithdraw({ _id: id, user_id: ownerId, status: 'approved' }),
        ),
      );
      withdrawModel.find.mockReturnValue(
        makeQuery([
          {
            amount_net: 40,
            status: 'pending',
            mycashback_voided_at: null,
          },
        ]),
      );
      withdrawModel.updateMany.mockReturnValue(
        makeQuery({ acknowledged: true, matchedCount: 0, modifiedCount: 0 }),
      );

      await expect(
        service.updateRequestWithdraw(
          { id, status: 'approved' },
          undefined as never,
          { id: 'admin-1', label: 'Approver' },
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: WITHDRAW_MCB_HALF_INCOMPLETE,
          reason: 'partial_update',
        }),
      });
    });

    describe('ask member to update payout details', () => {
      const arrangeAskable = (id: string) => {
        const ownerId = new Types.ObjectId();
        withdrawModel.findById.mockReturnValue(
          makeQuery(bankWithdraw({ _id: id, user_id: ownerId })),
        );
        withdrawModel.findOneAndUpdate.mockReturnValue(
          makeQuery(
            bankWithdraw({
              _id: id,
              user_id: ownerId,
              status: 'awaiting_payout_details',
            }),
          ),
        );
        withdrawModel.updateMany.mockReturnValue(
          makeQuery({ acknowledged: true, matchedCount: 0, modifiedCount: 0 }),
        );
        return ownerId;
      };

      it('given pending + flagged fields > then holds the row without releasing the reservation', async () => {
        const id = new Types.ObjectId().toString();
        arrangeAskable(id);

        await service.updateRequestWithdraw(
          {
            id,
            status: 'awaiting_payout_details',
            payout_correction_fields: ['account_number'],
            payout_correction_note: '  Account number is a name, not digits.  ',
          },
          undefined as never,
          { id: 'admin-1', label: 'Reviewer' },
          HQ_ACCESS,
        );

        const [, update] = withdrawModel.findOneAndUpdate.mock.calls[0];
        expect(update.$set.status).toBe('awaiting_payout_details');
        expect(update.$set.payout_correction_fields).toEqual([
          'account_number',
        ]);
        expect(update.$set.payout_correction_note).toBe(
          'Account number is a name, not digits.',
        );
        expect(update.$set).not.toHaveProperty('account_number');
        expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
      });

      it('given no flagged fields > then it is refused before anything is written', async () => {
        const id = new Types.ObjectId().toString();
        arrangeAskable(id);

        await expect(
          service.updateRequestWithdraw(
            { id, status: 'awaiting_payout_details' } as never,
            undefined as never,
            { id: 'admin-1', label: 'Reviewer' },
            HQ_ACCESS,
          ),
        ).rejects.toMatchObject({ status: 400 });

        expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      });

      // #3473: the payout-details expiry clock starts at the ask. An earlier
      // deadline or notice must not survive a new ask, or the job would expire
      // the new request on the old clock.
      it('given pending + flagged fields > then the ask clears any deadline and notice from an earlier ask', async () => {
        const id = new Types.ObjectId().toString();
        arrangeAskable(id);

        await service.updateRequestWithdraw(
          {
            id,
            status: 'awaiting_payout_details',
            payout_correction_fields: ['account_number'],
          },
          undefined as never,
          { id: 'admin-1', label: 'Reviewer' },
          HQ_ACCESS,
        );

        const [, parentUpdate] = withdrawModel.findOneAndUpdate.mock.calls[0];
        expect(parentUpdate.$unset).toEqual({
          payout_correction_expires_at: '',
          payout_correction_noticed_at: '',
          payout_correction_reminded_at: '',
        });
        const [, companionUpdate] = withdrawModel.updateMany.mock.calls[0];
        expect(companionUpdate.$unset).toEqual({
          payout_correction_expires_at: '',
          payout_correction_noticed_at: '',
          payout_correction_reminded_at: '',
        });
      });

      it('given awaiting_payout_details + a fresh ask > then the live companions take the new ask time and drop the old clock', async () => {
        const id = new Types.ObjectId().toString();
        withdrawModel.findById.mockReturnValue(
          makeQuery(
            bankWithdraw({ _id: id, status: 'awaiting_payout_details' }),
          ),
        );
        withdrawModel.findOneAndUpdate.mockReturnValue(
          makeQuery(
            bankWithdraw({ _id: id, status: 'awaiting_payout_details' }),
          ),
        );
        withdrawModel.updateMany.mockReturnValue(
          makeQuery({ acknowledged: true, matchedCount: 1, modifiedCount: 1 }),
        );

        await service.updateRequestWithdraw(
          {
            id,
            status: 'awaiting_payout_details',
            payout_correction_fields: ['bank_name'],
          },
          undefined as never,
          { id: 'admin-1', label: 'Reviewer' },
          HQ_ACCESS,
        );

        expect(withdrawModel.updateMany).toHaveBeenCalledWith(
          {
            parent_withdraw_id: expect.any(Types.ObjectId),
            mycashback_voided_at: null,
            status: 'awaiting_payout_details',
          },
          {
            $set: {
              payout_correction_fields: ['bank_name'],
              payout_correction_requested_at: expect.any(Date),
              payout_correction_requested_by: 'admin-1',
            },
            $unset: {
              payout_correction_expires_at: '',
              payout_correction_noticed_at: '',
              payout_correction_reminded_at: '',
            },
          },
          { session },
        );
      });

      // #3473: a re-ask keeps the status, so only the parent's own update can
      // clear the clock. Without this, the job would expire the new ask on the
      // old deadline.
      it('given awaiting_payout_details + a fresh ask > then the parent takes the new ask time and drops the old clock', async () => {
        const id = new Types.ObjectId().toString();
        withdrawModel.findById.mockReturnValue(
          makeQuery(
            bankWithdraw({ _id: id, status: 'awaiting_payout_details' }),
          ),
        );
        withdrawModel.findOneAndUpdate.mockReturnValue(
          makeQuery(
            bankWithdraw({ _id: id, status: 'awaiting_payout_details' }),
          ),
        );
        withdrawModel.updateMany.mockReturnValue(
          makeQuery({ acknowledged: true, matchedCount: 1, modifiedCount: 1 }),
        );

        await service.updateRequestWithdraw(
          {
            id,
            status: 'awaiting_payout_details',
            payout_correction_fields: ['bank_name'],
          },
          undefined as never,
          { id: 'admin-1', label: 'Reviewer' },
          HQ_ACCESS,
        );

        const [, parentUpdate] = withdrawModel.findOneAndUpdate.mock.calls[0];
        expect(parentUpdate.$unset).toEqual({
          payout_correction_expires_at: '',
          payout_correction_noticed_at: '',
          payout_correction_reminded_at: '',
        });
        expect(parentUpdate.$set.payout_correction_requested_at).toEqual(
          expect.any(Date),
        );
      });

      it('given awaiting_payout_details > then it cannot be approved', async () => {
        const id = new Types.ObjectId().toString();
        const ownerId = new Types.ObjectId();
        withdrawModel.findById.mockReturnValue(
          makeQuery(
            bankWithdraw({
              _id: id,
              user_id: ownerId,
              status: 'awaiting_payout_details',
              slip_file: 'stored-evidence',
            }),
          ),
        );

        await expect(
          service.updateRequestWithdraw(
            { id, status: 'approved' },
            undefined as never,
            { id: 'admin-1', label: 'Approver' },
            HQ_ACCESS,
          ),
        ).rejects.toMatchObject({ status: 409 });

        expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      });

      describe('SLA clock pause (#3113)', () => {
        beforeEach(() => {
          jest.useFakeTimers({ now: new Date('2026-09-10T03:00:00.000Z') });
        });

        afterEach(() => {
          jest.useRealTimers();
        });

        it('given pending -> awaiting_payout_details > then starts the pause at the time of the ask', async () => {
          const id = new Types.ObjectId().toString();
          arrangeAskable(id);

          await service.updateRequestWithdraw(
            {
              id,
              status: 'awaiting_payout_details',
              payout_correction_fields: ['account_number'],
            },
            undefined as never,
            { id: 'admin-1', label: 'Reviewer' },
            HQ_ACCESS,
          );

          const [, update] = withdrawModel.findOneAndUpdate.mock.calls[0];
          expect(update.$set.sla_paused_at).toEqual(
            new Date('2026-09-10T03:00:00.000Z'),
          );
          expect(update.$set).not.toHaveProperty('sla_paused_bank_days');
        });

        it('given a second ask on a waiting row > then keeps the first pause date', async () => {
          const id = new Types.ObjectId().toString();
          const ownerId = new Types.ObjectId();
          const waiting = bankWithdraw({
            _id: id,
            user_id: ownerId,
            status: 'awaiting_payout_details',
            sla_paused_at: new Date('2026-09-07T03:00:00.000Z'),
            payout_correction_fields: ['account_number'],
          });
          withdrawModel.findById.mockReturnValue(makeQuery(waiting));
          withdrawModel.findOneAndUpdate.mockReturnValue(makeQuery(waiting));
          withdrawModel.updateMany.mockReturnValue(
            makeQuery({
              acknowledged: true,
              matchedCount: 0,
              modifiedCount: 0,
            }),
          );

          await service.updateRequestWithdraw(
            {
              id,
              status: 'awaiting_payout_details',
              payout_correction_fields: ['account_name'],
            },
            undefined as never,
            { id: 'admin-1', label: 'Reviewer' },
            HQ_ACCESS,
          );

          const [, update] = withdrawModel.findOneAndUpdate.mock.calls[0];
          expect(update.$set.payout_correction_fields).toEqual([
            'account_name',
          ]);
          expect(update.$set).not.toHaveProperty('sla_paused_at');
          expect(update.$set).not.toHaveProperty('sla_paused_bank_days');
        });

        it('given an admin takes the ask back > then ends the pause and adds the days it spent waiting', async () => {
          const id = new Types.ObjectId().toString();
          const ownerId = new Types.ObjectId();
          withdrawModel.findById.mockReturnValue(
            makeQuery(
              bankWithdraw({
                _id: id,
                user_id: ownerId,
                status: 'awaiting_payout_details',
                sla_paused_at: new Date('2026-09-07T03:00:00.000Z'),
                sla_paused_bank_days: 2,
              }),
            ),
          );
          withdrawModel.findOneAndUpdate.mockReturnValue(
            makeQuery(
              bankWithdraw({ _id: id, user_id: ownerId, status: 'pending' }),
            ),
          );
          withdrawModel.updateMany.mockReturnValue(
            makeQuery({
              acknowledged: true,
              matchedCount: 0,
              modifiedCount: 0,
            }),
          );

          await service.updateRequestWithdraw(
            { id, status: 'pending' },
            undefined as never,
            { id: 'admin-1', label: 'Reviewer' },
            HQ_ACCESS,
          );

          const [, update] = withdrawModel.findOneAndUpdate.mock.calls[0];
          expect(update.$set.status).toBe('pending');
          expect(update.$set.sla_paused_at).toBeNull();
          expect(update.$set.sla_paused_bank_days).toBe(5);
        });

        it('given pending -> rejected with a reason > then changes no SLA field', async () => {
          const id = new Types.ObjectId().toString();
          const ownerId = new Types.ObjectId();
          withdrawModel.findById.mockReturnValue(
            makeQuery(bankWithdraw({ _id: id, user_id: ownerId })),
          );
          userModel.findOneAndUpdate.mockReturnValue(
            makeQuery({ _id: ownerId, wallet_frozen: false }),
          );
          withdrawModel.findOneAndUpdate.mockReturnValue(
            makeQuery(
              bankWithdraw({ _id: id, user_id: ownerId, status: 'rejected' }),
            ),
          );
          withdrawModel.updateMany.mockReturnValue(
            makeQuery({
              acknowledged: true,
              matchedCount: 0,
              modifiedCount: 0,
            }),
          );
          goGoPassBenefitRedemptionModel.findOneAndDelete.mockReturnValue(
            makeQuery(null),
          );

          await service.updateRequestWithdraw(
            {
              id,
              status: 'rejected',
              rejection_reason: 'Account name does not match the member.',
            },
            undefined as never,
            { id: 'admin-1', label: 'Reviewer' },
            HQ_ACCESS,
          );

          const [, update] = withdrawModel.findOneAndUpdate.mock.calls[0];
          expect(update.$set.status).toBe('rejected');
          expect(update.$set).not.toHaveProperty('sla_paused_at');
          expect(update.$set).not.toHaveProperty('sla_paused_bank_days');
        });
      });
    });

    it('given fresh payout evidence > uploads it and approves the pending bank withdrawal', async () => {
      const id = new Types.ObjectId().toString();
      const ownerId = new Types.ObjectId();
      const slipUrl =
        'https://storage.googleapis.com/gogocash-catalog-staging/withdraw-slips/slip.png';
      storedMediaService.upload.mockResolvedValue(slipUrl);
      withdrawModel.findById.mockReturnValue(
        makeQuery(bankWithdraw({ _id: id, user_id: ownerId })),
      );
      userModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: ownerId, wallet_frozen: false }),
      );
      withdrawModel.findOneAndUpdate.mockReturnValue(
        makeQuery(
          bankWithdraw({
            _id: id,
            user_id: ownerId,
            status: 'approved',
            slip_file: slipUrl,
          }),
        ),
      );
      const file = { originalname: 'slip.png' } as Express.Multer.File;

      await service.updateRequestWithdraw(
        { id, status: 'approved' },
        file,
        {
          id: 'admin-1',
          label: 'Approver',
        },
        HQ_ACCESS,
      );

      expect(storedMediaService.upload).toHaveBeenCalledWith(
        file,
        'withdraw-slips',
      );
      expect(withdrawModel.findOneAndUpdate.mock.calls[0][1]).toEqual({
        $set: {
          status: 'approved',
          slip_file: slipUrl,
          approved_by: 'admin-1',
          approved_at: expect.any(Date),
        },
      });
      expect(adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_id: 'admin-1',
          action: 'withdraw.slip_updated',
        }),
        session,
      );
    });

    it('given approval without payout evidence > rejects the transition', async () => {
      const id = new Types.ObjectId().toString();
      withdrawModel.findById.mockReturnValue(
        makeQuery(bankWithdraw({ _id: id })),
      );

      await expect(
        service.updateRequestWithdraw(
          { id, status: 'approved' },
          undefined as never,
          { id: 'admin-1', label: 'Approver' },
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({ status: 409 });

      expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('given a non-bank withdrawal > rejects use of the generic admin updater', async () => {
      const id = new Types.ObjectId().toString();
      withdrawModel.findById.mockReturnValue(
        makeQuery({
          _id: id,
          user_id: new Types.ObjectId(),
          method: 'metamask',
          status: 'pending',
        }),
      );

      await expect(
        service.updateRequestWithdraw(
          {
            id,
            status: 'rejected',
            rejection_reason: 'Reason recorded for the audit trail.',
          },
          undefined as never,
          { id: 'admin-1', label: 'Approver' },
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({ status: 409 });

      expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('given a frozen wallet > refuses approval before changing withdrawal state', async () => {
      const id = new Types.ObjectId().toString();
      const ownerId = new Types.ObjectId();
      withdrawModel.findById.mockReturnValue(
        makeQuery(
          bankWithdraw({
            _id: id,
            user_id: ownerId,
            slip_file: 'stored-evidence',
          }),
        ),
      );
      userModel.findOneAndUpdate.mockReturnValue(makeQuery(null));
      userModel.findById.mockReturnValue(
        makeQuery({ _id: ownerId, wallet_frozen: true }),
      );

      await expect(
        service.updateRequestWithdraw(
          { id, status: 'approved' },
          undefined as never,
          { id: 'admin-1', label: 'Approver' },
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({
        status: 403,
        message:
          'This wallet is frozen. Unfreeze it before approving a payout.',
      });

      expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    // #5441: the classic approval locks the member as runSerializedWithdraw
    // does, so a merged (closed) account is never locked and nothing is
    // approved on it. The merged read is the shared lean one, so a pointer
    // that is not an id still refuses (#5199 round 2 F2).
    it.each([
      ['an id', () => new Types.ObjectId()],
      ['a blank', () => ''],
      ['a string that is not an id', () => 'not-an-id'],
      ['zero', () => 0],
      ['an object', () => ({})],
    ])(
      'given a merged owner whose pointer is %s > refuses approval with the merged 409, not the frozen 403, before changing withdrawal state',
      async (_label, pointer) => {
        const id = new Types.ObjectId().toString();
        const ownerId = new Types.ObjectId();
        withdrawModel.findById.mockReturnValue(
          makeQuery(
            bankWithdraw({
              _id: id,
              user_id: ownerId,
              slip_file: 'stored-evidence',
            }),
          ),
        );
        userModel.findOneAndUpdate.mockReturnValue(makeQuery(null));
        userModel.findOne.mockReturnValue(
          makeQuery({ _id: ownerId, merged_into_user_id: pointer() }),
        );
        // A merged account is often frozen too: the merged 409 still wins.
        userModel.findById.mockReturnValue(
          makeQuery({ _id: ownerId, wallet_frozen: true }),
        );

        const outcome = await service
          .updateRequestWithdraw(
            { id, status: 'approved' },
            undefined as never,
            { id: 'admin-1', label: 'Approver' },
            HQ_ACCESS,
          )
          .then(
            () => 'approved',
            (error: unknown) => error,
          );

        expect(outcome).toBeInstanceOf(ConflictException);
        expect((outcome as ConflictException).getResponse()).toMatchObject({
          code: 'MEMBER_ACCOUNT_MERGED',
          message: MERGED_ACCOUNT_REFUSED_MESSAGE,
        });
        // The lock itself never matches a merged account.
        expect(userModel.findOneAndUpdate).toHaveBeenCalledWith(
          {
            _id: ownerId,
            wallet_frozen: { $ne: true },
            merged_into_user_id: null,
          },
          { $inc: { withdraw_lock_seq: 1 } },
          expect.objectContaining({ session }),
        );
        // The merged read is the shared lean one, so a pointer that is not
        // an id still reads as merged (#5199 round 2 F2).
        expect(userModel.findOne).toHaveBeenCalledWith(
          { _id: ownerId },
          { _id: 1, merged_into_user_id: 1 },
          expect.objectContaining({ session, lean: true }),
        );
        expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(adminActivity.appendRequired).not.toHaveBeenCalled();
      },
    );

    it('given an owner that no longer exists > answers 404 after the merged check, before changing withdrawal state', async () => {
      const id = new Types.ObjectId().toString();
      const ownerId = new Types.ObjectId();
      withdrawModel.findById.mockReturnValue(
        makeQuery(
          bankWithdraw({
            _id: id,
            user_id: ownerId,
            slip_file: 'stored-evidence',
          }),
        ),
      );
      userModel.findOneAndUpdate.mockReturnValue(makeQuery(null));
      userModel.findOne.mockReturnValue(makeQuery(null));
      userModel.findById.mockReturnValue(makeQuery(null));

      await expect(
        service.updateRequestWithdraw(
          { id, status: 'approved' },
          undefined as never,
          { id: 'admin-1', label: 'Approver' },
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({
        status: 404,
        message: 'Withdrawal owner not found.',
      });
      expect(userModel.findOne).toHaveBeenCalled();
      expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('given immutable evidence already exists > rejects replacement and deletes only the unreferenced fresh upload', async () => {
      const id = new Types.ObjectId().toString();
      const freshSlip = 'https://media.example/new-slip.png';
      const originalSlip = 'https://media.example/original-slip.png';
      const existing = bankWithdraw({
        _id: id,
        slip_file: originalSlip,
      });
      storedMediaService.upload.mockResolvedValue(freshSlip);
      withdrawModel.findById
        .mockReturnValueOnce(makeQuery(existing))
        .mockReturnValueOnce(makeQuery(existing));

      await expect(
        service.updateRequestWithdraw(
          { id, status: 'pending' },
          { originalname: 'replacement.png' } as Express.Multer.File,
          { id: 'admin-1', label: 'Approver' },
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({ status: 409 });

      expect(storedMediaService.deleteStored).toHaveBeenCalledWith(freshSlip);
      expect(storedMediaService.deleteStored).not.toHaveBeenCalledWith(
        originalSlip,
      );
    });

    it('given an uncommitted transaction error > deletes the provably unreferenced fresh upload', async () => {
      const id = new Types.ObjectId().toString();
      const freshSlip = 'https://media.example/uncommitted-slip.png';
      const existing = bankWithdraw({ _id: id });
      const failedUpdate = makeQuery(null);
      failedUpdate.exec.mockRejectedValueOnce(new Error('transaction failed'));
      storedMediaService.upload.mockResolvedValue(freshSlip);
      withdrawModel.findById
        .mockReturnValueOnce(makeQuery(existing))
        .mockReturnValueOnce(makeQuery(existing));
      withdrawModel.findOneAndUpdate.mockReturnValue(failedUpdate);

      await expect(
        service.updateRequestWithdraw(
          { id, status: 'pending' },
          { originalname: 'slip.png' } as Express.Multer.File,
          { id: 'admin-1', label: 'Approver' },
          HQ_ACCESS,
        ),
      ).rejects.toThrow('transaction failed');

      expect(storedMediaService.deleteStored).toHaveBeenCalledWith(freshSlip);
    });

    it('given Mongo commits before reporting an unknown result > reconciles to the authoritative record and preserves referenced evidence', async () => {
      const id = new Types.ObjectId().toString();
      const freshSlip = 'https://media.example/committed-slip.png';
      const existing = bankWithdraw({ _id: id });
      const committed = bankWithdraw({
        ...existing,
        status: 'pending',
        slip_file: freshSlip,
      });
      storedMediaService.upload.mockResolvedValue(freshSlip);
      withdrawModel.findById
        .mockReturnValueOnce(makeQuery(existing))
        .mockReturnValueOnce(makeQuery(committed));
      withdrawModel.findOneAndUpdate.mockReturnValue(makeQuery(committed));
      session.withTransaction.mockImplementationOnce(
        async (work: () => Promise<void>) => {
          await work();
          throw Object.assign(new Error('commit result is unknown'), {
            errorLabels: ['UnknownTransactionCommitResult'],
          });
        },
      );

      await expect(
        service.updateRequestWithdraw(
          { id, status: 'pending' },
          { originalname: 'slip.png' } as Express.Multer.File,
          { id: 'admin-1', label: 'Approver' },
          HQ_ACCESS,
        ),
      ).resolves.toEqual(committed);

      expect(storedMediaService.deleteStored).not.toHaveBeenCalledWith(
        freshSlip,
      );
    });

    it('given the authoritative post-error read fails > preserves evidence and reports an ambiguous outcome', async () => {
      const id = new Types.ObjectId().toString();
      const freshSlip = 'https://media.example/uncertain-slip.png';
      const failedRead = makeQuery(null);
      failedRead.exec.mockRejectedValueOnce(new Error('primary unavailable'));
      storedMediaService.upload.mockResolvedValue(freshSlip);
      withdrawModel.findById.mockReturnValue(failedRead);
      session.withTransaction.mockRejectedValueOnce(
        Object.assign(new Error('commit result is unknown'), {
          errorLabels: ['UnknownTransactionCommitResult'],
        }),
      );

      await expect(
        service.updateRequestWithdraw(
          { id, status: 'pending' },
          { originalname: 'slip.png' } as Express.Multer.File,
          { id: 'admin-1', label: 'Approver' },
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({
        status: 503,
        response: expect.objectContaining({
          code: 'WITHDRAW_EVIDENCE_COMMIT_OUTCOME_UNKNOWN',
        }),
      });

      expect(storedMediaService.deleteStored).not.toHaveBeenCalled();
    });

    it('given pending coupon withdraw rejected > restores inventory and releases companion reservations once', async () => {
      const id = new Types.ObjectId().toString();
      const couponId = new Types.ObjectId();
      const redemptionId = new Types.ObjectId();
      withdrawModel.findById.mockReturnValue(
        makeQuery(bankWithdraw({ _id: id, coupon_id: couponId })),
      );
      withdrawModel.findOneAndUpdate.mockReturnValue(
        makeQuery(bankWithdraw({ _id: id, status: 'rejected' })),
      );
      withdrawModel.updateMany.mockReturnValue(
        makeQuery({ acknowledged: true, matchedCount: 1, modifiedCount: 1 }),
      );
      withdrawFeeCouponRedemptionModel.findOneAndDelete.mockReturnValue(
        makeQuery({
          _id: redemptionId,
          coupon_id: couponId,
          withdraw_id: id,
          code_snapshot: 'TESTFEE',
        }),
      );

      await service.updateRequestWithdraw(
        {
          id,
          status: 'rejected',
          rejection_reason: 'Reason recorded for the audit trail.',
        },
        undefined as never,
        { id: 'admin-1', label: 'Approver' },
        HQ_ACCESS,
      );

      expect(adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'withdraw.fee_coupon.restored',
        }),
        session,
      );
      expect(adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'withdraw.status_changed',
        }),
        session,
      );
      expect(
        withdrawFeeCouponRedemptionModel.findOneAndDelete,
      ).toHaveBeenCalled();
      expect(withdrawFeeCouponModel.updateOne).toHaveBeenCalledWith(
        { _id: couponId, quantity_used: { $gt: 0 } },
        { $inc: { quantity_used: -1 } },
        { session },
      );
      expect(withdrawModel.updateMany).toHaveBeenCalledWith(
        {
          parent_withdraw_id: expect.any(Types.ObjectId),
          mycashback_voided_at: null,
          status: 'pending',
        },
        { $set: { status: 'rejected' } },
        { session },
      );
    });

    // #3473: the release block moves into a helper the expiry job also calls.
    // The admin path must keep writing its own actor, not the job's.
    it('updateRequestWithdraw > given pending coupon withdraw rejected > then the release audits name the admin actor', async () => {
      const id = new Types.ObjectId().toString();
      const couponId = new Types.ObjectId();
      withdrawModel.findById.mockReturnValue(
        makeQuery(bankWithdraw({ _id: id, coupon_id: couponId })),
      );
      withdrawModel.findOneAndUpdate.mockReturnValue(
        makeQuery(bankWithdraw({ _id: id, status: 'rejected' })),
      );
      withdrawModel.updateMany.mockReturnValue(
        makeQuery({ acknowledged: true, matchedCount: 1, modifiedCount: 1 }),
      );
      withdrawFeeCouponRedemptionModel.findOneAndDelete.mockReturnValue(
        makeQuery({
          _id: new Types.ObjectId(),
          coupon_id: couponId,
          withdraw_id: id,
          code_snapshot: 'TESTFEE',
        }),
      );

      await service.updateRequestWithdraw(
        {
          id,
          status: 'rejected',
          rejection_reason: 'Reason recorded for the audit trail.',
        },
        undefined as never,
        { id: 'admin-1', label: 'Approver' },
        HQ_ACCESS,
      );

      for (const action of [
        'withdraw.fee_coupon.restored',
        'withdraw.status_changed',
      ]) {
        expect(adminActivity.appendRequired).toHaveBeenCalledWith(
          expect.objectContaining({
            action,
            actor_type: 'admin',
            actor_id: 'admin-1',
            actor_label: 'Approver',
          }),
          session,
        );
      }
    });

    it('updateRequestWithdraw > given reject without coupon > then does not touch redemptions', async () => {
      const id = new Types.ObjectId().toString();
      const ownerId = new Types.ObjectId();
      withdrawModel.findById.mockReturnValue(
        makeQuery(bankWithdraw({ user_id: ownerId, amount_net: 250 })),
      );
      withdrawModel.findOneAndUpdate.mockReturnValue(
        makeQuery({
          _id: id,
          status: 'rejected',
          user_id: ownerId,
          amount_net: 250,
          method: 'bank_transfer',
        }),
      );

      await service.updateRequestWithdraw(
        {
          id,
          status: 'rejected',
          rejection_reason: 'Reason recorded for the audit trail.',
        },
        undefined as never,
        { id: 'admin-1', label: 'Approver' },
        HQ_ACCESS,
      );

      expect(
        withdrawFeeCouponRedemptionModel.findOneAndDelete,
      ).not.toHaveBeenCalled();
      expect(withdrawFeeCouponModel.updateOne).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'withdraw.status_changed' }),
        session,
      );
      expect(analytics.capture).toHaveBeenCalledWith(
        'withdraw_failed',
        expect.objectContaining({ userId: String(ownerId) }),
        expect.objectContaining({
          failure_reason: 'admin_rejected',
          amount_band: '100-500',
        }),
      );
    });

    it('given a pending GoGoPass withdrawal is rejected > releases its benefit claim and appends an audit in the same transaction', async () => {
      const id = new Types.ObjectId().toString();
      const redemptionId = new Types.ObjectId();
      const membershipId = new Types.ObjectId();
      withdrawModel.findById.mockReturnValue(
        makeQuery(bankWithdraw({ _id: id })),
      );
      withdrawModel.findOneAndUpdate.mockReturnValue(
        makeQuery(bankWithdraw({ _id: id, status: 'rejected' })),
      );
      goGoPassBenefitRedemptionModel.findOneAndDelete.mockReturnValue(
        makeQuery({
          _id: redemptionId,
          benefit_key: 'withdraw_fee_waiver_v1',
          discount_amount: 20,
          membership_id: membershipId,
          period_end: new Date('2026-09-01T00:00:00.000Z'),
          period_start: new Date('2026-08-01T00:00:00.000Z'),
          slot: 1,
          withdraw_id: new Types.ObjectId(id),
        }),
      );

      await service.updateRequestWithdraw(
        {
          id,
          status: 'rejected',
          rejection_reason: 'Reason recorded for the audit trail.',
        },
        undefined as never,
        { id: 'admin-1', label: 'Approver' },
        HQ_ACCESS,
      );

      expect(
        goGoPassBenefitRedemptionModel.findOneAndDelete,
      ).toHaveBeenCalledWith(
        { withdraw_id: expect.any(Types.ObjectId) },
        { session },
      );
      expect(adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'withdraw.gogopass_benefit.released',
          entity_id: id,
          metadata: expect.objectContaining({
            benefit_key: 'withdraw_fee_waiver_v1',
            discount_amount: 20,
            membership_id: membershipId.toHexString(),
            redemption_id: redemptionId.toHexString(),
            slot: 1,
          }),
        }),
        session,
      );
    });

    it('updateRequestWithdraw > given already-rejected status replay > then does not emit withdraw_failed', async () => {
      const id = new Types.ObjectId().toString();
      withdrawModel.findById.mockReturnValue(
        makeQuery(bankWithdraw({ status: 'rejected' })),
      );

      await service.updateRequestWithdraw(
        {
          id,
          status: 'rejected',
          rejection_reason: 'Reason recorded for the audit trail.',
        },
        undefined as never,
        { id: 'admin-1', label: 'Approver' },
        HQ_ACCESS,
      );

      expect(analytics.capture).not.toHaveBeenCalled();
      expect(
        goGoPassBenefitRedemptionModel.findOneAndDelete,
      ).not.toHaveBeenCalled();
    });

    it.each(['approved', 'paid'])(
      'given a %s withdrawal > rejects a late rejection without releasing a GoGoPass claim',
      async (status) => {
        const id = new Types.ObjectId().toString();
        withdrawModel.findById.mockReturnValue(
          makeQuery(bankWithdraw({ _id: id, status })),
        );

        await expect(
          service.updateRequestWithdraw(
            {
              id,
              status: 'rejected',
              rejection_reason: 'Reason recorded for the audit trail.',
            },
            undefined as never,
            { id: 'admin-1', label: 'Approver' },
            HQ_ACCESS,
          ),
        ).rejects.toMatchObject({ status: 409 });

        expect(
          goGoPassBenefitRedemptionModel.findOneAndDelete,
        ).not.toHaveBeenCalled();
      },
    );

    it('updateRequestWithdraw > given already-rejected coupon withdraw > then does not double-restore', async () => {
      const id = new Types.ObjectId().toString();
      const couponId = new Types.ObjectId();
      withdrawModel.findById.mockReturnValue(
        makeQuery(bankWithdraw({ status: 'rejected', coupon_id: couponId })),
      );
      await service.updateRequestWithdraw(
        {
          id,
          status: 'rejected',
          rejection_reason: 'Reason recorded for the audit trail.',
        },
        undefined as never,
        { id: 'admin-1', label: 'Approver' },
        HQ_ACCESS,
      );

      expect(
        withdrawFeeCouponRedemptionModel.findOneAndDelete,
      ).not.toHaveBeenCalled();
      expect(withdrawFeeCouponModel.updateOne).not.toHaveBeenCalled();
    });

    // The member is told their bank withdrawal was approved. This is a money
    // path, so the notification may only follow a committed transition, must
    // fire once, and can never fail, roll back or hold up the approval.
    describe('member approval notification', () => {
      const flushMicrotasks = () =>
        new Promise<void>((resolve) => setImmediate(resolve));

      const arrangeApproval = (overrides: Record<string, unknown> = {}) => {
        const id = new Types.ObjectId().toString();
        const ownerId = new Types.ObjectId();
        withdrawModel.findById.mockReturnValue(
          makeQuery(
            bankWithdraw({
              _id: id,
              user_id: ownerId,
              slip_file: 'stored-evidence',
              ...overrides,
            }),
          ),
        );
        userModel.findOneAndUpdate.mockReturnValue(
          makeQuery({ _id: ownerId, wallet_frozen: false }),
        );
        const approved = bankWithdraw({
          _id: id,
          user_id: ownerId,
          status: 'approved',
          slip_file: 'stored-evidence',
          amount_net: 250,
          currency: 'THB',
        });
        withdrawModel.findOneAndUpdate.mockReturnValue(makeQuery(approved));
        return { id, ownerId, approved };
      };

      const approve = (id: string) =>
        service.updateRequestWithdraw(
          { id, status: 'approved' },
          undefined as never,
          { id: 'admin-1', label: 'Approver' },
          HQ_ACCESS,
        );

      it('given a pending bank withdrawal is approved > then withdrawal.approved fires once, after the transaction commits', async () => {
        const { id, ownerId } = arrangeApproval();
        let dispatchedInsideTransaction = -1;
        session.withTransaction.mockImplementationOnce(
          async (work: () => Promise<void>) => {
            await work();
            // Still inside the transaction: nothing may have been sent yet.
            dispatchedInsideTransaction =
              notifications.dispatch.mock.calls.length;
          },
        );

        await approve(id);
        await flushMicrotasks();

        expect(dispatchedInsideTransaction).toBe(0);
        expect(notifications.dispatch).toHaveBeenCalledTimes(1);
        expect(notifications.dispatch).toHaveBeenCalledWith({
          userId: String(ownerId),
          event: 'withdrawal.approved',
          occurrenceId: id,
          vars: {
            amount: '250.00',
            currency: 'THB',
            method: 'bank_transfer',
            reference: id,
          },
        });
        expect(
          notifications.dispatch.mock.invocationCallOrder[0],
        ).toBeGreaterThan(
          withdrawModel.findOneAndUpdate.mock.invocationCallOrder[0],
        );
      });

      it('given the notification rejects > then the approval still resolves with the approved record', async () => {
        const { id } = arrangeApproval();
        notifications.dispatch.mockRejectedValue(new Error('mail down'));

        const result = await approve(id);
        await flushMicrotasks();

        expect(result).toMatchObject({ _id: id, status: 'approved' });
        expect(notifications.dispatch).toHaveBeenCalledTimes(1);
      });

      it('given the notification throws synchronously > then the approval still resolves', async () => {
        const { id } = arrangeApproval();
        notifications.dispatch.mockImplementation(() => {
          throw new Error('dispatcher exploded');
        });

        await expect(approve(id)).resolves.toMatchObject({
          status: 'approved',
        });
        await flushMicrotasks();
      });

      it('given the notification never settles > then the approval is not delayed by it', async () => {
        const { id } = arrangeApproval();
        notifications.dispatch.mockReturnValue(new Promise(() => undefined));

        // Would time out if the approval awaited the dispatch.
        await expect(approve(id)).resolves.toMatchObject({
          status: 'approved',
        });
      });

      it('given the approval write loses the race > then nothing is dispatched', async () => {
        const { id } = arrangeApproval();
        withdrawModel.findOneAndUpdate.mockReturnValue(makeQuery(null));

        await expect(approve(id)).rejects.toMatchObject({ status: 409 });
        await flushMicrotasks();

        expect(notifications.dispatch).not.toHaveBeenCalled();
      });

      it('given the row is already approved > then a replayed approval sends nothing', async () => {
        const { id } = arrangeApproval({ status: 'approved' });

        await approve(id);
        await flushMicrotasks();

        expect(notifications.dispatch).not.toHaveBeenCalled();
      });

      it('given a legacy completed row is normalised to approved > then the member is not told again', async () => {
        const { id } = arrangeApproval({ status: 'completed' });

        await approve(id);
        await flushMicrotasks();

        // The money left long ago; this is a vocabulary fix, not an approval.
        expect(notifications.dispatch).not.toHaveBeenCalled();
      });

      it('given a rejection > then withdrawal.approved is not dispatched', async () => {
        const id = new Types.ObjectId().toString();
        withdrawModel.findById.mockReturnValue(
          makeQuery(bankWithdraw({ _id: id })),
        );
        withdrawModel.findOneAndUpdate.mockReturnValue(
          makeQuery(bankWithdraw({ _id: id, status: 'rejected' })),
        );

        await service.updateRequestWithdraw(
          {
            id,
            status: 'rejected',
            rejection_reason: 'Account name does not match the member.',
          },
          undefined as never,
          { id: 'admin-1', label: 'Reviewer' },
          HQ_ACCESS,
        );
        await flushMicrotasks();

        expect(notifications.dispatch).not.toHaveBeenCalledWith(
          expect.objectContaining({ event: 'withdrawal.approved' }),
        );
      });
    });

    /*
     * #3113 slice D. Founder decision Q2 (2026-10-03): when the bank sends a
     * confirmed transfer back, the member gets a full refund and restore. The
     * whole amount, fee included, goes back to Available (`returned` is not in
     * the reserved set), the fee coupon or GoGoPass waiver slot is restored the
     * same way as a reject, the payout method is flagged for the member to fix,
     * and the balance is restored exactly once even under a double-submit.
     */
    describe('transfer returned (#3113)', () => {
      const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
      const evidence = {
        originalname: 'bank-return.png',
      } as Express.Multer.File;
      const uploadedEvidence =
        'https://storage.googleapis.com/gogocash-catalog-staging/withdraw-slips/slip.png';
      const dispatchedEvents = () =>
        notifications.dispatch.mock.calls.map(
          ([input]: [{ event: string }]) => input.event,
        );

      const arrangeReturnable = (input: {
        id: string;
        ownerId?: Types.ObjectId;
        status?: string;
        row?: Record<string, unknown>;
        companions?: Array<Record<string, unknown>>;
        companionMatched?: number;
      }) => {
        const ownerId = input.ownerId ?? new Types.ObjectId();
        const row = bankWithdraw({
          _id: new Types.ObjectId(input.id),
          user_id: ownerId,
          status: input.status ?? 'approved',
          slip_file: 'stored-payout-slip',
          account_number: '1234567890',
          amount_total: 100,
          amount_net: 100,
          currency: 'THB',
          withdraw_fee_final: 20,
          ...input.row,
        });
        withdrawModel.findById.mockReturnValue(makeQuery(row));
        withdrawModel.find.mockReturnValue(makeQuery(input.companions ?? []));
        const matched =
          input.companionMatched ?? (input.companions ?? []).length;
        withdrawModel.updateMany.mockReturnValue(
          makeQuery({
            acknowledged: true,
            matchedCount: matched,
            modifiedCount: matched,
          }),
        );
        withdrawModel.findOneAndUpdate.mockReturnValue(
          makeQuery({ ...row, status: 'returned' }),
        );
        // The member saved the returned account as a payout method.
        const methodId = new Types.ObjectId();
        withdrawMethodModel.find.mockReturnValue(
          makeQuery([
            {
              _id: methodId,
              account_no: (row as { account_number?: unknown }).account_number,
            },
          ]),
        );
        return { ownerId, row, methodId };
      };

      const returnTransfer = (
        id: string,
        extra: Record<string, unknown> = {},
      ) =>
        service.updateRequestWithdraw(
          {
            id,
            status: 'returned',
            return_reason: '  KBank returned it: account closed.  ',
            ...extra,
          } as never,
          evidence,
          { id: 'admin-9', label: 'Accountant' },
          HQ_ACCESS,
        );

      it('given a merged owner > the return is still recorded, because money coming back is not a payout (#5441)', async () => {
        const id = new Types.ObjectId().toString();
        const { ownerId } = arrangeReturnable({ id });
        userModel.findOne.mockReturnValue(
          makeQuery({
            _id: ownerId,
            merged_into_user_id: new Types.ObjectId(),
          }),
        );

        await returnTransfer(id);

        // Only the serialisation bump, with no NOT_MERGED: refusing would
        // leave a transfer the bank already sent back unrecorded.
        expect(userModel.updateOne).toHaveBeenCalledWith(
          { _id: ownerId },
          { $inc: { withdraw_lock_seq: 1 } },
          { session },
        );
        expect(userModel.findOne).not.toHaveBeenCalled();
        expect(withdrawModel.findOneAndUpdate).toHaveBeenCalled();
      });

      it('given no return reason > then it is refused before the upload or any database work', async () => {
        const id = new Types.ObjectId().toString();
        arrangeReturnable({ id });

        await expect(
          service.updateRequestWithdraw(
            { id, status: 'returned' } as never,
            evidence,
            { id: 'admin-9', label: 'Accountant' },
            HQ_ACCESS,
          ),
        ).rejects.toMatchObject({
          status: 400,
          message: 'A reason is required when marking a transfer as returned.',
        });

        expect(storedMediaService.upload).not.toHaveBeenCalled();
        expect(connection.startSession).not.toHaveBeenCalled();
      });

      it('given no evidence file > then it is refused before any database work', async () => {
        const id = new Types.ObjectId().toString();
        arrangeReturnable({ id });

        await expect(
          service.updateRequestWithdraw(
            {
              id,
              status: 'returned',
              return_reason: 'Account closed.',
            } as never,
            undefined as never,
            { id: 'admin-9', label: 'Accountant' },
            HQ_ACCESS,
          ),
        ).rejects.toMatchObject({
          status: 400,
          message: 'Attach the bank evidence that the transfer was returned.',
        });

        expect(connection.startSession).not.toHaveBeenCalled();
      });

      it.each([
        'pending',
        'awaiting_payout_details',
        'rejected',
        'paid',
        'completed',
      ])(
        'given a %s row > then returned is refused, nothing is restored, and the uploaded evidence is deleted',
        async (status) => {
          const id = new Types.ObjectId().toString();
          arrangeReturnable({
            id,
            status,
            row: { coupon_id: new Types.ObjectId() },
          });

          await expect(returnTransfer(id)).rejects.toMatchObject({
            status: 409,
          });
          await flush();

          expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
          expect(
            withdrawFeeCouponRedemptionModel.findOneAndDelete,
          ).not.toHaveBeenCalled();
          expect(
            goGoPassBenefitRedemptionModel.findOneAndDelete,
          ).not.toHaveBeenCalled();
          expect(withdrawMethodModel.updateMany).not.toHaveBeenCalled();
          expect(notifications.dispatch).not.toHaveBeenCalled();
          expect(storedMediaService.deleteStored).toHaveBeenCalledWith(
            uploadedEvidence,
          );
        },
      );

      it('given an approved bank transfer > then a conditional update on status returns it with reason and evidence, never touching the payout slip', async () => {
        const id = new Types.ObjectId().toString();
        arrangeReturnable({
          id,
          row: { mycashback_companion_amount: 40 },
          companions: [
            {
              amount_net: 40,
              amount_total: 40,
              status: 'approved',
              mycashback_voided_at: null,
            },
          ],
        });

        await returnTransfer(id, {
          payout_correction_note: '  Please add a different account.  ',
        });

        const [filter, update] = withdrawModel.findOneAndUpdate.mock.calls[0];
        // The CAS is on the status the row was read in: a second click that
        // read the same `approved` row matches nothing.
        expect(String(filter._id)).toBe(id);
        expect(filter.status).toBe('approved');
        expect(update.$set).toMatchObject({
          status: 'returned',
          return_reason: 'KBank returned it: account closed.',
          return_evidence_file: uploadedEvidence,
          returned_by: 'admin-9',
          returned_at: expect.any(Date),
          payout_correction_fields: ['account_number'],
          payout_correction_note: 'Please add a different account.',
          payout_correction_requested_by: 'admin-9',
          payout_correction_requested_at: expect.any(Date),
        });
        expect(update.$set).not.toHaveProperty('slip_file');
        // The MyCashback leg comes back with the GoGoCash leg.
        expect(withdrawModel.updateMany).toHaveBeenCalledWith(
          expect.objectContaining({
            parent_withdraw_id: expect.any(Types.ObjectId),
            mycashback_voided_at: null,
            status: 'approved',
          }),
          { $set: expect.objectContaining({ status: 'returned' }) },
          { session },
        );
        // No payout lock (nothing is being paid, so a frozen wallet does not
        // stop it), but the member's withdraw lock is bumped so a concurrent
        // createBankTransfer serialises behind the return and sees its block.
        expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(userModel.updateOne).toHaveBeenCalledWith(
          { _id: expect.any(Types.ObjectId) },
          { $inc: { withdraw_lock_seq: 1 } },
          { session },
        );
        // Audited with the actor and the reason.
        expect(adminActivity.appendRequired).toHaveBeenCalledWith(
          expect.objectContaining({
            actor_id: 'admin-9',
            action: 'withdraw.status_changed',
            metadata: expect.objectContaining({
              from: 'approved',
              to: 'returned',
              return_reason: 'KBank returned it: account closed.',
            }),
          }),
          session,
        );
      });

      it('given admin-named fields > then the member is asked to fix exactly those', async () => {
        const id = new Types.ObjectId().toString();
        arrangeReturnable({ id });

        await returnTransfer(id, {
          payout_correction_fields: 'account_name,bank_name',
        });

        const [, update] = withdrawModel.findOneAndUpdate.mock.calls[0];
        expect(update.$set.payout_correction_fields).toEqual([
          'account_name',
          'bank_name',
        ]);
      });

      it('given a coupon and a GoGoPass waiver > then both are restored exactly once, as a reject restores them', async () => {
        const id = new Types.ObjectId().toString();
        const couponId = new Types.ObjectId();
        arrangeReturnable({ id, row: { coupon_id: couponId } });
        withdrawFeeCouponRedemptionModel.findOneAndDelete.mockReturnValue(
          makeQuery({
            _id: new Types.ObjectId(),
            coupon_id: couponId,
            withdraw_id: id,
            code_snapshot: 'FREEWD12',
          }),
        );
        goGoPassBenefitRedemptionModel.findOneAndDelete.mockReturnValue(
          makeQuery({
            _id: new Types.ObjectId(),
            benefit_key: 'withdraw_fee_waiver_v1',
            discount_amount: 20,
            membership_id: new Types.ObjectId(),
            period_end: new Date('2026-11-01T00:00:00.000Z'),
            period_start: new Date('2026-10-01T00:00:00.000Z'),
            slot: 1,
            withdraw_id: new Types.ObjectId(id),
          }),
        );

        await returnTransfer(id);

        expect(
          withdrawFeeCouponRedemptionModel.findOneAndDelete,
        ).toHaveBeenCalledTimes(1);
        expect(withdrawFeeCouponModel.updateOne).toHaveBeenCalledTimes(1);
        expect(withdrawFeeCouponModel.updateOne).toHaveBeenCalledWith(
          { _id: couponId, quantity_used: { $gt: 0 } },
          { $inc: { quantity_used: -1 } },
          { session },
        );
        expect(
          goGoPassBenefitRedemptionModel.findOneAndDelete,
        ).toHaveBeenCalledTimes(1);
        expect(adminActivity.appendRequired).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'withdraw.fee_coupon.restored',
            summary: 'Restored fee coupon FREEWD12 after a returned transfer',
          }),
          session,
        );
        expect(adminActivity.appendRequired).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'withdraw.gogopass_benefit.released',
            summary:
              'Released GoGoPass benefit slot 1 after a returned transfer',
          }),
          session,
        );
      });

      it('given the returned account is a saved payout method > then that method is flagged for the member to fix', async () => {
        const id = new Types.ObjectId().toString();
        const { ownerId, methodId } = arrangeReturnable({ id });

        await returnTransfer(id);

        expect(withdrawMethodModel.updateMany).toHaveBeenCalledTimes(1);
        expect(withdrawMethodModel.updateMany).toHaveBeenCalledWith(
          { _id: { $in: [methodId] }, user_id: ownerId },
          {
            $set: {
              needs_update_at: expect.any(Date),
              needs_update_reason: 'transfer_returned',
            },
          },
          { session },
        );
      });

      // A legacy saved method can hold the number with the separators the
      // member typed. It is the same account, so it is flagged too; another
      // account is not.
      it('given the saved method holds the returned number with separators > then it is flagged and an unrelated method is not', async () => {
        const id = new Types.ObjectId().toString();
        const { ownerId } = arrangeReturnable({ id });
        const sameAccount = new Types.ObjectId();
        withdrawMethodModel.find.mockReturnValue(
          makeQuery([
            { _id: sameAccount, account_no: '123-456 7890' },
            { _id: new Types.ObjectId(), account_no: '9999999999' },
          ]),
        );

        await returnTransfer(id);

        const [findFilter] = withdrawMethodModel.find.mock.calls[0];
        expect(findFilter).toEqual({ user_id: ownerId });
        expect(withdrawMethodModel.updateMany).toHaveBeenCalledTimes(1);
        const [filter] = withdrawMethodModel.updateMany.mock.calls[0];
        expect(filter).toEqual({
          _id: { $in: [sameAccount] },
          user_id: ownerId,
        });
      });

      // The reverse: the withdrawal snapshot kept the separators the member
      // typed and the saved method holds plain digits.
      it('given the returned row holds the number with separators and the saved method plain digits > then the method is flagged', async () => {
        const id = new Types.ObjectId().toString();
        const { ownerId } = arrangeReturnable({
          id,
          row: { account_number: '123-456-7890' },
        });
        const plainMethod = new Types.ObjectId();
        withdrawMethodModel.find.mockReturnValue(
          makeQuery([
            { _id: plainMethod, account_no: '1234567890' },
            { _id: new Types.ObjectId(), account_no: '1234567899' },
          ]),
        );

        await returnTransfer(id);

        expect(withdrawMethodModel.updateMany).toHaveBeenCalledTimes(1);
        expect(withdrawMethodModel.updateMany).toHaveBeenCalledWith(
          { _id: { $in: [plainMethod] }, user_id: ownerId },
          {
            $set: {
              needs_update_at: expect.any(Date),
              needs_update_reason: 'transfer_returned',
            },
          },
          { session },
        );
      });

      // PromptPay phone ids: the app saves the 9-digit code a member types
      // ('812345678') and a withdrawal can carry the 10-digit mobile. Same
      // phone, so the saved method is flagged. Bank accounts stay digits-only.
      it('given a returned PromptPay phone and the method saved as the 9-digit code > then the method is flagged; another phone is not', async () => {
        const id = new Types.ObjectId().toString();
        const { ownerId } = arrangeReturnable({
          id,
          row: { account_number: '0812345678', bank_name: 'PromptPay (Phone)' },
        });
        const promptPayMethod = new Types.ObjectId();
        withdrawMethodModel.find.mockReturnValue(
          makeQuery([
            {
              _id: promptPayMethod,
              account_no: '812345678',
              bank_name: 'PromptPay (Phone)',
            },
            {
              _id: new Types.ObjectId(),
              account_no: '0812345679',
              bank_name: 'PromptPay (Phone)',
            },
          ]),
        );

        await returnTransfer(id);

        expect(withdrawMethodModel.updateMany).toHaveBeenCalledTimes(1);
        const [filter] = withdrawMethodModel.updateMany.mock.calls[0];
        expect(filter).toEqual({
          _id: { $in: [promptPayMethod] },
          user_id: ownerId,
        });
      });

      it('given a returned bank account > then a saved bank account missing only a leading 0 is a different account', async () => {
        const id = new Types.ObjectId().toString();
        arrangeReturnable({
          id,
          row: { account_number: '0812345678', bank_name: 'KBANK' },
        });
        withdrawMethodModel.find.mockReturnValue(
          makeQuery([
            {
              _id: new Types.ObjectId(),
              account_no: '812345678',
              bank_name: 'KBANK',
            },
          ]),
        );

        await returnTransfer(id);

        expect(withdrawMethodModel.updateMany).not.toHaveBeenCalled();
      });

      // A companion carries no correction ask and is returned only with its
      // parent. Recording it alone would release the MyCashback half while
      // the parent stays approved, so that money could be withdrawn twice.
      it('given a MyCashback companion row > then returned is refused on it alone, nothing is written, and the uploaded evidence is deleted', async () => {
        const id = new Types.ObjectId().toString();
        arrangeReturnable({
          id,
          row: {
            parent_withdraw_id: new Types.ObjectId(),
            coupon_id: new Types.ObjectId(),
          },
        });

        await expect(returnTransfer(id)).rejects.toMatchObject({
          status: 409,
          message:
            'Record the return on the main withdrawal; the MyCashback half comes back with it.',
        });
        await flush();

        expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(withdrawModel.updateMany).not.toHaveBeenCalled();
        expect(
          withdrawFeeCouponRedemptionModel.findOneAndDelete,
        ).not.toHaveBeenCalled();
        expect(
          goGoPassBenefitRedemptionModel.findOneAndDelete,
        ).not.toHaveBeenCalled();
        expect(withdrawMethodModel.updateMany).not.toHaveBeenCalled();
        expect(adminActivity.appendRequired).not.toHaveBeenCalled();
        expect(notifications.dispatch).not.toHaveBeenCalled();
        expect(storedMediaService.deleteStored).toHaveBeenCalledWith(
          uploadedEvidence,
        );
      });

      it('given a concurrent double-submit > then only one wins: one restore, one flag, one notice, and the loser gets a 409', async () => {
        const id = new Types.ObjectId().toString();
        const couponId = new Types.ObjectId();
        const { row } = arrangeReturnable({
          id,
          row: { coupon_id: couponId },
        });
        withdrawFeeCouponRedemptionModel.findOneAndDelete.mockReturnValue(
          makeQuery({
            _id: new Types.ObjectId(),
            coupon_id: couponId,
            withdraw_id: id,
            code_snapshot: 'FREEWD12',
          }),
        );
        // Both requests read `approved`; the conditional update on status lets
        // exactly one of them through.
        withdrawModel.findOneAndUpdate
          .mockReset()
          .mockReturnValueOnce(makeQuery({ ...row, status: 'returned' }))
          .mockReturnValueOnce(makeQuery(null));

        const results = await Promise.allSettled([
          returnTransfer(id),
          returnTransfer(id),
        ]);
        await flush();

        expect(results.map((r) => r.status).sort()).toEqual([
          'fulfilled',
          'rejected',
        ]);
        const loser = results.find(
          (r) => r.status === 'rejected',
        ) as PromiseRejectedResult;
        expect(loser.reason).toMatchObject({ status: 409 });
        expect(withdrawFeeCouponModel.updateOne).toHaveBeenCalledTimes(1);
        expect(withdrawMethodModel.updateMany).toHaveBeenCalledTimes(1);
        expect(dispatchedEvents()).toEqual(['withdrawal.returned']);
        expect(
          adminActivity.appendRequired.mock.calls.filter(
            ([event]) => event.action === 'withdraw.status_changed',
          ),
        ).toHaveLength(1);
      });

      it('given an already-returned replay > then it is a no-op: nothing restored, flagged or sent again', async () => {
        const id = new Types.ObjectId().toString();
        arrangeReturnable({
          id,
          status: 'returned',
          row: { coupon_id: new Types.ObjectId() },
        });

        await returnTransfer(id);
        await flush();
        expect(userModel.updateOne).not.toHaveBeenCalled();

        expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(withdrawFeeCouponModel.updateOne).not.toHaveBeenCalled();
        expect(withdrawMethodModel.updateMany).not.toHaveBeenCalled();
        expect(notifications.dispatch).not.toHaveBeenCalled();
        // Nothing references the replay's upload, so it is not left behind.
        expect(storedMediaService.deleteStored).toHaveBeenCalledWith(
          uploadedEvidence,
        );
      });

      it('given the commit > then the member gets one withdrawal.returned notice for the transfer amount, without the admin reason', async () => {
        const id = new Types.ObjectId().toString();
        const { ownerId } = arrangeReturnable({ id });

        await returnTransfer(id);
        await flush();

        expect(notifications.dispatch).toHaveBeenCalledTimes(1);
        expect(notifications.dispatch).toHaveBeenCalledWith({
          userId: String(ownerId),
          event: 'withdrawal.returned',
          occurrenceId: id,
          vars: {
            amount: '80.00',
            currency: 'THB',
            method: 'bank_transfer',
            reference: id,
          },
        });
        expect(JSON.stringify(notifications.dispatch.mock.calls)).not.toContain(
          'account closed',
        );
      });

      it('given the notice dispatch rejects > then the committed return still resolves', async () => {
        const id = new Types.ObjectId().toString();
        arrangeReturnable({ id });
        notifications.dispatch.mockRejectedValue(new Error('mail down'));

        await expect(returnTransfer(id)).resolves.toMatchObject({
          status: 'returned',
        });
        await flush();
      });

      it('given a live MyCashback half that does not come back with the parent > then the whole return is refused', async () => {
        const id = new Types.ObjectId().toString();
        arrangeReturnable({
          id,
          row: { mycashback_companion_amount: 40 },
          companions: [
            {
              amount_net: 40,
              amount_total: 40,
              status: 'approved',
              mycashback_voided_at: null,
            },
          ],
          companionMatched: 0,
        });

        await expect(returnTransfer(id)).rejects.toMatchObject({
          status: 409,
        });
        await flush();

        expect(withdrawMethodModel.updateMany).not.toHaveBeenCalled();
        expect(notifications.dispatch).not.toHaveBeenCalled();
      });

      // A live MyCashback half in any other status (here `paid` through its
      // own settlement) would not match the companion update, so the parent
      // would come back while that half stayed reserved: the member short by
      // its amount. Refused before anything is written.
      it('given a live MyCashback half in a different status from the parent > then the return is refused before any write', async () => {
        const id = new Types.ObjectId().toString();
        const couponId = new Types.ObjectId();
        arrangeReturnable({
          id,
          row: { mycashback_companion_amount: 40, coupon_id: couponId },
          companions: [
            {
              amount_net: 40,
              amount_total: 40,
              status: 'paid',
              mycashback_voided_at: null,
            },
          ],
          companionMatched: 0,
        });

        await expect(returnTransfer(id)).rejects.toMatchObject({
          status: 409,
        });
        await flush();

        expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(withdrawModel.updateMany).not.toHaveBeenCalled();
        expect(
          withdrawFeeCouponRedemptionModel.findOneAndDelete,
        ).not.toHaveBeenCalled();
        expect(withdrawMethodModel.updateMany).not.toHaveBeenCalled();
        expect(notifications.dispatch).not.toHaveBeenCalled();
        expect(storedMediaService.deleteStored).toHaveBeenCalledWith(
          uploadedEvidence,
        );
      });

      it('given a MyCashback half already released > then the return goes ahead and leaves that half alone', async () => {
        const id = new Types.ObjectId().toString();
        arrangeReturnable({
          id,
          companions: [
            {
              amount_net: 40,
              amount_total: 40,
              status: 'rejected',
              mycashback_voided_at: null,
            },
          ],
          companionMatched: 0,
        });

        await expect(returnTransfer(id)).resolves.toMatchObject({
          status: 'returned',
        });
        await flush();

        // The released half never reached the bank, so it is not part of what
        // came back: GGC 100 - fee 20, without the rejected 40.
        expect(notifications.dispatch).toHaveBeenCalledTimes(1);
        expect(notifications.dispatch.mock.calls[0][0].vars.amount).toBe(
          '80.00',
        );
      });

      it('given a MyCashback half that came back with the parent > then the notice amount includes it', async () => {
        const id = new Types.ObjectId().toString();
        arrangeReturnable({
          id,
          row: { mycashback_companion_amount: 40 },
          companions: [
            {
              amount_net: 40,
              amount_total: 40,
              status: 'approved',
              mycashback_voided_at: null,
            },
          ],
        });

        await returnTransfer(id);
        await flush();

        expect(notifications.dispatch.mock.calls[0][0].vars.amount).toBe(
          '120.00',
        );
      });
    });

    /*
     * #3113 slice A. A bank-transfer member whose request is rejected heard
     * nothing: this path notified only the approval. The notice goes out after
     * the commit, once per withdrawal (the withdraw id is the occurrence id),
     * and never carries the admin-only rejection_reason.
     */
    /*
     * #3113, owner decision 2 Oct 2026: "requested by" and "approved by" must
     * be two different people. The admin's sign-in email is the only link to
     * a member account, so an admin may not approve, pay or return a
     * withdrawal whose member has the same email. Refused before any write.
     */
    describe('two-person approval (#3113)', () => {
      const ownerEmail = 'Owner+payouts@GoGoCash.co';
      const arrange = (status: string) => {
        const id = new Types.ObjectId().toString();
        const ownerId = new Types.ObjectId();
        const row = bankWithdraw({
          _id: new Types.ObjectId(id),
          user_id: ownerId,
          status,
          slip_file: 'stored-payout-slip',
          account_number: '1234567890',
          amount_total: 100,
          amount_net: 100,
          currency: 'THB',
          withdraw_fee_final: 20,
        });
        withdrawModel.findById.mockReturnValue(makeQuery(row));
        withdrawModel.find.mockReturnValue(makeQuery([]));
        withdrawModel.updateMany.mockReturnValue(
          makeQuery({ acknowledged: true, matchedCount: 0, modifiedCount: 0 }),
        );
        userModel.findById.mockReturnValue(
          makeQuery({ _id: ownerId, market: 'TH', email: ownerEmail }),
        );
        userModel.findOneAndUpdate.mockReturnValue(
          makeQuery({ _id: ownerId, wallet_frozen: false }),
        );
        return { id, row };
      };
      const self = {
        id: 'admin-1',
        label: 'Owner',
        email: 'owner@gogocash.co',
      };
      const colleague = {
        id: 'admin-2',
        label: 'Accountant',
        email: 'accounts@gogocash.co',
      };

      it.each([
        ['approved', 'pending', undefined],
        ['returned', 'approved', { return_reason: 'Account closed.' }],
      ] as const)(
        'given the member is the approving admin > then %s is refused with 403 and nothing is written',
        async (next, from, extra) => {
          const { id, row } = arrange(from);
          withdrawModel.findOneAndUpdate.mockReturnValue(
            makeQuery({ ...row, status: next }),
          );

          await expect(
            service.updateRequestWithdraw(
              { id, status: next, ...(extra ?? {}) } as never,
              { originalname: 'evidence.png' } as Express.Multer.File,
              self,
              HQ_ACCESS,
            ),
          ).rejects.toMatchObject({
            status: 403,
            message: SELF_APPROVAL_FORBIDDEN_MESSAGE,
          });

          expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
          expect(withdrawModel.updateMany).not.toHaveBeenCalled();
          expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
          expect(adminActivity.appendRequired).not.toHaveBeenCalled();
          // The upload that preceded the refusal is not left behind.
          expect(storedMediaService.deleteStored).toHaveBeenCalledTimes(1);
        },
      );

      it('given another admin > then the approval goes ahead', async () => {
        const { id, row } = arrange('pending');
        withdrawModel.findOneAndUpdate.mockReturnValue(
          makeQuery({ ...row, status: 'approved' }),
        );

        await expect(
          service.updateRequestWithdraw(
            { id, status: 'approved' },
            undefined as never,
            colleague,
            HQ_ACCESS,
          ),
        ).resolves.toMatchObject({ status: 'approved' });
      });

      it('given the member is the admin > then a rejection, which moves no money to anyone, is still allowed', async () => {
        const { id, row } = arrange('pending');
        withdrawModel.findOneAndUpdate.mockReturnValue(
          makeQuery({ ...row, status: 'rejected' }),
        );

        await expect(
          service.updateRequestWithdraw(
            { id, status: 'rejected', rejection_reason: 'Duplicate.' },
            undefined as never,
            self,
            HQ_ACCESS,
          ),
        ).resolves.toMatchObject({ status: 'rejected' });
      });
    });

    describe('rejection notices (#3113)', () => {
      const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
      const arrangeTransition = (input: {
        id: string;
        ownerId: Types.ObjectId;
        from: string;
        to: string;
        row?: Record<string, unknown>;
      }) => {
        const row = bankWithdraw({
          _id: new Types.ObjectId(input.id),
          user_id: input.ownerId,
          status: input.from,
          slip_file: 'stored-evidence',
          amount_total: 100,
          amount_net: 100,
          currency: 'THB',
          withdraw_fee_final: 20,
          ...input.row,
        });
        withdrawModel.findById.mockReturnValue(makeQuery(row));
        withdrawModel.find.mockReturnValue(makeQuery([]));
        withdrawModel.updateMany.mockReturnValue(
          makeQuery({ acknowledged: true, matchedCount: 0, modifiedCount: 0 }),
        );
        withdrawModel.findOneAndUpdate.mockReturnValue(
          makeQuery({ ...row, status: input.to }),
        );
        return row;
      };

      it('given pending -> rejected > then sends withdrawal.rejected without the admin-only rejection reason', async () => {
        const id = new Types.ObjectId().toString();
        const ownerId = new Types.ObjectId();
        arrangeTransition({ id, ownerId, from: 'pending', to: 'rejected' });

        await service.updateRequestWithdraw(
          {
            id,
            status: 'rejected',
            rejection_reason: 'Internal: account name mismatch on KBank.',
          },
          undefined as never,
          { id: 'admin-1', label: 'Reviewer' },
          HQ_ACCESS,
        );
        await flush();

        expect(notifications.dispatch).toHaveBeenCalledTimes(1);
        expect(notifications.dispatch).toHaveBeenCalledWith({
          userId: String(ownerId),
          event: 'withdrawal.rejected',
          occurrenceId: id,
          vars: {
            amount: '80.00',
            currency: 'THB',
            method: 'bank_transfer',
            reference: id,
          },
        });
        expect(JSON.stringify(notifications.dispatch.mock.calls)).not.toContain(
          'account name mismatch',
        );
      });

      it('given awaiting_payout_details -> rejected > then the member is told the request ended', async () => {
        const id = new Types.ObjectId().toString();
        arrangeTransition({
          id,
          ownerId: new Types.ObjectId(),
          from: 'awaiting_payout_details',
          to: 'rejected',
        });

        await service.updateRequestWithdraw(
          { id, status: 'rejected', rejection_reason: 'Member never replied.' },
          undefined as never,
          { id: 'admin-1', label: 'Reviewer' },
          HQ_ACCESS,
        );
        await flush();

        expect(notifications.dispatch).toHaveBeenCalledTimes(1);
        expect(notifications.dispatch.mock.calls[0][0].event).toBe(
          'withdrawal.rejected',
        );
      });

      it('given pending -> awaiting_payout_details > then sends no rejected notice', async () => {
        const id = new Types.ObjectId().toString();
        arrangeTransition({
          id,
          ownerId: new Types.ObjectId(),
          from: 'pending',
          to: 'awaiting_payout_details',
        });

        await service.updateRequestWithdraw(
          {
            id,
            status: 'awaiting_payout_details',
            payout_correction_fields: ['account_number'],
          },
          undefined as never,
          { id: 'admin-1', label: 'Reviewer' },
          HQ_ACCESS,
        );
        await flush();

        expect(notifications.dispatch).not.toHaveBeenCalled();
      });

      it('given a no-op rejected -> rejected replay > then sends nothing', async () => {
        const id = new Types.ObjectId().toString();
        arrangeTransition({
          id,
          ownerId: new Types.ObjectId(),
          from: 'rejected',
          to: 'rejected',
        });

        await service.updateRequestWithdraw(
          { id, status: 'rejected', rejection_reason: 'Replay.' },
          undefined as never,
          { id: 'admin-1', label: 'Reviewer' },
          HQ_ACCESS,
        );
        await flush();

        expect(notifications.dispatch).not.toHaveBeenCalled();
      });

      it('given a MyCashback companion row > then the companion gets no notice of its own', async () => {
        const id = new Types.ObjectId().toString();
        arrangeTransition({
          id,
          ownerId: new Types.ObjectId(),
          from: 'pending',
          to: 'rejected',
          row: { parent_withdraw_id: new Types.ObjectId() },
        });

        await service.updateRequestWithdraw(
          { id, status: 'rejected', rejection_reason: 'Companion leg.' },
          undefined as never,
          { id: 'admin-1', label: 'Reviewer' },
          HQ_ACCESS,
        );
        await flush();

        expect(notifications.dispatch).not.toHaveBeenCalled();
      });

      it('given the transaction throws > then no notice is sent', async () => {
        const id = new Types.ObjectId().toString();
        arrangeTransition({
          id,
          ownerId: new Types.ObjectId(),
          from: 'pending',
          to: 'rejected',
        });
        adminActivity.appendRequired.mockRejectedValueOnce(
          new Error('audit write failed'),
        );

        await expect(
          service.updateRequestWithdraw(
            { id, status: 'rejected', rejection_reason: 'Duplicate.' },
            undefined as never,
            { id: 'admin-1', label: 'Reviewer' },
            HQ_ACCESS,
          ),
        ).rejects.toThrow('audit write failed');
        await flush();

        expect(notifications.dispatch).not.toHaveBeenCalled();
      });
    });
  });

  describe('updateRequestWithdraw > a row whose own MyCashback void stamp is set (#4809)', () => {
    const VOIDED_AT = new Date('2026-08-01T00:00:00.000Z');
    const ADMIN_REFUSAL =
      'This MyCashback withdrawal was voided, so it cannot be moved toward payment. Nothing was changed.';
    const actor = { id: 'admin-1', label: 'Approver' };
    const freshSlip = 'https://media.example/voided-row-slip.png';
    const unvoided: Array<[string, Record<string, unknown>]> = [
      ['null', { mycashback_voided_at: null }],
      ['missing', {}],
    ];

    // A legacy MyCashback row with no parent link, as #810 left it.
    const arrange = (row: Record<string, unknown>) => {
      const id = new Types.ObjectId().toString();
      const ownerId = new Types.ObjectId();
      const stored = {
        _id: new Types.ObjectId(id),
        user_id: ownerId,
        method: 'bank_transfer',
        status: 'pending',
        account_number: '1234567890',
        amount_total: 97.87,
        amount_net: 97.87,
        currency: 'THB',
        mycashback_id: [new Types.ObjectId()],
        ...row,
      };
      withdrawModel.findById.mockReturnValue(makeQuery(stored));
      userModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: ownerId, wallet_frozen: false }),
      );
      withdrawModel.findOneAndUpdate.mockImplementation(
        (_filter: unknown, update: { $set?: Record<string, unknown> }) =>
          makeQuery({ ...stored, ...(update?.$set ?? {}) }),
      );
      return { id, stored };
    };

    const expectRefusedWithNothingWritten = async (call: Promise<unknown>) => {
      await expect(call).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: 'WITHDRAW_MCB_ROW_VOIDED',
          message: ADMIN_REFUSAL,
        }),
      });
      expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(withdrawModel.updateMany).not.toHaveBeenCalled();
      expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    };

    it('given a pending row > then an ask for payout details is refused and nothing is written', async () => {
      const { id } = arrange({ mycashback_voided_at: VOIDED_AT });

      await expectRefusedWithNothingWritten(
        service.updateRequestWithdraw(
          {
            id,
            status: 'awaiting_payout_details',
            payout_correction_fields: ['account_number'],
          },
          undefined as never,
          actor,
          HQ_ACCESS,
        ),
      );
    });

    it('given a row already waiting for payout details > then a fresh ask is refused and nothing is written', async () => {
      const { id } = arrange({
        status: 'awaiting_payout_details',
        mycashback_voided_at: VOIDED_AT,
      });

      await expectRefusedWithNothingWritten(
        service.updateRequestWithdraw(
          {
            id,
            status: 'awaiting_payout_details',
            payout_correction_fields: ['bank_name'],
          },
          undefined as never,
          actor,
          HQ_ACCESS,
        ),
      );
    });

    it('given a pending row with payout evidence > then approval is refused and nothing is written', async () => {
      const { id } = arrange({
        slip_file: 'stored-evidence',
        mycashback_voided_at: VOIDED_AT,
      });

      await expectRefusedWithNothingWritten(
        service.updateRequestWithdraw(
          { id, status: 'approved' },
          undefined as never,
          actor,
          HQ_ACCESS,
        ),
      );
    });

    it('given a fresh payout slip > then approval is refused and the upload is deleted', async () => {
      const { id } = arrange({ mycashback_voided_at: VOIDED_AT });
      storedMediaService.upload.mockResolvedValue(freshSlip);

      await expectRefusedWithNothingWritten(
        service.updateRequestWithdraw(
          { id, status: 'approved' },
          { originalname: 'slip.png' } as Express.Multer.File,
          actor,
          HQ_ACCESS,
        ),
      );
      expect(storedMediaService.deleteStored).toHaveBeenCalledWith(freshSlip);
    });

    it('given a legacy completed row > then renaming it to approved is refused and nothing is written', async () => {
      const { id } = arrange({
        status: 'completed',
        slip_file: 'stored-evidence',
        mycashback_voided_at: VOIDED_AT,
      });

      await expectRefusedWithNothingWritten(
        service.updateRequestWithdraw(
          { id, status: 'approved' },
          undefined as never,
          actor,
          HQ_ACCESS,
        ),
      );
    });

    it.each(['pending', 'awaiting_payout_details'])(
      'given a %s row > then rejecting it is still allowed',
      async (status) => {
        const { id } = arrange({ status, mycashback_voided_at: VOIDED_AT });

        await service.updateRequestWithdraw(
          {
            id,
            status: 'rejected',
            rejection_reason: 'Voided MyCashback row.',
          },
          undefined as never,
          actor,
          HQ_ACCESS,
        );

        const [, update] = withdrawModel.findOneAndUpdate.mock.calls[0];
        expect(update.$set.status).toBe('rejected');
      },
    );

    it('given an approved row > then recording a returned transfer is still allowed', async () => {
      const { id } = arrange({
        status: 'approved',
        slip_file: 'stored-payout-slip',
        mycashback_voided_at: VOIDED_AT,
      });

      await service.updateRequestWithdraw(
        { id, status: 'returned', return_reason: 'Account closed.' } as never,
        { originalname: 'bank-return.png' } as Express.Multer.File,
        actor,
        HQ_ACCESS,
      );

      const [, update] = withdrawModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set.status).toBe('returned');
    });

    it('given an approved row > then a replay of approved writes nothing and is not refused', async () => {
      const { id, stored } = arrange({
        status: 'approved',
        slip_file: 'stored-evidence',
        mycashback_voided_at: VOIDED_AT,
      });

      await expect(
        service.updateRequestWithdraw(
          { id, status: 'approved' },
          undefined as never,
          actor,
          HQ_ACCESS,
        ),
      ).resolves.toEqual(stored);
      expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('given a row waiting for payout details > then the admin undo back to pending is refused too (founder call F1)', async () => {
      const { id } = arrange({
        status: 'awaiting_payout_details',
        mycashback_voided_at: VOIDED_AT,
      });

      await expectRefusedWithNothingWritten(
        service.updateRequestWithdraw(
          { id, status: 'pending' },
          undefined as never,
          actor,
          HQ_ACCESS,
        ),
      );
    });

    it('given a pending row > then a pending save is not refused (#4809 LOW 2)', async () => {
      const { id, stored } = arrange({ mycashback_voided_at: VOIDED_AT });

      await expect(
        service.updateRequestWithdraw(
          { id, status: 'pending' },
          undefined as never,
          actor,
          HQ_ACCESS,
        ),
      ).resolves.toEqual(stored);
      expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it.each(unvoided)(
      'given the same row with the stamp %s > then the ask still goes through',
      async (_label, stamp) => {
        const { id } = arrange({ ...stamp });

        await service.updateRequestWithdraw(
          {
            id,
            status: 'awaiting_payout_details',
            payout_correction_fields: ['account_number'],
          },
          undefined as never,
          actor,
          HQ_ACCESS,
        );

        const [, update] = withdrawModel.findOneAndUpdate.mock.calls[0];
        expect(update.$set.status).toBe('awaiting_payout_details');
      },
    );

    it.each(unvoided)(
      'given the same row with the stamp %s > then approval still goes through',
      async (_label, stamp) => {
        const { id } = arrange({ slip_file: 'stored-evidence', ...stamp });

        await service.updateRequestWithdraw(
          { id, status: 'approved' },
          undefined as never,
          actor,
          HQ_ACCESS,
        );

        const [, update] = withdrawModel.findOneAndUpdate.mock.calls[0];
        expect(update.$set.status).toBe('approved');
      },
    );
  });

  describe('withdraw status transaction invariants', () => {
    const actor = { id: 'admin-7', label: 'Approver' };

    it('given rejected coupon withdrawal > then it cannot be reopened to pending', async () => {
      const id = new Types.ObjectId().toString();
      withdrawModel.findById.mockReturnValue(
        makeQuery({
          _id: id,
          status: 'rejected',
          method: 'bank_transfer',
          user_id: new Types.ObjectId(),
          coupon_id: new Types.ObjectId(),
        }),
      );

      await expect(
        service.updateRequestWithdraw(
          { id, status: 'pending' },
          undefined as never,
          actor,
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({ status: 409 });

      expect(withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('given a stale concurrent status write > then CAS fails without an audit event', async () => {
      const id = new Types.ObjectId().toString();
      const ownerId = new Types.ObjectId();
      withdrawModel.findById.mockReturnValue(
        makeQuery({
          _id: id,
          status: 'pending',
          method: 'bank_transfer',
          user_id: ownerId,
          slip_file: 'stored-evidence',
        }),
      );
      userModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: ownerId, wallet_frozen: false }),
      );
      withdrawModel.findOneAndUpdate.mockReturnValue(makeQuery(null));

      await expect(
        service.updateRequestWithdraw(
          { id, status: 'approved' },
          undefined as never,
          actor,
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({ status: 409 });

      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('given coupon restore update fails > then no success activity is appended before transaction commit', async () => {
      const id = new Types.ObjectId().toString();
      const couponId = new Types.ObjectId();
      withdrawModel.findById.mockReturnValue(
        makeQuery({
          _id: id,
          status: 'pending',
          method: 'bank_transfer',
          user_id: new Types.ObjectId(),
          coupon_id: couponId,
        }),
      );
      withdrawModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: id, status: 'rejected', coupon_id: couponId }),
      );
      withdrawFeeCouponRedemptionModel.findOneAndDelete.mockReturnValue(
        makeQuery({
          _id: new Types.ObjectId(),
          coupon_id: couponId,
          code_snapshot: 'SAVEFEE',
        }),
      );
      withdrawFeeCouponModel.updateOne.mockReturnValue(
        makeQuery({ matchedCount: 0, modifiedCount: 0 }),
      );

      await expect(
        service.updateRequestWithdraw(
          {
            id,
            status: 'rejected',
            rejection_reason: 'Reason recorded for the audit trail.',
          },
          undefined as never,
          actor,
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({ status: 409 });

      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('given redemption was already consumed > then inventory is not decremented again', async () => {
      const id = new Types.ObjectId().toString();
      const couponId = new Types.ObjectId();
      withdrawModel.findById.mockReturnValue(
        makeQuery({
          _id: id,
          status: 'pending',
          method: 'bank_transfer',
          user_id: new Types.ObjectId(),
          coupon_id: couponId,
        }),
      );
      withdrawModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: id, status: 'rejected', coupon_id: couponId }),
      );
      withdrawFeeCouponRedemptionModel.findOneAndDelete.mockReturnValue(
        makeQuery(null),
      );

      await service.updateRequestWithdraw(
        {
          id,
          status: 'rejected',
          rejection_reason: 'Reason recorded for the audit trail.',
        },
        undefined as never,
        actor,
        HQ_ACCESS,
      );

      expect(withdrawFeeCouponModel.updateOne).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_id: 'admin-7',
          actor_label: 'Approver',
          action: 'withdraw.status_changed',
        }),
        session,
      );
    });

    it('given a transaction retry loses to another reject > then aborted-attempt audit state is discarded', async () => {
      const id = new Types.ObjectId().toString();
      const couponId = new Types.ObjectId();
      withdrawModel.findById
        .mockReturnValueOnce(
          makeQuery({
            _id: id,
            status: 'pending',
            method: 'bank_transfer',
            user_id: new Types.ObjectId(),
            coupon_id: couponId,
          }),
        )
        .mockReturnValueOnce(
          makeQuery({
            _id: id,
            status: 'rejected',
            method: 'bank_transfer',
            user_id: new Types.ObjectId(),
            coupon_id: couponId,
          }),
        );
      withdrawModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: id, status: 'rejected', coupon_id: couponId }),
      );
      withdrawFeeCouponRedemptionModel.findOneAndDelete.mockReturnValue(
        makeQuery({
          _id: new Types.ObjectId(),
          coupon_id: couponId,
          code_snapshot: 'SAVEFEE',
        }),
      );
      session.withTransaction.mockImplementationOnce(
        async (work: () => Promise<void>) => {
          await work();
          // Simulate Mongo retrying after this attempt aborts while a competing
          // transaction commits the same terminal transition.
          await work();
        },
      );

      await service.updateRequestWithdraw(
        {
          id,
          status: 'rejected',
          rejection_reason: 'Reason recorded for the audit trail.',
        },
        undefined as never,
        actor,
        HQ_ACCESS,
      );

      expect(withdrawFeeCouponModel.updateOne).toHaveBeenCalledTimes(1);
      // The first simulated attempt invokes both transactional events; a real
      // Mongo retry rolls them back together with the aborted attempt.
      expect(adminActivity.appendRequired).toHaveBeenCalledTimes(2);
    });
  });

  describe('live admin role mutation', () => {
    it('refuses to demote the final superadmin', async () => {
      const targetId = new Types.ObjectId().toString();
      userAdminModel.findById.mockReturnValue(
        makeQuery({ _id: targetId, role: 'superadmin' }),
      );
      userAdminModel.countDocuments.mockReturnValue(makeQuery(1));

      await expect(
        service.update(
          targetId,
          { role: 'support' },
          { id: targetId, label: 'Root Admin', role: 'superadmin' },
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({ status: 409 });

      expect(userAdminModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('refuses to delete the final superadmin', async () => {
      const targetId = new Types.ObjectId().toString();
      userAdminModel.findById.mockReturnValue(
        makeQuery({ _id: targetId, role: 'super_admin' }),
      );
      userAdminModel.countDocuments.mockReturnValue(makeQuery(1));

      await expect(
        service.remove(
          targetId,
          { id: targetId, label: 'Root Admin' },
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({ status: 409 });

      expect(userAdminModel.findOneAndDelete).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    // #6402 Part 19: each roster change takes the roster lock in its own
    // transaction before it reads the target. The real-replica-set race spec
    // (admin.service.roster-lock.concurrency.mongo.spec.ts) shows what the
    // lock prevents; this pins, in CI, that both changes take it.
    it.each(['update', 'remove'] as const)(
      '%s takes the roster lock in its transaction before it reads the target',
      async (change) => {
        const targetId = new Types.ObjectId().toString();
        const actor = {
          id: new Types.ObjectId().toString(),
          label: 'Root Admin',
          role: 'superadmin',
        };
        userAdminModel.findById.mockReturnValue(
          makeQuery({ _id: targetId, role: 'superadmin' }),
        );
        userAdminModel.countDocuments.mockReturnValue(makeQuery(2));
        userAdminModel.findOneAndUpdate.mockReturnValue(
          makeQuery({ _id: targetId, role: 'support' }),
        );
        userAdminModel.findOneAndDelete.mockReturnValue(
          makeQuery({ _id: targetId, role: 'superadmin' }),
        );

        if (change === 'update') {
          await service.update(targetId, { role: 'support' }, actor, HQ_ACCESS);
        } else {
          await service.remove(targetId, actor, HQ_ACCESS);
        }

        expect(connection.collection).toHaveBeenCalledWith(
          'admin_security_locks',
        );
        const lock = connection.collection.mock.results[0].value
          .findOneAndUpdate as jest.Mock;
        expect(lock).toHaveBeenCalledTimes(1);
        expect(lock).toHaveBeenCalledWith(
          { _id: 'superadmin-roster' },
          { $inc: { sequence: 1 } },
          { upsert: true, session },
        );
        expect(lock.mock.invocationCallOrder[0]).toBeLessThan(
          userAdminModel.findById.mock.invocationCallOrder[0],
        );
      },
    );

    // #3113 slice C, founder decision Q1 (2026-10-03): self-assigning the
    // Accountant role is the owner's only emergency path to approve money, and
    // it must leave an audit row naming the owner as both actor and target.
    it('lets a superadmin self-assign the Accountant role and audits it in the same transaction', async () => {
      const ownerId = new Types.ObjectId().toString();
      userAdminModel.findById.mockReturnValue(
        makeQuery({
          _id: ownerId,
          role: 'superadmin',
          email: 'owner@gogocash.co',
        }),
      );
      userAdminModel.countDocuments.mockReturnValue(makeQuery(2));
      userAdminModel.findOneAndUpdate.mockReturnValue(
        makeQuery({
          _id: ownerId,
          role: 'accountant',
          email: 'owner@gogocash.co',
        }),
      );

      await service.update(
        ownerId,
        { role: 'accountant' },
        { id: ownerId, label: 'owner@gogocash.co', role: 'superadmin' },
        HQ_ACCESS,
      );

      expect(userAdminModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ role: 'superadmin' }),
        { $set: { role: 'accountant' } },
        { returnDocument: 'after', session },
      );
      expect(adminActivity.appendRequired).toHaveBeenCalledTimes(1);
      expect(adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_type: 'admin',
          actor_id: ownerId,
          action: 'admin_role.changed',
          entity_type: 'admin_user',
          entity_id: ownerId,
          metadata: expect.objectContaining({
            email: 'owner@gogocash.co',
            previous_role: 'superadmin',
            role: 'accountant',
          }),
        }),
        session,
      );
    });

    // #3113 slice C. PATCH /admin/:id is @Roles('superadmin') at the guard; the
    // service keeps the same ceiling so a dropped decorator cannot reopen it:
    // only a Super Admin gives the Super Admin or Accountant role.
    it.each([
      ['admin', 'accountant'],
      ['approver', 'accountant'],
      ['admin', 'superadmin'],
      ['approver', 'super_admin'],
    ] as const)(
      'refuses an Admin-tier actor (%s) assigning %s with 403 before any read or write',
      async (actorRole, role) => {
        const targetId = new Types.ObjectId().toString();
        userAdminModel.findById.mockReturnValue(
          makeQuery({ _id: targetId, role: 'viewer', email: 'x@gogocash.co' }),
        );
        userAdminModel.findOneAndUpdate.mockReturnValue(
          makeQuery({ _id: targetId, role, email: 'x@gogocash.co' }),
        );

        await expect(
          service.update(
            targetId,
            { role },
            { id: 'admin-1', label: 'Admin', role: actorRole },
            HQ_ACCESS,
          ),
        ).rejects.toMatchObject({
          status: 403,
          message: ROLE_GRANT_FORBIDDEN_MESSAGE,
        });

        expect(connection.startSession).not.toHaveBeenCalled();
        expect(userAdminModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(adminActivity.appendRequired).not.toHaveBeenCalled();
      },
    );

    // #5650: `admin_regions` slugs are stored lower case and an edit names a
    // region that exists. An id typed 'SEA' used to be stored as typed, and the
    // admin who held it resolved to no countries.
    describe('region ids on a scope edit (#5650)', () => {
      const targetId = new Types.ObjectId().toString();
      const actor = { id: 'admin-1', label: 'Admin', role: 'superadmin' };

      beforeEach(() => {
        userAdminModel.findById.mockReturnValue(
          makeQuery({
            _id: targetId,
            role: 'viewer',
            email: 'lead@gogocash.co',
            scope: { kind: 'country', countryCodes: ['TH'] },
          }),
        );
        userAdminModel.countDocuments.mockReturnValue(makeQuery(2));
        userAdminModel.findOneAndUpdate.mockReturnValue(
          makeQuery({
            _id: targetId,
            role: 'viewer',
            email: 'lead@gogocash.co',
            scope: { kind: 'region', regionIds: ['sea'] },
          }),
        );
      });

      it('stores a region id in lower case, as the region slug is stored', async () => {
        await service.update(
          targetId,
          {
            role: 'viewer',
            scope: { kind: 'region', regionIds: ['SEA', ' Mekong '] },
          },
          actor,
          HQ_ACCESS,
        );

        expect(userAdminModel.findOneAndUpdate).toHaveBeenCalledWith(
          expect.anything(),
          { $set: { scope: { kind: 'region', regionIds: ['sea', 'mekong'] } } },
          { returnDocument: 'after', session },
        );
      });

      it('refuses a region that does not exist with 400, and writes nothing', async () => {
        await expect(
          service.update(
            targetId,
            {
              role: 'viewer',
              scope: { kind: 'region', regionIds: ['sea', 'EU'] },
            },
            actor,
            HQ_ACCESS,
          ),
        ).rejects.toThrow(/Unknown region: eu\./);

        expect(userAdminModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(adminActivity.appendRequired).not.toHaveBeenCalled();
      });

      it('refuses every region id when the regions cannot be listed: a failed read never lets a region through', async () => {
        adminScope.listRegions.mockRejectedValueOnce(new Error('read failed'));

        await expect(
          service.update(
            targetId,
            {
              role: 'viewer',
              scope: { kind: 'region', regionIds: ['sea'] },
            },
            actor,
            HQ_ACCESS,
          ),
        ).rejects.toThrow('read failed');

        expect(userAdminModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(adminActivity.appendRequired).not.toHaveBeenCalled();
      });

      it('reads no regions when the edit sends no scope', async () => {
        await service.update(targetId, { role: 'support' }, actor, HQ_ACCESS);

        expect(adminScope.listRegions).not.toHaveBeenCalled();
        expect(userAdminModel.findOneAndUpdate).toHaveBeenCalledWith(
          expect.anything(),
          { $set: { role: 'support' } },
          { returnDocument: 'after', session },
        );
      });

      it('still takes a country scope, which names no region', async () => {
        await service.update(
          targetId,
          {
            role: 'viewer',
            scope: { kind: 'country', countryCodes: ['vn'] },
          },
          actor,
          HQ_ACCESS,
        );

        expect(userAdminModel.findOneAndUpdate).toHaveBeenCalledWith(
          expect.anything(),
          { $set: { scope: { kind: 'country', countryCodes: ['VN'] } } },
          { returnDocument: 'after', session },
        );
      });
    });

    describe('geo cap on admin-account edits', () => {
      const TH_ACCESS = {
        scope: { kind: 'country' as const, countryCodes: ['TH'] },
        countrySet: ['TH'] as const,
      };
      const SEA_ACCESS = {
        scope: { kind: 'region' as const, regionIds: ['sea'] },
        countrySet: ['TH', 'VN'] as const,
      };

      // The stored scope is the restriction AuthAdminGuard enforces, so an
      // account allowed to rewrite its own scope is not restricted at all.
      it('refuses a non-HQ superadmin setting its own scope to HQ, and writes nothing', async () => {
        const selfId = new Types.ObjectId().toString();
        userAdminModel.findById.mockReturnValue(
          makeQuery({
            _id: selfId,
            role: 'superadmin',
            email: 'th@gogocash.co',
            scope: { kind: 'country', countryCodes: ['TH'] },
          }),
        );

        await expect(
          service.update(
            selfId,
            { role: 'superadmin', scope: { kind: 'hq' } },
            { id: selfId, label: 'th@gogocash.co', role: 'superadmin' },
            TH_ACCESS,
          ),
        ).rejects.toBeInstanceOf(ForbiddenException);

        expect(userAdminModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(adminActivity.appendRequired).not.toHaveBeenCalled();
      });

      it('refuses a non-HQ superadmin editing an HQ admin', async () => {
        const targetId = new Types.ObjectId().toString();
        userAdminModel.findById.mockReturnValue(
          makeQuery({ _id: targetId, role: 'viewer', email: 'hq@gogocash.co' }),
        );

        await expect(
          service.update(
            targetId,
            { role: 'support' },
            { id: 'th-admin', label: 'th@gogocash.co', role: 'superadmin' },
            TH_ACCESS,
          ),
        ).rejects.toBeInstanceOf(ForbiddenException);

        expect(userAdminModel.findOneAndUpdate).not.toHaveBeenCalled();
      });

      it('refuses a region lead assigning a country outside its region', async () => {
        const targetId = new Types.ObjectId().toString();
        userAdminModel.findById.mockReturnValue(
          makeQuery({
            _id: targetId,
            role: 'viewer',
            email: 'vn@gogocash.co',
            scope: { kind: 'country', countryCodes: ['VN'] },
          }),
        );

        await expect(
          service.update(
            targetId,
            {
              role: 'viewer',
              scope: { kind: 'country', countryCodes: ['PH'] },
            },
            { id: 'sea-lead', label: 'sea@gogocash.co', role: 'superadmin' },
            SEA_ACCESS,
          ),
        ).rejects.toBeInstanceOf(ForbiddenException);

        expect(userAdminModel.findOneAndUpdate).not.toHaveBeenCalled();
      });

      it('lets a region lead move a country admin between countries in its region', async () => {
        const targetId = new Types.ObjectId().toString();
        userAdminModel.findById.mockReturnValue(
          makeQuery({
            _id: targetId,
            role: 'viewer',
            email: 'vn@gogocash.co',
            scope: { kind: 'country', countryCodes: ['VN'] },
          }),
        );
        userAdminModel.findOneAndUpdate.mockReturnValue(
          makeQuery({
            _id: targetId,
            role: 'viewer',
            email: 'vn@gogocash.co',
            scope: { kind: 'country', countryCodes: ['TH'] },
          }),
        );

        await service.update(
          targetId,
          { role: 'viewer', scope: { kind: 'country', countryCodes: ['TH'] } },
          { id: 'sea-lead', label: 'sea@gogocash.co', role: 'superadmin' },
          SEA_ACCESS,
        );

        expect(userAdminModel.findOneAndUpdate).toHaveBeenCalledWith(
          expect.anything(),
          { $set: { scope: { kind: 'country', countryCodes: ['TH'] } } },
          { returnDocument: 'after', session },
        );
      });

      // The admin UI sends `scope` on every role change, prefilled with the
      // target's current scope. Resending an unchanged scope is not a scope
      // change, so the invite cap must not run on it.
      it('lets a country-scoped superadmin change an in-scope admin role when the unchanged scope is resent', async () => {
        const targetId = new Types.ObjectId().toString();
        userAdminModel.findById.mockReturnValue(
          makeQuery({
            _id: targetId,
            role: 'viewer',
            email: 'th-staff@gogocash.co',
            scope: { kind: 'country', countryCodes: ['TH'] },
          }),
        );
        userAdminModel.findOneAndUpdate.mockReturnValue(
          makeQuery({
            _id: targetId,
            role: 'support',
            email: 'th-staff@gogocash.co',
            scope: { kind: 'country', countryCodes: ['TH'] },
          }),
        );

        await service.update(
          targetId,
          {
            role: 'support',
            scope: { kind: 'country', countryCodes: ['TH'] },
          },
          { id: 'th-admin', label: 'th@gogocash.co', role: 'superadmin' },
          TH_ACCESS,
        );

        expect(userAdminModel.findOneAndUpdate).toHaveBeenCalledWith(
          expect.anything(),
          { $set: expect.objectContaining({ role: 'support' }) },
          { returnDocument: 'after', session },
        );
      });

      it('lets a country-scoped superadmin change its own role when its unchanged scope is resent', async () => {
        const selfId = new Types.ObjectId().toString();
        userAdminModel.findById.mockReturnValue(
          makeQuery({
            _id: selfId,
            role: 'superadmin',
            email: 'th@gogocash.co',
            scope: { kind: 'country', countryCodes: ['TH'] },
          }),
        );
        userAdminModel.countDocuments.mockReturnValue(makeQuery(2));
        userAdminModel.findOneAndUpdate.mockReturnValue(
          makeQuery({
            _id: selfId,
            role: 'accountant',
            email: 'th@gogocash.co',
            scope: { kind: 'country', countryCodes: ['TH'] },
          }),
        );

        await service.update(
          selfId,
          {
            role: 'accountant',
            scope: { kind: 'country', countryCodes: ['TH'] },
          },
          { id: selfId, label: 'th@gogocash.co', role: 'superadmin' },
          TH_ACCESS,
        );

        expect(userAdminModel.findOneAndUpdate).toHaveBeenCalledWith(
          expect.anything(),
          { $set: expect.objectContaining({ role: 'accountant' }) },
          { returnDocument: 'after', session },
        );
      });

      it('still refuses a country-scoped superadmin that actually changes an in-scope admin scope', async () => {
        const targetId = new Types.ObjectId().toString();
        userAdminModel.findById.mockReturnValue(
          makeQuery({
            _id: targetId,
            role: 'viewer',
            email: 'th-staff@gogocash.co',
            scope: { kind: 'country', countryCodes: ['TH'] },
          }),
        );

        await expect(
          service.update(
            targetId,
            {
              role: 'support',
              scope: { kind: 'country', countryCodes: ['TH', 'VN'] },
            },
            { id: 'th-admin', label: 'th@gogocash.co', role: 'superadmin' },
            TH_ACCESS,
          ),
        ).rejects.toBeInstanceOf(ForbiddenException);

        expect(userAdminModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(adminActivity.appendRequired).not.toHaveBeenCalled();
      });

      it('refuses a non-HQ superadmin deleting an HQ admin', async () => {
        const targetId = new Types.ObjectId().toString();
        userAdminModel.findById.mockReturnValue(
          makeQuery({ _id: targetId, role: 'viewer', email: 'hq@gogocash.co' }),
        );

        await expect(
          service.remove(
            targetId,
            { id: 'th-admin', label: 'th@gogocash.co', role: 'superadmin' },
            TH_ACCESS,
          ),
        ).rejects.toBeInstanceOf(ForbiddenException);

        expect(userAdminModel.findOneAndDelete).not.toHaveBeenCalled();
      });
    });

    it('refuses a role change from a session with no role, and writes nothing', async () => {
      const targetId = new Types.ObjectId().toString();
      userAdminModel.findById.mockReturnValue(
        makeQuery({ _id: targetId, role: 'viewer' }),
      );

      await expect(
        service.update(
          targetId,
          { role: 'support' },
          { id: 'root-1', label: 'Root Admin' },
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({ status: 403 });

      expect(userAdminModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('refuses the Accountant self-assign when it would leave no superadmin, and writes nothing', async () => {
      const ownerId = new Types.ObjectId().toString();
      userAdminModel.findById.mockReturnValue(
        makeQuery({ _id: ownerId, role: 'super_admin' }),
      );
      userAdminModel.countDocuments.mockReturnValue(makeQuery(1));

      await expect(
        service.update(
          ownerId,
          { role: 'accountant' },
          { id: ownerId, label: 'Owner', role: 'super_admin' },
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({ status: 409 });
      expect(userAdminModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('updates only an allowlisted role and records the authenticated actor after success', async () => {
      const targetId = new Types.ObjectId().toString();
      userAdminModel.findById.mockReturnValue(
        makeQuery({
          _id: targetId,
          role: 'viewer',
          email: 'target@gogocash.co',
        }),
      );
      userAdminModel.findOneAndUpdate.mockReturnValue(
        makeQuery({
          _id: targetId,
          role: 'support',
          email: 'target@gogocash.co',
        }),
      );

      await service.update(
        targetId,
        { role: 'support' },
        { id: 'root-1', label: 'Root Admin', role: 'superadmin' },
        HQ_ACCESS,
      );

      expect(userAdminModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ role: 'viewer' }),
        { $set: { role: 'support' } },
        { returnDocument: 'after', session },
      );
      expect(adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_id: 'root-1',
          actor_label: 'Root Admin',
          action: 'admin_role.changed',
        }),
        session,
      );
    });

    it('does not append activity when the target admin no longer matches', async () => {
      const targetId = new Types.ObjectId().toString();
      userAdminModel.findById.mockReturnValue(
        makeQuery({ _id: targetId, role: 'viewer' }),
      );
      userAdminModel.findOneAndUpdate.mockReturnValue(makeQuery(null));

      await expect(
        service.update(
          targetId,
          { role: 'support' },
          { id: 'root-1', label: 'Root Admin', role: 'superadmin' },
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({ status: 409 });

      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('aborts a role mutation when its transactional audit cannot be persisted', async () => {
      const targetId = new Types.ObjectId().toString();
      userAdminModel.findById.mockReturnValue(
        makeQuery({ _id: targetId, role: 'viewer' }),
      );
      userAdminModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: targetId, role: 'support' }),
      );
      adminActivity.appendRequired.mockRejectedValue(
        new Error('audit unavailable'),
      );

      await expect(
        service.update(
          targetId,
          { role: 'support' },
          { id: 'root-1', label: 'Root Admin', role: 'superadmin' },
          HQ_ACCESS,
        ),
      ).rejects.toThrow('audit unavailable');

      expect(adminActivity.append).not.toHaveBeenCalled();
      expect(session.withTransaction).toHaveBeenCalled();
    });

    it('deletes an existing admin and attributes the audit event to the caller', async () => {
      const targetId = new Types.ObjectId().toString();
      userAdminModel.findById.mockReturnValue(
        makeQuery({
          _id: targetId,
          role: 'viewer',
          email: 'target@gogocash.co',
        }),
      );
      userAdminModel.findOneAndDelete.mockReturnValue(
        makeQuery({
          _id: targetId,
          role: 'viewer',
          email: 'target@gogocash.co',
        }),
      );

      const result = await service.remove(
        targetId,
        {
          id: 'root-1',
          label: 'Root Admin',
        },
        HQ_ACCESS,
      );

      expect(result).toEqual({ acknowledged: true, deletedCount: 1 });
      expect(userAdminModel.findOneAndDelete).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: expect.any(Types.ObjectId),
          role: 'viewer',
        }),
        { session },
      );
      expect(adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_id: 'root-1',
          actor_label: 'Root Admin',
          action: 'admin_user.deleted',
          entity_id: targetId,
        }),
        session,
      );
    });

    it('deletes a legacy admin whose stored role is missing instead of matching the schema default', async () => {
      const targetId = new Types.ObjectId().toString();
      userAdminModel.findById.mockReturnValue(
        makeQuery({
          _id: targetId,
          email: 'legacy@gogocash.co',
        }),
      );
      userAdminModel.findOneAndDelete.mockReturnValue(
        makeQuery({
          _id: targetId,
          email: 'legacy@gogocash.co',
        }),
      );

      const result = await service.remove(
        targetId,
        {
          id: 'root-1',
          label: 'Root Admin',
        },
        HQ_ACCESS,
      );

      expect(result).toEqual({ acknowledged: true, deletedCount: 1 });
      expect(userAdminModel.findOneAndDelete).toHaveBeenCalledWith(
        {
          _id: expect.any(Types.ObjectId),
          $or: [{ role: { $exists: false } }, { role: null }, { role: '' }],
        },
        { session },
      );
      expect(userAdminModel.findOneAndDelete).not.toHaveBeenCalledWith(
        expect.objectContaining({ role: 'viewer' }),
        expect.anything(),
      );
    });

    it('updates a legacy admin whose stored role is missing instead of matching the schema default', async () => {
      const targetId = new Types.ObjectId().toString();
      userAdminModel.findById.mockReturnValue(
        makeQuery({
          _id: targetId,
          email: 'legacy@gogocash.co',
        }),
      );
      userAdminModel.findOneAndUpdate.mockReturnValue(
        makeQuery({
          _id: targetId,
          role: 'editor',
          email: 'legacy@gogocash.co',
        }),
      );

      await service.update(
        targetId,
        { role: 'editor' },
        { id: 'root-1', label: 'Root Admin', role: 'superadmin' },
        HQ_ACCESS,
      );

      expect(userAdminModel.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: expect.any(Types.ObjectId),
          $or: [{ role: { $exists: false } }, { role: null }, { role: '' }],
        },
        expect.anything(),
        { returnDocument: 'after', session },
      );
    });

    it('does not append delete activity for a nonexistent admin', async () => {
      userAdminModel.findById.mockReturnValue(makeQuery(null));

      await expect(
        service.remove(
          new Types.ObjectId().toString(),
          {
            id: 'root-1',
            label: 'Root Admin',
          },
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({ status: 404 });

      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    });
  });

  describe('getConversionAll', () => {
    // Fee rate drives the system-fee and max-cap money math in the payout pipeline;
    // its absence must hard-fail rather than silently compute wrong payouts.
    it('getConversionAll > given no fee rate configured > then it throws HttpException 400', async () => {
      feeRateModel.findOne.mockReturnValue(makeQuery(null));

      await expect(
        service.getConversionAll(
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          HQ_ACCESS,
        ),
      ).rejects.toBeInstanceOf(HttpException);
      await expect(
        service.getConversionAll(
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({
        status: 400,
      });
      expect(conversionModel.aggregate).not.toHaveBeenCalled();
    });

    // The payout pipeline must sort newest-first BEFORE skip/limit, otherwise each
    // page is internally sorted but pages come back in insertion order (a real
    // regression the source comment warns about).
    it('getConversionAll > given a fee rate > then the aggregation sorts by datetime_conversion before paginating', async () => {
      feeRateModel.findOne.mockReturnValue(
        makeQuery({ system: 10, max_cap: 100 }),
      );
      conversionModel.aggregate.mockReturnValue(makeQuery([]));

      await service.getConversionAll(
        2,
        5,
        undefined,
        undefined,
        undefined,
        undefined,
        HQ_ACCESS,
      );

      const pipeline = conversionModel.aggregate.mock.calls[0][0];
      const sortIdx = pipeline.findIndex((s: any) => s.$sort);
      const skipIdx = pipeline.findIndex((s: any) => s.$skip !== undefined);
      const limitIdx = pipeline.findIndex((s: any) => s.$limit !== undefined);
      expect(pipeline[sortIdx].$sort).toEqual({ datetime_conversion: -1 });
      expect(sortIdx).toBeLessThan(skipIdx);
      expect(pipeline[skipIdx].$skip).toBe(5); // (page 2 - 1) * limit 5
      expect(pipeline[limitIdx].$limit).toBe(5);
    });

    it('getConversionAll > given a page > then it paginates before joining offers, so only the page pays for the $lookup', async () => {
      // The join was ~262 offer scans per conversion; run over the whole
      // filtered ledger before $skip/$limit, one page cost ~12.8M documents.
      // Every stage between $match and $sort is 1:1, so order is safe.
      feeRateModel.findOne.mockReturnValue(
        makeQuery({ system: 10, max_cap: 100 }),
      );
      conversionModel.aggregate.mockReturnValue(makeQuery([]));

      await service.getConversionAll(
        2,
        5,
        undefined,
        undefined,
        undefined,
        undefined,
        HQ_ACCESS,
      );

      const pipeline = conversionModel.aggregate.mock.calls[0][0];
      const lookupIdx = pipeline.findIndex((s: any) => s.$lookup);
      const limitIdx = pipeline.findIndex((s: any) => s.$limit !== undefined);
      expect(lookupIdx).toBeGreaterThan(-1);
      expect(limitIdx).toBeLessThan(lookupIdx);
    });

    // Pins the default path the controller relies on: with no pagination args
    // the pipeline must carry finite $skip/$limit (page 1, limit 10). Mongo
    // rejects { $skip: NaN } with a 500 — the controller must never let a
    // non-numeric page/limit defeat these defaults.
    it('getConversionAll > given no pagination args > then $skip/$limit are finite defaults', async () => {
      feeRateModel.findOne.mockReturnValue(
        makeQuery({ system: 10, max_cap: 100 }),
      );
      conversionModel.aggregate.mockReturnValue(makeQuery([]));

      await service.getConversionAll(
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        HQ_ACCESS,
      );

      const pipeline = conversionModel.aggregate.mock.calls[0][0];
      const skip = pipeline.find((s: any) => s.$skip !== undefined).$skip;
      const limit = pipeline.find((s: any) => s.$limit !== undefined).$limit;
      expect(skip).toBe(0);
      expect(limit).toBe(10);
      expect(Number.isFinite(skip)).toBe(true);
      expect(Number.isFinite(limit)).toBe(true);
    });

    // #5041: the controller sends `Number(limit) || 10`, with no upper bound,
    // so one viewer request could read the whole ledger, and a negative or
    // fractional limit or a page below 1 made MongoDB refuse the stage. The
    // page is held to 1-100 rows inside the service.
    describe('row cap (#5041)', () => {
      const EMPTY_ASSIGNMENT = {
        scope: { kind: 'region' as const, regionIds: ['missing-region'] },
        countrySet: [] as const,
      };

      beforeEach(() => {
        feeRateModel.findOne.mockReturnValue(
          makeQuery({ system: 10, max_cap: 100 }),
        );
        // The page read answers no rows; the count read answers 250.
        conversionModel.aggregate.mockImplementation(
          (pipeline: Array<Record<string, unknown>>) =>
            makeQuery(
              pipeline.some((stage) => '$count' in stage)
                ? [{ total: 250 }]
                : [],
            ),
        );
      });

      const pagingOf = () => {
        const pipeline = conversionModel.aggregate.mock.calls[0][0] as Array<
          Record<string, unknown>
        >;
        return {
          skip: pipeline.find((stage) => stage.$skip !== undefined)?.$skip,
          limit: pipeline.find((stage) => stage.$limit !== undefined)?.$limit,
        };
      };

      it.each([
        ['limit=0', 1, 0, { page: 1, limit: 10, skip: 0 }],
        ['limit=1000000', 1, 1_000_000, { page: 1, limit: 100, skip: 0 }],
        ['limit=abc (NaN)', 1, Number.NaN, { page: 1, limit: 10, skip: 0 }],
        ['limit=-5', 1, -5, { page: 1, limit: 1, skip: 0 }],
        ['page=0', 0, 10, { page: 1, limit: 10, skip: 0 }],
        ['page=-1', -1, 10, { page: 1, limit: 10, skip: 0 }],
        ['page=abc (NaN)', Number.NaN, 10, { page: 1, limit: 10, skip: 0 }],
      ])(
        'getConversionAll > given %s > then it reads at most 100 rows from a real page (#5041)',
        async (_label, page, limit, expected) => {
          const result = await service.getConversionAll(
            page,
            limit,
            undefined,
            undefined,
            undefined,
            undefined,
            HQ_ACCESS,
          );

          expect(pagingOf()).toEqual({
            skip: expected.skip,
            limit: expected.limit,
          });
          expect(result.pagination).toEqual({
            page: expected.page,
            limit: expected.limit,
            total: 250,
            totalPages: Math.ceil(250 / expected.limit),
          });
        },
      );

      // PIN: what today's screens and the admin MCP ask for.
      it.each([
        ['the conversion table (10 rows)', 1, 10, 0, 10],
        ['recent activity (5 rows)', 1, 5, 0, 5],
        ['the largest page (100 rows)', 1, 100, 0, 100],
        [
          'the admin MCP list_conversions (page only; the controller sends 10)',
          3,
          10,
          20,
          10,
        ],
      ])(
        'getConversionAll > %s > then it reads exactly the rows asked for (#5041 PIN)',
        async (_label, page, limit, skip, rows) => {
          const result = await service.getConversionAll(
            page,
            limit,
            undefined,
            undefined,
            undefined,
            undefined,
            HQ_ACCESS,
          );

          expect(pagingOf()).toEqual({ skip, limit: rows });
          expect(result.pagination).toEqual({
            page,
            limit: rows,
            total: 250,
            totalPages: Math.ceil(250 / rows),
          });
        },
      );

      it('getConversionAll > given an empty country assignment and bad paging > then the empty page echoes the paging it would have served (#5041)', async () => {
        const result = await service.getConversionAll(
          0,
          0,
          undefined,
          undefined,
          undefined,
          undefined,
          EMPTY_ASSIGNMENT,
        );

        expect(result).toEqual({
          data: [],
          pagination: { page: 1, limit: 10, total: 0, totalPages: 0 },
        });
        expect(conversionModel.aggregate).not.toHaveBeenCalled();
      });
    });

    it('getConversionAll > given the list projection > then it includes market and ingest FX audit fields', async () => {
      feeRateModel.findOne.mockReturnValue(
        makeQuery({ system: 10, max_cap: 100 }),
      );
      conversionModel.aggregate.mockReturnValue(makeQuery([]));

      await service.getConversionAll(
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        HQ_ACCESS,
      );

      const pipeline = conversionModel.aggregate.mock.calls[0][0] as Array<
        Record<string, unknown>
      >;
      const projectStage = pipeline.find(
        (stage): stage is { $project: Record<string, unknown> } =>
          typeof stage.$project === 'object' && stage.$project !== null,
      );
      expect(projectStage).toBeDefined();
      const project = projectStage!.$project;
      expect(project.market).toBe(1);
      expect(project.original_currency).toBe(1);
      expect(project.original_sale_amount).toBe(1);
      expect(project.original_payout).toBe(1);
      expect(project.ingest_fx_rate).toBe(1);
      expect(project.ingest_fx_at).toBe(1);
    });

    describe('paid-only label (#3107 follow-up 6)', () => {
      const AFTER = new Date('2026-11-20T03:00:00.000Z');
      const BEFORE = new Date('2026-11-01T03:00:00.000Z');
      let previousPaidOnly: string | undefined;

      beforeEach(() => {
        previousPaidOnly = process.env.PAID_ONLY_WITHDRAW_FROM;
        delete process.env.PAID_ONLY_WITHDRAW_FROM;
        feeRateModel.findOne.mockReturnValue(
          makeQuery({ system: 10, max_cap: 100 }),
        );
      });

      afterEach(() => {
        if (previousPaidOnly === undefined) {
          delete process.env.PAID_ONLY_WITHDRAW_FROM;
        } else {
          process.env.PAID_ONLY_WITHDRAW_FROM = previousPaidOnly;
        }
      });

      /** A list row as Mongo returns it while the facts are projected. */
      function listRow(
        id: string,
        facts: Record<string, unknown>,
      ): Record<string, unknown> {
        return {
          _id: id,
          conversion_id: id,
          conversion_status: facts.conversion_status,
          payout: 40,
          payoutNew: 36,
          admin_paid_only: { ...facts },
        };
      }

      function listProject(): Record<string, unknown> {
        const pipeline = conversionModel.aggregate.mock.calls[0][0] as Array<
          Record<string, unknown>
        >;
        const stage = pipeline.find(
          (s): s is { $project: Record<string, unknown> } =>
            typeof s.$project === 'object' && s.$project !== null,
        );
        return stage!.$project;
      }

      it('getConversionAll > given the cut-over set > then the row projection carries the admin facts', async () => {
        process.env.PAID_ONLY_WITHDRAW_FROM = '2026-11-10T00:00:00+07:00';
        conversionModel.aggregate.mockReturnValue(makeQuery([]));

        await service.getConversionAll(
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          HQ_ACCESS,
        );

        expect(listProject().admin_paid_only).toEqual({
          conversion_status: '$conversion_status',
          source: '$source',
          offer_name: '$offer_name',
          quest_synthetic_reward: '$quest_synthetic_reward',
          datetime_conversion: '$datetime_conversion',
          partner_status: '$partner_status',
          partner_paid_at: '$partner_paid_at',
          partner_approved_at: '$partner_approved_at',
          partner_reversal_open_at: '$partner_reversal_open_at',
        });
      });

      it('getConversionAll > given the cut-over set > then an Involve order approved after it and not paid is marked and keeps its stored status', async () => {
        process.env.PAID_ONLY_WITHDRAW_FROM = '2026-11-10T00:00:00+07:00';
        const involve = {
          conversion_status: 'approved',
          source: 'involve',
          offer_name: 'Shopee TH - CPS',
          datetime_conversion: BEFORE,
          partner_approved_at: AFTER,
        };
        conversionModel.aggregate
          .mockReturnValueOnce(
            makeQuery([
              listRow('waiting', involve),
              listRow('paid', { ...involve, partner_paid_at: AFTER }),
              listRow('accesstrade', { ...involve, source: 'accesstrade' }),
              listRow('pending', { ...involve, conversion_status: 'pending' }),
            ]),
          )
          .mockReturnValueOnce(makeQuery([{ total: 4 }]));

        const result = await service.getConversionAll(
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          HQ_ACCESS,
        );

        const rows = result.data as Array<Record<string, unknown>>;
        expect(
          rows.map((r) => ({
            id: r._id,
            status: r.conversion_status,
            marked: r.awaiting_partner_payment ?? null,
            facts: 'admin_paid_only' in r,
          })),
        ).toEqual([
          { id: 'waiting', status: 'approved', marked: true, facts: false },
          { id: 'paid', status: 'approved', marked: null, facts: false },
          { id: 'accesstrade', status: 'approved', marked: null, facts: false },
          { id: 'pending', status: 'pending', marked: null, facts: false },
        ]);
        expect(result.pagination.total).toBe(4);
      });

      it('getConversionAll > given the cut-over unset > then the projection gains nothing and no row is marked', async () => {
        const plain = {
          _id: 'plain',
          conversion_id: 'plain',
          conversion_status: 'approved',
          payout: 40,
        };
        conversionModel.aggregate
          .mockReturnValueOnce(makeQuery([{ ...plain }]))
          .mockReturnValueOnce(makeQuery([{ total: 1 }]));

        const result = await service.getConversionAll(
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          HQ_ACCESS,
        );

        expect({
          projected: 'admin_paid_only' in listProject(),
          rows: result.data,
        }).toEqual({ projected: false, rows: [plain] });
      });
    });

    describe('taken-back label (#3107 D3-B follow-up 2)', () => {
      let previousPaidOnly: string | undefined;

      beforeEach(() => {
        previousPaidOnly = process.env.PAID_ONLY_WITHDRAW_FROM;
        delete process.env.PAID_ONLY_WITHDRAW_FROM;
        feeRateModel.findOne.mockReturnValue(
          makeQuery({ system: 10, max_cap: 100 }),
        );
      });

      afterEach(() => {
        if (previousPaidOnly === undefined) {
          delete process.env.PAID_ONLY_WITHDRAW_FROM;
        } else {
          process.env.PAID_ONLY_WITHDRAW_FROM = previousPaidOnly;
        }
      });

      function listProject(): Record<string, unknown> {
        const pipeline = conversionModel.aggregate.mock.calls[0][0] as Array<
          Record<string, unknown>
        >;
        const stage = pipeline.find(
          (s): s is { $project: Record<string, unknown> } =>
            typeof s.$project === 'object' && s.$project !== null,
        );
        return stage!.$project;
      }

      it('getConversionAll > given the cut-over unset > then the projection carries the take-back marker', async () => {
        conversionModel.aggregate.mockReturnValue(makeQuery([]));

        await service.getConversionAll(
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          HQ_ACCESS,
        );

        expect(listProject().admin_partner_reversal_open_at).toBe(
          '$partner_reversal_open_at',
        );
      });

      it('getConversionAll > given an order with an open take-back > then it is marked, keeps its stored status, and no marker key reaches the response', async () => {
        const openAt = new Date('2026-10-29T00:00:00Z');
        conversionModel.aggregate
          .mockReturnValueOnce(
            makeQuery([
              {
                _id: 'taken',
                conversion_id: 'taken',
                conversion_status: 'approved',
                payout: 40,
                admin_partner_reversal_open_at: openAt,
              },
              {
                _id: 'plain',
                conversion_id: 'plain',
                conversion_status: 'approved',
                payout: 40,
              },
            ]),
          )
          .mockReturnValueOnce(makeQuery([{ total: 2 }]));

        const result = await service.getConversionAll(
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          HQ_ACCESS,
        );

        const rows = result.data as Array<Record<string, unknown>>;
        expect(
          rows.map((r) => ({
            id: r._id,
            status: r.conversion_status,
            marked: r.partner_reversal_open ?? null,
            key: 'admin_partner_reversal_open_at' in r,
          })),
        ).toEqual([
          { id: 'taken', status: 'approved', marked: true, key: false },
          { id: 'plain', status: 'approved', marked: null, key: false },
        ]);
      });
    });

    it('getConversionAll > given the list projection > then it includes which rate priced an ingest FX row (#3097)', async () => {
      feeRateModel.findOne.mockReturnValue(
        makeQuery({ system: 10, max_cap: 100 }),
      );
      conversionModel.aggregate.mockReturnValue(makeQuery([]));

      await service.getConversionAll(
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        HQ_ACCESS,
      );

      const pipeline = conversionModel.aggregate.mock.calls[0][0] as Array<
        Record<string, unknown>
      >;
      const projectStage = pipeline.find(
        (stage): stage is { $project: Record<string, unknown> } =>
          typeof stage.$project === 'object' && stage.$project !== null,
      );
      expect({
        source: projectStage?.$project.ingest_fx_source,
        botDay: projectStage?.$project.ingest_fx_bot_day,
        lastGood: projectStage?.$project.ingest_fx_last_good,
      }).toEqual({ source: 1, botDay: 1, lastGood: 1 });
    });

    // #1890 — scope the conversion ledger to one launch market. Same
    // denormalisation as withdrawals: `market` is stamped on the row at ingest
    // so the $match stays a single indexed field test.
    describe('market filter', () => {
      function arrangeEmptyLedger() {
        feeRateModel.findOne.mockReturnValue(
          makeQuery({ system: 10, max_cap: 100 }),
        );
        conversionModel.aggregate.mockReturnValue(makeQuery([]));
      }

      function firstMatchStage() {
        const pipeline = conversionModel.aggregate.mock.calls[0][0];
        return pipeline.find((stage: any) => stage.$match).$match;
      }

      it('getConversionAll > given a non-default market > then only that market is matched', async () => {
        arrangeEmptyLedger();

        await service.getConversionAll(
          1,
          10,
          undefined,
          undefined,
          undefined,
          'VN',
          HQ_ACCESS,
        );

        expect(firstMatchStage()).toEqual({ market: 'VN' });
      });

      it('getConversionAll > given a lowercase market > then it canonicalises before matching', async () => {
        arrangeEmptyLedger();

        await service.getConversionAll(
          1,
          10,
          undefined,
          undefined,
          undefined,
          ' la ',
          HQ_ACCESS,
        );

        expect(firstMatchStage()).toEqual({ market: 'LA' });
      });

      it('getConversionAll > given the default market > then legacy rows with no market still match', async () => {
        arrangeEmptyLedger();

        await service.getConversionAll(
          1,
          10,
          undefined,
          undefined,
          undefined,
          'TH',
          HQ_ACCESS,
        );

        expect(firstMatchStage()).toEqual({ market: { $in: ['TH', null] } });
      });

      it('getConversionAll > given a market plus a search key > then both narrow the match', async () => {
        arrangeEmptyLedger();

        await service.getConversionAll(
          1,
          10,
          'CV123',
          'conversion_id',
          undefined,
          'VN',
          HQ_ACCESS,
        );

        const match = firstMatchStage();
        expect(match.conversion_id).toEqual({ $in: ['CV123'] });
        expect(match.market).toBe('VN');
      });

      it.each([undefined, '', '   '])(
        'getConversionAll > given no market %p > then the $match is byte-identical to the legacy unfiltered match',
        async (market) => {
          arrangeEmptyLedger();

          await service.getConversionAll(
            1,
            10,
            undefined,
            undefined,
            undefined,
            market,
            HQ_ACCESS,
          );

          expect(firstMatchStage()).toEqual({});
        },
      );

      it.each(['SG', 'MY'])(
        'getConversionAll > given ISO-2 %p > then it filters that market, not TH',
        async (market) => {
          arrangeEmptyLedger();

          await service.getConversionAll(
            1,
            10,
            undefined,
            undefined,
            undefined,
            market,
            HQ_ACCESS,
          );

          expect(firstMatchStage()).toEqual({ market });
        },
      );

      it.each(['SEA', 'not-a-place'])(
        'getConversionAll > given non-ISO-2 %p > then the filter is ignored, not folded to TH',
        async (market) => {
          arrangeEmptyLedger();

          await service.getConversionAll(
            1,
            10,
            undefined,
            undefined,
            undefined,
            market,
            HQ_ACCESS,
          );

          expect(firstMatchStage()).toEqual({});
        },
      );

      const TH_ACCESS = {
        scope: { kind: 'country' as const, countryCodes: ['TH'] },
        countrySet: ['TH'] as const,
      };

      it('getConversionAll > given a TH token and market=VN > then it returns an empty page', async () => {
        conversionModel.aggregate.mockClear();
        const result = await service.getConversionAll(
          1,
          10,
          undefined,
          undefined,
          undefined,
          'VN',
          TH_ACCESS,
        );

        expect(result).toEqual({
          data: [],
          pagination: { page: 1, limit: 10, total: 0, totalPages: 0 },
        });
        expect(conversionModel.aggregate).not.toHaveBeenCalled();
      });

      it('getConversionAll > given a TH token and no market > then it scopes to TH', async () => {
        arrangeEmptyLedger();

        await service.getConversionAll(
          1,
          10,
          undefined,
          undefined,
          undefined,
          undefined,
          TH_ACCESS,
        );

        expect(firstMatchStage()).toEqual({ market: { $in: ['TH', null] } });
      });

      // #3053: the Conversion ID search must not widen a country admin's view.
      it('getConversionAll > given a TH token and a Conversion ID search > then the rows and the total stay scoped to TH', async () => {
        arrangeEmptyLedger();

        await service.getConversionAll(
          1,
          10,
          '763322654',
          'conversion_id',
          undefined,
          undefined,
          TH_ACCESS,
        );

        const scoped = {
          conversion_id: { $in: ['763322654', 763322654] },
          market: { $in: ['TH', null] },
        };
        expect(firstMatchStage()).toEqual(scoped);
        expect(conversionModel.aggregate).toHaveBeenCalledTimes(2);
        expect(conversionModel.aggregate.mock.calls[1][0]).toEqual([
          { $match: scoped },
          { $count: 'total' },
        ]);
      });
    });

    // #3053: stored conversion ids are numbers and aggregation `$match` does
    // not cast, so matching the search text alone never found a row.
    it('getConversionAll > given a numeric conversion_id search > then it matches the id as a number or as text', async () => {
      feeRateModel.findOne.mockReturnValue(makeQuery({ system: 10 }));
      conversionModel.aggregate.mockReturnValue(makeQuery([]));

      await service.getConversionAll(
        1,
        10,
        ' 763322654 ',
        'conversion_id',
        undefined,
        undefined,
        HQ_ACCESS,
      );

      const pipeline = conversionModel.aggregate.mock.calls[0][0];
      const match = pipeline.find((s: any) => s.$match).$match;
      expect(match.conversion_id).toEqual({ $in: ['763322654', 763322654] });
    });

    it('getConversionAll > given a non-numeric conversion_id search > then it matches the text only', async () => {
      feeRateModel.findOne.mockReturnValue(makeQuery({ system: 10 }));
      conversionModel.aggregate.mockReturnValue(makeQuery([]));

      await service.getConversionAll(
        1,
        10,
        'CV123',
        'conversion_id',
        undefined,
        undefined,
        HQ_ACCESS,
      );

      const pipeline = conversionModel.aggregate.mock.calls[0][0];
      const match = pipeline.find((s: any) => s.$match).$match;
      expect(match.conversion_id).toEqual({ $in: ['CV123'] });
    });

    // #3053: `countDocuments` casts the filter to the schema and the rows
    // pipeline does not, so the total disagreed with the rows (1 against none)
    // and a non-numeric Conversion ID threw a CastError. The total now runs
    // the rows' own `$match`.
    it('getConversionAll > given a search > then the total counts the same uncast $match as the rows', async () => {
      feeRateModel.findOne.mockReturnValue(makeQuery({ system: 10 }));
      conversionModel.aggregate
        .mockReturnValueOnce(makeQuery([{ conversion_id: 763322654 }]))
        .mockReturnValueOnce(makeQuery([{ total: 1 }]));

      const result = await service.getConversionAll(
        1,
        10,
        '763322654',
        'conversion_id',
        undefined,
        undefined,
        HQ_ACCESS,
      );

      expect(conversionModel.aggregate).toHaveBeenCalledTimes(2);
      const rowsPipeline = conversionModel.aggregate.mock.calls[0][0];
      const countPipeline = conversionModel.aggregate.mock.calls[1][0];
      expect(countPipeline).toEqual([
        { $match: rowsPipeline[0].$match },
        { $count: 'total' },
      ]);
      expect(conversionModel.countDocuments).not.toHaveBeenCalled();
      expect(result.pagination).toEqual({
        page: 1,
        limit: 10,
        total: 1,
        totalPages: 1,
      });
    });

    it('getConversionAll > given no matching rows > then the total is 0', async () => {
      feeRateModel.findOne.mockReturnValue(makeQuery({ system: 10 }));
      // `$count` emits no document at all when nothing matches.
      conversionModel.aggregate.mockReturnValue(makeQuery([]));

      const result = await service.getConversionAll(
        1,
        10,
        'CV123',
        'conversion_id',
        undefined,
        undefined,
        HQ_ACCESS,
      );

      expect(result.pagination).toEqual({
        page: 1,
        limit: 10,
        total: 0,
        totalPages: 0,
      });
    });

    // offer_id is unique only WITHIN a source (Involve vs Optimise/Accesstrade
    // can share a numeric offer_id). A naive localField/foreignField join would
    // $unwind-duplicate the conversion by matching a same-id offer from another
    // network — double-counting the payout/max_cap. The join must be scoped to
    // the conversion's own source. For Involve-only data $$src === 'involve',
    // i.e. byte-identical to the previous behaviour.
    it('getConversionAll > offers $lookup is source-constrained (no cross-network double-join)', async () => {
      feeRateModel.findOne.mockReturnValue(
        makeQuery({ system: 10, max_cap: 100 }),
      );
      conversionModel.aggregate.mockReturnValue(makeQuery([]));

      await service.getConversionAll(
        1,
        10,
        undefined,
        undefined,
        undefined,
        undefined,
        HQ_ACCESS,
      );

      const pipeline = conversionModel.aggregate.mock.calls[0][0];
      const offerLookup = pipeline.find(
        (s: any) => s.$lookup && s.$lookup.from === 'offers',
      ).$lookup;
      expect(offerLookup.localField).toBeUndefined();
      expect(offerLookup.foreignField).toBeUndefined();
      expect(offerLookup.let).toEqual({
        oid: { $ifNull: ['$catalog_offer_id', '$offer_id'] },
        src: {
          $ifNull: [
            '$catalog_offer_source',
            { $ifNull: ['$source', 'involve'] },
          ],
        },
      });
      const innerMatch = offerLookup.pipeline.find((s: any) => s.$match).$match;
      expect(innerMatch.$expr.$and).toEqual(
        expect.arrayContaining([
          { $eq: [{ $ifNull: ['$source', 'involve'] }, '$$src'] },
          { $eq: ['$offer_id', '$$oid'] },
        ]),
      );
      expect(offerLookup.pipeline.some((s: any) => s.$limit === 1)).toBe(true);
      // The single-offer join keeps $unwind (preserveNullAndEmptyArrays) and
      // the max-cap stage now pins manual rows to their click-time policy.
      const unwind = pipeline.find(
        (s: any) => s.$unwind && s.$unwind.path === '$offer',
      ).$unwind;
      expect(unwind.preserveNullAndEmptyArrays).toBe(true);
      const capFields = pipeline.find(
        (s: any) => s.$addFields && s.$addFields.max_cap,
      ).$addFields;
      expect(capFields.max_cap).toEqual({
        $cond: [
          {
            $or: [
              { $eq: ['$catalog_offer_source', 'manual'] },
              { $eq: ['$attribution_source', 'shop_detail_manual'] },
            ],
          },
          // #2837 / D1: a snapshot or shop cap of 0 or below is Off (the global limit).
          {
            $cond: [
              { $isNumber: '$catalog_max_cap' },
              {
                $cond: [
                  { $gt: ['$catalog_max_cap', 0] },
                  '$catalog_max_cap',
                  100,
                ],
              },
              null,
            ],
          },
          {
            $cond: [
              { $isNumber: '$offer.max_cap' },
              {
                $cond: [{ $gt: ['$offer.max_cap', 0] }, '$offer.max_cap', 100],
              },
              100,
            ],
          },
        ],
      });
      expect(capFields.catalog_policy_resolved).toEqual(
        expect.objectContaining({ $cond: expect.any(Array) }),
      );
    });

    // #2848 / #998: the admin list must apply the same Max cap cutoff as the
    // wallet, so a pre-cutoff purchase shows the fee-only net here too.
    it('getConversionAll > payoutNew skips the Max cap before the enforcement cutoff', async () => {
      feeRateModel.findOne.mockReturnValue(
        makeQuery({ system: 10, max_cap: 100 }),
      );
      conversionModel.aggregate.mockReturnValue(makeQuery([]));
      conversionModel.countDocuments.mockReturnValue(makeQuery(0));

      await service.getConversionAll(
        1,
        10,
        undefined,
        undefined,
        undefined,
        undefined,
        HQ_ACCESS,
      );

      const pipeline = conversionModel.aggregate.mock.calls[0][0];
      const payoutNew = pipeline.find(
        (s: any) => s.$addFields && s.$addFields.payoutNew,
      ).$addFields.payoutNew;
      // #3106: purchases with saved terms branch off first; the live rule is
      // the else branch, unchanged.
      expect(payoutNew.$cond[2].$cond[0]).toEqual({
        $isNumber: '$terms_fee_percent',
      });
      const capLet = payoutNew.$cond[2].$cond[2].$let;
      // SEC-9: the same purchase-time rule the wallet judges the cutoff by.
      expect(capLet.vars.conversionAt).toEqual(conversionCapTimeExpression());
      expect(capLet.in.$cond[0]).toEqual({
        $lt: [
          '$$conversionAt',
          resolveMaxCapEnforceFrom(process.env.MAX_CAP_ENFORCE_FROM),
        ],
      });
      expect(capLet.in.$cond[1]).toBe('$$payoutAfterFee');
    });

    // #2848: referral bonuses and quest-synthetic rewards are paid in full by
    // the wallet. The admin list used to exempt only quest rewards, so support
    // saw a referral bonus with the fee and Max cap taken off it.
    it('getConversionAll > payoutNew exempts every payout GoGoCash minted, as the wallet does', async () => {
      feeRateModel.findOne.mockReturnValue(
        makeQuery({ system: 10, max_cap: 100 }),
      );
      conversionModel.aggregate.mockReturnValue(makeQuery([]));
      conversionModel.countDocuments.mockReturnValue(makeQuery(0));

      await service.getConversionAll(
        1,
        10,
        undefined,
        undefined,
        undefined,
        undefined,
        HQ_ACCESS,
      );

      const pipeline = conversionModel.aggregate.mock.calls[0][0];
      const payoutNew = pipeline.find(
        (s: any) => s.$addFields && s.$addFields.payoutNew,
      ).$addFields.payoutNew;
      expect(payoutNew.$cond[0]).toEqual({
        $or: [
          { $in: ['$offer_name', SYNTHETIC_PAYOUT_OFFER_NAMES] },
          { $eq: ['$quest_synthetic_reward', true] },
        ],
      });
      expect(payoutNew.$cond[1]).toBe('$payout');
    });

    // #2848: support reads the amount the wallet pays, conversion for
    // conversion — the same table the wallet spec asserts.
    it('getConversionAll > given the shared parity conversions > then it shows each the amount the wallet pays', async () => {
      feeRateModel.findOne.mockReturnValue(makeQuery({ ...PAYOUT_PARITY_FEE }));
      conversionModel.aggregate.mockReturnValue(makeQuery([]));
      conversionModel.countDocuments.mockReturnValue(makeQuery(0));

      await service.getConversionAll(
        1,
        10,
        undefined,
        undefined,
        undefined,
        undefined,
        HQ_ACCESS,
      );

      const pipeline = conversionModel.aggregate.mock.calls[0][0];
      expect(
        PAYOUT_PARITY_CASES.map(({ name, conversion }) => [
          name,
          payoutNewOf(pipeline, conversion),
        ]),
      ).toEqual(PAYOUT_PARITY_CASES.map(({ name, wallet }) => [name, wallet]));
    });

    // #2848: not a lookalike of the wallet's rule — the same builder, so the
    // admin list cannot drift from what the wallet pays again.
    it("getConversionAll > given the cap and payoutNew stages > then they are the wallet's shared stages", async () => {
      feeRateModel.findOne.mockReturnValue(
        makeQuery({ system: 10, max_cap: 100 }),
      );
      conversionModel.aggregate.mockReturnValue(makeQuery([]));
      conversionModel.countDocuments.mockReturnValue(makeQuery(0));

      await service.getConversionAll(
        1,
        10,
        undefined,
        undefined,
        undefined,
        undefined,
        HQ_ACCESS,
      );

      const pipeline = conversionModel.aggregate.mock.calls[0][0];
      const capIndex = pipeline.findIndex(
        (s: any) => s.$addFields && 'max_cap' in s.$addFields,
      );
      expect(pipeline.slice(capIndex, capIndex + 2)).toStrictEqual(
        buildConversionPayoutStages({
          feeSystemPercent: 10,
          feeMaxCap: 100,
          maxCapEnforceFrom: resolveMaxCapEnforceFrom(
            process.env.MAX_CAP_ENFORCE_FROM,
          ),
        }),
      );
    });
  });

  describe('getDeepLinkList', () => {
    // #6402 Part 31: the case that the offers $lookup is source-constrained
    // (a pipeline shape) lives with the pipeline, in
    // admin-deep-link-list.mongo.adapter.spec.ts.

    // The joined user used to be the raw users document (mobile, birthdate,
    // provider ids, credit fields) for every member in every market, readable
    // by any viewer. The sibling tracking-links list returns email only.
    it('getDeepLinkList > joins only the member email, never the raw user document', async () => {
      deeplinkModel.aggregate.mockReturnValue(makeQuery([]));

      await service.getDeepLinkList(HQ_ACCESS);

      const pipeline = deeplinkModel.aggregate.mock.calls[0][0];
      const userLookup = pipeline.find(
        (s: any) => s.$lookup && s.$lookup.from === 'users',
      ).$lookup;
      expect(userLookup.pipeline).toEqual([{ $project: { email: 1 } }]);
    });

    it('getDeepLinkList > given a TH token > then it joins only TH members', async () => {
      deeplinkModel.aggregate.mockReturnValue(makeQuery([]));

      await service.getDeepLinkList({
        scope: { kind: 'country', countryCodes: ['TH'] },
        countrySet: ['TH'],
      });

      const pipeline = deeplinkModel.aggregate.mock.calls[0][0];
      const userLookup = pipeline.find(
        (s: any) => s.$lookup && s.$lookup.from === 'users',
      ).$lookup;
      expect(userLookup.pipeline).toEqual([
        { $match: { market: { $in: ['TH', null] } } },
        { $project: { email: 1 } },
      ]);
      // $unwind without preserveNullAndEmptyArrays drops out-of-scope rows.
      expect(pipeline).toContainEqual({ $unwind: '$user' });
    });

    it('getDeepLinkList > given an empty country assignment > then it reads nothing', async () => {
      const result = await service.getDeepLinkList({
        scope: { kind: 'region', regionIds: ['missing-region'] },
        countrySet: [],
      });

      expect(result).toEqual([]);
      expect(deeplinkModel.aggregate).not.toHaveBeenCalled();
    });
  });

  describe('getConversionInvolveAll', () => {
    // The involve feed stores the GoGoCash user id in aff_sub1, sometimes prefixed
    // "user_id:". The prefix must be stripped before lookup or the user join misses.
    it('getConversionInvolveAll > given aff_sub1 prefixed with user_id: > then it strips the prefix and attaches the matched user', async () => {
      const userId = new Types.ObjectId();
      involveService.getConversionAll.mockResolvedValue({
        data: {
          data: [
            {
              aff_sub1: `user_id:${userId.toString()}`,
              datetime_conversion: '2026-01-01T00:00:00.000Z',
            },
          ],
        },
      });
      userModel.findById.mockResolvedValue({
        _id: userId,
        username: 'bob',
        email: 'bob@x.co',
      });

      const result = await service.getConversionInvolveAll(1, 10);

      // Looked up by the stripped id, not the raw "user_id:..." string.
      const lookupArg = userModel.findById.mock.calls[0][0];
      expect(lookupArg.toString()).toBe(userId.toString());
      expect(result.data.data[0].aff_sub1).toBe(userId.toString());
      expect(result.data.data[0].user).toEqual({
        username: 'bob',
        email: 'bob@x.co',
        _id: userId,
      });
    });

    it('getConversionInvolveAll > given no matching user > then user is null on the row', async () => {
      involveService.getConversionAll.mockResolvedValue({
        data: {
          data: [
            {
              aff_sub1: 'ffffffffffffffffffffffff',
              datetime_conversion: '2026-01-01T00:00:00.000Z',
            },
          ],
        },
      });
      userModel.findById.mockResolvedValue(null);

      const result = await service.getConversionInvolveAll();

      expect(result.data.data[0].user).toBeNull();
    });
  });

  describe('updateFeeRate', () => {
    const feeActor = { id: 'admin-7', label: 'ploy.k', role: 'superadmin' };
    const storedFee = (id: string) => ({
      _id: id,
      system: 30,
      global_withdraw_fee: 20,
      global_minimum_withdraw: 50,
      global_withdraw_currency: 'THB',
    });

    // An existing fee-rate row must be upserted in place (not duplicated), since the
    // service reads the single fee row everywhere for payout math.
    it('updateFeeRate > given an existing fee rate > then it upserts the existing document inside the transaction', async () => {
      const feeId = new Types.ObjectId().toHexString();
      feeRateModel.findOne.mockReturnValue(makeQuery(storedFee(feeId)));
      const updateQuery = makeQuery({ _id: feeId, system: 7 });
      feeRateModel.findOneAndUpdate.mockReturnValue(updateQuery);

      const result = await service.updateFeeRate(
        { system: 7 } as never,
        feeId,
        HQ_ACCESS,
        feeActor,
      );

      expect(feeRateModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: expect.any(Types.ObjectId) },
        { $set: { system: 7 } },
        { upsert: true, returnDocument: 'after', session },
      );
      expect(session.withTransaction).toHaveBeenCalledTimes(1);
      expect(session.endSession).toHaveBeenCalledTimes(1);
      expect(result).toEqual({ _id: feeId, system: 7 });
    });

    it('updateFeeRate > given a changed value > then it records who changed what, old to new, in the same transaction', async () => {
      const feeId = new Types.ObjectId().toHexString();
      feeRateModel.findOne.mockReturnValue(makeQuery(storedFee(feeId)));
      feeRateModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: feeId, system: 28 }),
      );

      await service.updateFeeRate(
        { system: 28, global_withdraw_fee: 20 } as never,
        feeId,
        HQ_ACCESS,
        feeActor,
      );

      expect(adminActivity.appendRequired).toHaveBeenCalledTimes(1);
      expect(adminActivity.appendRequired).toHaveBeenCalledWith(
        {
          actor_type: 'admin',
          actor_id: 'admin-7',
          actor_label: 'ploy.k',
          action: 'fee_rate.updated',
          entity_type: 'fee_rate',
          entity_id: feeId,
          summary: 'Fee structure: Cashback fee 30% → 28%',
          metadata: {
            actor_role: 'superadmin',
            changes: [
              {
                field: 'system',
                from: 30,
                to: 28,
                from_unit: '%',
                to_unit: '%',
              },
            ],
          },
        },
        session,
      );
    });

    it('updateFeeRate > given a save that moves nothing > then it records nothing', async () => {
      const feeId = new Types.ObjectId().toHexString();
      feeRateModel.findOne.mockReturnValue(makeQuery(storedFee(feeId)));
      feeRateModel.findOneAndUpdate.mockReturnValue(
        makeQuery(storedFee(feeId)),
      );

      await service.updateFeeRate(
        { system: 30 } as never,
        feeId,
        HQ_ACCESS,
        feeActor,
      );

      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('updateFeeRate > when the record cannot be written > then the save fails instead of reporting success', async () => {
      const feeId = new Types.ObjectId().toHexString();
      feeRateModel.findOne.mockReturnValue(makeQuery(storedFee(feeId)));
      feeRateModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: feeId, system: 28 }),
      );
      adminActivity.appendRequired.mockRejectedValueOnce(
        new Error('activity write failed'),
      );

      await expect(
        service.updateFeeRate(
          { system: 28 } as never,
          feeId,
          HQ_ACCESS,
          feeActor,
        ),
      ).rejects.toThrow('activity write failed');
      // The throw escapes withTransaction, which aborts the fee write too.
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('updateFeeRate > given no existing fee rate > then it saves a new document in the session and records every sent value', async () => {
      feeRateModel.findOne.mockReturnValue(makeQuery(null));
      const save = jest.fn().mockResolvedValue({ _id: 'new-fee' });
      // The service does `new this.feeRateModel(dto)`, so the model ctor must be callable.
      (feeRateModel as jest.Mock).mockImplementation(() => ({
        _id: 'new-fee',
        save,
      }));

      const result = await service.updateFeeRate(
        { system: 3 } as never,
        new Types.ObjectId().toHexString(),
        HQ_ACCESS,
        feeActor,
      );

      expect(feeRateModel).toHaveBeenCalledWith({ system: 3 });
      expect(save).toHaveBeenCalledWith({ session });
      expect(result).toEqual({ _id: 'new-fee' });
      expect(feeRateModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          entity_id: 'new-fee',
          metadata: expect.objectContaining({
            changes: [
              {
                field: 'system',
                from: null,
                to: 3,
                from_unit: '%',
                to_unit: '%',
              },
            ],
          }),
        }),
        session,
      );
    });

    it('updateFeeRate > given no acting admin > then it refuses before writing', async () => {
      await expect(
        service.updateFeeRate(
          { system: 7 } as never,
          new Types.ObjectId().toHexString(),
          HQ_ACCESS,
        ),
      ).rejects.toThrow(UnauthorizedException);
      expect(connection.startSession).not.toHaveBeenCalled();
      expect(feeRateModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('blocks a country team from changing the worldwide fee singleton', async () => {
      await expect(
        service.updateFeeRate(
          { system: 7 } as never,
          'fee-1',
          {
            scope: { kind: 'country', countryCodes: ['TH'] },
            countrySet: ['TH'],
          },
          feeActor,
        ),
      ).rejects.toThrow(
        'Country teams cannot change worldwide brand settings.',
      );
      expect(connection.startSession).not.toHaveBeenCalled();
    });

    it('updateFeeRate > given more than 2 decimal places > then it refuses before writing', async () => {
      const feeId = new Types.ObjectId().toHexString();
      feeRateModel.findOne.mockReturnValue(makeQuery(storedFee(feeId)));

      await expect(
        service.updateFeeRate(
          { system: 30.125 } as never,
          feeId,
          HQ_ACCESS,
          feeActor,
        ),
      ).rejects.toThrow(/system fee must have at most 2 decimal places/);
      expect(feeRateModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('updateFeeRate > given a minimum at or below the fee > then it refuses before writing', async () => {
      const feeId = new Types.ObjectId().toHexString();
      feeRateModel.findOne.mockReturnValue(makeQuery(storedFee(feeId)));

      await expect(
        service.updateFeeRate(
          { global_minimum_withdraw: 20 } as never,
          feeId,
          HQ_ACCESS,
          feeActor,
        ),
      ).rejects.toThrow(/global withdrawal minimum must be more than the fee/);
      expect(feeRateModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('updateFeeRate > given an untouched fee with more than 2 decimals > then another field can still change', async () => {
      const feeId = new Types.ObjectId().toHexString();
      feeRateModel.findOne.mockReturnValue(
        makeQuery({
          ...storedFee(feeId),
          global_withdraw_fee: 20.005,
        }),
      );
      feeRateModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: feeId, system: 7 }),
      );

      await service.updateFeeRate(
        { system: 7, global_withdraw_fee: 20.005 } as never,
        feeId,
        HQ_ACCESS,
        feeActor,
      );

      expect(feeRateModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: expect.any(Types.ObjectId) },
        { $set: { system: 7, global_withdraw_fee: 20.005 } },
        { upsert: true, returnDocument: 'after', session },
      );
    });

    // #3106: a fee % or global Max cap change is a brand-terms version, written
    // in the fee save's transaction.
    it('updateFeeRate > given a fee % change > then it records a terms version in the same transaction (#3106)', async () => {
      const feeId = new Types.ObjectId().toHexString();
      feeRateModel.findOne.mockReturnValue(makeQuery(storedFee(feeId)));
      feeRateModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: feeId, system: 25 }),
      );

      const t0 = Date.now();
      await service.updateFeeRate(
        { system: 25 } as never,
        feeId,
        HQ_ACCESS,
        feeActor,
      );
      const t1 = Date.now();

      expect(brandTermsVersionModel.create).toHaveBeenCalledTimes(1);
      // #3106: the fee % version takes effect at the save, not a later instant.
      const at = (
        brandTermsVersionModel.create.mock.calls[0][0][0].effective_from as Date
      ).getTime();
      expect(at).toBeGreaterThanOrEqual(t0);
      expect(at).toBeLessThanOrEqual(t1);
      expect(brandTermsVersionModel.create).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            scope: 'fee_structure',
            fee_rate_id: feeId,
            effective_from: expect.any(Date),
            before: { fee_percent: 30, global_max_cap: null },
            after: { fee_percent: 25, global_max_cap: null },
            actor_id: 'admin-7',
            actor_label: 'ploy.k',
            actor_role: 'superadmin',
          }),
        ],
        { session },
      );
    });

    it('updateFeeRate > given only a withdrawal fee change > then no terms version is recorded', async () => {
      const feeId = new Types.ObjectId().toHexString();
      feeRateModel.findOne.mockReturnValue(makeQuery(storedFee(feeId)));
      feeRateModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: feeId, global_withdraw_fee: 25 }),
      );

      await service.updateFeeRate(
        { global_withdraw_fee: 25 } as never,
        feeId,
        HQ_ACCESS,
        feeActor,
      );

      expect(brandTermsVersionModel.create).not.toHaveBeenCalled();
    });

    it('updateFeeRate > given the terms version cannot be written > then the fee save fails with it', async () => {
      const feeId = new Types.ObjectId().toHexString();
      feeRateModel.findOne.mockReturnValue(makeQuery(storedFee(feeId)));
      feeRateModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: feeId, system: 25 }),
      );
      brandTermsVersionModel.create.mockRejectedValueOnce(
        new Error('version write failed'),
      );

      await expect(
        service.updateFeeRate(
          { system: 25 } as never,
          feeId,
          HQ_ACCESS,
          feeActor,
        ),
      ).rejects.toThrow('version write failed');
    });
  });

  describe('getFeeRateHistory', () => {
    it('reads fee changes from the activity log, newest first, mapped to who, when and what', async () => {
      const occurred = new Date('2026-10-02T09:42:00.000Z');
      adminActivity.list.mockResolvedValue({
        data: [
          {
            _id: 'evt-1',
            occurred_at: occurred,
            actor_id: 'admin-7',
            actor_label: 'ploy.k',
            action: 'fee_rate.updated',
            metadata: {
              actor_role: 'superadmin',
              changes: [{ field: 'system', from: 30, to: 28 }],
            },
          },
        ],
        total: 11,
        page: 2,
        limit: 10,
      });

      const result = await service.getFeeRateHistory({ page: 2 });

      expect(adminActivity.list).toHaveBeenCalledWith(
        { action: 'fee_rate.updated', page: 2, limit: 10 },
        HQ_ACCESS,
      );
      expect(result).toEqual({
        data: [
          {
            id: 'evt-1',
            occurred_at: '2026-10-02T09:42:00.000Z',
            actor: { id: 'admin-7', label: 'ploy.k', role: 'superadmin' },
            changes: [{ field: 'system', from: 30, to: 28 }],
          },
        ],
        total: 11,
        page: 2,
        limit: 10,
      });
    });
  });

  describe('getOfferTermsHistory', () => {
    const offerObjectId = new Types.ObjectId();
    const offerId = offerObjectId.toHexString();
    const vnOffer = () => ({
      _id: offerObjectId,
      source: 'involve',
      offer_id: 5031,
      countries_iso: ['VN'],
    });

    it('getOfferTermsHistory > given an offer the admin may read > then it lists its versions by the stamp join key (#3106)', async () => {
      const offerQuery = makeQuery(vnOffer());
      offerModel.findById.mockReturnValue(offerQuery);
      const versionId = new Types.ObjectId();
      brandTermsVersionModel.find.mockReturnValue(
        makeQuery([
          {
            _id: versionId,
            scope: 'offer',
            effective_from: new Date('2026-10-28T03:15:00.000Z'),
            before: { max_cap: null, member_rate: 7, cap_currency: null },
            after: { max_cap: 10, member_rate: 7, cap_currency: null },
            actor_id: 'admin-7',
            actor_label: 'ploy.k',
            actor_role: 'superadmin',
            offer_source: 'involve',
            offer_id: 5031,
          },
        ]),
      );
      brandTermsVersionModel.countDocuments.mockReturnValue(makeQuery(1));

      const result = await service.getOfferTermsHistory(offerId, HQ_ACCESS);

      expect(offerQuery.select).toHaveBeenCalledWith(
        'source offer_id countries countries_iso',
      );
      expect(brandTermsVersionModel.find).toHaveBeenCalledWith({
        scope: 'offer',
        offer_source: 'involve',
        offer_id: 5031,
        offer_ref: offerObjectId,
      });
      expect(result).toEqual({
        total: 1,
        data: [
          {
            id: versionId.toHexString(),
            effective_from: '2026-10-28T03:15:00.000Z',
            actor: { id: 'admin-7', label: 'ploy.k', role: 'superadmin' },
            before: { max_cap: null, member_rate: 7, cap_currency: null },
            after: { max_cap: 10, member_rate: 7, cap_currency: null },
          },
        ],
      });
    });

    it('getOfferTermsHistory > given two offers that share a join key > then the one asked for lists only its own versions and total (#3106)', async () => {
      // A legacy offer stored without a source and an 'involve' offer with the
      // same offer_id coalesce to one join key; only the offer's _id tells the
      // two histories apart.
      const legacy = {
        _id: new Types.ObjectId(),
        offer_id: 5031,
        countries_iso: ['VN'],
      };
      const involve = {
        _id: new Types.ObjectId(),
        source: 'involve',
        offer_id: 5031,
        countries_iso: ['VN'],
      };
      const offers = [legacy, involve];
      offerModel.findById.mockImplementation((id: Types.ObjectId) =>
        makeQuery(offers.find((offer) => offer._id.equals(id)) ?? null),
      );
      const legacyVersion = {
        _id: new Types.ObjectId(),
        scope: 'offer',
        offer_ref: legacy._id,
        offer_source: 'involve',
        offer_id: 5031,
        effective_from: new Date('2026-10-28T03:15:00.000Z'),
        before: { max_cap: null, member_rate: 7, cap_currency: null },
        after: { max_cap: 10, member_rate: 7, cap_currency: null },
        actor_id: 'admin-7',
        actor_label: 'ploy.k',
        actor_role: 'superadmin',
      };
      const involveVersion = {
        ...legacyVersion,
        _id: new Types.ObjectId(),
        offer_ref: involve._id,
        effective_from: new Date('2026-10-28T04:00:00.000Z'),
      };
      const stored: Record<string, unknown>[] = [legacyVersion, involveVersion];
      // Equality on every filter key, as a find matches: the join key alone
      // matches both offers' versions, and offer_ref tells them apart.
      const storedMatching = (filter: Record<string, unknown>) =>
        stored.filter((row) =>
          Object.entries(filter).every(
            ([key, value]) => String(row[key]) === String(value),
          ),
        );
      brandTermsVersionModel.find.mockImplementation((filter) =>
        makeQuery(storedMatching(filter)),
      );
      brandTermsVersionModel.countDocuments.mockImplementation((filter) =>
        makeQuery(storedMatching(filter).length),
      );

      const legacyHistory = await service.getOfferTermsHistory(
        legacy._id.toHexString(),
        HQ_ACCESS,
      );
      expect(legacyHistory).toEqual({
        total: 1,
        data: [
          {
            id: legacyVersion._id.toHexString(),
            effective_from: '2026-10-28T03:15:00.000Z',
            actor: { id: 'admin-7', label: 'ploy.k', role: 'superadmin' },
            before: { max_cap: null, member_rate: 7, cap_currency: null },
            after: { max_cap: 10, member_rate: 7, cap_currency: null },
          },
        ],
      });
      const involveHistory = await service.getOfferTermsHistory(
        involve._id.toHexString(),
        HQ_ACCESS,
      );
      expect(involveHistory.total).toBe(1);
      expect(involveHistory.data.map((entry) => entry.id)).toEqual([
        involveVersion._id.toHexString(),
      ]);
    });

    it("getOfferTermsHistory > given an offer outside the admin's markets > then it is refused and no version is read", async () => {
      offerModel.findById.mockReturnValue(makeQuery(vnOffer()));
      const thAccess = {
        scope: { kind: 'country' as const, countryCodes: ['TH'] },
        countrySet: ['TH'] as const,
      };
      await expect(
        service.getOfferTermsHistory(offerId, thAccess),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(brandTermsVersionModel.find).not.toHaveBeenCalled();
    });

    it('getOfferTermsHistory > given no offer with that id > then it answers not found and reads no version', async () => {
      offerModel.findById.mockReturnValue(makeQuery(null));
      await expect(
        service.getOfferTermsHistory(offerId, HQ_ACCESS),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(brandTermsVersionModel.find).not.toHaveBeenCalled();
    });

    it('getOfferTermsHistory > given an id that is not an ObjectId > then it is refused before any read', async () => {
      await expect(
        service.getOfferTermsHistory('not-an-id', HQ_ACCESS),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(offerModel.findById).not.toHaveBeenCalled();
      expect(brandTermsVersionModel.find).not.toHaveBeenCalled();
    });

    it('getOfferTermsHistory > given a service built without the brand terms history model > then it answers 503, not an empty list or a TypeError (#3106)', async () => {
      // The Nest-built `service` always has the model; only a service built
      // without the optional model reaches this guard. #6402 Part 42: the
      // model is the offer review adapter's now, so this one is built
      // without it.
      const withoutHistory = Object.create(
        AdminService.prototype,
      ) as AdminService;
      Object.assign(withoutHistory as unknown as Record<string, unknown>, {
        offerReview: new MongoAdminOfferReviewAdapter(offerModel, feeRateModel),
      });
      offerModel.findById.mockReturnValue(makeQuery(vnOffer()));

      await expect(
        withoutHistory.getOfferTermsHistory(offerId, HQ_ACCESS),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(offerModel.findById).toHaveBeenCalledTimes(1);
      expect(brandTermsVersionModel.find).not.toHaveBeenCalled();
    });
  });

  /**
   * #3808: a manual offer cannot carry an AccessTrade link, because it cannot
   * take the member tag. The save is refused on both write paths before any
   * media upload or write. An AccessTrade row, and an Involve link on a manual
   * row, still save.
   */
  describe('updateOffer > manual rows and AccessTrade links (#3808)', () => {
    const offerId = new Types.ObjectId().toHexString();

    /** Sends the save through the legacy writer or the category-integrity enforced one. */
    function routeWritesThrough(writePath: string) {
      categoryIntegrity.withNormalWrite.mockImplementation(
        ({ legacy, enforced }) =>
          writePath === 'legacy' ? legacy() : enforced(),
      );
    }

    it.each(['legacy', 'enforced'])(
      'updateOffer > manual row on the %s write path > refuses an AccessTrade link with 422 and writes nothing',
      async (writePath) => {
        routeWritesThrough(writePath);
        offerModel.findById.mockReturnValue(
          makeQuery({
            _id: offerId,
            source: 'manual',
            tracking_link: 'https://invl.me/old',
          }),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId, source: 'manual' }),
        );

        await expect(
          service.updateOffer(
            offerId,
            { tracking_link: 'https://atth.me/x' },
            HQ_ACCESS,
          ),
        ).rejects.toMatchObject({
          status: 422,
          response: expect.objectContaining({
            code: 'AFFILIATE_MEMBER_TAG_UNAVAILABLE',
          }),
        });
        expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
        expect(categoryIntegrity.withIntegrityMutation).not.toHaveBeenCalled();
      },
    );

    it.each(['legacy', 'enforced'])(
      'updateOffer > AccessTrade row on the %s write path > still saves an AccessTrade link',
      async (writePath) => {
        routeWritesThrough(writePath);
        offerModel.findById.mockReturnValue(
          makeQuery({
            _id: offerId,
            source: 'accesstrade',
            tracking_link: 'https://atth.me/old',
          }),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId, source: 'accesstrade' }),
        );

        await service.updateOffer(
          offerId,
          {
            tracking_link: 'https://atth.me/x',
          },
          HQ_ACCESS,
        );

        expect(offerModel.findByIdAndUpdate).toHaveBeenCalledWith(
          new Types.ObjectId(offerId),
          {
            $set: expect.objectContaining({
              tracking_link: 'https://atth.me/x',
            }),
          },
          expect.anything(),
        );
      },
    );

    it.each(['legacy', 'enforced'])(
      'updateOffer > manual row on the %s write path > still saves an Involve link',
      async (writePath) => {
        routeWritesThrough(writePath);
        offerModel.findById.mockReturnValue(
          makeQuery({
            _id: offerId,
            source: 'manual',
            tracking_link: 'https://invl.me/old',
          }),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId, source: 'manual' }),
        );

        await service.updateOffer(
          offerId,
          {
            tracking_link: 'https://invl.me/x',
          },
          HQ_ACCESS,
        );

        expect(offerModel.findByIdAndUpdate).toHaveBeenCalledWith(
          new Types.ObjectId(offerId),
          {
            $set: expect.objectContaining({
              tracking_link: 'https://invl.me/x',
            }),
          },
          expect.anything(),
        );
      },
    );

    it('updateOffer > manual row saved with extra_store > refuses the AccessTrade link before the Top Brands config is read or written', async () => {
      routeWritesThrough('legacy');
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          source: 'manual',
          tracking_link: 'https://invl.me/old',
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(
        makeQuery({ _id: offerId, source: 'manual' }),
      );

      await expect(
        service.updateOffer(
          offerId,
          {
            tracking_link: 'https://atth.me/x',
            extra_store: true,
          },
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({
        status: 422,
        response: expect.objectContaining({
          code: 'AFFILIATE_MEMBER_TAG_UNAVAILABLE',
        }),
      });
      expect(topBrandConfigModel.findOne).not.toHaveBeenCalled();
      expect(topBrandConfigModel.updateOne).not.toHaveBeenCalled();
      expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it.each([
      ['impact', 'legacy'],
      ['impact', 'enforced'],
      ['involve', 'legacy'],
      ['involve', 'enforced'],
    ])(
      'updateOffer > %s row on the %s write path > refuses an AccessTrade link with 422 and writes nothing',
      async (source, writePath) => {
        routeWritesThrough(writePath);
        offerModel.findById.mockReturnValue(
          makeQuery({
            _id: offerId,
            source,
            tracking_link: 'https://invl.me/old',
          }),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId, source }),
        );

        await expect(
          service.updateOffer(
            offerId,
            { tracking_link: 'https://atth.me/x' },
            HQ_ACCESS,
          ),
        ).rejects.toMatchObject({
          status: 422,
          response: expect.objectContaining({
            code: 'AFFILIATE_MEMBER_TAG_UNAVAILABLE',
          }),
        });
        expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
        expect(categoryIntegrity.withIntegrityMutation).not.toHaveBeenCalled();
      },
    );

    it('updateOffer > no row for the id > keeps the not-found answer, not the member-tag refusal', async () => {
      routeWritesThrough('legacy');
      offerModel.findById.mockReturnValue(makeQuery(null));

      await expect(
        service.updateOffer(
          offerId,
          { tracking_link: 'https://atth.me/x' },
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({ status: 404 });
      expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });
  });

  describe('updateOffer > Shop now page (#3054)', () => {
    const offerId = new Types.ObjectId().toHexString();
    const tiktokRow = {
      _id: offerId,
      source: 'involve',
      offer_id: 5005,
      merchant_id: 103851,
      tracking_link: 'https://invl.us/c/5005',
      merchant_domains: ['shop.tiktok.com', 'tiktok.com'],
    };
    const productPage =
      'https://shop.tiktok.com/view/product/1729384756102938475?region=TH';

    /** Sends the save through the legacy writer or the category-integrity enforced one. */
    function routeWritesThrough(writePath: 'legacy' | 'enforced') {
      categoryIntegrity.withNormalWrite.mockImplementation(
        ({ legacy, enforced }) =>
          writePath === 'legacy' ? legacy() : enforced(),
      );
    }

    it.each(['legacy', 'enforced'] as const)(
      'updateOffer > given a product page on a reviewed domain > persists the trimmed page on the %s path',
      async (writePath) => {
        routeWritesThrough(writePath);
        offerModel.findById.mockReturnValue(makeQuery(tiktokRow));
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId }),
        );

        await service.updateOffer(
          offerId,
          {
            shop_now_url: ` ${productPage} `,
          },
          HQ_ACCESS,
        );

        const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
        expect(persisted.shop_now_url).toBe(productPage);
      },
    );

    it.each(['legacy', 'enforced'] as const)(
      'updateOffer > given null > clears the saved page on the %s path',
      async (writePath) => {
        routeWritesThrough(writePath);
        offerModel.findById.mockReturnValue(
          makeQuery({ ...tiktokRow, shop_now_url: productPage }),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId }),
        );

        await service.updateOffer(offerId, { shop_now_url: null }, HQ_ACCESS);

        const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
        expect(persisted).toHaveProperty('shop_now_url', null);
      },
    );

    it.each(['legacy', 'enforced'] as const)(
      'updateOffer > given an empty string > clears the saved page on the %s path',
      async (writePath) => {
        routeWritesThrough(writePath);
        offerModel.findById.mockReturnValue(
          makeQuery({ ...tiktokRow, shop_now_url: productPage }),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId }),
        );

        await service.updateOffer(offerId, { shop_now_url: '' }, HQ_ACCESS);

        const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
        expect(persisted).toHaveProperty('shop_now_url', null);
      },
    );

    it.each(['legacy', 'enforced'] as const)(
      'updateOffer > given no Shop now page field > leaves the saved page alone on the %s path',
      async (writePath) => {
        routeWritesThrough(writePath);
        offerModel.findById.mockReturnValue(
          makeQuery({ ...tiktokRow, shop_now_url: productPage }),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId }),
        );

        await service.updateOffer(
          offerId,
          { offer_name_display: 'TikTok' },
          HQ_ACCESS,
        );

        const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
        expect(persisted).not.toHaveProperty('shop_now_url');
      },
    );

    it('updateOffer > given a page off the reviewed domains > refuses with 400 SHOP_NOW_PAGE_REFUSED and writes nothing', async () => {
      routeWritesThrough('legacy');
      offerModel.findById.mockReturnValue(makeQuery(tiktokRow));

      await expect(
        service.updateOffer(
          offerId,
          {
            shop_now_url:
              'https://shop.example.com/view/product/1729384756102938475',
          },
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({
        status: 400,
        response: expect.objectContaining({
          code: 'SHOP_NOW_PAGE_REFUSED',
          message: expect.stringContaining('shop.example.com'),
        }),
      });
      expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('updateOffer > given a partner tracking link > refuses with 400 SHOP_NOW_PAGE_REFUSED and writes nothing', async () => {
      routeWritesThrough('legacy');
      offerModel.findById.mockReturnValue(makeQuery(tiktokRow));

      await expect(
        service.updateOffer(
          offerId,
          {
            shop_now_url: 'https://invl.me/clk123abc',
          },
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({
        status: 400,
        response: expect.objectContaining({ code: 'SHOP_NOW_PAGE_REFUSED' }),
      });
      expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('updateOffer > given a domain change that drops the saved page host > saves the domains and leaves the saved page alone (#3054)', async () => {
      routeWritesThrough('legacy');
      offerModel.findById.mockReturnValue(
        makeQuery({ ...tiktokRow, shop_now_url: productPage }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(
        offerId,
        { merchant_domains: ['example.com'] },
        HQ_ACCESS,
      );

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted).toMatchObject({ merchant_domains: ['example.com'] });
      expect(persisted).not.toHaveProperty('shop_now_url');
    });

    it('updateOffer > given a redesign-style save that re-sends the unchanged domains while a failing page is saved > saves and leaves the page as it is (#3054)', async () => {
      routeWritesThrough('legacy');
      // A share link saved before the share-link rule existed: it fails the rules now.
      offerModel.findById.mockReturnValue(
        makeQuery({
          ...tiktokRow,
          shop_now_url: 'https://vt.tiktok.com/ZS123abc/',
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      // The partner-link section sends the stored tracking link and domains, never shop_now_url.
      await service.updateOffer(
        offerId,
        {
          tracking_link: tiktokRow.tracking_link,
          merchant_domains: ['shop.tiktok.com', 'tiktok.com'],
        },
        HQ_ACCESS,
      );

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted).toMatchObject({
        merchant_domains: ['shop.tiktok.com', 'tiktok.com'],
      });
      expect(persisted).not.toHaveProperty('shop_now_url');
    });

    it('PATCH /admin/offer/:id/tracking (patchOfferTracking) > given merchant_domains and a failing saved page > saves the domains and leaves the page alone (#3054)', async () => {
      routeWritesThrough('legacy');
      offerModel.findById.mockReturnValue(
        makeQuery({
          ...tiktokRow,
          shop_now_url: 'https://vt.tiktok.com/ZS123abc/',
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      // The route forwards exactly tracking_link (optional on it) and merchant_domains.
      await service.updateOffer(
        offerId,
        {
          tracking_link: undefined,
          merchant_domains: ['shop.tiktok.com', 'tiktok.com'],
        },
        HQ_ACCESS,
      );

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted).toMatchObject({
        merchant_domains: ['shop.tiktok.com', 'tiktok.com'],
      });
      expect(persisted).not.toHaveProperty('shop_now_url');
    });

    it('updateOffer > given a page and its new domain in one save > checks the page against the new domains', async () => {
      routeWritesThrough('legacy');
      offerModel.findById.mockReturnValue(
        makeQuery({ ...tiktokRow, merchant_domains: ['shop.example.com'] }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(
        offerId,
        {
          shop_now_url: productPage,
          merchant_domains: ['shop.tiktok.com', 'tiktok.com'],
        },
        HQ_ACCESS,
      );

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted).toMatchObject({ shop_now_url: productPage });
    });
  });

  // #4969 (BE-26 fee): the program page's GoGoCash fee mode rides the Cashback
  // save. Both write paths store it; a save that sends none leaves it alone.
  // #5438 slice 3 (founder decision C): the program page's one-step accept
  // of a partner currency a sync kept a capped program out of. One write
  // saves the currency and the caps typed again, and clears the record.
  describe('acceptOfferPartnerCurrency (#5438 slice 3)', () => {
    const offerId = new Types.ObjectId().toHexString();
    const actor = { id: 'admin-5438', label: 'ops@gogocash.co' };
    const SESSION = { id: 'integrity-session' };
    const VN_ACCESS = {
      scope: { kind: 'country' as const, countryCodes: ['VN'] },
      countrySet: ['VN'] as const,
    };
    const stored = (extra: Record<string, unknown> = {}) => ({
      _id: new Types.ObjectId(offerId),
      source: 'involve',
      offer_id: 5438,
      offer_name: 'Shop TH',
      currency: 'THB',
      max_cap: 500,
      upsize_max_cap: 300,
      commission_store: 3,
      countries_iso: ['TH'],
      partner_currency_held: {
        currency: 'VND',
        kept: 'THB',
        since: new Date('2026-11-05T05:00:00.000Z'),
      },
      ...extra,
    });
    const accepted = () => ({
      ...stored({ currency: 'VND', max_cap: 15, upsize_max_cap: 9 }),
      partner_currency_held: undefined,
    });
    let findOneAndUpdate: jest.Mock;
    const GUARD = 'PROGRAM_CAP_CURRENCY_GUARD_ENABLED';
    let previousGuard: string | undefined;

    beforeEach(() => {
      // Review round 1, M1: the accept runs only while the guard is 1.
      previousGuard = process.env[GUARD];
      process.env[GUARD] = '1';
      findOneAndUpdate = jest.fn().mockReturnValue(makeQuery(accepted()));
      (offerModel as Record<string, unknown>).findOneAndUpdate =
        findOneAndUpdate;
      adminActivity.append.mockClear();
      adminActivity.appendRequired.mockClear();
      brandTermsVersionModel.create.mockClear();
    });

    afterEach(() => {
      if (previousGuard === undefined) delete process.env[GUARD];
      else process.env[GUARD] = previousGuard;
    });

    it.each([undefined, '0', 'dry-run'])(
      'A0: with the guard %p, answers 409 PARTNER_CURRENCY_NOT_HELD in its own words and writes nothing (review M1)',
      async (value) => {
        if (value === undefined) delete process.env[GUARD];
        else process.env[GUARD] = value;
        offerModel.findById.mockReturnValue(makeQuery(stored()));

        const failure = await service
          .acceptOfferPartnerCurrency(
            offerId,
            { currency: 'VND', max_cap: 15, upsize_max_cap: 9 },
            HQ_ACCESS,
            actor,
          )
          .catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(ConflictException);
        expect((failure as ConflictException).getResponse()).toEqual({
          code: 'PARTNER_CURRENCY_NOT_HELD',
          message: expect.stringContaining('The currency guard is not on'),
        });
        expect(findOneAndUpdate).not.toHaveBeenCalled();
      },
    );

    it('A1: saves the held currency and the caps typed again in one write that clears the record, with its terms version and its entry in the same transaction', async () => {
      offerModel.findById.mockReturnValue(makeQuery(stored()));

      await expect(
        service.acceptOfferPartnerCurrency(
          offerId,
          { currency: 'vnd', max_cap: 15, upsize_max_cap: 9 },
          HQ_ACCESS,
          actor,
        ),
      ).resolves.toMatchObject({ currency: 'VND', max_cap: 15 });

      expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: new Types.ObjectId(offerId),
          currency: 'THB',
          max_cap: 500,
          upsize_max_cap: 300,
          'partner_currency_held.currency': 'VND',
          'partner_currency_held.kept': 'THB',
        },
        {
          $set: {
            currency: 'VND',
            cap_currency: 'USD',
            max_cap: 15,
            upsize_max_cap: 9,
          },
          $unset: { partner_currency_held: 1 },
        },
        { returnDocument: 'after', session: SESSION },
      );
      // #3106: the caps moved, so a terms version is kept, in the write's
      // transaction.
      expect(brandTermsVersionModel.create).toHaveBeenCalledWith(
        [expect.any(Object)],
        { session: SESSION },
      );
      expect(adminActivity.appendRequired).toHaveBeenCalledTimes(1);
      expect(adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'offer.partner_currency.accepted',
          entity_type: 'offer',
          entity_id: offerId,
          actor_id: 'admin-5438',
          metadata: expect.objectContaining({
            partner_currency: 'VND',
            currency_kept: 'THB',
            cap_currency_before: 'THB',
            cap_currency_after: 'USD',
            max_cap_before: 500,
            max_cap_after: 15,
            upsize_max_cap_before: 300,
            upsize_max_cap_after: 9,
          }),
        }),
        SESSION,
      );
      // The ordinary save's history row would print 500 as USD.
      expect(adminActivity.append).not.toHaveBeenCalled();
    });

    it.each([
      [
        'holds no partner currency',
        { partner_currency_held: undefined },
        'VND',
      ],
      ['holds another one', {}, 'USD'],
      ['kept a currency it no longer has', { currency: 'MYR' }, 'VND'],
    ])(
      'A2: answers 409 PARTNER_CURRENCY_NOT_HELD for a program that %s, and writes nothing',
      async (_label, extra, sent) => {
        offerModel.findById.mockReturnValue(makeQuery(stored(extra)));

        const failure = await service
          .acceptOfferPartnerCurrency(
            offerId,
            { currency: sent, max_cap: 15, upsize_max_cap: 9 },
            HQ_ACCESS,
            actor,
          )
          .catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(ConflictException);
        expect((failure as ConflictException).getResponse()).toEqual({
          code: 'PARTNER_CURRENCY_NOT_HELD',
          message: expect.stringContaining('nothing was saved'),
        });
        expect(findOneAndUpdate).not.toHaveBeenCalled();
        expect(adminActivity.appendRequired).not.toHaveBeenCalled();
      },
    );

    it('A3: answers 409 when a sync changed the record between the check and the write, and records nothing', async () => {
      offerModel.findById.mockReturnValue(makeQuery(stored()));
      findOneAndUpdate.mockReturnValue(makeQuery(null));

      await expect(
        service.acceptOfferPartnerCurrency(
          offerId,
          { currency: 'VND', max_cap: 15, upsize_max_cap: 9 },
          HQ_ACCESS,
          actor,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(brandTermsVersionModel.create).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it.each([
      ['the Max cap', { upsize_max_cap: 9 }, 'Type the Max cap again in USD'],
      [
        'the upsize Max cap',
        { max_cap: 15, upsize_max_cap: null },
        'Type the Upsize Max cap again in USD',
      ],
    ])(
      'A4: answers 400 when %s the program has is not typed again, and writes nothing',
      async (_label, caps, message) => {
        offerModel.findById.mockReturnValue(makeQuery(stored()));

        await expect(
          service.acceptOfferPartnerCurrency(
            offerId,
            { currency: 'VND', ...caps },
            HQ_ACCESS,
            actor,
          ),
        ).rejects.toThrow(message);
        expect(findOneAndUpdate).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['a valid accept', { currency: 'VND', max_cap: 15, upsize_max_cap: 9 }],
      // Review round 1, L6: the scope answers first, so the 403 never tells
      // whether the program holds a currency or which caps it has.
      ['a wrong currency', { currency: 'USD', max_cap: 15, upsize_max_cap: 9 }],
      ['a missing cap', { currency: 'VND', max_cap: 15 }],
    ])(
      "A5: refuses a country admin outside the program's market before anything is checked or written, for %s",
      async (_label, body) => {
        offerModel.findById.mockReturnValue(makeQuery(stored()));

        await expect(
          service.acceptOfferPartnerCurrency(
            offerId,
            body,
            VN_ACCESS as never,
            actor,
          ),
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(findOneAndUpdate).not.toHaveBeenCalled();
      },
    );

    it('A6: on the legacy path, writes with no session and appends its entry after', async () => {
      categoryIntegrity.withNormalWrite.mockImplementationOnce(
        ({ legacy }: { legacy: () => unknown }) => legacy(),
      );
      offerModel.findById.mockReturnValue(makeQuery(stored()));

      await service.acceptOfferPartnerCurrency(
        offerId,
        { currency: 'VND', max_cap: 15, upsize_max_cap: 9 },
        HQ_ACCESS,
        actor,
      );

      expect(findOneAndUpdate.mock.calls[0][2]).toEqual({
        returnDocument: 'after',
      });
      expect(adminActivity.append).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'offer.partner_currency.accepted' }),
      );
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('A7: answers 404 for a program that does not exist', async () => {
      offerModel.findById.mockReturnValue(makeQuery(null));

      await expect(
        service.acceptOfferPartnerCurrency(
          offerId,
          { currency: 'VND' },
          HQ_ACCESS,
          actor,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('updateOffer > GoGoCash fee mode (#4969)', () => {
    const offerId = new Types.ObjectId().toHexString();
    const program = {
      _id: offerId,
      brand_id: new Types.ObjectId().toHexString(),
      source: 'involve',
      offer_id: 4969,
      offer_name_display: 'Shopee TH - CPS',
      commission_store: 2.94,
      commissions: [{ Commission: '4.2%' }],
    };
    const ADMIN = { id: 'admin-7', label: 'ploy.k', role: 'superadmin' };

    function routeWritesThrough(writePath: 'legacy' | 'enforced') {
      categoryIntegrity.withNormalWrite.mockImplementation(
        ({ legacy, enforced }) =>
          writePath === 'legacy' ? legacy() : enforced(),
      );
    }

    beforeEach(() => {
      // A save that sends rates reads Fee Structure for the member-rate flag.
      feeRateModel.findOne.mockReturnValue(makeQuery({ system: 30 }));
    });

    it.each(['legacy', 'enforced'] as const)(
      'updateOffer > given Manual with the typed rate > stores both on the %s path',
      async (writePath) => {
        routeWritesThrough(writePath);
        offerModel.findById.mockReturnValue(makeQuery(program));
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ ...program, commission_store: 3, fee_mode: 'manual' }),
        );

        await service.updateOffer(
          offerId,
          { commission_store: 3, fee_mode: 'manual' },
          HQ_ACCESS,
          ADMIN,
        );

        const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
        expect(persisted).toMatchObject({
          commission_store: 3,
          fee_mode: 'manual',
        });
      },
    );

    it.each(['legacy', 'enforced'] as const)(
      'updateOffer > given Auto > stores it on the %s path, so a program can leave Manual',
      async (writePath) => {
        routeWritesThrough(writePath);
        offerModel.findById.mockReturnValue(
          makeQuery({ ...program, fee_mode: 'manual' }),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ ...program, fee_mode: 'auto' }),
        );

        await service.updateOffer(offerId, { fee_mode: 'auto' }, HQ_ACCESS);

        const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
        expect(persisted).toHaveProperty('fee_mode', 'auto');
      },
    );

    it.each(['legacy', 'enforced'] as const)(
      'updateOffer > given a save that sends no mode > leaves the stored mode alone on the %s path',
      async (writePath) => {
        routeWritesThrough(writePath);
        offerModel.findById.mockReturnValue(
          makeQuery({ ...program, fee_mode: 'manual' }),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ ...program, fee_mode: 'manual' }),
        );

        await service.updateOffer(offerId, { max_cap: 25 }, HQ_ACCESS);

        const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
        expect(persisted).not.toHaveProperty('fee_mode');
      },
    );

    it('updateOffer > given Manual on an Auto program > records the change in its brand history with who saved it', async () => {
      routeWritesThrough('legacy');
      offerModel.findById.mockReturnValue(makeQuery(program));
      offerModel.findByIdAndUpdate.mockReturnValue(
        makeQuery({ ...program, fee_mode: 'manual' }),
      );

      await service.updateOffer(
        offerId,
        { fee_mode: 'manual' },
        HQ_ACCESS,
        ADMIN,
      );

      const updated = adminActivity.append.mock.calls
        .map(([entry]) => entry)
        .filter((entry) => entry.action === 'offer.updated');
      expect(updated).toEqual([
        expect.objectContaining({
          actor_id: 'admin-7',
          entity_id: offerId,
          summary: 'Changed GoGoCash fee on Shopee TH - CPS: auto → manual',
          metadata: expect.objectContaining({
            brand_id: program.brand_id,
            changes: [{ field: 'fee_mode', from: 'auto', to: 'manual' }],
          }),
        }),
      ]);
    });

    it('updateOffer > given Auto on a program that never saved a mode > records no change (no mode reads as Auto)', async () => {
      routeWritesThrough('legacy');
      offerModel.findById.mockReturnValue(makeQuery(program));
      offerModel.findByIdAndUpdate.mockReturnValue(
        makeQuery({ ...program, fee_mode: 'auto' }),
      );

      await service.updateOffer(
        offerId,
        { fee_mode: 'auto' },
        HQ_ACCESS,
        ADMIN,
      );

      expect(
        adminActivity.append.mock.calls.filter(
          ([entry]) => entry.action === 'offer.updated',
        ),
      ).toEqual([]);
    });

    // Review round 1, finding 1: the admin page saves one section at a time,
    // and the controller passes every field the save did not send as
    // undefined. Only a field the save sends is a change: a Max cap save on a
    // Manual program said "GoGoCash fee: manual → auto" and "cashback rate:
    // 2.94 → none" while neither changed.
    it('updateOffer > given a partial save with unsent fields as undefined on a Manual program > records only the field it changed', async () => {
      routeWritesThrough('legacy');
      offerModel.findById.mockReturnValue(
        makeQuery({ ...program, fee_mode: 'manual', max_cap: 10 }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(
        makeQuery({ ...program, fee_mode: 'manual', max_cap: 25 }),
      );

      await service.updateOffer(
        offerId,
        {
          max_cap: 25,
          fee_mode: undefined,
          commission_store: undefined,
          competitor_rates: undefined,
          disabled: undefined,
          tracking_link: undefined,
        },
        HQ_ACCESS,
        ADMIN,
      );

      const updated = adminActivity.append.mock.calls
        .map(([entry]) => entry)
        .filter((entry) => entry.action === 'offer.updated');
      expect(updated).toEqual([
        expect.objectContaining({
          summary: 'Changed max cap on Shopee TH - CPS: 10.00 → 25.00',
          metadata: expect.objectContaining({
            changes: [{ field: 'max_cap', from: 10, to: 25 }],
          }),
        }),
      ]);
      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted).not.toHaveProperty('fee_mode');
    });

    /**
     * The program as stored. Each read returns it as it is when the read is
     * made, so a concurrent save can change what a later read sees. The
     * write applies its `$set` to it (review round 1, M2): a before read
     * placed after the write sees the saved row, finds no change and records
     * no history row, so a test that expects the row fails.
     */
    function storedProgram(initial: Record<string, unknown>) {
      const state = {
        row: { ...initial },
        reads: [] as ReturnType<typeof makeQuery>[],
      };
      offerModel.findById.mockImplementation(() => {
        const query = makeQuery({ ...state.row });
        state.reads.push(query);
        return query;
      });
      offerModel.findByIdAndUpdate.mockImplementation(
        (_id: unknown, mutation: { $set?: Record<string, unknown> }) => {
          state.row = { ...state.row, ...(mutation.$set ?? {}) };
          return makeQuery({ ...state.row });
        },
      );
      return state;
    }

    /** The reads that took the programme history's before snapshot. */
    function programmeBeforeReads(state: {
      reads: ReturnType<typeof makeQuery>[];
    }) {
      return state.reads.filter((query) =>
        query.select.mock.calls.some(([fields]) =>
          String(fields).split(' ').includes('fee_mode'),
        ),
      );
    }

    function offerUpdatedRows(mock: jest.Mock) {
      return mock.mock.calls.filter(
        ([entry]) => (entry as { action?: string }).action === 'offer.updated',
      );
    }

    // #5466 (review round 2 of #5445): on the integrity path (production)
    // the history row takes its before from the write's own transaction and
    // is appended inside it. A before read ahead of the write could log
    // "auto → manual" for a save that changed nothing, and an append after
    // the commit could fail and leave a saved change with no row.
    describe('on the integrity path, the history row is part of the write (#5466)', () => {
      const SESSION = { id: 'integrity-session' };

      beforeEach(() => {
        routeWritesThrough('enforced');
      });

      it('updateOffer > given a change of mode > appends the row with the write, in its transaction', async () => {
        const committed = { done: false };
        let committedWhenAppended: boolean | null = null;
        categoryIntegrity.withIntegrityMutation.mockImplementation(
          async (writer: (session: unknown) => Promise<unknown>) => {
            const result = await writer(SESSION);
            committed.done = true;
            return result;
          },
        );
        adminActivity.appendRequired.mockImplementation(async (entry) => {
          if (entry.action === 'offer.updated') {
            committedWhenAppended = committed.done;
          }
        });
        const state = storedProgram(program);

        await service.updateOffer(
          offerId,
          { fee_mode: 'manual' },
          HQ_ACCESS,
          ADMIN,
        );

        // The write went through, and the before was read in its
        // transaction, ahead of it: read after it, the before is the saved
        // Manual row and there is no row to append.
        expect(state.row).toHaveProperty('fee_mode', 'manual');
        const beforeReads = programmeBeforeReads(state);
        expect(beforeReads).toHaveLength(1);
        expect(beforeReads[0].session).toHaveBeenCalledWith(SESSION);
        const rows = offerUpdatedRows(adminActivity.appendRequired);
        expect(rows).toEqual([
          [
            expect.objectContaining({
              actor_id: 'admin-7',
              entity_id: offerId,
              summary: 'Changed GoGoCash fee on Shopee TH - CPS: auto → manual',
              metadata: expect.objectContaining({
                changes: [{ field: 'fee_mode', from: 'auto', to: 'manual' }],
              }),
            }),
            SESSION,
          ],
        ]);
        expect(committedWhenAppended).toBe(false);
        expect(offerUpdatedRows(adminActivity.append)).toEqual([]);
      });

      it('updateOffer > given a concurrent save set Manual before this one wrote > logs no change for this Manual save', async () => {
        const state = storedProgram(program);
        categoryIntegrity.withIntegrityMutation.mockImplementation(
          async (writer: (session: unknown) => Promise<unknown>) => {
            // Another admin's save commits first: the program is Manual by
            // the time this save's transaction reads and writes it.
            state.row = { ...state.row, fee_mode: 'manual' };
            return writer(SESSION);
          },
        );

        await service.updateOffer(
          offerId,
          { fee_mode: 'manual' },
          HQ_ACCESS,
          ADMIN,
        );

        expect(offerUpdatedRows(adminActivity.appendRequired)).toEqual([]);
        expect(offerUpdatedRows(adminActivity.append)).toEqual([]);
      });

      it('updateOffer > given a row that cannot be saved > fails the save inside its transaction', async () => {
        categoryIntegrity.withIntegrityMutation.mockImplementation(
          async (writer: (session: unknown) => Promise<unknown>) =>
            writer(SESSION),
        );
        adminActivity.appendRequired.mockRejectedValue(
          new Error('activity write failed'),
        );
        storedProgram(program);

        await expect(
          service.updateOffer(
            offerId,
            { fee_mode: 'manual' },
            HQ_ACCESS,
            ADMIN,
          ),
        ).rejects.toThrow('activity write failed');
        // The failure came from inside the transaction, before its commit.
        expect(categoryIntegrity.withIntegrityMutation).toHaveBeenCalledTimes(
          1,
        );
        expect(offerUpdatedRows(adminActivity.append)).toEqual([]);
      });

      it('updateOffer > given no admin identity > reads no before and appends no row', async () => {
        categoryIntegrity.withIntegrityMutation.mockImplementation(
          async (writer: (session: unknown) => Promise<unknown>) =>
            writer(SESSION),
        );
        const state = storedProgram(program);

        await service.updateOffer(offerId, { max_cap: 25 }, HQ_ACCESS);

        expect(state.row).toHaveProperty('max_cap', 25);
        expect(programmeBeforeReads(state)).toEqual([]);
        expect(offerUpdatedRows(adminActivity.appendRequired)).toEqual([]);
        expect(offerUpdatedRows(adminActivity.append)).toEqual([]);
      });
    });

    // Review round 1, M2 and L3: the legacy path (no integrity marker) has
    // no transaction. Its before is read ahead of the write, and the row is
    // appended after the write and its Top Brands syncs, as before #5466.
    describe('on the legacy path, the history row follows the write (#5466)', () => {
      beforeEach(() => {
        routeWritesThrough('legacy');
      });

      it('updateOffer > given a change of mode > reads the before ahead of the write and records the change', async () => {
        const state = storedProgram(program);

        await service.updateOffer(
          offerId,
          { fee_mode: 'manual' },
          HQ_ACCESS,
          ADMIN,
        );

        expect(state.row).toHaveProperty('fee_mode', 'manual');
        expect(programmeBeforeReads(state)).toHaveLength(1);
        expect(offerUpdatedRows(adminActivity.append)).toEqual([
          [
            expect.objectContaining({
              actor_id: 'admin-7',
              entity_id: offerId,
              summary: 'Changed GoGoCash fee on Shopee TH - CPS: auto → manual',
              metadata: expect.objectContaining({
                changes: [{ field: 'fee_mode', from: 'auto', to: 'manual' }],
              }),
            }),
          ],
        ]);
        expect(offerUpdatedRows(adminActivity.appendRequired)).toEqual([]);
      });

      it('updateOffer > given the Live switch turned off and a history row that cannot be saved > still takes the program out of Top brands, and the error is the append error', async () => {
        const state = storedProgram(program);
        adminActivity.append.mockImplementation(async (entry) => {
          if (entry.action === 'offer.updated') {
            throw new Error('activity write failed');
          }
        });

        await expect(
          service.updateOffer(offerId, { disabled: true }, HQ_ACCESS, ADMIN),
        ).rejects.toThrow(/^activity write failed$/);

        // The write stands, so its Top Brands removal (#479) ran too.
        expect(state.row).toHaveProperty('disabled', true);
        expect(topBrandConfigModel.updateOne).toHaveBeenCalledWith(
          {},
          {
            $pull: {
              brands: { offerId },
              brandsDesktop: { offerId },
              brandsMobile: { offerId },
            },
          },
        );
      });

      it.each([
        ['enabling Top Brand', 'extra_store', true],
        ['clearing Top Brand', 'extra_store', false],
        ['switching off the programme', 'disabled', true],
      ] as const)(
        '%s updates stored Top brands in the existing order',
        async (_site, field, value) => {
          const enabling = field === 'extra_store' && value;
          const state = storedProgram({ ...program, extra_store: !enabling });
          const store = FakeTopBrandStore.working();
          const target = { offerId, cashback: '' };
          const neighbour = {
            offerId: '6442fb000000000000000002',
            cashback: '',
          };
          const before = enabling ? [neighbour] : [neighbour, target];
          store.insert('configs', [
            {
              _id: new Types.ObjectId(),
              brands: before,
              brandsDesktop: before,
              brandsMobile: before,
            },
          ]);
          topBrandConfigModel.findOne.mockImplementation(() =>
            store.configModel.findOne(),
          );
          const observedOfferValues: unknown[] = [];
          topBrandConfigModel.updateOne.mockImplementation(
            (...args: Parameters<typeof store.configModel.updateOne>) => {
              observedOfferValues.push(state.row[field]);
              return store.configModel.updateOne(...args);
            },
          );

          await expect(
            service.updateOffer(offerId, { [field]: value }, HQ_ACCESS, ADMIN),
          ).resolves.toHaveProperty(field, value);

          expect(state.row).toHaveProperty(field, value);
          const expected = enabling ? [neighbour, target] : [neighbour];
          expect(store.configs[0].brands).toStrictEqual(expected);
          expect(store.configs[0].brandsDesktop).toStrictEqual(expected);
          expect(store.configs[0].brandsMobile).toStrictEqual(expected);
          expect(observedOfferValues).toStrictEqual([enabling ? false : value]);
        },
      );
    });

    // Review round 1, finding 1, end to end (the review's probe): the real
    // controller turns a section save into the request this service gets.
    // The Live toggle sends only `disabled`; on a Manual program the brand
    // change history records the switch alone, and the stored mode and rate
    // stay as they were.
    it('updateOffer > given the Live toggle through the real controller on a Manual program > records only the switch', async () => {
      routeWritesThrough('legacy');
      const stored = {
        ...program,
        fee_mode: 'manual',
        max_cap: 10,
        disabled: false,
      };
      offerModel.findById.mockReturnValue(makeQuery(stored));
      offerModel.findByIdAndUpdate.mockReturnValue(
        makeQuery({ ...stored, disabled: true }),
      );
      // Only the service is used by this route; no scope service is HQ.
      const controller = new AdminController(
        service,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        undefined as never,
        {} as never,
        {} as never,
      );

      await controller.updateOffer(offerId, { disabled: 'true' } as never, {}, {
        user: { sub: ADMIN.id, username: ADMIN.label },
      } as never);

      const updated = adminActivity.append.mock.calls
        .map(([entry]) => entry)
        .filter((entry) => entry.action === 'offer.updated');
      expect(updated.map((entry) => entry.metadata.changes)).toEqual([
        [{ field: 'disabled', from: false, to: true }],
      ]);
      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted).not.toHaveProperty('fee_mode');
      expect(persisted).toMatchObject({
        disabled: true,
        commission_store: 2.94,
        max_cap: 10,
      });
    });
  });

  describe('updateOffer', () => {
    const offerId = new Types.ObjectId().toHexString();

    // #3106: a save that moves a brand's Max cap or member rate appends a
    // brand-terms version, naming who saved it.
    it('updateOffer > given a Max cap switched on > then it records the brand terms version with who saved it (#3106)', async () => {
      categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
        legacy(),
      );
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          source: 'involve',
          offer_id: 42,
          max_cap: 0,
          commission_store: 2.94,
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(
        makeQuery({
          _id: offerId,
          source: 'involve',
          offer_id: 42,
          max_cap: 10,
          commission_store: 2.94,
        }),
      );

      const t0 = Date.now();
      await service.updateOffer(offerId, { max_cap: 10 }, HQ_ACCESS, {
        id: 'admin-7',
        label: 'ploy.k',
        role: 'superadmin',
      });
      const t1 = Date.now();

      expect(brandTermsVersionModel.create).toHaveBeenCalledTimes(1);
      // #3106: the brand save's version takes effect at the save, not a later instant.
      const at = (
        brandTermsVersionModel.create.mock.calls[0][0][0].effective_from as Date
      ).getTime();
      expect(at).toBeGreaterThanOrEqual(t0);
      expect(at).toBeLessThanOrEqual(t1);
      expect(brandTermsVersionModel.create.mock.calls[0]).toEqual([
        [
          expect.objectContaining({
            scope: 'offer',
            offer_ref: offerId,
            offer_source: 'involve',
            offer_id: 42,
            before: { max_cap: 0, member_rate: 2.94, cap_currency: null },
            after: { max_cap: 10, member_rate: 2.94, cap_currency: null },
            actor_id: 'admin-7',
            effective_from: expect.any(Date),
          }),
        ],
      ]);
    });

    it('updateOffer > given a save that leaves the Max cap and member rate as they were > then no terms version is recorded', async () => {
      categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
        legacy(),
      );
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          source: 'involve',
          offer_id: 42,
          max_cap: 50,
          commission_store: 2.94,
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(
        makeQuery({
          _id: offerId,
          source: 'involve',
          offer_id: 42,
          max_cap: 50,
          commission_store: 2.94,
        }),
      );

      await service.updateOffer(
        offerId,
        { offer_name_display: 'Nike' },
        HQ_ACCESS,
      );

      expect(brandTermsVersionModel.create).not.toHaveBeenCalled();
    });

    it('updateOffer > given an AccessTrade brand whose Max cap is switched on > then the version is keyed to AccessTrade, not Involve (#3106)', async () => {
      categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
        legacy(),
      );
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          source: 'accesstrade',
          offer_id: 42,
          max_cap: 0,
          commission_store: 2.94,
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(
        makeQuery({
          _id: offerId,
          source: 'accesstrade',
          offer_id: 42,
          max_cap: 10,
          commission_store: 2.94,
        }),
      );

      await service.updateOffer(offerId, { max_cap: 10 }, HQ_ACCESS, {
        id: 'admin-7',
        label: 'ploy.k',
        role: 'superadmin',
      });

      expect(brandTermsVersionModel.create).toHaveBeenCalledTimes(1);
      expect(brandTermsVersionModel.create.mock.calls[0]).toEqual([
        [
          expect.objectContaining({
            scope: 'offer',
            offer_source: 'accesstrade',
            offer_id: 42,
          }),
        ],
      ]);
    });

    it('updateOffer > given the terms version cannot be written outside a transaction > then the brand save still succeeds', async () => {
      categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
        legacy(),
      );
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          source: 'involve',
          offer_id: 42,
          max_cap: 0,
          commission_store: 2.94,
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(
        makeQuery({
          _id: offerId,
          source: 'involve',
          offer_id: 42,
          max_cap: 10,
          commission_store: 2.94,
        }),
      );
      brandTermsVersionModel.create.mockRejectedValueOnce(
        new Error('version write failed'),
      );
      const errorLog = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      try {
        await expect(
          service.updateOffer(offerId, { max_cap: 10 }, HQ_ACCESS, {
            id: 'admin-7',
            label: 'ploy.k',
            role: 'superadmin',
          }),
        ).resolves.toMatchObject({ max_cap: 10 });
        expect(errorLog).toHaveBeenCalledWith(
          expect.stringContaining('brand_terms_version_not_recorded offer='),
        );
      } finally {
        errorLog.mockRestore();
      }
    });

    it("updateOffer > through the integrity write > given a member rate change > then the version is written in the save's session (#3106)", async () => {
      const session = { id: 'integrity-session' };
      categoryIntegrity.withIntegrityMutation.mockImplementation((writer) =>
        writer(session),
      );
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          source: 'involve',
          offer_id: 42,
          max_cap: 50,
          commission_store: 2.94,
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(
        makeQuery({
          _id: offerId,
          source: 'involve',
          offer_id: 42,
          max_cap: 50,
          commission_store: 5,
        }),
      );

      await service.updateOffer(offerId, { commission_store: 5 }, HQ_ACCESS);

      expect(categoryIntegrity.withIntegrityMutation).toHaveBeenCalledTimes(1);
      expect(brandTermsVersionModel.create).toHaveBeenCalledTimes(1);
      expect(brandTermsVersionModel.create).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            scope: 'offer',
            before: { max_cap: 50, member_rate: 2.94, cap_currency: null },
            after: { max_cap: 50, member_rate: 5, cap_currency: null },
            actor_id: null,
          }),
        ],
        { session },
      );
    });

    it("updateOffer > through the integrity write > given the version cannot be written in the save's session > then the save fails with it (#3106)", async () => {
      const session = { id: 'integrity-session' };
      categoryIntegrity.withIntegrityMutation.mockImplementation((writer) =>
        writer(session),
      );
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          source: 'involve',
          offer_id: 42,
          max_cap: 50,
          commission_store: 2.94,
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(
        makeQuery({
          _id: offerId,
          source: 'involve',
          offer_id: 42,
          max_cap: 50,
          commission_store: 5,
        }),
      );
      brandTermsVersionModel.create.mockRejectedValueOnce(
        new Error('version write failed'),
      );

      await expect(
        service.updateOffer(offerId, { commission_store: 5 }, HQ_ACCESS),
      ).rejects.toThrow('version write failed');
    });

    it("updateOffer > through the integrity write > given a Max-cap-only save from a signed-in admin > then the version names that admin and is written in the save's session (#3106)", async () => {
      const session = { id: 'integrity-session' };
      categoryIntegrity.withIntegrityMutation.mockImplementation((writer) =>
        writer(session),
      );
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          source: 'involve',
          offer_id: 42,
          max_cap: 0,
          commission_store: 2.94,
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(
        makeQuery({
          _id: offerId,
          source: 'involve',
          offer_id: 42,
          max_cap: 10,
          commission_store: 2.94,
        }),
      );

      await service.updateOffer(offerId, { max_cap: 10 }, HQ_ACCESS, {
        id: 'admin-7',
        label: 'ploy.k',
        role: 'superadmin',
      });

      expect(brandTermsVersionModel.create).toHaveBeenCalledTimes(1);
      expect(brandTermsVersionModel.create).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            actor_id: 'admin-7',
            after: { max_cap: 10, member_rate: 2.94, cap_currency: null },
          }),
        ],
        { session },
      );
    });

    it('updateOffer > before activation > preserves the standalone legacy update before readiness or durable media gates', async () => {
      categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
        legacy(),
      );
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          logo_desktop: 'old-logo',
          logo_mobile: 'old-logo',
          categories: 'Shopping',
        }),
      );
      storedMediaService.replace.mockResolvedValue('legacy-new-logo');
      offerModel.findByIdAndUpdate.mockReturnValue(
        makeQuery({ _id: offerId, logo_desktop: 'legacy-new-logo' }),
      );

      await service.updateOffer(
        offerId,
        {
          logo_desktop: { originalname: 'logo.png' } as Express.Multer.File,
          policy_category_id: '507f1f77bcf86cd799439011',
          product_type: [],
        },
        HQ_ACCESS,
      );

      expect(storedMediaService.replace).toHaveBeenCalledWith(
        expect.objectContaining({ originalname: 'logo.png' }),
        MEDIA_FOLDER.BRANDS,
        'old-logo',
      );
      expect(
        categoryIntegrity.assertPolicyCategoryAssignmentReady,
      ).not.toHaveBeenCalled();
      expect(categoryIntegrity.withIntegrityMutation).not.toHaveBeenCalled();
      expect(policyMediaWrite.execute).not.toHaveBeenCalled();
      expect(offerModel.findByIdAndUpdate.mock.calls[0][2]).toEqual({
        returnDocument: 'after',
      });
    });

    /**
     * #493 — the wide hero banner and the square logo both uploaded into `brands`,
     * whose 1024px cap is sized for logos. A 2400-3840px banner was downsampled on
     * upload and the original was never retained, so the loss is permanent. The banner
     * role now routes to its own 1920px folder; the logo must NOT follow it.
     */
    it('updateOffer > given a banner upload > then it stores under brand-banners while the logo stays under brands', async () => {
      categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
        legacy(),
      );
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          logo_desktop: 'old-logo',
          banner: 'old-banner',
          categories: 'Shopping',
        }),
      );
      storedMediaService.replace.mockResolvedValue('new-asset');
      offerModel.findByIdAndUpdate.mockReturnValue(
        makeQuery({ _id: offerId, banner: 'new-asset' }),
      );

      await service.updateOffer(
        offerId,
        {
          logo_desktop: { originalname: 'logo.png' } as Express.Multer.File,
          banner: { originalname: 'hero.png' } as Express.Multer.File,
          policy_category_id: '507f1f77bcf86cd799439011',
          product_type: [],
        },
        HQ_ACCESS,
      );

      expect(storedMediaService.replace).toHaveBeenCalledWith(
        expect.objectContaining({ originalname: 'hero.png' }),
        MEDIA_FOLDER.BRAND_BANNERS,
        'old-banner',
      );
      expect(storedMediaService.replace).toHaveBeenCalledWith(
        expect.objectContaining({ originalname: 'logo.png' }),
        MEDIA_FOLDER.BRANDS,
        'old-logo',
      );
    });

    // #2837 slice 1: a negative Max cap is refused before any read or write.
    it('updateOffer > given a negative max_cap > then refuses before any read or write', async () => {
      offerModel.findById.mockReturnValue(
        makeQuery({ _id: offerId, max_cap: 500 }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      const failure = await service
        .updateOffer(offerId, { max_cap: -5, product_type: [] }, HQ_ACCESS)
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(BadRequestException);
      expect(failure).toMatchObject({ message: 'Max cap cannot be negative' });
      expect(offerModel.findById).not.toHaveBeenCalled();
      expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(categoryIntegrity.withNormalWrite).not.toHaveBeenCalled();
    });

    it('updateOffer > given a negative upsize_max_cap > then refuses before any read or write', async () => {
      offerModel.findById.mockReturnValue(
        makeQuery({ _id: offerId, upsize_max_cap: 800 }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      const failure = await service
        .updateOffer(
          offerId,
          { upsize_max_cap: -1, product_type: [] },
          HQ_ACCESS,
        )
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(BadRequestException);
      expect(failure).toMatchObject({
        message: 'Upsize Max cap cannot be negative',
      });
      expect(offerModel.findById).not.toHaveBeenCalled();
      expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(categoryIntegrity.withNormalWrite).not.toHaveBeenCalled();
    });

    it('updateOffer > given a negative max_cap with a new banner > then refuses before the media replace', async () => {
      categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
        legacy(),
      );
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          banner: 'old-banner',
          max_cap: 500,
          categories: 'Shopping',
        }),
      );
      storedMediaService.replace.mockResolvedValue('new-asset');
      offerModel.findByIdAndUpdate.mockReturnValue(
        makeQuery({ _id: offerId, banner: 'new-asset' }),
      );

      const failure = await service
        .updateOffer(
          offerId,
          {
            max_cap: -5,
            banner: { originalname: 'hero.png' } as Express.Multer.File,
            policy_category_id: '507f1f77bcf86cd799439011',
            product_type: [],
          },
          HQ_ACCESS,
        )
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(BadRequestException);
      expect(storedMediaService.replace).not.toHaveBeenCalled();
      expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('updateOffer > given an unknown offer id > then it throws "Offer not found"', async () => {
      offerModel.findById.mockReturnValue(makeQuery(null));

      await expect(
        service.updateOffer(
          new Types.ObjectId().toHexString(),
          {
            product_type: [],
          },
          HQ_ACCESS,
        ),
      ).rejects.toThrow('Offer not found');
    });

    it('updateOffer > ready v2 without media or category changes > fences the offer patch in an integrity transaction', async () => {
      const session = { id: 'integrity-session' };
      categoryIntegrity.withIntegrityMutation.mockImplementation((writer) =>
        writer(session),
      );
      offerModel.findById.mockReturnValue(makeQuery({ _id: offerId }));
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(offerId, { product_type: [] }, HQ_ACCESS);

      expect(categoryIntegrity.withIntegrityMutation).toHaveBeenCalledTimes(1);
      expect(offerModel.findByIdAndUpdate).toHaveBeenCalledWith(
        new Types.ObjectId(offerId),
        expect.any(Object),
        { returnDocument: 'after', session },
      );
    });

    it('updateOffer > given a new desktop logo > then it journals old references transactionally and persists the new URL', async () => {
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          offer_name_display: 'ติ๊กต็อกช็อป',
          offer_name: 'TikTok Shop',
          logo_desktop: 'old-logo',
          logo_mobile: 'keep-mobile',
        }),
      );
      storedMediaService.upload.mockResolvedValue(
        'https://storage.googleapis.com/gogocash-catalog-staging/brands/new-logo.png',
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(
        offerId,
        {
          logo_desktop: { originalname: 'logo.png' } as Express.Multer.File,
          product_type: [],
        },
        HQ_ACCESS,
      );

      expect(storedMediaService.upload).toHaveBeenCalledWith(
        expect.objectContaining({ originalname: 'logo.png' }),
        'brands',
      );
      expect(storedMediaService.replace).not.toHaveBeenCalled();
      expect(policyMediaWrite.execute).toHaveBeenCalledWith(
        expect.objectContaining({
          uploads: [
            expect.objectContaining({
              role: 'logo',
              keyPath: `tiktok-shop/${offerId}/logo`,
            }),
          ],
        }),
      );
      expect(policyMediaCleanup.journalLegacyReplacements).toHaveBeenCalledWith(
        expect.objectContaining({
          owner_type: 'offer',
          owner_id: new Types.ObjectId(offerId),
          reason: 'offer-replaced',
          references: expect.arrayContaining(['old-logo', 'keep-mobile']),
        }),
        tokenOf({ id: 'integrity-session' }),
      );
      expect(policyMediaCleanup.processRequest).toHaveBeenCalledWith(
        expect.stringMatching(/^offer-media:/),
      );
      expect(storedMediaService.deleteStored).not.toHaveBeenCalledWith(
        'old-logo',
      );
      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted.logo_desktop).toBe(
        'https://storage.googleapis.com/gogocash-catalog-staging/brands/new-logo.png',
      );
      expect(persisted.logo).toBe(
        'https://storage.googleapis.com/gogocash-catalog-staging/brands/new-logo.png',
      );
      expect(persisted.logo_mobile).toBe(
        'https://storage.googleapis.com/gogocash-catalog-staging/brands/new-logo.png',
      );
    });

    it('updateOffer > committed replacement still has cleanup debt > returns the cleanup request key explicitly', async () => {
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          logo_desktop: 'old-logo',
          logo_mobile: 'old-logo',
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(
        makeQuery({ _id: offerId, offer_name: 'Saved offer' }),
      );
      policyMediaCleanup.processRequest.mockResolvedValueOnce({
        deleted: 0,
        pending: 1,
      });

      await expect(
        service.updateOffer(
          offerId,
          {
            logo_desktop: { originalname: 'logo.png' } as Express.Multer.File,
            product_type: [],
          },
          HQ_ACCESS,
        ),
      ).resolves.toEqual(
        expect.objectContaining({
          _id: offerId,
          media_cleanup_pending: true,
          media_cleanup_request_key: expect.stringMatching(/^offer-media:/),
        }),
      );
    });

    it('updateOffer > cleanup processing is unavailable after commit > returns a deterministic 503 with the retry key', async () => {
      offerModel.findById.mockReturnValue(
        makeQuery({ _id: offerId, logo_desktop: 'old-logo' }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(
        makeQuery({ _id: offerId, offer_name: 'Saved offer' }),
      );
      policyMediaCleanup.processRequest.mockRejectedValueOnce(
        new Error('cleanup worker unavailable'),
      );

      await expect(
        service.updateOffer(
          offerId,
          {
            logo_desktop: { originalname: 'logo.png' } as Express.Multer.File,
            product_type: [],
          },
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({
        status: 503,
        response: expect.objectContaining({
          code: 'OFFER_MEDIA_CLEANUP_PENDING',
          request_key: expect.stringMatching(/^offer-media:/),
        }),
      });
    });

    it('updateOffer > given a new canonical banner > then it clears a cover-mirrored circle without aliasing the new banner as a logo', async () => {
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          banner: 'old-banner',
          banner_mobile: 'old-mobile-banner',
          logo_circle: 'old-banner',
        }),
      );
      storedMediaService.upload.mockResolvedValue(
        'https://storage.googleapis.com/gogocash-catalog-staging/brands/new-banner.png',
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(
        offerId,
        {
          banner: { originalname: 'banner.png' } as Express.Multer.File,
          product_type: [],
        },
        HQ_ACCESS,
      );

      expect(storedMediaService.upload).toHaveBeenCalledTimes(1);
      expect(storedMediaService.upload).toHaveBeenCalledWith(
        expect.objectContaining({ originalname: 'banner.png' }),
        // #493 — banner roles moved off the logo-sized `brands` folder.
        MEDIA_FOLDER.BRAND_BANNERS,
      );
      expect(storedMediaService.replace).not.toHaveBeenCalled();
      expect(policyMediaCleanup.journalLegacyReplacements).toHaveBeenCalledWith(
        expect.objectContaining({
          references: expect.arrayContaining([
            'old-banner',
            'old-mobile-banner',
          ]),
        }),
        tokenOf({ id: 'integrity-session' }),
      );
      expect(storedMediaService.deleteStored).not.toHaveBeenCalledWith(
        'old-banner',
      );
      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted.banner).toBe(
        'https://storage.googleapis.com/gogocash-catalog-staging/brands/new-banner.png',
      );
      expect(persisted.banner_mobile).toBe(persisted.banner);
      expect(persisted.logo_circle).toBeNull();
    });

    it('updateOffer > given a new banner and a distinct square circle logo > then it preserves the square logo', async () => {
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          banner: 'old-banner',
          banner_mobile: 'old-banner',
          logo_circle: 'square-logo',
        }),
      );
      storedMediaService.upload.mockResolvedValue('new-banner');
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(
        offerId,
        {
          banner: { originalname: 'banner.png' } as Express.Multer.File,
          product_type: [],
        },
        HQ_ACCESS,
      );

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted.logo_circle).toBe('square-logo');
      expect(
        policyMediaCleanup.journalLegacyReplacements.mock.calls[0][0]
          .references,
      ).not.toContain('square-logo');
    });

    it('updateOffer > given duplicated legacy media fields > then replaces each physical asset only once', async () => {
      const logo = { originalname: 'logo.png' } as Express.Multer.File;
      const banner = { originalname: 'banner.png' } as Express.Multer.File;
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          logo_desktop: 'old-logo',
          banner: 'old-banner',
        }),
      );
      storedMediaService.upload
        .mockResolvedValueOnce('stored-logo')
        .mockResolvedValueOnce('stored-banner');
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(
        offerId,
        {
          logo_desktop: logo,
          logo_mobile: logo,
          banner,
          banner_mobile: banner,
          logo_circle: banner,
          product_type: [],
        },
        HQ_ACCESS,
      );

      expect(storedMediaService.upload).toHaveBeenCalledTimes(2);
      expect(
        storedMediaService.upload.mock.calls.map(([file]) => file),
      ).toEqual([logo, banner]);
    });

    it('updateOffer > category conflict after upload > delegates recovery to the durable media command', async () => {
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          categories: 'Shopping',
          logo_desktop: 'old-logo',
          logo_mobile: 'old-logo',
        }),
      );
      storedMediaService.upload.mockResolvedValue('new-logo');
      categoryIntegrity.withPolicyCategoryAssignment.mockRejectedValueOnce(
        new ConflictException('Category changed; refresh and try again.'),
      );

      await expect(
        service.updateOffer(
          offerId,
          {
            logo_desktop: { originalname: 'logo.png' } as Express.Multer.File,
            policy_category_id: new Types.ObjectId().toHexString(),
            product_type: [],
          },
          HQ_ACCESS,
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(storedMediaService.deleteStored).not.toHaveBeenCalled();
      expect(storedMediaService.deleteStored).not.toHaveBeenCalledWith(
        'old-logo',
      );
      expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('updateOffer > commit is applied before the transaction wrapper throws > retains the referenced fresh upload', async () => {
      const freshLogo = 'https://media.example/fresh-logo.png';
      const oldOffer = {
        _id: offerId,
        logo: 'old-logo',
        logo_desktop: 'old-logo',
        logo_mobile: 'old-logo',
      };
      const committedOffer = {
        ...oldOffer,
        logo: freshLogo,
        logo_desktop: freshLogo,
        logo_mobile: freshLogo,
      };
      const authoritativeRead = makeQuery(committedOffer);
      offerModel.findById
        .mockReturnValueOnce(makeQuery(oldOffer))
        .mockReturnValueOnce(makeQuery(oldOffer))
        .mockReturnValueOnce(authoritativeRead);
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery(committedOffer));
      storedMediaService.upload.mockResolvedValue(freshLogo);
      categoryIntegrity.withIntegrityMutation.mockImplementationOnce(
        async (writer) => {
          await writer({ id: 'ambiguous-commit-session' });
          throw Object.assign(new Error('commit result is unknown'), {
            errorLabels: ['UnknownTransactionCommitResult'],
          });
        },
      );

      await expect(
        service.updateOffer(
          offerId,
          {
            logo_desktop: { originalname: 'logo.png' } as Express.Multer.File,
            product_type: [],
          },
          HQ_ACCESS,
        ),
      ).rejects.toThrow('commit result is unknown');

      expect(offerModel.findById).toHaveBeenCalledTimes(2);
      expect(authoritativeRead.read).not.toHaveBeenCalled();
      expect(storedMediaService.deleteStored).not.toHaveBeenCalledWith(
        freshLogo,
      );
      expect(policyMediaCleanup.journalUncertainUploads).not.toHaveBeenCalled();
    });

    it('updateOffer > commit outcome is unknown > leaves the pre-Put command as the recovery journal', async () => {
      const freshLogo = 'https://media.example/fresh-logo-pending.png';
      const oldOffer = {
        _id: offerId,
        logo: 'old-logo',
        logo_desktop: 'old-logo',
        logo_mobile: 'old-logo',
      };
      offerModel.findById
        .mockReturnValueOnce(makeQuery(oldOffer))
        .mockReturnValueOnce(makeQuery(oldOffer));
      storedMediaService.upload.mockResolvedValue(freshLogo);
      categoryIntegrity.withIntegrityMutation.mockRejectedValueOnce(
        Object.assign(new Error('commit result is unknown'), {
          errorLabels: ['UnknownTransactionCommitResult'],
        }),
      );

      await expect(
        service.updateOffer(
          offerId,
          {
            logo_desktop: { originalname: 'logo.png' } as Express.Multer.File,
            product_type: [],
          },
          HQ_ACCESS,
        ),
      ).rejects.toThrow('commit result is unknown');

      expect(storedMediaService.deleteStored).not.toHaveBeenCalledWith(
        freshLogo,
      );
      expect(policyMediaCleanup.journalUncertainUploads).not.toHaveBeenCalled();
      expect(policyMediaWrite.execute).toHaveBeenCalledTimes(1);
    });

    it('updateOffer > the authoritative post-error read is unavailable > retains the fresh upload for reconciliation', async () => {
      const freshLogo = 'https://media.example/fresh-logo-uncertain.png';
      const failedRead = makeQuery(null);
      failedRead.lean.mockRejectedValueOnce(new Error('primary unavailable'));
      offerModel.findById
        .mockReturnValueOnce(
          makeQuery({
            _id: offerId,
            categories: 'Shopping',
            logo_desktop: 'old-logo',
          }),
        )
        .mockReturnValueOnce(failedRead);
      storedMediaService.upload.mockResolvedValue(freshLogo);
      categoryIntegrity.withPolicyCategoryAssignment.mockRejectedValueOnce(
        new ConflictException('Category changed; refresh and try again.'),
      );

      await expect(
        service.updateOffer(
          offerId,
          {
            logo_desktop: { originalname: 'logo.png' } as Express.Multer.File,
            policy_category_id: new Types.ObjectId().toHexString(),
            product_type: [],
          },
          HQ_ACCESS,
        ),
      ).rejects.toThrow('primary unavailable');

      expect(storedMediaService.deleteStored).not.toHaveBeenCalledWith(
        freshLogo,
      );
      expect(policyMediaCleanup.journalUncertainUploads).not.toHaveBeenCalled();
    });

    it('updateOffer > derives the raw category through a same-transaction loader instead of the stale preflight document', async () => {
      const categoryId = new Types.ObjectId().toHexString();
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          categories: 'Category A',
          policy_category_id: categoryId,
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(
        offerId,
        {
          policy_category_id: categoryId,
          product_type: [],
        },
        HQ_ACCESS,
      );

      const rawCategoryInput =
        categoryIntegrity.withPolicyCategoryAssignment.mock.calls[0][1];
      expect(rawCategoryInput).toEqual(expect.any(Function));
    });

    it('updateOffer > blank policy_category_id unsets an existing direct assignment atomically', async () => {
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          categories: '',
          policy_category_id: new Types.ObjectId().toHexString(),
        }),
      );
      categoryIntegrity.withPolicyCategoryAssignment.mockImplementationOnce(
        (_policyCategoryId, _rawCategory, writer) =>
          writer(
            {
              unset_policy_category_id: true,
              categories_normalized: null,
            },
            undefined,
          ),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(
        offerId,
        {
          policy_category_id: '   ',
          product_type: [],
        },
        HQ_ACCESS,
      );

      expect(offerModel.findByIdAndUpdate).toHaveBeenCalledWith(
        new Types.ObjectId(offerId),
        expect.objectContaining({
          $unset: { policy_category_id: 1 },
        }),
        expect.any(Object),
      );
    });

    it('updateOffer > given a stringified product_type > then it is JSON-parsed before persistence', async () => {
      offerModel.findById.mockReturnValue(makeQuery({ _id: offerId }));
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(
        offerId,
        {
          product_type: '[{"name":"game","minimum":"1"}]' as never,
        },
        HQ_ACCESS,
      );

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted.product_type).toEqual([{ name: 'game', minimum: '1' }]);
    });

    // #428 / #429 — cashback PATCH must persist plural product-type rows + flag
    // without wiping them on unrelated partial updates.
    it('updateOffer > given product_type rows and all_product_types > then both persist', async () => {
      offerModel.findById.mockReturnValue(makeQuery({ _id: offerId }));
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      const rows = [
        {
          name: 'Fashion',
          pay_in: 'cashback',
          commission_info: '5.6',
        },
      ];
      await service.updateOffer(
        offerId,
        {
          product_type: rows as never,
          all_product_types: false,
          commission_store: 5.6,
        },
        HQ_ACCESS,
      );

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted.product_type).toEqual(rows);
      expect(persisted.all_product_types).toBe(false);
      expect(persisted.commission_store).toBe(5.6);
    });

    it('updateOffer > given competitor_rates > then they persist on a cashback PATCH', async () => {
      offerModel.findById.mockReturnValue(makeQuery({ _id: offerId }));
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      const rates = [
        {
          platform: 'shopback' as const,
          net_rate_percent: 8,
          as_of: '2026-08-31',
          caveat: 'in_app_only' as const,
        },
      ];
      await service.updateOffer(
        offerId,
        { competitor_rates: rates },
        HQ_ACCESS,
      );

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted.competitor_rates).toEqual(rates);
    });

    it('updateOffer > given no competitor_rates key > then stored rates are left unchanged', async () => {
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          competitor_rates: [
            {
              platform: 'shopback',
              net_rate_percent: 8,
              as_of: '2026-08-31',
              caveat: 'in_app_only',
            },
          ],
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(offerId, { commission_store: 5.6 }, HQ_ACCESS);

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted).not.toHaveProperty('competitor_rates');
    });

    it('#565 > given a described product type > then the description survives the update result and a primary reload', async () => {
      let persistedOffer: Record<string, unknown> = {
        _id: offerId,
        offer_name: 'Book World - CPS',
        product_type: [],
      };
      offerModel.findById.mockImplementation(() =>
        makeQuery({ ...persistedOffer }),
      );
      offerModel.findByIdAndUpdate.mockImplementation(
        (_id: Types.ObjectId, update: { $set: Record<string, unknown> }) => {
          persistedOffer = { ...persistedOffer, ...update.$set };
          return makeQuery({ ...persistedOffer });
        },
      );

      const rows = [
        {
          name: 'Books',
          pay_in: 'cashback',
          commission_info: '5.6',
          description: 'Children / Comics / Manga',
        },
      ];
      const saved = await service.updateOffer(
        offerId,
        {
          product_type: rows as never,
          all_product_types: false,
        },
        HQ_ACCESS,
      );
      const reloaded = await offerModel
        .findById(new Types.ObjectId(offerId))
        .read('primary')
        .exec();
      const reloadedRows = (reloaded as { product_type: typeof rows })
        .product_type;
      const savedRows = (saved as { product_type: typeof rows }).product_type;

      expect(savedRows).toEqual(rows);
      expect(reloadedRows).toEqual(rows);
      expect(reloadedRows[0].description).toBe('Children / Comics / Manga');
    });

    // #516 / #518 — the admin has always submitted these two on partner-info
    // save, but nothing persisted them, so forbidNonWhitelisted rejected the
    // whole request ("property affiliate_network_id should not exist") before
    // product_types was ever examined. That made "Info from partner" unsaveable
    // for EVERY offer, and the admin's hardcoded error string hid the reason.
    it('updateOffer > given affiliate_network_id and deeplink_store_id > then both persist', async () => {
      offerModel.findById.mockReturnValue(makeQuery({ _id: offerId }));
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(
        offerId,
        {
          affiliate_network_id: 'accesstrade',
          deeplink_store_id: 'shopee_cps_new',
        },
        HQ_ACCESS,
      );

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted.affiliate_network_id).toBe('accesstrade');
      expect(persisted.deeplink_store_id).toBe('shopee_cps_new');
    });

    // #503 — platform flag persists on update (both patch builders).
    it('updateOffer > given is_platform > then it persists', async () => {
      offerModel.findById.mockReturnValue(makeQuery({ _id: offerId }));
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(offerId, { is_platform: true }, HQ_ACCESS);

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted.is_platform).toBe(true);
    });

    // Absent key must leave the stored value alone — a partial save (T&C, media,
    // tracking period) must never blank the network or advertiser line.
    it('updateOffer > given neither key > then neither is written', async () => {
      offerModel.findById.mockReturnValue(makeQuery({ _id: offerId }));
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(offerId, { note_to_user: 'hello' }, HQ_ACCESS);

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect('affiliate_network_id' in persisted).toBe(false);
      expect('deeplink_store_id' in persisted).toBe(false);
    });

    it('updateOffer > given upsize product rows > then upsize fields persist (#471)', async () => {
      offerModel.findById.mockReturnValue(makeQuery({ _id: offerId }));
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      const upsizeRows = [
        {
          name: 'OPPO Find X9',
          pay_in: 'cashback',
          commission_info: '3.5',
        },
      ];
      await service.updateOffer(
        offerId,
        {
          upsize_all_product_types: false,
          upsize_start_date: '2026-07-01',
          upsize_end_date: '2026-07-31',
          upsize_product_types: upsizeRows as never,
        },
        HQ_ACCESS,
      );

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted.upsize_all_product_types).toBe(false);
      expect(persisted.upsize_start_date).toBe('2026-07-01');
      expect(persisted.upsize_end_date).toBe('2026-07-31');
      expect(persisted.upsize_product_types).toEqual(upsizeRows);
    });

    it('updateOffer > given no product_type field > then existing product_type is not wiped', async () => {
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          product_type: [{ name: 'Keep me' }],
          commission_store: 4,
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(
        offerId,
        {
          offer_name_display: 'Renamed',
        } as never,
        HQ_ACCESS,
      );

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted.product_type).toBeUndefined();
      expect(persisted.offer_name_display).toBe('Renamed');
    });

    it('updateOffer > given a tracking_link > then it persists the customer redirect link', async () => {
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          tracking_link: 'https://track.example/old',
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(
        offerId,
        {
          product_type: [],
          tracking_link: ' https://track.example/new ',
        },
        HQ_ACCESS,
      );

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted.tracking_link).toBe('https://track.example/new');
    });

    it('updateOffer > given reviewed merchant domains > normalizes and persists them', async () => {
      offerModel.findById.mockReturnValue(makeQuery({ _id: offerId }));
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(
        offerId,
        {
          merchant_domains: [' WWW.Shopee.co.th ', 'seller.shopee.co.th'],
        },
        HQ_ACCESS,
      );

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted.merchant_domains).toEqual([
        'shopee.co.th',
        'seller.shopee.co.th',
      ]);
    });

    it.each([
      'https://shopee.co.th/path',
      'localhost',
      'user@shopee.co.th',
      '8.8.8.8',
      '-bad.example',
      'co.th',
      'com.au',
    ])(
      'updateOffer > given unsafe merchant domain %s > rejects before persistence',
      async (domain) => {
        await expect(
          service.updateOffer(
            offerId,
            { merchant_domains: [domain] },
            HQ_ACCESS,
          ),
        ).rejects.toThrow(BadRequestException);
        expect(offerModel.findById).not.toHaveBeenCalled();
      },
    );

    // #1203 — Info from partner claims the GoGoCash app link regenerates on
    // save; without writing app_deeplink, read-only UI keeps a stale saved URL.
    it('updateOffer > given partner tracking fields > then regenerates app_deeplink', async () => {
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          lookup_value: 'oppo',
          currency: 'THB',
          commission_store: 2.8,
          commissions: [],
          tracking_link: 'https://invl.me/old',
          affiliate_network_id: 'involve_asia',
          deeplink_store_id: 'Default/other',
          app_deeplink:
            'https://gogocash.app/open/offer/oppo?bestRate=2.8&currency=THB&affNetwork=involve_asia&store=Default%2Fother',
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(
        offerId,
        {
          tracking_link: 'https://invl.me/clnovxq',
          affiliate_network_id: 'involve_asia',
          deeplink_store_id: 'global',
        },
        HQ_ACCESS,
      );

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted.tracking_link).toBe('https://invl.me/clnovxq');
      // The saved value above is a legacy `gogocash.app/open/offer/...` URL —
      // dead on both counts (unclaimed host, no such route). Regenerating on
      // save is what migrates it to the pair the app actually serves, so this
      // asserts the new URL against a deliberately stale fixture.
      // No bestRate= — the customer app never reads it from the URL.
      expect(persisted.app_deeplink).toBe(
        `https://app.gogocash.co/shop/${offerId}?currency=THB&affNetwork=involve_asia`,
      );
      expect(persisted.app_deeplink).not.toContain('bestRate=');
      expect(persisted.app_deeplink).not.toContain('store=');
      expect(persisted.app_deeplink).not.toContain('gogocash.app/open');
    });

    // Cashback-only saves must not rewrite a hand-set app_deeplink.
    it('updateOffer > given cashback commission_store only > leaves app_deeplink untouched', async () => {
      const handSet = `https://app.gogocash.co/shop/${offerId}?bestRate=14&currency=USD&affNetwork=impact`;
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          lookup_value: 'airalo',
          currency: 'USD',
          commission_store: 14,
          commissions: [{ Commission: '7%' }, { Commission: '14%' }],
          tracking_link: 'https://airalo.pxf.io/c/6999675/1268485/15608',
          affiliate_network_id: 'impact',
          deeplink_store_id: 'global',
          app_deeplink: handSet,
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(
        offerId,
        {
          commission_store: 21,
        },
        HQ_ACCESS,
      );

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted.commission_store).toBe(21);
      expect(persisted.app_deeplink).toBeUndefined();
    });

    it('updateOffer > given a javascript: tracking link > rejects the update', async () => {
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          tracking_link: 'https://track.example/old',
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await expect(
        service.updateOffer(
          offerId,
          {
            tracking_link: 'javascript:alert(1)',
          } as never,
          HQ_ACCESS,
        ),
      ).rejects.toThrow();
    });

    it('updateOffer > given a relative tracking link > rejects the update', async () => {
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          tracking_link: 'https://track.example/old',
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await expect(
        service.updateOffer(
          offerId,
          {
            tracking_link: '/relative/path',
          } as never,
          HQ_ACCESS,
        ),
      ).rejects.toThrow();
    });

    it('updateOffer > given an https tracking link > accepts it', async () => {
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          tracking_link: 'https://track.example/old',
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await expect(
        service.updateOffer(
          offerId,
          {
            tracking_link: 'https://invol.co/aff_m?offer_id=1',
          } as never,
          HQ_ACCESS,
        ),
      ).resolves.toBeDefined();
    });

    it('updateOffer > given tracking_period_mode manual with day counts > then the $set persists all three fields', async () => {
      offerModel.findById.mockReturnValue(makeQuery({ _id: offerId }));
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(
        offerId,
        {
          product_type: [],
          tracking_period_mode: 'manual',
          tracking_days: 21,
          confirm_days: 45,
        },
        HQ_ACCESS,
      );

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted.tracking_period_mode).toBe('manual');
      expect(persisted.tracking_days).toBe(21);
      expect(persisted.confirm_days).toBe(45);
    });

    it('updateOffer > given a payload without tracking-period fields > then the $set contains none of them (existing values untouched)', async () => {
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          tracking_period_mode: 'manual',
          tracking_days: 7,
          confirm_days: 14,
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(offerId, { product_type: [] }, HQ_ACCESS);

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted).not.toHaveProperty('tracking_period_mode');
      expect(persisted).not.toHaveProperty('tracking_days');
      expect(persisted).not.toHaveProperty('confirm_days');
    });

    it('updateOffer > given flow_type and step subtitles > then the $set persists all three fields', async () => {
      offerModel.findById.mockReturnValue(makeQuery({ _id: offerId }));
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(
        offerId,
        {
          product_type: [],
          flow_type: 'two_step',
          tracking_subtitle: 'after the return window closes',
          confirm_subtitle: '',
        },
        HQ_ACCESS,
      );

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted.flow_type).toBe('two_step');
      expect(persisted.tracking_subtitle).toBe(
        'after the return window closes',
      );
      // Empty string persists as an explicit clear (resolver falls back to default).
      expect(persisted.confirm_subtitle).toBe('');
    });

    it('updateOffer > given a payload without flow/subtitle fields > then the $set contains none of them', async () => {
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          flow_type: 'two_step',
          tracking_subtitle: 'custom tracking caption',
          confirm_subtitle: 'custom confirm caption',
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(offerId, { product_type: [] }, HQ_ACCESS);

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted).not.toHaveProperty('flow_type');
      expect(persisted).not.toHaveProperty('tracking_subtitle');
      expect(persisted).not.toHaveProperty('confirm_subtitle');
    });

    it('updateOffer > given mode switched to auto only > then stored manual day counts are not cleared', async () => {
      offerModel.findById.mockReturnValue(
        makeQuery({ _id: offerId, tracking_days: 7, confirm_days: 14 }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(
        offerId,
        {
          product_type: [],
          tracking_period_mode: 'auto',
        },
        HQ_ACCESS,
      );

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted.tracking_period_mode).toBe('auto');
      expect(persisted).not.toHaveProperty('tracking_days');
      expect(persisted).not.toHaveProperty('confirm_days');
    });

    it('updateOffer > given terms-and-conditions fields > then they persist (regression: admin T&C saves silently no-oped)', async () => {
      offerModel.findById.mockReturnValue(makeQuery({ _id: offerId }));
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(
        offerId,
        {
          product_type: [],
          policy_category_id: '68345f00aa11bb22cc33dd99',
          custom_terms: '1. Custom term',
          note_to_user: 'Flash sale this week only.',
        },
        HQ_ACCESS,
      );

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted.policy_category_id).toBe('68345f00aa11bb22cc33dd99');
      expect(persisted.custom_terms).toBe('1. Custom term');
      expect(persisted.note_to_user).toBe('Flash sale this week only.');
    });

    it('updateOffer > given a payload without terms fields > then the $set leaves them untouched', async () => {
      offerModel.findById.mockReturnValue(
        makeQuery({ _id: offerId, custom_terms: 'keep me' }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(offerId, { product_type: [] }, HQ_ACCESS);

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted).not.toHaveProperty('policy_category_id');
      expect(persisted).not.toHaveProperty('custom_terms');
      expect(persisted).not.toHaveProperty('note_to_user');
    });

    it('updateOffer > given lookup_value > then it persists the trimmed slug', async () => {
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          lookup_value: 'old_slug',
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(
        offerId,
        {
          product_type: [],
          lookup_value: '  shopee_th  ',
        },
        HQ_ACCESS,
      );

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted.lookup_value).toBe('shopee_th');
    });

    it('updateOffer > given offer_display_tags > then it persists normalized merchandising tags', async () => {
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          offer_display_tags: {
            brand_category_enabled: false,
            brand_category_label: '',
            extra_cashback_tag: false,
            grab_coupon_tag: false,
            expire_in_days_enabled: false,
            expire_in_days: null,
          },
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(
        offerId,
        {
          product_type: [],
          offer_display_tags: {
            brand_category_enabled: true,
            brand_category_label: 'Shopping',
            extra_cashback_tag: true,
            grab_coupon_tag: false,
            expire_in_days_enabled: true,
            expire_in_days: 14,
          },
        },
        HQ_ACCESS,
      );

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted.offer_display_tags).toEqual({
        brand_category_enabled: true,
        brand_category_label: 'Shopping',
        extra_cashback_tag: true,
        grab_coupon_tag: false,
        expire_in_days_enabled: true,
        expire_in_days: 14,
      });
    });

    // #3112: switching a programme on is going live, so the cashback answer
    // must be on record first (stored, or sent in the same save). The answer
    // is the #2874 guard, so a change is written to the activity log.
    describe('switch on and partner allows cashback (#3112)', () => {
      const actor = { id: 'admin-7', label: 'ops@gogocash.co' };

      it.each([
        ['null', { cashback_allowed: null }],
        ['missing', {}],
      ])(
        'given a switched-off row whose answer is %s > then switching it on is refused with 409 and nothing is saved',
        async (_label, answer) => {
          offerModel.findById.mockReturnValue(
            makeQuery({ _id: offerId, disabled: true, ...answer }),
          );

          const failure = await service
            .updateOffer(offerId, { disabled: false }, HQ_ACCESS)
            .catch((error: unknown) => error);

          expect(failure).toBeInstanceOf(ConflictException);
          expect((failure as ConflictException).getResponse()).toMatchObject({
            code: 'CASHBACK_ALLOWED_UNANSWERED',
          });
          expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
          expect(adminActivity.append).not.toHaveBeenCalled();
        },
      );

      it('given the answer in the same save > then it switches on, stores the answer and audits it', async () => {
        categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
          legacy(),
        );
        offerModel.findById.mockReturnValue(
          makeQuery({
            _id: offerId,
            disabled: true,
            cashback_allowed: null,
            countries_iso: ['TH'],
            // #3112 S4: going live also needs a member rate.
            commission_store: 2.8,
          }),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId }),
        );

        await service.updateOffer(
          offerId,
          { disabled: false, cashback_allowed: true },
          HQ_ACCESS,
          actor,
        );

        const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
        expect(persisted.disabled).toBe(false);
        expect(persisted.cashback_allowed).toBe(true);
        expect(adminActivity.append).toHaveBeenCalledWith({
          actor_type: 'admin',
          actor_id: 'admin-7',
          actor_label: 'ops@gogocash.co',
          action: 'offer.cashback_allowed.updated',
          entity_type: 'offer',
          entity_id: offerId,
          summary: 'Set "Partner allows cashback" to Yes',
          metadata: expect.objectContaining({
            cashback_allowed_before: null,
            cashback_allowed: true,
          }),
        });
      });

      it('given the answer No alone on the enforced path > then it is stored, the switch is left as it was, and the change is audited', async () => {
        const session = { id: 'integrity-session' };
        categoryIntegrity.withIntegrityMutation.mockImplementation((writer) =>
          writer(session),
        );
        offerModel.findById.mockReturnValue(
          makeQuery({ _id: offerId, disabled: false, cashback_allowed: true }),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId }),
        );

        await service.updateOffer(
          offerId,
          { cashback_allowed: false },
          HQ_ACCESS,
          actor,
        );

        const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
        expect(persisted.cashback_allowed).toBe(false);
        expect(persisted.disabled).toBe(false);
        expect(adminActivity.append).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'offer.cashback_allowed.updated',
            summary: 'Set "Partner allows cashback" to No',
            metadata: expect.objectContaining({
              cashback_allowed_before: true,
              cashback_allowed: false,
            }),
          }),
        );
      });

      // #5512, item 3: the answer row names the program's brand, read from
      // the row as saved, so the brand's activity lists the change.
      it.each([
        [
          'the legacy path',
          () =>
            categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
              legacy(),
            ),
        ],
        [
          'the enforced path',
          () =>
            categoryIntegrity.withIntegrityMutation.mockImplementation(
              (writer) => writer({ id: 'integrity-session' }),
            ),
        ],
      ])(
        'given a saved row with a brand on %s > then the answer row carries its brand_id and subject_ids',
        async (_path, writePath) => {
          writePath();
          offerModel.findById.mockReturnValue(
            makeQuery({
              _id: offerId,
              disabled: false,
              cashback_allowed: true,
            }),
          );
          offerModel.findByIdAndUpdate.mockReturnValue(
            makeQuery({ _id: offerId, brand_id: 'brand-9' }),
          );

          await service.updateOffer(
            offerId,
            { cashback_allowed: false },
            HQ_ACCESS,
            actor,
          );

          expect(adminActivity.append).toHaveBeenCalledWith(
            expect.objectContaining({
              action: 'offer.cashback_allowed.updated',
              metadata: expect.objectContaining({
                brand_id: 'brand-9',
                subject_ids: ['brand-9'],
              }),
            }),
          );
        },
      );

      it('given a saved row with no brand > then the answer row names none', async () => {
        categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
          legacy(),
        );
        offerModel.findById.mockReturnValue(
          makeQuery({ _id: offerId, disabled: false, cashback_allowed: true }),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId }),
        );

        await service.updateOffer(
          offerId,
          { cashback_allowed: false },
          HQ_ACCESS,
          actor,
        );

        const row = adminActivity.append.mock.calls.find(
          ([entry]) => entry.action === 'offer.cashback_allowed.updated',
        )?.[0];
        expect(row?.metadata).toEqual(
          expect.objectContaining({ cashback_allowed: false }),
        );
        expect(row?.metadata).not.toHaveProperty('brand_id');
        expect(row?.metadata).not.toHaveProperty('subject_ids');
      });

      it('given the same answer that is already stored > then nothing new is audited', async () => {
        categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
          legacy(),
        );
        offerModel.findById.mockReturnValue(
          makeQuery({ _id: offerId, disabled: false, cashback_allowed: false }),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId }),
        );

        await service.updateOffer(
          offerId,
          { cashback_allowed: false },
          HQ_ACCESS,
        );

        expect(adminActivity.append).not.toHaveBeenCalled();
      });

      it('given a changed answer with no admin identity > then it is refused and nothing is saved', async () => {
        offerModel.findById.mockReturnValue(
          makeQuery({ _id: offerId, disabled: false, cashback_allowed: true }),
        );

        await expect(
          service.updateOffer(offerId, { cashback_allowed: false }, HQ_ACCESS),
        ).rejects.toBeInstanceOf(UnauthorizedException);
        expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
        expect(adminActivity.append).not.toHaveBeenCalled();
      });

      it('given a row that is already live and unanswered > then saving it again is not blocked and writes no answer', async () => {
        categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
          legacy(),
        );
        offerModel.findById.mockReturnValue(
          makeQuery({ _id: offerId, disabled: false }),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId }),
        );

        await service.updateOffer(
          offerId,
          {
            disabled: false,
            lookup_value: 'brand_th',
          },
          HQ_ACCESS,
        );

        const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
        expect(persisted.disabled).toBe(false);
        expect(persisted).not.toHaveProperty('cashback_allowed');
        expect(adminActivity.append).not.toHaveBeenCalled();
      });

      it('given a live unanswered row switched off > then it is not blocked and no answer is invented', async () => {
        categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
          legacy(),
        );
        offerModel.findById.mockReturnValue(
          makeQuery({ _id: offerId, disabled: false }),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId }),
        );

        await service.updateOffer(offerId, { disabled: true }, HQ_ACCESS);

        const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
        expect(persisted.disabled).toBe(true);
        expect(persisted).not.toHaveProperty('cashback_allowed');
      });

      // The editor save approves a programme waiting for review when it is
      // kept on or put in Top Brands (resolveAdminOfferLifecyclePatch), so
      // that is an approve and needs the answer too.
      it.each([
        ['kept on', { disabled: false }, {}],
        ['put in Top Brands', { disabled: true }, { extra_store: true }],
      ])(
        'given an unanswered programme waiting for review that the save would approve (%s) > then it is refused with 409 and nothing is saved',
        async (_label, stored, sent) => {
          offerModel.findById.mockReturnValue(
            makeQuery({ _id: offerId, status: 'pending_review', ...stored }),
          );

          const failure = await service
            .updateOffer(
              offerId,
              { lookup_value: 'brand_th', ...sent },
              HQ_ACCESS,
            )
            .catch((error: unknown) => error);

          expect(failure).toBeInstanceOf(ConflictException);
          expect((failure as ConflictException).getResponse()).toMatchObject({
            code: 'CASHBACK_ALLOWED_UNANSWERED',
          });
          expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
          // Refused before Top Brands is synced, so the curated list is untouched.
          expect(topBrandConfigModel.updateOne).not.toHaveBeenCalled();
        },
      );
    });

    describe('programme rules gate (#3130 slice D)', () => {
      const ready = {
        cashback_allowed: true,
        commission_store: 2.8,
        countries_iso: ['TH'],
      };
      const missing = () =>
        programmeRulesConflict(
          programmeRulesGoLiveBlock({ operator: null, partnerTerms: null })!,
        );

      it('given an answered switched-off row with a member rate but no rules record > then switching it on is refused with 409 PROGRAMME_RULES_MISSING and nothing is saved', async () => {
        categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
          legacy(),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId }),
        );
        offerModel.findById.mockReturnValue(
          makeQuery({ _id: offerId, disabled: true, ...ready }),
        );
        programmeRules.assertGoLiveAllowed.mockRejectedValue(missing());

        const failure = await service
          .updateOffer(offerId, { disabled: false }, HQ_ACCESS)
          .catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(ConflictException);
        expect((failure as ConflictException).getResponse()).toMatchObject({
          code: 'PROGRAMME_RULES_MISSING',
        });
        expect(programmeRules.assertGoLiveAllowed).toHaveBeenCalledWith(
          offerId,
        );
        expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
        expect(storedMediaService.replace).not.toHaveBeenCalled();
      });

      it('given the integrity write path > then switching on is refused the same way', async () => {
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId }),
        );
        offerModel.findById.mockReturnValue(
          makeQuery({ _id: offerId, disabled: true, ...ready }),
        );
        programmeRules.assertGoLiveAllowed.mockRejectedValue(missing());

        const failure = await service
          .updateOffer(offerId, { disabled: false }, HQ_ACCESS)
          .catch((error: unknown) => error);

        expect((failure as ConflictException).getResponse()).toMatchObject({
          code: 'PROGRAMME_RULES_MISSING',
        });
        expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
      });

      it('given a row waiting for review that the save keeps on, put in Top Brands > then it is refused before Top Brands is synced', async () => {
        categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
          legacy(),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId }),
        );
        offerModel.findById.mockReturnValue(
          makeQuery({
            _id: offerId,
            status: 'pending_review',
            disabled: false,
            ...ready,
          }),
        );
        programmeRules.assertGoLiveAllowed.mockRejectedValue(missing());

        const failure = await service
          .updateOffer(
            offerId,
            { lookup_value: 'brand_th', extra_store: true },
            HQ_ACCESS,
          )
          .catch((error: unknown) => error);

        expect((failure as ConflictException).getResponse()).toMatchObject({
          code: 'PROGRAMME_RULES_MISSING',
        });
        expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
        expect(topBrandConfigModel.updateOne).not.toHaveBeenCalled();
      });

      it('given a row that is already live > then editing or switching it off never asks for rules, so no live programme is taken offline', async () => {
        categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
          legacy(),
        );
        offerModel.findById.mockReturnValue(
          makeQuery({ _id: offerId, disabled: false, status: 'approved' }),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId }),
        );
        programmeRules.assertGoLiveAllowed.mockRejectedValue(missing());

        await service.updateOffer(
          offerId,
          { lookup_value: 'brand_th' },
          HQ_ACCESS,
        );
        await service.updateOffer(offerId, { disabled: true }, HQ_ACCESS);

        expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
        expect(offerModel.findByIdAndUpdate).toHaveBeenCalledTimes(2);
      });

      it('given rules that allow cashback > then switching on saves', async () => {
        categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
          legacy(),
        );
        offerModel.findById.mockReturnValue(
          makeQuery({ _id: offerId, disabled: true, ...ready }),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId }),
        );

        await service.updateOffer(offerId, { disabled: false }, HQ_ACCESS);

        expect(programmeRules.assertGoLiveAllowed).toHaveBeenCalledWith(
          offerId,
        );
        expect(
          offerModel.findByIdAndUpdate.mock.calls[0][1].$set.disabled,
        ).toBe(false);
      });
    });

    // #3825: every path that puts a row live is gated, not only switching it on.
    // A save can restore a row the partner made unavailable, or turn cashback
    // on, and either one puts the row live with no member rate or rules record.
    describe('go-live gates on every path that puts a row live (#3825)', () => {
      const actor = { id: 'admin-7', label: 'ops@gogocash.co' };
      const hiddenByPartner = {
        _id: offerId,
        status: 'approved',
        disabled: false,
        partner_availability: 'unavailable',
        cashback_allowed: true,
        countries_iso: ['TH'],
      };
      const missingRules = () =>
        programmeRulesConflict(
          programmeRulesGoLiveBlock({ operator: null, partnerTerms: null })!,
        );
      /** The two write paths a save can take, as `CategoryIntegrity.withNormalWrite` picks them. */
      const writePaths = ['legacy', 'category-integrity'];
      /** Routes the save through the write path the test names. */
      const takePath = (path: string) =>
        categoryIntegrity.withNormalWrite.mockImplementation(
          ({ legacy, enforced }) => (path === 'legacy' ? legacy() : enforced()),
        );
      /**
       * A row read through `.select(fields)` keeps only the fields it names, as
       * Mongoose does. `makeQuery` ignores the projection, so a test that depends
       * on one must apply it.
       */
      const projectedRead = (row: Record<string, unknown>) => {
        const read = makeQuery(row);
        read.select = jest.fn((fields: string) => {
          const named = new Set(['_id', ...fields.split(' ')]);
          return makeQuery(
            Object.fromEntries(
              Object.entries(row).filter(([key]) => named.has(key)),
            ),
          );
        });
        return read;
      };

      it.each(writePaths)(
        'given an approved, enabled row the partner made unavailable and no member rate on the %s path > then keeping it on is not a go-live: it saves and stays hidden',
        async (path) => {
          takePath(path);
          offerModel.findById.mockReturnValue(makeQuery(hiddenByPartner));
          offerModel.findByIdAndUpdate.mockReturnValue(
            makeQuery({ _id: offerId }),
          );

          await service.updateOffer(
            offerId,
            { disabled: false, lookup_value: 'brand_th' },
            HQ_ACCESS,
            actor,
          );

          const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
          expect(persisted).not.toHaveProperty('partner_availability');
          expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
          expect(adminActivity.append).not.toHaveBeenCalled();
        },
      );

      it.each(writePaths)(
        'given the same row with a member rate but no programme rules record on the %s path > then keeping it on is not a go-live: it saves and stays hidden',
        async (path) => {
          takePath(path);
          offerModel.findById.mockReturnValue(
            makeQuery({ ...hiddenByPartner, commission_store: 2.8 }),
          );
          offerModel.findByIdAndUpdate.mockReturnValue(
            makeQuery({ _id: offerId }),
          );
          programmeRules.assertGoLiveAllowed.mockRejectedValue(missingRules());

          await service.updateOffer(
            offerId,
            { disabled: false, lookup_value: 'brand_th' },
            HQ_ACCESS,
            actor,
          );

          const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
          expect(persisted).not.toHaveProperty('partner_availability');
          expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
        },
      );

      it.each(writePaths)(
        'given an approved, enabled row stored No on cashback and no member rate on the %s path > then saving Yes is refused with 409 MEMBER_RATE_MISSING and nothing is saved',
        async (path) => {
          takePath(path);
          offerModel.findById.mockReturnValue(
            makeQuery({
              ...hiddenByPartner,
              partner_availability: 'available',
              cashback_allowed: false,
            }),
          );
          offerModel.findByIdAndUpdate.mockReturnValue(
            makeQuery({ _id: offerId }),
          );

          const failure = await service
            .updateOffer(offerId, { cashback_allowed: true }, HQ_ACCESS, actor)
            .catch((error: unknown) => error);

          expect(failure).toBeInstanceOf(ConflictException);
          expect((failure as ConflictException).getResponse()).toMatchObject({
            code: 'MEMBER_RATE_MISSING',
          });
          expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
          expect(adminActivity.append).not.toHaveBeenCalled();
        },
      );

      // A Top Brands tick does not un-hide a row, so it is not a go-live and is not
      // refused: the save goes through, Top Brands is synced, and the row stays
      // hidden. The read is projected as the save's own pre-check read is.
      it('given a hidden, enabled, approved row with no member rate > when it is saved with only extra_store true > then it is saved, Top Brands is synced, and partner_availability is not restored', async () => {
        topBrandConfigModel.findOne.mockReturnValue(
          makeQuery({ brands: [], brandsDesktop: [], brandsMobile: [] }),
        );
        topBrandConfigModel.findOneAndUpdate.mockReturnValue(makeQuery(null));
        offerModel.findById.mockReturnValue(projectedRead(hiddenByPartner));
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId }),
        );

        await service.updateOffer(
          offerId,
          { extra_store: true },
          HQ_ACCESS,
          actor,
        );

        expect(topBrandConfigModel.updateOne).toHaveBeenCalled();
        const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
        expect(persisted.extra_store).toBe(true);
        expect(persisted).not.toHaveProperty('partner_availability');
      });

      // #3825 (26 Oct 2026): a save un-hides a row only when it switches it on or
      // approves it. Any other edit leaves a hidden row hidden, so a link fix on an
      // enabled row the partner made unavailable is not a go-live.
      it.each(writePaths)(
        'given an approved, enabled row the partner made unavailable and no member rate on the %s path > when only its tracking link is saved > then the save succeeds and partner_availability is not written',
        async (path) => {
          takePath(path);
          offerModel.findById.mockReturnValue(makeQuery(hiddenByPartner));
          offerModel.findByIdAndUpdate.mockReturnValue(
            makeQuery({ _id: offerId }),
          );

          await service.updateOffer(
            offerId,
            { tracking_link: 'https://track.example/new' },
            HQ_ACCESS,
            actor,
          );

          const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
          expect(persisted.tracking_link).toBe('https://track.example/new');
          expect(persisted).not.toHaveProperty('partner_availability');
        },
      );

      it.each(writePaths)(
        'given a switched-off, hidden row with a member rate and a rules record on the %s path > when it is switched on > then partner_availability is restored to available',
        async (path) => {
          takePath(path);
          offerModel.findById.mockReturnValue(
            makeQuery({
              ...hiddenByPartner,
              disabled: true,
              commission_store: 2.8,
            }),
          );
          offerModel.findByIdAndUpdate.mockReturnValue(
            makeQuery({ _id: offerId }),
          );

          await service.updateOffer(
            offerId,
            { disabled: false },
            HQ_ACCESS,
            actor,
          );

          expect(programmeRules.assertGoLiveAllowed).toHaveBeenCalledWith(
            offerId,
          );
          const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
          expect(persisted.disabled).toBe(false);
          expect(persisted.partner_availability).toBe('available');
        },
      );

      // #4108: the un-hide clears the saved hide reason with the hide, so an old
      // automatic reason cannot make a later admin hide look automatic.
      const savedHideReason = {
        partner_hidden_reason: 'partner_dropped',
        partner_hidden_at: new Date('2026-10-01T00:00:00.000Z'),
        partner_hidden_by_type: 'system',
        partner_hidden_by_id: 'catalogue-sync:involve',
        partner_hidden_by_label: 'Involve catalogue sync',
      };
      const clearedHideFields = {
        partner_availability: 'available',
        partner_hidden_reason: null,
        partner_hidden_at: null,
        partner_hidden_by_type: null,
        partner_hidden_by_id: null,
        partner_hidden_by_label: null,
      };

      it.each(writePaths)(
        'given a switched-off, hidden row with a saved hide reason, a member rate and a rules record on the %s path > when it is switched on > then the saved reason is cleared with partner_availability (#4108)',
        async (path) => {
          takePath(path);
          offerModel.findById.mockReturnValue(
            makeQuery({
              ...hiddenByPartner,
              disabled: true,
              commission_store: 2.8,
              ...savedHideReason,
            }),
          );
          offerModel.findByIdAndUpdate.mockReturnValue(
            makeQuery({ _id: offerId }),
          );

          await service.updateOffer(
            offerId,
            { disabled: false },
            HQ_ACCESS,
            actor,
          );

          const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
          expect(persisted).toEqual(expect.objectContaining(clearedHideFields));
        },
      );

      it.each(writePaths)(
        'given a row waiting for review that the partner hid with a saved reason, with a member rate and a rules record, on the %s path > when it is kept on > then the saved reason is cleared with partner_availability (#4108)',
        async (path) => {
          takePath(path);
          offerModel.findById.mockReturnValue(
            makeQuery({
              ...hiddenByPartner,
              status: 'pending_review',
              disabled: false,
              commission_store: 2.8,
              ...savedHideReason,
            }),
          );
          offerModel.findByIdAndUpdate.mockReturnValue(
            makeQuery({ _id: offerId }),
          );

          await service.updateOffer(
            offerId,
            { disabled: false },
            HQ_ACCESS,
            actor,
          );

          const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
          expect(persisted).toEqual(expect.objectContaining(clearedHideFields));
        },
      );

      it.each(writePaths)(
        'given a switched-off, hidden row with no member rate on the %s path > when it is switched on > then it is refused with 409 MEMBER_RATE_MISSING and nothing is saved',
        async (path) => {
          takePath(path);
          offerModel.findById.mockReturnValue(
            makeQuery({ ...hiddenByPartner, disabled: true }),
          );
          offerModel.findByIdAndUpdate.mockReturnValue(
            makeQuery({ _id: offerId }),
          );

          const failure = await service
            .updateOffer(offerId, { disabled: false }, HQ_ACCESS, actor)
            .catch((error: unknown) => error);

          expect(failure).toBeInstanceOf(ConflictException);
          expect((failure as ConflictException).getResponse()).toMatchObject({
            code: 'MEMBER_RATE_MISSING',
          });
          expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
        },
      );

      it.each(writePaths)(
        'given a row waiting for review that the partner made unavailable, with a member rate and a rules record, on the %s path > when it is kept on > then it is approved and partner_availability is restored to available',
        async (path) => {
          takePath(path);
          offerModel.findById.mockReturnValue(
            makeQuery({
              ...hiddenByPartner,
              status: 'pending_review',
              disabled: false,
              commission_store: 2.8,
            }),
          );
          offerModel.findByIdAndUpdate.mockReturnValue(
            makeQuery({ _id: offerId }),
          );

          await service.updateOffer(
            offerId,
            { disabled: false },
            HQ_ACCESS,
            actor,
          );

          expect(programmeRules.assertGoLiveAllowed).toHaveBeenCalledWith(
            offerId,
          );
          const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
          expect(persisted.status).toBe('approved');
          expect(persisted.partner_availability).toBe('available');
        },
      );

      // Guard: a row that is already live is never blocked, so it can still be
      // edited, switched off, or answered No.
      it.each([
        ['edited', { lookup_value: 'brand_th' }],
        ['switched off', { disabled: true }],
        ['answered No', { cashback_allowed: false }],
      ])(
        'given an already-live row with no member rate > when it is %s > then it is not blocked',
        async (_label, change) => {
          categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
            legacy(),
          );
          offerModel.findById.mockReturnValue(
            makeQuery({
              ...hiddenByPartner,
              partner_availability: 'available',
            }),
          );
          offerModel.findByIdAndUpdate.mockReturnValue(
            makeQuery({ _id: offerId }),
          );

          await service.updateOffer(offerId, change, HQ_ACCESS, actor);

          expect(offerModel.findByIdAndUpdate).toHaveBeenCalledTimes(1);
          expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
        },
      );

      // #3808: a go-live also refuses an AccessTrade link on a row that is not an
      // AccessTrade programme, because AccessTrade ignores the member tag. These
      // rows store the link; the save does not send one. An AccessTrade row, a save
      // that leaves the row off, and a row that is already live are not refused.
      const storedAccesstradeLink = {
        _id: offerId,
        source: 'manual',
        status: 'approved',
        disabled: true,
        partner_availability: 'available',
        cashback_allowed: true,
        commission_store: 2.8,
        countries_iso: ['TH'],
        tracking_link: 'https://atth.me/x',
      };

      it.each(writePaths)(
        'given a switched-off manual row that stores an AccessTrade link, with a member rate, on the %s path > when it is switched on > then it is refused with 422 AFFILIATE_MEMBER_TAG_UNAVAILABLE and nothing is saved',
        async (path) => {
          takePath(path);
          offerModel.findById.mockReturnValue(
            makeQuery({ ...storedAccesstradeLink }),
          );
          offerModel.findByIdAndUpdate.mockReturnValue(
            makeQuery({ _id: offerId }),
          );

          await expect(
            service.updateOffer(offerId, { disabled: false }, HQ_ACCESS, actor),
          ).rejects.toMatchObject({
            status: 422,
            response: expect.objectContaining({
              code: 'AFFILIATE_MEMBER_TAG_UNAVAILABLE',
            }),
          });
          expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
          expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
        },
      );

      it.each(writePaths)(
        'given a manual row waiting for review that stores an AccessTrade link, with a member rate, on the %s path > when it is kept on and approved > then it is refused with 422 AFFILIATE_MEMBER_TAG_UNAVAILABLE and nothing is saved',
        async (path) => {
          takePath(path);
          offerModel.findById.mockReturnValue(
            makeQuery({
              ...storedAccesstradeLink,
              status: 'pending_review',
              disabled: false,
            }),
          );
          offerModel.findByIdAndUpdate.mockReturnValue(
            makeQuery({ _id: offerId }),
          );

          await expect(
            service.updateOffer(offerId, { disabled: false }, HQ_ACCESS, actor),
          ).rejects.toMatchObject({
            status: 422,
            response: expect.objectContaining({
              code: 'AFFILIATE_MEMBER_TAG_UNAVAILABLE',
            }),
          });
          expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
          expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
        },
      );

      it('given a manual pending row that stores an AccessTrade link, with a member rate, when it is saved with extra_store true > then it is refused with 422 before Top Brands is synced', async () => {
        topBrandConfigModel.findOne.mockReturnValue(
          makeQuery({ brands: [], brandsDesktop: [], brandsMobile: [] }),
        );
        topBrandConfigModel.findOneAndUpdate.mockReturnValue(makeQuery(null));
        offerModel.findById.mockReturnValue(
          projectedRead({
            ...storedAccesstradeLink,
            status: 'pending_review',
            disabled: false,
          }),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId }),
        );

        await expect(
          service.updateOffer(offerId, { extra_store: true }, HQ_ACCESS, actor),
        ).rejects.toMatchObject({
          status: 422,
          response: expect.objectContaining({
            code: 'AFFILIATE_MEMBER_TAG_UNAVAILABLE',
          }),
        });
        expect(topBrandConfigModel.updateOne).not.toHaveBeenCalled();
        expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
      });

      it.each(writePaths)(
        'given a switched-off AccessTrade row that stores an AccessTrade link, with a member rate, on the %s path > when it is switched on > then the link is not refused by this check and the save goes through',
        async (path) => {
          takePath(path);
          offerModel.findById.mockReturnValue(
            makeQuery({ ...storedAccesstradeLink, source: 'accesstrade' }),
          );
          offerModel.findByIdAndUpdate.mockReturnValue(
            makeQuery({ _id: offerId }),
          );

          await service.updateOffer(
            offerId,
            { disabled: false },
            HQ_ACCESS,
            actor,
          );

          const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
          expect(persisted.disabled).toBe(false);
          expect(programmeRules.assertGoLiveAllowed).toHaveBeenCalledWith(
            offerId,
          );
        },
      );

      it.each(writePaths)(
        'given a manual row waiting for review that stores an AccessTrade link, on the %s path > when it is kept off > then it is not a go-live and the save goes through',
        async (path) => {
          takePath(path);
          offerModel.findById.mockReturnValue(
            makeQuery({
              ...storedAccesstradeLink,
              status: 'pending_review',
              disabled: true,
            }),
          );
          offerModel.findByIdAndUpdate.mockReturnValue(
            makeQuery({ _id: offerId }),
          );

          await service.updateOffer(
            offerId,
            { disabled: true },
            HQ_ACCESS,
            actor,
          );

          expect(offerModel.findByIdAndUpdate).toHaveBeenCalledTimes(1);
          expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
        },
      );

      // #3808: a blank or null tracking_link keeps the stored link on the write
      // (resolveAdminOfferLinkFields), so the check must read the link the write
      // stores. Over HTTP only a null reaches the service; the DTOs refuse blanks.
      it.each(
        writePaths.flatMap((path) =>
          [
            ['null', null],
            ['an empty string', ''],
            ['whitespace', '   '],
          ].map(([label, value]) => [path, label, value] as const),
        ),
      )(
        'given a pending, switched-on manual row that stores an AccessTrade link, on the %s path > when it is approved with a tracking_link of %s > then it is refused with 422 AFFILIATE_MEMBER_TAG_UNAVAILABLE and nothing is saved',
        async (path, _label, value) => {
          takePath(path);
          offerModel.findById.mockReturnValue(
            makeQuery({
              ...storedAccesstradeLink,
              status: 'pending_review',
              disabled: false,
            }),
          );
          offerModel.findByIdAndUpdate.mockReturnValue(
            makeQuery({ _id: offerId }),
          );

          await expect(
            service.updateOffer(
              offerId,
              { tracking_link: value } as never,
              HQ_ACCESS,
              actor,
            ),
          ).rejects.toMatchObject({
            status: 422,
            response: expect.objectContaining({
              code: 'AFFILIATE_MEMBER_TAG_UNAVAILABLE',
            }),
          });
          expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
          expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
        },
      );

      // #3808: a switch-on that sends a non-AccessTrade link is checked against that
      // sent link, not the stored one, so it saves.
      it.each(writePaths)(
        'given a switched-off manual row that stores an AccessTrade link, on the %s path > when it is switched on and sent an Involve link > then the sent link is checked and the save goes through',
        async (path) => {
          takePath(path);
          offerModel.findById.mockReturnValue(
            makeQuery({ ...storedAccesstradeLink }),
          );
          offerModel.findByIdAndUpdate.mockReturnValue(
            makeQuery({ _id: offerId }),
          );

          await service.updateOffer(
            offerId,
            { disabled: false, tracking_link: 'https://invl.me/new' },
            HQ_ACCESS,
            actor,
          );

          const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
          expect(persisted).toEqual(
            expect.objectContaining({
              disabled: false,
              tracking_link: 'https://invl.me/new',
            }),
          );
          expect(programmeRules.assertGoLiveAllowed).toHaveBeenCalledWith(
            offerId,
          );
        },
      );

      it.each(writePaths)(
        'given an already-live manual row that stores an AccessTrade link, on the %s path > when it is edited > then it is not refused',
        async (path) => {
          takePath(path);
          offerModel.findById.mockReturnValue(
            makeQuery({ ...storedAccesstradeLink, disabled: false }),
          );
          offerModel.findByIdAndUpdate.mockReturnValue(
            makeQuery({ _id: offerId }),
          );

          await service.updateOffer(
            offerId,
            { lookup_value: 'brand_th' },
            HQ_ACCESS,
            actor,
          );

          expect(offerModel.findByIdAndUpdate).toHaveBeenCalledTimes(1);
          expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
        },
      );
    });

    describe('member rate rule (#3112 S4)', () => {
      const actor = { id: 'admin-7', label: 'ops@gogocash.co' };
      const answered = { cashback_allowed: true, countries_iso: ['TH'] };

      it.each([
        ['missing', {}],
        ['0', { commission_store: 0 }],
      ])(
        'given an answered switched-off row whose member rate is %s > then switching it on is refused with 409 MEMBER_RATE_MISSING and nothing is saved',
        async (_label, rate) => {
          categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
            legacy(),
          );
          offerModel.findByIdAndUpdate.mockReturnValue(
            makeQuery({ _id: offerId }),
          );
          offerModel.findById.mockReturnValue(
            makeQuery({ _id: offerId, disabled: true, ...answered, ...rate }),
          );

          const failure = await service
            .updateOffer(offerId, { disabled: false }, HQ_ACCESS)
            .catch((error: unknown) => error);

          expect(failure).toBeInstanceOf(ConflictException);
          expect((failure as ConflictException).getResponse()).toMatchObject({
            code: 'MEMBER_RATE_MISSING',
          });
          expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
          expect(adminActivity.append).not.toHaveBeenCalled();
        },
      );

      it('given a member rate sent in the same save > then it switches on', async () => {
        categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
          legacy(),
        );
        feeRateModel.findOne.mockReturnValue(makeQuery({ system: 30 }));
        offerModel.findById.mockReturnValue(
          makeQuery({ _id: offerId, disabled: true, ...answered }),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId }),
        );

        await service.updateOffer(
          offerId,
          { disabled: false, commission_store: 2.8 },
          HQ_ACCESS,
          actor,
        );

        const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
        expect(persisted.disabled).toBe(false);
        expect(persisted.commission_store).toBe(2.8);
      });

      it('given a fixed-amount programme (cash rows only) > then switching it on is allowed', async () => {
        categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
          legacy(),
        );
        offerModel.findById.mockReturnValue(
          makeQuery({
            _id: offerId,
            disabled: true,
            ...answered,
            commission_store: 0,
            product_type: [
              { name: 'Plan', pay_in: 'cash', amount: 6.37, currency: 'USD' },
            ],
          }),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId }),
        );

        await service.updateOffer(offerId, { disabled: false }, HQ_ACCESS);

        expect(offerModel.findByIdAndUpdate).toHaveBeenCalled();
      });

      it('given an answered row waiting for review that the save keeps on, put in Top Brands > then it is refused before Top Brands is synced', async () => {
        categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
          legacy(),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId }),
        );
        topBrandConfigModel.findOne.mockReturnValue(
          makeQuery({ brands: [], brandsDesktop: [], brandsMobile: [] }),
        );
        topBrandConfigModel.findOneAndUpdate.mockReturnValue(makeQuery(null));
        offerModel.findById.mockReturnValue(
          makeQuery({
            _id: offerId,
            status: 'pending_review',
            disabled: false,
            ...answered,
          }),
        );

        const failure = await service
          .updateOffer(
            offerId,
            { lookup_value: 'brand_th', extra_store: true },
            HQ_ACCESS,
          )
          .catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(ConflictException);
        expect((failure as ConflictException).getResponse()).toMatchObject({
          code: 'MEMBER_RATE_MISSING',
        });
        expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
        expect(topBrandConfigModel.updateOne).not.toHaveBeenCalled();
      });

      it('given a row that is already live with no member rate > then editing it is not blocked', async () => {
        categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
          legacy(),
        );
        offerModel.findById.mockReturnValue(
          makeQuery({ _id: offerId, disabled: false, status: 'approved' }),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId }),
        );

        await service.updateOffer(
          offerId,
          { lookup_value: 'brand_th' },
          HQ_ACCESS,
        );

        expect(offerModel.findByIdAndUpdate).toHaveBeenCalled();
      });

      it('given a saved member rate above partner x 70% > then it is saved as typed and flagged in the activity log', async () => {
        categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
          legacy(),
        );
        feeRateModel.findOne.mockReturnValue(makeQuery({ system: 30 }));
        const stored = {
          _id: offerId,
          source: 'involve',
          offer_id: 4883,
          offer_name: 'Agoda',
          disabled: false,
          status: 'approved',
          countries_iso: ['TH'],
          commissions: [{ Commission: '4.2%' }],
          product_type: [],
        };
        offerModel.findById.mockReturnValue(makeQuery(stored));
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ ...stored, commission_store: 4.9 }),
        );

        await service.updateOffer(
          offerId,
          { commission_store: 4.9 },
          HQ_ACCESS,
          actor,
        );

        const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
        // Flag, never block: the admin's rate is saved exactly as typed.
        expect(persisted.commission_store).toBe(4.9);
        expect(adminActivity.append).toHaveBeenCalledWith({
          actor_type: 'admin',
          actor_id: 'admin-7',
          actor_label: 'ops@gogocash.co',
          action: 'offer.member_rate.above_partner',
          entity_type: 'offer',
          entity_id: offerId,
          summary: 'Saved a member rate above partner x 70% (over_ceiling)',
          metadata: expect.objectContaining({
            market: 'TH',
            fee_percent: 30,
            status: 'over_ceiling',
            percent_ceiling: 2.94,
            findings: [
              {
                field: 'commission_store',
                member: '4.9%',
                ceiling: '2.94%',
              },
            ],
          }),
        });
      });

      it('given an upsize above partner x 70% > then it is saved as typed and flagged, and the shop rate is not rewritten', async () => {
        categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
          legacy(),
        );
        feeRateModel.findOne.mockReturnValue(makeQuery({ system: 30 }));
        const stored = {
          _id: offerId,
          source: 'involve',
          offer_id: 4883,
          offer_name: 'Agoda',
          disabled: false,
          status: 'approved',
          countries_iso: ['TH'],
          commissions: [{ Commission: '4.2%' }],
          commission_store: 2.94,
          product_type: [],
        };
        offerModel.findById.mockReturnValue(makeQuery(stored));
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ ...stored, upsize_special_commission: 4.9 }),
        );

        await service.updateOffer(
          offerId,
          { upsize_special_commission: 4.9 },
          HQ_ACCESS,
          actor,
        );

        const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
        expect(persisted.upsize_special_commission).toBe(4.9);
        expect(adminActivity.append).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'offer.member_rate.above_partner',
            metadata: expect.objectContaining({
              status: 'over_ceiling',
              percent_ceiling: 2.94,
              findings: [
                {
                  field: 'upsize_special_commission',
                  member: '4.9%',
                  ceiling: '2.94%',
                },
              ],
            }),
          }),
        );
      });

      it('given an Xtra shop stored above its partner rate > then the save is flagged and the shop row is not written', async () => {
        categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
          legacy(),
        );
        feeRateModel.findOne.mockReturnValue(makeQuery({ system: 30 }));
        const stored = {
          _id: offerId,
          source: 'involve',
          offer_id: 5031,
          offer_name: 'Shopee',
          disabled: false,
          status: 'approved',
          countries_iso: ['TH'],
          commissions: [{ Commission: '4.2%' }],
          commission_store: 2.94,
          product_type: [],
        };
        offerModel.findById.mockReturnValue(makeQuery(stored));
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ ...stored, commission_store: 2.94 }),
        );
        involveShopModel.find.mockReturnValue(
          makeQuery([
            {
              shopId: 1001,
              shopName: 'Boosted',
              cashbackRate: 0.05,
              commissionRateRaw: '0.042',
            },
          ]),
        );

        await service.updateOffer(
          offerId,
          { commission_store: 2.94 },
          HQ_ACCESS,
          actor,
        );

        const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
        expect(persisted.commission_store).toBe(2.94);
        expect(persisted).not.toHaveProperty('cashbackRate');
        expect(involveShopModel.find).toHaveBeenCalledTimes(1);
        expect(adminActivity.append).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'offer.member_rate.above_partner',
            metadata: expect.objectContaining({
              findings: [
                {
                  field: 'xtra:Boosted',
                  member: '3.5%',
                  ceiling: '2.94%',
                },
              ],
            }),
          }),
        );
      });

      it('given a saved member rate at partner x 70%, cut > then nothing is flagged', async () => {
        categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
          legacy(),
        );
        feeRateModel.findOne.mockReturnValue(makeQuery({ system: 30 }));
        const stored = {
          _id: offerId,
          disabled: false,
          status: 'approved',
          commissions: [{ Commission: '4.2%' }],
        };
        offerModel.findById.mockReturnValue(makeQuery(stored));
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ ...stored, commission_store: 2.94 }),
        );

        await service.updateOffer(
          offerId,
          { commission_store: 2.94 },
          HQ_ACCESS,
          actor,
        );

        // #3982 may audit the rate change itself; the member-rate-over-partner
        // flag must stay quiet when the save sits at the 70% cut.
        expect(
          adminActivity.append.mock.calls.map(
            ([row]: [{ action: string }]) => row.action,
          ),
        ).not.toContain('offer.member_rate.above_partner');
      });
    });

    // #4939 (D10): behind MEMBER_RATE_CEILING_REFUSE_ENABLED, a save that
    // raises a member rate above partner x (1 - fee), cut, answers 409 before
    // anything is written. Off (the default) keeps the flag-only save above.
    describe('member rate ceiling refusal (#4939)', () => {
      const ENV = 'MEMBER_RATE_CEILING_REFUSE_ENABLED';
      const previous = process.env[ENV];
      const actor = { id: 'admin-7', label: 'ops@gogocash.co' };
      const agoda = {
        _id: offerId,
        source: 'involve',
        offer_id: 4883,
        offer_name: 'Agoda',
        disabled: false,
        status: 'approved',
        cashback_allowed: true,
        partner_availability: 'available',
        countries_iso: ['TH'],
        commissions: [{ Commission: '4.2%' }],
        commission_store: 2.94,
        product_type: [],
      };
      let logSpy: jest.SpyInstance;

      beforeEach(() => {
        categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
          legacy(),
        );
        feeRateModel.findOne.mockReturnValue(makeQuery({ system: 30 }));
        logSpy = jest
          .spyOn(Logger.prototype, 'log')
          .mockImplementation(() => undefined);
      });
      afterEach(() => {
        logSpy.mockRestore();
        if (previous === undefined) delete process.env[ENV];
        else process.env[ENV] = previous;
      });

      /** The stored row, and the row the write returns with the save applied. */
      function arrange(
        stored: Record<string, unknown>,
        saved: Record<string, unknown> = {},
      ) {
        offerModel.findById.mockReturnValue(makeQuery(stored));
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ ...stored, ...saved }),
        );
      }

      function flagActions(): string[] {
        return adminActivity.append.mock.calls.map(
          ([row]: [{ action: string }]) => row.action,
        );
      }

      it('given 1 and Cashback 4.9 on a 4.2% partner rate > then 409 MEMBER_RATE_ABOVE_PARTNER with a plain message, and no Top Brands sync, upload, terms version or activity entry (AC 1)', async () => {
        process.env[ENV] = '1';
        arrange(agoda);
        topBrandConfigModel.findOne.mockReturnValue(
          makeQuery({ brands: [], brandsDesktop: [], brandsMobile: [] }),
        );

        const failure = await service
          .updateOffer(
            offerId,
            {
              commission_store: 4.9,
              extra_store: true,
              logo_desktop: {
                originalname: 'logo.png',
                mimetype: 'image/png',
                buffer: Buffer.from('png'),
              } as Express.Multer.File,
            },
            HQ_ACCESS,
            actor,
          )
          .catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(ConflictException);
        expect((failure as ConflictException).getResponse()).toEqual({
          statusCode: 409,
          code: 'MEMBER_RATE_ABOVE_PARTNER',
          message:
            'Cashback 4.9% is above what the partner pays after our 30% fee. Set it to at most 2.94%.',
        });
        expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
        expect(topBrandConfigModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(topBrandConfigModel.updateOne).not.toHaveBeenCalled();
        expect(storedMediaService.replace).not.toHaveBeenCalled();
        expect(storedMediaService.upload).not.toHaveBeenCalled();
        expect(brandTermsVersionModel.create).not.toHaveBeenCalled();
        expect(adminActivity.append).not.toHaveBeenCalled();
      });

      it('given 1 and Cashback at the limit (2.94) > then it saves (AC 2)', async () => {
        process.env[ENV] = '1';
        arrange(
          { ...agoda, commission_store: 2.5 },
          { commission_store: 2.94 },
        );

        await service.updateOffer(
          offerId,
          { commission_store: 2.94 },
          HQ_ACCESS,
          actor,
        );

        expect(
          offerModel.findByIdAndUpdate.mock.calls[0][1].$set.commission_store,
        ).toBe(2.94);
      });

      it.each([
        [6.37, 'saves'],
        [6.38, 'is refused'],
      ])(
        'given 1 and a cash row of USD %s on a USD 9.10 partner amount > then it %s (AC 2)',
        async (amount, outcome) => {
          process.env[ENV] = '1';
          arrange({
            ...agoda,
            commissions: [{ Single: 'USD 9.10' }],
            commission_store: 0,
          });

          const failure = await service
            .updateOffer(
              offerId,
              {
                product_type: [
                  { name: 'Plan', pay_in: 'cash', amount, currency: 'USD' },
                ] as never,
              },
              HQ_ACCESS,
              actor,
            )
            .then(
              () => undefined,
              (error: unknown) => error,
            );

          if (outcome === 'saves') {
            expect(failure).toBeUndefined();
            expect(offerModel.findByIdAndUpdate).toHaveBeenCalled();
          } else {
            expect((failure as ConflictException).getResponse()).toEqual(
              expect.objectContaining({
                code: 'MEMBER_RATE_ABOVE_PARTNER',
                message:
                  'Plan USD 6.38 is above what the partner pays after our 30% fee. Set it to at most USD 6.37.',
              }),
            );
            expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
          }
        },
      );

      it('given 1 and a product row, the upsize headline and an upsize row above the limit > then one 409 names each (AC 3)', async () => {
        process.env[ENV] = '1';
        arrange(agoda);

        const failure = await service
          .updateOffer(
            offerId,
            {
              product_type: [
                { name: 'Hotels', commission_info: '4.9' },
              ] as never,
              upsize_special_commission: 4.9,
              upsize_product_types: [
                { name: 'Flights', commission_info: '3.1' },
              ] as never,
            },
            HQ_ACCESS,
            actor,
          )
          .catch((error: unknown) => error);

        expect((failure as ConflictException).getResponse()).toEqual({
          statusCode: 409,
          code: 'MEMBER_RATE_ABOVE_PARTNER',
          message:
            'These rates are above what the partner pays after our 30% fee: Hotels 4.9% (at most 2.94%); Upsize 4.9% (at most 2.94%); Upsize Flights 3.1% (at most 2.94%).',
        });
        expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
      });

      it('given 1 and an upsize-only save with no admin on the session > then it is still refused (AC 4)', async () => {
        process.env[ENV] = '1';
        arrange(agoda);

        const failure = await service
          .updateOffer(offerId, { upsize_special_commission: 4.9 }, HQ_ACCESS)
          .catch((error: unknown) => error);

        expect((failure as ConflictException).getResponse()).toEqual(
          expect.objectContaining({ code: 'MEMBER_RATE_ABOVE_PARTNER' }),
        );
        expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
      });

      it('given 1 and a rate lowered from 4.9 to 3.5, still above the limit > then it saves and is still flagged (AC 6)', async () => {
        process.env[ENV] = '1';
        arrange({ ...agoda, commission_store: 4.9 }, { commission_store: 3.5 });

        await service.updateOffer(
          offerId,
          { commission_store: 3.5 },
          HQ_ACCESS,
          actor,
        );

        expect(
          offerModel.findByIdAndUpdate.mock.calls[0][1].$set.commission_store,
        ).toBe(3.5);
        expect(flagActions()).toContain('offer.member_rate.above_partner');
      });

      it('given 1 and the stored rate sent back unchanged > then it saves (AC 6)', async () => {
        process.env[ENV] = '1';
        arrange({ ...agoda, commission_store: 4.9 });

        await service.updateOffer(
          offerId,
          { commission_store: 4.9, lookup_value: 'agoda_th' },
          HQ_ACCESS,
          actor,
        );

        expect(offerModel.findByIdAndUpdate).toHaveBeenCalled();
      });

      it('given 1 and a Create Brand (manual) row raised above the limit > then it saves (AC 7)', async () => {
        process.env[ENV] = '1';
        arrange({ ...agoda, source: 'manual' }, { commission_store: 4.9 });

        await service.updateOffer(
          offerId,
          { commission_store: 4.9 },
          HQ_ACCESS,
          actor,
        );

        expect(offerModel.findByIdAndUpdate).toHaveBeenCalled();
      });

      it.each([[undefined], ['0'], ['true']])(
        'given the switch %j > then 4.9 saves as typed and is flagged, as before (AC 11)',
        async (value) => {
          if (value === undefined) delete process.env[ENV];
          else process.env[ENV] = value;
          arrange(agoda, { commission_store: 4.9 });

          await service.updateOffer(
            offerId,
            { commission_store: 4.9 },
            HQ_ACCESS,
            actor,
          );

          expect(
            offerModel.findByIdAndUpdate.mock.calls[0][1].$set.commission_store,
          ).toBe(4.9);
          expect(flagActions()).toContain('offer.member_rate.above_partner');
          expect(logSpy).not.toHaveBeenCalledWith(
            expect.stringContaining('member_rate_refuse_dry_run'),
          );
        },
      );

      it('given the switch off and an upsize-only save with no admin > then the fee is not read (off reads nothing new)', async () => {
        delete process.env[ENV];
        arrange(agoda, { upsize_special_commission: 4.9 });

        await service.updateOffer(
          offerId,
          { upsize_special_commission: 4.9 },
          HQ_ACCESS,
        );

        expect(feeRateModel.findOne).not.toHaveBeenCalled();
        expect(offerModel.findByIdAndUpdate).toHaveBeenCalled();
      });

      // #5525 (P12 in #5498's review): the refusal reads the stored row
      // through a projection, and the limit reads each partner value on the
      // row's network (`source`, #5491): on AccessTrade a value without % is
      // never a percent. With `source` dropped from the projection, the live
      // row's limit was 70 again and every spec passed, because `makeQuery`
      // answers every field. `readAsMongo` answers only the selected ones.
      it('given 1 and the AccessTrade live row with Cashback raised to 4 > then the refusal reads its network and refuses at 3.5 (#5525, P12)', async () => {
        process.env[ENV] = '1';
        const live = {
          ...agoda,
          source: 'accesstrade',
          commissions: [{ CPA_SALES: '5%' }, { CPC: '100' }],
          commission_store: 3,
        };
        offerModel.findById.mockImplementation(readAsMongo(live));
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ ...live, commission_store: 4 }),
        );

        const failure = await service
          .updateOffer(offerId, { commission_store: 4 }, HQ_ACCESS, actor)
          .catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(ConflictException);
        expect((failure as ConflictException).getResponse()).toEqual({
          statusCode: 409,
          code: 'MEMBER_RATE_ABOVE_PARTNER',
          message:
            'Cashback 4% is above what the partner pays after our 30% fee. Set it to at most 3.5%.',
        });
        expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
      });

      it('given dry-run > then 4.9 saves, the would-be refusal is logged, and the flag entry says would_refuse (AC 11)', async () => {
        process.env[ENV] = 'dry-run';
        arrange(agoda, { commission_store: 4.9 });

        await service.updateOffer(
          offerId,
          { commission_store: 4.9 },
          HQ_ACCESS,
          actor,
        );

        expect(
          offerModel.findByIdAndUpdate.mock.calls[0][1].$set.commission_store,
        ).toBe(4.9);
        expect(logSpy).toHaveBeenCalledWith(
          `member_rate_refuse_dry_run offer=${offerId} path=update-offer fields=commission_store`,
        );
        expect(adminActivity.append).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'offer.member_rate.above_partner',
            metadata: expect.objectContaining({ would_refuse: true }),
          }),
        );
      });
    });

    it('updateOffer > given omitted booleans and zero economics > then it preserves flags and persists zeros', async () => {
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          disabled: true,
          extra_store: true,
          commission_store: 15,
          max_cap: 500,
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(
        offerId,
        {
          commission_store: 0,
          max_cap: 0,
          product_type: [],
        },
        HQ_ACCESS,
      );

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted.disabled).toBe(true);
      expect(persisted.extra_store).toBe(true);
      expect(persisted.commission_store).toBe(0);
      expect(persisted.max_cap).toBe(0);
    });

    // #2837 slice 1 guards: null and 0 for the upsize cap, and a save that
    // sends no cap, keep today's writes. The stored negative cap is written back.
    it.each([[null], [0]])(
      'updateOffer > given upsize_max_cap %j > then saves it unchanged',
      async (upsizeMaxCap) => {
        offerModel.findById.mockReturnValue(
          makeQuery({ _id: offerId, upsize_max_cap: 800 }),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId }),
        );

        await service.updateOffer(
          offerId,
          {
            upsize_max_cap: upsizeMaxCap,
            product_type: [],
          },
          HQ_ACCESS,
        );

        expect(
          offerModel.findByIdAndUpdate.mock.calls[0][1].$set.upsize_max_cap,
        ).toBe(upsizeMaxCap);
      },
    );

    it('updateOffer > given a save without max_cap on a stored negative cap > then writes the stored cap back', async () => {
      offerModel.findById.mockReturnValue(
        makeQuery({ _id: offerId, commission_store: 15, max_cap: -5 }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));

      await service.updateOffer(
        offerId,
        {
          commission_store: 3,
          product_type: [],
        },
        HQ_ACCESS,
      );

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted.commission_store).toBe(3);
      expect(persisted.max_cap).toBe(-5);
    });

    // #4365 (BE-26): the upsize Max cap's currency is checked, never stored.
    // The payout counts a THB purchase in THB and converts any other to USD
    // at ingest, so the cap is THB on a THB program and USD on any other.
    // #5438 slice 2: a program whose caps were typed in another currency
    // than the one it has now (a partner sync recorded `cap_currency`). The
    // refusal runs only while the guard is 1; off and dry-run save, log and
    // clear the record (review round 2, N1 to N3, and the reviewer's probe).
    describe('caps typed in another currency (#5438 slice 2)', () => {
      const GUARD = 'PROGRAM_CAP_CURRENCY_GUARD_ENABLED';
      let previous: string | undefined;
      const persisted = () =>
        offerModel.findByIdAndUpdate.mock.calls[0]?.[1]?.$set as
          Record<string, unknown> | undefined;
      const moved = (extra: Record<string, unknown> = {}) =>
        makeQuery({
          _id: offerId,
          currency: 'USD',
          cap_currency: 'THB',
          max_cap: 500,
          upsize_max_cap: 300,
          commission_store: 3,
          ...extra,
        });
      const setGuard = (value: string | undefined) => {
        if (value === undefined) delete process.env[GUARD];
        else process.env[GUARD] = value;
      };

      beforeEach(() => {
        previous = process.env[GUARD];
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId }),
        );
      });

      afterEach(() => setGuard(previous));

      it.each([
        ['a new Max cap', { max_cap: 15 }],
        [
          'a new upsize Max cap',
          { upsize_max_cap: 9, upsize_max_cap_currency: 'USD' },
        ],
      ])(
        'updateOffer > with the guard at 1, given %s > then it is refused with nothing written: clear both caps first',
        async (_label, caps) => {
          setGuard('1');
          offerModel.findById.mockReturnValue(moved());

          await expect(
            service.updateOffer(
              offerId,
              { ...caps, product_type: [] } as never,
              HQ_ACCESS,
            ),
          ).rejects.toThrow(
            'This program is now in USD, but its caps were typed in THB. Clear both caps and save, then type them again in USD.',
          );
          expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
        },
      );

      it.each([undefined, '0', 'dry-run'])(
        'updateOffer > with the guard %p, given a new Max cap on a program a dry-run moved > then it saves, logs and clears the record in the same write (probe PA1)',
        async (value) => {
          setGuard(value);
          const warn = jest
            .spyOn(Logger.prototype, 'warn')
            .mockImplementation(() => undefined);
          offerModel.findById.mockReturnValue(moved());

          await service.updateOffer(
            offerId,
            { max_cap: 15, product_type: [] } as never,
            HQ_ACCESS,
          );

          expect(persisted()).toMatchObject({
            max_cap: 15,
            cap_currency: null,
          });
          expect(warn).toHaveBeenCalledWith(
            expect.stringContaining('cap_currency_save_would_refuse'),
          );
          warn.mockRestore();
        },
      );

      it('updateOffer > with the guard off, makes no extra read of the program (review N3)', async () => {
        offerModel.findById.mockReturnValue(moved());
        setGuard(undefined);
        await service.updateOffer(
          offerId,
          { max_cap: 15, product_type: [] } as never,
          HQ_ACCESS,
        );
        const offReads = offerModel.findById.mock.calls.length;
        offerModel.findById.mockClear();
        offerModel.findByIdAndUpdate.mockClear();
        setGuard('1');
        offerModel.findById.mockReturnValue(moved({ cap_currency: 'USD' }));
        await service.updateOffer(
          offerId,
          { max_cap: 15, product_type: [] } as never,
          HQ_ACCESS,
        );

        expect(offerModel.findById.mock.calls.length).toBe(offReads + 1);
      });

      it.each([
        ['a record that differs from the currency', {}],
        // Review N2 and probe PA2: a record equal to the currency is cleared too.
        ['a record equal to the currency', { currency: 'THB' }],
      ])(
        'updateOffer > given both caps cleared on %s > then the record is cleared in the same write, whatever the guard',
        async (_label, extra) => {
          for (const value of [undefined, 'dry-run', '1']) {
            setGuard(value);
            offerModel.findByIdAndUpdate.mockClear();
            offerModel.findById.mockReturnValue(moved(extra));

            await service.updateOffer(
              offerId,
              { max_cap: 0, upsize_max_cap: null, product_type: [] } as never,
              HQ_ACCESS,
            );

            expect(persisted()).toMatchObject({
              max_cap: 0,
              cap_currency: null,
            });
          }
        },
      );

      it('updateOffer > with the guard off, given a first cap on a program with no cap and a stale record > then it saves and clears the record (probe PA3)', async () => {
        setGuard(undefined);
        offerModel.findById.mockReturnValue(
          moved({ max_cap: 0, upsize_max_cap: null }),
        );

        await service.updateOffer(
          offerId,
          { max_cap: 15, product_type: [] } as never,
          HQ_ACCESS,
        );

        expect(persisted()).toMatchObject({ max_cap: 15, cap_currency: null });
      });

      it('updateOffer > through the legacy write too, a save that clears both caps clears the record (review N6, V1)', async () => {
        setGuard(undefined);
        categoryIntegrity.withNormalWrite.mockImplementationOnce(
          ({ legacy }: { legacy: () => unknown }) => legacy(),
        );
        offerModel.findById.mockReturnValue(moved());

        await service.updateOffer(
          offerId,
          { max_cap: 0, upsize_max_cap: null, product_type: [] } as never,
          HQ_ACCESS,
        );

        expect(persisted()).toMatchObject({ max_cap: 0, cap_currency: null });
      });

      describe('through the legacy write (review r3 P1: the category-integrity latch picks the path)', () => {
        const legacyOnce = () =>
          categoryIntegrity.withNormalWrite.mockImplementationOnce(
            ({ legacy }: { legacy: () => unknown }) => legacy(),
          );

        it.each([undefined, '0', 'dry-run'])(
          'updateOffer > with the guard %p, given a new Max cap on a program a dry-run moved > then it saves, logs and clears the record, never refuses (probe Q1)',
          async (value) => {
            setGuard(value);
            const warn = jest
              .spyOn(Logger.prototype, 'warn')
              .mockImplementation(() => undefined);
            legacyOnce();
            offerModel.findById.mockReturnValue(moved());

            await service.updateOffer(
              offerId,
              { max_cap: 15, product_type: [] } as never,
              HQ_ACCESS,
            );

            expect(persisted()).toMatchObject({
              max_cap: 15,
              cap_currency: null,
            });
            expect(warn).toHaveBeenCalledWith(
              expect.stringContaining('cap_currency_save_would_refuse'),
            );
            warn.mockRestore();
          },
        );

        it.each([undefined, 'dry-run'])(
          'updateOffer > with the guard %p, given a new upsize Max cap on a program a dry-run moved > then it saves and clears the record',
          async (value) => {
            setGuard(value);
            legacyOnce();
            offerModel.findById.mockReturnValue(moved());

            await service.updateOffer(
              offerId,
              {
                upsize_max_cap: 9,
                upsize_max_cap_currency: 'USD',
                product_type: [],
              } as never,
              HQ_ACCESS,
            );

            expect(persisted()).toMatchObject({
              upsize_max_cap: 9,
              cap_currency: null,
            });
          },
        );

        it('updateOffer > with the guard at 1, given a new Max cap on a program a dry-run moved > then it is refused before any write (probe Q2)', async () => {
          setGuard('1');
          legacyOnce();
          offerModel.findById.mockReturnValue(moved());

          await expect(
            service.updateOffer(
              offerId,
              { max_cap: 15, product_type: [] } as never,
              HQ_ACCESS,
            ),
          ).rejects.toThrow('Clear both caps and save');
          expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
        });

        it.each([undefined, 'dry-run', '1'])(
          'updateOffer > with the guard %p, given nothing recorded > then a new cap saves exactly as before, with no cap_currency key (probe Q3)',
          async (value) => {
            setGuard(value);
            legacyOnce();
            offerModel.findById.mockReturnValue(
              moved({ cap_currency: undefined }),
            );

            await service.updateOffer(
              offerId,
              {
                max_cap: 15,
                upsize_max_cap: 9,
                upsize_max_cap_currency: 'USD',
                product_type: [],
              } as never,
              HQ_ACCESS,
            );

            expect(persisted()).toMatchObject({ max_cap: 15 });
            expect(persisted()).not.toHaveProperty('cap_currency');
          },
        );

        it('updateOffer > with the guard at 1, given the stored caps sent back with a rate change > then it saves and keeps the record (probe Q5)', async () => {
          setGuard('1');
          legacyOnce();
          offerModel.findById.mockReturnValue(moved());

          await service.updateOffer(
            offerId,
            {
              max_cap: 500,
              upsize_max_cap: 300,
              upsize_max_cap_currency: 'USD',
              commission_store: 4,
              product_type: [],
            } as never,
            HQ_ACCESS,
          );

          expect(persisted()).toMatchObject({ commission_store: 4 });
          expect(persisted()).not.toHaveProperty('cap_currency');
        });
      });

      it('updateOffer > given the stored caps sent back with another change > then it saves and keeps the recorded currency', async () => {
        setGuard('1');
        offerModel.findById.mockReturnValue(moved());

        await service.updateOffer(
          offerId,
          { max_cap: 500, commission_store: 4, product_type: [] } as never,
          HQ_ACCESS,
        );

        expect(persisted()).toMatchObject({
          max_cap: 500,
          commission_store: 4,
        });
        expect(persisted()).not.toHaveProperty('cap_currency');
      });

      it.each([
        ['nothing recorded', { cap_currency: undefined }],
        ['a record equal to its currency', { cap_currency: 'USD' }],
      ])(
        'updateOffer > with the guard at 1, given a program with %s > then a new cap saves as before',
        async (_label, extra) => {
          setGuard('1');
          offerModel.findById.mockReturnValue(moved(extra));

          await service.updateOffer(
            offerId,
            { max_cap: 15, product_type: [] } as never,
            HQ_ACCESS,
          );

          expect(persisted()).toMatchObject({ max_cap: 15 });
          expect(persisted()).not.toHaveProperty('cap_currency');
        },
      );

      it('updateOffer > given a client that sends cap_currency > then it is never written', async () => {
        setGuard('1');
        offerModel.findById.mockReturnValue(moved({ cap_currency: undefined }));

        await service.updateOffer(
          offerId,
          { max_cap: 15, cap_currency: 'USD', product_type: [] } as never,
          HQ_ACCESS,
        );

        expect(persisted()).not.toHaveProperty('cap_currency');
      });
    });

    describe('upsize Max cap currency (#4365)', () => {
      const persistedSet = () =>
        offerModel.findByIdAndUpdate.mock.calls[0][1].$set as Record<
          string,
          unknown
        >;

      beforeEach(() => {
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId }),
        );
      });

      it('updateOffer > given a positive cap and THB on a THB program > then saves the cap and stores no currency', async () => {
        offerModel.findById.mockReturnValue(
          makeQuery({ _id: offerId, currency: 'THB' }),
        );

        await service.updateOffer(
          offerId,
          {
            upsize_max_cap: 500,
            upsize_max_cap_currency: 'thb',
            product_type: [],
          },
          HQ_ACCESS,
        );

        expect(persistedSet()).toMatchObject({ upsize_max_cap: 500 });
        expect(persistedSet()).not.toHaveProperty('upsize_max_cap_currency');
      });

      // Review round 2, finding 1: a VND purchase is paid out in USD, so a
      // cap of 100000 on a VND program is 100000 USD. USD is taken; VND,
      // which the payout never counts in, is refused.
      it('updateOffer > given USD on a VND program > then saves the cap, the currency its purchases are paid out in', async () => {
        offerModel.findById.mockReturnValue(
          makeQuery({ _id: offerId, currency: 'VND' }),
        );

        await service.updateOffer(
          offerId,
          {
            upsize_max_cap: 100000,
            upsize_max_cap_currency: 'USD',
            product_type: [],
          },
          HQ_ACCESS,
        );

        expect(persistedSet()).toMatchObject({ upsize_max_cap: 100000 });
        expect(persistedSet()).not.toHaveProperty('upsize_max_cap_currency');
      });

      it('updateOffer > given VND on a VND program > then refuses with USD before any write', async () => {
        offerModel.findById.mockReturnValue(
          makeQuery({ _id: offerId, currency: 'VND' }),
        );

        const failure = await service
          .updateOffer(
            offerId,
            {
              upsize_max_cap: 100000,
              upsize_max_cap_currency: 'VND',
              product_type: [],
            },
            HQ_ACCESS,
          )
          .catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(BadRequestException);
        expect(failure).toMatchObject({
          message:
            "Use USD for this program's upsize Max cap: its purchases are paid out in USD.",
        });
        expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
        expect(categoryIntegrity.withNormalWrite).not.toHaveBeenCalled();
      });

      // Review round 1, finding 1: a 10 USD cap on a THB program would pay
      // out as a 10 THB cap.
      it('updateOffer > given USD on a THB program > then refuses with THB before any write', async () => {
        offerModel.findById.mockReturnValue(
          makeQuery({ _id: offerId, currency: 'THB' }),
        );

        const failure = await service
          .updateOffer(
            offerId,
            {
              upsize_max_cap: 10,
              upsize_max_cap_currency: 'USD',
              product_type: [],
            },
            HQ_ACCESS,
          )
          .catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(BadRequestException);
        expect(failure).toMatchObject({
          message:
            "Use THB for this program's upsize Max cap: its purchases are paid out in THB.",
        });
        expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
        expect(categoryIntegrity.withNormalWrite).not.toHaveBeenCalled();
      });

      // Review round 2, finding L1: nothing is stored, so the program event
      // has no currency change to record and a resync has none to leave stale.
      it('updateOffer > given a save that sends only a matching currency > then writes and records nothing about it', async () => {
        offerModel.findById.mockReturnValue(
          makeQuery({
            _id: offerId,
            brand_id: 'brand-1',
            offer_name: 'Shopee TH - CPS',
            currency: 'THB',
            countries_iso: ['TH'],
            upsize_max_cap: 500,
          }),
        );

        await service.updateOffer(
          offerId,
          { upsize_max_cap_currency: 'thb' },
          HQ_ACCESS,
          { id: 'admin-7', label: 'ops@gogocash.co' },
        );

        const writes = offerModel.findByIdAndUpdate.mock.calls as Array<
          [unknown, { $set?: Record<string, unknown> }]
        >;
        for (const [, update] of writes) {
          expect(update.$set ?? {}).not.toHaveProperty(
            'upsize_max_cap_currency',
          );
        }
        const events = (
          adminActivity.append.mock.calls as Array<
            [{ metadata?: { changes?: Array<{ field: string }> } }]
          >
        ).map(([event]) => event);
        for (const event of events) {
          expect(
            (event.metadata?.changes ?? []).map((change) => change.field),
          ).not.toContain('upsize_max_cap_currency');
        }
      });

      // Review round 5, finding L1: both admin upsize saves send the currency
      // with a positive cap, so a cap without one comes from a page loaded
      // before they did (a tab left open across the deploy). Its help
      // pointed at the partner cap in VND, so 140000 typed from it would pay
      // out as a 140,000 USD cap. Refused with the reload words and a code
      // the error filter passes, before any write.
      it('updateOffer > given a positive cap from a page that sends no currency > then refuses with the reload words and the code before any write', async () => {
        offerModel.findById.mockReturnValue(
          makeQuery({ _id: offerId, currency: 'VND', upsize_max_cap: 500 }),
        );

        const failure = await service
          .updateOffer(
            offerId,
            {
              upsize_max_cap: 140000,
              product_type: [],
            },
            HQ_ACCESS,
          )
          .catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(BadRequestException);
        expect((failure as BadRequestException).getResponse()).toEqual({
          code: ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_REQUIRED_CODE,
          message: ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_REQUIRED_MESSAGE,
        });
        expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
        expect(categoryIntegrity.withNormalWrite).not.toHaveBeenCalled();
      });

      it('updateOffer > given a country team saving a positive cap with no currency > then refuses it the same way', async () => {
        offerModel.findById.mockReturnValue(
          makeQuery({
            _id: offerId,
            currency: 'VND',
            countries_iso: ['VN'],
            upsize_max_cap: 500,
          }),
        );

        const failure = await service
          .updateOffer(
            offerId,
            { upsize_max_cap: 140000, product_type: [] },
            {
              scope: { kind: 'country' as const, countryCodes: ['VN'] },
              countrySet: ['VN'] as const,
            },
          )
          .catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(BadRequestException);
        expect((failure as BadRequestException).getResponse()).toMatchObject({
          code: ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_REQUIRED_CODE,
        });
        expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
      });

      it.each([['TH1'], ['BAHT'], [null]])(
        'updateOffer > given a positive cap and currency %j > then refuses with the currency words before any write',
        async (currency) => {
          offerModel.findById.mockReturnValue(
            makeQuery({ _id: offerId, currency: 'THB' }),
          );

          const failure = await service
            .updateOffer(
              offerId,
              {
                upsize_max_cap: 500,
                upsize_max_cap_currency: currency,
                product_type: [],
              },
              HQ_ACCESS,
            )
            .catch((error: unknown) => error);

          expect(failure).toBeInstanceOf(BadRequestException);
          expect(failure).toMatchObject({
            message: ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_MESSAGE,
          });
          expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
          expect(categoryIntegrity.withNormalWrite).not.toHaveBeenCalled();
        },
      );

      it('updateOffer > given a save that sends no upsize cap or currency > then leaves the currency alone', async () => {
        offerModel.findById.mockReturnValue(
          makeQuery({ _id: offerId, commission_store: 15 }),
        );

        await service.updateOffer(
          offerId,
          {
            commission_store: 3,
            product_type: [],
          },
          HQ_ACCESS,
        );

        expect(persistedSet()).not.toHaveProperty('upsize_max_cap_currency');
      });

      it('updateOffer > given USD on a VND program read as Mongo answers it > then the check sees the currency and saves the cap', async () => {
        offerModel.findById.mockImplementation(
          readAsMongo({
            _id: offerId,
            offer_name: 'Shopee VN - CPS',
            currency: 'VND',
            upsize_max_cap: null,
          }),
        );

        await service.updateOffer(
          offerId,
          {
            upsize_max_cap: 100000,
            upsize_max_cap_currency: 'USD',
            product_type: [],
          },
          HQ_ACCESS,
        );

        expect(persistedSet()).toMatchObject({ upsize_max_cap: 100000 });
      });

      it('updateOffer > given VND on a VND program read as Mongo answers it > then refuses and names USD', async () => {
        offerModel.findById.mockImplementation(
          readAsMongo({
            _id: offerId,
            offer_name: 'Shopee VN - CPS',
            currency: 'VND',
            upsize_max_cap: 500,
          }),
        );

        const failure = await service
          .updateOffer(offerId, { upsize_max_cap_currency: 'VND' }, HQ_ACCESS)
          .catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(BadRequestException);
        expect(failure).toMatchObject({
          message:
            "Use USD for this program's upsize Max cap: its purchases are paid out in USD.",
        });
        expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
      });
    });

    // #697 — a bare Error from the durable media-write path (e.g. R2/plan
    // mismatch, transaction backend) previously reached the admin as Nest's
    // contentless "Internal server error". updateOffer must re-surface the real
    // reason so the inline notice is actionable.
    it('updateOffer > given a bare Error on the media-write path > then it surfaces the real reason, not a contentless 500', async () => {
      categoryIntegrity.withNormalWrite.mockImplementation(() => {
        throw new Error('R2 upload response did not match the journaled plan');
      });

      const failure = await service
        .updateOffer(
          offerId,
          {
            banner: { originalname: 'banner.png' } as Express.Multer.File,
          },
          HQ_ACCESS,
        )
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(InternalServerErrorException);
      expect((failure as InternalServerErrorException).message).toContain(
        'R2 upload response did not match the journaled plan',
      );
    });

    // #697 — typed HttpExceptions already carry an actionable message and a
    // correct status, so they must pass through untouched (not be re-wrapped as
    // a 500).
    it('updateOffer > given a typed HttpException > then it passes through unchanged', async () => {
      categoryIntegrity.withNormalWrite.mockImplementation(() => {
        throw new NotFoundException('Offer not found');
      });

      const failure = await service
        .updateOffer(
          offerId,
          {
            banner: { originalname: 'banner.png' } as Express.Multer.File,
          },
          HQ_ACCESS,
        )
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(NotFoundException);
      expect((failure as NotFoundException).message).toBe('Offer not found');
    });

    it('updateOffer > given a pending_review partner offer edited and enabled in admin > promotes status to approved and backfills offer_name and description', async () => {
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          status: 'pending_review',
          disabled: true,
          // #3112: switching on needs "Partner allows cashback" answered.
          cashback_allowed: true,
          // #3112 S4: and a member rate.
          commission_store: 2.8,
          extra_store: false,
          partner_display_name: 'Makro PRO - CPS',
          partner_description: '<p>Makro PRO partner description</p>',
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));
      topBrandConfigModel.findOne.mockReturnValue(
        makeQuery({ brands: [], brandsDesktop: [], brandsMobile: [] }),
      );
      topBrandConfigModel.findOneAndUpdate.mockReturnValue(makeQuery(null));

      await service.updateOffer(
        offerId,
        {
          offer_name_display: 'Makro PRO',
          disabled: false,
          extra_store: true,
        },
        HQ_ACCESS,
      );

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted.status).toBe('approved');
      expect(persisted.reviewed_at).toBeInstanceOf(Date);
      expect(persisted.offer_name).toBe('Makro PRO');
      expect(persisted.offer_name_display).toBe('Makro PRO');
      expect(persisted.description).toBe(
        '<p>Makro PRO partner description</p>',
      );
    });

    // #3825 (26 Oct 2026): putting an approved, enabled row in Top Brands does not
    // un-hide it. Only a switch-on or an approval does, so the partner's
    // "unavailable" stays until Unhide puts the row back.
    it('updateOffer > given a partner_availability unavailable offer already enabled in admin > then putting it in Top Brands does not restore partner_availability', async () => {
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          status: 'approved',
          partner_availability: 'unavailable',
          disabled: false,
          extra_store: false,
          offer_name: 'Central (TH) - CPS',
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(makeQuery({ _id: offerId }));
      topBrandConfigModel.findOne.mockReturnValue(
        makeQuery({ brands: [], brandsDesktop: [], brandsMobile: [] }),
      );
      topBrandConfigModel.findOneAndUpdate.mockReturnValue(makeQuery(null));

      await service.updateOffer(
        offerId,
        {
          offer_name_display: 'Central',
          disabled: false,
          extra_store: true,
        },
        HQ_ACCESS,
      );

      const persisted = offerModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(persisted).not.toHaveProperty('partner_availability');
      expect(persisted.extra_store).toBe(true);
    });
  });

  describe('createCategory', () => {
    it('blocks a country team from creating a worldwide category', async () => {
      await expect(
        service.createCategory('Fashion', undefined, {
          scope: { kind: 'country', countryCodes: ['TH'] },
          countrySet: ['TH'],
        }),
      ).rejects.toThrow(
        'Country teams cannot change worldwide brand settings.',
      );
      expect(categoryIntegrity.createLegacyCategory).not.toHaveBeenCalled();
    });

    it('createCategory > given a name > then it creates the category and returns the created document', async () => {
      const created = { _id: 'cat-1', name: 'Fashion', image: '' };
      categoryIntegrity.createLegacyCategory.mockResolvedValue(created);

      const result = await service.createCategory(
        'Fashion',
        undefined,
        HQ_ACCESS,
      );

      expect(categoryIntegrity.createLegacyCategory).toHaveBeenCalledWith(
        'Fashion',
      );
      expect(result).toBe(created);
    });

    it('createCategory > given an empty/whitespace name > then it rejects with 400 "name is required"', async () => {
      await expect(
        service.createCategory('   ', undefined, HQ_ACCESS),
      ).rejects.toMatchObject({
        status: 400,
        message: 'name is required',
      });
      expect(categoryIntegrity.createLegacyCategory).not.toHaveBeenCalled();
    });

    it('createCategory > given a Mongo duplicate-key error (unique name index) > then it rejects with a clear 400', async () => {
      categoryIntegrity.createLegacyCategory.mockRejectedValue(
        new ConflictException('A category named "Fashion" already exists'),
      );

      await expect(
        service.createCategory('Fashion', undefined, HQ_ACCESS),
      ).rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining('already exists'),
      });
    });

    it('createCategory > given a non-duplicate database error > then it rethrows untouched (no silent 400)', async () => {
      const dbError = new Error('connection reset');
      categoryIntegrity.createLegacyCategory.mockRejectedValue(dbError);

      await expect(
        service.createCategory('Fashion', undefined, HQ_ACCESS),
      ).rejects.toBe(dbError);
    });
  });

  describe('updateCategory', () => {
    const categoryId = new Types.ObjectId().toHexString();

    it('blocks a country team from changing a worldwide category', async () => {
      await expect(
        service.updateCategory(
          categoryId,
          { name: 'Travel' },
          {
            scope: { kind: 'country', countryCodes: ['TH'] },
            countrySet: ['TH'],
          },
        ),
      ).rejects.toThrow(
        'Country teams cannot change worldwide brand settings.',
      );
      expect(categoryIntegrity.withNormalWrite).not.toHaveBeenCalled();
    });

    it('updateCategory > before activation > preserves the standalone legacy media update', async () => {
      categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
        legacy(),
      );
      categoryModel.findById.mockReturnValue(
        makeQuery({ _id: categoryId, name: 'Travel', image: 'old-image' }),
      );
      storedMediaService.replace.mockResolvedValue('legacy-new-image');
      categoryModel.findByIdAndUpdate.mockReturnValue(
        makeQuery({ _id: categoryId, image: 'legacy-new-image' }),
      );

      await service.updateCategory(
        categoryId,
        {
          image: { originalname: 'image.png' } as Express.Multer.File,
        },
        HQ_ACCESS,
      );

      expect(storedMediaService.replace).toHaveBeenCalledWith(
        expect.objectContaining({ originalname: 'image.png' }),
        MEDIA_FOLDER.CATEGORIES,
        'old-image',
      );
      expect(policyMediaWrite.execute).not.toHaveBeenCalled();
      expect(categoryIntegrity.withIntegrityMutation).not.toHaveBeenCalled();
      expect(categoryModel.findByIdAndUpdate.mock.calls[0][2]).toEqual({
        returnDocument: 'after',
      });
    });

    it('updateCategory > before activation duplicate rename > preserves the established clear 400 response', async () => {
      categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
        legacy(),
      );
      categoryModel.findById.mockReturnValue(
        makeQuery({ _id: categoryId, name: 'Travel' }),
      );
      const duplicate = makeQuery(null);
      duplicate.exec.mockRejectedValue(
        Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
      );
      categoryModel.findByIdAndUpdate.mockReturnValue(duplicate);

      await expect(
        service.updateCategory(categoryId, { name: 'Taken' }, HQ_ACCESS),
      ).rejects.toMatchObject({
        status: 400,
        message: 'A category named "Taken" already exists.',
      });
    });

    // A raw `Error` reaches the sanitised filter as a 500, which told admins
    // the server broke when the category was simply gone or edited meanwhile.
    it('updateCategory > before activation, given an unknown id > then it rejects with 404', async () => {
      categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
        legacy(),
      );
      categoryModel.findById.mockReturnValue(makeQuery(null));

      await expect(
        service.updateCategory(categoryId, { name: 'Travel' }, HQ_ACCESS),
      ).rejects.toMatchObject({ status: 404, message: 'Category not found' });
      expect(categoryModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('updateCategory > given an unknown id > then it rejects with 404', async () => {
      categoryModel.findById.mockReturnValue(makeQuery(null));

      await expect(
        service.updateCategory(categoryId, { name: 'Travel' }, HQ_ACCESS),
      ).rejects.toMatchObject({ status: 404, message: 'Category not found' });
      expect(
        categoryIntegrity.updateLegacyCategoryMetadata,
      ).not.toHaveBeenCalled();
    });

    it('updateCategory > given the category was archived before the media commit > then it rejects with 404', async () => {
      categoryModel.findById.mockReturnValue(
        makeQuery({ _id: categoryId, name: 'Travel', image: 'old.png' }),
      );
      categoryModel.findOne.mockReturnValue(makeQuery(null));
      storedMediaService.upload.mockResolvedValue('new.png');

      await expect(
        service.updateCategory(
          categoryId,
          {
            image: { originalname: 'new.png' } as Express.Multer.File,
          },
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({
        status: 404,
        message: 'Category not found or inactive',
      });
      expect(categoryModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('updateCategory > given a concurrent edit bumped the revision > then it rejects with 409', async () => {
      categoryModel.findById.mockReturnValue(
        makeQuery({ _id: categoryId, name: 'Travel', image: 'old.png' }),
      );
      categoryModel.findOneAndUpdate.mockReturnValue(makeQuery(null));
      storedMediaService.upload.mockResolvedValue('new.png');

      await expect(
        service.updateCategory(
          categoryId,
          {
            image: { originalname: 'new.png' } as Express.Multer.File,
          },
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({
        status: 409,
        message: 'Category changed; refresh and try again.',
      });
    });

    it('updateCategory > given a name > then it persists the rename', async () => {
      categoryModel.findById.mockReturnValue(
        makeQuery({ _id: categoryId, name: 'Old name', image: 'old.png' }),
      );
      await service.updateCategory(categoryId, { name: 'New name' }, HQ_ACCESS);

      expect(
        categoryIntegrity.updateLegacyCategoryMetadata,
      ).toHaveBeenCalledWith(categoryId, { name: 'New name' });
    });

    it('updateCategory > given an image-only payload > then the update carries no name key (existing name untouched)', async () => {
      categoryModel.findById.mockReturnValue(
        makeQuery({ _id: categoryId, name: 'Keep me', image: 'old.png' }),
      );
      storedMediaService.upload.mockResolvedValue(
        'https://storage.googleapis.com/gogocash-catalog-staging/categories/new.png',
      );

      await service.updateCategory(
        categoryId,
        {
          image: { originalname: 'new.png' } as Express.Multer.File,
        },
        HQ_ACCESS,
      );

      expect(categoryModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ _id: new Types.ObjectId(categoryId) }),
        expect.objectContaining({
          $set: expect.objectContaining({
            image:
              'https://storage.googleapis.com/gogocash-catalog-staging/categories/new.png',
          }),
        }),
        expect.objectContaining({ session: { id: 'integrity-session' } }),
      );
      expect(
        categoryModel.findOneAndUpdate.mock.calls[0][1].$set,
      ).not.toHaveProperty('name');
    });

    it('updateCategory > given a banner upload > then it durably persists and journals the replaced banner', async () => {
      categoryModel.findById.mockReturnValue(
        makeQuery({
          _id: categoryId,
          name: 'Keep me',
          image: 'icon.png',
          banner: 'old-wide.png',
        }),
      );
      storedMediaService.upload.mockResolvedValue(
        'https://storage.googleapis.com/gogocash-catalog-staging/categories/new-wide.png',
      );
      const banner = {
        originalname: 'new-wide.png',
      } as Express.Multer.File;

      await service.updateCategory(categoryId, { banner }, HQ_ACCESS);

      expect(storedMediaService.upload).toHaveBeenCalledWith(
        banner,
        MEDIA_FOLDER.CATEGORIES,
      );
      expect(categoryModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ _id: new Types.ObjectId(categoryId) }),
        expect.objectContaining({
          $set: expect.objectContaining({
            banner:
              'https://storage.googleapis.com/gogocash-catalog-staging/categories/new-wide.png',
          }),
        }),
        expect.objectContaining({ session: { id: 'integrity-session' } }),
      );
    });

    it('updateCategory > rename plus media > commits the rename inside the durable media transaction', async () => {
      const session = { id: 'integrity-session' };
      categoryModel.findById.mockReturnValue(
        makeQuery({
          _id: categoryId,
          name: 'Old name',
          image: 'old.png',
          revision: 3,
        }),
      );
      storedMediaService.upload.mockResolvedValue('new.png');
      categoryIntegrity.reserveLegacyCategoryRenameInSession.mockResolvedValue({
        name: 'New name',
        name_normalized: 'new name',
      });

      await service.updateCategory(
        categoryId,
        {
          name: 'New name',
          image: { originalname: 'new.png' } as Express.Multer.File,
        },
        HQ_ACCESS,
      );

      expect(
        categoryIntegrity.updateLegacyCategoryMetadata,
      ).not.toHaveBeenCalled();
      expect(
        categoryIntegrity.reserveLegacyCategoryRenameInSession,
      ).toHaveBeenCalledWith(categoryId, 'New name', session);
      expect(categoryModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(categoryModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ _id: new Types.ObjectId(categoryId) }),
        expect.objectContaining({
          $set: expect.objectContaining({
            name: 'New name',
            name_normalized: 'new name',
            image: 'new.png',
          }),
          $inc: { revision: 1 },
        }),
        expect.objectContaining({ session }),
      );
    });

    it('updateCategory > rename plus failed upload > leaves the rename unapplied', async () => {
      categoryModel.findById.mockReturnValue(
        makeQuery({ _id: categoryId, name: 'Old name', image: 'old.png' }),
      );
      storedMediaService.upload.mockRejectedValue(new Error('upload failed'));

      await expect(
        service.updateCategory(
          categoryId,
          {
            name: 'New name',
            image: { originalname: 'new.png' } as Express.Multer.File,
          },
          HQ_ACCESS,
        ),
      ).rejects.toThrow('upload failed');

      expect(
        categoryIntegrity.updateLegacyCategoryMetadata,
      ).not.toHaveBeenCalled();
      expect(
        categoryIntegrity.reserveLegacyCategoryRenameInSession,
      ).not.toHaveBeenCalled();
    });

    it('updateCategory > committed replacement still has cleanup debt > returns the cleanup request key explicitly', async () => {
      categoryModel.findById.mockReturnValue(
        makeQuery({
          _id: categoryId,
          name: 'Keep me',
          image: 'old.png',
        }),
      );
      categoryModel.findOneAndUpdate.mockReturnValue(
        makeQuery({
          _id: categoryId,
          name: 'Keep me',
          image: 'new.png',
          revision: 2,
        }),
      );
      policyMediaCleanup.processRequest.mockResolvedValueOnce({
        deleted: 0,
        pending: 1,
      });

      await expect(
        service.updateCategory(
          categoryId,
          {
            image: { originalname: 'new.png' } as Express.Multer.File,
          },
          HQ_ACCESS,
        ),
      ).resolves.toEqual(
        expect.objectContaining({
          _id: categoryId,
          media_cleanup_pending: true,
          media_cleanup_request_key: expect.stringMatching(/^category-media:/),
        }),
      );
    });

    it('updateCategory > cleanup processing is unavailable after commit > returns a deterministic 503 with the retry key', async () => {
      categoryModel.findById.mockReturnValue(
        makeQuery({ _id: categoryId, name: 'Keep me', image: 'old.png' }),
      );
      policyMediaCleanup.processRequest.mockRejectedValueOnce(
        new Error('cleanup worker unavailable'),
      );

      await expect(
        service.updateCategory(
          categoryId,
          {
            image: { originalname: 'new.png' } as Express.Multer.File,
          },
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({
        status: 503,
        response: expect.objectContaining({
          code: 'CATEGORY_MEDIA_CLEANUP_PENDING',
          request_key: expect.stringMatching(/^category-media:/),
        }),
      });
    });

    it('updateCategory > second upload fails > delegates recovery to the durable media command', async () => {
      categoryModel.findById.mockReturnValue(
        makeQuery({ _id: categoryId, name: 'Keep me' }),
      );
      storedMediaService.upload
        .mockResolvedValueOnce('new-icon')
        .mockRejectedValueOnce(new Error('banner upload failed'));

      await expect(
        service.updateCategory(
          categoryId,
          {
            image: {} as Express.Multer.File,
            banner: {} as Express.Multer.File,
          },
          HQ_ACCESS,
        ),
      ).rejects.toThrow('banner upload failed');
      expect(storedMediaService.deleteStored).not.toHaveBeenCalled();
      expect(policyMediaWrite.execute).toHaveBeenCalledTimes(1);
      expect(
        categoryIntegrity.updateLegacyCategoryMetadata,
      ).not.toHaveBeenCalled();
    });

    it('updateCategory > integrity fence rejects > leaves recovery to the durable media command', async () => {
      categoryModel.findById.mockReturnValue(
        makeQuery({ _id: categoryId, name: 'Keep me' }),
      );
      storedMediaService.upload
        .mockResolvedValueOnce('new-icon')
        .mockResolvedValueOnce('new-banner');
      categoryIntegrity.withIntegrityMutation.mockRejectedValueOnce(
        new ConflictException('Category changed; refresh and try again.'),
      );

      await expect(
        service.updateCategory(
          categoryId,
          {
            image: {} as Express.Multer.File,
            banner: {} as Express.Multer.File,
          },
          HQ_ACCESS,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(storedMediaService.deleteStored).not.toHaveBeenCalled();
    });

    it('updateCategory > commit is applied before the transaction wrapper throws > retains the referenced fresh uploads', async () => {
      const freshIcon = 'https://media.example/fresh-category-icon.png';
      const freshBanner = 'https://media.example/fresh-category-banner.png';
      const oldCategory = {
        _id: categoryId,
        name: 'Keep me',
        image: 'old-icon',
        banner: 'old-banner',
      };
      const authoritativeRead = makeQuery({
        ...oldCategory,
        image: freshIcon,
        banner: freshBanner,
      });
      categoryModel.findById
        .mockReturnValueOnce(makeQuery(oldCategory))
        .mockReturnValueOnce(authoritativeRead);
      storedMediaService.upload
        .mockResolvedValueOnce(freshIcon)
        .mockResolvedValueOnce(freshBanner);
      categoryIntegrity.withIntegrityMutation.mockImplementationOnce(
        async (writer) => {
          await writer({ id: 'ambiguous-commit-session' });
          throw Object.assign(new Error('commit result is unknown'), {
            errorLabels: ['UnknownTransactionCommitResult'],
          });
        },
      );

      await expect(
        service.updateCategory(
          categoryId,
          {
            image: {} as Express.Multer.File,
            banner: {} as Express.Multer.File,
          },
          HQ_ACCESS,
        ),
      ).rejects.toThrow('commit result is unknown');

      expect(categoryModel.findById).toHaveBeenCalledTimes(1);
      expect(authoritativeRead.read).not.toHaveBeenCalled();
      expect(storedMediaService.deleteStored).not.toHaveBeenCalledWith(
        freshIcon,
      );
      expect(storedMediaService.deleteStored).not.toHaveBeenCalledWith(
        freshBanner,
      );
      expect(policyMediaCleanup.journalUncertainUploads).not.toHaveBeenCalled();
    });

    it('updateCategory > commit outcome is unknown > leaves the pre-Put command as the recovery journal', async () => {
      const freshIcon = 'https://media.example/fresh-category-pending.png';
      const oldCategory = {
        _id: categoryId,
        name: 'Keep me',
        image: 'old-icon',
      };
      categoryModel.findById
        .mockReturnValueOnce(makeQuery(oldCategory))
        .mockReturnValueOnce(makeQuery(oldCategory));
      storedMediaService.upload.mockResolvedValueOnce(freshIcon);
      categoryIntegrity.withIntegrityMutation.mockRejectedValueOnce(
        Object.assign(new Error('commit result is unknown'), {
          errorLabels: ['UnknownTransactionCommitResult'],
        }),
      );

      await expect(
        service.updateCategory(
          categoryId,
          {
            image: {} as Express.Multer.File,
          },
          HQ_ACCESS,
        ),
      ).rejects.toThrow('commit result is unknown');

      expect(storedMediaService.deleteStored).not.toHaveBeenCalledWith(
        freshIcon,
      );
      expect(policyMediaCleanup.journalUncertainUploads).not.toHaveBeenCalled();
    });

    it('updateCategory > the authoritative post-error read is unavailable > retains fresh media for reconciliation', async () => {
      const freshIcon = 'https://media.example/fresh-category-uncertain.png';
      const failedRead = makeQuery(null);
      failedRead.lean.mockRejectedValueOnce(new Error('primary unavailable'));
      categoryModel.findById
        .mockReturnValueOnce(
          makeQuery({
            _id: categoryId,
            name: 'Keep me',
            image: 'old-icon',
          }),
        )
        .mockReturnValueOnce(failedRead);
      storedMediaService.upload.mockResolvedValueOnce(freshIcon);
      categoryIntegrity.withIntegrityMutation.mockRejectedValueOnce(
        new ConflictException('Category changed; refresh and try again.'),
      );

      await expect(
        service.updateCategory(
          categoryId,
          {
            image: {} as Express.Multer.File,
          },
          HQ_ACCESS,
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(storedMediaService.deleteStored).not.toHaveBeenCalledWith(
        freshIcon,
      );
      expect(policyMediaCleanup.journalUncertainUploads).not.toHaveBeenCalled();
    });

    it('updateCategory > given a banner upload > then it replaces and persists the category banner', async () => {
      categoryModel.findById.mockReturnValue(
        makeQuery({
          _id: categoryId,
          name: 'Keep me',
          image: 'icon.png',
          banner: 'old-wide.png',
        }),
      );
      categoryModel.findOne.mockReturnValue(
        makeQuery({
          _id: categoryId,
          name: 'Keep me',
          image: 'icon.png',
          banner: 'old-wide.png',
          lifecycle_status: 'active',
          revision: 1,
        }),
      );
      storedMediaService.upload.mockResolvedValue(
        'https://storage.googleapis.com/gogocash-catalog-staging/categories/new-wide.png',
      );
      const banner = {
        originalname: 'new-wide.png',
      } as Express.Multer.File;

      await service.updateCategory(categoryId, { banner }, HQ_ACCESS);

      expect(storedMediaService.upload).toHaveBeenCalledWith(
        banner,
        MEDIA_FOLDER.CATEGORIES,
      );
      expect(storedMediaService.replace).not.toHaveBeenCalled();
      expect(policyMediaWrite.execute).toHaveBeenCalledWith(
        expect.objectContaining({
          ownerType: 'category',
          operation: 'category-update',
          uploads: [expect.objectContaining({ role: 'banner', file: banner })],
        }),
      );
      expect(categoryModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ _id: new Types.ObjectId(categoryId) }),
        expect.objectContaining({
          $set: expect.objectContaining({
            banner:
              'https://storage.googleapis.com/gogocash-catalog-staging/categories/new-wide.png',
          }),
          $inc: { revision: 1 },
        }),
        expect.objectContaining({ session: { id: 'integrity-session' } }),
      );
      // #6402 Part 28: the journal is written with the commit's token, bridged
      // from the run's session.
      expect(policyMediaCleanup.journalLegacyReplacements).toHaveBeenCalledWith(
        expect.objectContaining({
          owner_type: 'category',
          reason: 'legacy-category-replaced',
          references: ['old-wide.png'],
        }),
        tokenOf({ id: 'integrity-session' }),
      );
    });

    it('updateCategory > given a rename that hits the unique name index > then it rejects with a clear 400', async () => {
      categoryModel.findById.mockReturnValue(
        makeQuery({ _id: categoryId, name: 'Old name', image: '' }),
      );
      categoryIntegrity.updateLegacyCategoryMetadata.mockRejectedValue(
        new ConflictException('A category named "Taken" already exists'),
      );
      await expect(
        service.updateCategory(categoryId, { name: 'Taken' }, HQ_ACCESS),
      ).rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining('already exists'),
      });
    });
  });

  describe('updateBannerHome', () => {
    // `updateBannerHome` awaits the live country registry, so it now reports a
    // rejected promise rather than throwing synchronously.
    it('updateBannerHome > given market TW > then 400 and writes nothing', async () => {
      await expect(
        service.updateBannerHome(
          {
            link_1: '/slot-1',
            link_2: '',
            link_3: '',
            link_4: '',
            link_5: '',
          } as never,
          {
            scope: { kind: 'hq' },
            countrySet: 'all',
          },
          'TW',
        ),
      ).rejects.toThrow(/market must be TH or a registered country/);
      expect(bannerModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('blocks a country team from changing worldwide home banners', async () => {
      await expect(
        service.updateBannerHome(
          {
            link_1: '/slot-1',
            link_2: '',
            link_3: '',
            link_4: '',
            link_5: '',
          } as never,
          {
            scope: { kind: 'country', countryCodes: ['TH'] },
            countrySet: ['TH'],
          },
        ),
      ).rejects.toThrow(
        'Country teams cannot change worldwide brand settings.',
      );
    });

    it('updateBannerHome > given no existing banner doc > then it upserts with new slot controls and does not delete files', async () => {
      bannerModel.findOne.mockReturnValue(makeQuery(null));
      bannerModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: 'banner-doc' }),
      );

      await service.updateBannerHome(
        {
          link_1: '/slot-1',
          link_2: '',
          link_3: '',
          link_4: '',
          link_5: '',
          image_1: null,
          image_2: null,
          image_3: null,
          image_4: null,
          image_5: null,
          enabled_1: true,
          enabled_2: false,
          start_date_1: '2026-06-01',
          end_date_1: '2026-06-30',
          start_date_2: '2026-07-01',
          end_date_2: '2026-07-31',
        } as never,
        HQ_ACCESS,
      );

      const [, update] = bannerModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set).toEqual(
        expect.objectContaining({
          link_1: '/slot-1',
          link_2: '',
          link_3: '',
          link_4: '',
          link_5: '',
          enabled_1: true,
          enabled_2: false,
          start_date_1: '2026-06-01',
          end_date_1: '2026-06-30',
          start_date_2: '2026-07-01',
          end_date_2: '2026-07-31',
        }),
      );
      expect(update.$set.image_1).toBeUndefined();
      expect(storedMediaService.deleteStored).not.toHaveBeenCalled();
      expect(bannerModel.findOneAndUpdate).toHaveBeenCalledWith(
        { market: { $exists: false } },
        expect.any(Object),
        { upsert: true, returnDocument: 'after' },
      );
    });

    /*
     * #1412 follow-up — the destination discriminator was validated by the DTO
     * and declared on the schema, but `updateBanner` never put it in `$set`, so
     * an admin who chose an in-app destination found the slot back on "paste a
     * link" the next time they opened it.
     */
    it('updateBannerHome > given an in-app destination > then link_kind is persisted', async () => {
      bannerModel.findOne.mockReturnValue(makeQuery(null));
      bannerModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: 'banner-doc' }),
      );

      await service.updateBannerHome(
        {
          link_5: 'shop:6512ab34cd56ef7890123456',
          link_kind_5: 'app',
          image_1: null,
          image_2: null,
          image_3: null,
          image_4: null,
          image_5: null,
        } as never,
        HQ_ACCESS,
      );

      const [, update] = bannerModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set.link_5).toBe('shop:6512ab34cd56ef7890123456');
      expect(update.$set.link_kind_5).toBe('app');
    });

    it('updateBannerHome > given no link_kind sent > then a slot defaults to external', async () => {
      bannerModel.findOne.mockReturnValue(makeQuery(null));
      bannerModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: 'banner-doc' }),
      );

      await service.updateBannerHome(
        {
          link_1: 'https://example.com/promo',
          image_1: null,
          image_2: null,
          image_3: null,
          image_4: null,
          image_5: null,
        } as never,
        HQ_ACCESS,
      );

      const [, update] = bannerModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set.link_kind_1).toBe('external');
    });

    it('updateBannerHome > given a stored app slot repointed at a URL > then the stale app kind is dropped', async () => {
      // Without this guard the slot would keep `app` while `link_1` held a
      // pasted URL, and the customer app would try to route to a URL.
      bannerModel.findOne.mockReturnValue(
        makeQuery({
          _id: 'banner-doc',
          link_1: 'quest',
          link_kind_1: 'app',
        }),
      );
      bannerModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: 'banner-doc' }),
      );

      await service.updateBannerHome(
        {
          link_1: 'https://example.com/promo',
          image_1: null,
          image_2: null,
          image_3: null,
          image_4: null,
          image_5: null,
        } as never,
        HQ_ACCESS,
      );

      const [, update] = bannerModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set.link_1).toBe('https://example.com/promo');
      expect(update.$set.link_kind_1).toBe('external');
    });

    it('updateBannerHome > given an untouched app slot > then its kind survives a partial update', async () => {
      bannerModel.findOne.mockReturnValue(
        makeQuery({
          _id: 'banner-doc',
          link_2: 'shop:6512ab34cd56ef7890123456',
          link_kind_2: 'app',
        }),
      );
      bannerModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: 'banner-doc' }),
      );

      await service.updateBannerHome(
        {
          link_1: '/slot-1',
          image_1: null,
          image_2: null,
          image_3: null,
          image_4: null,
          image_5: null,
        } as never,
        HQ_ACCESS,
      );

      const [, update] = bannerModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set.link_2).toBe('shop:6512ab34cd56ef7890123456');
      expect(update.$set.link_kind_2).toBe('app');
    });

    it('updateBannerHome > given legacy start_date/end_date on existing doc > then those values are preserved in the upsert payload', async () => {
      bannerModel.findOne.mockReturnValue(
        makeQuery({
          _id: 'banner-doc',
          start_date: '2025-01-01',
          end_date: '2025-12-31',
          start_date_2: '2025-02-01',
          enabled_2: false,
          image_1: 'old-image-id',
        }),
      );
      bannerModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: 'banner-doc' }),
      );

      await service.updateBannerHome(
        {
          link_1: '/updated-slot-1',
          link_2: '/updated-slot-2',
          image_1: null,
          image_2: null,
          image_3: null,
          image_4: null,
          image_5: null,
        } as never,
        HQ_ACCESS,
      );

      const [, update] = bannerModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set).toMatchObject({
        start_date: '2025-01-01',
        end_date: '2025-12-31',
        start_date_2: '2025-02-01',
        enabled_2: false,
        image_1: 'old-image-id',
      });
      expect(update.$set.enabled_1).toBeUndefined();
      expect(update.$set.link_1).toBe('/updated-slot-1');
      expect(update.$set.link_2).toBe('/updated-slot-2');
    });

    it('updateBannerHome > given a partial slot update > then omitted links are preserved', async () => {
      bannerModel.findOne.mockReturnValue(
        makeQuery({
          _id: 'banner-doc',
          image_1: 'old-image-1',
          link_1: '/old-slot-1',
          link_2: '/old-slot-2',
          link_3: '/old-slot-3',
          link_4: '/old-slot-4',
          link_5: '/old-slot-5',
        }),
      );
      bannerModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: 'banner-doc' }),
      );

      await service.updateBannerHome(
        {
          link_1: '/new-slot-1',
          link_2: null,
          link_3: null,
          link_4: null,
          link_5: null,
          image_1: null,
          image_2: null,
          image_3: null,
          image_4: null,
          image_5: null,
        } as never,
        HQ_ACCESS,
      );

      const [, update] = bannerModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set).toEqual(
        expect.objectContaining({
          link_1: '/new-slot-1',
          link_2: '/old-slot-2',
          link_3: '/old-slot-3',
          link_4: '/old-slot-4',
          link_5: '/old-slot-5',
        }),
      );
    });

    it('updateBannerHome > given an explicit blank slot link > then that link can be cleared', async () => {
      bannerModel.findOne.mockReturnValue(
        makeQuery({
          _id: 'banner-doc',
          link_1: '/old-slot-1',
        }),
      );
      bannerModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: 'banner-doc' }),
      );

      await service.updateBannerHome(
        {
          link_1: '',
          image_1: null,
          image_2: null,
          image_3: null,
          image_4: null,
          image_5: null,
        } as never,
        HQ_ACCESS,
      );

      const [, update] = bannerModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set.link_1).toBe('');
    });

    it('updateBannerHome > given clear_image for a slot > then removes the stored image id', async () => {
      bannerModel.findOne.mockReturnValue(
        makeQuery({
          _id: 'banner-doc',
          image_2: 'drive-file-2',
          link_2: '/promo',
        }),
      );
      bannerModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: 'banner-doc' }),
      );

      await service.updateBannerHome(
        {
          clear_image_2: true,
          link_2: '',
          enabled_2: false,
          image_1: null,
          image_2: null,
          image_3: null,
          image_4: null,
          image_5: null,
        } as never,
        HQ_ACCESS,
      );

      expect(storedMediaService.deleteStored).toHaveBeenCalledWith(
        'drive-file-2',
      );
      const [, update] = bannerModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set.image_2).toBeNull();
      expect(update.$set.link_2).toBe('');
    });

    it('updateBannerHome > given a new image upload > then stores the GCS public URL and deletes legacy Drive file', async () => {
      bannerModel.findOne.mockReturnValue(
        makeQuery({
          _id: 'banner-doc',
          image_1: 'legacy-drive-id',
        }),
      );
      bannerModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: 'banner-doc' }),
      );

      await service.updateBannerHome(
        {
          image_1: {
            originalname: 'hero.png',
            mimetype: 'image/png',
            buffer: Buffer.from('png'),
          },
          image_2: null,
          image_3: null,
          image_4: null,
          image_5: null,
        } as never,
        HQ_ACCESS,
      );

      expect(storedMediaService.replace).toHaveBeenCalledWith(
        expect.objectContaining({ originalname: 'hero.png' }),
        'banner-home',
        'legacy-drive-id',
      );
      const [, update] = bannerModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set.image_1).toBe(
        'https://storage.googleapis.com/gogocash-catalog-staging/banner-home/new.png',
      );
    });

    it('updateBannerHome > given clear_image for a GCS URL > then deletes from GCS', async () => {
      bannerModel.findOne.mockReturnValue(
        makeQuery({
          _id: 'banner-doc',
          image_3:
            'https://storage.googleapis.com/gogocash-catalog-staging/banner-home/old.png',
        }),
      );
      bannerModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: 'banner-doc' }),
      );

      await service.updateBannerHome(
        {
          clear_image_3: true,
          image_1: null,
          image_2: null,
          image_3: null,
          image_4: null,
          image_5: null,
        } as never,
        HQ_ACCESS,
      );

      expect(storedMediaService.deleteStored).toHaveBeenCalledWith(
        'https://storage.googleapis.com/gogocash-catalog-staging/banner-home/old.png',
      );
      const [, update] = bannerModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set.image_3).toBeNull();
    });
  });

  describe('specific page banners', () => {
    it('updateSpecificPageBanner > given a valid target > then reads and upserts only that target with slots 1-3', async () => {
      specificPageBannerModel.findOne.mockReturnValue(makeQuery(null));
      specificPageBannerModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ _id: 'all-shops-banner-doc' }),
      );
      storedMediaService.upload.mockResolvedValueOnce(
        'https://media.gogocash.co/banner-specific-page/shops.png',
      );

      await service.updateSpecificPageBanner(
        'all-shops',
        {
          image_1: {
            originalname: 'shops.png',
            mimetype: 'image/png',
            buffer: Buffer.from('png'),
          },
          image_4: {
            originalname: 'hidden.png',
            mimetype: 'image/png',
            buffer: Buffer.from('png'),
          },
          link_1: '/shops/promo',
          link_4: '/must-not-persist',
        } as never,
        HQ_ACCESS,
      );

      expect(storedMediaService.upload).toHaveBeenCalledWith(
        expect.objectContaining({ originalname: 'shops.png' }),
        'banner-specific-page',
      );
      expect(storedMediaService.replace).not.toHaveBeenCalled();
      expect(specificPageBannerModel.findOne).toHaveBeenCalledWith({
        target: 'all-shops',
        market: 'TH',
      });
      expect(specificPageBannerModel.findOneAndUpdate).toHaveBeenCalledWith(
        { target: 'all-shops', market: { $exists: false } },
        expect.objectContaining({
          $set: expect.objectContaining({
            target: 'all-shops',
            link_1: '/shops/promo',
          }),
        }),
        { upsert: true, returnDocument: 'after' },
      );
      const [, update] = specificPageBannerModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set.image_4).toBeUndefined();
      expect(update.$set.link_4).toBeUndefined();
      expect(bannerModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(allBrandBannerModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('updateSpecificPageBanner > after a successful Mongo write > deletes the replaced old image', async () => {
      specificPageBannerModel.findOne.mockImplementation(
        (filter: { market?: unknown; _id?: unknown }) => {
          if (filter?.market === 'TH') return makeQuery(null);
          return makeQuery({
            _id: 'all-shops-untagged',
            target: 'all-shops',
            image_1: 'old-shops.png',
          });
        },
      );
      specificPageBannerModel.findOneAndUpdate.mockReturnValue(makeQuery({}));
      storedMediaService.upload.mockResolvedValueOnce('new-shops.png');

      await service.updateSpecificPageBanner(
        'all-shops',
        {
          image_1: {
            originalname: 'shops.png',
            mimetype: 'image/png',
            buffer: Buffer.from('png'),
          } as Express.Multer.File,
        },
        HQ_ACCESS,
      );

      expect(storedMediaService.deleteStored).toHaveBeenCalledWith(
        'old-shops.png',
      );
      expect(storedMediaService.deleteStored).not.toHaveBeenCalledWith(
        'new-shops.png',
      );
    });

    it('updateSpecificPageBanner > when first creating keyed all-brands storage > preserves fallback media for rollback', async () => {
      const legacyUrl =
        'https://media.gogocash.co/banner-specific-page/legacy-all-brands.png';
      specificPageBannerModel.findOne.mockReturnValue(makeQuery(null));
      allBrandBannerModel.findOne.mockReturnValue(
        makeQuery({ image_1: legacyUrl }),
      );
      specificPageBannerModel.findOneAndUpdate.mockReturnValue(makeQuery({}));
      storedMediaService.upload.mockResolvedValueOnce('new-all-brands.png');

      await service.updateSpecificPageBanner(
        'all-brands',
        {
          image_1: {
            originalname: 'brands.png',
            mimetype: 'image/png',
            buffer: Buffer.from('png'),
          } as Express.Multer.File,
        },
        HQ_ACCESS,
      );

      expect(storedMediaService.deleteStored).not.toHaveBeenCalledWith(
        legacyUrl,
      );
      expect(storedMediaService.deleteStored).not.toHaveBeenCalledWith(
        'new-all-brands.png',
      );
      expect(specificPageBannerModel.findOneAndUpdate).toHaveBeenCalledWith(
        { target: 'all-brands', market: { $exists: false } },
        expect.objectContaining({
          $set: expect.objectContaining({ image_1: 'new-all-brands.png' }),
        }),
        { upsert: true, returnDocument: 'after' },
      );
    });

    it('updateSpecificPageBanner > when Mongo persistence fails > rolls back the new upload and preserves the old image', async () => {
      specificPageBannerModel.findOne.mockImplementation(
        (filter: { market?: unknown; _id?: unknown }) => {
          if (filter?.market === 'TH') return makeQuery(null);
          return makeQuery({
            _id: 'all-shops-untagged',
            target: 'all-shops',
            image_1: 'old-shops.png',
          });
        },
      );
      const failedWrite = makeQuery(null);
      failedWrite.exec.mockRejectedValue(new Error('mongo unavailable'));
      specificPageBannerModel.findOneAndUpdate.mockReturnValue(failedWrite);
      storedMediaService.upload.mockResolvedValueOnce('new-shops.png');

      await expect(
        service.updateSpecificPageBanner(
          'all-shops',
          {
            image_1: {
              originalname: 'shops.png',
              mimetype: 'image/png',
              buffer: Buffer.from('png'),
            } as Express.Multer.File,
          },
          HQ_ACCESS,
        ),
      ).rejects.toThrow('mongo unavailable');

      expect(storedMediaService.deleteStored).toHaveBeenCalledWith(
        'new-shops.png',
      );
      expect(storedMediaService.deleteStored).not.toHaveBeenCalledWith(
        'old-shops.png',
      );
    });

    it('updateSpecificPageBanner > given an unknown target > then rejects before querying Mongo', async () => {
      await expect(
        service.updateSpecificPageBanner('homepage', {} as never, HQ_ACCESS),
      ).rejects.toThrow('Unknown specific page banner target');

      expect(specificPageBannerModel.findOne).not.toHaveBeenCalled();
    });

    it('getSpecificPageBanner > given all-brands exists in keyed storage > then new storage wins', async () => {
      const banner = { target: 'all-brands', image_1: 'new.png' };
      specificPageBannerModel.findOne.mockImplementation(
        (filter: { market?: unknown }) =>
          makeQuery(filter?.market === 'TH' ? banner : null),
      );

      await expect(
        service.getSpecificPageBanner('all-brands'),
      ).resolves.toEqual(banner);

      expect(specificPageBannerModel.findOne).toHaveBeenCalledWith({
        target: 'all-brands',
        market: 'TH',
      });
      expect(allBrandBannerModel.findOne).not.toHaveBeenCalled();
    });

    it('getSpecificPageBanner > given country VN and no VN doc > then returns null not the TH banner', async () => {
      specificPageBannerModel.findOne.mockImplementation(
        (filter: { market?: unknown }) =>
          makeQuery(filter?.market === 'VN' ? null : { image_1: 'th.png' }),
      );

      await expect(
        service.getSpecificPageBanner('all-shops', 'VN'),
      ).resolves.toBeNull();
      expect(specificPageBannerModel.findOne).toHaveBeenCalledWith({
        target: 'all-shops',
        market: 'VN',
      });
    });

    it('updateSpecificPageBanner > given market VN > then upserts {target,market}:VN and does not touch TH', async () => {
      specificPageBannerModel.findOne.mockReturnValue(makeQuery(null));
      specificPageBannerModel.findOneAndUpdate.mockReturnValue(makeQuery({}));

      await service.updateSpecificPageBanner(
        'all-shops',
        { link_1: '/vn-shops' } as never,
        HQ_ACCESS,
        'VN',
      );

      expect(specificPageBannerModel.findOneAndUpdate).toHaveBeenCalledWith(
        { target: 'all-shops', market: 'VN' },
        expect.objectContaining({
          $set: expect.objectContaining({
            target: 'all-shops',
            market: 'VN',
            link_1: '/vn-shops',
          }),
        }),
        { upsert: true, returnDocument: 'after' },
      );
    });

    it('getSpecificPageBanner > given keyed all-brands is absent > then falls back to the legacy collection', async () => {
      const legacy = { image_1: 'legacy.png', link_1: '/legacy' };
      specificPageBannerModel.findOne.mockReturnValue(makeQuery(null));
      allBrandBannerModel.findOne.mockReturnValue(makeQuery(legacy));

      await expect(
        service.getSpecificPageBanner('all-brands'),
      ).resolves.toEqual(legacy);

      expect(allBrandBannerModel.findOne).toHaveBeenCalledTimes(1);
    });

    it('updateAllBrandBanner > legacy alias writes the new keyed collection only', async () => {
      specificPageBannerModel.findOne.mockReturnValue(makeQuery(null));
      allBrandBannerModel.findOne.mockReturnValue(
        makeQuery({ image_2: 'legacy.png', link_2: '/legacy' }),
      );
      specificPageBannerModel.findOneAndUpdate.mockReturnValue(
        makeQuery({ target: 'all-brands' }),
      );

      await service.updateAllBrandBanner(
        { link_1: '/brand/promo' } as never,
        HQ_ACCESS,
      );

      expect(specificPageBannerModel.findOneAndUpdate).toHaveBeenCalledWith(
        { target: 'all-brands', market: { $exists: false } },
        expect.objectContaining({
          $set: expect.objectContaining({
            image_2: 'legacy.png',
            link_2: '/legacy',
          }),
        }),
        { upsert: true, returnDocument: 'after' },
      );
      expect(allBrandBannerModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('updateBannerHome > given clear_image is the string false > then it does not delete the image', async () => {
      bannerModel.findOne.mockReturnValue(
        makeQuery({ image_1: 'existing.png', link_1: '/promo' }),
      );
      bannerModel.findOneAndUpdate.mockReturnValue(makeQuery({}));

      await service.updateBannerHome(
        {
          clear_image_1: 'false',
          image_1: null,
        } as never,
        HQ_ACCESS,
      );

      expect(storedMediaService.deleteStored).not.toHaveBeenCalled();
      const [, update] = bannerModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set.image_1).toBe('existing.png');
    });
  });

  describe('updateUser', () => {
    // users.mobile is a phone sign-in identifier (findUserByPhone falls back to
    // it), so an admin rewrite of it lets the admin sign in as the member.
    // update-withdraw-user already refuses mobile changes until SMS proof
    // exists; this route follows the same rule and the same geo and
    // own-account checks.
    const memberId = new Types.ObjectId();

    it('updateUser > given a different mobile > then it refuses and writes nothing', async () => {
      userModel.findById.mockReturnValue(
        makeQuery({ _id: memberId, market: 'TH', mobile: '0811111111' }),
      );

      await expect(
        service.updateUser(memberId.toHexString(), '0899999999', HQ_ACCESS),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(userModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('updateUser > given the member is outside the admin geo scope > then it refuses with 403', async () => {
      userModel.findById.mockReturnValue(
        makeQuery({ _id: memberId, market: 'VN', mobile: '0811111111' }),
      );

      await expect(
        service.updateUser(memberId.toHexString(), '0811111111', {
          scope: { kind: 'country', countryCodes: ['TH'] },
          countrySet: ['TH'],
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(userModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('updateUser > given the admin edits their own member account > then it refuses with 403', async () => {
      userModel.findById.mockReturnValue(
        makeQuery({
          _id: memberId,
          market: 'TH',
          mobile: '0811111111',
          email: 'ops@gogocash.co',
        }),
      );

      await expect(
        service.updateUser(memberId.toHexString(), '0811111111', HQ_ACCESS, {
          id: 'admin-1',
          label: 'ops@gogocash.co',
          email: 'ops@gogocash.co',
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('updateUser > given the member does not exist > then it throws 404', async () => {
      userModel.findById.mockReturnValue(makeQuery(null));

      await expect(
        service.updateUser(memberId.toHexString(), '0811111111', HQ_ACCESS),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('updateUser > given the same mobile > then it returns the member without a write', async () => {
      const member = { _id: memberId, market: 'TH', mobile: '0811111111' };
      userModel.findById.mockReturnValue(makeQuery(member));

      await expect(
        service.updateUser(memberId.toHexString(), ' 0811111111 ', HQ_ACCESS),
      ).resolves.toEqual(member);
      expect(userModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });
  });

  describe('saveTopBrands', () => {
    // Only ordered identities are persisted. Customer cashback is read from the
    // live offer so stale or forged labels cannot reach the homepage.
    beforeEach(() => {
      // #479 — eligibility lookup defaults to active offers for every requested id.
      offerModel.find.mockImplementation(
        (filter: { _id?: { $in?: unknown[] } }) => {
          const ids = (filter?._id?.$in ?? []).map(String);
          return makeQuery(
            ids.map((id) => ({ _id: id, disabled: false, status: 'approved' })),
          );
        },
      );
    });

    // #3960: a Top brands save records the lists it stored and the lists it
    // replaced, each with the canonical brand id and a display name, for the
    // Platform activity panel. The lookups run before the write.
    describe('Platform activity record (#3960)', () => {
      const offerA = '64b000000000000000000a01';
      const offerB = '64b000000000000000000a02';
      const offerC = '64b000000000000000000a03';
      const brandA = '64b000000000000000000b01';
      const brandB = '64b000000000000000000b02';
      const actor = { id: 'admin-1', label: 'ops@gogocash.co' };
      const offers: Record<string, Record<string, unknown>> = {
        [offerA]: {
          _id: offerA,
          disabled: false,
          status: 'approved',
          offer_name: 'Shopee TH offer',
          brand_id: brandA,
        },
        [offerB]: {
          _id: offerB,
          disabled: false,
          status: 'approved',
          offer_name: 'Lazada TH offer',
          brand_id: brandB,
        },
        [offerC]: {
          _id: offerC,
          disabled: false,
          status: 'approved',
          offer_name: 'Small Shop',
        },
      };
      const shopee = { offer_id: offerA, brand_id: brandA, name: 'Shopee TH' };
      const lazada = { offer_id: offerB, brand_id: brandB, name: 'Lazada TH' };

      beforeEach(() => {
        offerModel.find.mockImplementation(
          (filter: { _id?: { $in?: unknown[] } }) =>
            makeQuery(
              (filter?._id?.$in ?? [])
                .map(String)
                .filter((id) => id in offers)
                .map((id) => offers[id]),
            ),
        );
        brandModel.find.mockReturnValue(
          makeQuery([
            { _id: brandA, brand_name: 'Shopee TH' },
            { _id: brandB, brand_name: 'Lazada TH' },
          ]),
        );
      });

      it('records both device lists and the lists they replaced, with names', async () => {
        topBrandConfigModel.findOneAndUpdate.mockReturnValue(
          makeQuery({
            brandsDesktop: [{ offerId: offerA, cashback: '' }],
            brandsMobile: [{ offerId: offerB, cashback: '' }],
          }),
        );

        await service.saveTopBrands(
          {
            brandsDesktop: [
              { offerId: offerB, cashback: '' },
              { offerId: offerA, cashback: '' },
            ],
            brandsMobile: [{ offerId: offerA, cashback: '' }],
          },
          undefined,
          HQ_ACCESS,
          actor,
        );

        expect(adminActivity.append).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'top_brands.saved',
            metadata: expect.objectContaining({
              brands_desktop: [lazada, shopee],
              brands_mobile: [shopee],
              previous_brands_desktop: [shopee],
              previous_brands_mobile: [lazada],
            }),
          }),
        );
        expect(topBrandConfigModel.findOneAndUpdate).toHaveBeenCalledWith(
          {},
          expect.objectContaining({ $set: expect.any(Object) }),
          { upsert: true, returnDocument: 'before' },
        );
      });

      it('records a plain list for both devices, against the legacy previous list', async () => {
        topBrandConfigModel.findOneAndUpdate.mockReturnValue(
          makeQuery({ brands: [{ offerId: offerB, cashback: '' }] }),
        );

        await service.saveTopBrands(
          [{ offerId: offerA, cashback: '' }],
          undefined,
          HQ_ACCESS,
          actor,
        );

        expect(adminActivity.append).toHaveBeenCalledWith(
          expect.objectContaining({
            metadata: expect.objectContaining({
              brands_desktop: [shopee],
              brands_mobile: [shopee],
              previous_brands_desktop: [lazada],
              previous_brands_mobile: [lazada],
            }),
          }),
        );
      });

      it('records an offer with no brand without a brand id', async () => {
        await service.saveTopBrands(
          [{ offerId: offerC, cashback: '' }],
          undefined,
          HQ_ACCESS,
          actor,
        );

        const [event] = adminActivity.append.mock.calls[0];
        expect(event.metadata.brands_desktop).toEqual([
          { offer_id: offerC, name: 'Small Shop' },
        ]);
        expect(event.metadata.brands_desktop[0]).not.toHaveProperty('brand_id');
      });

      it('records the market on the activity row when a market is saved (#4176 LOW)', async () => {
        topBrandConfigModel.findOneAndUpdate.mockReturnValue(
          makeQuery({
            market: 'VN',
            brandsDesktop: [{ offerId: offerA, cashback: '' }],
            brandsMobile: [{ offerId: offerA, cashback: '' }],
          }),
        );

        await service.saveTopBrands(
          {
            brandsDesktop: [{ offerId: offerB, cashback: '' }],
            brandsMobile: [{ offerId: offerB, cashback: '' }],
          },
          'VN',
          HQ_ACCESS,
          actor,
        );

        expect(topBrandConfigModel.findOneAndUpdate).toHaveBeenCalledWith(
          { market: 'VN' },
          expect.objectContaining({
            $set: expect.objectContaining({ market: 'VN' }),
          }),
          { upsert: true, returnDocument: 'before' },
        );
        expect(adminActivity.append).toHaveBeenCalledWith(
          expect.objectContaining({
            metadata: expect.objectContaining({
              // activityGeoMetadata stores a single market as a string.
              market: 'VN',
              brands_desktop: [lazada],
              brands_mobile: [lazada],
              previous_brands_desktop: [shopee],
              previous_brands_mobile: [shopee],
            }),
          }),
        );
      });

      it('takes the previous lists from the atomic write, not a earlier read (#4176 LOW)', async () => {
        topBrandConfigModel.findOneAndUpdate.mockReturnValue(
          makeQuery({
            brandsDesktop: [{ offerId: offerB, cashback: '' }],
            brandsMobile: [{ offerId: offerB, cashback: '' }],
          }),
        );

        await service.saveTopBrands(
          {
            brandsDesktop: [{ offerId: offerA, cashback: '' }],
            brandsMobile: [{ offerId: offerA, cashback: '' }],
          },
          undefined,
          HQ_ACCESS,
          actor,
        );

        expect(topBrandConfigModel.findOne).not.toHaveBeenCalled();
        expect(adminActivity.append).toHaveBeenCalledWith(
          expect.objectContaining({
            metadata: expect.objectContaining({
              previous_brands_desktop: [lazada],
              previous_brands_mobile: [lazada],
            }),
          }),
        );
      });

      it('refuses the save when a name lookup fails, before anything is written', async () => {
        brandModel.find.mockImplementation(() => {
          throw new Error('brand lookup down');
        });

        await expect(
          service.saveTopBrands(
            {
              brandsDesktop: [{ offerId: offerA, cashback: '' }],
              brandsMobile: [{ offerId: offerB, cashback: '' }],
            },
            undefined,
            HQ_ACCESS,
            actor,
          ),
        ).rejects.toThrow('brand lookup down');
        expect(topBrandConfigModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(adminActivity.append).not.toHaveBeenCalled();
      });

      it('refuses a plain-list save when a name lookup fails, before anything is written', async () => {
        brandModel.find.mockImplementation(() => {
          throw new Error('brand lookup down');
        });

        await expect(
          service.saveTopBrands(
            [{ offerId: offerA, cashback: '' }],
            undefined,
            HQ_ACCESS,
            actor,
          ),
        ).rejects.toThrow('brand lookup down');
        expect(topBrandConfigModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(adminActivity.append).not.toHaveBeenCalled();
      });

      it('reads no previous config and no brand names when there is no actor', async () => {
        await service.saveTopBrands(
          [{ offerId: offerA, cashback: '' }],
          undefined,
          HQ_ACCESS,
        );

        expect(brandModel.find).not.toHaveBeenCalled();
        expect(adminActivity.append).not.toHaveBeenCalled();
        expect(topBrandConfigModel.findOneAndUpdate).toHaveBeenCalled();
      });
    });

    it('saveTopBrands > given curated brand entries > then it upserts identities without editable cashback', async () => {
      topBrandConfigModel.findOneAndUpdate.mockReturnValue(makeQuery(null));
      const brands = [
        { offerId: 'offer-1', cashback: '12.5%' },
        { offerId: 'offer-2', cashback: '10.0%' },
      ];

      const result = await service.saveTopBrands(brands, undefined, HQ_ACCESS);

      expect(topBrandConfigModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      const [filter, update, opts] =
        topBrandConfigModel.findOneAndUpdate.mock.calls[0];
      expect(filter).toEqual({});
      const persistedBrands = [
        { offerId: 'offer-1', cashback: '' },
        { offerId: 'offer-2', cashback: '' },
      ];
      expect(update.$set).toEqual({
        brands: persistedBrands,
        brandsDesktop: persistedBrands,
        brandsMobile: persistedBrands,
      });
      expect(opts).toEqual({ upsert: true, returnDocument: 'before' });
      expect(result).toEqual({
        success: true,
        brands: persistedBrands,
        brandsDesktop: persistedBrands,
        brandsMobile: persistedBrands,
      });
    });

    it('saveTopBrands > given a forged cashback label > then discards it', async () => {
      topBrandConfigModel.findOneAndUpdate.mockReturnValue(makeQuery(null));

      await service.saveTopBrands(
        [{ offerId: 'offer-1', cashback: 'Up to 2.02%' }],
        undefined,
        HQ_ACCESS,
      );

      const update = topBrandConfigModel.findOneAndUpdate.mock.calls[0][1];
      expect(update.$set.brands).toEqual([
        { offerId: 'offer-1', cashback: '' },
      ]);
    });

    it('saveTopBrands > derives the canonical Brand id instead of trusting a client value', async () => {
      topBrandConfigModel.findOneAndUpdate.mockReturnValue(makeQuery(null));
      offerModel.find
        .mockReturnValueOnce(
          makeQuery([{ _id: 'offer-1', disabled: false, status: 'approved' }]),
        )
        .mockReturnValueOnce(
          makeQuery([{ _id: 'offer-1', brand_id: 'brand-canonical' }]),
        );

      const result = await service.saveTopBrands(
        {
          brands: [
            {
              offerId: 'offer-1',
              brandId: 'brand-forged-by-client',
              cashback: 'forged',
            },
          ],
        },
        undefined,
        HQ_ACCESS,
      );

      const persisted = [
        {
          offerId: 'offer-1',
          brandId: 'brand-canonical',
          cashback: '',
        },
      ];
      expect(
        topBrandConfigModel.findOneAndUpdate.mock.calls[0][1].$set,
      ).toEqual({
        brands: persisted,
        brandsDesktop: persisted,
        brandsMobile: persisted,
      });
      expect(result.brands).toEqual(persisted);
    });

    it('saveTopBrands > given more than the configured maximum > then rejects before persistence', async () => {
      await expect(
        service.saveTopBrands(
          Array.from({ length: 31 }, (_, index) => ({
            offerId: `offer-${index}`,
            cashback: '',
          })),
          undefined,
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({ status: 400 });
      expect(topBrandConfigModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('#479 saveTopBrands > given a disabled offer id > then rejects before persistence', async () => {
      offerModel.find.mockReturnValue(
        makeQuery([{ _id: 'offer-1', disabled: true, status: 'approved' }]),
      );

      await expect(
        service.saveTopBrands(
          [{ offerId: 'offer-1', cashback: '' }],
          undefined,
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({ status: 400 });
      expect(topBrandConfigModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('#378 saveTopBrands > given independent device lists > then persists both and mirrors desktop into brands', async () => {
      topBrandConfigModel.findOneAndUpdate.mockReturnValue(makeQuery(null));
      const brandsDesktop = [
        { offerId: 'd1', cashback: 'x' },
        { offerId: 'd2', cashback: 'y' },
      ];
      const brandsMobile = [{ offerId: 'm1', cashback: 'z' }];

      const result = await service.saveTopBrands(
        {
          brandsDesktop,
          brandsMobile,
        },
        undefined,
        HQ_ACCESS,
      );

      const persistedDesktop = [
        { offerId: 'd1', cashback: '' },
        { offerId: 'd2', cashback: '' },
      ];
      const persistedMobile = [{ offerId: 'm1', cashback: '' }];
      expect(
        topBrandConfigModel.findOneAndUpdate.mock.calls[0][1].$set,
      ).toEqual({
        brands: persistedDesktop,
        brandsDesktop: persistedDesktop,
        brandsMobile: persistedMobile,
      });
      expect(result).toEqual({
        success: true,
        brands: persistedDesktop,
        brandsDesktop: persistedDesktop,
        brandsMobile: persistedMobile,
      });
    });
  });

  describe('saveLandingRails', () => {
    beforeEach(() => {
      offerModel.find.mockImplementation(
        (filter: { _id?: { $in?: unknown[] } }) => {
          const ids = (filter?._id?.$in ?? []).map(String);
          return makeQuery(
            ids.map((id) => ({ _id: id, disabled: false, status: 'approved' })),
          );
        },
      );
    });

    it('saveLandingRails > given rails > then upserts each by railId and drops removed rails', async () => {
      const result = await service.saveLandingRails(
        {
          rails: [
            {
              railId: 'Trending',
              title: 'Trending Brands',
              link: '/brand',
              position: 1,
              brandsDesktop: [{ offerId: 'offer-1', cashback: 'forged' }],
            },
            {
              railId: 'travel',
              title: 'Travel Deals are Here!',
              emoji: '✈️',
              position: 0,
              brandsDesktop: [{ offerId: 'offer-2', cashback: 'forged' }],
              brandsMobile: [{ offerId: 'offer-2', cashback: 'forged' }],
            },
          ],
        },
        undefined,
        HQ_ACCESS,
      );

      // replace-set: deleteMany keeps only the two railIds sent.
      expect(landingRailConfigModel.deleteMany).toHaveBeenCalledWith({
        railId: { $nin: ['travel', 'trending'] },
      });
      // one upsert per rail
      expect(landingRailConfigModel.updateOne).toHaveBeenCalledTimes(2);
      const travelUpdate = landingRailConfigModel.updateOne.mock.calls.find(
        (call: any[]) => call[0].railId === 'travel',
      );
      expect(travelUpdate[2]).toEqual({ upsert: true });
      // cashback is never trusted from the client
      expect(travelUpdate[1].$set.brandsDesktop).toEqual([
        { offerId: 'offer-2', cashback: '' },
      ]);
      // sorted by position ⇒ travel(0) before trending(1)
      expect(result.rails.map((r) => r.railId)).toEqual(['travel', 'trending']);
      expect(result.success).toBe(true);
    });

    it('saveLandingRails > given a named market > then scopes replace-set by market so HQ rails survive', async () => {
      await service.saveLandingRails(
        {
          rails: [
            {
              railId: 'trending',
              title: 'VN Trending',
              brandsDesktop: [{ offerId: 'offer-1', cashback: '' }],
            },
          ],
        },
        'VN',
        HQ_ACCESS,
      );

      expect(landingRailConfigModel.deleteMany).toHaveBeenCalledWith({
        market: 'VN',
        railId: { $nin: ['trending'] },
      });
      expect(landingRailConfigModel.updateOne).toHaveBeenCalledWith(
        { railId: 'trending', market: 'VN' },
        expect.objectContaining({
          $set: expect.objectContaining({
            railId: 'trending',
            market: 'VN',
          }),
        }),
        { upsert: true },
      );
    });

    it('saveLandingRails > given a disabled offer > then rejects the save', async () => {
      offerModel.find.mockReturnValue(
        makeQuery([{ _id: 'offer-x', disabled: true, status: 'approved' }]),
      );

      await expect(
        service.saveLandingRails(
          {
            rails: [
              {
                railId: 'trending',
                title: 'Trending',
                brandsDesktop: [{ offerId: 'offer-x', cashback: '' }],
              },
            ],
          },
          undefined,
          HQ_ACCESS,
        ),
      ).rejects.toThrow(/Disabled or missing offers/);
      expect(landingRailConfigModel.updateOne).not.toHaveBeenCalled();
    });
  });

  describe('getLandingRails', () => {
    it('getLandingRails > given saved rails > then returns them ordered with live cashback', async () => {
      landingRailConfigModel.find.mockReturnValue(
        makeQuery([
          {
            railId: 'trending',
            title: 'Trending Brands',
            position: 1,
            brandsDesktop: [{ offerId: 'offer-1', cashback: 'stale' }],
            brandsMobile: [],
          },
          {
            railId: 'travel',
            title: 'Travel Deals are Here!',
            emoji: '✈️',
            position: 0,
            brandsDesktop: [{ offerId: 'offer-2', cashback: 'stale' }],
            brandsMobile: [{ offerId: 'offer-2', cashback: 'stale' }],
          },
        ]),
      );
      offerModel.find.mockReturnValue(
        makeQuery([
          {
            _id: 'offer-1',
            offer_id: 1,
            offer_name: 'Alpha',
            commission_store: 8,
          },
          {
            _id: 'offer-2',
            offer_id: 2,
            offer_name: 'Bravo',
            commission_store: 12,
          },
        ]),
      );

      const result = await service.getLandingRails(undefined, HQ_ACCESS);

      expect(result.rails.map((r) => r.railId)).toEqual(['travel', 'trending']);
      const travel = result.rails[0];
      expect(travel.emoji).toBe('✈️');
      expect(travel.brandsDesktop).toEqual([
        { offerId: 'offer-2', cashback: '12%' },
      ]);
      expect(result.maxRails).toBeGreaterThan(0);
      expect(result.maxBrands).toBeGreaterThan(0);
    });

    it('#3129 getLandingRails > given real offer documents > then each rail shows the member-rate label', async () => {
      const ids = [1, 2, 3].map(() => new Types.ObjectId());
      landingRailConfigModel.find.mockReturnValue(
        makeQuery([
          {
            railId: 'trending',
            title: 'Trending Brands',
            position: 0,
            brandsDesktop: ids.map((id) => ({ offerId: String(id) })),
            brandsMobile: [],
          },
        ]),
      );
      offerModel.find.mockReturnValue(
        makeOfferDocumentQuery([
          {
            _id: ids[0],
            offer_id: 1,
            offer_name: 'Alpha',
            commission_store: 7,
          },
          {
            _id: ids[1],
            offer_id: 2,
            offer_name: 'Bravo',
            product_type: [
              { name: 'Fashion', pay_in: 'cashback', commission_info: '6.66' },
            ],
          },
          {
            _id: ids[2],
            offer_id: 3,
            offer_name: 'Partner Only',
            commissions: [{ Commission: '13.37%' }],
          },
        ]),
      );

      const result = await service.getLandingRails(undefined, HQ_ACCESS);

      expect(result.rails[0].brandsDesktop).toEqual([
        { offerId: String(ids[0]), cashback: '7%' },
        { offerId: String(ids[1]), cashback: '6.66%' },
        { offerId: String(ids[2]), cashback: '' },
      ]);
    });
  });

  describe('getTopBrands', () => {
    // `find().exec()` yields hydrated documents, and the Brand-presentation
    // projection spreads each one: a spread keeps only `$__`, `$isNew` and
    // `_doc`, so `_id`, `commission_store` and `product_type` were lost and
    // every label came back '' with no offers (#3129 follow-up).
    it('#3129 getTopBrands > given real offer documents > then returns the member-rate label and the offers', async () => {
      const ids = [1, 2, 3].map(() => new Types.ObjectId());
      const entries = ids.map((id) => ({ offerId: String(id) }));
      topBrandConfigModel.findOne.mockReturnValue(
        makeQuery({ brandsDesktop: entries, brandsMobile: entries }),
      );
      offerModel.find.mockReturnValue(
        makeOfferDocumentQuery([
          {
            _id: ids[0],
            offer_id: 1,
            offer_name: 'Adidas',
            commission_store: 7,
            commissions: [{ Commission: '10%' }],
          },
          {
            _id: ids[1],
            offer_id: 2,
            offer_name: 'Lazada',
            product_type: [
              {
                name: 'Electronics',
                pay_in: 'cashback',
                commission_info: '4.44',
              },
              { name: 'Fashion', pay_in: 'cashback', commission_info: '6.66' },
            ],
          },
          {
            _id: ids[2],
            offer_id: 3,
            offer_name: 'Partner Only',
            commissions: [{ Commission: '13.37%' }],
          },
        ]),
      );

      const result = await service.getTopBrands(undefined, HQ_ACCESS);

      const expected = [
        { offerId: String(ids[0]), cashback: '7%' },
        { offerId: String(ids[1]), cashback: '6.66%' },
        { offerId: String(ids[2]), cashback: '' },
      ];
      expect({
        brandsDesktop: result.brandsDesktop,
        brandsMobile: result.brandsMobile,
        items: result.items.map((offer) => [
          String(offer._id),
          offer.offer_name,
        ]),
      }).toEqual({
        brandsDesktop: expected,
        brandsMobile: expected,
        items: [
          [String(ids[0]), 'Adidas'],
          [String(ids[1]), 'Lazada'],
          [String(ids[2]), 'Partner Only'],
        ],
      });
    });

    it('getTopBrands > given saved config > then returns saved order, cashback, and resolved offers in config order', async () => {
      const brands = [
        { offerId: 'offer-2', cashback: '12%' },
        { offerId: 'missing-offer', cashback: '9%' },
        { offerId: 'offer-1', cashback: '8%' },
      ];
      const offer1 = {
        _id: 'offer-1',
        offer_name: 'Banana IT',
        logo: 'banana.png',
        commission_store: 8,
      };
      const offer2 = {
        _id: 'offer-2',
        offer_name: 'Adidas',
        logo: 'adidas.png',
        commission_store: 12,
      };

      topBrandConfigModel.findOne.mockReturnValue(makeQuery({ brands }));
      offerModel.find.mockReturnValue(makeQuery([offer1, offer2]));

      const result = await service.getTopBrands(undefined, HQ_ACCESS);

      expect(offerModel.find).toHaveBeenCalledWith({
        _id: { $in: ['offer-2', 'missing-offer', 'offer-1'] },
      });
      expect(result).toEqual({
        order: ['offer-2', 'missing-offer', 'offer-1'],
        orderDesktop: ['offer-2', 'missing-offer', 'offer-1'],
        orderMobile: ['offer-2', 'missing-offer', 'offer-1'],
        brands: [
          { offerId: 'offer-2', cashback: '12%' },
          { offerId: 'missing-offer', cashback: '' },
          { offerId: 'offer-1', cashback: '8%' },
        ],
        brandsDesktop: [
          { offerId: 'offer-2', cashback: '12%' },
          { offerId: 'missing-offer', cashback: '' },
          { offerId: 'offer-1', cashback: '8%' },
        ],
        brandsMobile: [
          { offerId: 'offer-2', cashback: '12%' },
          { offerId: 'missing-offer', cashback: '' },
          { offerId: 'offer-1', cashback: '8%' },
        ],
        items: [
          {
            ...offer2,
            logo: '',
            logo_desktop: '',
            logo_mobile: '',
            logo_circle: '',
            banner: '',
            banner_mobile: '',
            logo_asset: undefined,
            banner_asset: undefined,
          },
          {
            ...offer1,
            logo: '',
            logo_desktop: '',
            logo_mobile: '',
            logo_circle: '',
            banner: '',
            banner_mobile: '',
            logo_asset: undefined,
            banner_asset: undefined,
          },
        ],
        maxBrands: 30,
      });
    });

    it('getTopBrands > given a linked Brand > then projects canonical R2 media over provider media', async () => {
      const brandId = new Types.ObjectId().toString();
      const canonicalLogo =
        'https://media.gogocash.co/brands/adidas/logo-square.png';
      topBrandConfigModel.findOne.mockReturnValue(
        makeQuery({ brands: [{ offerId: 'offer-1' }] }),
      );
      offerModel.find.mockReturnValue(
        makeQuery([
          {
            _id: 'offer-1',
            brand_id: brandId,
            offer_name: 'Partner supplied name',
            logo: 'https://partner.example/adidas.png',
            commission_store: 12,
          },
        ]),
      );
      brandModel.find.mockReturnValue(
        makeQuery([
          {
            _id: brandId,
            brand_name: 'Adidas',
            logo: canonicalLogo,
          },
        ]),
      );

      const result = await service.getTopBrands(undefined, HQ_ACCESS);

      expect(brandModel.find).toHaveBeenCalledWith({ _id: { $in: [brandId] } });
      expect(result.items).toEqual([
        expect.objectContaining({
          _id: 'offer-1',
          logo: canonicalLogo,
          logo_desktop: canonicalLogo,
          logo_mobile: canonicalLogo,
          logo_circle: canonicalLogo,
        }),
      ]);
    });

    it('getTopBrands > given no saved config > then returns an empty editable config and skips offer lookup', async () => {
      topBrandConfigModel.findOne.mockReturnValue(makeQuery(null));

      await expect(service.getTopBrands(undefined, HQ_ACCESS)).resolves.toEqual(
        {
          order: [],
          orderDesktop: [],
          orderMobile: [],
          brands: [],
          brandsDesktop: [],
          brandsMobile: [],
          items: [],
          maxBrands: 30,
        },
      );
      expect(offerModel.find).not.toHaveBeenCalled();
    });

    it('#378 getTopBrands > given independent device lists > then returns divergent orders', async () => {
      const offer1 = { _id: 'd1', offer_name: 'Desk', commission_store: 1 };
      const offer2 = { _id: 'm1', offer_name: 'Mob', commission_store: 2 };
      topBrandConfigModel.findOne.mockReturnValue(
        makeQuery({
          brands: [{ offerId: 'legacy' }],
          brandsDesktop: [{ offerId: 'd1' }],
          brandsMobile: [{ offerId: 'm1' }],
        }),
      );
      offerModel.find.mockReturnValue(makeQuery([offer1, offer2]));

      const result = await service.getTopBrands(undefined, HQ_ACCESS);

      expect(result.orderDesktop).toEqual(['d1']);
      expect(result.orderMobile).toEqual(['m1']);
      expect(result.order).toEqual(['d1']);
      expect(result.items).toEqual([
        expect.objectContaining({ _id: 'd1', logo: '', banner: '' }),
        expect.objectContaining({ _id: 'm1', logo: '', banner: '' }),
      ]);
    });
  });

  describe('approveOffer', () => {
    const TH_ACCESS = {
      scope: { kind: 'country' as const, countryCodes: ['TH'] },
      countrySet: ['TH'] as const,
    };

    it('approveOffer > given an invalid offer id > then it throws HttpException 400', async () => {
      await expect(
        service.approveOffer('not-an-objectid', 'admin-1', HQ_ACCESS),
      ).rejects.toMatchObject({ status: 400 });
      expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('approveOffer > given a valid id with no matching offer > then it throws HttpException 404', async () => {
      const offerId = new Types.ObjectId().toString();
      offerModel.findById.mockReturnValue(makeQuery(null));

      await expect(
        service.approveOffer(offerId, 'admin-1', HQ_ACCESS),
      ).rejects.toMatchObject({ status: 404 });
      expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    // Approving must clear any prior rejection_reason so an un-reject / re-approve
    // cycle leaves a clean audit record (no stale rejection text on a live offer).
    it('approveOffer > given a valid offer > then it sets approved status and $unsets the rejection reason', async () => {
      const offerId = new Types.ObjectId().toString();
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          countries_iso: ['TH'],
          cashback_allowed: true,
        }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(
        makeQuery({ _id: offerId, status: 'approved' }),
      );

      await service.approveOffer(offerId, 'admin-7', HQ_ACCESS);

      const update = offerModel.findByIdAndUpdate.mock.calls[0][1];
      expect(update.$set).toMatchObject({
        status: 'approved',
        reviewed_by: 'admin-7',
      });
      expect(update.$set.reviewed_at).toBeInstanceOf(Date);
      expect(update.$unset).toEqual({ rejection_reason: '' });
    });

    it('approveOffer > given a country-TH actor and a VN offer > then it does not update', async () => {
      const offerId = new Types.ObjectId().toString();
      offerModel.findById.mockReturnValue(
        makeQuery({ _id: offerId, countries_iso: ['VN'] }),
      );

      await expect(
        service.approveOffer(offerId, 'admin-1', TH_ACCESS),
      ).rejects.toMatchObject({
        message: 'This record is outside your assigned markets.',
      });
      expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    // #3112: "Partner allows cashback" has no default and must be answered
    // before a programme can go live.
    describe('member rate rule (#3112 S4)', () => {
      it('given an answered row that is switched on and has no member rate > then approving it is refused with 409 MEMBER_RATE_MISSING', async () => {
        const offerId = new Types.ObjectId().toString();
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId, status: 'approved' }),
        );
        offerModel.findById.mockReturnValue(
          makeQuery({
            _id: offerId,
            countries_iso: ['TH'],
            status: 'pending_review',
            disabled: false,
            cashback_allowed: true,
          }),
        );

        const failure = await service
          .approveOffer(offerId, 'admin-1', HQ_ACCESS)
          .catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(ConflictException);
        expect((failure as ConflictException).getResponse()).toMatchObject({
          code: 'MEMBER_RATE_MISSING',
        });
        expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
        expect(adminActivity.append).not.toHaveBeenCalled();
      });

      it('given an answered switched-off row with no member rate > then "Approve only" still approves (it does not put the row live)', async () => {
        const offerId = new Types.ObjectId().toString();
        offerModel.findById.mockReturnValue(
          makeQuery({
            _id: offerId,
            countries_iso: ['TH'],
            status: 'pending_review',
            disabled: true,
            cashback_allowed: true,
          }),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId, status: 'approved' }),
        );

        await service.approveOffer(offerId, 'admin-1', HQ_ACCESS);

        expect(offerModel.findByIdAndUpdate).toHaveBeenCalled();
      });
    });

    describe('programme rules gate (#3130 slice D)', () => {
      it('given an answered row with a member rate that is switched on > then approving it is refused when its rules prohibit cashback', async () => {
        const offerId = new Types.ObjectId().toString();
        offerModel.findById.mockReturnValue(
          makeQuery({
            _id: offerId,
            countries_iso: ['TH'],
            status: 'pending_review',
            disabled: false,
            cashback_allowed: true,
            commission_store: 2.8,
          }),
        );
        programmeRules.assertGoLiveAllowed.mockRejectedValue(
          programmeRulesConflict(
            programmeRulesGoLiveBlock({
              operator: {
                sequence: 1,
                cashback: 'prohibited',
                allowed_methods: [],
                prohibited_methods: ['cashback'],
                source_url: 'https://app.involve.asia/offers/4648',
                checked_on: new Date('2026-10-02T00:00:00Z'),
                recorded_at: new Date('2026-10-02T03:00:00Z'),
                recorded_by_label: 'ops',
                note: null,
                against_terms_hash: null,
              },
              partnerTerms: null,
            })!,
          ),
        );

        const failure = await service
          .approveOffer(offerId, 'admin-1', HQ_ACCESS)
          .catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(ConflictException);
        expect((failure as ConflictException).getResponse()).toMatchObject({
          code: 'PROGRAMME_RULES_PROHIBIT_CASHBACK',
        });
        expect(programmeRules.assertGoLiveAllowed).toHaveBeenCalledWith(
          offerId,
        );
        expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
        expect(adminActivity.append).not.toHaveBeenCalled();
      });

      it('given a switched-off row > then "Approve only" does not ask for rules (it does not put the row live)', async () => {
        const offerId = new Types.ObjectId().toString();
        offerModel.findById.mockReturnValue(
          makeQuery({
            _id: offerId,
            countries_iso: ['TH'],
            status: 'pending_review',
            disabled: true,
            cashback_allowed: true,
          }),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId, status: 'approved' }),
        );

        await service.approveOffer(offerId, 'admin-1', HQ_ACCESS);

        expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
        expect(offerModel.findByIdAndUpdate).toHaveBeenCalled();
      });
    });

    describe('partner allows cashback (#3112)', () => {
      it.each([
        ['null (a new partner programme)', { cashback_allowed: null }],
        ['missing (a row from before the question)', {}],
      ])(
        'given a pending row whose answer is %s and no answer in the request > then it refuses with 409 and does not approve',
        async (_label, answer) => {
          const offerId = new Types.ObjectId().toString();
          offerModel.findById.mockReturnValue(
            makeQuery({
              _id: offerId,
              countries_iso: ['TH'],
              status: 'pending_review',
              disabled: true,
              ...answer,
            }),
          );

          const failure = await service
            .approveOffer(offerId, 'admin-1', HQ_ACCESS)
            .catch((error: unknown) => error);

          expect(failure).toBeInstanceOf(ConflictException);
          expect((failure as ConflictException).getStatus()).toBe(409);
          expect((failure as ConflictException).getResponse()).toMatchObject({
            code: 'CASHBACK_ALLOWED_UNANSWERED',
          });
          expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
          expect(adminActivity.append).not.toHaveBeenCalled();
        },
      );

      it.each([
        [true, 'null', { cashback_allowed: null }],
        [false, 'null', { cashback_allowed: null }],
        [true, 'missing', {}],
      ])(
        'given the answer %p in the request and a stored answer that is %s > then it saves the answer with the approval, only while still unanswered, and logs it',
        async (answer, _label, stored) => {
          const offerId = new Types.ObjectId().toString();
          offerModel.findById.mockReturnValue(
            makeQuery({
              _id: offerId,
              countries_iso: ['TH'],
              status: 'pending_review',
              // #3112 S4: the row is on, so approving it needs a member rate.
              commission_store: 2.8,
              ...stored,
            }),
          );
          offerModel.findOneAndUpdate = jest
            .fn()
            .mockReturnValue(makeQuery({ _id: offerId, status: 'approved' }));

          await service.approveOffer(offerId, 'admin-3', HQ_ACCESS, {
            cashbackAllowed: answer,
          });

          // The write matches only a row that is still unanswered (null or
          // missing), so an answer saved meanwhile is never overwritten.
          const [filter, update] = offerModel.findOneAndUpdate.mock.calls[0];
          expect(filter).toEqual({ _id: offerId, cashback_allowed: null });
          expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
          expect(update.$set).toMatchObject({
            status: 'approved',
            cashback_allowed: answer,
          });
          expect(adminActivity.append).toHaveBeenCalledWith(
            expect.objectContaining({
              action: 'offer.approved',
              metadata: expect.objectContaining({ cashback_allowed: answer }),
            }),
          );
        },
      );

      // #3112 review M1: approve is an approver action. It may save the
      // answer only while none is stored; changing a stored Yes/No is a
      // brand page (superadmin) edit, so approve can never flip the #2923
      // guard, e.g. re-enable a live programme stored No.
      it.each([
        [true, false],
        [false, true],
      ])(
        'given the answer %p in the request and a stored answer of %p > then it refuses with 409 and writes nothing',
        async (answer, stored) => {
          const offerId = new Types.ObjectId().toString();
          offerModel.findById.mockReturnValue(
            makeQuery({
              _id: offerId,
              countries_iso: ['TH'],
              status: 'approved',
              disabled: false,
              cashback_allowed: stored,
            }),
          );
          offerModel.findByIdAndUpdate.mockReturnValue(
            makeQuery({ _id: offerId, status: 'approved' }),
          );
          offerModel.findOneAndUpdate = jest
            .fn()
            .mockReturnValue(makeQuery({ _id: offerId, status: 'approved' }));

          const failure = await service
            .approveOffer(offerId, 'admin-1', HQ_ACCESS, {
              cashbackAllowed: answer,
            })
            .catch((error: unknown) => error);

          expect(failure).toBeInstanceOf(ConflictException);
          expect((failure as ConflictException).getStatus()).toBe(409);
          expect((failure as ConflictException).getResponse()).toMatchObject({
            code: 'CASHBACK_ALLOWED_ALREADY_ANSWERED',
            message: expect.stringContaining(
              'Change "Partner allows cashback" on the brand page',
            ),
          });
          expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
          expect(offerModel.findOneAndUpdate).not.toHaveBeenCalled();
          expect(adminActivity.append).not.toHaveBeenCalled();
        },
      );

      it.each([true, false])(
        'given the stored answer %p sent again > then it approves without rewriting or logging the answer',
        async (answer) => {
          const offerId = new Types.ObjectId().toString();
          offerModel.findById.mockReturnValue(
            makeQuery({
              _id: offerId,
              countries_iso: ['TH'],
              status: 'pending_review',
              cashback_allowed: answer,
              // #3112 S4: the row is on, so approving it needs a member rate.
              commission_store: 2.8,
            }),
          );
          offerModel.findByIdAndUpdate.mockReturnValue(
            makeQuery({ _id: offerId, status: 'approved' }),
          );

          await service.approveOffer(offerId, 'admin-3', HQ_ACCESS, {
            cashbackAllowed: answer,
          });

          const update = offerModel.findByIdAndUpdate.mock.calls[0][1];
          expect(update.$set.status).toBe('approved');
          expect(update.$set).not.toHaveProperty('cashback_allowed');
          const activity = adminActivity.append.mock.calls[0][0];
          expect(activity.metadata).not.toHaveProperty('cashback_allowed');
        },
      );

      it('given the row is answered between the read and the write > then it refuses with 409 and logs nothing', async () => {
        const offerId = new Types.ObjectId().toString();
        offerModel.findById.mockReturnValue(
          makeQuery({
            _id: offerId,
            countries_iso: ['TH'],
            status: 'pending_review',
            cashback_allowed: null,
            // #3112 S4: the row is on, so approving it needs a member rate.
            commission_store: 2.8,
          }),
        );
        // The guarded write matches nothing: someone saved an answer first.
        offerModel.findOneAndUpdate = jest
          .fn()
          .mockReturnValue(makeQuery(null));

        const failure = await service
          .approveOffer(offerId, 'admin-1', HQ_ACCESS, {
            cashbackAllowed: true,
          })
          .catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(ConflictException);
        expect((failure as ConflictException).getResponse()).toMatchObject({
          code: 'CASHBACK_ALLOWED_ALREADY_ANSWERED',
        });
        expect(adminActivity.append).not.toHaveBeenCalled();
      });

      it('given a row already answered No > then it approves without rewriting the answer', async () => {
        const offerId = new Types.ObjectId().toString();
        offerModel.findById.mockReturnValue(
          makeQuery({
            _id: offerId,
            countries_iso: ['TH'],
            cashback_allowed: false,
          }),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId, status: 'approved' }),
        );

        await service.approveOffer(offerId, 'admin-3', HQ_ACCESS);

        const update = offerModel.findByIdAndUpdate.mock.calls[0][1];
        expect(update.$set.status).toBe('approved');
        expect(update.$set).not.toHaveProperty('cashback_allowed');
      });
    });

    // #3808: approving a row that is waiting for review and switched on puts it
    // live, so it must be able to carry its tracking link. A row that is not an
    // AccessTrade programme but stores an AccessTrade link cannot, so the approval
    // is refused before the member-rate check and before any write.
    describe('AccessTrade link on a non-AccessTrade row (#3808)', () => {
      const pendingRow = (
        offerId: string,
        overrides: Record<string, unknown> = {},
      ) => ({
        _id: offerId,
        countries_iso: ['TH'],
        status: 'pending_review',
        disabled: false,
        cashback_allowed: true,
        commission_store: 2.8,
        source: 'manual',
        tracking_link: 'https://atth.me/x',
        ...overrides,
      });

      it('given a pending, switched-on manual row that stores an AccessTrade link > then approving it is refused with 422 AFFILIATE_MEMBER_TAG_UNAVAILABLE and nothing is written', async () => {
        const offerId = new Types.ObjectId().toString();
        offerModel.findById.mockReturnValue(makeQuery(pendingRow(offerId)));
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId, status: 'approved' }),
        );

        await expect(
          service.approveOffer(offerId, 'admin-1', HQ_ACCESS),
        ).rejects.toMatchObject({
          status: 422,
          response: expect.objectContaining({
            code: 'AFFILIATE_MEMBER_TAG_UNAVAILABLE',
          }),
        });
        expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
        expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
        expect(adminActivity.append).not.toHaveBeenCalled();
      });

      it('given the same row sourced from AccessTrade > then the link is not refused by this check and the approval goes through', async () => {
        const offerId = new Types.ObjectId().toString();
        offerModel.findById.mockReturnValue(
          makeQuery(pendingRow(offerId, { source: 'accesstrade' })),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId, status: 'approved' }),
        );

        await service.approveOffer(offerId, 'admin-1', HQ_ACCESS);

        expect(offerModel.findByIdAndUpdate).toHaveBeenCalledTimes(1);
        expect(programmeRules.assertGoLiveAllowed).toHaveBeenCalledWith(
          offerId,
        );
      });

      it('given the same non-AccessTrade row switched off > then approving it is not a go-live and is not refused', async () => {
        const offerId = new Types.ObjectId().toString();
        offerModel.findById.mockReturnValue(
          makeQuery(pendingRow(offerId, { disabled: true })),
        );
        offerModel.findByIdAndUpdate.mockReturnValue(
          makeQuery({ _id: offerId, status: 'approved' }),
        );

        await service.approveOffer(offerId, 'admin-1', HQ_ACCESS);

        expect(offerModel.findByIdAndUpdate).toHaveBeenCalledTimes(1);
        expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
      });
    });
  });

  describe('getOfferMemberRateCheck (#3112 S4)', () => {
    const TH_ACCESS = {
      scope: { kind: 'country' as const, countryCodes: ['TH'] },
      countrySet: ['TH'] as const,
    };

    it('given a programme above partner x (1 - Fee Structure fee) > then it reports the ceiling and the finding, read only', async () => {
      const offerId = new Types.ObjectId().toString();
      feeRateModel.findOne.mockReturnValue(makeQuery({ system: 30 }));
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          source: 'involve',
          offer_id: 4883,
          offer_name: 'Agoda',
          countries_iso: ['TH'],
          commission_store: 4.9,
          commissions: [{ Commission: '4.2%' }, { Commission: '1.05%' }],
          product_type: [],
        }),
      );

      const check = await service.getOfferMemberRateCheck(offerId, HQ_ACCESS);

      expect(check).toEqual({
        fee_percent: 30,
        member_share_percent: 70,
        has_member_rate: true,
        above_partner: true,
        status: 'over_ceiling',
        percent_ceiling: 2.94,
        amount_ceilings: {},
        findings: [
          {
            field: 'commission_store',
            member: '4.9%',
            ceiling: '2.94%',
            fix: 'Set commission_store to at most 2.94%.',
          },
        ],
        refuses_above: false,
      });
      expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    // #5525 (P13 in #5498's review): the check reads the row through a
    // projection, and the limit reads each partner value on the row's network
    // (`source`, #5491). With `source` dropped from the projection, the
    // AccessTrade live row's limit was 70 again and every spec passed, because
    // `makeQuery` answers every field. `readAsMongo` answers only the
    // selected ones, as Mongo does.
    it('given the AccessTrade live row with Cashback 4% > then the check reads its network: over_ceiling at 3.5, never under 70 (#5525, P13)', async () => {
      const offerId = new Types.ObjectId().toString();
      feeRateModel.findOne.mockReturnValue(makeQuery({ system: 30 }));
      offerModel.findById.mockImplementation(
        readAsMongo({
          _id: offerId,
          source: 'accesstrade',
          offer_id: 7001,
          offer_name: 'Lazada',
          countries_iso: ['TH'],
          commission_store: 4,
          commissions: [{ CPA_SALES: '5%' }, { CPC: '100' }],
          product_type: [],
        }),
      );

      const check = await service.getOfferMemberRateCheck(offerId, HQ_ACCESS);

      expect(check).toEqual(
        expect.objectContaining({
          status: 'over_ceiling',
          percent_ceiling: 3.5,
          findings: [
            {
              field: 'commission_store',
              member: '4%',
              ceiling: '3.5%',
              fix: 'Set commission_store to at most 3.5%.',
            },
          ],
        }),
      );
    });

    // #4939 AC 12: the brand page says new saves above the limit are refused
    // only while the switch is the literal 1.
    it.each([
      ['1', true],
      ['dry-run', false],
      [undefined, false],
    ])(
      'given MEMBER_RATE_CEILING_REFUSE_ENABLED %j > then refuses_above is %s',
      async (value, refuses) => {
        const previous = process.env.MEMBER_RATE_CEILING_REFUSE_ENABLED;
        if (value === undefined)
          delete process.env.MEMBER_RATE_CEILING_REFUSE_ENABLED;
        else process.env.MEMBER_RATE_CEILING_REFUSE_ENABLED = value;
        try {
          feeRateModel.findOne.mockReturnValue(makeQuery({ system: 30 }));
          // #5176: a row with a value above its limit, the only kind of row
          // the warning (and so this wording) is shown on.
          offerModel.findById.mockReturnValue(
            makeQuery({
              _id: new Types.ObjectId().toString(),
              countries_iso: ['TH'],
              commissions: [{ Commission: '4.2%' }],
              commission_store: 4.9,
            }),
          );

          const check = await service.getOfferMemberRateCheck(
            new Types.ObjectId().toString(),
            HQ_ACCESS,
          );

          expect(check.refuses_above).toBe(refuses);
        } finally {
          if (previous === undefined)
            delete process.env.MEMBER_RATE_CEILING_REFUSE_ENABLED;
          else process.env.MEMBER_RATE_CEILING_REFUSE_ENABLED = previous;
        }
      },
    );

    // #5176 (review L1 of #5142): at `1` the brand page says "New saves above
    // it are refused." only on a row whose saves the switch refuses: not a
    // Create Brand row (`manual`), and with a value an admin saves above its
    // limit. Xtra shops and values with no partner rate are never refused.
    const boostedXtraShop = {
      shopId: 1001,
      shopName: 'Boosted',
      cashbackRate: 0.05,
      commissionRateRaw: '0.042',
    };
    it.each([
      [
        'a Create Brand row (manual) with Cashback 4.9 on a copied 4.2%',
        {
          source: 'manual',
          commissions: [{ Commission: '4.2%' }],
          commission_store: 4.9,
        },
        [],
        { above: true, refuses: false },
      ],
      [
        'an offer at its limit whose only finding above it is an Xtra shop',
        {
          source: 'involve',
          commissions: [{ Commission: '4.2%' }],
          commission_store: 2.94,
        },
        [boostedXtraShop],
        { above: true, refuses: false },
      ],
      [
        'a Cashback with no partner rate to compare with',
        { source: 'impact', commissions: [], commission_store: 4.9 },
        [],
        { above: false, refuses: false },
      ],
      [
        'a Cashback at its limit',
        {
          source: 'involve',
          commissions: [{ Commission: '4.2%' }],
          commission_store: 2.94,
        },
        [],
        { above: false, refuses: false },
      ],
      [
        'an Involve row with Cashback 4.9 on a 4.2% partner rate',
        {
          source: 'involve',
          commissions: [{ Commission: '4.2%' }],
          commission_store: 4.9,
        },
        [],
        { above: true, refuses: true },
      ],
      [
        'an Xtra shop above its limit and a Cashback above it too',
        {
          source: 'involve',
          commissions: [{ Commission: '4.2%' }],
          commission_store: 4.9,
        },
        [boostedXtraShop],
        { above: true, refuses: true },
      ],
      [
        'an upsize rate above the limit on a row with no source (read as Involve)',
        {
          commissions: [{ Commission: '4.2%' }],
          commission_store: 2.94,
          upsize_special_commission: 3,
        },
        [],
        { above: true, refuses: true },
      ],
      [
        'a USD 6.38 member amount on a USD 9.10 partner amount',
        {
          source: 'impact',
          commissions: [{ Commission: 'USD 9.10' }],
          product_type: [
            { name: 'Plan', pay_in: 'cash', amount: 6.38, currency: 'USD' },
          ],
        },
        [],
        { above: true, refuses: true },
      ],
    ])(
      'given the switch at 1 and %s > then refuses_above is only true where a save is refused',
      async (_label, row, shops, expected) => {
        const previous = process.env.MEMBER_RATE_CEILING_REFUSE_ENABLED;
        process.env.MEMBER_RATE_CEILING_REFUSE_ENABLED = '1';
        try {
          feeRateModel.findOne.mockReturnValue(makeQuery({ system: 30 }));
          offerModel.findById.mockReturnValue(
            makeQuery({
              _id: new Types.ObjectId().toString(),
              countries_iso: ['TH'],
              ...row,
            }),
          );
          involveShopModel.find.mockReturnValue(makeQuery(shops));

          const check = await service.getOfferMemberRateCheck(
            new Types.ObjectId().toString(),
            HQ_ACCESS,
          );

          expect(check.above_partner).toBe(expected.above);
          expect(check.refuses_above).toBe(expected.refuses);
        } finally {
          if (previous === undefined)
            delete process.env.MEMBER_RATE_CEILING_REFUSE_ENABLED;
          else process.env.MEMBER_RATE_CEILING_REFUSE_ENABLED = previous;
        }
      },
    );

    it('given no Fee Structure row > then the 30% fallback (members get 70%) applies', async () => {
      const offerId = new Types.ObjectId().toString();
      feeRateModel.findOne.mockReturnValue(makeQuery(null));
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: offerId,
          countries_iso: ['TH'],
          commissions: [{ Commission: '4%' }],
        }),
      );

      const check = await service.getOfferMemberRateCheck(offerId, HQ_ACCESS);

      expect(check).toMatchObject({
        fee_percent: 30,
        member_share_percent: 70,
        has_member_rate: false,
        above_partner: false,
        percent_ceiling: 2.8,
      });
    });

    it('given an unknown offer > then 404', async () => {
      offerModel.findById.mockReturnValue(makeQuery(null));

      await expect(
        service.getOfferMemberRateCheck(
          new Types.ObjectId().toString(),
          HQ_ACCESS,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('given a country-TH admin and a VN programme > then it is refused', async () => {
      offerModel.findById.mockReturnValue(
        makeQuery({ _id: 'x', countries_iso: ['VN'], commissions: [] }),
      );

      await expect(
        service.getOfferMemberRateCheck(
          new Types.ObjectId().toString(),
          TH_ACCESS,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('rejectOffer', () => {
    const TH_ACCESS = {
      scope: { kind: 'country' as const, countryCodes: ['TH'] },
      countrySet: ['TH'] as const,
    };

    it('rejectOffer > given an invalid offer id > then it throws HttpException 400', async () => {
      await expect(
        service.rejectOffer('bad-id', 'admin-1', 'spam', HQ_ACCESS),
      ).rejects.toMatchObject({ status: 400 });
    });

    // A rejection without a reason is unauditable; whitespace-only reasons must be
    // treated as empty and rejected.
    it('rejectOffer > given a blank reason > then it throws HttpException 400 and does not update', async () => {
      const offerId = new Types.ObjectId().toString();

      await expect(
        service.rejectOffer(offerId, 'admin-1', '   ', HQ_ACCESS),
      ).rejects.toMatchObject({ status: 400 });
      expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('rejectOffer > given a valid id with no matching offer > then it throws HttpException 404', async () => {
      const offerId = new Types.ObjectId().toString();
      offerModel.findById.mockReturnValue(makeQuery(null));

      await expect(
        service.rejectOffer(offerId, 'admin-1', 'duplicate', HQ_ACCESS),
      ).rejects.toMatchObject({ status: 404 });
      expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('rejectOffer > given a valid reason > then it trims the reason and stores it with rejected status', async () => {
      const offerId = new Types.ObjectId().toString();
      offerModel.findById.mockReturnValue(
        makeQuery({ _id: offerId, countries_iso: ['TH'] }),
      );
      offerModel.findByIdAndUpdate.mockReturnValue(
        makeQuery({ _id: offerId, status: 'rejected' }),
      );

      await service.rejectOffer(
        offerId,
        'admin-9',
        '  bad content  ',
        HQ_ACCESS,
      );

      const update = offerModel.findByIdAndUpdate.mock.calls[0][1];
      expect(update.$set).toMatchObject({
        status: 'rejected',
        reviewed_by: 'admin-9',
        rejection_reason: 'bad content',
      });
    });

    it('rejectOffer > given a country-TH actor and a VN offer > then it does not update', async () => {
      const offerId = new Types.ObjectId().toString();
      offerModel.findById.mockReturnValue(
        makeQuery({ _id: offerId, countries_iso: ['VN'] }),
      );

      await expect(
        service.rejectOffer(offerId, 'admin-1', 'spam', TH_ACCESS),
      ).rejects.toMatchObject({
        message: 'This record is outside your assigned markets.',
      });
      expect(offerModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });
  });

  describe('getCreatedConversions', () => {
    // New admin-authored conversions carry a real offer name so normal fee/cap
    // rules still apply. Historical quest rewards keep their sentinel, so the
    // reader is deliberately the union of both durable authorship markers.
    it('getCreatedConversions > given defaults > then it queries admin manual and legacy quest rows newest-first without exposing raw audit metadata', async () => {
      const findQuery = makeQuery([{ _id: 'c1' }]);
      conversionModel.find.mockReturnValue(findQuery);
      conversionModel.countDocuments.mockResolvedValue(1);

      const result = await service.getCreatedConversions(
        undefined,
        undefined,
        HQ_ACCESS,
      );

      const createdByAdmin = {
        $or: [
          { 'raw.source': 'admin_manual' },
          { offer_name: 'reward_conversion_quest' },
        ],
      };
      expect(conversionModel.find).toHaveBeenCalledWith(createdByAdmin);
      expect(conversionModel.countDocuments).toHaveBeenCalledWith(
        createdByAdmin,
      );
      expect(findQuery.select).toHaveBeenCalledWith('-raw');
      expect(findQuery.sort).toHaveBeenCalledWith({ datetime_conversion: -1 });
      expect(result.pagination.totalPages).toBe(1);
    });
  });

  describe('getMyCashBackUser', () => {
    it('getMyCashBackUser > given a UserMyCashback ObjectId > then it returns that row as an array', async () => {
      const mcbId = '60583a4d1325b29fd914af5b';
      const row = { _id: mcbId, buyerId: 'tmn.1', balance: [{ amount: 1 }] };
      userMyCashbackModel.findById = jest.fn().mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue(row),
          }),
        }),
      });

      const result = await service.getMyCashBackUser(mcbId, HQ_ACCESS);

      expect(userMyCashbackModel.findById).toHaveBeenCalledWith(mcbId);
      expect(userService.getBalanceMyCashback).not.toHaveBeenCalled();
      expect(result).toEqual([row]);
    });

    it('getMyCashBackUser > given an app user id > then it returns the userMyCashback list from the user service', async () => {
      userMyCashbackModel.findById = jest.fn().mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue(null),
          }),
        }),
      });
      userService.getBalanceMyCashback.mockResolvedValue({
        userMyCashback: [{ balance: 42 }],
      });

      const result = await service.getMyCashBackUser(
        '60583a4d1325b29fd914af5b',
        HQ_ACCESS,
      );

      expect(userService.getBalanceMyCashback).toHaveBeenCalledWith(
        '60583a4d1325b29fd914af5b',
        HQ_ACCESS,
      );
      expect(result).toEqual([{ balance: 42 }]);
    });

    it('getMyCashBackUser > given user-service UnauthorizedException > then it returns [] (never 401)', async () => {
      userMyCashbackModel.findById = jest.fn().mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue(null),
          }),
        }),
      });
      userService.getBalanceMyCashback.mockRejectedValue(
        new UnauthorizedException('User not found'),
      );

      await expect(
        service.getMyCashBackUser('60583a4d1325b29fd914af5b', HQ_ACCESS),
      ).resolves.toEqual([]);
    });

    it('getMyCashBackUser > given a UserMyCashback ObjectId > then it never selects the withdrawal password and returns only the token preview', async () => {
      const select = jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue({
            _id: 'x',
            buyerToken: 'bt_partner_credential_1234',
          }),
        }),
      });
      userMyCashbackModel.findById = jest.fn().mockReturnValue({ select });

      const result = await service.getMyCashBackUser(
        '60583a4d1325b29fd914af5b',
        HQ_ACCESS,
      );

      expect(select).toHaveBeenCalledWith('-withdrawalPassword');
      expect(result).toEqual([{ _id: 'x', buyerTokenPreview: '…1234' }]);
    });

    it('getMyCashBackUser > given a row with a buyer token > then it returns only a masked preview', async () => {
      userMyCashbackModel.findById = jest.fn().mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue(null),
          }),
        }),
      });
      userService.getBalanceMyCashback.mockResolvedValue({
        userMyCashback: [
          {
            _id: 'mcb-1',
            buyerToken: 'bt_secret_value_1234',
            withdrawalPassword: 'hash',
            balance: 42,
          },
        ],
      });

      const [row] = (await service.getMyCashBackUser(
        '60583a4d1325b29fd914af5b',
        HQ_ACCESS,
      )) as Record<string, unknown>[];

      expect(row).not.toHaveProperty('buyerToken');
      expect(row).not.toHaveProperty('withdrawalPassword');
      expect(row.buyerTokenPreview).toBe('…1234');
      expect(JSON.stringify(row)).not.toContain('bt_secret');
    });

    describe('given a country token', () => {
      const TH_ACCESS = {
        scope: { kind: 'country' as const, countryCodes: ['TH'] },
        countrySet: ['TH'] as const,
      };
      const mcbId = '60583a4d1325b29fd914af5b';
      const findByIdReturning = (value: unknown) =>
        jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({
            lean: jest.fn().mockReturnValue({
              exec: jest.fn().mockResolvedValue(value),
            }),
          }),
        });
      const ownerFindOneReturning = (value: unknown) =>
        jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue(value),
          }),
        });

      it('getMyCashBackUser > given a MyCashback row linked to an in-scope member > then it returns the row', async () => {
        userMyCashbackModel.findById = findByIdReturning({ _id: mcbId });
        userModel.findOne = ownerFindOneReturning({ market: 'TH' });

        await expect(
          service.getMyCashBackUser(mcbId, TH_ACCESS),
        ).resolves.toEqual([{ _id: mcbId }]);
        expect(userModel.findOne).toHaveBeenCalledWith({
          mycashback_linked_ids: expect.anything(),
        });
      });

      it('getMyCashBackUser > given a MyCashback row linked to an out-of-scope member > then it refuses with 403', async () => {
        userMyCashbackModel.findById = findByIdReturning({ _id: mcbId });
        userModel.findOne = ownerFindOneReturning({ market: 'VN' });

        await expect(
          service.getMyCashBackUser(mcbId, TH_ACCESS),
        ).rejects.toBeInstanceOf(ForbiddenException);
      });

      it('getMyCashBackUser > given an unlinked MyCashback row > then it refuses with 403', async () => {
        userMyCashbackModel.findById = findByIdReturning({ _id: mcbId });
        userModel.findOne = ownerFindOneReturning(null);

        await expect(
          service.getMyCashBackUser(mcbId, TH_ACCESS),
        ).rejects.toBeInstanceOf(ForbiddenException);
      });

      it('getMyCashBackUser > given an app user id > then the user path is scope-checked', async () => {
        userMyCashbackModel.findById = findByIdReturning(null);
        userService.getBalanceMyCashback.mockResolvedValue({
          userMyCashback: null,
        });

        await expect(
          service.getMyCashBackUser(mcbId, TH_ACCESS),
        ).resolves.toEqual([]);
        expect(userService.getBalanceMyCashback).toHaveBeenCalledWith(
          mcbId,
          TH_ACCESS,
        );
      });
    });

    it('getMyCashBackUser > given a malformed id > then it returns [] without any lookup', async () => {
      userMyCashbackModel.findById = jest.fn();

      await expect(
        service.getMyCashBackUser('abc', HQ_ACCESS),
      ).resolves.toEqual([]);
      expect(userMyCashbackModel.findById).not.toHaveBeenCalled();
      expect(userService.getBalanceMyCashback).not.toHaveBeenCalled();
    });

    it('getMyCashBackUser > given an out-of-scope user > then the 403 is not swallowed', async () => {
      const TH_ACCESS = {
        scope: { kind: 'country' as const, countryCodes: ['TH'] },
        countrySet: ['TH'] as const,
      };
      userMyCashbackModel.findById = jest.fn().mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue(null),
          }),
        }),
      });
      userService.getBalanceMyCashback.mockRejectedValue(
        new ForbiddenException('out of scope'),
      );

      await expect(
        service.getMyCashBackUser('60583a4d1325b29fd914af5b', TH_ACCESS),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('listMyCashbackUsers', () => {
    beforeEach(() => {
      userMyCashbackModel.find = jest.fn();
      userMyCashbackModel.countDocuments = jest.fn();
      userMyCashbackModel.aggregate = jest.fn();
    });

    /**
     * The Linked / Unlinked status chip and its list filter both read
     * `users.mycashback_linked_ids` — the same authority the money path settles
     * against. Reporting an existing link is not creating one; account linking
     * is product-disabled and none of this writes.
     */
    describe('GoGoCash link status', () => {
      const LINKED_ID = '674c24ce20bb6a000bf147de';
      const UNLINKED_ID = '695d0e0ce1e210338c1d2d27';

      it('given a page containing a linked account > then only that row is stamped linked', async () => {
        userMyCashbackModel.find.mockReturnValue(
          makeQuery([{ _id: LINKED_ID }, { _id: UNLINKED_ID }]),
        );
        userMyCashbackModel.countDocuments.mockReturnValue(makeQuery(2));
        userModel.find = jest
          .fn()
          .mockReturnValue(
            makeQuery([
              { mycashback_linked_ids: [new Types.ObjectId(LINKED_ID)] },
            ]),
          );

        const result = await service.listMyCashbackUsers(undefined, HQ_ACCESS);

        // Scoped to the ids on THIS page, so cost does not grow with the total
        // number of links in the system.
        expect(userModel.find).toHaveBeenCalledWith({
          mycashback_linked_ids: {
            $in: [
              new Types.ObjectId(LINKED_ID),
              new Types.ObjectId(UNLINKED_ID),
            ],
          },
        });
        expect(result.data).toEqual([
          { _id: LINKED_ID, hasLinkedGoGoCashUser: true },
          { _id: UNLINKED_ID, hasLinkedGoGoCashUser: false },
        ]);
      });

      it('given status linked > then it filters to the linked id set', async () => {
        userMyCashbackModel.find.mockReturnValue(makeQuery([]));
        userMyCashbackModel.countDocuments.mockReturnValue(makeQuery(0));
        userModel.distinct = jest.fn().mockReturnValue(makeQuery([LINKED_ID]));

        await service.listMyCashbackUsers({ status: 'linked' }, HQ_ACCESS);

        expect(userModel.distinct).toHaveBeenCalledWith(
          'mycashback_linked_ids',
        );
        expect(userMyCashbackModel.find).toHaveBeenCalledWith({
          _id: { $in: [new Types.ObjectId(LINKED_ID)] },
        });
      });

      it('given status unlinked > then it excludes the linked id set', async () => {
        userMyCashbackModel.find.mockReturnValue(makeQuery([]));
        userMyCashbackModel.countDocuments.mockReturnValue(makeQuery(0));
        userModel.distinct = jest.fn().mockReturnValue(makeQuery([LINKED_ID]));

        await service.listMyCashbackUsers({ status: 'unlinked' }, HQ_ACCESS);

        expect(userMyCashbackModel.find).toHaveBeenCalledWith({
          _id: { $nin: [new Types.ObjectId(LINKED_ID)] },
        });
      });

      /**
       * Fails CLOSED. If no links exist, `linked` must return NOTHING rather
       * than degrade into an unfiltered list — an operator filtering for linked
       * accounts must never be handed every account instead.
       */
      it('given status linked and no links exist > then it matches nothing', async () => {
        userMyCashbackModel.find.mockReturnValue(makeQuery([]));
        userMyCashbackModel.countDocuments.mockReturnValue(makeQuery(0));
        userModel.distinct = jest.fn().mockReturnValue(makeQuery([]));

        await service.listMyCashbackUsers({ status: 'linked' }, HQ_ACCESS);

        expect(userMyCashbackModel.find).toHaveBeenCalledWith({
          _id: { $in: [] },
        });
      });

      /**
       * The two filters are separate parameters precisely so they can combine.
       * "unlinked AND banned" is the query an operator needs to find abandoned
       * accounts, and it must not collapse into one clause.
       */
      it('given status unlinked and banned > then both clauses are applied', async () => {
        userMyCashbackModel.find.mockReturnValue(makeQuery([]));
        userMyCashbackModel.countDocuments.mockReturnValue(makeQuery(0));
        userModel.distinct = jest.fn().mockReturnValue(makeQuery([LINKED_ID]));

        await service.listMyCashbackUsers(
          {
            status: 'unlinked',
            banned: 'banned',
          },
          HQ_ACCESS,
        );

        expect(userMyCashbackModel.find).toHaveBeenCalledWith({
          _id: { $nin: [new Types.ObjectId(LINKED_ID)] },
          banned: true,
        });
      });

      /**
       * An explicit ban filter is applied AFTER the legacy `status=active`
       * spelling of the same thing, so the dedicated parameter wins instead of
       * the two silently fighting over one clause.
       */
      it('given legacy status active and an explicit banned filter > then the explicit filter wins', async () => {
        userMyCashbackModel.find.mockReturnValue(makeQuery([]));
        userMyCashbackModel.countDocuments.mockReturnValue(makeQuery(0));

        await service.listMyCashbackUsers(
          {
            status: 'active',
            banned: 'banned',
          },
          HQ_ACCESS,
        );

        expect(userMyCashbackModel.find).toHaveBeenCalledWith({
          banned: true,
        });
      });

      /** Malformed legacy values must not become bogus ObjectIds. */
      it('given a malformed stored link id > then it is dropped from the filter', async () => {
        userMyCashbackModel.find.mockReturnValue(makeQuery([]));
        userMyCashbackModel.countDocuments.mockReturnValue(makeQuery(0));
        userModel.distinct = jest
          .fn()
          .mockReturnValue(makeQuery([LINKED_ID, 'not-an-object-id', null]));

        await service.listMyCashbackUsers({ status: 'linked' }, HQ_ACCESS);

        expect(userMyCashbackModel.find).toHaveBeenCalledWith({
          _id: { $in: [new Types.ObjectId(LINKED_ID)] },
        });
      });
    });

    it('listMyCashbackUsers > given defaults > then it pages with limit 12 and newest sort', async () => {
      const findQuery = makeQuery([{ _id: 'mcb-1' }]);
      userMyCashbackModel.find.mockReturnValue(findQuery);
      userMyCashbackModel.countDocuments.mockReturnValue(makeQuery(1));

      const result = await service.listMyCashbackUsers(undefined, HQ_ACCESS);

      expect(userMyCashbackModel.find).toHaveBeenCalledWith({});
      expect(findQuery.select).toHaveBeenCalledWith(
        '-withdrawalPassword -buyerToken',
      );
      expect(findQuery.sort).toHaveBeenCalledWith({ createdAt: -1 });
      expect(findQuery.skip).toHaveBeenCalledWith(0);
      expect(findQuery.limit).toHaveBeenCalledWith(12);
      expect(result).toEqual({
        status: 'success',
        // Stamped by `withGoGoCashLinkStatus`: false because no user in this
        // test links to it. The flag is always present so the client never has
        // to treat "absent" as a third state.
        data: [{ _id: 'mcb-1', hasLinkedGoGoCashUser: false }],
        pagination: { page: 1, limit: 12, total: 1, totalPages: 1 },
      });
    });

    it('listMyCashbackUsers > given search + banned status + name sort > then it builds the filter and sort', async () => {
      const findQuery = makeQuery([]);
      userMyCashbackModel.find.mockReturnValue(findQuery);
      userMyCashbackModel.countDocuments.mockReturnValue(makeQuery(0));

      await service.listMyCashbackUsers(
        {
          page: 2,
          limit: 20,
          search: 'a.*',
          sort: 'name',
          status: 'banned',
        },
        HQ_ACCESS,
      );

      expect(userMyCashbackModel.find).toHaveBeenCalledWith({
        banned: true,
        $or: [
          { email: { $regex: 'a\\.\\*', $options: 'i' } },
          { phoneNumber: { $regex: 'a\\.\\*', $options: 'i' } },
          { buyerId: { $regex: 'a\\.\\*', $options: 'i' } },
          { firstName: { $regex: 'a\\.\\*', $options: 'i' } },
          { lastName: { $regex: 'a\\.\\*', $options: 'i' } },
        ],
      });
      expect(findQuery.sort).toHaveBeenCalledWith({
        firstName: 1,
        lastName: 1,
        email: 1,
      });
      expect(findQuery.skip).toHaveBeenCalledWith(20);
      expect(findQuery.limit).toHaveBeenCalledWith(20);
    });

    it('listMyCashbackUsers > given balance sort > then it aggregates by summed balance amounts', async () => {
      const aggregateQuery = makeQuery([{ _id: 'mcb-rich' }]);
      userMyCashbackModel.aggregate.mockReturnValue(aggregateQuery);
      userMyCashbackModel.countDocuments.mockReturnValue(makeQuery(1));

      const result = await service.listMyCashbackUsers(
        {
          status: 'active',
          sort: 'balance',
          page: 2,
          limit: 5,
        },
        HQ_ACCESS,
      );

      expect(userMyCashbackModel.find).not.toHaveBeenCalled();
      expect(userMyCashbackModel.aggregate).toHaveBeenCalledWith([
        { $match: { banned: { $ne: true } } },
        {
          $addFields: {
            _balanceTotal: {
              $sum: {
                $map: {
                  input: { $ifNull: ['$balance', []] },
                  as: 'b',
                  in: { $ifNull: ['$$b.amount', 0] },
                },
              },
            },
          },
        },
        { $sort: { _balanceTotal: -1, createdAt: -1 } },
        { $skip: 5 },
        { $limit: 5 },
        {
          $project: {
            withdrawalPassword: 0,
            buyerToken: 0,
            _balanceTotal: 0,
          },
        },
      ]);
      expect(result).toEqual({
        status: 'success',
        data: [{ _id: 'mcb-rich', hasLinkedGoGoCashUser: false }],
        pagination: { page: 2, limit: 5, total: 1, totalPages: 1 },
      });
    });

    it('listMyCashbackUsers > given a 24-char hex search > then it matches _id and publisherId', async () => {
      const findQuery = makeQuery([]);
      userMyCashbackModel.find.mockReturnValue(findQuery);
      userMyCashbackModel.countDocuments.mockReturnValue(makeQuery(0));
      const hex = '507f1f77bcf86cd799439011';
      const objectId = new Types.ObjectId(hex);

      await service.listMyCashbackUsers({ search: hex }, HQ_ACCESS);

      expect(userMyCashbackModel.find).toHaveBeenCalledWith({
        $or: expect.arrayContaining([
          { _id: objectId },
          { publisherId: objectId },
        ]),
      });
    });

    it('listMyCashbackUsers > given a 12-char non-hex search > then it does not coerce ObjectId', async () => {
      const findQuery = makeQuery([]);
      userMyCashbackModel.find.mockReturnValue(findQuery);
      userMyCashbackModel.countDocuments.mockReturnValue(makeQuery(0));

      await service.listMyCashbackUsers({ search: 'abcdefghijkl' }, HQ_ACCESS);

      const filter = userMyCashbackModel.find.mock.calls[0][0] as {
        $or: Array<Record<string, unknown>>;
      };
      expect(filter.$or.some((clause) => '_id' in clause)).toBe(false);
      expect(filter.$or.some((clause) => 'publisherId' in clause)).toBe(false);
    });

    it('listMyCashbackUsers > given unknown sort > then it falls back to newest', async () => {
      const findQuery = makeQuery([]);
      userMyCashbackModel.find.mockReturnValue(findQuery);
      userMyCashbackModel.countDocuments.mockReturnValue(makeQuery(0));

      await service.listMyCashbackUsers({ sort: 'not-a-sort' }, HQ_ACCESS);

      expect(findQuery.sort).toHaveBeenCalledWith({ createdAt: -1 });
    });

    it('listMyCashbackUsers > given empty result set > then totalPages is 0', async () => {
      const findQuery = makeQuery([]);
      userMyCashbackModel.find.mockReturnValue(findQuery);
      userMyCashbackModel.countDocuments.mockReturnValue(makeQuery(0));

      const result = await service.listMyCashbackUsers(undefined, HQ_ACCESS);

      expect(result.pagination.totalPages).toBe(0);
    });
  });

  describe('updateConversionDataByConversionId', () => {
    // #5211 (founder, 2 Nov 2026): one switch stops every partner re-read.
    // These run as head office, which reads no stored row first (founder,
    // 4 Nov 2026); the admin's own markets are pinned in
    // update-conversion-own-markets.http.spec.ts.
    const SWITCH_BEFORE = process.env.INVOLVE_RECONCILIATION_ENABLED;
    beforeEach(() => {
      delete process.env.INVOLVE_RECONCILIATION_ENABLED;
    });
    afterEach(() => {
      if (SWITCH_BEFORE === undefined)
        delete process.env.INVOLVE_RECONCILIATION_ENABLED;
      else process.env.INVOLVE_RECONCILIATION_ENABLED = SWITCH_BEFORE;
    });

    it('updateConversionDataByConversionId > given a conversion id > then it delegates to the job service', async () => {
      jobService.syncConversionByConversionId.mockResolvedValue({ ok: true });

      const result = await service.updateConversionDataByConversionId(
        'CV-99',
        HQ_ACCESS,
      );

      expect(jobService.syncConversionByConversionId).toHaveBeenCalledWith(
        'CV-99',
      );
      expect(result).toEqual({ ok: true });
    });

    it('updateConversionDataByConversionId > given INVOLVE_RECONCILIATION_ENABLED=false > then it answers 403 in the month Apply words and never calls Involve (#5211)', async () => {
      process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';
      jobService.syncConversionByConversionId.mockResolvedValue({ fetched: 1 });

      const refusal: unknown = await service
        .updateConversionDataByConversionId('CV-99', HQ_ACCESS)
        .then(
          () => 'not refused',
          (error: unknown) => error,
        );

      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as ForbiddenException).getStatus()).toBe(403);
      expect((refusal as ForbiddenException).message).toBe(
        'Involve reconciliation is switched off on this server (INVOLVE_RECONCILIATION_ENABLED=false).',
      );
      expect(jobService.syncConversionByConversionId).not.toHaveBeenCalled();
    });

    it.each(['true', '1', '0', '', 'False', 'FALSE', ' false'])(
      'updateConversionDataByConversionId > given INVOLVE_RECONCILIATION_ENABLED=%p > then it still re-reads, since only the exact word false stops it (#5211)',
      async (value) => {
        process.env.INVOLVE_RECONCILIATION_ENABLED = value;
        jobService.syncConversionByConversionId.mockResolvedValue({
          fetched: 1,
        });

        await expect(
          service.updateConversionDataByConversionId('CV-99', HQ_ACCESS),
        ).resolves.toEqual({ fetched: 1 });
        expect(jobService.syncConversionByConversionId).toHaveBeenCalledWith(
          'CV-99',
        );
      },
    );

    it('updateConversionDataByConversionId > given the switch flips between calls > then each call reads it afresh (#5211)', async () => {
      jobService.syncConversionByConversionId.mockResolvedValue({ fetched: 1 });

      await service.updateConversionDataByConversionId('CV-1', HQ_ACCESS);
      process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';
      await expect(
        service.updateConversionDataByConversionId('CV-2', HQ_ACCESS),
      ).rejects.toBeInstanceOf(ForbiddenException);
      delete process.env.INVOLVE_RECONCILIATION_ENABLED;
      await service.updateConversionDataByConversionId('CV-3', HQ_ACCESS);

      expect(jobService.syncConversionByConversionId.mock.calls).toEqual([
        ['CV-1'],
        ['CV-3'],
      ]);
    });
  });

  // #3106 (founder approval 2026-10-21): the withdraw totals add the per-row
  // bank-transfer amount operators paste, so each leg is cut, never rounded,
  // and the totals are sums of those cut amounts.
  describe('getWithdrawSummary (#3106)', () => {
    it('getWithdrawSummary > given legs past 2 decimals > then totals the cut transfer amounts', async () => {
      const pendingId = new Types.ObjectId();
      const paidId = new Types.ObjectId();
      withdrawModel.find
        .mockReturnValueOnce(
          makeQuery([
            {
              _id: pendingId,
              status: 'pending',
              method: 'bank_transfer',
              amount_total: 264.557,
              withdraw_fee_final: 20,
              currency: 'THB',
              bank_name: 'KBANK',
              createdAt: new Date('2026-10-01T00:00:00.000Z'),
            },
            {
              _id: paidId,
              status: 'approved',
              method: 'bank_transfer',
              amount_total: 100.009,
              withdraw_fee_final: 20,
              currency: 'THB',
              bank_name: 'KBANK',
            },
          ]),
        )
        .mockReturnValueOnce(
          makeQuery([
            {
              parent_withdraw_id: pendingId,
              amount_total: 83.199,
              status: 'pending',
            },
          ]),
        );

      const summary = await service.getWithdrawSummary(undefined, HQ_ACCESS);

      expect(summary.pending).toMatchObject({ count: 1, totalThb: 327.74 });
      expect(summary.transferred).toMatchObject({ count: 1, totalThb: 80 });
      // The method frames split TRANSFERRED requests (#3523): the pending
      // row is in Pending, not in a method share.
      expect(summary.byMethod[0]).toMatchObject({
        key: 'bank',
        count: 1,
        totalThb: 80,
      });
    });

    it('getWithdrawSummary > given a PromptPay bank transfer > then it reads the stored bank_name and counts it as PromptPay (#3523)', async () => {
      withdrawModel.find
        .mockReturnValueOnce(
          makeQuery([
            {
              _id: new Types.ObjectId(),
              status: 'approved',
              method: 'bank_transfer',
              amount_total: 520,
              withdraw_fee_final: 20,
              currency: 'THB',
              bank_name: 'PromptPay (Phone)',
            },
            {
              _id: new Types.ObjectId(),
              status: 'paid',
              method: 'bank_transfer',
              amount_total: 220,
              withdraw_fee_final: 20,
              currency: 'THB',
              bank_name: 'Kasikorn Bank',
            },
            {
              _id: new Types.ObjectId(),
              status: 'pending',
              method: 'bank_transfer',
              amount_total: 1020,
              withdraw_fee_final: 20,
              currency: 'THB',
              bank_name: 'PromptPay (Citizen ID)',
              createdAt: new Date('2026-10-12T14:33:00.000Z'),
            },
          ]),
        )
        .mockReturnValueOnce(makeQuery([]));

      const summary = await service.getWithdrawSummary(undefined, HQ_ACCESS);

      expect(summary.pending).toMatchObject({
        count: 1,
        totalThb: 1000,
        oldestAt: '2026-10-12T14:33:00.000Z',
      });
      expect(summary.transferred).toMatchObject({ count: 2, totalThb: 700 });
      expect(summary.byMethod).toEqual([
        { key: 'bank', count: 1, totalThb: 200, approx: false },
        { key: 'promptpay', count: 1, totalThb: 500, approx: false },
        { key: 'crypto', count: 0, totalThb: 0, approx: false },
      ]);
      expect(
        withdrawModel.find.mock.results[0].value.select,
      ).toHaveBeenCalledWith(expect.stringContaining(' bank_name '));
    });

    // #4809: the totals leave a voided MyCashback half out (#810). The summary
    // keeps one half per parent and the last one read wins, so the pending
    // request's voided half comes back LAST; the transferred request's only
    // half is voided.
    it('getWithdrawSummary > given voided MyCashback halves > then the totals leave them out (#4809)', async () => {
      const pendingId = new Types.ObjectId();
      const paidId = new Types.ObjectId();
      const voidedAt = new Date('2026-10-30T00:00:00.000Z');
      withdrawModel.find
        .mockReturnValueOnce(
          makeQuery([
            {
              _id: pendingId,
              status: 'pending',
              method: 'bank_transfer',
              amount_total: 500,
              withdraw_fee_final: 10,
              currency: 'THB',
              bank_name: 'KBANK',
              createdAt: new Date('2026-10-01T00:00:00.000Z'),
            },
            {
              _id: paidId,
              status: 'approved',
              method: 'bank_transfer',
              amount_total: 500,
              withdraw_fee_final: 10,
              currency: 'THB',
              bank_name: 'KBANK',
            },
          ]),
        )
        .mockImplementationOnce(
          companionRead([
            {
              parent_withdraw_id: pendingId,
              amount_total: 40,
              status: 'pending',
              mycashback_voided_at: null,
            },
            {
              parent_withdraw_id: pendingId,
              amount_total: 25,
              status: 'pending',
              mycashback_voided_at: voidedAt,
            },
            {
              parent_withdraw_id: paidId,
              amount_total: 25,
              mycashback_voided_at: voidedAt,
            },
          ]),
        );

      const summary = await service.getWithdrawSummary(undefined, HQ_ACCESS);

      expect(summary.pending).toMatchObject({ count: 1, totalThb: 530 });
      expect(summary.transferred).toMatchObject({ count: 1, totalThb: 490 });
      expect(summary.byMethod[0]).toMatchObject({
        key: 'bank',
        count: 1,
        totalThb: 490,
      });
      expect(withdrawModel.find).toHaveBeenNthCalledWith(2, {
        parent_withdraw_id: { $in: [pendingId, paidId] },
        mycashback_voided_at: null,
      });
    });

    // #4809 LOW 3: the voided-halves case above gives the transferred parent
    // only a voided half, so skipping companions on settled rows still totals
    // 490. A live half on a settled parent pins transferred at 530 (the live
    // 40). Dropping the void clause lets the later voided 25 win, 515.
    it('getWithdrawSummary > given a settled parent with a live half > then transferred includes that half (#4809)', async () => {
      const settledId = new Types.ObjectId();
      const voidedAt = new Date('2026-10-30T00:00:00.000Z');
      withdrawModel.find
        .mockReturnValueOnce(
          makeQuery([
            {
              _id: settledId,
              status: 'approved',
              method: 'bank_transfer',
              amount_total: 500,
              withdraw_fee_final: 10,
              currency: 'THB',
              bank_name: 'KBANK',
            },
          ]),
        )
        .mockImplementationOnce(
          companionRead([
            {
              parent_withdraw_id: settledId,
              amount_total: 40,
              mycashback_voided_at: null,
            },
            {
              parent_withdraw_id: settledId,
              amount_total: 25,
              mycashback_voided_at: voidedAt,
            },
          ]),
        );

      const summary = await service.getWithdrawSummary(undefined, HQ_ACCESS);

      expect(summary.pending).toMatchObject({ count: 0, totalThb: 0 });
      expect(summary.transferred).toMatchObject({ count: 1, totalThb: 530 });
      expect(summary.byMethod[0]).toMatchObject({
        key: 'bank',
        count: 1,
        totalThb: 530,
      });
      expect(withdrawModel.find).toHaveBeenNthCalledWith(2, {
        parent_withdraw_id: { $in: [settledId] },
        mycashback_voided_at: null,
      });
    });

    // #4809, with the rule #4965 set for page 7: the Pending card adds what
    // ops still have to wire, so a pending request adds a live MyCashback half
    // only while the half's money is still to be sent too, as the list's
    // amount cell and the SLA reminder add it. A half rejected on its own is
    // back in the member's balance; one approved on its own has already left
    // GoGoCash. Transferred keeps a settled request's live half, as before.
    it('getWithdrawSummary > given pending requests whose halves were rejected or approved on their own > then Pending leaves those halves out and Transferred is unchanged (#4809, the #4965 rule)', async () => {
      const keptId = new Types.ObjectId();
      const rejectedHalfId = new Types.ObjectId();
      const approvedHalfId = new Types.ObjectId();
      const settledId = new Types.ObjectId();
      const request = (id: Types.ObjectId, status: string) => ({
        _id: id,
        status,
        method: 'bank_transfer',
        amount_total: 500,
        withdraw_fee_final: 10,
        currency: 'THB',
        bank_name: 'KBANK',
        createdAt: new Date('2026-10-01T00:00:00.000Z'),
      });
      const half = (parent: Types.ObjectId, status: string) => ({
        parent_withdraw_id: parent,
        amount_total: 40,
        status,
        mycashback_voided_at: null,
      });
      withdrawModel.find
        .mockReturnValueOnce(
          makeQuery([
            request(keptId, 'pending'),
            request(rejectedHalfId, 'pending'),
            request(approvedHalfId, ' Pending '),
            request(settledId, 'approved'),
          ]),
        )
        .mockImplementationOnce(
          companionRead([
            half(keptId, 'pending'),
            half(rejectedHalfId, 'rejected'),
            half(approvedHalfId, 'approved'),
            half(settledId, 'approved'),
          ]),
        );

      const summary = await service.getWithdrawSummary(undefined, HQ_ACCESS);

      // 530 + 490 + 490; with every live half it would be 1,590.
      expect(summary.pending).toMatchObject({ count: 3, totalThb: 1510 });
      expect(summary.transferred).toMatchObject({ count: 1, totalThb: 530 });
      // The read asks for each half's status; without it no half under a
      // pending request would add.
      expect(
        withdrawModel.find.mock.results[1].value.select,
      ).toHaveBeenCalledWith(expect.stringMatching(/(^| )status( |$)/));
    });
  });
});
