import path from 'node:path';

import { Global, Module } from '@nestjs/common';
import mongoose, { Types, type ClientSession, type Connection } from 'mongoose';

import { AnalyticsService } from 'src/analytics/analytics.service';
import { AdminForwarderGuard } from 'src/auth/admin-forwarder.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { CountriesService } from 'src/countries/countries.service';
import { InvolveService } from 'src/involve/involve.service';
import { MediaModule } from 'src/media/media.module';
import { StoredMediaService } from 'src/media/stored-media.service';
import { NotificationService } from 'src/notification/notification.service';
import { Offer } from 'src/offer/schemas/offer.schema';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { useAdminSlice } from 'src/test-support/admin-slice';
import {
  RECORDED_BOOT_HOOK_TIMEOUT_MS,
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  callLog,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { recordedServiceCalls } from 'src/test-support/recorded-service-call';
import { User } from 'src/user/schemas/user.schema';
import { convertToTHB } from 'src/utils/helper';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { GoGoPassBenefitRedemption } from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';
import { WithdrawFeeCoupon } from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import { WithdrawFeeCouponRedemption } from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';

import { AdminActivityService } from './activity/admin-activity.service';
import { AdminService } from './admin.service';
import {
  RECORDING_ADMIN,
  commandLog as orderedCommandLog,
  pinObjectIds,
  rowChanges,
  type Row,
} from './brand-grouping/testing/recorded-effects';
import {
  asCaller,
  rejectCalls,
  setStepClock,
  type Around,
} from './brand-grouping/testing/recording-kit';
import { AuthAdminGuard } from './jwt-auth-admin.guard';
import {
  activityRows,
  commandLog as wireTextLog,
  storeFailures,
} from './member-activity/testing/recorded-effects';
import { AdminOfferRoutesRecordedModule } from './testing/offer-routes-recording';

/**
 * #6405 Part 31a, PR A: what the money routes of the root admin controller
 * answer, recorded on today's code before the Part's move PR takes the first
 * eight of the sixteen money methods of `admin.service.ts` behind the
 * data-access layer. Part 31b records the other eight.
 *
 * THE ROUTES AND THE METHODS:
 * - `GET /admin/withdraw-all` (`getWithdrawAll`, with its private
 *   `buildWithdrawSearchClauses`), 1xx;
 * - `GET /admin/withdraw-summary` (`getWithdrawSummary`), 2xx;
 * - `getConversionInvolveAll`, 3xx. No route calls it, so it is recorded as a
 *   service call (`recordedServiceCalls`) into
 *   `test-support/recorded/admin-money/service-calls/`;
 * - `GET /admin/conversion-all` (`getConversionAll`), 4xx;
 * - `GET /admin/conversion-all/summary` (`conversionListSummary`), 5xx;
 * - `GET /admin/conversion-all/export` (`exportConversionList`), 6xx;
 * - `POST /admin/getConversionInWithdraw` (`getConversionInWithdraw`), 7xx;
 * - `PATCH /admin/update-request-withdraw` (`updateRequestWithdraw`), 8xx and
 *   9xx. The one write: a transaction over `withdraws`, `users`, the fee
 *   coupon and its redemptions, the GoGoPass slots, the saved payout methods
 *   and the admin audit log, with an upload before it and member notices
 *   after it.
 *
 * THE APP. Part 36's `AdminOfferRoutesRecordedModule` of #6402 (the real
 * `AdminController` and `AdminService`, with the admin scope, roles and audit
 * modules), imported as it is, on `useAdminSlice`. Only the admin guards are
 * replaced, so the real `RolesGuard` runs and every role refusal is recorded.
 * What the money routes reach outside the store is a recording stand-in:
 * - `StoredMediaService` (the image store), through a stand-in `MediaModule`:
 *   `upload` answers a fixed key, `deleteStored` answers nothing; both log
 *   their calls (`media`), and a step may make either fail;
 * - `NotificationService` and `AnalyticsService`, which `AdminService` takes
 *   as `@Optional()` and the module does not provide, through a global module
 *   of this spec imported beside it, so the notices a money move sends are
 *   recorded (`outside`). Store failures inside the transaction are injected
 *   by `failInSession`, which keeps the call with the session named;
 * - `InvolveService`, whose one read `getConversionInvolveAll` makes answers
 *   what the step gives it (`involve`);
 * - `convertToTHB` of `utils/helper` (the USD rate the withdrawal summary
 *   reads over the network) answers the step's rate (`fx`).
 *
 * KEPT, per step: the request, the status, the headers and the body (byte for
 * byte); the driver commands on every collection these routes touch, twice:
 * - `wire`, each command as the whole text the driver puts on the wire,
 *   sorted (`member-activity/testing/recorded-effects.ts`), so the key order
 *   of every filter, projection, pipeline and update is pinned. It is listed
 *   first: it waits until the commands in flight have finished;
 * - `ordered`, for `update-request-withdraw` only: each command as the shared
 *   summary, in the order sent, with whether it ran in the transaction, plus
 *   every commit and abort (`brand-grouping/testing/recorded-effects.ts`).
 *   The read routes start reads together (`Promise.all`), so their order is
 *   not theirs to keep, and the field says so;
 * and every row change in those collections (`rows`, read through a second
 * connection), the audit rows the step added (`activity`), the calls of the
 * stand-ins, every log line, and the store failures a step injected.
 *
 * THE SEEDS are synthetic: ids that start `6405031a` (this Part), addresses on
 * `.invalid`, plainly fake account numbers and names, image keys under
 * `withdraw-slips/synthetic-`. Money amounts are decimal numbers as the stored
 * rows hold them, with values that cut and round differently (100.239,
 * 20.555), so the summary's cut-to-minor arithmetic shows.
 *
 * THE CLOCK. Every Date reads the frozen clock: 12:00 on 15 Nov 2026 in
 * Bangkok plus the step's number in minutes. Seeds are stamped 1 Nov 2026 plus
 * hours. Every step reseeds every collection, pins the id counter and sets its
 * own clock, so a step never starts from what an earlier one left and a run
 * narrowed to one step replays it. Two steps may not share a number.
 *
 * NOT RECORDED: an export of exactly 10,000 rows (the file would be about a
 * megabyte; 10,001 rows refused is step 615), and the export refusal when rows
 * arrive between the count and the read, which needs a writer at that seam.
 */
jest.mock('src/utils/helper', () => {
  const actual =
    jest.requireActual<typeof import('src/utils/helper')>('src/utils/helper');
  return { ...actual, convertToTHB: jest.fn() };
});

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** When a seeded row was stored: a fortnight before the recorded day. */
const SEEDED_AT = new Date('2026-11-01T05:00:00.000Z');
/** 12:00 on 15 Nov 2026 in Bangkok; a step's clock adds its number in minutes. */
const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');
const AUDIT_ROWS = 'admin_activity_events';
const SERVICE_CALLS = path.join(
  __dirname,
  '../test-support/recorded/admin-money/service-calls',
);

/** A fixed, synthetic id: `6405031a` marks this Part, then a group and a counter. */
function fixedId(group: number, n: number): Types.ObjectId {
  return new Types.ObjectId(
    `6405031a${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(14, '0')}`,
  );
}
const memberId = (n: number) => fixedId(1, n);
const withdrawId = (n: number) => fixedId(2, n);
const conversionId = (n: number) => fixedId(3, n);
const offerId = (n: number) => fixedId(4, n);
const feeRateId = (n: number) => fixedId(5, n);
const couponId = (n: number) => fixedId(6, n);
const redemptionId = (n: number) => fixedId(7, n);
const slotId = (n: number) => fixedId(8, n);
const methodId = (n: number) => fixedId(9, n);
const membershipId = (n: number) => fixedId(10, n);
const hex = (id: Types.ObjectId) => id.toHexString();

const hoursLater = (hours: number): Date =>
  new Date(SEEDED_AT.getTime() + hours * 3_600_000);

// ------------------------------------------------------------------ seeds

/** One `users` row, as stored (raw, so no schema default fills a field). */
function memberRow(n: number, row: Row = {}): Row {
  return {
    _id: memberId(n),
    email: `member${n}@example.invalid`,
    username: `synthetic_member_${n}`,
    id_firebase: `synthetic-firebase-${n}`,
    market: 'TH',
    withdraw_lock_seq: 0,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

/** One bank-transfer `withdraws` row of member `member`, stored `n` hours in. */
function withdrawRow(n: number, member: number, row: Row = {}): Row {
  return {
    _id: withdrawId(n),
    user_id: memberId(member),
    method: 'bank_transfer',
    status: 'pending',
    amount_total: 100,
    amount_net: 99,
    percent_fee: 1,
    withdraw_fee_final: 1,
    currency: 'THB',
    bank_name: 'Kasikornbank',
    account_number: `000-0-0000${n.toString().padStart(2, '0')}`,
    account_name: `Synthetic Account ${n}`,
    market: 'TH',
    createdAt: hoursLater(n),
    updatedAt: hoursLater(n),
    ...row,
  };
}

/** A MyCashback half of request `parent`. */
function companionRow(n: number, parent: number, row: Row = {}): Row {
  return withdrawRow(n, 1, {
    parent_withdraw_id: withdrawId(parent),
    method: 'mycashback',
    bank_name: undefined,
    account_number: undefined,
    account_name: undefined,
    amount_total: 20,
    amount_net: 20,
    withdraw_fee_final: 0,
    percent_fee: 0,
    ...row,
  });
}

/** Drops the keys whose value is `undefined`, so a seed never stores a null. */
function stored(row: Row): Row {
  return Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );
}

function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

/** One `conversions` row, `n` hours into the seed day. */
function conversionRow(n: number, row: Row = {}): Row {
  return {
    _id: conversionId(n),
    conversion_id: 9000 + n,
    offer_id: 501,
    offer_name: `Synthetic Offer ${n}`,
    merchant_id: 77,
    conversion_status: 'pending',
    aff_sub1: hex(memberId(1)),
    adv_sub1: `synthetic-adv1-${n}`,
    adv_sub2: `synthetic-adv2-${n}`,
    adv_sub3: `synthetic-adv3-${n}`,
    adv_sub4: `synthetic-adv4-${n}`,
    sale_amount: 1000,
    payout: 50,
    base_payout: 50,
    bonus_payout: 0,
    currency: 'THB',
    market: 'TH',
    datetime_conversion: hoursLater(n).toISOString(),
    createdAt: hoursLater(n),
    updatedAt: hoursLater(n),
    ...row,
  };
}

function offerRow(n: number, row: Row = {}): Row {
  return {
    _id: offerId(n),
    offer_id: 500 + n,
    name: `Synthetic Offer ${n}`,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

const FEE_RATE: Row = {
  _id: feeRateId(1),
  id: 'synthetic-fee-rate',
  feeWithdraw: 10,
  minimumWithdraw: 100,
  system: 20,
  store: 0,
  max_cap: 100,
  createdAt: SEEDED_AT,
  updatedAt: SEEDED_AT,
};

type World = {
  members?: Row[];
  withdraws?: Row[];
  conversions?: Row[];
  offers?: Row[];
  feeRates?: Row[];
  coupons?: Row[];
  redemptions?: Row[];
  slots?: Row[];
  methods?: Row[];
};

/**
 * The withdrawal list and summary world. Members 1 (TH), 2 (VN), 3 (TH, no
 * withdrawal: a search that only he matches finds nothing) and 4 (LA). Stored
 * against the newest-first order (oldest row last), so a list that forgot its
 * sort shows it.
 *
 * - 1 pending bank (TH), with live MyCashback half 2 and voided half 3;
 * - 4 approved PromptPay (TH), with a return reason and evidence (fields the
 *   schema hides) and approved half 5;
 * - 6 approved crypto (VN, USD), 7 rejected bank (VN);
 * - 8 a legacy row with no status (TH), 9 paid crypto (LA, USD);
 * - 10 completed bank named `promptpay (Citizen ID)` in lower case (TH);
 * - 11 awaiting payout details (VN), 12 `Pending` in capitals (TH);
 * - 13 a pending bank whose parent field is stored as null (TH), with a half
 *   rejected (14);
 * - 15 a pending bank of a member who is not stored (TH);
 * - 16 pending with no market field and no fee field (fee from percent).
 */
const LIST: World = {
  members: [
    memberRow(1, {
      email: 'alpha.member@example.invalid',
      username: 'alphamember',
    }),
    memberRow(2, {
      email: 'bravo@example.invalid',
      username: 'bravo_vn',
      market: 'VN',
    }),
    memberRow(3, {
      email: 'charlie@example.invalid',
      username: 'onlysearchname',
    }),
    memberRow(4, { email: 'delta@example.invalid', market: 'LA' }),
  ],
  withdraws: [
    withdrawRow(16, 1, {
      withdraw_fee_final: undefined,
      market: undefined,
      amount_total: 200.015,
      percent_fee: 2.5,
    }),
    withdrawRow(15, 99),
    companionRow(14, 13, { status: 'rejected' }),
    withdrawRow(13, 1, { parent_withdraw_id: null }),
    withdrawRow(12, 1, { status: 'Pending' }),
    withdrawRow(11, 2, {
      status: 'awaiting_payout_details',
      market: 'VN',
      bank_name: 'Vietcombank',
    }),
    withdrawRow(10, 1, {
      status: 'completed',
      bank_name: 'promptpay (Citizen ID)',
    }),
    withdrawRow(9, 4, {
      status: 'paid',
      method: 'solana_usdc',
      currency: 'USD',
      market: 'LA',
      amount_total: 12.345,
      withdraw_fee_final: 0.5,
      bank_name: undefined,
      address: 'synthetic-wallet-address-9',
    }),
    without(withdrawRow(8, 1, { account_name: 'Searchable Legacy' }), 'status'),
    withdrawRow(7, 2, {
      status: 'rejected',
      market: 'VN',
      bank_name: 'Vietcombank',
    }),
    withdrawRow(6, 2, {
      status: 'approved',
      method: 'minipay_auto',
      currency: 'USD',
      market: 'VN',
      amount_total: 10.009,
      withdraw_fee_final: 0.25,
      bank_name: undefined,
      address: 'synthetic-wallet-address-6',
    }),
    companionRow(5, 4, { status: 'approved', amount_total: 5.555 }),
    withdrawRow(4, 1, {
      status: 'approved',
      bank_name: 'PromptPay (Phone)',
      return_reason: 'synthetic hidden reason',
      return_evidence_file: 'withdraw-slips/synthetic-hidden-evidence.png',
      mycashback_companion_amount: 5.555,
    }),
    companionRow(3, 1, {
      amount_total: 7,
      mycashback_voided_at: hoursLater(30),
    }),
    companionRow(2, 1, { amount_total: 20.555 }),
    withdrawRow(1, 1, {
      amount_total: 100.239,
      withdraw_fee_final: 1.5,
      mycashback_companion_amount: 20.555,
      account_number: '123-4-56789',
      account_name: 'Synthetic One',
    }),
  ].map(stored),
};

/**
 * The conversion list world. Offers 1 (offer 501, no source: Involve) and 2
 * (offer 501 of Optimise: the same id in another network, a decoy the join
 * must not take), 3 (offer 503 with its own payout fields). Conversions in
 * every status spelling and market, stored oldest first by id but with their
 * conversion instants out of that order.
 */
const CONVERSIONS: World = {
  feeRates: [FEE_RATE],
  offers: [
    offerRow(1, { offer_id: 501 }),
    offerRow(2, { offer_id: 501, source: 'optimise', name: 'Decoy' }),
    offerRow(3, { offer_id: 503, store_percent: 10 }),
  ],
  conversions: [
    conversionRow(1, {
      conversion_status: 'pending',
      payout: 500,
      base_payout: 500,
    }),
    conversionRow(2, { conversion_status: '  PENDING  ', market: 'VN' }),
    conversionRow(3, {
      conversion_status: 'approved',
      offer_id: 503,
      aff_sub1: `user_id:${hex(memberId(2))}`,
    }),
    conversionRow(4, {
      conversion_status: 'Paid',
      datetime_conversion: hoursLater(40).toISOString(),
    }),
    conversionRow(5, {
      conversion_status: 'paid',
      market: 'LA',
      payout: 500,
      base_payout: 500,
    }),
    conversionRow(6, { conversion_status: 'rejected', adv_sub2: 'Needle-Two' }),
    conversionRow(7, { conversion_status: 'unapproved' }),
    conversionRow(8, {
      conversion_status: 'pending',
      conversion_id: '9008',
      adv_sub1: 'a.*b',
    }),
    conversionRow(9, {
      conversion_status: 'approved',
      source: 'optimise',
      partner_reversal_open_at: hoursLater(50),
      raw: {
        original_conversion_status: 'pending',
        release_refused_reason: 'synthetic refusal',
      },
    }),
    conversionRow(10, {
      conversion_status: 'held',
      flag_reason: 'missing_click',
      market: undefined,
      original_currency: 'VND',
      original_sale_amount: 250000,
      ingest_fx_rate: 0.00004,
    }),
    conversionRow(11, {
      conversion_status: 'approved',
      partner_status: 'approved',
      partner_approved_at: hoursLater(11),
    }),
    conversionRow(12, {
      conversion_status: 'approved',
      partner_status: 'paid',
      partner_paid_at: hoursLater(12),
    }),
  ].map(stored),
};

/** The approver every request of the write route comes from by default. */
const APPROVER_EMAIL = 'approver@example.invalid';

/**
 * The withdrawal update world. Members: 1 (TH, the usual owner), 2 (TH,
 * frozen wallet), 3 (TH, merged into 1), 4 (VN), 5 (TH, whose address is the
 * approver's own in another case). Coupons: 1 (three used), 2 (none used).
 *
 * Requests (bank transfers of member 1 unless said):
 * - 21 pending with a slip, coupon 1 redeemed (redemption 21) and GoGoPass
 *   slot 21, live half 22 (pending, 20) and voided half 23;
 * - 24 pending, no slip;
 * - 25 approved with a slip, coupon 1 redeemed (redemption 25), half 26
 *   approved and half 27 already rejected; account `123-456-7890`, which two
 *   of the member's saved methods hold in other spellings;
 * - 28 awaiting payout details with half 29 awaiting too;
 * - 30 pending crypto; 31 pending manual with a slip;
 * - 32 frozen member, 33 merged member, 34 VN member, 35 the approver's own
 *   member account, each pending with a slip;
 * - 36 pending with a slip and its own MyCashback void stamp;
 * - 37 pending with a slip that expects a 50 half but has a 20 one (38);
 * - 39 legacy `completed` with a slip; 40 returned already, with evidence;
 * - 41 pending with coupon 2 redeemed (redemption 41), whose count is 0;
 * - 42 rejected already.
 */
const PAY: World = {
  members: [
    memberRow(1),
    memberRow(2, { wallet_frozen: true }),
    memberRow(3, { merged_into_user_id: memberId(1) }),
    memberRow(4, { market: 'VN' }),
    memberRow(5, { email: 'Approver@Example.invalid' }),
  ],
  withdraws: [
    withdrawRow(21, 1, {
      slip_file: 'withdraw-slips/synthetic-existing-21.png',
      coupon_id: couponId(1),
      coupon_code: 'SYNTH10',
      mycashback_companion_amount: 20,
    }),
    companionRow(22, 21),
    companionRow(23, 21, {
      amount_total: 9,
      mycashback_voided_at: hoursLater(30),
    }),
    withdrawRow(24, 1),
    withdrawRow(25, 1, {
      status: 'approved',
      slip_file: 'withdraw-slips/synthetic-existing-25.png',
      coupon_id: couponId(1),
      coupon_code: 'SYNTH10',
      account_number: '123-456-7890',
      mycashback_companion_amount: 20,
    }),
    companionRow(26, 25, { status: 'approved' }),
    companionRow(27, 25, { status: 'rejected', amount_total: 4 }),
    withdrawRow(28, 1, {
      status: 'awaiting_payout_details',
      payout_correction_fields: ['account_number'],
      payout_correction_requested_at: hoursLater(29),
      payout_correction_requested_by: 'synthetic-earlier-admin',
    }),
    companionRow(29, 28, { status: 'awaiting_payout_details' }),
    withdrawRow(30, 1, { method: 'minipay_auto', bank_name: undefined }),
    withdrawRow(31, 1, {
      withdraw_mode: 'manual',
      slip_file: 'withdraw-slips/synthetic-existing-31.png',
    }),
    withdrawRow(32, 2, {
      slip_file: 'withdraw-slips/synthetic-existing-32.png',
    }),
    withdrawRow(33, 3, {
      slip_file: 'withdraw-slips/synthetic-existing-33.png',
    }),
    withdrawRow(34, 4, {
      market: 'VN',
      slip_file: 'withdraw-slips/synthetic-existing-34.png',
    }),
    withdrawRow(35, 5, {
      slip_file: 'withdraw-slips/synthetic-existing-35.png',
    }),
    withdrawRow(36, 1, {
      slip_file: 'withdraw-slips/synthetic-existing-36.png',
      mycashback_voided_at: hoursLater(31),
    }),
    withdrawRow(37, 1, {
      slip_file: 'withdraw-slips/synthetic-existing-37.png',
      mycashback_companion_amount: 50,
    }),
    companionRow(38, 37),
    withdrawRow(39, 1, {
      status: 'completed',
      slip_file: 'withdraw-slips/synthetic-existing-39.png',
    }),
    withdrawRow(40, 1, {
      status: 'returned',
      slip_file: 'withdraw-slips/synthetic-existing-40.png',
      return_reason: 'synthetic earlier return',
      return_evidence_file: 'withdraw-slips/synthetic-earlier-evidence.png',
    }),
    withdrawRow(41, 1, { coupon_id: couponId(2), coupon_code: 'SYNTHZERO' }),
    withdrawRow(42, 1, { status: 'rejected', rejection_reason: 'synthetic' }),
  ].map(stored),
  coupons: [
    {
      _id: couponId(1),
      code: 'SYNTH10',
      quantity: 10,
      quantity_used: 3,
      createdAt: SEEDED_AT,
      updatedAt: SEEDED_AT,
    },
    {
      _id: couponId(2),
      code: 'SYNTHZERO',
      quantity: 10,
      quantity_used: 0,
      createdAt: SEEDED_AT,
      updatedAt: SEEDED_AT,
    },
  ],
  redemptions: [21, 25, 41].map((n) => ({
    _id: redemptionId(n),
    coupon_id: n === 41 ? couponId(2) : couponId(1),
    withdraw_id: withdrawId(n),
    user_id: memberId(1),
    code_snapshot: n === 41 ? 'SYNTHZERO' : 'SYNTH10',
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
  })),
  slots: [
    {
      _id: slotId(21),
      withdraw_id: withdrawId(21),
      user_id: memberId(1),
      membership_id: membershipId(1),
      benefit_key: 'withdraw_fee_waiver',
      period_start: hoursLater(0),
      period_end: hoursLater(720),
      slot: 1,
      discount_amount: 10,
      createdAt: SEEDED_AT,
      updatedAt: SEEDED_AT,
    },
  ],
  methods: [
    {
      _id: methodId(1),
      user_id: memberId(1),
      bank_name: 'Kasikornbank',
      account_no: '1234567890',
      createdAt: SEEDED_AT,
      updatedAt: SEEDED_AT,
    },
    {
      _id: methodId(2),
      user_id: memberId(1),
      bank_name: 'Kasikornbank',
      account_no: '123 456 7890',
      createdAt: SEEDED_AT,
      updatedAt: SEEDED_AT,
    },
    {
      _id: methodId(3),
      user_id: memberId(1),
      bank_name: 'Kasikornbank',
      account_no: '1234567899',
      createdAt: SEEDED_AT,
      updatedAt: SEEDED_AT,
    },
    {
      _id: methodId(4),
      user_id: memberId(2),
      bank_name: 'Kasikornbank',
      account_no: '1234567890',
      createdAt: SEEDED_AT,
      updatedAt: SEEDED_AT,
    },
  ],
};

// ---------------------------------------------------------------- callers

const caller: Row = {
  ...structuredClone(RECORDING_ADMIN),
  email: APPROVER_EMAIL,
};
const VIEWER = { role: 'viewer' };
const SUPPORT = { role: 'support' };
const APPROVER = { role: 'approver' };
const ACCOUNTANT = { role: 'accountant' };
const NO_ROLE = { role: undefined };
const THAILAND = { scope: { kind: 'country', countryCodes: ['TH'] } };
const NO_COUNTRIES = { scope: { kind: 'country', countryCodes: [] } };
const NO_SUBJECT = { sub: '', username: '' };
const NO_EMAIL = { email: undefined };

// -------------------------------------------------------------- requests

const query = (params: Record<string, string> = {}): string => {
  const pairs = Object.entries(params);
  return pairs.length === 0 ? '' : `?${new URLSearchParams(pairs).toString()}`;
};
const get = (
  route: string,
  params?: Record<string, string>,
): RecordedRequest => ({
  method: 'GET',
  path: `/admin/${route}${query(params)}`,
});
const withdrawList = (params?: Record<string, string>) =>
  get('withdraw-all', params);
const withdrawSummary = (params?: Record<string, string>) =>
  get('withdraw-summary', params);
const conversionList = (params?: Record<string, string>) =>
  get('conversion-all', params);
const conversionCounts = (params?: Record<string, string>) =>
  get('conversion-all/summary', params);
const conversionFile = (params?: Record<string, string>) =>
  get('conversion-all/export', params);
const inWithdraw = (body: unknown): RecordedRequest => ({
  method: 'POST',
  path: '/admin/getConversionInWithdraw',
  body,
});
const update = (body: Row): RecordedRequest => ({
  method: 'PATCH',
  path: '/admin/update-request-withdraw',
  body,
});

/** A multipart update with one image, as the admin withdrawal page sends it. */
const BOUNDARY = 'SyntheticBoundary31a';
function updateWithFile(
  fields: Record<string, string>,
  name: string,
): RecordedRequest {
  const parts = Object.entries(fields).map(
    ([key, value]) =>
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`,
  );
  parts.push(
    `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: image/png\r\n\r\nsynthetic image bytes of ${name}\r\n`,
  );
  return {
    method: 'PATCH',
    path: '/admin/update-request-withdraw',
    headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
    body: `${parts.join('')}--${BOUNDARY}--\r\n`,
  };
}

// ---------------------------------------------------------------- effects

/** Texts outside printable ASCII written as `<U+XXXX>`, so a file stays ASCII. */
function asciiTexts(source: EffectSource): EffectSource {
  return {
    begin: () => source.begin(),
    async end() {
      const texts = (await source.end()) as string[];
      return texts.map((text) =>
        text.replace(
          /[^\t\n\r -~]/g,
          (ch) =>
            `<U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`,
        ),
      );
    },
  };
}

/** The ordered log for the steps that keep it; the others say why not. */
let keepOrder = false;
function orderedOnly(source: EffectSource): EffectSource {
  return {
    begin: () => source.begin(),
    async end() {
      const taken = await source.end();
      return keepOrder
        ? taken
        : 'not kept: a read route starts its reads together';
    },
  };
}

async function replaceRows(
  side: Connection,
  collection: string,
  rows: readonly Row[],
): Promise<void> {
  await side.collection(collection).deleteMany({});
  if (rows.length > 0) {
    await side
      .collection(collection)
      .insertMany(rows.map((row) => ({ ...row })));
  }
}

const mediaCalls = callLog();
const sessionFailures = callLog();

/** Options with a session keep its place, not the driver object. */
function namedSession(arg: unknown): unknown {
  if (arg && typeof arg === 'object' && 'session' in arg) {
    return { ...arg, session: '<the transaction>' };
  }
  return arg;
}

/** The failures `storeFailures` injected, then those `failInSession` did. */
function bothFailures(...sources: EffectSource[]): EffectSource {
  return {
    async begin() {
      for (const source of sources) await source.begin();
    },
    async end() {
      const all: unknown[] = [];
      for (const source of sources) {
        all.push(...((await source.end()) as unknown[]));
      }
      return all;
    },
  };
}
const outsideCalls = callLog();
const fxCalls = callLog();
const involveCalls = callLog();

type Install = () => () => void;
type StepOptions = {
  world?: World;
  as?: Row;
  env?: Record<string, string | undefined>;
  installs?: Install[];
  /** Adds rows to the world's lists after it is copied. */
  extra?: Partial<World>;
};

/** Runs `go` with each install in place, and takes them away after. */
const withInstalled =
  (installs: Install[]): Around =>
  async (go) => {
    const restores = installs.map((install) => install());
    try {
      await go();
    } finally {
      for (const restore of restores.reverse()) restore();
    }
  };

function withEnv(env: Record<string, string | undefined>): Install {
  return () => {
    const saved = new Map<string, string | undefined>();
    for (const [key, value] of Object.entries(env)) {
      saved.set(key, process.env[key]);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return () => {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    };
  };
}

// ---------------------------------------------------------- stand-ins

type MediaBehaviour = { uploadFails?: boolean; deleteFails?: boolean };
let media: MediaBehaviour = {};
const mediaStandIn = {
  upload: (file: Express.Multer.File, folder: string) => {
    mediaCalls.record('upload', {
      originalname: file?.originalname,
      mimetype: file?.mimetype,
      size: file?.size,
      bytes: file?.buffer?.toString('utf8'),
      folder,
    });
    if (media.uploadFails) return Promise.reject(new Error('storage down'));
    return Promise.resolve(
      `${folder}/synthetic-uploaded-${file?.originalname}`,
    );
  },
  deleteStored: (key: string) => {
    mediaCalls.record('deleteStored', key);
    if (media.deleteFails) return Promise.reject(new Error('storage down'));
    return Promise.resolve();
  },
};

/**
 * A stand-in for `MediaModule`: the image store the withdrawal evidence goes
 * to. Its two calls are logged; nothing leaves the process.
 */
@Module({
  providers: [{ provide: StoredMediaService, useValue: mediaStandIn }],
  exports: [StoredMediaService],
})
class MediaStandInModule {}

let noticeFails = false;
/**
 * `NotificationService` and `AnalyticsService` for the whole app. `AdminService`
 * takes both as `@Optional()`; the recorded module does not provide them, so
 * without this module a money move would notify nobody and the recordings could
 * not show the notices it sends.
 */
@Global()
@Module({
  providers: [
    {
      provide: NotificationService,
      useValue: {
        dispatch: (input: unknown) => {
          outsideCalls.record('notifications.dispatch', input);
          return noticeFails
            ? Promise.reject(new Error('notice store down'))
            : Promise.resolve({ sent: true });
        },
      },
    },
    {
      provide: AnalyticsService,
      useValue: {
        capture: (event: string, who: unknown, props: unknown) => {
          outsideCalls.record('analytics.capture', event, who, props);
          return Promise.resolve();
        },
      },
    },
  ],
  exports: [NotificationService, AnalyticsService],
})
class OutsideServicesRecordedModule {}

/** Part 36's admin routes module, with the outside services beside it. */
@Module({
  imports: [AdminOfferRoutesRecordedModule, OutsideServicesRecordedModule],
})
class AdminMoneyRecordedModule {}

const fx = convertToTHB as jest.MockedFunction<typeof convertToTHB>;
let fxAnswer: { amount: number | null; exchangeRate: number | null } = {
  amount: 35.5,
  exchangeRate: 35.5,
};

let involveAnswer: unknown = undefined;
const involveStandIn = {
  getConversionAll: (paging: unknown, filter: unknown) => {
    involveCalls.record('getConversionAll', paging, filter);
    return Promise.resolve(structuredClone(involveAnswer));
  },
};

describeLocalMongo(
  'admin money routes (Part 31a), recorded on real MongoDB',
  () => {
    let side: Connection;
    let booted: () => Connection = () => {
      throw new Error('The recorded app has not booted yet.');
    };
    const failures = storeFailures(() => booted());
    const collectionOf = (model: string) =>
      booted().model(model).collection.collectionName;
    const DATA_MODELS = [
      User.name,
      Withdraw.name,
      Conversion.name,
      Offer.name,
      FeeRate.name,
      WithdrawFeeCoupon.name,
      WithdrawFeeCouponRedemption.name,
      GoGoPassBenefitRedemption.name,
      WithdrawMethod.name,
    ];
    const dataRows = () => DATA_MODELS.map(collectionOf);
    const recorded = () => [...dataRows(), AUDIT_ROWS];

    const { replay, connection, nestApp } = useAdminSlice(
      'admin-money',
      baseMongoUri!,
      {
        module: AdminMoneyRecordedModule,
        guards: [
          AuthAdminGuard,
          AdminForwarderGuard,
          RateLimitGuard,
          WebMcpBudgetGuard,
        ],
        user: caller,
        standIns: [[MediaModule, MediaStandInModule]],
        providers: [[InvolveService, involveStandIn]],
        bootstrapWork: [[CountriesService.prototype, 'seedCompiledCountries']],
        env: {
          JWT_ADMIN_SECRET: 'recorded-secret',
          RAILWAY_ENVIRONMENT_NAME: undefined,
          MAINTENANCE_WRITES_FROZEN_ENABLED: undefined,
          WITHDRAWALS_ENABLED: undefined,
          WITHDRAWAL_SETTLEMENTS_ENABLED: undefined,
          WITHDRAW_APPROVAL_ACCOUNTANT_ONLY: undefined,
          PAID_ONLY_WITHDRAW_FROM: undefined,
          MAX_CAP_ENFORCE_FROM: undefined,
        },
        mongo: { monitorCommands: true },
        // The audit rows are read by `activityRows`, through the second
        // connection, with the TTL stamp as a marker.
        newRowsIn: [],
        effects: {
          wire: asciiTexts(wireTextLog(() => connection(), recorded)),
          ordered: orderedOnly(orderedCommandLog(() => connection(), recorded)),
          rows: rowChanges(() => side, dataRows),
          activity: activityRows(() => side),
          media: mediaCalls.source,
          outside: outsideCalls.source,
          fx: fxCalls.source,
          logs: everyLogEffect(),
          failures: bothFailures(failures.source, sessionFailures.source),
        },
      },
    );
    booted = connection;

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
      await Promise.all(
        Object.values(connection().models).map((model) =>
          model.createIndexes(),
        ),
      );
      // A read event inserted at the recorded clock expires on 15 Nov 2027: its
      // TTL index would delete it once the real date passes that, in the middle
      // of a step. The index is dropped in this test database, and the drop is
      // checked.
      const auditLog = side.collection(AUDIT_ROWS);
      await auditLog.dropIndex('ttl_admin_activity_read_event');
      if (
        (await auditLog.indexes()).some(
          (index) => 'expireAfterSeconds' in index,
        )
      ) {
        throw new Error('The audit log still has a TTL index.');
      }
    }, RECORDED_BOOT_HOOK_TIMEOUT_MS);

    afterAll(async () => {
      await side?.close();
    });

    async function seed(
      world: World,
      extra: Partial<World> = {},
    ): Promise<void> {
      const lists: Array<[string, keyof World]> = [
        [User.name, 'members'],
        [Withdraw.name, 'withdraws'],
        [Conversion.name, 'conversions'],
        [Offer.name, 'offers'],
        [FeeRate.name, 'feeRates'],
        [WithdrawFeeCoupon.name, 'coupons'],
        [WithdrawFeeCouponRedemption.name, 'redemptions'],
        [GoGoPassBenefitRedemption.name, 'slots'],
        [WithdrawMethod.name, 'methods'],
      ];
      for (const [model, key] of lists) {
        await replaceRows(side, collectionOf(model), [
          ...(world[key] ?? []),
          ...(extra[key] ?? []),
        ]);
      }
      await side.collection(AUDIT_ROWS).deleteMany({});
    }

    function prepare(stepName: string, opts: StepOptions, fallback: World) {
      media = {};
      noticeFails = false;
      fxAnswer = { amount: 35.5, exchangeRate: 35.5 };
      involveAnswer = undefined;
      return seed(opts.world ?? fallback, opts.extra).then(() => {
        pinObjectIds();
        setStepClock(stepName, STEP_BASE);
      });
    }

    async function run(
      stepName: string,
      req: RecordedRequest,
      opts: StepOptions,
      fallback: World,
      ordered: boolean,
    ): Promise<void> {
      await prepare(stepName, opts, fallback);
      keepOrder = ordered;
      const installs = [
        ...(opts.env ? [withEnv(opts.env)] : []),
        ...(opts.installs ?? []),
      ];
      try {
        await asCaller(caller, opts.as ?? {}, () =>
          withInstalled(installs)(() => replay(stepName, req)),
        );
      } finally {
        keepOrder = false;
      }
    }

    const numbers = new Set<number>();
    const claim = (stepName: string) => {
      const number = Number.parseInt(stepName, 10);
      if (Number.isNaN(number) || numbers.has(number)) {
        throw new Error(
          `Step "${stepName}" needs a number of its own: the number is its clock.`,
        );
      }
      numbers.add(number);
    };
    const stepOn =
      (fallback: World, ordered = false) =>
      (stepName: string, req: RecordedRequest, opts: StepOptions = {}) => {
        claim(stepName);
        it(stepName, () => run(stepName, req, opts, fallback, ordered));
      };

    /** The nth call of `model[method]` fails when it runs (see `storeFailures`). */
    const failOn =
      (
        model: { name: string },
        method: string,
        nth = 1,
        options?: Parameters<typeof failures.failOn>[3],
      ): Install =>
      () =>
        failures.failOn(model, method, nth, options);

    /**
     * `failOn` for a write that runs in the transaction: `storeFailures` keeps
     * the call's arguments as JSON, and the session in them is a driver object
     * JSON cannot hold. This keeps them with the session named instead, and
     * the call fails when it runs, as `failOn`'s does.
     */
    const failInSession =
      (model: { name: string }, method: string, nth = 1): Install =>
      () => {
        const target = booted().model(model.name) as unknown as Record<
          string,
          (...args: unknown[]) => object
        >;
        const original = target[method].bind(target);
        let seen = 0;
        const spy = jest.spyOn(target, method).mockImplementation(((
          ...args: unknown[]
        ) => {
          const query = original(...args);
          seen += 1;
          if (seen !== nth) return query;
          sessionFailures.record({
            model: model.name,
            method,
            nth,
            call: JSON.parse(JSON.stringify(args.map(namedSession))),
          });
          (query as unknown as { exec: () => Promise<never> }).exec = () =>
            Promise.reject(new Error('mongo down'));
          return query;
        }) as never);
        return () => spy.mockRestore();
      };

    /**
     * The first session the service opens commits for real, then its
     * `withTransaction` rejects, as a driver that loses the commit's reply
     * does. Part 33dA: the service must then find this attempt's own evidence
     * in the stored row and answer that row, keeping the upload.
     */
    const commitThenReject = (): Install => () => {
      const target = booted() as unknown as {
        startSession: (...args: unknown[]) => Promise<ClientSession>;
      };
      const original = target.startSession.bind(target);
      let opened = 0;
      const spy = jest.spyOn(target, 'startSession').mockImplementation(((
        ...args: unknown[]
      ) =>
        original(...args).then((session) => {
          opened += 1;
          if (opened !== 1) return session;
          const commit = session.withTransaction.bind(session);
          session.withTransaction = (async (
            ...callArgs: Parameters<ClientSession['withTransaction']>
          ) => {
            await commit(...callArgs);
            sessionFailures.record({
              session: 1,
              method: 'withTransaction',
              after: 'its commit',
              error: 'commit reply lost',
            });
            throw new Error('commit reply lost');
          }) as ClientSession['withTransaction'];
          return session;
        })) as never);
      return () => spy.mockRestore();
    };

    /** The nth call of a service method rejects, as a store that is down does. */
    const failService =
      (target: object, method: string, nth = 1): Install =>
      () => {
        const spy = rejectCalls(target, method, [nth]);
        return () => spy.mockRestore();
      };

    const set =
      (change: () => void): Install =>
      () => {
        change();
        return () => undefined;
      };

    const withdrawModel = { name: Withdraw.name };
    const memberModel = { name: User.name };
    const conversionModel = { name: Conversion.name };
    const feeRateModel = { name: FeeRate.name };
    const couponModel = { name: WithdrawFeeCoupon.name };
    const methodModel = { name: WithdrawMethod.name };
    const audit = AdminActivityService.prototype;

    beforeAll(() => {
      fx.mockImplementation(async (currency: string, amount: number) => {
        fxCalls.record('convertToTHB', currency, amount);
        return { ...fxAnswer };
      });
    });

    // ========================================================================
    // GET /admin/withdraw-all
    // ========================================================================
    describe('GET /admin/withdraw-all', () => {
      const step = stepOn(LIST);
      step(
        '100-default-page-is-parents-newest-first-with-live-halves',
        withdrawList(),
      );
      step('101-oldest-first', withdrawList({ sort: 'oldest' }));
      step('102-asc-is-oldest-first', withdrawList({ sort: 'asc' }));
      step(
        '103-padded-capital-oldest-is-oldest-first',
        withdrawList({ sort: '  OLDEST ' }),
      );
      step(
        '104-unknown-sort-is-newest-first',
        withdrawList({ sort: 'newest' }),
      );
      step('105-second-page-of-three', withdrawList({ page: '2', limit: '3' }));
      step(
        '106-limit-above-the-cap-is-the-cap',
        withdrawList({ limit: '101' }),
      );
      step(
        '107-limit-zero-and-page-zero-are-defaults',
        withdrawList({ limit: '0', page: '0' }),
      );
      step(
        '108-text-paging-is-default',
        withdrawList({ limit: 'abc', page: 'xyz' }),
      );
      step(
        '109-page-past-the-end-is-empty',
        withdrawList({ page: '50', limit: '5' }),
      );
      step('110-exact-status', withdrawList({ status: 'pending' }));
      step(
        '111-capital-status-is-matched-as-sent',
        withdrawList({ status: 'Pending' }),
      );
      step(
        '112-status-wins-over-exclude-status',
        withdrawList({ status: 'rejected', excludeStatus: 'rejected' }),
      );
      step(
        '113-exclude-pending-keeps-rows-without-status',
        withdrawList({ excludeStatus: 'pending' }),
      );
      step(
        '114-exclude-list-is-trimmed-and-lower-cased',
        withdrawList({ excludeStatus: ' Pending, ,REJECTED ' }),
      );
      step(
        '115-exclude-of-commas-only-is-no-filter',
        withdrawList({ excludeStatus: ' , ,' }),
      );
      step('116-promptpay', withdrawList({ method: 'promptpay' }));
      step(
        '117-padded-capital-promptpay',
        withdrawList({ method: ' PromptPay ' }),
      );
      step('118-bank', withdrawList({ method: 'bank' }));
      step('119-bank-only', withdrawList({ method: 'bank_only' }));
      step('120-crypto', withdrawList({ method: 'crypto' }));
      step('121-web3', withdrawList({ method: 'web3' }));
      step(
        '122-other-method-is-matched-as-sent',
        withdrawList({ method: 'minipay_auto' }),
      );
      step(
        '123-capital-method-is-matched-as-sent',
        withdrawList({ method: 'Bank_Transfer' }),
      );
      step('124-market', withdrawList({ market: 'VN' }));
      step('125-lower-case-market', withdrawList({ market: 'vn' }));
      step(
        '126-unsupported-market-gets-nothing',
        withdrawList({ market: 'XX' }),
      );
      step('127-thailand-admin-sees-thailand', withdrawList(), {
        as: THAILAND,
      });
      step(
        '128-thailand-admin-asking-vietnam-gets-nothing',
        withdrawList({ market: 'VN' }),
        {
          as: THAILAND,
        },
      );
      step('129-admin-with-no-countries-gets-nothing', withdrawList(), {
        as: NO_COUNTRIES,
      });
      step('130-search-by-email', withdrawList({ search: 'ALPHA.member' }));
      step('131-search-by-username', withdrawList({ search: 'bravo_' }));
      step(
        '132-search-by-account-number',
        withdrawList({ search: '123-4-567' }),
      );
      step('133-search-by-bank-name', withdrawList({ search: 'vietcom' }));
      step(
        '134-search-by-account-name',
        withdrawList({ search: 'searchable legacy' }),
      );
      step(
        '135-search-by-wallet-address',
        withdrawList({ search: 'wallet-address-9' }),
      );
      step('136-search-by-status-text', withdrawList({ search: 'awaiting' }));
      step('137-search-by-method-text', withdrawList({ search: 'solana' }));
      step(
        '138-search-by-member-id',
        withdrawList({ search: ` ${hex(memberId(2))} ` }),
      );
      step(
        '139-upper-case-member-id-is-an-id',
        withdrawList({ search: hex(memberId(4)).toUpperCase() }),
      );
      step(
        '140-twelve-characters-are-text',
        withdrawList({ search: 'abcdefghijkl' }),
      );
      step('141-pattern-characters-are-text', withdrawList({ search: 'a.*' }));
      step(
        '142-member-without-a-withdrawal-is-not-searched',
        withdrawList({ search: 'onlysearchname' }),
      );
      step(
        '143-member-search-stays-inside-the-filters',
        withdrawList({ search: 'bravo', status: 'rejected' }),
      );
      step(
        '144-search-that-matches-nothing',
        withdrawList({ search: 'zzz-no-row' }),
      );
      step('145-search-in-thailand-scope', withdrawList({ search: 'bravo' }), {
        as: THAILAND,
      });
      step('146-empty-store', withdrawList(), { world: {} });
      step('147-viewer-reads', withdrawList(), { as: VIEWER });
      step('148-missing-role-reads-as-a-viewer', withdrawList(), {
        as: NO_ROLE,
      });
      step('149-no-subject-is-refused', withdrawList(), {
        as: NO_SUBJECT,
      });
      step('150-list-read-fails', withdrawList(), {
        installs: [failOn(withdrawModel, 'find', 1)],
      });
      step('151-count-fails', withdrawList(), {
        installs: [failOn(withdrawModel, 'countDocuments', 1)],
      });
      step('152-half-read-fails', withdrawList(), {
        installs: [failOn(withdrawModel, 'find', 2)],
      });
      step('153-withdrawer-ids-read-fails', withdrawList({ search: 'alpha' }), {
        installs: [failOn(withdrawModel, 'distinct', 1)],
      });
      step('154-member-search-read-fails', withdrawList({ search: 'alpha' }), {
        installs: [failOn(memberModel, 'find', 1)],
      });
      step('155-read-row-fails', withdrawList(), {
        installs: [failService(audit, 'appendRead')],
      });
    });

    // ========================================================================
    // GET /admin/withdraw-summary
    // ========================================================================
    describe('GET /admin/withdraw-summary', () => {
      const step = stepOn(LIST);
      step('200-every-market', withdrawSummary());
      step('201-market', withdrawSummary({ market: 'TH' }));
      step(
        '202-unsupported-market-counts-zero',
        withdrawSummary({ market: 'XX' }),
      );
      step('203-thailand-admin', withdrawSummary(), { as: THAILAND });
      step(
        '204-thailand-admin-asking-vietnam-gets-zeros',
        withdrawSummary({ market: 'VN' }),
        {
          as: THAILAND,
        },
      );
      step('205-admin-with-no-countries-gets-zeros', withdrawSummary(), {
        as: NO_COUNTRIES,
      });
      step('206-rate-unavailable-uses-34', withdrawSummary(), {
        installs: [
          set(() => (fxAnswer = { amount: null, exchangeRate: null })),
        ],
      });
      step('207-rate-not-finite-uses-34', withdrawSummary(), {
        installs: [
          set(() => (fxAnswer = { amount: 1, exchangeRate: Number.NaN })),
        ],
      });
      step(
        '208-thai-rows-only-read-no-rate',
        withdrawSummary({ market: 'TH' }),
        {
          installs: [
            set(() => (fxAnswer = { amount: null, exchangeRate: null })),
          ],
        },
      );
      step('209-empty-store', withdrawSummary(), { world: {} });
      step(
        '210-fee-larger-than-the-amount-counts-zero',
        withdrawSummary({ market: 'TH' }),
        {
          world: {
            members: LIST.members,
            withdraws: [
              withdrawRow(60, 1, { amount_total: 1, withdraw_fee_final: 5 }),
            ],
          },
        },
      );
      step(
        '211-halves-in-another-state-than-a-pending-request',
        withdrawSummary(),
        {
          world: {
            members: LIST.members,
            withdraws: [
              withdrawRow(61, 1, { mycashback_companion_amount: 30 }),
              stored(
                companionRow(62, 61, { status: 'approved', amount_total: 30 }),
              ),
              withdrawRow(63, 1, { status: 'paid' }),
              stored(
                companionRow(64, 63, { status: 'pending', amount_total: 3 }),
              ),
            ].map(stored),
          },
        },
      );
      step('212-viewer-reads', withdrawSummary(), { as: VIEWER });
      step('213-missing-role-reads-as-a-viewer', withdrawSummary(), {
        as: NO_ROLE,
      });
      step('214-request-read-fails', withdrawSummary(), {
        installs: [failOn(withdrawModel, 'find', 1)],
      });
      step('215-half-read-fails', withdrawSummary(), {
        installs: [failOn(withdrawModel, 'find', 2)],
      });
    });

    // ========================================================================
    // getConversionInvolveAll (no route: a service call)
    // ========================================================================
    describe('AdminService.getConversionInvolveAll (service call)', () => {
      const serviceReplay = recordedServiceCalls(SERVICE_CALLS, {
        effects: {
          wire: asciiTexts(wireTextLog(() => connection(), recorded)),
          involve: involveCalls.source,
          logs: everyLogEffect(),
        },
      });
      afterAll(() => {
        checkEveryStepReplayed(
          serviceReplay.unreplayed(),
          SERVICE_CALLS,
          jestRunFilter(),
        );
      });

      const partnerPage = (rows: Row[]) => ({
        status: 200,
        data: { data: rows, count: rows.length },
      });
      const partnerRow = (n: number, row: Row = {}): Row => ({
        conversion_id: 7000 + n,
        offer_name: `Synthetic Partner Offer ${n}`,
        conversion_status: 'pending',
        datetime_conversion: hoursLater(n).toISOString(),
        aff_sub1: hex(memberId(1)),
        ...row,
      });
      const serviceStep = (
        stepName: string,
        args: [number?, number?, string?, string?],
        answer: unknown,
      ) => {
        claim(stepName);
        it(stepName, async () => {
          await prepare(stepName, {}, LIST);
          await serviceReplay(
            stepName,
            { method: 'getConversionInvolveAll', args },
            async () => {
              involveAnswer = answer;
              try {
                return {
                  answer: await nestApp()
                    .get(AdminService)
                    .getConversionInvolveAll(...args),
                };
              } catch (error) {
                return {
                  error: (error as Error).name,
                  message: (error as Error).message,
                };
              }
            },
          );
        });
      };

      serviceStep(
        '300-members-found-and-prefix-stripped-newest-first',
        [],
        partnerPage([
          partnerRow(1),
          partnerRow(3, { aff_sub1: `user_id:${hex(memberId(2))}` }),
          partnerRow(2, { aff_sub1: hex(memberId(3)) }),
        ]),
      );
      serviceStep(
        '301-unknown-member-is-null',
        [2, 5],
        partnerPage([partnerRow(1, { aff_sub1: hex(memberId(98)) })]),
      );
      serviceStep(
        '302-search-and-status-go-to-the-partner',
        [1, 10, 'Synthetic', 'approved'],
        partnerPage([partnerRow(4)]),
      );
      serviceStep(
        '303-status-alone-goes-to-the-partner',
        [1, 10, undefined, 'pending'],
        partnerPage([]),
      );
      serviceStep(
        '304-text-that-is-no-id-throws',
        [],
        partnerPage([partnerRow(5, { aff_sub1: 'not-an-id' })]),
      );
      serviceStep('305-no-rows-from-the-partner-throws', [], { status: 500 });
    });

    // ========================================================================
    // GET /admin/conversion-all
    // ========================================================================
    describe('GET /admin/conversion-all', () => {
      const step = stepOn(CONVERSIONS);
      step('400-default-page-newest-first-with-cashback', conversionList());
      step(
        '401-second-page-of-four',
        conversionList({ page: '2', limit: '4' }),
      );
      step(
        '402-limit-above-the-cap-is-the-cap',
        conversionList({ limit: '500' }),
      );
      step(
        '403-text-paging-is-default',
        conversionList({ page: 'x', limit: 'y' }),
      );
      step(
        '404-approved-includes-paid-spellings',
        conversionList({ status: 'approved' }),
      );
      step('405-paid-reads-as-approved', conversionList({ status: 'PAID' }));
      step(
        '406-pending-includes-padded-spellings',
        conversionList({ status: 'pending' }),
      );
      step('407-rejected', conversionList({ status: 'rejected' }));
      step(
        '408-unknown-status-matches-its-own-word',
        conversionList({ status: 'held' }),
      );
      step(
        '409-search-in-aff-sub1',
        conversionList({ search: hex(memberId(2)), key: 'aff_sub1' }),
      );
      step(
        '410-search-in-adv-sub2-ignores-case',
        conversionList({ search: 'needle-two', key: 'adv_sub2' }),
      );
      step(
        '411-pattern-characters-are-text',
        conversionList({ search: 'a.*b', key: 'adv_sub1' }),
      );
      step(
        '412-conversion-id-as-number-and-text',
        conversionList({ search: ' 9008 ', key: 'conversion_id' }),
      );
      step(
        '413-conversion-id-not-a-number',
        conversionList({ search: 'abc', key: 'conversion_id' }),
      );
      step(
        '414-conversion-id-of-201-characters-is-refused',
        conversionList({
          search: '1'.repeat(201),
          key: 'conversion_id',
        }),
      );
      step(
        '415-unknown-key-is-refused',
        conversionList({ search: 'x', key: 'offer_name' }),
      );
      step(
        '416-search-without-key-is-no-filter',
        conversionList({ search: 'needle' }),
      );
      step(
        '417-key-without-search-is-no-filter',
        conversionList({ key: 'adv_sub1' }),
      );
      step('418-market', conversionList({ market: 'VN' }));
      step('419-thailand-admin', conversionList(), { as: THAILAND });
      step(
        '420-thailand-admin-asking-vietnam-gets-nothing',
        conversionList({ market: 'VN' }),
        {
          as: THAILAND,
        },
      );
      step('421-admin-with-no-countries-gets-nothing', conversionList(), {
        as: NO_COUNTRIES,
      });
      step('422-no-fee-rate-is-refused', conversionList(), {
        world: { ...CONVERSIONS, feeRates: [] },
      });
      step(
        '423-paid-only-withdrawals-mark-awaiting-partner-payment',
        conversionList(),
        {
          env: { PAID_ONLY_WITHDRAW_FROM: '2026-11-01T00:00:00.000Z' },
        },
      );
      step('424-paid-only-value-that-is-no-date-is-off', conversionList(), {
        env: { PAID_ONLY_WITHDRAW_FROM: 'not-a-date' },
      });
      step(
        '425-max-cap-enforced-from-a-date',
        conversionList({ limit: '12' }),
        {
          env: { MAX_CAP_ENFORCE_FROM: '2026-11-01T08:30:00.000Z' },
        },
      );
      step(
        '431-max-cap-date-that-is-no-date-keeps-the-default',
        conversionList({ limit: '12' }),
        {
          env: { MAX_CAP_ENFORCE_FROM: 'not-a-date' },
        },
      );
      step('426-viewer-reads', conversionList(), { as: VIEWER });
      step('427-missing-role-reads-as-a-viewer', conversionList(), {
        as: NO_ROLE,
      });
      step('428-fee-rate-read-fails', conversionList(), {
        installs: [failOn(feeRateModel, 'findOne', 1)],
      });
      step('429-row-read-fails', conversionList(), {
        installs: [failOn(conversionModel, 'aggregate', 1)],
      });
      step('430-count-fails', conversionList(), {
        installs: [failOn(conversionModel, 'aggregate', 2)],
      });
    });

    // ========================================================================
    // GET /admin/conversion-all/summary
    // ========================================================================
    describe('GET /admin/conversion-all/summary', () => {
      const step = stepOn(CONVERSIONS);
      step('500-every-market', conversionCounts());
      step(
        '501-status-page-and-size-are-ignored',
        conversionCounts({
          status: 'rejected',
          page: '3',
          limit: '1',
        }),
      );
      step(
        '502-search-in-a-field',
        conversionCounts({ search: 'needle-two', key: 'adv_sub2' }),
      );
      step(
        '503-conversion-id',
        conversionCounts({ search: '9008', key: 'conversion_id' }),
      );
      step(
        '504-unknown-key-is-refused-before-any-read',
        conversionCounts({ search: 'x', key: 'nope' }),
      );
      step('505-market', conversionCounts({ market: 'TH' }));
      step('506-thailand-admin', conversionCounts(), { as: THAILAND });
      step(
        '507-thailand-admin-asking-vietnam-counts-zero',
        conversionCounts({ market: 'VN' }),
        {
          as: THAILAND,
        },
      );
      step('508-admin-with-no-countries-counts-zero', conversionCounts(), {
        as: NO_COUNTRIES,
      });
      step('509-no-subject-is-refused-before-any-read', conversionCounts(), {
        as: NO_SUBJECT,
      });
      step('510-no-fee-rate-still-counts', conversionCounts(), {
        world: { ...CONVERSIONS, feeRates: [] },
      });
      step('511-viewer-reads', conversionCounts(), { as: VIEWER });
      step('512-missing-role-reads-as-a-viewer', conversionCounts(), {
        as: NO_ROLE,
      });
      step('513-one-count-fails', conversionCounts(), {
        installs: [failOn(conversionModel, 'aggregate', 2)],
      });
    });

    // ========================================================================
    // GET /admin/conversion-all/export
    // ========================================================================
    describe('GET /admin/conversion-all/export', () => {
      const step = stepOn(CONVERSIONS);
      step('600-every-row-newest-first', conversionFile());
      step('601-status', conversionFile({ status: 'paid' }));
      step(
        '602-search-in-a-field-is-logged-by-kind',
        conversionFile({
          search: hex(memberId(2)),
          key: 'aff_sub1',
        }),
      );
      step(
        '603-search-without-a-field-is-not-logged-as-a-search',
        conversionFile({ search: 'needle' }),
      );
      step('604-market', conversionFile({ market: 'VN' }));
      step('605-padded-market', conversionFile({ market: ' vn ' }));
      step(
        '606-blank-market-is-every-market',
        conversionFile({ market: '  ' }),
      );
      step(
        '607-market-that-is-no-code-is-refused',
        conversionFile({ market: 'Thailand' }),
      );
      step(
        '608-unknown-two-letter-code-gets-a-header-only-file',
        conversionFile({ market: 'ZZ' }),
      );
      step('609-unknown-query-field-is-refused', conversionFile({ page: '2' }));
      step(
        '610-unknown-key-is-refused',
        conversionFile({ search: 'x', key: 'nope' }),
      );
      step('611-thailand-admin', conversionFile(), { as: THAILAND });
      step(
        '612-thailand-admin-asking-vietnam-gets-a-header-only-file',
        conversionFile({
          market: 'VN',
        }),
        { as: THAILAND },
      );
      step(
        '613-admin-with-no-countries-gets-a-header-only-file',
        conversionFile(),
        {
          as: NO_COUNTRIES,
        },
      );
      step('614-no-fee-rate-is-refused', conversionFile(), {
        world: { ...CONVERSIONS, feeRates: [] },
      });
      step(
        '615-more-than-ten-thousand-rows-is-refused',
        conversionFile({ market: 'LA' }),
        {
          extra: {
            conversions: Array.from({ length: 10_000 }, (_, i) =>
              stored(
                conversionRow(100 + i, {
                  market: 'LA',
                  conversion_id: 20_000 + i,
                }),
              ),
            ),
          },
        },
      );
      step('616-support-exports', conversionFile(), { as: SUPPORT });
      step('617-viewer-is-refused', conversionFile(), { as: VIEWER });
      step('618-no-subject-is-refused', conversionFile(), { as: NO_SUBJECT });
      step('619-count-fails', conversionFile(), {
        installs: [failOn(conversionModel, 'aggregate', 1)],
      });
      step('620-row-read-fails', conversionFile(), {
        installs: [failOn(conversionModel, 'aggregate', 2)],
      });
      step('621-export-row-fails-and-no-file-is-sent', conversionFile(), {
        installs: [failService(audit, 'appendRead')],
      });
    });

    // ========================================================================
    // POST /admin/getConversionInWithdraw
    // ========================================================================
    describe('POST /admin/getConversionInWithdraw', () => {
      const step = stepOn(CONVERSIONS);
      step(
        '700-listed-ids-newest-first',
        inWithdraw({ data: [9001, 9003, 9004, 9999] }),
      );
      step(
        '701-id-stored-as-text-is-not-found-by-number',
        inWithdraw({ data: [9008, 9002] }),
      );
      step('702-repeated-id', inWithdraw({ data: [9001, 9001] }));
      step('703-fraction', inWithdraw({ data: [9001.5] }));
      step('704-empty-list-is-refused', inWithdraw({ data: [] }));
      step('705-text-id-is-refused', inWithdraw({ data: ['9001'] }));
      step('706-no-list-is-refused', inWithdraw({}));
      step('707-thailand-admin', inWithdraw({ data: [9001, 9002, 9005] }), {
        as: THAILAND,
      });
      step(
        '708-admin-with-no-countries-gets-nothing',
        inWithdraw({ data: [9001] }),
        {
          as: NO_COUNTRIES,
        },
      );
      step('709-viewer-reads', inWithdraw({ data: [9001] }), { as: VIEWER });
      step('710-missing-role-reads-as-a-viewer', inWithdraw({ data: [9001] }), {
        as: NO_ROLE,
      });
      step('711-read-fails', inWithdraw({ data: [9001] }), {
        installs: [failOn(conversionModel, 'find', 1)],
      });
    });

    // ========================================================================
    // PATCH /admin/update-request-withdraw
    // ========================================================================
    describe('PATCH /admin/update-request-withdraw', () => {
      const step = stepOn(PAY, true);
      const id = (n: number) => hex(withdrawId(n));
      const reject = (n: number, reason = 'Synthetic reason the admin typed') =>
        update({ id: id(n), status: 'rejected', rejection_reason: reason });

      // ---- reject
      step('800-pending-rejected-releases-coupon-slot-and-half', reject(21));
      step(
        '801-reject-without-reason-is-refused',
        update({ id: id(21), status: 'rejected' }),
      );
      step('802-reject-with-blank-reason-is-refused', reject(21, '   '));
      step(
        '803-reject-reason-of-501-characters-is-refused',
        reject(21, 'r'.repeat(501)),
      );
      step(
        '804-reject-reason-of-500-characters-is-kept',
        reject(24, ` ${'r'.repeat(500)} `),
      );
      step('805-awaiting-rejected-moves-its-half', reject(28));
      step('806-coupon-with-nothing-used-cannot-be-restored', reject(41));
      step('807-rejected-again-is-no-change', reject(42));
      step('808-approved-cannot-be-rejected', reject(25));
      step('809-notice-failure-is-logged-and-the-reject-stands', reject(24), {
        installs: [set(() => (noticeFails = true))],
      });

      // ---- approve
      step(
        '820-pending-approved-with-stored-slip',
        update({ id: id(21), status: 'approved' }),
      );
      step(
        '821-pending-approved-with-uploaded-slip',
        updateWithFile({ id: id(24), status: 'approved' }, 'slip-24.png'),
      );
      step(
        '822-approve-without-slip-is-refused',
        update({ id: id(24), status: 'approved' }),
      );
      step(
        '823-slip-is-immutable-and-the-upload-is-deleted',
        updateWithFile({ id: id(21), status: 'approved' }, 'slip-21.png'),
      );
      step(
        '824-upload-deletion-failure-is-a-503',
        updateWithFile({ id: id(21), status: 'approved' }, 'slip-21.png'),
        { installs: [set(() => (media = { deleteFails: true }))] },
      );
      step(
        '825-upload-failure-writes-nothing',
        updateWithFile({ id: id(24), status: 'approved' }, 'slip-24.png'),
        { installs: [set(() => (media = { uploadFails: true }))] },
      );
      step(
        '826-legacy-completed-approved',
        update({ id: id(39), status: 'approved' }),
      );
      step(
        '827-approved-again-is-no-change',
        update({ id: id(25), status: 'approved' }),
      );
      step(
        '828-manual-request-is-refused',
        update({ id: id(31), status: 'approved' }),
      );
      step(
        '829-frozen-wallet-is-refused',
        update({ id: id(32), status: 'approved' }),
      );
      step(
        '830-merged-member-is-refused',
        update({ id: id(33), status: 'approved' }),
      );
      step(
        '831-own-member-account-is-refused',
        update({ id: id(35), status: 'approved' }),
      );
      step(
        '832-approver-without-email-is-not-matched',
        update({ id: id(35), status: 'approved' }),
        {
          as: NO_EMAIL,
        },
      );
      step(
        '833-self-voided-request-is-refused',
        update({ id: id(36), status: 'approved' }),
      );
      step(
        '834-half-short-of-its-amount-is-refused',
        update({ id: id(37), status: 'approved' }),
      );
      step(
        '835-pending-cannot-be-marked-paid',
        update({ id: id(21), status: 'paid' }),
      );
      step(
        '836-settlements-paused-is-refused-before-any-read',
        update({ id: id(21), status: 'approved' }),
        {
          env: { WITHDRAWAL_SETTLEMENTS_ENABLED: 'false' },
        },
      );
      step(
        '837-withdrawals-off-pauses-settlements',
        update({ id: id(21), status: 'approved' }),
        {
          env: { WITHDRAWALS_ENABLED: 'false' },
        },
      );
      step(
        '838-accountant-only-refuses-an-approver',
        update({ id: id(21), status: 'approved' }),
        {
          env: { WITHDRAW_APPROVAL_ACCOUNTANT_ONLY: '1' },
          as: APPROVER,
        },
      );
      step(
        '839-accountant-only-lets-an-accountant-approve',
        update({ id: id(21), status: 'approved' }),
        {
          env: { WITHDRAW_APPROVAL_ACCOUNTANT_ONLY: '1' },
          as: ACCOUNTANT,
        },
      );
      step('840-accountant-only-lets-an-approver-reject', reject(24), {
        env: { WITHDRAW_APPROVAL_ACCOUNTANT_ONLY: '1' },
        as: APPROVER,
      });
      step(
        '841-member-lock-fails-and-nothing-is-written',
        update({ id: id(21), status: 'approved' }),
        {
          installs: [failInSession(memberModel, 'findOneAndUpdate', 1)],
        },
      );
      step(
        '842-half-update-fails-and-nothing-is-written',
        update({ id: id(21), status: 'approved' }),
        {
          installs: [failInSession(withdrawModel, 'updateMany', 1)],
        },
      );
      step(
        '843-failure-after-upload-deletes-the-upload',
        updateWithFile({ id: id(24), status: 'approved' }, 'slip-24.png'),
        { installs: [failService(audit, 'appendRequired', 2)] },
      );

      // ---- returned
      const returned = (n: number, fields: Record<string, string> = {}) =>
        updateWithFile(
          {
            id: id(n),
            status: 'returned',
            return_reason: 'Synthetic bank return',
            ...fields,
          },
          `evidence-${n}.png`,
        );
      step('860-approved-returned-flags-methods-and-releases', returned(25));
      step(
        '861-returned-with-named-fields-and-note',
        returned(25, {
          payout_correction_fields: 'account_name,bank_name',
          payout_correction_note: ' Synthetic note ',
        }),
      );
      step(
        '862-returned-without-evidence-is-refused',
        update({ id: id(25), status: 'returned', return_reason: 'Synthetic' }),
      );
      step(
        '863-returned-without-reason-is-refused',
        updateWithFile({ id: id(25), status: 'returned' }, 'evidence-25.png'),
      );
      step(
        '864-pending-cannot-be-returned-and-evidence-is-deleted',
        returned(21),
      );
      step('865-half-is-refused-as-no-bank-transfer', returned(26));
      step('866-returned-again-deletes-the-unused-evidence', returned(40));
      step('867-returned-again-with-failed-deletion-is-logged', returned(40), {
        installs: [set(() => (media = { deleteFails: true }))],
      });
      step('868-method-flag-fails-and-nothing-is-written', returned(25), {
        installs: [failInSession(methodModel, 'updateMany', 1)],
      });
      step('869-accountant-only-refuses-an-approver-return', returned(25), {
        env: { WITHDRAW_APPROVAL_ACCOUNTANT_ONLY: '1' },
        as: APPROVER,
      });

      // ---- payout details
      const ask = (n: number, fields: unknown, note?: string) =>
        update({
          id: id(n),
          status: 'awaiting_payout_details',
          payout_correction_fields: fields,
          ...(note === undefined ? {} : { payout_correction_note: note }),
        });
      step(
        '880-pending-asked-for-details-with-note',
        ask(21, ['account_number', 'bank_name'], ' Synthetic note '),
      );
      step(
        '881-comma-separated-fields',
        ask(21, 'account_name, account_number'),
      );
      step('882-no-field-is-refused', ask(21, []));
      step('883-unknown-field-only-is-refused', ask(21, ['email']));
      step(
        '884-note-of-501-characters-is-refused',
        ask(21, ['account_number'], 'n'.repeat(501)),
      );
      step('885-re-ask-moves-the-halves-clock', ask(28, ['bank_name']));
      step('886-self-voided-cannot-be-asked', ask(36, ['account_number']));
      step('887-undo-the-ask', update({ id: id(28), status: 'pending' }));
      step('888-approved-cannot-be-asked', ask(25, ['account_number']));

      // ---- refusals before the write
      step(
        '900-unknown-request-is-not-found',
        update({
          id: hex(withdrawId(99)),
          status: 'rejected',
          rejection_reason: 'x',
        }),
      );
      step(
        '901-id-that-is-no-id-is-refused',
        update({ id: 'not-an-id', status: 'pending' }),
      );
      step(
        '902-unknown-status-is-refused',
        update({ id: id(21), status: 'cancelled' }),
      );
      step(
        '903-capital-status-is-refused',
        update({ id: id(21), status: 'Approved' }),
      );
      step(
        '904-crypto-request-is-refused',
        update({ id: id(30), status: 'rejected', rejection_reason: 'x' }),
      );
      step(
        '905-pending-to-pending-is-no-change',
        update({ id: id(21), status: 'pending' }),
      );
      step('906-out-of-scope-member-is-refused', reject(34), { as: THAILAND });
      step('907-admin-with-no-countries-is-refused', reject(21), {
        as: NO_COUNTRIES,
      });
      step('908-viewer-is-refused', reject(21), { as: VIEWER });
      step('909-support-is-refused', reject(21), { as: SUPPORT });
      step('910-approver-rejects', reject(21), { as: APPROVER });
      step('911-no-subject-is-refused', reject(21), { as: NO_SUBJECT });
      step('912-request-read-fails', reject(21), {
        installs: [failOn(withdrawModel, 'findById', 1)],
      });
      step('913-audit-row-fails-and-nothing-is-written', reject(21), {
        installs: [failService(audit, 'appendRequired', 3)],
      });
      step('914-coupon-restore-fails-and-nothing-is-written', reject(21), {
        installs: [failInSession(couponModel, 'updateOne', 1)],
      });

      // ---- the evidence reconciliation after an uncertain outcome (Part 33dA)
      step(
        '915-write-and-its-check-fail-so-the-upload-is-kept',
        updateWithFile({ id: id(24), status: 'approved' }, 'slip-24.png'),
        {
          installs: [
            failInSession(withdrawModel, 'findOneAndUpdate', 1),
            failOn(withdrawModel, 'findById', 2),
          ],
        },
      );
      step(
        '916-commit-then-error-answers-the-stored-slip',
        updateWithFile({ id: id(24), status: 'approved' }, 'slip-24.png'),
        { installs: [commitThenReject()] },
      );
      step(
        '917-commit-then-error-answers-the-stored-return-evidence',
        returned(25),
        { installs: [commitThenReject()] },
      );
    });
  },
);
