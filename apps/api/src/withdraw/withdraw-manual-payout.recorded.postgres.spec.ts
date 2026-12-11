import { createHash } from 'node:crypto';

import { HttpException, Module, type INestApplication } from '@nestjs/common';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import type { Pool } from 'pg';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AdminActivityEvent } from 'src/admin/activity/schemas/admin-activity-event.schema';
import { pinObjectIds } from 'src/admin/brand-grouping/testing/recorded-effects';
import { asCaller } from 'src/admin/brand-grouping/testing/recording-kit';
import { withEnv } from 'src/admin/gogopass/testing/recorded-reads';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { Membership } from 'src/admin/membership/schemas/membership.schema';
import {
  STEP_CLOCK,
  fixedId,
  type Row,
} from 'src/admin/money-operations/testing/recording-effects';
import {
  RewardKeyRefusal,
  RewardKeyRelease,
} from 'src/admin/rewards/schemas/reward-key.schema';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { ReauthProofService } from 'src/auth/reauth-proof.service';
import { CountriesModule } from 'src/countries/countries.module';
import { CountriesService } from 'src/countries/countries.service';
import { GOGOPASS_REQUIRED_INDEXES } from 'src/customer-billing/gogopass-index.contract';
import { GoGoPassIndexReadinessService } from 'src/customer-billing/gogopass-index-readiness.service';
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
  insertPgWithdraw,
  pgOfferRecordedHttp,
  recordedSuiteDir,
  replacePgFeeRates,
  replacePgGoGoPassRedemptions,
  replacePgMarketAvailability,
  replacePgMemberships,
  replacePgUsers,
  replacePgWithdraws,
  withBrokenPgTable,
  withRefusedPgWrites,
} from './testing/withdraw.recorded.postgres.kit';
import { UserContactOtpService } from './user-contact-otp.service';
import {
  PayoutEvidenceOutcomeUnknownError,
  PayoutEvidenceRejectedError,
} from './withdraw-chain';
import { WithdrawController } from './withdraw.controller';
import { WITHDRAW_READ_PORT_PROVIDER } from './withdraw-read.mongo.adapter';
import { WITHDRAW_STORE_PORT_PROVIDER } from './withdraw-store.mongo.adapter';
import { WithdrawService } from './withdraw.service';

assertPgConfiguredIfRequired();

const SUITE = 'withdraw-manual-payout';

const memberId = (n: number) => fixedId(0x3a, n);
const hex = (n: number) => memberId(n).toHexString();
const withdrawalId = (n: number) => fixedId(0x3b, n);
const wid = (n: number) => withdrawalId(n).toHexString();
const at = (iso: string) => new Date(iso);

const wallet = (b: string) => `0x${b.repeat(20)}`;
const txHash = (b: string) => `0x${b.repeat(32)}`;

const CELO_CHAIN_ID = 42220;
const CELO_CONTRACT = wallet('c0');
const OTHER_CONTRACT = wallet('c1');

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
        calls.record(
          'checkWithdraw',
          id ?? null,
          access ?? null,
          fx && typeof fx === 'object' ? Object.keys(fx).sort() : null,
        );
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

function gateRefusesRates(): never {
  throw new HttpException(
    { code: 'FX_RATES_UNAVAILABLE', message: 'Rates are unavailable.' },
    503,
  );
}

type Receipt = 'ok' | 'unknown' | 'rejected';

const receiptRead = (() => {
  const calls = callLog();
  let script: Receipt = 'ok';
  return {
    calls: calls.source,
    install(service: WithdrawService, next: Receipt = 'ok') {
      script = next;
      return jest
        .spyOn(service, 'requireSuccessfulPayoutReceipt')
        .mockImplementation((async (
          chainId: number,
          hash: string,
          target?: string,
        ) => {
          calls.record(
            'requireSuccessfulPayoutReceipt',
            chainId,
            hash,
            target ?? null,
          );
          if (script === 'unknown') {
            throw new PayoutEvidenceOutcomeUnknownError(
              'The payout transaction has no mined receipt yet. The balance remains reserved for manual review.',
            );
          }
          if (script === 'rejected') {
            throw new PayoutEvidenceRejectedError(
              'The payout transaction failed on-chain. The withdrawal remains pending for manual review.',
            );
          }
          return { hash, status: 1 };
        }) as never);
    },
  };
})();

type Proof = 'spent' | 'refused';

const OUTSIDE = callLog();
const outside: { proof: Proof } = { proof: 'spent' };

const HASHED = new Set(['withdrawal_id_hash']);
const withoutHashes = (properties: unknown): unknown =>
  properties && typeof properties === 'object'
    ? Object.fromEntries(
        Object.entries(properties as Row).map(([key, value]) => [
          key,
          HASHED.has(key) ? '<hash>' : value,
        ]),
      )
    : properties;

