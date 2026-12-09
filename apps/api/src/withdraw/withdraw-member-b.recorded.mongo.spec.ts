import { HttpException, Module, UnauthorizedException } from '@nestjs/common';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import mongoose, { Types, type Connection } from 'mongoose';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  pinObjectIds,
  rowChanges,
} from 'src/admin/brand-grouping/testing/recorded-effects';
import {
  asCaller,
  atTheSeam,
  failCalls,
  setStepClock,
  type Around,
} from 'src/admin/brand-grouping/testing/recording-kit';
import {
  rejectAtExec,
  withEnv,
} from 'src/admin/gogopass/testing/recorded-reads';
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
  RewardKeyRelease,
} from 'src/admin/rewards/schemas/reward-key.schema';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { CountriesModule } from 'src/countries/countries.module';
import { CountriesService } from 'src/countries/countries.service';
import { GOGOPASS_REQUIRED_INDEXES } from 'src/customer-billing/gogopass-index.contract';
import { GoGoPassIndexReadinessService } from 'src/customer-billing/gogopass-index-readiness.service';
import { RevenueCatConfigurationModule } from 'src/customer-billing/revenuecat-configuration.module';
import { InvolveService } from 'src/involve/involve.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { MarketAvailabilityModule } from 'src/market-availability/market-availability.module';
import { NotificationService } from 'src/notification/notification.service';
import { Offer } from 'src/offer/schemas/offer.schema';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { PlayIntegrityGuard } from 'src/play-integrity/play-integrity.guard';
import { PointService } from 'src/point/point.service';
import { Quest } from 'src/point/schemas/quest.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  callLog,
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';

import { AdminMemberErasureService } from './admin-member-erasure.service';
import { Conversion } from './schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from './schemas/feeRate.schema';
import {
  GoGoPassBenefitRedemption,
  GoGoPassBenefitRedemptionSchema,
} from './schemas/gogopass-benefit-redemption.schema';
import { RewardList } from './schemas/rewardList.schema';
import { Withdraw, WithdrawSchema } from './schemas/withdraw.schema';
import {
  WithdrawFeeCoupon,
  WithdrawFeeCouponSchema,
} from './schemas/withdraw-fee-coupon.schema';
import {
  WithdrawFeeCouponRedemption,
  WithdrawFeeCouponRedemptionSchema,
} from './schemas/withdraw-fee-coupon-redemption.schema';
import {
  WithdrawMethod,
  WithdrawMethodSchema,
} from './schemas/withdrawMethod.schema';
import { UserContactOtpService } from './user-contact-otp.service';
import { WithdrawController } from './withdraw.controller';
import { WITHDRAW_READ_PORT_PROVIDER } from './withdraw-read.mongo.adapter';
import { WITHDRAW_STORE_PORT_PROVIDER } from './withdraw-store.mongo.adapter';
import { WithdrawService } from './withdraw.service';

/**
 * #6405 Part 22b: what the member fee preview, the fee coupon lookup and the
 * saved payout method routes of `WithdrawController` answer, which driver
 * commands they send, which rows they change and what they log, recorded on
 * today's code before `WithdrawService` moves behind the data-access layer
 * (Parts 24 and 25: `WithdrawReadPort`, `WithdrawMethodPort`).
 *
 * Routes: `POST /withdraw/preview-fee`, `POST /withdraw/coupons/lookup`,
 * `GET /withdraw/banks`, `POST /withdraw/methods`, `GET /withdraw/methods/:id`,
 * `GET /withdraw/methods-list`, `DELETE /withdraw/methods/:id` and
 * `PATCH /withdraw/methods/:id`. Part 22a records the balance and history
 * reads (`check`, `list-check`, `check-my-cashback`, `GET /withdraw`,
 * `detail/:id`).
 *
 * `WithdrawMemberBRecordedModule` wires the real controller and the real
 * `WithdrawService` with the eight models these routes read or write (`User`,
 * `Withdraw`, `FeeRate`, `WithdrawMethod`, `WithdrawFeeCoupon`,
 * `WithdrawFeeCouponRedemption`, `Membership`, `GoGoPassBenefitRedemption`),
 * and the real `CountriesModule`, `MarketAvailabilityModule` and
 * `RevenueCatConfigurationModule` (the GoGoPass index readiness check and the
 * RevenueCat options), which are already behind their own ports. Every guard
 * of the controller is replaced; the caller's `sub` is set per step.
 *
 * STAND-INS:
 * - `WithdrawService.checkWithdraw`, on the service under record. The fee
 *   preview calls it once, after the fee read, for the member's balance. It
 *   converts currencies through the live rate service and is Part 22a's
 *   subject, so each step answers its own balance (`gate`) and keeps what it
 *   was called with (`balanceGate`).
 * - Every other dependency of the service and the controller that these
 *   routes never reach (the eight other models, `InvolveService`,
 *   `PointService`, `AdminActivityService`, `NotificationService`,
 *   `OpsAlertService`, `UserContactOtpService`, `AdminMemberErasureService`):
 *   an empty object, so a call would fail the step loudly.
 *
 * KEPT, per step: the request, the status, the headers and the body (byte for
 * byte); every driver command on the eight collections, whole; every row
 * change of those collections (read through a second connection); every log
 * line; and the balance stand-in's calls.
 *
 * NOT RECORDED HERE: the payout-shadow histogram write a shadow validation
 * rejection makes (`PayoutShadowHistogramModule` is not wired, so the
 * validator only logs); it is a request-validation effect, not a
 * `WithdrawService` read or write.
 */

/** 6405, group 0x2b, then the member's number: the same id on every run. */
const memberId = (n: number) =>
  new Types.ObjectId(`64052b${n.toString(16).padStart(18, '0')}`);
const hex = (n: number) => memberId(n).toHexString();
const rowId = (group: number, n: number) =>
  new Types.ObjectId(
    `6405${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(18, '0')}`,
  );
