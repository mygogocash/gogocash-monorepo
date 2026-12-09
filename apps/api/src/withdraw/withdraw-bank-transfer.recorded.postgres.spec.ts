import { createHash, randomUUID } from 'node:crypto';

import { HttpException, Module, type INestApplication } from '@nestjs/common';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import type { Pool } from 'pg';
import request from 'supertest';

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
import {
  GOGOPASS_WITHDRAW_FEE_BENEFIT_KEY,
  GoGoPassBenefitRedemption,
} from './schemas/gogopass-benefit-redemption.schema';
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
  insertPgGoGoPassRedemption,
  insertPgWithdraw,
  pgOfferRecordedHttp,
  recordedSuiteDir,
  replacePgFeeCouponRedemptions,
  replacePgFeeCoupons,
  replacePgFeeRates,
  replacePgGoGoPassRedemptions,
  replacePgMarketAvailability,
  replacePgMemberships,
  replacePgUserMyCashbacks,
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

const UUID_KEY = '__withdrawBankTransferPgRecordedUuid';

jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomUUID: () => {
      const slot = globalThis as { [UUID_KEY]?: number };
      slot[UUID_KEY] = (slot[UUID_KEY] ?? 0) + 1;
      return `00000000-0000-4000-8000-${String(slot[UUID_KEY]).padStart(12, '0')}`;
    },
  };
});

assertPgConfiguredIfRequired();

const SUITE = 'withdraw-bank-transfer';

function resetUuids(): void {
  (globalThis as { [UUID_KEY]?: number })[UUID_KEY] = 0;
  if (!String(randomUUID()).startsWith('00000000-0000-4000-8000-')) {
    throw new Error('randomUUID is not pinned');
  }
  (globalThis as { [UUID_KEY]?: number })[UUID_KEY] = 0;
}

const memberId = (n: number) => fixedId(0x5a, n);
const hex = (n: number) => memberId(n).toHexString();
const withdrawalId = (n: number) => fixedId(0x5b, n);
const membershipId = (n: number) => fixedId(0x5d, n);
const couponId = (n: number) => fixedId(0x5e, n);
const methodId = (owner: number, n: number) => fixedId(0x50, owner * 10 + n);
const at = (iso: string) => new Date(iso);

const CELO_CHAIN_ID = 42220;
const CELO_CONTRACT = `0x${'c0'.repeat(20)}`;

const absentKeysOut = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

type Balance = {
  netAmountTHB?: unknown;
  netAmount?: unknown;
};
type Gate = Balance | (() => never);
type MyCashback = {
  availableTHB: number;
  availableUSD: number;
  conversionIdMyCashback: string[];
};
type Rates = 'warmed' | 'none';
type SeenTable = {
  rates: Record<string, number>;
  fetchedAt: number;
  mode: string;
};
type Warmup = { tables: Map<string, SeenTable> };

const WARMED_BASE = 'USD';
const WARMED_RATES = { THB: 36.5, USD: 1 };

const balanceGate = (() => {
  const calls = callLog();
  let script: Gate = {};
  let rates: Rates | undefined;
  let half: MyCashback = {
    availableTHB: 0,
    availableUSD: 0,
    conversionIdMyCashback: [],
  };
  const keysOf = (fx: unknown) =>
    fx && typeof fx === 'object' ? Object.keys(fx).sort() : null;
  const warmupOf = (fx: unknown, key: 'warmInto' | 'cacheOnly') =>
    (fx as Partial<Record<typeof key, Warmup>> | undefined)?.[key];
  const seenBy = (fx: unknown): unknown[] => {
    if (!rates) return [];
    const warmup = warmupOf(fx, 'warmInto') ?? warmupOf(fx, 'cacheOnly');
    return [
      Object.fromEntries(
        [...(warmup?.tables ?? [])].map(([base, table]) => [
          base,
          { ...table, fetchedAt: new Date(table.fetchedAt).toISOString() },
        ]),
      ),
    ];
  };
  return {
    calls: calls.source,
    install(
      service: WithdrawService,
      next: Gate = {},
      mcb?: MyCashback,
      table?: Rates,
    ) {
      script = next;
      rates = table;
      half = mcb ?? {
        availableTHB: 0,
        availableUSD: 0,
        conversionIdMyCashback: [],
      };
      const balance = jest
        .spyOn(service, 'checkWithdraw')
        .mockImplementation((async (
          id: string,
          access?: unknown,
          fx?: unknown,
        ) => {
          const warmInto = warmupOf(fx, 'warmInto');
          if (rates === 'warmed' && warmInto) {
            warmInto.tables.set(WARMED_BASE, {
              rates: { ...WARMED_RATES },
              fetchedAt: Date.now(),
              mode: 'fresh',
            });
          }
          calls.record(
            'checkWithdraw',
            id ?? null,
            access ?? null,
            keysOf(fx),
            ...seenBy(fx),
          );
          const locked = warmupOf(fx, 'cacheOnly');
          if (rates && locked && !locked.tables.has(WARMED_BASE)) {
            throw new HttpException(
              {
                message: `Currency conversion temporarily unavailable (${WARMED_BASE})`,
              },
              503,
            );
          }
          if (typeof script === 'function') script();
          const answer = script as Balance;
          return {
            netAmountTHB: 'netAmountTHB' in answer ? answer.netAmountTHB : 400,
            netAmount: 'netAmount' in answer ? answer.netAmount : 12.5,
            data: [{ conversion_id: '1001' }, { conversion_id: '1002' }],
          };
        }) as never);
      const myCashback = jest
        .spyOn(service, 'checkWithdrawMyCashback')
        .mockImplementation((async (
          id: string,
          existingUser?: unknown,
          access?: unknown,
          fx?: unknown,
        ) => {
          calls.record(
            'checkWithdrawMyCashback',
            id ?? null,
            existingUser ?? null,
            access ?? null,
            keysOf(fx),
            ...seenBy(fx),
          );
          return { ...half };
        }) as never);
      return {
        mockRestore() {
          myCashback.mockRestore();
          balance.mockRestore();
        },
      };
    },
  };
})();