const REAUTH_STAND_IN = {
  consume: async (input: Row) => {
    OUTSIDE.record('ReauthProofService.consume', input);
    return outside.proof === 'spent'
      ? { ok: true, method: 'passkey' }
      : { ok: false, reason: 'PROOF_INVALID' };
  },
};
const NOTIFICATION_STAND_IN = {
  dispatch: async (input: unknown) => {
    OUTSIDE.record('NotificationService.dispatch', input);
  },
};
const OPS_ALERT_STAND_IN = {
  dispatch: async (input: unknown) => {
    OUTSIDE.record('OpsAlertService.dispatch', input);
  },
};
const ANALYTICS_STAND_IN = {
  capture: async (event: string, actor: unknown, properties: unknown) => {
    OUTSIDE.record(
      'AnalyticsService.capture',
      event,
      actor,
      withoutHashes(properties),
    );
  },
};

const unused = {};
const unusedModels = [
  Offer.name,
  Conversion.name,
  RewardList.name,
  Quest.name,
  WithdrawMethod.name,
  UserMyCashback.name,
  WithdrawFeeCoupon.name,
  WithdrawFeeCouponRedemption.name,
  WalletAdjustment.name,
  RewardKeyRefusal.name,
  RewardKeyRelease.name,
  FeeRate.name,
  GoGoPassBenefitRedemption.name,
  Membership.name,
  AdminActivityEvent.name,
].map((name) => ({ provide: getModelToken(name), useValue: unused }));
const unusedServices = [
  InvolveService,
  PointService,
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
    AdminScopeModule,
    RevenueCatConfigurationModule,
    CountriesModule,
    MarketAvailabilityModule,
  ],
  controllers: [WithdrawController],
  providers: [
    WithdrawService,
    WITHDRAW_STORE_PORT_PROVIDER,
    WITHDRAW_READ_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    { provide: ReauthProofService, useValue: REAUTH_STAND_IN },
    { provide: NotificationService, useValue: NOTIFICATION_STAND_IN },
    { provide: OpsAlertService, useValue: OPS_ALERT_STAND_IN },
    { provide: AnalyticsService, useValue: ANALYTICS_STAND_IN },
    ...unusedModels,
    ...unusedServices,
  ],
})
class WithdrawManualPayoutPgModule {}

const TIER = fixedId(0xff, 1);
const PRODUCT = 'synthetic.gogopass.monthly';

const STAMP = at('2099-01-01T05:00:00.000Z');

const ADMIN_EMAIL = 'recorder@example.invalid';
const ADMIN: Row = {
  sub: 'recorder-admin',
  username: 'recorder@example.invalid',
  email: ADMIN_EMAIL,
  role: 'superadmin',
  scope: { kind: 'hq' },
};

function minipay(n: number, w: string, extra: Row = {}): Row {
  return member(n, { id_firebase: `minipay:${w}`, address: w, ...extra });
}

function member(n: number, extra: Row = {}): Row {
  return absentKeysOut({
    _id: memberId(n),
    id_firebase: `synthetic-firebase-uid-${n}`,
    username: `Synthetic Member ${n}`,
    email: `member.${n}@example.invalid`,
    country: 'TH',
    credit_score: 0,
    market: 'TH',
    createdAt: STAMP,
    updatedAt: STAMP,
    ...extra,
  });
}

const own = (n: number) => wallet(`a${n.toString(16)}`);
const W = {
  one: own(1),
  three: own(3),
  other: wallet('b1'),
  payee: wallet('b2'),
};

const USERS: Row[] = [
  minipay(1, own(1)),
  member(2),
  minipay(3, own(3), { sessions_revoked_at: at('2099-06-01T00:00:00.000Z') }),
  minipay(4, own(4), { email: undefined }),
  minipay(5, own(5), { merged_into_user_id: memberId(1) }),
  minipay(6, own(6), { wallet_frozen: true }),
  minipay(7, own(7)),
  minipay(8, own(8)),
  minipay(9, own(9)),
  minipay(10, own(10), { market: 'VN' }),
  minipay(11, own(11).toUpperCase().replace('0X', '0x')),
  minipay(12, own(12), { email: 'Recorder@Example.invalid' }),
  minipay(13, own(13), { email: '   ' }),
  ...[110, 112, 114, 116, 117, 118, 124, 125].map((n) => member(n)),
  member(120, { market: 'VN' }),
  member(123, { wallet_frozen: true }),
];

const MEMBERSHIPS: Row[] = [
  absentKeysOut({
    _id: fixedId(0x3d, 7),
    user_id: memberId(7),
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
  }),
];

const FEE: Row = {
  _id: fixedId(0x3c, 1),
  system: 10,
  store: 5,
  fee_withdraw_thb: 20,
  minimum_withdraw_thb: 100,
  fee_withdraw_usd: 0.5,
  minimum_withdraw_usd: 5,
  max_cap: 100,
  withdraw_regions: [],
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

function effectHash(effect: {
  address: string;
  amount: number;
  currency: string;
  chain?: string;
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        address: effect.address,
        amount: effect.amount,
        currency: effect.currency,
        method: 'minipay_manual',
        ...(effect.chain ? { chain: effect.chain } : {}),
      }),
    )
    .digest('hex');
}

const ROW_STAMP = at('2099-11-10T05:00:00.000Z');

