import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import mongoose, { type Connection } from 'mongoose';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import {
  asCaller,
  setStepClock,
} from 'src/admin/brand-grouping/testing/recording-kit';
import { rowChanges } from 'src/admin/brand-grouping/testing/recorded-effects';
import {
  rejectAtExec,
  withEnv,
} from 'src/admin/gogopass/testing/recorded-reads';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import {
  STEP_CLOCK,
  replaceRows,
  warmPool,
  wireCommands,
  type Row,
} from 'src/admin/money-operations/testing/recording-effects';
import {
  RewardKeyRefusal,
  RewardKeyRefusalSchema,
  RewardKeyRelease,
  RewardKeyReleaseSchema,
} from 'src/admin/rewards/schemas/reward-key.schema';
import { RolesGuard } from 'src/admin/roles.guard';
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { GoGoPassIndexReadinessService } from 'src/customer-billing/gogopass-index-readiness.service';
import { REVENUECAT_OPTIONS } from 'src/customer-billing/revenuecat.types';
import { InvolveService } from 'src/involve/involve.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { MarketAvailabilityService } from 'src/market-availability/market-availability.service';
import { NotificationService } from 'src/notification/notification.service';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { PlayIntegrityGuard } from 'src/play-integrity/play-integrity.guard';
import { PointService } from 'src/point/point.service';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  callLog,
  useRecordedApp,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from 'src/user/schemas/user-my-cashback.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { resetFxRatesCacheForTests } from 'src/utils/helper';

import { AdminMemberErasureService } from './admin-member-erasure.service';
import { Conversion, ConversionSchema } from './schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from './schemas/feeRate.schema';
import {
  GoGoPassBenefitRedemption,
  GoGoPassBenefitRedemptionSchema,
} from './schemas/gogopass-benefit-redemption.schema';
import { RewardList, RewardListSchema } from './schemas/rewardList.schema';
import {
  WithdrawFeeCouponRedemption,
  WithdrawFeeCouponRedemptionSchema,
} from './schemas/withdraw-fee-coupon-redemption.schema';
import {
  WithdrawFeeCoupon,
  WithdrawFeeCouponSchema,
} from './schemas/withdraw-fee-coupon.schema';
import { Withdraw, WithdrawSchema } from './schemas/withdraw.schema';
import {
  WithdrawMethod,
  WithdrawMethodSchema,
} from './schemas/withdrawMethod.schema';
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
import { UserContactOtpService } from './user-contact-otp.service';
import { WithdrawController } from './withdraw.controller';
import { MongoWithdrawReadAdapter } from './withdraw-read.mongo.adapter';
import { WithdrawReadPort } from './withdraw-read.port';
import { WITHDRAW_STORE_PORT_PROVIDER } from './withdraw-store.mongo.adapter';
import { WithdrawService } from './withdraw.service';