function gateRefusesRates(): never {
  throw new HttpException(
    { code: 'FX_RATES_UNAVAILABLE', message: 'Rates are unavailable.' },
    503,
  );
}

const chainRead = (() => {
  const calls = callLog();
  let onChain: string[] = [];
  return {
    calls: calls.source,
    install(service: WithdrawService, next: string[] = []) {
      onChain = next;
      return jest
        .spyOn(service, 'getConversionIdsWithdrawedByUserId')
        .mockImplementation((async (
          userId: string,
          chainId: number,
          failClosed?: boolean,
        ) => {
          calls.record(
            'getConversionIdsWithdrawedByUserId',
            userId,
            chainId,
            failClosed ?? null,
          );
          return [...onChain];
        }) as never);
    },
  };
})();

const OUTSIDE = callLog();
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
  WalletAdjustment.name,
  RewardKeyRefusal.name,
  RewardKeyRelease.name,
  FeeRate.name,
  Membership.name,
  GoGoPassBenefitRedemption.name,
  WithdrawMethod.name,
  WithdrawFeeCoupon.name,
  WithdrawFeeCouponRedemption.name,
  UserMyCashback.name,
  AdminActivityEvent.name,
].map((name) => ({ provide: getModelToken(name), useValue: unused }));
const unusedServices = [
  InvolveService,
  PointService,
  UserContactOtpService,
  AdminMemberErasureService,
  ReauthProofService,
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
    { provide: NotificationService, useValue: NOTIFICATION_STAND_IN },
    { provide: OpsAlertService, useValue: OPS_ALERT_STAND_IN },
    { provide: AnalyticsService, useValue: ANALYTICS_STAND_IN },
    ...unusedModels,
    ...unusedServices,
  ],
})
class WithdrawBankTransferPgModule {}

const TIER = fixedId(0xff, 1);
const PRODUCT = 'synthetic.gogopass.monthly';

const STAMP = at('2099-01-01T05:00:00.000Z');
const ROW_STAMP = at('2099-11-10T05:00:00.000Z');
const RECENT_STAMP = at('2099-11-15T03:00:00.000Z');
const STALE_STAMP = at('2099-11-13T03:00:00.000Z');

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

const ACCOUNT = {
  main: '1234567890',
  dashed: '123-456-7890',
  other: '1234500000',
  held: '1111111111',
  fixed: '2222222222',
  returned: '3333333333',
  first: '5555555555',
  second: '5555555566',
  elsewhere: '9999999999',
} as const;
const BANK_NAME = 'Synthetic Bank';

const BANK = {
  amount_net: 200,
  currency: 'THB',
  account_name: 'Synthetic Member',
  bank_name: BANK_NAME,
  account_number: ACCOUNT.main,
  conversion_ids: [1001, 1002],
};

function bankEffect(body: {
  account_name: string;
  account_number: string;
  amount_net: number;
  bank_name: string;
  coupon_code?: string | null;
  currency: string;
  include_mycashback?: boolean;
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        account_name: body.account_name,
        account_number: body.account_number,
        amount_net: body.amount_net,
        bank_name: body.bank_name,
        coupon_code: body.coupon_code ?? null,
        currency: body.currency,
        ...(body.include_mycashback ? { include_mycashback: true } : {}),
      }),
    )
    .digest('hex');
}

function bankRow(n: number, owner: number, extra: Row = {}): Row {
  return absentKeysOut({
    _id: withdrawalId(n),
    user_id: memberId(owner),
    market: 'TH',
    status: 'pending',
    address: '',
    account_name: 'Synthetic Member',
    bank_name: BANK_NAME,
    account_number: ACCOUNT.main,
    tx_hash: '',
    tx_hash_record: '',
    percent_fee: 0,
    amount_total: 200,
    amount_net: 200,
    method: 'bank_transfer',
    currency: 'THB',
    conversion_id: [1001, 1002],
    mycashback_id: [],
    mycashback_companion_amount: 0,
    withdraw_fee_base: 20,
    withdraw_fee_discount: 0,
    withdraw_fee_final: 20,
    payout_correction_fields: [],
    createdAt: ROW_STAMP,
    updatedAt: ROW_STAMP,
    __v: 0,
    ...extra,
  });
}