function manualRow(n: number, owner: number, extra: Row = {}): Row {
  return absentKeysOut({
    _id: withdrawalId(n),
    user_id: memberId(owner),
    market: 'TH',
    status: 'pending',
    address: W.payee,
    account_name: `Synthetic Member ${owner}`,
    bank_name: '',
    account_number: '',
    tx_hash: '',
    tx_hash_record: '',
    percent_fee: 0,
    amount_total: 10,
    amount_net: 9.5,
    method: 'minipay_manual',
    currency: 'USDT',
    chain: 'CELO',
    conversion_id: [],
    mycashback_id: [],
    payout_correction_fields: [],
    chain_record_attempts: 0,
    flagged: false,
    mycashback_voided_at: null,
    mycashback_void_reason: null,
    rate: 0,
    withdraw_mode: 'manual',
    payout_address_differs_from_signin_wallet: true,
    withdraw_fee_base: 0.5,
    withdraw_fee_discount: 0,
    withdraw_fee_final: 0.5,
    createdAt: ROW_STAMP,
    updatedAt: ROW_STAMP,
    __v: 0,
    ...extra,
  });
}

function autoRow(n: number, owner: number, extra: Row = {}): Row {
  return manualRow(n, owner, {
    method: 'minipay',
    withdraw_mode: 'auto',
    chain: String(CELO_CHAIN_ID),
    tx_hash: `0x${n.toString(16).padStart(64, 'd')}`,
    authorization_chain_id: CELO_CHAIN_ID,
    authorization_contract: CELO_CONTRACT,
    payout_address_differs_from_signin_wallet: undefined,
    ...extra,
  });
}

const HASH = {
  paid: txHash('e1'),
  used: txHash('e2'),
  fresh: txHash('f1'),
  other: txHash('f2'),
};

const WITHDRAWALS: Row[] = [
  manualRow(1, 1, {
    status: 'paid',
    address: W.one,
    tx_hash: HASH.paid.replace('e1', 'e0'),
    payout_address_differs_from_signin_wallet: false,
    idempotency_key: 'recorded-key-spent',
    idempotency_effect_hash: effectHash({
      address: W.one,
      amount: 10,
      currency: 'USDT',
    }),
  }),
  manualRow(2, 8, { address: own(8) }),
  absentKeysOut({
    _id: withdrawalId(3),
    user_id: memberId(9),
    method: 'on_chain_signature',
    status: 'pending',
    chain: '56',
    currency: 'USDT',
    amount_total: 10,
    amount_net: 10,
    conversion_id: ['1'],
    mycashback_id: [],
    payout_correction_fields: [],
    authorization_slot_active: true,
    authorization_expires_at: at('2099-11-01T00:00:00.000Z'),
    createdAt: ROW_STAMP,
    updatedAt: ROW_STAMP,
  }),
  manualRow(10, 110),
  manualRow(11, 2, {
    status: 'paid',
    tx_hash: HASH.paid,
    paid_by: 'another-admin',
    paid_at: at('2099-11-11T05:00:00.000Z'),
  }),
  manualRow(12, 112, { mycashback_companion_amount: 3 }),
  absentKeysOut({
    ...manualRow(13, 112, {
      amount_total: 3,
      amount_net: 3,
      method: 'mycashback',
      withdraw_mode: undefined,
      chain: undefined,
      payout_address_differs_from_signin_wallet: undefined,
    }),
    parent_withdraw_id: withdrawalId(12),
  }),
  manualRow(14, 114, { mycashback_companion_amount: 3 }),
  manualRow(15, 2, { status: 'rejected' }),
  manualRow(16, 116, { mycashback_voided_at: at('2099-11-12T05:00:00.000Z') }),
  manualRow(17, 117, {
    payout_wallet_step_up_method: 'passkey',
    payout_wallet_cooldown_ends_at: at('2099-12-01T00:00:00.000Z'),
  }),
  manualRow(18, 118, {
    payout_wallet_step_up_method: 'passkey',
    payout_wallet_cooldown_ends_at: at('2099-11-01T00:00:00.000Z'),
  }),
  manualRow(19, 12),
  manualRow(20, 120, { market: 'VN' }),
  manualRow(21, 2, {
    method: 'bank_transfer',
    withdraw_mode: undefined,
    chain: undefined,
    currency: 'THB',
    address: '',
    account_number: '1234567890',
    bank_name: 'Synthetic Bank',
  }),
  manualRow(22, 3, { status: 'paid', tx_hash: HASH.used }),
  manualRow(23, 123),
  manualRow(24, 124, { currency: 'CUSD', amount_total: 5, amount_net: 4.75 }),
  manualRow(25, 125, { amount_total: 12.845678, amount_net: 12.345678 }),
  autoRow(30, 2),
  autoRow(31, 2, {
    status: 'approved',
    approved_by: 'another-admin',
    approved_at: at('2099-11-11T05:00:00.000Z'),
  }),
  autoRow(32, 2, { status: 'approved', mycashback_companion_amount: 2 }),
  autoRow(33, 2, { tx_hash: '' }),
  autoRow(34, 2, { address: 'not-an-address' }),
  autoRow(35, 2, { authorization_chain_id: 56 }),
  autoRow(36, 2, { authorization_contract: OTHER_CONTRACT }),
  autoRow(37, 2, { status: 'paid' }),
  autoRow(38, 2, { mycashback_voided_at: at('2099-11-12T05:00:00.000Z') }),
  autoRow(39, 12),
  autoRow(40, 120, { market: 'VN' }),
  autoRow(41, 2, { amount_net: 0 }),
  autoRow(42, 2, {
    authorization_chain_id: undefined,
    authorization_contract: undefined,
  }),
];

