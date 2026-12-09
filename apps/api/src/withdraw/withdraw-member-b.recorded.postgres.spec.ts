import {
  HttpException,
  Module,
  UnauthorizedException,
  type INestApplication,
} from '@nestjs/common';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import request from 'supertest';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { pinObjectIds } from 'src/admin/brand-grouping/testing/recorded-effects';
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
import {
  callLog,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';

import { AdminMemberErasureService } from './admin-member-erasure.service';
import { Conversion } from './schemas/conversion.schema';
import { FeeRate } from './schemas/feeRate.schema';
import { GoGoPassBenefitRedemption } from './schemas/gogopass-benefit-redemption.schema';
import { RewardList } from './schemas/rewardList.schema';
import { Withdraw, WithdrawSchema } from './schemas/withdraw.schema';
import { WithdrawFeeCoupon } from './schemas/withdraw-fee-coupon.schema';
import { WithdrawFeeCouponRedemption } from './schemas/withdraw-fee-coupon-redemption.schema';
import { WithdrawMethod } from './schemas/withdrawMethod.schema';
import {
  assertAllRecordedStepsReplayed,
  assertPgConfiguredIfRequired,
  describePgOfferRecorded,
  freezeStepClock,
  pgOfferRecordedHttp,
  recordedSuiteDir,
  replacePgFeeCouponRedemptions,
  replacePgFeeCoupons,
  replacePgFeeRates,
  replacePgGoGoPassRedemptions,
  replacePgMemberships,
  replacePgUsers,
  replacePgWithdrawMethods,
  replacePgWithdraws,
  withBrokenPgTable,
  withRefusedPgWrites,
} from './testing/withdraw.recorded.postgres.kit';
import { UserContactOtpService } from './user-contact-otp.service';
import { WithdrawController } from './withdraw.controller';
import { WITHDRAW_READ_PORT_PROVIDER } from './withdraw-read.mongo.adapter';
import { WITHDRAW_STORE_PORT_PROVIDER } from './withdraw-store.mongo.adapter';
import { WithdrawService } from './withdraw.service';

assertPgConfiguredIfRequired();

const SUITE = 'withdraw-member-b';

const memberId = (n: number) =>
  new Types.ObjectId(`64052b${n.toString(16).padStart(18, '0')}`);
const hex = (n: number) => memberId(n).toHexString();
const rowId = (group: number, n: number) =>
  new Types.ObjectId(
    `6405${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(18, '0')}`,
  );
const at = (iso: string) => new Date(iso);

const absentKeysOut = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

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

function gateRefusesMember(): never {
  throw new UnauthorizedException({ message: 'User not found' });
}

function gateRefusesRates(): never {
  throw new HttpException(
    { code: 'FX_RATES_UNAVAILABLE', message: 'Rates are unavailable.' },
    503,
  );
}

function gateBreaks(): never {
  throw new Error('mongo down');
}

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
  FeeRate.name,
  WithdrawMethod.name,
  WithdrawFeeCoupon.name,
  WithdrawFeeCouponRedemption.name,
  GoGoPassBenefitRedemption.name,
  Membership.name,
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
class WithdrawMemberBPgModule {}

const TIER = rowId(0xff, 1);
const PRODUCT = 'synthetic.gogopass.monthly';

const STAMP = at('2099-01-01T05:00:00.000Z');

function member(n: number, extra: Row = {}): Row {
  return absentKeysOut({
    _id: memberId(n),
    id_firebase: `synthetic-firebase-uid-${n}`,
    username: `Synthetic Member ${n}`,
    country: 'TH',
    credit_score: 0,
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
  redemption('THRICE', 2),
  redemption('THRICE', 2),
  redemption('FIXED5', 2),
];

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
  global_max_cap_mode: 'percent',
  global_max_cap_percent: 0,
  global_max_cap_amount: 0,
  global_max_cap_currency: 'THB',
  withdraw_processing_days_min: 3,
  withdraw_processing_days_max: 5,
  referral_bonus_percent: 10,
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
  method(4, 12, {
    account_no: '1234567890',
    is_default: true,
    needs_update_at: at('2099-11-01T05:00:00.000Z'),
    needs_update_reason: 'transfer_returned',
  }),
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
  returned(1, 12),
  returned(2, 12, {
    parent_withdraw_id: rowId(0x0b, 1),
    return_fixed_at: null,
  }),
  returned(3, 12, { account_number: '5555555555' }),
  returned(4, 12, {
    account_number: '1234567890',
    payout_correction_fields: ['account_name'],
    return_fixed_at: null,
  }),
  returned(5, 12, { return_fixed_at: at('2099-11-02T05:00:00.000Z') }),
  returned(6, 2),
  returned(7, 12, { status: 'paid' }),
];

type PgFailSpec =
  | { kind: 'table'; table: string }
  | { kind: 'query'; match: string }
  | { kind: 'write'; table: string };

type Opts = {
  as?: number | Row;
  env?: Record<string, string | undefined>;
  gate?: Gate;
  fee?: Row | null;
  failPg?: PgFailSpec;
  rivalSave?: true;
  dropWaiverIndex?: true;
};
type Step = [name: string, req: RecordedRequest, opts?: Opts];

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

const failTable = (table: string): Opts => ({
  failPg: { kind: 'table', table },
});
const failQuery = (match: string): Opts => ({
  failPg: { kind: 'query', match },
});
const failWrite = (table: string): Opts => ({
  failPg: { kind: 'write', table },
});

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
  ['170-fee-read-failing-is-a-server-error', thb(500), failTable('fee_rates')],
  [
    '171-coupon-read-failing-is-a-server-error',
    withCoupon('FIXED5'),
    failTable('withdraw_fee_coupons'),
  ],
  [
    '172-coupon-use-count-failing-is-a-server-error',
    withCoupon('FIXED5'),
    failTable('withdraw_fee_coupon_redemptions'),
  ],
  [
    '173-member-market-read-failing-is-a-server-error',
    thb(500),
    failTable('users'),
  ],
  [
    '174-membership-read-failing-is-a-server-error',
    thb(500),
    { as: 6, ...failTable('memberships') },
  ],
  [
    '175-waiver-read-failing-is-a-server-error',
    thb(500),
    { as: 6, ...failQuery('SELECT slot') },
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
    failTable('withdraw_fee_coupons'),
  ],
  [
    '217-use-count-failing-is-a-server-error',
    lookup({ code: 'FIXED5' }),
    failTable('withdraw_fee_coupon_redemptions'),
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
    { rivalSave: true },
  ],
  [
    '416-the-write-failing-is-a-server-error',
    newMethod(),
    failWrite('withdraw_methods'),
  ],
  [
    '417-the-member-read-failing-is-a-server-error',
    newMethod(),
    failTable('users'),
  ],
  [
    '418-the-merge-read-failing-is-a-server-error',
    newMethod(),
    failTable('users'),
  ],
  [
    '419-the-duplicate-check-failing-is-a-server-error',
    newMethod(),
    failTable('withdraw_methods'),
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
    failTable('withdraw_methods'),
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
    failTable('users'),
  ],
  [
    '525-the-list-read-failing-is-a-server-error',
    listMethods(),
    failTable('withdraw_methods'),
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
    failTable('withdraw_methods'),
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
    { as: 12, ...failWrite('withdraw_methods') },
  ],
  [
    '570-the-return-write-failing-after-the-method-write-is-a-server-error',
    editFlagged(),
    { as: 12, ...failWrite('withdraws') },
  ],
  [
    '571-the-previous-method-read-failing-is-a-server-error',
    editFlagged(),
    { as: 12, ...failTable('withdraw_methods') },
  ],
  [
    '572-the-returns-read-failing-is-a-server-error',
    editFlagged(),
    { as: 12, ...failTable('withdraws') },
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

describePgOfferRecorded(
  'withdraw fee preview, coupon lookup and payout methods against real PostgreSQL 19 (#6424)',
  () => {
    jest.setTimeout(120_000);
    const caller: Row = { sub: hex(1) };
    const schema = 'public';
    let pool: Pool;
    let app: INestApplication;
    let closeAll: (() => Promise<void>) | undefined;
    let gateScript: Gate = {};
    let service: WithdrawService;

    const replayHttp = pgOfferRecordedHttp(
      () => app.getHttpServer(),
      recordedSuiteDir(SUITE),
      {
        effects: { balanceGate: balanceGate.calls },
      },
    );

    const ENV = {
      WITHDRAW_PAYOUT_VALIDATION: undefined,
      CRON_ENABLED: undefined,
      REVENUECAT_ENTITLEMENTS_ENABLED: undefined,
      REVENUECAT_ENTITLEMENT_ID: undefined,
      REVENUECAT_GOGOPASS_TIER_ID: TIER.toHexString(),
      REVENUECAT_GOGOPASS_PRODUCT_IDS: PRODUCT,
      REVENUECAT_ACCEPTED_ENVIRONMENT: 'production',
      REVENUECAT_GOGOPASS_PILOT_USER_IDS: undefined,
      REVENUECAT_GOGOPASS_PURCHASE_OPENS_AT: undefined,
    };

    const replayed = new Set<string>();
    const NOT_POSTGRES = new Map<string, string>([
      [
        '523-member-id-that-is-not-an-id-is-a-server-error',
        'Contract test withdraw-store.port.contract.postgres.spec.ts requires findUserById("not-an-id") === null on PostgreSQL (returns 401 instead of Mongoose CastError 500)',
      ],
    ]);

    beforeAll(async () => {
      const booted = await bootPgOfferApp({
        modules: [AdminGuardAccountsModule, WithdrawMemberBPgModule],
        guards: [
          FirebaseAuthGuard,
          TermsAcceptanceGuard,
          PlayIntegrityGuard,
          RateLimitGuard,
          AuthAdminGuard,
          RolesGuard,
        ],
        user: caller,
        env: ENV,
        schema,
      });
      pool = booted.pool;
      app = booted.app;
      closeAll = booted.close;
      service = app.get(WithdrawService);
      await app.get(CountriesService).seedCompiledCountries();
    });

    afterAll(async () => {
      jest.useRealTimers();
      await closeAll?.();
      assertAllRecordedStepsReplayed(SUITE, replayed, NOT_POSTGRES);
    });

    afterEach(() => {
      jest.restoreAllMocks();
      jest.useRealTimers();
    });

    it.each(STEPS)('%s', async (name, req, opts = {}) => {
      freezeStepClock(name, STEP_CLOCK);
      pinObjectIds();
      gateScript = opts.gate ?? {};
      balanceGate.install(service, gateScript);

      await replacePgUsers(pool, schema, USERS);
      await replacePgMemberships(pool, schema, MEMBERSHIPS);
      await replacePgGoGoPassRedemptions(pool, schema, WAIVERS);
      await replacePgFeeCoupons(pool, schema, COUPONS);
      await replacePgFeeCouponRedemptions(pool, schema, REDEMPTIONS);
      await replacePgFeeRates(
        pool,
        schema,
        opts.fee === null ? [] : [opts.fee ?? FEE],
      );
      await replacePgWithdrawMethods(pool, schema, METHODS);
      await replacePgWithdraws(pool, schema, WITHDRAWALS);

      const as =
        opts.as === undefined
          ? {}
          : typeof opts.as === 'number'
            ? { sub: hex(opts.as) }
            : opts.as;

      const origPoolQuery = pool.query.bind(pool) as (
        ...args: unknown[]
      ) => Promise<unknown>;
      let poolSpy: jest.SpyInstance | undefined;
      if (opts.rivalSave) {
        let injected = false;
        poolSpy = jest.spyOn(pool, 'query').mockImplementation((async (
          ...args: unknown[]
        ) => {
          const sql =
            typeof args[0] === 'string'
              ? args[0]
              : String((args[0] as { text?: string })?.text ?? '');
          const result = await origPoolQuery(...args);
          if (
            !injected &&
            sql.includes('SELECT id') &&
            sql.includes('withdraw_methods')
          ) {
            injected = true;
            await origPoolQuery(
              `INSERT INTO "${schema}".withdraw_methods (
                   id, user_id, account_no, account_name, bank_name, bank_code,
                   is_default, created_at, updated_at
                 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $9::timestamptz)`,
              [
                rowId(0x0c, 9).toHexString(),
                hex(1),
                NEW_METHOD.account_no,
                'Synthetic Rival Holder',
                'Synthetic Bank',
                '000',
                false,
                METHOD_STAMP.toISOString(),
                METHOD_STAMP.toISOString(),
              ],
            );
          }
          return result;
        }) as never);
      } else if (opts.failPg?.kind === 'query') {
        const needle = opts.failPg.match;
        poolSpy = jest.spyOn(pool, 'query').mockImplementation((async (
          ...args: unknown[]
        ) => {
          const sql =
            typeof args[0] === 'string'
              ? args[0]
              : String((args[0] as { text?: string })?.text ?? '');
          if (sql.includes(needle) && !sql.includes('pg_class')) {
            throw Object.assign(new Error('synthetic pg query failure'), {
              code: 'XX000',
            });
          }
          return origPoolQuery(...args);
        }) as never);
      }

      const execute = () =>
        withEnv(opts.env ?? {}, async () => {
          try {
            if (opts.dropWaiverIndex) {
              await origPoolQuery(
                `DROP INDEX IF EXISTS "${schema}".gogopass_monthly_benefit_usage`,
              );
            }
            if (NOT_POSTGRES.has(name)) {
              await asCaller(caller, as, async () => {
                const methodName = req.method.toLowerCase() as
                  'get' | 'post' | 'patch' | 'delete';
                const res = await request(app.getHttpServer())[methodName](
                  req.path,
                );
                expect(res.status).toBe(401);
              });
              return;
            }
            await asCaller(caller, as, () => replayHttp(name, req));
            replayed.add(name);
          } finally {
            poolSpy?.mockRestore();
            if (opts.dropWaiverIndex) {
              await origPoolQuery(
                `CREATE INDEX IF NOT EXISTS gogopass_monthly_benefit_usage ON "${schema}".gogopass_benefit_redemptions (user_id, benefit_key, period_start)`,
              );
            }
          }
        });

      if (opts.failPg?.kind === 'table') {
        await withBrokenPgTable(pool, schema, opts.failPg.table, execute);
      } else if (opts.failPg?.kind === 'write') {
        await withRefusedPgWrites(
          pool,
          schema,
          opts.failPg.table,
          null,
          execute,
        );
      } else {
        await execute();
      }
    });
  },
);
