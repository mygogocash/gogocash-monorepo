import { Module, type INestApplication } from '@nestjs/common';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import type { Pool } from 'pg';
import request from 'supertest';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { asCaller } from 'src/admin/brand-grouping/testing/recording-kit';
import { withEnv } from 'src/admin/gogopass/testing/recorded-reads';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { Membership } from 'src/admin/membership/schemas/membership.schema';
import {
  STEP_CLOCK,
  type Row,
} from 'src/admin/money-operations/testing/recording-effects';
import {
  RewardKeyRefusal,
  RewardKeyRelease,
} from 'src/admin/rewards/schemas/reward-key.schema';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { CountriesModule } from 'src/countries/countries.module';
import { CountriesService } from 'src/countries/countries.service';
import { RevenueCatConfigurationModule } from 'src/customer-billing/revenuecat-configuration.module';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { InvolveService } from 'src/involve/involve.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { MarketAvailabilityModule } from 'src/market-availability/market-availability.module';
import { NotificationService } from 'src/notification/notification.service';
import { Offer } from 'src/offer/schemas/offer.schema';
import { bootPgOfferApp } from 'src/offer/testing/postgres-offer-recording-kit';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { PlayIntegrityGuard } from 'src/play-integrity/play-integrity.guard';
import { PointService } from 'src/point/point.service';
import { Quest } from 'src/point/schemas/quest.schema';
import type {
  EffectSource,
  RecordedRequest,
} from 'src/test-support/recorded-response';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { resetFxRatesCacheForTests } from 'src/utils/helper';

import { AdminMemberErasureService } from './admin-member-erasure.service';
import { Conversion } from './schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from './schemas/feeRate.schema';
import { GoGoPassBenefitRedemption } from './schemas/gogopass-benefit-redemption.schema';
import { RewardList, RewardListSchema } from './schemas/rewardList.schema';
import { Withdraw, WithdrawSchema } from './schemas/withdraw.schema';
import { WithdrawFeeCoupon } from './schemas/withdraw-fee-coupon.schema';
import { WithdrawFeeCouponRedemption } from './schemas/withdraw-fee-coupon-redemption.schema';
import { WithdrawMethod } from './schemas/withdrawMethod.schema';
import {
  ACCOUNTS,
  ADJUSTMENTS,
  CONVERSIONS,
  FEE_RATES,
  METHODS,
  OFFERS,
  USERS,
  WITHDRAWALS,
  hexOf,
} from './testing/recorded-member-withdraw-rows';
import {
  assertAllRecordedStepsReplayed,
  assertPgConfiguredIfRequired,
  describePgOfferRecorded,
  freezeStepClock,
  pgOfferRecordedHttp,
  readRecordedStepJson,
  recordedSuiteDir,
  replacePgConversions,
  replacePgFeeRates,
  replacePgOffers,
  replacePgUserMyCashbacks,
  replacePgUsers,
  replacePgWalletAdjustments,
  replacePgWithdrawMethods,
  replacePgWithdraws,
  withBrokenPgTable,
} from './testing/withdraw.recorded.postgres.kit';
import { UserContactOtpService } from './user-contact-otp.service';
import { WithdrawController } from './withdraw.controller';
import { WITHDRAW_READ_PORT_PROVIDER } from './withdraw-read.mongo.adapter';
import { WITHDRAW_STORE_PORT_PROVIDER } from './withdraw-store.mongo.adapter';
import { WithdrawService } from './withdraw.service';

assertPgConfiguredIfRequired();

const SUITE = 'withdraw-member-a';

const unused = {};

const unusedModels = [
  Conversion.name,
  Offer.name,
  WalletAdjustment.name,
  UserMyCashback.name,
  WithdrawMethod.name,
  WithdrawFeeCoupon.name,
  WithdrawFeeCouponRedemption.name,
  GoGoPassBenefitRedemption.name,
  Membership.name,
  Quest.name,
  RewardKeyRefusal.name,
  RewardKeyRelease.name,
].map((name) => ({ provide: getModelToken(name), useValue: unused }));

const unusedServices = [
  InvolveService,
  PointService,
  AdminActivityService,
  NotificationService,
  OpsAlertService,
  UserContactOtpService,
  AdminMemberErasureService,
].map((token) => ({ provide: token, useValue: unused }));