const at = (iso: string) => new Date(iso);

/**
 * The row without its `undefined` keys: the driver would store each as
 * `null`, and a step named for an absent field must not read a null one.
 */
const absentKeysOut = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

// ── The balance stand-in ─────────────────────────────────────────────────

type Balance = { netAmountTHB?: unknown; netAmount?: unknown };
type Gate = Balance | (() => never);

const balanceGate = (() => {
  const calls = callLog();
  let script: Gate = {};
  return {
    calls: calls.source,
    install(service: WithdrawService, next: Gate = {}) {
      script = next;
      return jest.spyOn(service, 'checkWithdraw').mockImplementation((async (
        id: string,
        access?: unknown,
        fx?: unknown,
      ) => {
        calls.record('checkWithdraw', id ?? null, access ?? null, fx ?? null);
        if (typeof script === 'function') script();
        const answer = script as Balance;
        return {
          netAmountTHB: 'netAmountTHB' in answer ? answer.netAmountTHB : 1000,
          netAmount: 'netAmount' in answer ? answer.netAmount : 30,
        };
      }) as never);
    },
  };
})();

/** The balance gate refuses as the real one does for a member it cannot find. */
function gateRefusesMember(): never {
  throw new UnauthorizedException({ message: 'User not found' });
}

/** The balance gate refuses while the rate table cannot be read. */
function gateRefusesRates(): never {
  throw new HttpException(
    { code: 'FX_RATES_UNAVAILABLE', message: 'Rates are unavailable.' },
    503,
  );
}

/** The balance gate fails with an error that is not an HTTP answer. */
function gateBreaks(): never {
  throw new Error('mongo down');
}

// ── The module ───────────────────────────────────────────────────────────

const unused = {};
const unusedModels = [
  Offer.name,
  Conversion.name,
  RewardList.name,
  Quest.name,
  UserMyCashback.name,
  WalletAdjustment.name,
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
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Withdraw.name, schema: WithdrawSchema },
      { name: FeeRate.name, schema: FeeRateSchema },
      { name: WithdrawMethod.name, schema: WithdrawMethodSchema },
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
class WithdrawMemberBRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** The GoGoPass tier and product the RevenueCat options are booted with. */
const TIER = rowId(0xff, 1);
const PRODUCT = 'synthetic.gogopass.monthly';

// ── Seeds ────────────────────────────────────────────────────────────────

const STAMP = at('2099-01-01T05:00:00.000Z');

function member(n: number, extra: Row = {}): Row {
  return absentKeysOut({
    _id: memberId(n),
    id_firebase: `synthetic-firebase-uid-${n}`,
    username: `Synthetic Member ${n}`,
    market: 'TH',
    createdAt: STAMP,
    updatedAt: STAMP,
    ...extra,
  });
}

const USERS: Row[] = [
  member(1),
  member(2),
  member(3, { market: 'VN' }),
  member(4, { market: undefined }),
  member(5, { merged_into_user_id: memberId(1) }),
  // 6 to 11: GoGoPass members (see MEMBERSHIPS).
  member(6),
  member(7),
  member(8),
  member(9),
  member(10),
  member(11),
  member(12),
  member(13, { market: 'ZZ' }),
  member(14, { market: 'th' }),
  member(15, { market: 'PH' }),
];

/** A GoGoPass membership that qualifies for the waiver unless `extra` says otherwise. */
function gogopass(n: number, extra: Row = {}): Row {
  return absentKeysOut({
    _id: rowId(0x0d, n),
    user_id: memberId(n),
    tier_id: TIER,
    tier_assignment_started_at: at('2099-10-01T00:00:00.000Z'),
    status: 'active',
    start_date: at('2099-10-01T00:00:00.000Z'),
    end_date: at('2100-10-01T00:00:00.000Z'),
    source: 'revenuecat',
    provider_entitlement_id: 'gogopass',
    provider_environment: 'production',
    provider_product_id: PRODUCT,
    original_purchase_at: at('2099-10-01T00:00:00.000Z'),
    // An hour before the step clock: fresh (under 24 hours) for every step.
    last_verified_at: at('2099-11-15T04:00:00.000Z'),
    createdAt: STAMP,
    updatedAt: STAMP,
    ...extra,
  });
}

const MEMBERSHIPS: Row[] = [
  gogopass(6),
  gogopass(7),
  gogopass(8),
  gogopass(9, { last_verified_at: at('2099-11-13T05:00:00.000Z') }),
  gogopass(10, { benefits_terminated_at: at('2099-11-10T00:00:00.000Z') }),
  gogopass(11, {
    provider_entitlement_periods: [
      {
        start_date: at('2099-11-01T00:00:00.000Z'),
        end_date: at('2099-12-01T00:00:00.000Z'),
        tier_id: TIER,
        entitlement_id: 'gogopass',
        product_id: PRODUCT,
        environment: 'production',
      },
    ],
  }),
];

/** The benefit month of every GoGoPass member here (anchored 1 October). */
const THIS_MONTH = at('2099-11-01T00:00:00.000Z');
const LAST_MONTH = at('2099-10-01T00:00:00.000Z');