/**
 * #6405 Part 22a: what the member's five withdraw read and eligibility routes
 * answer, which driver commands they send and what they log, recorded on
 * today's code and a real MongoDB replica set before `withdraw.service.ts`
 * moves its reads behind `WithdrawReadPort` (Parts 24 and 25):
 *
 * - `POST /withdraw/check` -> `checkWithdraw` (the withdrawable balance, with
 *   the MyCashback balance it reads), projected by `toMemberCheckWithdraw`
 *   and `withPaidOnlyNotice`;
 * - `POST /withdraw/list-check` -> `listCheckWithdrawNew` with the member's
 *   status words, projected by `toMemberListCheck`;
 * - `POST /withdraw/check-my-cashback` -> `checkWithdrawMyCashback`;
 * - `GET /withdraw` -> `findAll`, projected by `toMemberWithdrawPage`;
 * - `GET /withdraw/detail/:id` -> `detailWithdraw` (with its `populate`),
 *   projected by `toMemberWithdrawDetail`.
 *
 * Part 22b records the fee preview, coupon and saved-method routes; Parts 23a
 * and 23b the create, signature and admin routes. The admin twins of these
 * reads (`check-admin`, `list-check-admin`, `check-my-cashback-admin`) are
 * not recorded here.
 *
 * `withdraw/` has no module this spec can boot (`WithdrawModule` imports the
 * Point ledger, Involve, users, e-mail and the rest), so
 * `WithdrawMemberRecordedModule` wires the real controller and service on
 * every model the service injects, and the real `AdminActivityService`.
 * Every other service the constructors take is a stand-in that records any
 * use and throws: none of these reads calls one, and the `outside` effect
 * shows it. The member guards (`FirebaseAuthGuard`, `TermsAcceptanceGuard`)
 * let the caller in as `{ sub }`; the guards of the routes not recorded here
 * are replaced too, so the module boots.
 *
 * The FX site is stubbed: `fetch` answers a fixed table per base (`FX_TABLES`)
 * and each step starts with an empty rate table, so the bases a step asks for
 * are in its `fx` effect, sorted (the reads ask for them together).
 *
 * KEPT, per step: the request, the status, the headers and the body (byte for
 * byte); every driver command on the service's collections, whole, a run of
 * reads in sorted order (`wireCommands`); every row change in the seeded
 * collections (none: the routes only read); every log line; the FX bases
 * asked for; and any stand-in call.
 *
 * Every row is synthetic (`testing/recorded-member-withdraw-rows.ts`). Each
 * step starts from the same seeds and its own clock (`STEP_CLOCK` plus its
 * number in minutes), so a step runs alone as well as in the whole file.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Withdraw.name, schema: WithdrawSchema },
      { name: FeeRate.name, schema: FeeRateSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: RewardList.name, schema: RewardListSchema },
      { name: Quest.name, schema: QuestSchema },
      { name: WithdrawMethod.name, schema: WithdrawMethodSchema },
      { name: UserMyCashback.name, schema: UserMyCashbackSchema },
      { name: WithdrawFeeCoupon.name, schema: WithdrawFeeCouponSchema },
      {
        name: WithdrawFeeCouponRedemption.name,
        schema: WithdrawFeeCouponRedemptionSchema,
      },
      {
        name: GoGoPassBenefitRedemption.name,
        schema: GoGoPassBenefitRedemptionSchema,
      },
      { name: Membership.name, schema: MembershipSchema },
      { name: WalletAdjustment.name, schema: WalletAdjustmentSchema },
      { name: RewardKeyRefusal.name, schema: RewardKeyRefusalSchema },
      { name: RewardKeyRelease.name, schema: RewardKeyReleaseSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
  ],
  controllers: [WithdrawController],
  providers: [
    WithdrawService,
    WITHDRAW_STORE_PORT_PROVIDER,
    // #6405 Part 25a: the balance gate's reads go through this port.
    { provide: WithdrawReadPort, useClass: MongoWithdrawReadAdapter },
    AdminActivityService,
    // #7389: AdminActivityService writes through this port.
    ADMIN_ACTIVITY_PORT_PROVIDER,
    ...outsideServices().providers,
  ],
})
class WithdrawMemberRecordedModule {}

/** Each stand-in logs here; the `outside` effect reads it per step. */
const OUTSIDE = callLog();

/**
 * Properties Nest and Jest read off a provider on their own (lifecycle hooks,
 * the thenable check, matchers): a stand-in has none of them.
 */
const NOT_A_CALL = new Set([
  'then',
  'constructor',
  'onModuleInit',
  'onApplicationBootstrap',
  'onModuleDestroy',
  'beforeApplicationShutdown',
  'onApplicationShutdown',
  'toJSON',
  'asymmetricMatch',
  '$$typeof',
  'nodeType',
  'inspect',
]);

/** A provider whose every property use is logged and fails the request. */
function standIn(name: string): object {
  return new Proxy(
    {},
    {
      get(_target, property) {
        if (typeof property !== 'string' || NOT_A_CALL.has(property)) {
          return undefined;
        }
        OUTSIDE.record(`${name}.${property}`);
        return () => {
          throw new Error(`${name}.${property} is a stand-in`);
        };
      },
    },
  );
}