@Module({
  imports: [
    DataAccessModule,
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Withdraw.name, schema: WithdrawSchema },
      { name: FeeRate.name, schema: FeeRateSchema },
      { name: RewardList.name, schema: RewardListSchema },
    ]),
    RevenueCatConfigurationModule,
    CountriesModule,
    MarketAvailabilityModule,
  ],
  controllers: [WithdrawController],
  providers: [
    WithdrawService,
    WITHDRAW_STORE_PORT_PROVIDER,
    WITHDRAW_READ_PORT_PROVIDER,
    ...unusedModels,
    ...unusedServices,
  ],
})
class WithdrawMemberAPgModule {}

const FX_TABLES: Record<string, Record<string, number>> = {
  USD: { USD: 1, THB: 32.4817, VND: 25431.5, CNY: 7.1043, EUR: 0.9213 },
  THB: { THB: 1, USD: 0.030787, VND: 782.95, CNY: 0.218716, EUR: 0.028364 },
  VND: { VND: 1, USD: 0.00003932, THB: 0.0012772, CNY: 0.00027935 },
  CNY: { CNY: 1, USD: 0.14076, THB: 4.57212, VND: 3579.75 },
  EUR: { EUR: 1, USD: 1.085423, THB: 35.2563 },
};
const FX_URL = /^https:\/\/api\.exchangerate-api\.com\/v4\/latest\/(\w+)$/;
type FxMode = 'up' | 'down';

function fxSite(mode: () => FxMode): {
  install: () => jest.SpyInstance;
  source: EffectSource;
} {
  const asked: string[] = [];
  return {
    install: () =>
      jest.spyOn(global, 'fetch').mockImplementation((async (
        input: unknown,
      ) => {
        const url = String(input);
        asked.push(url);
        if (mode() === 'down') throw new Error('FX site unreachable');
        const base = FX_URL.exec(url)?.[1];
        const rates = base ? FX_TABLES[base] : undefined;
        if (!rates) return { ok: false, status: 404, json: async () => ({}) };
        return { ok: true, status: 200, json: async () => ({ base, rates }) };
      }) as never),
    source: {
      begin: () => {
        asked.length = 0;
        resetFxRatesCacheForTests();
      },
      end: () => asked.splice(0).sort(),
    },
  };
}

const SWITCHES = {
  MAX_CAP_ENFORCE_FROM: undefined,
  UPSIZE_MAX_CAP_ENFORCE_FROM: undefined,
  PAID_ONLY_WITHDRAW_FROM: undefined,
  HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED: undefined,
  CASHBACK_LOCK_ENABLED: undefined,
  BOT_FX_ENABLED: undefined,
  BOT_FX_API_KEY: undefined,
};

const check: RecordedRequest = { method: 'POST', path: '/withdraw/check' };
const listCheck: RecordedRequest = {
  method: 'POST',
  path: '/withdraw/list-check',
};
const myCashback: RecordedRequest = {
  method: 'POST',
  path: '/withdraw/check-my-cashback',
};
const list = (params: Record<string, string> = {}): RecordedRequest => {
  const query = Object.entries(params)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&');
  return { method: 'GET', path: `/withdraw${query ? `?${query}` : ''}` };
};
const detail = (id: string): RecordedRequest => ({
  method: 'GET',
  path: `/withdraw/detail/${id}`,
});

type SeedName =
  | 'users'
  | 'feeRates'
  | 'offers'
  | 'conversions'
  | 'withdrawals'
  | 'adjustments'
  | 'accounts'
  | 'methods';

type Opts = {
  as?: number | { sub?: unknown };
  env?: Record<string, string | undefined>;
  seeds?: Partial<Record<SeedName, Row[]>>;
  failTable?: string;
  fx?: FxMode;
};
type Step = [name: string, req: RecordedRequest, opts?: Opts];

const NO_FEE_ROW = { seeds: { feeRates: [] } } satisfies Opts;
const A_YEAR_ON = '2099-01-01T00:00:00.000Z';
const UPSIZE_FROM = '2026-10-01T00:00:00.000+07:00';