let waiverCount = 0;
function waiver(owner: number, slot: number, periodStart: Date): Row {
  waiverCount += 1;
  return {
    _id: rowId(0x0a, waiverCount),
    user_id: memberId(owner),
    membership_id: rowId(0x0d, owner),
    withdraw_id: rowId(0x09, waiverCount),
    benefit_key: 'withdraw_fee_waiver_v1',
    period_start: periodStart,
    period_end: at(
      periodStart === THIS_MONTH
        ? '2099-12-01T00:00:00.000Z'
        : '2099-11-01T00:00:00.000Z',
    ),
    slot,
    base_fee: 20,
    discount_amount: 20,
    final_fee: 0,
    policy_version: 'gogopass-v1',
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

const WAIVERS: Row[] = [
  // 6: last month's waiver does not count in this month.
  waiver(6, 1, LAST_MONTH),
  waiver(7, 1, THIS_MONTH),
  waiver(8, 1, THIS_MONTH),
  waiver(8, 2, THIS_MONTH),
];

let couponCount = 0;
function coupon(code: string, extra: Row = {}): Row {
  couponCount += 1;
  return absentKeysOut({
    _id: rowId(0x0e, couponCount),
    code,
    name: `Synthetic coupon ${code}`,
    discount_mode: 'fixed',
    discount_value: 5,
    currency: 'THB',
    start_at: at('2099-01-01T00:00:00.000Z'),
    end_at: at('2099-12-31T16:59:59.000Z'),
    disabled: false,
    quantity_used: 0,
    unlimited_quantity: true,
    usage_per_user: 1,
    applies_to: ['bank_transfer'],
    createdAt: STAMP,
    updatedAt: STAMP,
    ...extra,
  });
}

const COUPONS: Row[] = [
  coupon('FIXED5'),
  coupon('PERCENT3332', { discount_mode: 'percent', discount_value: 33.32 }),
  coupon('WAIVE', { discount_mode: 'waive', discount_value: 0 }),
  coupon('BIGFIX', { discount_value: 50 }),
  coupon('OFF', { disabled: true }),
  coupon('LATER', { start_at: at('2100-01-01T00:00:00.000Z') }),
  coupon('OVER', { end_at: at('2099-06-30T16:59:59.000Z') }),
  coupon('USEDUP', {
    unlimited_quantity: false,
    quantity: 10,
    quantity_used: 10,
  }),
  coupon('NOQTY', { unlimited_quantity: false, quantity: undefined }),
  coupon('ONCE'),
  coupon('THRICE', { usage_per_user: 3 }),
  coupon('USDONLY', { currency: 'USD', discount_value: 0.2 }),
  coupon('MINIPAY', { applies_to: ['minipay'] }),
  coupon('MIN500', { min_withdraw_amount: 500 }),
];
const couponIdOf = (code: string) =>
  COUPONS.find((row) => row.code === code)!._id;

let redemptionCount = 0;
function redemption(code: string, owner: number): Row {
  redemptionCount += 1;
  return {
    _id: rowId(0x08, redemptionCount),
    coupon_id: couponIdOf(code),
    user_id: memberId(owner),
    withdraw_id: rowId(0x07, redemptionCount),
    code,
    base_fee: 20,
    discount: 5,
    final_fee: 15,
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

const REDEMPTIONS: Row[] = [
  redemption('ONCE', 1),
  redemption('THRICE', 1),
  // Another member's uses never count against member 1.
  redemption('THRICE', 2),
  redemption('THRICE', 2),
  redemption('FIXED5', 2),
];

/** The fee document every step reads unless it gives its own. */
const FEE: Row = {
  _id: rowId(0x0f, 1),
  system: 10,
  store: 5,
  fee_withdraw_thb: 20,
  minimum_withdraw_thb: 100,
  fee_withdraw_usd: 0.5,
  minimum_withdraw_usd: 5,
  max_cap: 100,
  withdraw_regions: [
    {
      id: 'synthetic-rule-ph-usd',
      countryCode: 'PH',
      currency: 'USD',
      feeWithdraw: 0.25,
      minimumWithdraw: 2.5,
    },
  ],
  createdAt: STAMP,
  updatedAt: STAMP,
};
const fee = (extra: Row): Row => absentKeysOut({ ...FEE, ...extra });

const METHOD_STAMP = at('2099-02-01T05:00:00.000Z');
function method(n: number, owner: number, extra: Row = {}): Row {
  return absentKeysOut({
    _id: rowId(0x0c, n),
    user_id: memberId(owner),
    account_no: `${n}`.repeat(10).slice(0, 10),
    account_name: `Synthetic Holder ${owner}`,
    bank_name: 'Synthetic Bank',
    bank_code: '000',
    is_default: false,
    createdAt: METHOD_STAMP,
    updatedAt: METHOD_STAMP,
    __v: 0,
    ...extra,
  });
}

const METHODS: Row[] = [
  method(1, 1, { is_default: true }),
  method(2, 1),
  method(3, 2),
  // 4: flagged by a returned transfer (see WITHDRAWALS).
  method(4, 12, {
    account_no: '1234567890',
    is_default: true,
    needs_update_at: at('2099-11-01T05:00:00.000Z'),
    needs_update_reason: 'transfer_returned',
  }),
  // 5: a legacy row: no timestamps, no default flag, no version.
  method(5, 6, {
    createdAt: undefined,
    updatedAt: undefined,
    is_default: undefined,
    __v: undefined,
  }),
];
const methodHex = (n: number) => rowId(0x0c, n).toHexString();

function returned(n: number, owner: number, extra: Row = {}): Row {
  return absentKeysOut({
    _id: rowId(0x0b, n),
    user_id: memberId(owner),
    method: 'bank_transfer',
    status: 'returned',
    currency: 'THB',
    amount_total: 500,
    amount_net: 480,
    account_number: '123-456-7890',
    account_name: 'Synthetic Holder 12',
    bank_name: 'Synthetic Bank',
    createdAt: at('2099-10-20T05:00:00.000Z'),
    updatedAt: at('2099-10-21T05:00:00.000Z'),
    ...extra,
  });
}

const WITHDRAWALS: Row[] = [
  // 1: a returned transfer to method 4's account (no `return_fixed_at` key).
  returned(1, 12),
  // 2: its MyCashback half, which is fixed with it.
  returned(2, 12, {
    parent_withdraw_id: rowId(0x0b, 1),
    return_fixed_at: null,
  }),
  // 3: returned to another account: never this method's.
  returned(3, 12, { account_number: '5555555555' }),
  // 4: same account, flagged for the name only.
  returned(4, 12, {
    account_number: '1234567890',
    payout_correction_fields: ['account_name'],
    return_fixed_at: null,
  }),
  // 5: fixed already.
  returned(5, 12, { return_fixed_at: at('2099-11-02T05:00:00.000Z') }),
  // 6: another member's return to the same account number.
  returned(6, 2),
  // 7: paid, not returned.
  returned(7, 12, { status: 'paid' }),
];

// ── Steps ────────────────────────────────────────────────────────────────

type Fail = { model: string; method: string; nth?: number; atCall?: true };
type Opts = {
  /** The caller's `sub` (a member number, or any value as it is). */
  as?: number | Row;
  env?: Record<string, string | undefined>;
  gate?: Gate;
  /** The fee document, `null` for none. */
  fee?: Row | null;
  fail?: Fail;
  /** Another writer, or anything else, around the request. */
  around?: (handles: Handles) => Around;
  /** The GoGoPass index readiness check finds one index missing. */
  dropWaiverIndex?: true;
};
type Step = [name: string, req: RecordedRequest, opts?: Opts];
type Handles = { side: () => Connection; connection: () => Connection };

const preview = (body: Row): RecordedRequest => ({
  method: 'POST',
  path: '/withdraw/preview-fee',
  body,
});
const lookup = (body: Row): RecordedRequest => ({
  method: 'POST',
  path: '/withdraw/coupons/lookup',
  body,
});
const createMethod = (body: Row): RecordedRequest => ({
  method: 'POST',
  path: '/withdraw/methods',
  body,
});
const getMethod = (id: string): RecordedRequest => ({
  method: 'GET',
  path: `/withdraw/methods/${id}`,
});
const listMethods = (): RecordedRequest => ({
  method: 'GET',
  path: '/withdraw/methods-list',
});
const deleteMethod = (id: string): RecordedRequest => ({
  method: 'DELETE',
  path: `/withdraw/methods/${id}`,
});
const patchMethod = (id: string, body: Row): RecordedRequest => ({
  method: 'PATCH',
  path: `/withdraw/methods/${id}`,
  body,
});

const thb = (amount: number, extra: Row = {}) =>
  preview({ amount, currency: 'THB', method: 'bank_transfer', ...extra });
const withCoupon = (code: unknown, amount = 500) =>
  thb(amount, { coupon_code: code });

const fails = (
  model: string,
  methodName: string,
  nth = 1,
  atCall?: true,
): Opts => ({ fail: { model, method: methodName, nth, atCall } });

// D11: 24.958 and 97.87000000000012 are inputs of
// packages/contracts/src/money-vectors.json ("cut toward zero, positive" and
// "binary dust below a satang"); the minor units the rule gives are 2495 and
// 9787. 12.345678 is an input of "USD and dollar tokens, 6 decimals".
const LOW_MINIMUM = fee({ minimum_withdraw_thb: 10 });
const NO_MINIMUM = fee({ minimum_withdraw_thb: 0 });

const PREVIEW_STEPS: Step[] = [
  ['100-thai-member-previews-500-baht', thb(500)],
  [
    '101-no-currency-and-no-method-read-as-baht-by-bank-transfer',
    preview({ amount: 500 }),
  ],
  ['102-amount-equal-to-the-minimum-is-allowed', thb(100)],
  ['103-one-satang-under-the-minimum-is-refused', thb(99.99)],
  [
    '104-baht-amount-with-three-decimals-is-refused-before-any-read',
    thb(100.005),
  ],
  [
    '105-balance-is-cut-to-whole-satang-and-the-cut-balance-is-allowed',
    thb(24.95),
    { fee: LOW_MINIMUM, gate: { netAmountTHB: 24.958 } },
  ],
  [
    '106-one-satang-over-the-cut-balance-is-refused',
    thb(24.96),
    { fee: LOW_MINIMUM, gate: { netAmountTHB: 24.958 } },
  ],
  [
    '107-balance-with-binary-dust-allows-its-whole-satang',
    thb(97.87),
    { fee: LOW_MINIMUM, gate: { netAmountTHB: 97.87000000000012 } },
  ],
  ['108-amount-under-the-fee-is-refused', thb(10), { fee: NO_MINIMUM }],
  ['109-amount-equal-to-the-fee-receives-zero', thb(20), { fee: NO_MINIMUM }],
  [
    '110-no-fee-document-is-refused-before-the-balance-is-read',
    thb(500),
    { fee: null },
  ],
  [
    '111-fee-stored-as-text-is-read-as-a-number',
    thb(500),
    { fee: fee({ fee_withdraw_thb: '25', minimum_withdraw_thb: '100' }) },
  ],
  [
    '112-legacy-fee-row-with-no-baht-fields-reads-fee-and-minimum-zero',
    thb(5),
    {
      fee: fee({
        fee_withdraw_thb: undefined,
        minimum_withdraw_thb: undefined,
        withdraw_regions: undefined,
      }),
    },
  ],
  [
    '113-global-baht-fee-overrides-the-baht-scalar',
    thb(250),
    {
      fee: fee({
        global_withdraw_fee: 15,
        global_minimum_withdraw: 200,
        global_withdraw_currency: 'THB',
      }),
    },
  ],
  [
    '114-global-dollar-fee-does-not-touch-baht',
    thb(150),
    {
      fee: fee({
        global_withdraw_fee: 15,
        global_minimum_withdraw: 200,
        global_withdraw_currency: 'USD',
      }),
    },
  ],
  [
    '115-usdt-reads-the-dollar-fee-and-the-dollar-balance',
    preview({ amount: 10, currency: 'USDT', method: 'bank_transfer' }),
  ],
  [
    '116-dollar-amount-with-seven-decimals-is-refused-by-the-body-check',
    preview({ amount: 10.1234567, currency: 'USDC' }),
  ],
  [
    '117-usdc-equal-to-the-dollar-balance-is-allowed',
    preview({ amount: 12.345678, currency: 'USDC' }),
    { gate: { netAmount: 12.345678 } },
  ],
  [
    '118-usdc-one-millionth-over-the-dollar-balance-is-refused',
    preview({ amount: 12.345679, currency: 'USDC' }),
    { gate: { netAmount: 12.345678 } },
  ],
  [
    '119-vietnamese-member-on-dollars-reads-the-stablecoin-default',
    preview({ amount: 10, currency: 'USDT' }),
    { as: 3 },
  ],
  [
    '120-philippine-member-on-dollars-reads-its-region-rule',
    preview({ amount: 10, currency: 'USDT' }),
    { as: 15 },
  ],
  ['121-vietnamese-member-on-baht-reads-the-baht-scalar', thb(500), { as: 3 }],
  ['122-unknown-market-reads-the-scalar', thb(500), { as: 13 }],
  ['123-member-with-no-market-reads-thailand', thb(500), { as: 4 }],
  ['124-market-in-lower-case-reads-thailand', thb(500), { as: 14 }],
  [
    '125-a-thai-region-rule-is-never-read',
    thb(500),
    {
      fee: fee({
        withdraw_regions: [
          {
            id: 'synthetic-rule-th-thb',
            countryCode: 'TH',
            currency: 'THB',
            feeWithdraw: 99,
            minimumWithdraw: 1,
          },
        ],
      }),
    },
  ],
  [
    '126-a-method-other-than-bank-transfer-is-taken-as-text',
    thb(500, { method: 'promptpay' }),
  ],
  [
    '127-a-negative-amount-is-refused-by-the-body-check',
    preview({ amount: -1, currency: 'THB' }),
  ],
  ['128-a-body-key-not-in-the-form-is-refused', thb(500, { user_id: hex(2) })],
  [
    '129-member-with-no-account-gets-the-balance-the-gate-answers',
    thb(500),
    { as: 99 },
  ],
];

const PREVIEW_COUPON_STEPS: Step[] = [
  ['130-fixed-coupon-takes-5-baht-off', withCoupon('FIXED5')],
  ['131-percent-coupon-fee-is-cut-to-the-satang', withCoupon('PERCENT3332')],
  ['132-waive-coupon-leaves-no-fee', withCoupon('WAIVE')],
  ['133-coupon-larger-than-the-fee-leaves-zero', withCoupon('BIGFIX')],
  ['134-lower-case-code-is-the-stored-coupon', withCoupon('fixed5')],
  ['135-unknown-coupon-is-refused', withCoupon('NOSUCH')],
  ['136-disabled-coupon-is-refused', withCoupon('OFF')],
  ['137-coupon-not-started-is-refused', withCoupon('LATER')],
  ['138-expired-coupon-is-refused', withCoupon('OVER')],
  ['139-used-up-coupon-is-refused', withCoupon('USEDUP')],
  ['140-limited-coupon-with-no-quantity-reads-as-used-up', withCoupon('NOQTY')],
  ['141-coupon-the-member-has-used-is-refused', withCoupon('ONCE')],
  ['142-another-members-uses-do-not-count', withCoupon('THRICE')],
  ['143-dollar-coupon-on-baht-is-refused', withCoupon('USDONLY')],
  ['144-coupon-for-another-method-is-refused', withCoupon('MINIPAY')],
  ['145-coupon-minimum-raises-the-minimum', withCoupon('MIN500', 400)],
  ['146-empty-coupon-code-is-refused-by-the-body-check', withCoupon('')],
  ['147-null-coupon-code-reads-as-no-coupon', withCoupon(null)],
  [
    '148-a-coupon-wins-over-gogopass-and-the-membership-is-not-read',
    withCoupon('FIXED5'),
    { as: 6 },
  ],
];

const PREVIEW_GOGOPASS_STEPS: Step[] = [
  [
    '150-gogopass-member-gets-the-first-waiver-of-the-month',
    thb(500),
    { as: 6 },
  ],
  [
    '151-gogopass-member-with-one-waiver-used-gets-the-second',
    thb(500),
    { as: 7 },
  ],
  [
    '152-gogopass-member-with-both-waivers-used-pays-the-fee',
    thb(500),
    { as: 8 },
  ],
  [
    '153-gogopass-verified-more-than-a-day-ago-pays-the-fee',
    thb(500),
    { as: 9 },
  ],
  ['154-gogopass-whose-benefits-ended-pays-the-fee', thb(500), { as: 10 }],
  [
    '155-gogopass-entitlement-period-covering-today-gets-the-waiver',
    thb(500),
    { as: 11 },
  ],
  [
    '156-gogopass-waiver-is-baht-only',
    preview({ amount: 10, currency: 'USDT' }),
    { as: 6 },
  ],
  [
    '157-gogopass-member-with-no-fee-to-waive-pays-nothing',
    thb(500),
    { as: 6, fee: fee({ fee_withdraw_thb: 0 }) },
  ],
  [
    '158-gogopass-storage-not-ready-is-refused',
    thb(500),
    { as: 6, dropWaiverIndex: true },
  ],
];

const PREVIEW_FAILURE_STEPS: Step[] = [
  [
    '160-balance-gate-refusing-the-member-is-the-answer',
    thb(500),
    { gate: gateRefusesMember },
  ],
  [
    '161-balance-gate-refusing-with-a-code-is-the-answer',
    thb(500),
    { gate: gateRefusesRates },
  ],
  [
    '162-balance-gate-breaking-is-a-server-error',
    thb(500),
    { gate: gateBreaks },
  ],
  [
    '170-fee-read-failing-is-a-server-error',
    thb(500),
    fails(FeeRate.name, 'findOne'),
  ],
  [
    '171-coupon-read-failing-is-a-server-error',
    withCoupon('FIXED5'),
    fails(WithdrawFeeCoupon.name, 'findOne'),
  ],
  [
    '172-coupon-use-count-failing-is-a-server-error',
    withCoupon('FIXED5'),
    fails(WithdrawFeeCouponRedemption.name, 'countDocuments'),
  ],
  [
    '173-member-market-read-failing-is-a-server-error',
    thb(500),
    fails(User.name, 'findById'),
  ],
  [
    '174-membership-read-failing-is-a-server-error',
    thb(500),
    { as: 6, ...fails(Membership.name, 'findOne') },
  ],
  [
    '175-waiver-read-failing-is-a-server-error',
    thb(500),
    { as: 6, ...fails(GoGoPassBenefitRedemption.name, 'find') },
  ],
];

const LOOKUP_STEPS: Step[] = [
  ['200-active-coupon-is-answered', lookup({ code: 'FIXED5' })],
  ['201-lower-case-code-is-the-stored-coupon', lookup({ code: 'fixed5' })],
  ['202-member-with-one-use-of-three-has-two-left', lookup({ code: 'THRICE' })],
  [
    '203-percent-coupon-is-answered-with-its-mode',
    lookup({ code: 'PERCENT3332' }),
  ],
  ['204-dollar-coupon-is-answered', lookup({ code: 'USDONLY' })],
  ['205-unknown-code-is-refused', lookup({ code: 'NOSUCH' })],
  ['206-disabled-coupon-is-refused', lookup({ code: 'OFF' })],
  ['207-coupon-not-started-is-refused', lookup({ code: 'LATER' })],
  ['208-expired-coupon-is-refused', lookup({ code: 'OVER' })],
  ['209-used-up-coupon-is-refused', lookup({ code: 'USEDUP' })],
  ['210-coupon-the-member-has-used-is-refused', lookup({ code: 'ONCE' })],
  ['211-coupon-for-another-method-is-refused', lookup({ code: 'MINIPAY' })],
  [
    '212-code-with-a-symbol-is-refused-by-the-body-check',
    lookup({ code: 'FIXED-5' }),
  ],
  ['213-no-code-is-refused-by-the-body-check', lookup({})],
  [
    '214-no-member-id-counts-uses-under-a-minted-id',
    lookup({ code: 'FIXED5' }),
    { as: { sub: undefined } },
  ],
  [
    '215-member-id-that-is-not-an-id-is-a-server-error',
    lookup({ code: 'FIXED5' }),
    { as: { sub: 'not-an-id' } },
  ],
  [
    '216-coupon-read-failing-is-a-server-error',
    lookup({ code: 'FIXED5' }),
    fails(WithdrawFeeCoupon.name, 'findOne'),
  ],
  [
    '217-use-count-failing-is-a-server-error',
    lookup({ code: 'FIXED5' }),
    fails(WithdrawFeeCouponRedemption.name, 'countDocuments'),
  ],
];

const BANK_STEPS: Step[] = [
  ['300-the-bank-list', { method: 'GET', path: '/withdraw/banks' }],
];

const NEW_METHOD = {
  account_no: '8888888888',
  account_name: 'Synthetic New Holder',
  bank_name: 'Synthetic Bank',
  bank_code: '000',
  is_default: false,
};
const newMethod = (extra: Row = {}) =>
  createMethod({ ...NEW_METHOD, ...extra });

/** Another save of the same account lands between the check and the write. */
const rivalSave =
  ({ side, connection }: Handles): Around =>
  (go) =>
    atTheSeam(
      connection().model(WithdrawMethod.name),
      'create',
      () =>
        side()
          .collection(
            connection().model(WithdrawMethod.name).collection.collectionName,
          )
          .insertOne(
            method(9, 1, {
              account_no: NEW_METHOD.account_no,
              account_name: 'Synthetic Rival Holder',
            }),
          ),
      go,
    );

const CREATE_STEPS: Step[] = [
  ['400-member-saves-a-new-method', newMethod()],
  [
    '401-same-number-again-is-a-conflict',
    newMethod({ account_no: '1111111111' }),
  ],
  [
    '402-another-members-number-is-saved-for-this-member',
    newMethod({ account_no: '3333333333' }),
  ],
  [
    '403-number-with-dashes-and-spaces-is-saved-as-digits',
    newMethod({ account_no: '888-888 8888' }),
  ],
  [
    '404-number-sent-as-a-number-is-saved-as-text',
    newMethod({ account_no: 8888888888 }),
  ],
  [
    '405-number-with-letters-is-refused-by-the-body-check',
    newMethod({ account_no: '88888888AB' }),
  ],
  [
    '406-no-default-flag-is-refused-by-the-body-check',
    createMethod(absentKeysOut({ ...NEW_METHOD, is_default: undefined })),
  ],
  ['407-a-body-key-not-in-the-form-is-refused', newMethod({ user_id: hex(2) })],
  ['408-member-with-no-account-is-refused', newMethod(), { as: 99 }],
  ['409-merged-member-is-refused', newMethod(), { as: 5 }],
  ['410-vietnamese-member-has-no-bank-rail', newMethod(), { as: 3 }],
  ['411-unknown-market-has-no-bank-rail', newMethod(), { as: 13 }],
  ['412-member-with-no-market-saves-on-the-thai-rail', newMethod(), { as: 4 }],
  [
    '413-member-id-that-is-not-an-id-is-refused',
    newMethod(),
    { as: { sub: 'not-an-id' } },
  ],
  ['414-no-member-id-is-refused', newMethod(), { as: { sub: undefined } }],
  [
    '415-a-rival-save-between-the-check-and-the-write-is-a-conflict',
    newMethod(),
    { around: rivalSave },
  ],
  [
    '416-the-write-failing-is-a-server-error',
    newMethod(),
    fails(WithdrawMethod.name, 'create', 1, true),
  ],
  [
    '417-the-member-read-failing-is-a-server-error',
    newMethod(),
    fails(User.name, 'findOne', 1),
  ],
  [
    '418-the-merge-read-failing-is-a-server-error',
    newMethod(),
    fails(User.name, 'findOne', 2),
  ],
  [
    '419-the-duplicate-check-failing-is-a-server-error',
    newMethod(),
    fails(WithdrawMethod.name, 'findOne', 1),
  ],
  [
    '420-a-short-number-is-refused-when-validation-is-enforced',
    newMethod({ account_no: '12' }),
    { env: { WITHDRAW_PAYOUT_VALIDATION: 'enforce' } },
  ],
  [
    '421-a-short-number-is-logged-and-saved-while-validation-is-in-shadow',
    newMethod({ account_no: '12' }),
  ],
];

const READ_STEPS: Step[] = [
  ['500-own-method-is-answered-whole', getMethod(methodHex(1))],
  ['501-another-members-method-answers-nothing', getMethod(methodHex(3))],
  [
    '502-id-that-is-not-an-id-answers-nothing-without-a-read',
    getMethod('not-an-id'),
  ],
  [
    '503-id-in-capitals-is-the-same-method',
    getMethod(methodHex(1).toUpperCase()),
  ],
  [
    '504-legacy-method-is-answered-as-stored',
    getMethod(methodHex(5)),
    { as: 6 },
  ],
  [
    '505-the-read-failing-is-a-server-error',
    getMethod(methodHex(1)),
    fails(WithdrawMethod.name, 'findOne'),
  ],
  ['520-own-methods-in-stored-order', listMethods()],
  ['521-member-with-no-method-answers-an-empty-list', listMethods(), { as: 7 }],
  ['522-member-with-no-account-is-refused', listMethods(), { as: 99 }],
  [
    '523-member-id-that-is-not-an-id-is-a-server-error',
    listMethods(),
    { as: { sub: 'not-an-id' } },
  ],
  [
    '524-the-member-read-failing-is-a-server-error',
    listMethods(),
    fails(User.name, 'findOne'),
  ],
  [
    '525-the-list-read-failing-is-a-server-error',
    listMethods(),
    fails(WithdrawMethod.name, 'find'),
  ],
];

const DELETE_STEPS: Step[] = [
  ['540-own-method-is-deleted-and-answered', deleteMethod(methodHex(2))],
  [
    '541-another-members-method-is-kept-and-answers-nothing',
    deleteMethod(methodHex(3)),
  ],
  [
    '542-id-that-is-not-an-id-answers-nothing-without-a-write',
    deleteMethod('not-an-id'),
  ],
  [
    '543-no-member-id-deletes-nothing',
    deleteMethod(methodHex(2)),
    { as: { sub: undefined } },
  ],
  [
    '544-the-delete-failing-is-a-server-error',
    deleteMethod(methodHex(2)),
    fails(WithdrawMethod.name, 'findOneAndDelete'),
  ],
];

const EDIT = {
  account_no: '7777777777',
  account_name: 'Synthetic Holder Twelve',
  bank_name: 'Synthetic Bank',
  bank_code: '000',
  is_default: true,
};
const editOwn = (extra: Row = {}) =>
  patchMethod(methodHex(2), {
    ...EDIT,
    account_name: 'Synthetic Holder 1',
    ...extra,
  });
const editFlagged = (extra: Row = {}) =>
  patchMethod(methodHex(4), { ...EDIT, ...extra });

const EDIT_STEPS: Step[] = [
  ['560-own-method-is-edited-and-answered', editOwn()],
  ['561-another-members-method-is-not-found', patchMethod(methodHex(3), EDIT)],
  [
    '562-id-that-is-not-an-id-is-not-found-before-any-read',
    patchMethod('not-an-id', EDIT),
  ],
  [
    '563-number-of-another-own-method-is-a-conflict',
    editOwn({ account_no: '1111111111' }),
  ],
  [
    '564-edit-that-changes-number-and-name-fixes-every-return-and-clears-the-flag',
    editFlagged(),
    { as: 12 },
  ],
  [
    '565-edit-that-changes-only-the-number-keeps-the-flag',
    editFlagged({ account_name: 'Synthetic Holder 12' }),
    { as: 12 },
  ],
  [
    '566-same-number-with-dashes-fixes-nothing',
    editFlagged({
      account_no: '123-456-7890',
      account_name: 'Synthetic Holder 12',
    }),
    { as: 12 },
  ],
  [
    '567-a-field-missing-is-refused-by-the-body-check',
    patchMethod(methodHex(2), { account_name: 'Synthetic Holder 1' }),
  ],
  ['568-no-member-id-is-refused', editOwn(), { as: { sub: undefined } }],
  [
    '569-the-method-write-failing-is-a-server-error',
    editFlagged(),
    { as: 12, ...fails(WithdrawMethod.name, 'findOneAndUpdate') },
  ],
  [
    '570-the-return-write-failing-after-the-method-write-is-a-server-error',
    editFlagged(),
    { as: 12, ...fails(Withdraw.name, 'updateMany') },
  ],
  [
    '571-the-previous-method-read-failing-is-a-server-error',
    editFlagged(),
    { as: 12, ...fails(WithdrawMethod.name, 'findOne') },
  ],
  [
    '572-the-returns-read-failing-is-a-server-error',
    editFlagged(),
    { as: 12, ...fails(Withdraw.name, 'find') },
  ],
];

const STEPS: Step[] = [
  ...PREVIEW_STEPS,
  ...PREVIEW_COUPON_STEPS,
  ...PREVIEW_GOGOPASS_STEPS,
  ...PREVIEW_FAILURE_STEPS,
  ...LOOKUP_STEPS,
  ...BANK_STEPS,
  ...CREATE_STEPS,
  ...READ_STEPS,
  ...DELETE_STEPS,
  ...EDIT_STEPS,
];

const MODELS = [
  User.name,
  Withdraw.name,
  FeeRate.name,
  WithdrawMethod.name,
  WithdrawFeeCoupon.name,
  WithdrawFeeCouponRedemption.name,
  Membership.name,
  GoGoPassBenefitRedemption.name,
];

const WAIVER_INDEX = GOGOPASS_REQUIRED_INDEXES.find(
  (index) => index.name === 'gogopass_monthly_benefit_usage',
)!;

describeLocalMongo(
  'withdraw fee preview, coupon lookup and payout methods, recorded responses (#6405 Part 22b)',
  () => {
    const caller: Row = { sub: hex(1) };
    let side: Connection | undefined;
    const sideConnection = () => side!;
    const collectionOf = (model: string) =>
      connection().model(model).collection.collectionName;
    const collections = () => MODELS.map(collectionOf);
    const commands = wireCommands(() => connection(), collections);

    const { replay, connection, nestApp } = useRecordedApp(
      'withdraw-member-b',
      baseMongoUri!,
      {
        modules: [AdminGuardAccountsModule, WithdrawMemberBRecordedModule],
        guards: [
          FirebaseAuthGuard,
          TermsAcceptanceGuard,
          PlayIntegrityGuard,
          RateLimitGuard,
          AuthAdminGuard,
          RolesGuard,
        ],
        user: caller,
        mongo: { monitorCommands: true },
        bootstrapWork: [[CountriesService.prototype, 'seedCompiledCountries']],
        env: {
          WITHDRAW_PAYOUT_VALIDATION: undefined,
          CRON_ENABLED: undefined,
          REVENUECAT_ENTITLEMENTS_ENABLED: undefined,
          REVENUECAT_ENTITLEMENT_ID: undefined,
          REVENUECAT_GOGOPASS_TIER_ID: TIER.toHexString(),
          REVENUECAT_GOGOPASS_PRODUCT_IDS: PRODUCT,
          REVENUECAT_ACCEPTED_ENVIRONMENT: 'production',
          REVENUECAT_GOGOPASS_PILOT_USER_IDS: undefined,
          REVENUECAT_GOGOPASS_PURCHASE_OPENS_AT: undefined,
        },
        newRowsIn: [],
        effects: {
          commands,
          rows: rowChanges(sideConnection, collections),
          logs: everyLogEffect(),
          balanceGate: balanceGate.calls,
        },
      },
    );

    beforeAll(async () => {
      side = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().db!.databaseName),
          {
            autoIndex: false,
            autoCreate: false,
            serverSelectionTimeoutMS: 10_000,
          },
        )
        .asPromise();
      // Every index of these models exists before a seed (two are
      // `autoIndex: false` and built by migrations in production), so a row
      // the real collections could not hold is refused here.
      for (const model of MODELS) {
        await connection().model(model).createIndexes();
      }
      // The GoGoPass storage is ready, as the controlled migration leaves it.
      for (const required of GOGOPASS_REQUIRED_INDEXES) {
        try {
          await connection()
            .collection(required.collection)
            .createIndex(required.key as Record<string, 1 | -1>, {
              name: required.name,
              ...(required.unique ? { unique: true } : {}),
              ...(required.partialFilterExpression
                ? {
                    partialFilterExpression: {
                      ...required.partialFilterExpression,
                    },
                  }
                : {}),
            });
        } catch (error) {
          // A schema index with an accepted name already holds the key.
          if (![85, 86].includes((error as { code?: number }).code ?? 0)) {
            throw error;
          }
        }
      }
      await nestApp().get(GoGoPassIndexReadinessService).assertReady();
      await warmPool(connection());
    });

    afterAll(async () => {
      await side?.close();
    });

    it('uses each step number once', () => {
      const numbers = STEPS.map(([name]) => /^\d+/.exec(name)?.[0]);
      expect(numbers.every(Boolean)).toBe(true);
      expect(new Set(numbers).size).toBe(numbers.length);
    });

    it.each(STEPS)('%s', async (name, req, opts = {}) => {
      setStepClock(name, STEP_CLOCK);
      const seeds: Array<[string, Row[]]> = [
        [User.name, USERS],
        [Withdraw.name, WITHDRAWALS],
        [FeeRate.name, opts.fee === null ? [] : [opts.fee ?? FEE]],
        [WithdrawMethod.name, METHODS],
        [WithdrawFeeCoupon.name, COUPONS],
        [WithdrawFeeCouponRedemption.name, REDEMPTIONS],
        [Membership.name, MEMBERSHIPS],
        [GoGoPassBenefitRedemption.name, WAIVERS],
      ];
      for (const [model, rows] of seeds) {
        await replaceRows(side!, collectionOf(model), rows);
      }
      const waivers = side!.collection(
        collectionOf(GoGoPassBenefitRedemption.name),
      );
      if (opts.dropWaiverIndex) await waivers.dropIndex(WAIVER_INDEX.name);
      pinObjectIds();
      const as =
        opts.as === undefined
          ? {}
          : typeof opts.as === 'number'
            ? { sub: hex(opts.as) }
            : opts.as;
      const gate = balanceGate.install(
        nestApp().get(WithdrawService),
        opts.gate,
      );
      const fail = opts.fail;
      const spy = fail
        ? fail.atCall
          ? failCalls(connection().model(fail.model), fail.method, [
              fail.nth ?? 1,
            ])
          : rejectAtExec(connection().model(fail.model), fail.method, [
              fail.nth ?? 1,
            ])
        : undefined;
      const around: Around = opts.around
        ? opts.around({ side: sideConnection, connection })
        : (go) => go();
      try {
        await withEnv(opts.env ?? {}, () =>
          asCaller(caller, as, () => around(() => replay(name, req))),
        );
      } finally {
        spy?.mockRestore();
        gate.mockRestore();
        if (opts.dropWaiverIndex) {
          await waivers.createIndex(
            WAIVER_INDEX.key as Record<string, 1 | -1>,
            { name: WAIVER_INDEX.name },
          );
        }
      }
    });
  },
);