const paused = (market: string): Row => ({
  market,
  withdrawals_enabled: false,
  updated_at: STAMP,
  updated_by: 'synthetic-admin',
});

type PgHook =
  | { type: 'brokenTable'; table: string }
  | { type: 'refusedWrite'; table: string }
  | { type: 'failQuery'; match: string; match2?: string; nth?: number }
  | { type: 'rivalRequest' }
  | { type: 'rivalPaid'; hash: string };

type Opts = {
  as?: number | Row;
  env?: Record<string, string | undefined>;
  gate?: Gate;
  receipt?: Receipt;
  proof?: Proof;
  fee?: Row | null;
  availability?: Row[];
  pgHook?: PgHook;
};
type Step = [name: string, req: RecordedRequest, opts?: Opts];

const MANUAL = { address: W.one, currency: 'USDT', amount: 10 };
const manual = (
  key: string | null,
  extra: Row = {},
  body: Row = MANUAL,
): RecordedRequest => ({
  method: 'POST',
  path: '/withdraw/request-manual',
  ...(key === null ? {} : { headers: { 'idempotency-key': key } }),
  body: absentKeysOut({ ...body, ...extra }),
});

const TUPLE = {
  acknowledged_chain: 'CELO',
  acknowledged_currency: 'USDT',
  acknowledged_amount: 9.5,
  acknowledged_recipient: W.payee,
};
const markPaid = (
  id: string,
  extra: Row = {},
  hash: unknown = HASH.fresh,
): RecordedRequest => ({
  method: 'PATCH',
  path: `/withdraw/${id}/mark-paid`,
  body: absentKeysOut({ tx_hash: hash, ...TUPLE, ...extra }),
});
const approve = (id: string): RecordedRequest => ({
  method: 'PATCH',
  path: `/withdraw/${id}/approve`,
});

const mine = (n: number, key: string, extra: Row = {}): RecordedRequest =>
  manual(key, { address: own(n), ...extra });

const COUNTRY = (...codes: string[]): Row => ({
  scope: { kind: 'country', countryCodes: codes },
});