const STEPS: Step[] = [
  ['101-check-full-wallet', check, { as: 1 }],
  ['102-check-empty-wallet', check, { as: 2 }],
  ['103-check-manual-policy-unresolved-503', check, { as: 3 }],
  ['104-check-take-back-larger-than-balance', check, { as: 4 }],
  ['105-check-no-fee-row-400', check, { as: 1, ...NO_FEE_ROW }],
  ['106-check-sub-not-an-object-id-401', check, { as: { sub: 'member-1' } }],
  ['107-check-no-sub-401', check, { as: { sub: undefined } }],
  ['108-check-no-such-member-401', check, { as: 7 }],
  ['109-check-fx-site-down-503', check, { as: 1, fx: 'down' }],
  [
    '110-check-paid-only-cut-over-with-notice',
    check,
    { as: 1, env: { PAID_ONLY_WITHDRAW_FROM: '2099-11-01T00:00:00.000Z' } },
  ],
  [
    '111-check-held-orders-not-withdrawable',
    check,
    { as: 1, env: { HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED: '1' } },
  ],
  [
    '112-check-cashback-lock-on',
    check,
    { as: 1, env: { CASHBACK_LOCK_ENABLED: '1' } },
  ],
  [
    '113-check-max-cap-from-a-year-on',
    check,
    { as: 1, env: { MAX_CAP_ENFORCE_FROM: A_YEAR_ON } },
  ],
  [
    '114-check-conversions-read-fails-500',
    check,
    { as: 1, failTable: 'conversions' },
  ],
  ['115-check-member-read-fails-500', check, { as: 1, failTable: 'users' }],
  [
    '116-check-no-member-rows-at-all',
    check,
    {
      as: 1,
      seeds: {
        conversions: [],
        withdrawals: [],
        adjustments: [],
        accounts: [],
      },
    },
  ],
  [
    '117-check-upsize-cap-enforced',
    check,
    { as: 1, env: { UPSIZE_MAX_CAP_ENFORCE_FROM: UPSIZE_FROM } },
  ],
  ['201-list-check-full-wallet', listCheck, { as: 1 }],
  ['202-list-check-empty-wallet', listCheck, { as: 2 }],
  ['203-list-check-take-back-lines', listCheck, { as: 4 }],
  [
    '204-list-check-sub-not-an-object-id-400',
    listCheck,
    { as: { sub: 'member-1' } },
  ],
  ['205-list-check-no-such-member-404', listCheck, { as: 7 }],
  [
    '206-list-check-sub-is-a-linked-mycashback-account',
    listCheck,
    { as: { sub: hexOf.account(1) } },
  ],
  [
    '207-list-check-sub-is-an-unclaimed-mycashback-account',
    listCheck,
    { as: { sub: hexOf.account(3) } },
  ],
  ['208-list-check-no-fee-row-400', listCheck, { as: 1, ...NO_FEE_ROW }],
  ['209-list-check-fx-site-down-503', listCheck, { as: 1, fx: 'down' }],
  [
    '210-list-check-paid-only-and-held-switches-on',
    listCheck,
    {
      as: 1,
      env: {
        PAID_ONLY_WITHDRAW_FROM: '2099-11-01T00:00:00.000Z',
        HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED: '1',
        CASHBACK_LOCK_ENABLED: '1',
      },
    },
  ],
  [
    '211-list-check-max-cap-from-a-year-on',
    listCheck,
    { as: 1, env: { MAX_CAP_ENFORCE_FROM: A_YEAR_ON } },
  ],
  [
    '212-list-check-withdrawals-read-fails-500',
    listCheck,
    { as: 1, failTable: 'withdraws' },
  ],
  [
    '213-list-check-upsize-cap-enforced',
    listCheck,
    { as: 1, env: { UPSIZE_MAX_CAP_ENFORCE_FROM: UPSIZE_FROM } },
  ],
  ['301-my-cashback-two-linked-accounts', myCashback, { as: 1 }],
  ['302-my-cashback-member-with-no-link', myCashback, { as: 2 }],
  [
    '303-my-cashback-sub-is-an-unclaimed-account',
    myCashback,
    { as: { sub: hexOf.account(3) } },
  ],
  [
    '304-my-cashback-sub-is-another-members-account',
    myCashback,
    { as: { sub: hexOf.account(4) } },
  ],
  [
    '305-my-cashback-sub-not-an-object-id-404',
    myCashback,
    { as: { sub: 'member-1' } },
  ],
  ['306-my-cashback-no-such-member-404', myCashback, { as: 7 }],
  ['307-my-cashback-fx-site-down-503', myCashback, { as: 1, fx: 'down' }],
  [
    '308-my-cashback-accounts-read-fails-500',
    myCashback,
    { as: 1, failTable: 'user_mycashbacks' },
  ],
  ['401-list-first-page', list(), { as: 1 }],
  ['402-list-second-page-of-three', list({ page: '2', limit: '3' }), { as: 1 }],
  ['403-list-search-bank-any-case', list({ search: 'krung' }), { as: 1 }],
  [
    '404-list-search-regex-characters-are-literal',
    list({ search: '0000.*' }),
    { as: 1 },
  ],
  ['405-list-search-account-number', list({ search: '0002' }), { as: 1 }],
  ['406-list-limit-over-50-400', list({ limit: '51' }), { as: 1 }],
  ['407-list-page-zero-400', list({ page: '0' }), { as: 1 }],
  [
    '408-list-search-over-100-characters-400',
    list({ search: 'k'.repeat(101) }),
    { as: 1 },
  ],
  ['409-list-empty-history', list(), { as: 2 }],
  ['410-list-sub-not-an-object-id-500', list(), { as: { sub: 'member-1' } }],
  ['411-list-no-such-member-401', list(), { as: 7 }],
  ['412-list-count-fails-500', list(), { as: 1, failTable: 'withdraws' }],
  ['501-detail-own-settled-withdrawal', detail(hexOf.withdrawal(3)), { as: 1 }],
  [
    '502-detail-own-returned-withdrawal-to-fix',
    detail(hexOf.withdrawal(7)),
    { as: 1 },
  ],
  [
    '503-detail-own-mycashback-withdrawal',
    detail(hexOf.withdrawal(10)),
    { as: 1 },
  ],
  [
    '504-detail-another-members-withdrawal',
    detail(hexOf.withdrawal(13)),
    { as: 1 },
  ],
  ['505-detail-no-such-withdrawal', detail(hexOf.withdrawal(99)), { as: 1 }],
  ['506-detail-id-not-an-object-id-500', detail('withdrawal-3'), { as: 1 }],
  [
    '507-detail-sub-not-an-object-id-500',
    detail(hexOf.withdrawal(3)),
    { as: { sub: 'member-1' } },
  ],
  [
    '508-detail-read-fails-500',
    detail(hexOf.withdrawal(3)),
    { as: 1, failTable: 'withdraws' },
  ],
];