function outsideServices() {
  const tokens: Array<[unknown, string]> = [
    [InvolveService, 'InvolveService'],
    [PointService, 'PointService'],
    [NotificationService, 'NotificationService'],
    [OpsAlertService, 'OpsAlertService'],
    [REVENUECAT_OPTIONS, 'REVENUECAT_OPTIONS'],
    [GoGoPassIndexReadinessService, 'GoGoPassIndexReadinessService'],
    [MarketAvailabilityService, 'MarketAvailabilityService'],
    [UserContactOtpService, 'UserContactOtpService'],
    [AdminMemberErasureService, 'AdminMemberErasureService'],
  ];
  return {
    providers: tokens.map(([provide, name]) => ({
      provide: provide as never,
      useValue: standIn(name),
    })),
  };
}

/**
 * The FX site's answer per base: plausible rates, so the fallback screen
 * keeps them, and none of them a round number, so a sum that converts shows
 * in its digits.
 */
const FX_TABLES: Record<string, Record<string, number>> = {
  USD: { USD: 1, THB: 32.4817, VND: 25431.5, CNY: 7.1043, EUR: 0.9213 },
  THB: { THB: 1, USD: 0.030787, VND: 782.95, CNY: 0.218716, EUR: 0.028364 },
  VND: { VND: 1, USD: 0.00003932, THB: 0.0012772, CNY: 0.00027935 },
  CNY: { CNY: 1, USD: 0.14076, THB: 4.57212, VND: 3579.75 },
  EUR: { EUR: 1, USD: 1.085423, THB: 35.2563 },
};
const FX_URL = /^https:\/\/api\.exchangerate-api\.com\/v4\/latest\/(\w+)$/;

type FxMode = 'up' | 'down';

/**
 * `fetch` answers from `FX_TABLES` while `mode()` is `up`, and fails while it
 * is `down` (the site is unreachable). The URLs asked for during a step are
 * its `fx` effect, sorted.
 */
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

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** Switches these reads look at: unset unless a step names one. */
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
const SEEDS: Record<SeedName, { model: string; rows: readonly Row[] }> = {
  users: { model: User.name, rows: USERS },
  feeRates: { model: FeeRate.name, rows: FEE_RATES },
  offers: { model: Offer.name, rows: OFFERS },
  conversions: { model: Conversion.name, rows: CONVERSIONS },
  withdrawals: { model: Withdraw.name, rows: WITHDRAWALS },
  adjustments: { model: WalletAdjustment.name, rows: ADJUSTMENTS },
  accounts: { model: UserMyCashback.name, rows: ACCOUNTS },
  methods: { model: WithdrawMethod.name, rows: METHODS },
};

type Opts = {
  /** Who calls: the member `n` (`hexOf.member(n)`), or a raw `sub`. */
  as?: number | { sub?: unknown };
  env?: Record<string, string | undefined>;
  /** Seeds this step replaces (`[]` empties a collection). */
  seeds?: Partial<Record<SeedName, Row[]>>;
  /** The listed calls of `model.method` reject with a store error. */
  fail?: { model: string; method: string; calls: number[] };
  fx?: FxMode;
};
type Step = [name: string, req: RecordedRequest, opts?: Opts];

const NO_FEE_ROW = { seeds: { feeRates: [] } } satisfies Opts;
const A_YEAR_ON = '2099-01-01T00:00:00.000Z';
/** Before every upsize purchase in the seeds, so only the window decides. */
const UPSIZE_FROM = '2026-10-01T00:00:00.000+07:00';