const REQUEST_STEPS: Step[] = [
  ['100-member-asks-for-10-usdt-to-its-sign-in-wallet', manual('k-100')],
  [
    '101-same-key-and-same-request-is-the-first-answer',
    manual('recorded-key-spent'),
  ],
  [
    '102-same-key-with-another-amount-is-a-conflict',
    manual('recorded-key-spent', { amount: 11 }),
  ],
  [
    '103-key-spent-on-the-account-it-merged-into-is-the-first-answer',
    manual('recorded-key-spent'),
    { as: 5 },
  ],
  ['104-no-key-is-refused', manual(null)],
  ['105-blank-key-is-refused', manual('   ')],
  ['106-key-with-a-space-inside-is-refused', manual('k 106')],
  ['107-key-of-129-characters-is-refused', manual('k'.repeat(129))],
  [
    '108-key-in-the-account-closure-space-is-refused',
    manual('account-closure:108'),
  ],
  ['109-usdc-is-saved', manual('k-109', { currency: 'USDC' })],
  ['110-cusd-is-saved-in-capitals', manual('k-110', { currency: 'cUSD' })],
  [
    '111-wallet-in-capitals-is-saved-lower-case',
    manual('k-111', { address: W.one.toUpperCase().replace('0X', '0x') }),
  ],
  ['112-celo-named-is-the-default-chain', manual('k-112', { chain: 'CELO' })],
  [
    '113-a-chain-not-configured-is-refused',
    manual('k-113', { chain: 'POLYGON' }),
  ],
  [
    '114-a-currency-not-offered-is-refused-by-the-body-check',
    manual('k-114', { currency: 'THB' }),
  ],
  [
    '115-an-address-that-is-not-an-address-is-refused-by-the-body-check',
    manual('k-115', { address: '0x1234' }),
  ],
  [
    '116-seven-decimals-are-refused-by-the-body-check',
    manual('k-116', { amount: 10.1234567 }),
  ],
  [
    '117-a-body-key-not-in-the-form-is-refused',
    manual('k-117', { user_id: hex(2) }),
  ],
  [
    '118-amount-equal-to-the-dollar-balance-is-allowed',
    manual('k-118', { amount: 12.345678 }),
    { gate: { netAmount: 12.345678 } },
  ],
  [
    '119-one-millionth-over-the-dollar-balance-is-refused',
    manual('k-119', { amount: 12.345679 }),
    { gate: { netAmount: 12.345678 } },
  ],
  [
    '120-amount-under-the-dollar-minimum-is-refused',
    manual('k-120', { amount: 4.99 }),
  ],
  [
    '121-amount-equal-to-the-dollar-minimum-is-allowed',
    manual('k-121', { amount: 5 }),
  ],
  [
    '122-amount-equal-to-the-fee-is-saved-with-a-net-of-zero',
    manual('k-122', { amount: 0.5 }),
    { fee: fee({ minimum_withdraw_usd: 0 }) },
  ],
  [
    '123-no-fee-document-is-refused-inside-the-lock',
    manual('k-123'),
    { fee: null },
  ],
  [
    '124-member-not-signing-in-with-minipay-is-paid-to-any-wallet',
    manual('k-124', { address: W.other }),
    { as: 2 },
  ],
  [
    '125-minipay-member-paid-to-another-wallet-is-refused-while-step-up-is-off',
    manual('k-125', { address: W.other }),
    { as: 3 },
  ],
  [
    '126-minipay-member-with-a-spent-proof-is-paid-to-another-wallet-after-a-cool-down',
    manual('k-126', { address: W.other, reauth_proof: 'synthetic-proof' }),
    { as: 3, env: { ADD_SIGN_IN_STEP_UP_ENABLED: '1' } },
  ],
  [
    '127-minipay-member-whose-proof-is-refused-is-refused',
    manual('k-127', { address: W.other, reauth_proof: 'synthetic-proof' }),
    { as: 3, env: { ADD_SIGN_IN_STEP_UP_ENABLED: '1' }, proof: 'refused' },
  ],
  [
    '128-minipay-member-with-no-proof-is-refused-after-the-proof-read',
    manual('k-128', { address: W.other }),
    { as: 3, env: { ADD_SIGN_IN_STEP_UP_ENABLED: '1' }, proof: 'refused' },
  ],
  [
    '129-sign-in-wallet-stored-in-capitals-is-the-same-wallet',
    mine(11, 'k-129'),
    { as: 11 },
  ],
  [
    '130-member-with-no-email-is-refused-inside-the-lock',
    mine(4, 'k-130'),
    { as: 4 },
  ],
  ['131-member-with-a-blank-email-is-refused', mine(13, 'k-131'), { as: 13 }],
  ['132-merged-member-is-refused', mine(5, 'k-132'), { as: 5 }],
  ['133-frozen-wallet-is-refused', mine(6, 'k-133'), { as: 6 }],
  ['134-member-with-no-account-is-refused', manual('k-134'), { as: 99 }],
  [
    '135-member-with-a-pending-manual-request-is-a-conflict',
    mine(8, 'k-135'),
    { as: 8 },
  ],
  [
    '136-member-with-an-expired-signature-on-an-unknown-chain-is-held',
    mine(9, 'k-136'),
    { as: 9 },
  ],
  ['137-gogopass-member-pays-the-dollar-fee', mine(7, 'k-137'), { as: 7 }],
  [
    '138-market-paused-by-its-availability-row-is-refused',
    mine(10, 'k-138'),
    { as: 10, availability: [paused('VN')] },
  ],
  [
    '139-another-market-paused-does-not-pause-this-one',
    manual('k-139'),
    { availability: [paused('VN')] },
  ],
  [
    '140-minipay-switched-off-is-refused-before-any-read',
    manual('k-140'),
    { env: { MINIPAY_ENABLED: undefined } },
  ],
  [
    '141-withdrawal-requests-switched-off-are-refused',
    manual('k-141'),
    { env: { WITHDRAWAL_REQUESTS_ENABLED: 'false' } },
  ],
  [
    '142-master-withdrawals-brake-refuses',
    manual('k-142'),
    { env: { WITHDRAWALS_ENABLED: 'false' } },
  ],
  [
    '143-balance-gate-refusing-with-a-code-is-the-answer',
    manual('k-143'),
    { gate: gateRefusesRates },
  ],
  [
    '144-a-rival-request-between-the-check-and-the-write-is-a-conflict',
    manual('k-144'),
    { pgHook: { type: 'rivalRequest' } },
  ],
  [
    '145-the-write-failing-rolls-back-and-is-a-server-error',
    manual('k-145'),
    { pgHook: { type: 'refusedWrite', table: 'withdraws' } },
  ],
  [
    '146-the-member-read-failing-is-a-server-error',
    manual('k-146'),
    { pgHook: { type: 'brokenTable', table: 'users' } },
  ],
  [
    '147-the-member-lock-failing-is-a-server-error',
    manual('k-147'),
    {
      pgHook: {
        type: 'failQuery',
        match: 'UPDATE',
        match2: 'withdraw_lock_seq',
      },
    },
  ],
  [
    '148-the-fee-read-failing-is-a-server-error',
    manual('k-148'),
    { pgHook: { type: 'brokenTable', table: 'fee_rates' } },
  ],
  [
    '149-the-spent-key-read-failing-is-a-server-error',
    manual('k-149'),
    { pgHook: { type: 'failQuery', match: 'idempotency_key' } },
  ],
];