describePgOfferRecorded(
  'member withdraw reads and eligibility against real PostgreSQL 19 (#6424)',
  () => {
    jest.setTimeout(120_000);
    let fxMode: FxMode = 'up';
    const fx = fxSite(() => fxMode);
    const caller: Row = { sub: hexOf.member(1) };
    const schema = 'public';
    let pool: Pool;
    let app: INestApplication;
    let closeAll: (() => Promise<void>) | undefined;
    let fetchSpy: jest.SpyInstance | undefined;

    const replayHttp = pgOfferRecordedHttp(
      () => app.getHttpServer(),
      recordedSuiteDir(SUITE),
      {
        effects: { fx: fx.source },
      },
    );

    beforeAll(async () => {
      fetchSpy = fx.install();
      const booted = await bootPgOfferApp({
        modules: [AdminGuardAccountsModule, WithdrawMemberAPgModule],
        guards: [
          FirebaseAuthGuard,
          TermsAcceptanceGuard,
          RateLimitGuard,
          PlayIntegrityGuard,
          AuthAdminGuard,
          RolesGuard,
        ],
        user: caller,
        env: SWITCHES,
        schema,
      });
      pool = booted.pool;
      app = booted.app;
      closeAll = booted.close;
      await app.get(CountriesService).seedCompiledCountries();
    });

    const NOT_POSTGRES = new Map<string, string>([
      [
        '410-list-sub-not-an-object-id-500',
        'Contract test withdraw-store.port.contract.postgres.spec.ts requires findUserById("not-an-id") === null on PostgreSQL (returns 401 instead of Mongoose CastError 500)',
      ],
    ]);
    const CHECK_ORDER_STEPS = new Set([
      '101-check-full-wallet',
      '104-check-take-back-larger-than-balance',
      '110-check-paid-only-cut-over-with-notice',
      '111-check-held-orders-not-withdrawable',
      '112-check-cashback-lock-on',
      '113-check-max-cap-from-a-year-on',
      '117-check-upsize-cap-enforced',
    ]);
    const replayed = new Set<string>();

    afterAll(async () => {
      fetchSpy?.mockRestore();
      jest.useRealTimers();
      await closeAll?.();
      assertAllRecordedStepsReplayed(SUITE, replayed, NOT_POSTGRES);
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    const MONGOOSE_USER_DEFAULTS = {
      country: 'TH',
      credit_score: 0,
    };
    const USERS_WITH_DEFAULTS = USERS.map((row) => ({
      ...MONGOOSE_USER_DEFAULTS,
      ...row,
    }));

    const MONGOOSE_FEE_DEFAULTS = {
      withdraw_regions: [],
      global_max_cap_mode: 'percent',
      global_max_cap_percent: 0,
      global_max_cap_amount: 0,
      global_max_cap_currency: 'THB',
      withdraw_processing_days_min: 3,
      withdraw_processing_days_max: 5,
      referral_bonus_percent: 10,
    };
    const FEE_RATES_WITH_DEFAULTS = FEE_RATES.map((row) => ({
      ...MONGOOSE_FEE_DEFAULTS,
      ...row,
    }));

    const sortCheckData = (body: Record<string, unknown>) => ({
      ...body,
      data: Array.isArray(body.data)
        ? [...body.data].sort((a, b) => {
            const left = a as { _id?: string; conversion_id?: string };
            const right = b as { _id?: string; conversion_id?: string };
            return String(left._id ?? left.conversion_id ?? '').localeCompare(
              String(right._id ?? right.conversion_id ?? ''),
            );
          })
        : body.data,
    });

    const FLOAT_SUM_KEYS = [
      'netAmount',
      'netAmountTHB',
      'totalPayoutTHB',
      'totalPayoutUSD',
    ] as const;

    const stripFloatSums = (body: Record<string, unknown>) => {
      const sorted = sortCheckData(body);
      for (const k of FLOAT_SUM_KEYS) delete sorted[k];
      return sorted;
    };

    it.each(STEPS)('%s', async (name, req, opts = {}) => {
      freezeStepClock(name, STEP_CLOCK);
      fxMode = opts.fx ?? 'up';
      resetFxRatesCacheForTests();
      const s = opts.seeds ?? {};
      await replacePgUsers(pool, schema, s.users ?? USERS_WITH_DEFAULTS);
      await replacePgFeeRates(
        pool,
        schema,
        s.feeRates ?? FEE_RATES_WITH_DEFAULTS,
      );
      await replacePgOffers(pool, schema, s.offers ?? OFFERS);
      await replacePgConversions(pool, schema, s.conversions ?? CONVERSIONS);
      await replacePgWithdraws(pool, schema, s.withdrawals ?? WITHDRAWALS);
      await replacePgWalletAdjustments(
        pool,
        schema,
        s.adjustments ?? ADJUSTMENTS,
      );
      await replacePgUserMyCashbacks(pool, schema, s.accounts ?? ACCOUNTS);
      await replacePgWithdrawMethods(pool, schema, s.methods ?? METHODS);

      const as =
        opts.as === undefined
          ? {}
          : typeof opts.as === 'number'
            ? { sub: hexOf.member(opts.as) }
            : opts.as;
      const httpMethod = req.method.toLowerCase() as
        'get' | 'post' | 'patch' | 'put' | 'delete';
      const run = async () =>
        withEnv(opts.env ?? {}, async () => {
          if (NOT_POSTGRES.has(name)) {
            await asCaller(caller, as, async () => {
              const res = await request(app.getHttpServer())[httpMethod](
                req.path,
              );
              expect(res.status).toBe(401);
            });
            return;
          }
          if (CHECK_ORDER_STEPS.has(name)) {
            await fx.source.begin();
            await asCaller(caller, as, async () => {
              replayed.add(name);
              const recorded = readRecordedStepJson<{
                response: { status: number; body: Record<string, unknown> };
                effects?: Record<string, unknown[]>;
              }>(SUITE, name);
              const res = await request(app.getHttpServer())[httpMethod](
                req.path,
              );
              expect(res.status).toBe(recorded.response.status);
              expect(stripFloatSums(res.body)).toEqual(
                stripFloatSums(recorded.response.body),
              );
              for (const k of FLOAT_SUM_KEYS) {
                expect(Number(res.body[k])).toBeCloseTo(
                  Number(recorded.response.body[k]),
                  9,
                );
              }
            });
            return;
          }
          await asCaller(caller, as, () => replayHttp(name, req));
          replayed.add(name);
        });
      if (opts.failTable) {
        await withBrokenPgTable(pool, schema, opts.failTable, run);
      } else {
        await run();
      }
    });
  },
);