function heldRow(n: number, owner: number, extra: Row = {}): Row {
  return bankRow(n, owner, {
    status: 'awaiting_payout_details',
    amount_total: 150,
    amount_net: 150,
    account_number: ACCOUNT.held,
    payout_correction_fields: ['account_number'],
    payout_correction_note: 'Synthetic note: the account number is wrong.',
    payout_correction_requested_at: at('2099-11-10T05:00:00.000Z'),
    payout_correction_requested_by: 'synthetic-admin',
    sla_paused_at: at('2099-11-10T05:00:00.000Z'),
    ...extra,
  });
}

function returnedRow(n: number, owner: number, extra: Row = {}): Row {
  return bankRow(n, owner, {
    status: 'returned',
    returned_at: at('2099-11-12T05:00:00.000Z'),
    payout_correction_fields: ['account_number'],
    ...extra,
  });
}

const legacyBody = (amount: number) => ({ ...BANK, amount_net: amount });

const USERS: Row[] = [
  member(1),
  member(2, { market: 'VN' }),
  member(3, { wallet_frozen: true }),
  member(4, { merged_into_user_id: memberId(1) }),
  member(5),
  member(6),
  member(7),
  member(8),
  member(9, { market: undefined }),
  member(12),
  member(13),
  member(14),
  ...[20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32].map((n) => member(n)),
];

function gogopass(n: number): Row {
  return absentKeysOut({
    _id: membershipId(n),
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
  });
}

const MEMBERSHIPS: Row[] = [gogopass(5), gogopass(6)];

const THIS_MONTH = at('2099-11-01T00:00:00.000Z');

function waiver(n: number, owner: number, slot: number): Row {
  return {
    _id: fixedId(0x5c, n),
    user_id: memberId(owner),
    membership_id: membershipId(owner),
    withdraw_id: withdrawalId(900 + n),
    benefit_key: GOGOPASS_WITHDRAW_FEE_BENEFIT_KEY,
    period_start: THIS_MONTH,
    period_end: at('2099-12-01T00:00:00.000Z'),
    slot,
    base_fee: 20,
    discount_amount: 20,
    final_fee: 0,
    policy_version: 'gogopass-v1',
    createdAt: ROW_STAMP,
    updatedAt: ROW_STAMP,
  };
}

const WAIVERS: Row[] = [waiver(1, 6, 1), waiver(2, 6, 2)];
const RIVAL_WAIVER = waiver(3, 5, 1);

let couponCount = 0;
function coupon(code: string, extra: Row = {}): Row {
  couponCount += 1;
  return absentKeysOut({
    _id: couponId(couponCount),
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
    __v: 0,
    ...extra,
  });
}

const COUPONS: Row[] = [
  coupon('FIXED5'),
  coupon('LIMITED', {
    unlimited_quantity: false,
    quantity: 10,
    quantity_used: 3,
  }),
  coupon('USEDUP', {
    unlimited_quantity: false,
    quantity: 10,
    quantity_used: 10,
  }),
  coupon('LASTONE', {
    unlimited_quantity: false,
    quantity: 10,
    quantity_used: 9,
  }),
  coupon('ONCE'),
  coupon('OFF', { disabled: true }),
  coupon('OVER', { end_at: at('2099-06-30T16:59:59.000Z') }),
  coupon('USDONLY', { currency: 'USD', discount_value: 0.2 }),
  coupon('MINIPAY', { applies_to: ['minipay'] }),
  coupon('WAIVE', { discount_mode: 'waive', discount_value: 0 }),
];
const couponOf = (code: string) => COUPONS.find((row) => row.code === code)!;

const REDEMPTIONS: Row[] = [
  {
    _id: fixedId(0x5f, 1),
    coupon_id: couponOf('ONCE')._id,
    user_id: memberId(13),
    withdraw_id: withdrawalId(901),
    code_snapshot: 'ONCE',
    base_fee: 20,
    discount_amount: 5,
    final_fee: 15,
    createdAt: ROW_STAMP,
    updatedAt: ROW_STAMP,
  },
];

function method(owner: number, n: number, extra: Row = {}): Row {
  return absentKeysOut({
    _id: methodId(owner, n),
    user_id: memberId(owner),
    account_no: ACCOUNT.held,
    account_name: 'Synthetic Member',
    bank_name: BANK_NAME,
    bank_code: 'SYN',
    is_default: true,
    createdAt: STAMP,
    updatedAt: STAMP,
    __v: 0,
    ...extra,
  });
}

const FLAGGED = {
  needs_update_at: at('2099-11-10T05:00:00.000Z'),
  needs_update_reason: 'payout_details_incorrect',
};

const METHODS: Row[] = [
  method(20, 1, FLAGGED),
  method(24, 1, { account_no: ACCOUNT.returned, ...FLAGGED }),
  method(27, 1, FLAGGED),
  method(28, 1, FLAGGED),
  method(28, 2, { account_no: ACCOUNT.fixed, is_default: false }),
];