const STEPS: Step[] = [
  // POST /withdraw/check: the withdrawable balance.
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
    {
      as: 1,
      fail: { model: Conversion.name, method: 'aggregate', calls: [1] },
    },
  ],
  [
    '115-check-member-read-fails-500',
    check,
    { as: 1, fail: { model: User.name, method: 'findOne', calls: [1] } },
  ],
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

  // POST /withdraw/list-check: the wallet page, in the member's words.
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
    { as: 1, fail: { model: Withdraw.name, method: 'find', calls: [1] } },
  ],
  [
    '213-list-check-upsize-cap-enforced',
    listCheck,
    { as: 1, env: { UPSIZE_MAX_CAP_ENFORCE_FROM: UPSIZE_FROM } },
  ],

  // POST /withdraw/check-my-cashback: the linked MyCashback balance.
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
    {
      as: 1,
      fail: { model: UserMyCashback.name, method: 'find', calls: [1] },
    },
  ],

  // GET /withdraw: the member's withdrawal history.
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
  [
    '412-list-count-fails-500',
    list(),
    {
      as: 1,
      fail: { model: Withdraw.name, method: 'countDocuments', calls: [2] },
    },
  ],

  // GET /withdraw/detail/:id: one withdrawal.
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
    { as: 1, fail: { model: Withdraw.name, method: 'findOne', calls: [1] } },
  ],
];

describeLocalMongo(
  'member withdraw reads and eligibility, recorded responses (#6405 Part 22a)',
  () => {
    jest.setTimeout(120_000);
    let side: Connection;
    let fxMode: FxMode = 'up';
    const fx = fxSite(() => fxMode);
    const caller: Row = { sub: hexOf.member(1) };
    const sideConnection = (): Connection => side;
    const collectionOf = (model: string) =>
      connection().model(model).collection.collectionName;
    const seeded = () =>
      Object.values(SEEDS).map((seed) => collectionOf(seed.model));
    const everyCollection = () =>
      Object.values(connection().models).map(
        (model) => model.collection.collectionName,
      );
    const commands = wireCommands(() => connection(), everyCollection);

    const { replay, connection } = useRecordedApp(
      'withdraw-member-a',
      baseMongoUri!,
      {
        modules: [WithdrawMemberRecordedModule],
        guards: [
          FirebaseAuthGuard,
          TermsAcceptanceGuard,
          PlayIntegrityGuard,
          AuthAdminGuard,
          RolesGuard,
          RateLimitGuard,
        ],
        user: caller,
        mongo: { monitorCommands: true },
        env: SWITCHES,
        newRowsIn: [],
        effects: {
          commands,
          rows: rowChanges(sideConnection, seeded),
          logs: everyLogEffect(),
          fx: fx.source,
          outside: OUTSIDE.source,
        },
      },
    );

    beforeAll(async () => {
      side = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().db.databaseName),
          {
            autoIndex: false,
            autoCreate: false,
            serverSelectionTimeoutMS: 10_000,
          },
        )
        .asPromise();
      // Every unique index exists before a seed, so a row the real
      // collection could not hold is refused here.
      for (const seed of Object.values(SEEDS)) {
        await connection().model(seed.model).createIndexes();
      }
      await warmPool(connection());
      fx.install();
    });

    afterAll(async () => {
      await side?.close();
    });

    it('uses each step number once', () => {
      const numbers = STEPS.map(([name]) => /^\d+[a-z]?/.exec(name)?.[0]);
      expect(numbers.every(Boolean)).toBe(true);
      expect(new Set(numbers).size).toBe(numbers.length);
    });

    it.each(STEPS)('%s', async (name, req, opts = {}) => {
      setStepClock(name, STEP_CLOCK);
      for (const [key, seed] of Object.entries(SEEDS) as Array<
        [SeedName, (typeof SEEDS)[SeedName]]
      >) {
        await replaceRows(
          side,
          collectionOf(seed.model),
          opts.seeds?.[key] ?? seed.rows,
        );
      }
      fxMode = opts.fx ?? 'up';
      const spies: jest.SpyInstance[] = [];
      if (opts.fail) {
        spies.push(
          rejectAtExec(
            connection().model(opts.fail.model),
            opts.fail.method,
            opts.fail.calls,
            () => commands.quiet(4),
          ),
        );
      }
      const as =
        typeof opts.as === 'number'
          ? { sub: hexOf.member(opts.as) }
          : (opts.as ?? {});
      try {
        await withEnv(opts.env ?? {}, () =>
          asCaller(caller, as, () => replay(name, req)),
        );
      } finally {
        for (const spy of spies) spy.mockRestore();
        fxMode = 'up';
      }
    });
  },
);