const MARK_PAID_STEPS: Step[] = [
  ['300-admin-marks-a-manual-payout-paid', markPaid(wid(10))],
  [
    '301-hash-in-capitals-is-stored-lower-case',
    markPaid(wid(10), {}, HASH.fresh.toUpperCase().replace('0X', '0x')),
  ],
  [
    '302-paid-again-with-the-same-hash-is-the-stored-answer',
    markPaid(wid(11), {}, HASH.paid),
  ],
  [
    '303-paid-again-with-another-hash-is-a-conflict',
    markPaid(wid(11), {}, HASH.other),
  ],
  ['304-payout-with-its-mycashback-half-settles-both', markPaid(wid(12))],
  [
    '305-payout-whose-mycashback-half-is-missing-is-a-conflict',
    markPaid(wid(14)),
  ],
  ['306-rejected-withdrawal-is-a-conflict', markPaid(wid(15))],
  ['307-voided-withdrawal-is-a-conflict', markPaid(wid(16))],
  [
    '308-payout-to-another-wallet-inside-its-cool-down-is-a-conflict',
    markPaid(wid(17)),
  ],
  [
    '309-payout-to-another-wallet-after-its-cool-down-is-paid',
    markPaid(wid(18)),
  ],
  ['310-admin-paying-its-own-member-account-is-refused', markPaid(wid(19))],
  [
    '311-country-admin-outside-the-members-market-is-refused',
    markPaid(wid(20)),
    { as: COUNTRY('TH') },
  ],
  [
    '312-country-admin-of-the-members-market-pays',
    markPaid(wid(20)),
    { as: COUNTRY('VN') },
  ],
  ['313-bank-transfer-cannot-be-marked-paid', markPaid(wid(21))],
  [
    '314-hash-recorded-on-another-withdrawal-is-a-conflict',
    markPaid(wid(10), {}, HASH.used),
  ],
  [
    '315-hash-in-capitals-recorded-on-another-withdrawal-is-a-conflict',
    markPaid(wid(10), {}, HASH.used.toUpperCase().replace('0X', '0x')),
  ],
  ['316-frozen-members-payout-is-refused-at-the-lock', markPaid(wid(23))],
  [
    '317-cusd-acknowledged-in-lower-case-is-the-stored-currency',
    markPaid(wid(24), {
      acknowledged_currency: 'cUSD',
      acknowledged_amount: 4.75,
    }),
  ],
  [
    '318-net-with-six-decimals-acknowledged-exactly-is-paid',
    markPaid(wid(25), { acknowledged_amount: 12.345678 }),
  ],
  [
    '319-net-one-millionth-off-is-a-conflict',
    markPaid(wid(25), { acknowledged_amount: 12.345679 }),
  ],
  [
    '320-another-recipient-is-a-conflict',
    markPaid(wid(10), { acknowledged_recipient: W.other }),
  ],
  [
    '321-another-currency-is-a-conflict',
    markPaid(wid(10), { acknowledged_currency: 'USDC' }),
  ],
  [
    '322-another-chain-is-refused-by-the-body-check',
    markPaid(wid(10), { acknowledged_chain: 'POLYGON' }),
  ],
  [
    '323-hash-that-is-not-a-hash-is-refused-by-the-body-check',
    markPaid(wid(10), {}, '0x1234'),
  ],
  [
    '324-receipt-not-mined-yet-is-the-answer-and-nothing-changes',
    markPaid(wid(10)),
    { receipt: 'unknown' },
  ],
  [
    '325-receipt-failed-on-chain-is-the-answer-and-nothing-changes',
    markPaid(wid(10)),
    { receipt: 'rejected' },
  ],
  ['326-id-that-is-not-an-id-is-refused', markPaid('not-an-id')],
  ['327-no-such-withdrawal-is-not-found', markPaid(wid(99))],
  [
    '328-settlements-switched-off-are-refused-before-any-read',
    markPaid(wid(10)),
    { env: { WITHDRAWAL_SETTLEMENTS_ENABLED: 'false' } },
  ],
  [
    '329-admin-with-no-identity-is-refused',
    markPaid(wid(10)),
    { as: { sub: undefined } },
  ],
  [
    '330-another-admin-paying-it-first-with-the-same-hash-is-the-answer',
    markPaid(wid(10)),
    { pgHook: { type: 'rivalPaid', hash: HASH.fresh } },
  ],
  [
    '331-another-admin-paying-it-first-with-another-hash-is-a-conflict',
    markPaid(wid(10)),
    { pgHook: { type: 'rivalPaid', hash: HASH.other } },
  ],
  [
    '332-the-audit-write-failing-rolls-the-payout-back',
    markPaid(wid(12)),
    { pgHook: { type: 'refusedWrite', table: 'admin_activity_events' } },
  ],
  [
    '333-the-withdrawal-read-failing-is-a-server-error',
    markPaid(wid(10)),
    { pgHook: { type: 'brokenTable', table: 'withdraws' } },
  ],
  [
    '334-the-status-write-failing-is-a-server-error',
    markPaid(wid(10)),
    { pgHook: { type: 'failQuery', match: 'UPDATE', match2: 'withdraws' } },
  ],
  [
    '335-the-half-settle-failing-rolls-the-payout-back',
    markPaid(wid(12)),
    {
      pgHook: {
        type: 'failQuery',
        match: 'UPDATE',
        match2: 'parent_withdraw_id',
      },
    },
  ],
];