const FEE: Row = {
  _id: fixedId(0x5c, 100),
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

const STORED_SIGNATURE = `0x${'ab'.repeat(65)}`;

function expiredSignatureRow(n: number, owner: number, chain: number): Row {
  return absentKeysOut({
    _id: withdrawalId(n),
    user_id: memberId(owner),
    market: 'TH',
    status: 'pending',
    address: `0x${'a1'.repeat(20)}`,
    tx_hash: '',
    tx_hash_record: '',
    percent_fee: 0,
    amount_total: 12.5,
    amount_net: 12.5,
    method: 'on_chain_signature',
    currency: 'USD',
    conversion_id: [2001],
    mycashback_id: [],
    chain: String(chain),
    idempotency_key: `signature:synthetic-${n}`,
    idempotency_effect_hash: `synthetic-${n}`,
    chain_record_state: 'reserved',
    authorization_expires_at: at('2099-11-01T00:00:00.000Z'),
    authorization_state: 'issued',
    authorization_request_hash: `synthetic-${n}`,
    authorization_signature: STORED_SIGNATURE,
    authorization_amount_atomic: '12500000',
    authorization_chain_id: chain,
    authorization_contract: CELO_CONTRACT,
    authorization_slot_active: true,
    createdAt: ROW_STAMP,
    updatedAt: ROW_STAMP,
    __v: 0,
  });
}

const WITHDRAWALS: Row[] = [
  returnedRow(70, 7),
  bankRow(80, 8, {
    idempotency_key: 'bank-key-spent',
    idempotency_effect_hash: bankEffect(BANK),
  }),
  bankRow(81, 8, {
    amount_total: 150,
    amount_net: 150,
    idempotency_key: 'legacy:synthetic-81',
    idempotency_effect_hash: bankEffect(legacyBody(150)),
    createdAt: RECENT_STAMP,
    updatedAt: RECENT_STAMP,
  }),
  bankRow(82, 8, {
    amount_total: 160,
    amount_net: 160,
    idempotency_key: 'legacy:synthetic-82',
    idempotency_effect_hash: bankEffect(legacyBody(160)),
    createdAt: STALE_STAMP,
    updatedAt: STALE_STAMP,
  }),
  bankRow(83, 8, {
    status: 'rejected',
    amount_total: 170,
    amount_net: 170,
    idempotency_key: 'legacy:synthetic-83',
    idempotency_effect_hash: bankEffect(legacyBody(170)),
    createdAt: RECENT_STAMP,
    updatedAt: RECENT_STAMP,
  }),
  bankRow(84, 1, {
    idempotency_key: 'bank-key-kept',
    idempotency_effect_hash: bankEffect(BANK),
  }),
  bankRow(85, 3, {
    idempotency_key: 'bank-key-frozen',
    idempotency_effect_hash: bankEffect(BANK),
  }),
  expiredSignatureRow(120, 12, 56),
  expiredSignatureRow(140, 14, CELO_CHAIN_ID),
  heldRow(200, 20),
  heldRow(210, 21),
  heldRow(230, 23, {
    mycashback_voided_at: at('2099-11-11T05:00:00.000Z'),
    mycashback_void_reason: 'Synthetic operator reason.',
  }),
  returnedRow(240, 24, {
    account_number: ACCOUNT.returned,
    mycashback_companion_amount: 30,
  }),
  returnedRow(241, 24, {
    account_number: ACCOUNT.returned,
    amount_total: 30,
    amount_net: 30,
    conversion_id: [],
    withdraw_fee_base: undefined,
    withdraw_fee_discount: undefined,
    withdraw_fee_final: undefined,
    payout_correction_fields: undefined,
    parent_withdraw_id: withdrawalId(240),
  }),
  returnedRow(250, 25, { account_number: ACCOUNT.first }),
  returnedRow(251, 25, { account_number: ACCOUNT.second }),
  heldRow(260, 26),
  heldRow(270, 27),
  heldRow(280, 28),
  heldRow(290, 29),
  returnedRow(291, 29, { account_number: ACCOUNT.elsewhere }),
  heldRow(300, 30, { payout_correction_fields: ['account_name'] }),
  heldRow(310, 31),
  heldRow(311, 31, { amount_total: 120, amount_net: 120 }),
  heldRow(320, 32),
];

const paused = (market: string): Row => ({
  market,
  withdrawals_enabled: false,
  updated_at: STAMP,
  updated_by: 'synthetic-admin',
});

const opened = (market: string): Row => ({
  market,
  launched: true,
  withdrawals_enabled: true,
  updated_at: STAMP,
  updated_by: 'synthetic-admin',
});

type PgHook =
  | { type: 'brokenTable'; table: string }
  | { type: 'refusedWrite'; table: string }
  | { type: 'failQuery'; match: string; match2?: string; nth?: number }
  | { type: 'rivalWaiver' }
  | { type: 'rivalCommand'; key: string }
  | { type: 'rivalLastUse' }
  | { type: 'holdLifted' }
  | { type: 'strayRequest' };

type Opts = {
  as?: number | string | null;
  env?: Record<string, string | undefined>;
  gate?: Gate;
  myCashback?: MyCashback;
  rates?: Rates;
  onChain?: string[];
  fee?: Row | null;
  availability?: Row[];
  pgHook?: PgHook;
};
type Step = [name: string, req: RecordedRequest, opts?: Opts];

const transfer = (
  key: string | null,
  extra: Row = {},
  body: Row = BANK,
): RecordedRequest => ({
  method: 'POST',
  path: '/withdraw/bank-transfer',
  ...(key === null ? {} : { headers: { 'idempotency-key': key } }),
  body: absentKeysOut({ ...body, ...extra }),
});

const CORRECTED = {
  account_number: ACCOUNT.fixed,
  account_name: 'Synthetic Member',
  bank_name: BANK_NAME,
};
const correct = (extra: Row = {}): RecordedRequest => ({
  method: 'PATCH',
  path: '/withdraw/payout-details',
  body: absentKeysOut({ ...CORRECTED, ...extra }),
});

const HALF: MyCashback = {
  availableTHB: 40,
  availableUSD: 1.2,
  conversionIdMyCashback: [fixedId(0x4e, 2).toHexString()],
};

const TRANSFER_STEPS: Step[] = [
  ['100-member-asks-for-200-thb-to-its-bank-account', transfer('k-100')],
  ['101-without-a-key-the-command-is-filed-under-a-legacy-key', transfer(null)],
  [
    '102-a-spent-key-with-the-same-request-is-the-first-answer',
    transfer('bank-key-spent'),
    { as: 8 },
  ],
  [
    '103-a-spent-key-with-another-amount-is-a-conflict',
    transfer('bank-key-spent', { amount_net: 250 }),
    { as: 8 },
  ],
  [
    '104-a-legacy-retry-inside-24-hours-is-the-first-answer',
    transfer(null, { amount_net: 150 }),
    { as: 8 },
  ],
  [
    '105-a-legacy-retry-after-24-hours-is-a-new-command',
    transfer(null, { amount_net: 160 }),
    { as: 8 },
  ],
  [
    '106-a-legacy-retry-of-a-rejected-command-is-a-new-command',
    transfer(null, { amount_net: 170 }),
    { as: 8 },
  ],
  ['107-a-key-with-a-space-is-refused', transfer('bad key')],
  ['108-a-key-of-129-characters-is-refused', transfer('k'.repeat(129))],
  [
    '109-a-key-in-the-account-closure-space-is-refused',
    transfer('account-closure:synthetic'),
  ],
  [
    '110-a-usd-transfer-is-filed-with-the-usd-fee',
    transfer('k-110', { amount_net: 10, currency: 'USD' }),
  ],
  [
    '111-usdt-is-not-a-bank-transfer-currency',
    transfer('k-111', { amount_net: 10, currency: 'USDT' }),
  ],
  ['112-no-currency-is-thb', transfer('k-112', { currency: undefined })],
  [
    '113-a-thb-amount-with-three-decimals-is-refused',
    transfer('k-113', { amount_net: 200.125 }),
  ],
  [
    '114-no-account-name-is-refused',
    transfer('k-114', { account_name: undefined }),
  ],
  [
    '115-no-account-number-is-refused',
    transfer('k-115', { account_number: undefined }),
  ],
  ['116-below-the-minimum-is-refused', transfer('k-116', { amount_net: 50 })],
  [
    '117-a-request-equal-to-the-balance-is-filed',
    transfer('k-117', { amount_net: 400 }),
  ],
  [
    '118-one-satang-over-the-balance-is-refused',
    transfer('k-118', { amount_net: 400.01 }),
  ],
  [
    '119-conversions-the-balance-does-not-hold-are-stored-as-sent',
    transfer('k-119', { conversion_ids: [7001, 7002] }),
  ],
  [
    '120-an-unlimited-coupon-is-redeemed',
    transfer('k-120', { coupon_code: 'FIXED5' }),
  ],
  [
    '121-a-coupon-in-small-letters-is-the-same-coupon',
    transfer('k-121', { coupon_code: 'fixed5' }),
  ],
  [
    '122-a-limited-coupon-counts-one-use',
    transfer('k-122', { coupon_code: 'LIMITED' }),
  ],
  [
    '123-a-used-up-coupon-is-refused',
    transfer('k-123', { coupon_code: 'USEDUP' }),
  ],
  [
    '124-an-unknown-coupon-is-refused',
    transfer('k-124', { coupon_code: 'NOSUCH' }),
  ],
  [
    '125-a-coupon-the-member-already-used-is-refused',
    transfer('k-125', { coupon_code: 'ONCE' }),
    { as: 13 },
  ],
  [
    '126-a-disabled-coupon-is-refused',
    transfer('k-126', { coupon_code: 'OFF' }),
  ],
  [
    '127-an-expired-coupon-is-refused',
    transfer('k-127', { coupon_code: 'OVER' }),
  ],
  [
    '128-a-usd-coupon-on-a-thb-transfer-is-refused',
    transfer('k-128', { coupon_code: 'USDONLY' }),
  ],
  [
    '129-a-minipay-coupon-on-a-bank-transfer-is-refused',
    transfer('k-129', { coupon_code: 'MINIPAY' }),
  ],
  [
    '130-a-waive-coupon-takes-the-whole-fee',
    transfer('k-130', { coupon_code: 'WAIVE' }),
  ],
  [
    '131-a-gogopass-member-gets-the-thb-fee-waived',
    transfer('k-131'),
    { as: 5 },
  ],
  [
    '132-a-gogopass-member-who-used-both-waivers-pays-the-fee',
    transfer('k-132'),
    { as: 6 },
  ],
  [
    '133-a-coupon-replaces-the-gogopass-waiver',
    transfer('k-133', { coupon_code: 'FIXED5' }),
    { as: 5 },
  ],
  [
    '134-a-gogopass-member-pays-the-usd-fee-with-no-waiver',
    transfer('k-134', { amount_net: 10, currency: 'USD' }),
    { as: 5 },
  ],
  [
    '135-a-thb-transfer-books-its-mycashback-half',
    transfer('k-135', { include_mycashback: true }),
    { myCashback: HALF },
  ],
  [
    '136-a-mycashback-half-with-nothing-to-book-is-refused',
    transfer('k-136', { include_mycashback: true }),
  ],
  [
    '137-to-the-account-the-bank-returned-is-refused',
    transfer('k-137'),
    { as: 7 },
  ],
  [
    '138-to-the-returned-account-written-with-dashes-is-refused',
    transfer('k-138', { account_number: ACCOUNT.dashed }),
    { as: 7 },
  ],
  [
    '139-to-another-account-while-a-return-is-open-is-filed',
    transfer('k-139', { account_number: ACCOUNT.other }),
    { as: 7 },
  ],
  ['140-a-frozen-wallet-is-refused', transfer('k-140'), { as: 3 }],
  ['141-a-merged-account-is-refused', transfer('k-141'), { as: 4 }],
  [
    '142-a-paused-market-is-refused',
    transfer('k-142'),
    { availability: [paused('TH')] },
  ],
  [
    '143-a-vn-member-is-refused-while-vn-withdrawals-are-off',
    transfer('k-143'),
    { as: 2 },
  ],
  ['144-a-member-with-no-market', transfer('k-144'), { as: 9 }],
  [
    '145-no-account-is-unauthorized',
    transfer('k-145'),
    { as: fixedId(0x5a, 999).toHexString() },
  ],
  [
    '146-requests-switched-off-are-refused',
    transfer('k-146'),
    { env: { WITHDRAWAL_REQUESTS_ENABLED: 'false' } },
  ],
  [
    '147-a-rival-takes-the-waiver-slot-before-the-write',
    transfer('k-147'),
    { as: 5, pgHook: { type: 'rivalWaiver' } },
  ],
  [
    '148-an-expired-signature-on-an-unconfigured-chain-is-held',
    transfer('k-148'),
    { as: 12 },
  ],
  [
    '149-an-expired-signature-not-on-chain-is-flagged-and-refuses',
    transfer('k-149'),
    { as: 14 },
  ],
  ['150-no-fee-document-is-refused', transfer('k-150'), { fee: null }],
  [
    '151-the-balance-gate-refusing-the-rates-is-refused',
    transfer('k-151'),
    { gate: gateRefusesRates },
  ],
  [
    '152-a-rival-command-under-the-same-key-lands-before-the-write',
    transfer('k-152'),
    { pgHook: { type: 'rivalCommand', key: 'k-152' } },
  ],
  [
    '153-a-rival-takes-the-last-coupon-use-before-it-is-counted',
    transfer('k-153', { coupon_code: 'LASTONE' }),
    { pgHook: { type: 'rivalLastUse' } },
  ],
  [
    '154-the-reservation-write-failing-rolls-back-the-coupon-use',
    transfer('k-154', { coupon_code: 'LIMITED' }),
    { pgHook: { type: 'refusedWrite', table: 'withdraws' } },
  ],
  [
    '155-the-coupon-redemption-write-failing-rolls-back',
    transfer('k-155', { coupon_code: 'LIMITED' }),
    {
      pgHook: {
        type: 'refusedWrite',
        table: 'withdraw_fee_coupon_redemptions',
      },
    },
  ],
  [
    '156-the-waiver-write-failing-rolls-back',
    transfer('k-156'),
    {
      as: 5,
      pgHook: { type: 'refusedWrite', table: 'gogopass_benefit_redemptions' },
    },
  ],
  [
    '157-the-member-lock-failing-is-a-server-error',
    transfer('k-157'),
    {
      pgHook: {
        type: 'failQuery',
        match: 'UPDATE',
        match2: 'withdraw_lock_seq',
      },
    },
  ],
  [
    '158-the-spent-key-read-failing-is-a-server-error',
    transfer('k-158'),
    { pgHook: { type: 'failQuery', match: 'idempotency_key' } },
  ],
  [
    '159-an-amount-that-is-not-a-number-is-refused',
    transfer('k-159', { amount_net: 'two hundred' }),
  ],
  [
    '160-a-vn-member-with-vn-open-has-no-bank-rail',
    transfer('k-160'),
    { as: 2, availability: [opened('VN')] },
  ],
  [
    '161-the-rate-table-the-warm-up-read-is-the-table-the-lock-reads',
    transfer('k-161'),
    { rates: 'warmed' },
  ],
  [
    '162-a-lock-with-no-rate-table-is-the-retryable-503',
    transfer('k-162'),
    { rates: 'none' },
  ],
  [
    '163-the-mycashback-half-reads-the-same-warmed-table',
    transfer('k-163', { include_mycashback: true }),
    { rates: 'warmed', myCashback: HALF },
  ],
  [
    '164-a-spent-key-answers-the-first-row-for-a-frozen-wallet',
    transfer('bank-key-frozen'),
    { as: 3 },
  ],
  [
    '165-a-spent-key-on-the-kept-account-answers-for-the-merged-one',
    transfer('bank-key-kept'),
    { as: 4 },
  ],
  [
    '166-a-stray-request-to-the-app-is-not-in-the-steps-log',
    transfer('k-166', { amount_net: 400.01 }),
    { pgHook: { type: 'strayRequest' } },
  ],
];

const CORRECTION_STEPS: Step[] = [
  ['200-a-held-transfer-takes-the-corrected-account', correct(), { as: 20 }],
  [
    '201-the-same-account-number-is-not-a-fix',
    correct({ account_number: ACCOUNT.held }),
    { as: 21 },
  ],
  [
    '202-the-same-account-number-with-dashes-is-not-a-fix',
    correct({ account_number: '111-111-1111' }),
    { as: 21 },
  ],
  ['203-nothing-waiting-is-not-found', correct(), { as: 22 }],
  ['204-a-voided-held-transfer-is-a-conflict', correct(), { as: 23 }],
  [
    '205-a-returned-transfer-and-its-mycashback-half-are-fixed',
    correct(),
    { as: 24 },
  ],
  [
    '206-returns-to-two-accounts-with-no-method-named-is-a-conflict',
    correct(),
    { as: 25 },
  ],
  [
    '207-another-members-method-is-not-found',
    correct({ method_id: methodId(20, 1).toHexString() }),
    { as: 26 },
  ],
  [
    '208-the-named-method-takes-the-corrected-account-and-bank-code',
    correct({ method_id: methodId(27, 1).toHexString(), bank_code: 'SYN2' }),
    { as: 27 },
  ],
  [
    '209-a-number-another-saved-method-holds-is-a-conflict',
    correct({ method_id: methodId(28, 1).toHexString() }),
    { as: 28 },
  ],
  [
    '210-moving-a-held-transfer-onto-a-returned-account-is-a-conflict',
    correct({ account_number: ACCOUNT.elsewhere }),
    { as: 29 },
  ],
  [
    '211-a-flagged-name-is-fixed-by-a-new-name',
    correct({ account_number: ACCOUNT.held, account_name: 'Synthetic Name' }),
    { as: 30 },
  ],
  ['212-a-flagged-name-left-as-it-is-is-not-a-fix', correct(), { as: 30 }],
  ['213-no-session-is-unauthorized', correct(), { as: null }],
  ['214-an-invalid-member-id-is-refused', correct(), { as: 'not-an-id' }],
  [
    '215-an-account-number-with-letters-is-refused',
    correct({ account_number: 'ABC1234567' }),
    { as: 20 },
  ],
  [
    '216-an-account-number-of-three-digits-is-refused',
    correct({ account_number: '123' }),
    { as: 20 },
  ],
  [
    '217-a-bank-code-with-symbols-is-refused',
    correct({ bank_code: '!!' }),
    { as: 20 },
  ],
  [
    '218-a-method-id-that-is-not-an-id-is-refused',
    correct({ method_id: 'not-an-id' }),
    { as: 20 },
  ],
  ['219-two-held-transfers-are-both-corrected', correct(), { as: 31 }],
  [
    '220-the-second-row-write-failing-rolls-back-the-first',
    correct(),
    {
      as: 31,
      pgHook: {
        type: 'failQuery',
        match: 'UPDATE',
        match2: 'withdraws',
        nth: 2,
      },
    },
  ],
  [
    '221-the-held-read-failing-is-a-server-error',
    correct(),
    { as: 20, pgHook: { type: 'brokenTable', table: 'withdraws' } },
  ],
  [
    '222-the-saved-method-write-failing-rolls-back-the-row',
    correct(),
    { as: 20, pgHook: { type: 'refusedWrite', table: 'withdraw_methods' } },
  ],
  [
    '223-a-hold-lifted-while-the-member-edits',
    correct(),
    { as: 32, pgHook: { type: 'holdLifted' } },
  ],
];

const STEPS: Step[] = [...TRANSFER_STEPS, ...CORRECTION_STEPS];

describePgOfferRecorded(
  'withdraw bank transfer and payout-detail correction against real PostgreSQL 19 (#6424)',
  () => {
    jest.setTimeout(120_000);
    const caller: Row = {};
    const schema = 'public';
    let pool: Pool;
    let app: INestApplication;
    let closeAll: (() => Promise<void>) | undefined;
    let service: WithdrawService;

    const replayHttp = pgOfferRecordedHttp(
      () => app.getHttpServer(),
      recordedSuiteDir(SUITE),
      {
        effects: {
          balanceGate: balanceGate.calls,
          chain: chainRead.calls,
          outside: OUTSIDE.source,
        },
      },
    );

    const ENV = {
      MINIPAY_ENABLED: 'true',
      WITHDRAWALS_ENABLED: undefined,
      WITHDRAWAL_REQUESTS_ENABLED: undefined,
      WITHDRAWAL_SETTLEMENTS_ENABLED: undefined,
      PRIVATE_KEY_WITHDRAW: undefined,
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
        modules: [AdminGuardAccountsModule, WithdrawBankTransferPgModule],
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
      jest.restoreAllMocks();
      jest.useRealTimers();
    });

    it.each(STEPS)('%s', async (name, req, opts = {}) => {
      freezeStepClock(name, STEP_CLOCK);
      pinObjectIds();
      resetUuids();

      await replacePgUsers(pool, schema, USERS);
      await replacePgWithdraws(pool, schema, WITHDRAWALS);
      await replacePgFeeRates(
        pool,
        schema,
        opts.fee === null ? [] : [opts.fee ?? FEE],
      );
      await replacePgMemberships(pool, schema, MEMBERSHIPS);
      await replacePgGoGoPassRedemptions(pool, schema, WAIVERS);
      await replacePgWithdrawMethods(pool, schema, METHODS);
      await replacePgFeeCoupons(pool, schema, COUPONS);
      await replacePgFeeCouponRedemptions(pool, schema, REDEMPTIONS);
      await replacePgUserMyCashbacks(pool, schema, []);
      await replacePgMarketAvailability(pool, schema, opts.availability ?? []);
      await pool.query(
        `TRUNCATE TABLE "${schema}".admin_activity_events CASCADE`,
      );

      const as: Row =
        opts.as === null
          ? {}
          : { sub: typeof opts.as === 'string' ? opts.as : hex(opts.as ?? 1) };

      const gate = balanceGate.install(
        service,
        opts.gate,
        opts.myCashback,
        opts.rates,
      );
      const chain = chainRead.install(service, opts.onChain);

      const hook = opts.pgHook;

      const installQuerySpy = (
        handler: (
          execOrig: (...args: unknown[]) => Promise<unknown>,
          sql: string,
          args: unknown[],
        ) => Promise<unknown>,
      ) => {
        activeQueryHandler = handler;
        return () => {
          activeQueryHandler = null;
        };
      };

      if (hook?.type === 'failQuery') {
        let hits = 0;
        const targetNth = hook.nth ?? 1;
        installQuerySpy(async (execOrig, sql, args) => {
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
        });
      } else if (hook?.type === 'rivalWaiver') {
        let fired = false;
        const deactivate = installQuerySpy(async (execOrig, sql, args) => {
          if (
            !fired &&
            sql.includes('INSERT INTO') &&
            sql.includes('gogopass_benefit_redemptions')
          ) {
            fired = true;
            deactivate();
            await insertPgGoGoPassRedemption(pool, schema, RIVAL_WAIVER);
          }
          return execOrig(...args);
        });
      } else if (hook?.type === 'rivalCommand') {
        let fired = false;
        const deactivate = installQuerySpy(async (execOrig, sql, args) => {
          if (
            !fired &&
            sql.includes('INSERT INTO') &&
            sql.includes('withdraws')
          ) {
            fired = true;
            deactivate();
            await insertPgWithdraw(
              pool,
              schema,
              bankRow(190, 1, {
                idempotency_key: hook.key,
                idempotency_effect_hash: bankEffect(BANK),
              }),
            );
          }
          return execOrig(...args);
        });
      } else if (hook?.type === 'rivalLastUse') {
        let fired = false;
        const deactivate = installQuerySpy(async (execOrig, sql, args) => {
          if (
            !fired &&
            sql.includes('UPDATE') &&
            sql.includes('withdraw_fee_coupons')
          ) {
            fired = true;
            deactivate();
            await origPoolQuery(
              `UPDATE "${schema}".withdraw_fee_coupons SET quantity_used = 10 WHERE id = $1`,
              [String(couponOf('LASTONE')._id)],
            );
          }
          return execOrig(...args);
        });
      } else if (hook?.type === 'holdLifted') {
        let fired = false;
        const deactivate = installQuerySpy(async (execOrig, sql, args) => {
          if (!fired && sql.includes('UPDATE') && sql.includes('withdraws')) {
            fired = true;
            deactivate();
            await origPoolQuery(
              `UPDATE "${schema}".withdraws SET status = 'pending' WHERE id = $1`,
              [withdrawalId(320).toHexString()],
            );
          }
          return execOrig(...args);
        });
      } else if (hook?.type === 'strayRequest') {
        let fired = false;
        const deactivate = installQuerySpy(async (execOrig, sql, args) => {
          if (
            !fired &&
            sql.includes('UPDATE') &&
            sql.includes('withdraw_lock_seq')
          ) {
            fired = true;
            deactivate();
            await request(app.getHttpServer())
              .post('/claude/agent-view')
              .send({});
          }
          return execOrig(...args);
        });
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
        chain.mockRestore();
        gate.mockRestore();
      }
    });
  },
);