const APPROVE_STEPS: Step[] = [
  [
    '400-pending-automatic-payout-with-a-good-receipt-is-held-for-review',
    approve(wid(30)),
  ],
  ['401-approved-again-is-the-stored-answer', approve(wid(31))],
  [
    '402-approved-whose-mycashback-half-is-missing-is-a-conflict',
    approve(wid(32)),
  ],
  ['403-no-payout-hash-is-a-conflict', approve(wid(33))],
  ['404-recipient-that-is-not-an-address-is-held', approve(wid(34))],
  ['405-chain-not-configured-is-held', approve(wid(35))],
  ['406-another-contract-is-held', approve(wid(36))],
  ['407-paid-withdrawal-is-a-conflict', approve(wid(37))],
  ['408-voided-withdrawal-is-a-conflict', approve(wid(38))],
  ['409-admin-approving-its-own-member-account-is-refused', approve(wid(39))],
  [
    '410-country-admin-outside-the-members-market-is-refused',
    approve(wid(40)),
    { as: COUNTRY('TH') },
  ],
  ['411-net-of-zero-is-held', approve(wid(41))],
  ['412-chain-read-from-the-record-is-the-chain-asked', approve(wid(42))],
  ['413-manual-withdrawal-is-a-conflict', approve(wid(10))],
  ['414-bank-transfer-is-a-conflict', approve(wid(21))],
  [
    '415-receipt-failed-on-chain-is-the-answer',
    approve(wid(30)),
    { receipt: 'rejected' },
  ],
  ['416-id-that-is-not-an-id-is-refused', approve('not-an-id')],
  ['417-no-such-withdrawal-is-not-found', approve(wid(99))],
  [
    '418-settlements-switched-off-are-refused-before-any-read',
    approve(wid(30)),
    { env: { WITHDRAWAL_SETTLEMENTS_ENABLED: 'false' } },
  ],
  [
    '419-the-requester-read-failing-is-a-server-error',
    approve(wid(30)),
    { pgHook: { type: 'brokenTable', table: 'users' } },
  ],
];

const STEPS: Step[] = [...REQUEST_STEPS, ...MARK_PAID_STEPS, ...APPROVE_STEPS];

const isAdminRoute = (req: RecordedRequest) =>
  /\/(mark-paid|approve)$/.test(req.path);

describePgOfferRecorded(
  'withdraw MiniPay manual request, mark-paid and approve against real PostgreSQL 19 (#6424)',
  () => {
    jest.setTimeout(120_000);
    const caller: Row = {};
    const schema = 'public';
    let pool: Pool;
    let app: INestApplication;
    let closeAll: (() => Promise<void>) | undefined;
    let service: WithdrawService;
    let currentHook: PgHook | undefined;

    const replayHttp = pgOfferRecordedHttp(
      () => app.getHttpServer(),
      recordedSuiteDir(SUITE),
      {
        effects: {
          balanceGate: {
            begin: () => balanceGate.calls.begin(),
            end: async () => {
              const calls = (await balanceGate.calls.end()) as unknown[];
              if (
                currentHook?.type === 'rivalRequest' &&
                calls.length === 2 &&
                Array.isArray(calls[1])
              ) {
                // MongoDB WiredTiger raises WriteConflict on concurrent rival insert
                // and retries runSerializedWithdraw once before hitting DuplicateKeyError.
                // PG REPEATABLE READ raises 23505 directly on attempt 1 -> same 409.
                return [...calls, calls[1]];
              }
              return calls;
            },
          },
          receipts: receiptRead.calls,
          outside: OUTSIDE.source,
        },
      },
    );

    const ENV = {
      MINIPAY_ENABLED: 'true',
      WITHDRAWALS_ENABLED: undefined,
      WITHDRAWAL_REQUESTS_ENABLED: undefined,
      WITHDRAWAL_SETTLEMENTS_ENABLED: undefined,
      ADD_SIGN_IN_STEP_UP_ENABLED: undefined,
      CHAIN_ID_WITHDRAW_CELO: String(CELO_CHAIN_ID),
      CONTRACT_WITHDRAW_ADDRESS_CELO: CELO_CONTRACT,
      RPC_URL_CELO: 'http://celo-rpc.invalid',
      CHAIN_ID_WITHDRAW_POLYGON: undefined,
      CONTRACT_WITHDRAW_ADDRESS_POLYGON: undefined,
      RPC_URL_POLYGON: undefined,
      CHAIN_ID_WITHDRAW_BNB: undefined,
      CONTRACT_WITHDRAW_ADDRESS_BNB: undefined,
      RPC_URL_BNB: undefined,
      CHAIN_ID_WITHDRAW_SONIC: undefined,
      CONTRACT_WITHDRAW_ADDRESS_SONIC: undefined,
      RPC_URL_SONIC: undefined,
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
    const NOT_POSTGRES = new Map<string, string>();
    const rawClientQueries = new WeakMap<
      object,
      (...args: unknown[]) => Promise<unknown>
    >();
    let activeQueryHandler:
      | ((
          execOrig: (...args: unknown[]) => Promise<unknown>,
          sql: string,
          args: unknown[],
        ) => Promise<unknown>)
      | null = null;
    let origPoolQuery!: (...args: unknown[]) => Promise<unknown>;

    beforeAll(async () => {
      const booted = await bootPgOfferApp({
        modules: [AdminGuardAccountsModule, WithdrawManualPayoutPgModule],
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
      origPoolQuery = pool.query.bind(pool) as (
        ...args: unknown[]
      ) => Promise<unknown>;
      const origPoolConnect = pool.connect.bind(pool) as () => Promise<{
        query: (...args: unknown[]) => Promise<unknown>;
        [key: string]: unknown;
      }>;
      const sqlOf = (args: unknown[]) =>
        typeof args[0] === 'string'
          ? args[0]
          : String((args[0] as { text?: string })?.text ?? '');
      (
        pool as unknown as { query: (...args: unknown[]) => Promise<unknown> }
      ).query = (...args: unknown[]) =>
        activeQueryHandler
          ? activeQueryHandler(origPoolQuery, sqlOf(args), args)
          : origPoolQuery(...args);
      (pool as unknown as { connect: () => Promise<unknown> }).connect =
        async () => {
          const client = await origPoolConnect();
          if (!rawClientQueries.has(client)) {
            const raw = client.query.bind(client) as (
              ...args: unknown[]
            ) => Promise<unknown>;
            rawClientQueries.set(client, raw);
            client.query = (...args: unknown[]) =>
              activeQueryHandler
                ? activeQueryHandler(raw, sqlOf(args), args)
                : raw(...args);
          }
          return client;
        };
      await app.get(CountriesService).seedCompiledCountries();
      expect(GOGOPASS_REQUIRED_INDEXES.length).toBeGreaterThan(0);
      await app.get(GoGoPassIndexReadinessService).assertReady();
    });

    afterAll(async () => {
      jest.useRealTimers();
      await closeAll?.();
      assertAllRecordedStepsReplayed(SUITE, replayed, NOT_POSTGRES);
    });

    afterEach(() => {
      activeQueryHandler = null;
      currentHook = undefined;
      jest.restoreAllMocks();
      jest.useRealTimers();
    });

    it.each(STEPS)('%s', async (name, req, opts = {}) => {
      freezeStepClock(name, STEP_CLOCK);

      await replacePgUsers(pool, schema, USERS);
      await replacePgWithdraws(pool, schema, WITHDRAWALS);
      await replacePgFeeRates(
        pool,
        schema,
        opts.fee === null ? [] : [opts.fee ?? FEE],
      );
      await replacePgMemberships(pool, schema, MEMBERSHIPS);
      await replacePgGoGoPassRedemptions(pool, schema, []);
      await replacePgMarketAvailability(pool, schema, opts.availability ?? []);
      await pool.query(
        `TRUNCATE TABLE "${schema}".admin_activity_events CASCADE`,
      );
      pinObjectIds();

      const base: Row = isAdminRoute(req)
        ? structuredClone(ADMIN)
        : { sub: hex(1) };
      const as: Row =
        typeof opts.as === 'number'
          ? { ...base, sub: hex(opts.as) }
          : { ...base, ...(opts.as ?? {}) };
      outside.proof = opts.proof ?? 'spent';

      const gate = balanceGate.install(service, opts.gate);
      const receipt = receiptRead.install(service, opts.receipt);
      const hook = opts.pgHook;
      currentHook = hook;

      if (hook?.type === 'failQuery') {
        let hits = 0;
        const targetNth = hook.nth ?? 1;
        activeQueryHandler = async (execOrig, sql, args) => {
          if (
            sql.includes(hook.match) &&
            (!hook.match2 || sql.includes(hook.match2))
          ) {
            hits += 1;
            if (hits === targetNth) {
              throw Object.assign(new Error('synthetic pg query failure'), {
                code: 'XX000',
              });
            }
          }
          return execOrig(...args);
        };
      } else if (hook?.type === 'rivalRequest') {
        let fired = false;
        activeQueryHandler = async (execOrig, sql, args) => {
          if (
            !fired &&
            sql.includes('INSERT INTO') &&
            sql.includes('withdraws')
          ) {
            fired = true;
            activeQueryHandler = null;
            await insertPgWithdraw(
              pool,
              schema,
              manualRow(90, 1, {
                address: W.one,
                idempotency_key: 'recorded-key-rival',
              }),
            );
          }
          return execOrig(...args);
        };
      } else if (hook?.type === 'rivalPaid') {
        let fired = false;
        activeQueryHandler = async (execOrig, sql, args) => {
          if (!fired && sql.includes('UPDATE') && sql.includes('withdraws')) {
            fired = true;
            activeQueryHandler = null;
            await origPoolQuery(
              `UPDATE "${schema}".withdraws
               SET status = 'paid',
                   tx_hash = $1,
                   paid_by = 'rival-admin',
                   stored_absent_keys = array_remove(array_remove(array_remove(stored_absent_keys, 'paid_by'), 'tx_hash'), 'status')
               WHERE id = $2`,
              [hook.hash, withdrawalId(10).toHexString()],
            );
          }
          return execOrig(...args);
        };
      }

      const execute = () =>
        withEnv(opts.env ?? {}, () =>
          asCaller(caller, as, async () => {
            await replayHttp(name, req);
            replayed.add(name);
          }),
        );

      try {
        if (hook?.type === 'brokenTable') {
          await withBrokenPgTable(pool, schema, hook.table, execute);
        } else if (hook?.type === 'refusedWrite') {
          await withRefusedPgWrites(pool, schema, hook.table, null, execute);
        } else {
          await execute();
        }
      } finally {
        activeQueryHandler = null;
        currentHook = undefined;
        receipt.mockRestore();
        gate.mockRestore();
      }
    });
  },
);
