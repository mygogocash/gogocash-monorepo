import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import mongoose, { type Connection } from 'mongoose';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import {
  MissionOrder,
  MissionOrderSchema,
} from 'src/offer/schemas/missing-order.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { useAdminSlice } from 'src/test-support/admin-slice';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  callLog,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  PAYOUT_RECORDS_COLLECTION,
  PAYOUT_RECORD_INDEXES,
} from 'src/withdraw/payout-record';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';
import { WithdrawService } from 'src/withdraw/withdraw.service';

import {
  RECORDING_ADMIN,
  pinObjectIds,
  rowChanges,
} from '../brand-grouping/testing/recorded-effects';
import {
  asCaller,
  rejectCalls,
  setStepClock,
} from '../brand-grouping/testing/recording-kit';
import {
  rejectAtExec,
  withEnv,
  without,
} from '../gogopass/testing/recorded-reads';
import {
  STEP_CLOCK,
  beforeExec,
  fixedId,
  newRowsVia,
  replaceRows,
  warmPool,
  wireCommands,
  type Row,
} from '../money-operations/testing/recording-effects';
import {
  RewardKeyRefusal,
  RewardKeyRefusalSchema,
  RewardKeyRelease,
  RewardKeyReleaseSchema,
} from '../rewards/schemas/reward-key.schema';
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from './schemas/wallet-adjustment.schema';
import {
  walletAdjustmentEffectHash,
  type WalletAdjustmentEffect,
} from './wallet-adjustment-command';
import { WalletsController } from './wallets.controller';
import { WALLETS_PORT_PROVIDER } from './wallets.mongo.adapter';
import { WalletsService } from './wallets.service';

/**
 * #6405 Part 11: what the eight `admin/wallets` routes answer, which driver
 * commands they send, which rows they change, which Platform activity rows
 * they write and which balance reads they ask for, recorded on today's code
 * before the folder moves behind the data-access layer (Parts 12 and 13).
 *
 * The folder has no module of its own (`admin.module.ts` lists its
 * controller and service), so `WalletsRecordedModule` wires what production
 * wires: the controller, the service and its eight models, the activity
 * service and the admin scope. `AuthAdminGuard` is replaced; the real
 * `RolesGuard` runs.
 *
 * ONE STAND-IN: `WithdrawService` (`withdraw/`, Parts 24 to 29). The wallet
 * reads one method of it, `checkWithdraw`, for the balance a wallet shows and
 * the balance a debit may not pass. The stand-in answers what a step scripts
 * (`balance`) and keeps each call (`balance_reads`), so a recording shows
 * when the wallet asked for a balance and for whom. The balance rule itself
 * is recorded with the withdraw Parts, not here.
 *
 * KEPT, per step: the request, the status, the headers and the body (byte
 * for byte); every driver command on the nine collections below, whole, with
 * the reads a route starts together in sorted order and every commit and
 * abort; every row change of the eight seeded collections (read through a
 * second connection); the new rows of `admin_activity_events` and of
 * `payout_records`; the stand-in's calls; and every log line.
 *
 * MONEY. A wallet adjustment's amount, a cashback request's payout and the
 * balance are binary floats on today's code. The D11 steps (17x) record the
 * minor-unit edges: an amount with a third decimal, the smallest credit, the
 * largest amount, a debit equal to the balance, one a cent over it, one
 * within the 1e-6 the check allows, and a balance whose sum is not exact.
 *
 * #6405 Part 17c, PR A: the steps with a letter after 144 to 154 record the
 * gaps of the three compensation refusals (`admin/rewards/compensation-order.ts`)
 * before their four reads move behind `CompensationOrderPort`: the sort of the
 * earlier-compensation read, the legacy `aff_sub1` scope of the tracked-order
 * read, more rejected-status and claim cases, decoys of another member, and a
 * failure of each read inside the write's transaction. Their rows are seeded by
 * the step (`extra`), so every earlier step seeds and records what it did.
 */

/** A balance `checkWithdraw` answers, or a store failure. */
type Balance = Row | 'fails';

const DEFAULT_BALANCE: Row = { netAmount: 10.5, netAmountTHB: 350.25 };
const script: { balance: Balance } = { balance: DEFAULT_BALANCE };
const balanceReads = callLog();
const WITHDRAW_STAND_IN = {
  checkWithdraw: async (...args: unknown[]) => {
    balanceReads.record('checkWithdraw', ...args);
    if (script.balance === 'fails') throw new Error('mongo down');
    return { ...script.balance };
  },
};

@Module({
  imports: [
    AdminScopeModule,
    MongooseModule.forFeature([
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
      { name: User.name, schema: UserSchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: Withdraw.name, schema: WithdrawSchema },
      { name: WalletAdjustment.name, schema: WalletAdjustmentSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: MissionOrder.name, schema: MissionOrderSchema },
      { name: RewardKeyRefusal.name, schema: RewardKeyRefusalSchema },
      { name: RewardKeyRelease.name, schema: RewardKeyReleaseSchema },
    ]),
  ],
  controllers: [WalletsController],
  providers: [
    WalletsService,
    WALLETS_PORT_PROVIDER,
    AdminActivityService,
    // #7389: AdminActivityService writes through this port.
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
    { provide: WithdrawService, useValue: WITHDRAW_STAND_IN },
  ],
})
class WalletsRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/* ---------- ids and seed rows (synthetic; `6405` + group + counter) ---------- */

const member = (n: number) => fixedId(0x11, n);
const conversion = (n: number) => fixedId(0x12, n);
const withdrawal = (n: number) => fixedId(0x13, n);
const adjustment = (n: number) => fixedId(0x14, n);
const offer = (n: number) => fixedId(0x15, n);
const claim = (n: number) => fixedId(0x16, n);
const rewardKey = (n: number) => fixedId(0x17, n);
const activityRow = (n: number) => fixedId(0x18, n);
const m = (n: number) => member(n).toHexString();

const SEED_AT = new Date('2026-11-01T03:00:00.000Z');
const at = (minutes: number) => new Date(SEED_AT.getTime() + minutes * 60_000);

/** The recording admin's member account shares this address (step 15x). */
const ADMIN_EMAIL = 'recorder@example.invalid';

const user = (n: number, fields: Row): Row => ({
  _id: member(n),
  id_firebase: `recorded-firebase-${n}`,
  createdAt: at(n),
  updatedAt: at(1000 + n),
  ...fields,
});

const USERS: Row[] = [
  user(1, {
    email: 'member.one@example.invalid',
    username: 'Synthetic One',
    country: 'TH',
    market: 'TH',
  }),
  user(2, {
    email: 'member.two@example.invalid',
    username: 'Synthetic Two',
    country: 'VN',
    market: 'VN',
    wallet_frozen: true,
    wallet_frozen_at: at(500),
    wallet_frozen_by: 'admin-who-froze',
  }),
  user(3, {
    email: 'member.three@example.invalid',
    username: 'Synthetic Three',
    country: 'TH',
    market: 'TH',
    disabled: true,
  }),
  user(4, {
    email: 'member.four@example.invalid',
    username: 'Synthetic Four',
    country: 'TH',
    market: 'TH',
    anonymized_at: at(600),
    disabled: true,
  }),
  user(5, {
    email: 'member.five@example.invalid',
    username: 'Synthetic Five',
    country: 'TH',
    market: 'TH',
    deletion_scheduled_for: at(700),
  }),
  user(6, {
    email: 'member.six@example.invalid',
    username: 'Synthetic Six',
    country: 'TH',
    market: 'TH',
    merged_into_user_id: member(1),
  }),
  user(7, {
    email: ADMIN_EMAIL,
    username: 'Synthetic Seven',
    country: 'TH',
    market: 'TH',
  }),
  // No email, username, country or market: the list's and the wallet's
  // defaults, and a row no country team sees.
  user(8, {}),
  user(9, {
    email: 'member.nine@example.invalid',
    username: 'Synthetic Nine (vn)',
    country: 'VN',
    market: 'VN',
  }),
  user(10, {
    email: 'Member.Ten+Shop@Example.invalid',
    username: 'synthetic.ten',
    country: 'MY',
    market: 'MY',
    wallet_frozen: false,
  }),
  // The admin's address with a +tag and capitals (step 15x).
  user(11, {
    email: 'Recorder+wallet@Example.invalid',
    username: 'Synthetic Eleven',
    country: 'TH',
    market: 'TH',
  }),
];

/** A plain conversion of member `owner`, dated `minutes` after the seed. */
const plainConversion = (n: number, owner: number, minutes: number): Row => ({
  _id: conversion(n),
  conversion_id: 6405_1100 + n,
  user_id: member(owner),
  source: 'involve',
  offer_name: `Synthetic Shop ${n}`,
  payout: n + 0.25,
  currency: 'THB',
  conversion_status: 'approved',
  datetime_conversion: at(minutes),
  market: 'TH',
});

/** A pending "Extra cashback" request. */
const request = (n: number, fields: Row): Row => ({
  _id: conversion(n),
  conversion_id: 6405_1100 + n,
  offer_name: 'Extra cashback',
  source: 'manual',
  conversion_status: 'pending',
  payout: 12.5,
  currency: 'THB',
  datetime_conversion: at(n),
  market: 'TH',
  ...fields,
});

const CONVERSIONS: Row[] = [
  // 21 of member 1, so the wallet's 20 newest leave the oldest out.
  ...Array.from({ length: 21 }, (_, i) => plainConversion(i + 1, 1, i + 1)),
  plainConversion(30, 9, 30),
  // A conversion that already tracks order ORD-3003 for member 1 (step 13x).
  {
    ...plainConversion(31, 1, 31),
    adv_sub1: 'ORD-3003',
    conversion_status: 'pending',
  },
  // A rejected conversion of order ORD-3004: a compensation may still pay.
  {
    ...plainConversion(32, 1, 32),
    adv_sub2: 'shop-label|ORD-3004',
    conversion_status: 'rejected',
  },
  request(101, { user_id: member(1) }),
  request(102, { user_id: member(1), payout: 7, currency: 'USD' }),
  request(103, { user_id: member(1), conversion_status: 'approved' }),
  request(104, { user_id: member(1), offer_name: 'Synthetic Shop 104' }),
  // Two pending requests share one conversion id.
  request(105, { user_id: member(1) }),
  {
    ...request(106, { user_id: member(9), market: 'VN' }),
    conversion_id: 6405_1205,
  },
  request(107, { user_id: member(2), market: 'VN' }),
  request(108, { user_id: member(3) }),
  request(109, { user_id: member(4) }),
  request(110, { user_id: member(6) }),
  request(111, { user_id: member(7) }),
  // Names no member at all.
  request(112, {}),
  // Its user_id and its aff_sub1 name two members.
  request(113, { user_id: member(1), aff_sub1: `user_id:${m(9)}` }),
  // A legacy row: only aff_sub1 names the member (in capitals).
  request(114, { aff_sub1: `user_id:${m(9).toUpperCase()}`, market: 'VN' }),
  // Its member does not exist.
  request(115, { user_id: fixedId(0x11, 0xdead) }),
  request(116, { user_id: member(9), market: 'VN' }),
  // No member, a market of its own.
  request(117, { market: 'VN' }),
  // A payout whose sum is not exact in binary, and no currency.
  without(request(118, { user_id: member(1), payout: 0.1 + 0.2 }), 'currency'),
  request(119, { user_id: member(5) }),
  request(120, { user_id: member(11) }),
  // The id is stored as text on a legacy row.
  request(121, { user_id: m(1).toUpperCase() }),
  // Already rejected.
  request(122, { user_id: member(1), conversion_status: 'rejected' }),
];

const WITHDRAWALS: Row[] = [
  ...Array.from({ length: 21 }, (_, i) => ({
    _id: withdrawal(i + 1),
    user_id: member(1),
    amount_total: i + 1,
    currency: 'THB',
    status: i % 2 === 0 ? 'pending' : 'paid',
    market: 'TH',
    createdAt: at(i + 1),
    updatedAt: at(i + 1),
  })),
  {
    _id: withdrawal(30),
    user_id: member(9),
    amount_total: 5,
    currency: 'THB',
    status: 'pending',
    market: 'VN',
    createdAt: at(30),
    updatedAt: at(30),
  },
];

/** A stored adjustment whose key is bound to `effect`. */
const keyed = (
  n: number,
  owner: number,
  key: string,
  effect: WalletAdjustmentEffect,
  minutes: number,
): Row => ({
  _id: adjustment(n),
  user_id: member(owner),
  type: effect.type,
  amount: effect.amount,
  currency: effect.currency,
  reason: effect.reason,
  ...(effect.reward_kind ? { reward_kind: effect.reward_kind } : {}),
  ...(effect.reference ? { reference: effect.reference } : {}),
  admin_id: 'admin-earlier',
  admin_name: 'earlier@example.invalid',
  idempotency_key: key,
  idempotency_effect_hash: walletAdjustmentEffectHash(effect),
  createdAt: at(minutes),
  updatedAt: at(minutes),
});

const SPENT_CREDIT: WalletAdjustmentEffect = {
  type: 'credit',
  amount: 5,
  currency: 'THB',
  reason: 'Synthetic refund',
};

const ADJUSTMENTS: Row[] = [
  keyed(1, 1, 'spent-key-0001', SPENT_CREDIT, 40),
  keyed(
    2,
    1,
    'spent-key-0002',
    {
      type: 'debit',
      amount: 1.5,
      currency: 'USD',
      reason: 'Synthetic take-back',
    },
    41,
  ),
  // A key member 6 spent before the merge moved it to member 1.
  keyed(3, 1, 'merged-key-0003', SPENT_CREDIT, 42),
  // An earlier compensation of order ORD-1001, at 00:30 on 15/11/2026 in
  // Bangkok and still 14/11 in UTC.
  {
    ...keyed(
      4,
      1,
      'comp-key-0004',
      {
        type: 'credit',
        amount: 20,
        currency: 'THB',
        reason: 'Synthetic missing order',
        reward_kind: 'compensation',
      },
      43,
    ),
    compensation_order: {
      partner: 'involve',
      shop_offer_id: 7001,
      shop_merchant_id: 501,
      shop_name: 'Synthetic Partner Shop',
      order_number: 'ORD-1001',
      order_number_key: 'ORD-1001',
    },
    createdAt: new Date('2026-11-14T17:30:00.000Z'),
    updatedAt: new Date('2026-11-14T17:30:00.000Z'),
  },
  // Member 9's only row.
  keyed(5, 9, 'spent-key-0005', SPENT_CREDIT, 44),
];

const OFFERS: Row[] = [
  {
    _id: offer(1),
    offer_id: 7001,
    source: 'involve',
    merchant_id: 501,
    offer_name: '  Synthetic Partner Shop  ',
  },
  // A legacy row with no source.
  {
    _id: offer(2),
    offer_id: 7002,
    merchant_id: 502,
    offer_name: 'Legacy Shop',
  },
  // No merchant: the shop cannot be named.
  {
    _id: offer(3),
    offer_id: 7003,
    source: 'involve',
    offer_name: 'No Merchant',
  },
];

const CLAIMS: Row[] = [
  {
    _id: claim(1),
    user_id: member(1),
    order_id: 'ord-2002',
    status: 'pending',
  },
  // A rejected claim does not block.
  {
    _id: claim(2),
    user_id: member(1),
    order_id: 'ORD-2003',
    status: 'rejected',
  },
];

const REFUSALS: Row[] = [
  {
    _id: rewardKey(1),
    idempotency_key: 'refused-key-0001',
    user_id: member(9),
    createdAt: at(50),
  },
  // Held for member 1 itself: no refusal.
  {
    _id: rewardKey(2),
    idempotency_key: 'refused-key-0002',
    user_id: member(1),
    createdAt: at(51),
  },
];

const RELEASES: Row[] = [
  {
    _id: rewardKey(3),
    idempotency_key: 'released-key-0001',
    user_id: member(1),
    createdAt: at(52),
  },
];

/** A freeze-log row of member `owner`. */
const freezeRow = (n: number, owner: number, fields: Row): Row => ({
  _id: activityRow(n),
  occurred_at: at(200 + n),
  actor_type: 'admin',
  actor_id: `admin-${n}`,
  actor_label: `admin.${n}@example.invalid`,
  entity_type: 'user',
  entity_id: m(owner),
  summary: 'Froze customer wallet',
  action: 'wallet.frozen',
  ...fields,
});

const ACTIVITY: Row[] = [
  freezeRow(1, 2, {
    metadata: { reason: 'Synthetic chargeback', actor_role: 'approver' },
  }),
  freezeRow(2, 2, {
    action: 'wallet.unfrozen',
    summary: 'Unfroze customer wallet',
    metadata: {
      reason: 'Synthetic chargeback cleared',
      actor_role: 'superadmin',
    },
  }),
  // Written before the reason was kept: no metadata, no label.
  without(freezeRow(3, 2, {}), 'actor_label'),
  // A blank reason and a role that is not text.
  freezeRow(4, 2, { metadata: { reason: '   ', actor_role: 7 } }),
  // Not a freeze row, a read row and another member's row: none is listed.
  freezeRow(5, 2, {
    action: 'wallet.adjusted',
    summary: 'Wallet credit 5 THB',
  }),
  freezeRow(6, 2, { access_kind: 'read' }),
  freezeRow(7, 9, { metadata: { reason: 'Synthetic other member' } }),
];

type SeedName =
  | 'users'
  | 'conversions'
  | 'withdrawals'
  | 'adjustments'
  | 'offers'
  | 'claims'
  | 'refusals'
  | 'releases';
const SEEDS: Record<SeedName, { model: string; rows: Row[] }> = {
  users: { model: User.name, rows: USERS },
  conversions: { model: Conversion.name, rows: CONVERSIONS },
  withdrawals: { model: Withdraw.name, rows: WITHDRAWALS },
  adjustments: { model: WalletAdjustment.name, rows: ADJUSTMENTS },
  offers: { model: Offer.name, rows: OFFERS },
  claims: { model: MissionOrder.name, rows: CLAIMS },
  refusals: { model: RewardKeyRefusal.name, rows: REFUSALS },
  releases: { model: RewardKeyRelease.name, rows: RELEASES },
};

/* ---------- requests ---------- */

const BASE = '/admin/wallets';
const query = (params: Record<string, string | string[]>) => {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(params)) {
    for (const one of Array.isArray(value) ? value : [value]) {
      parts.push(`${key}=${encodeURIComponent(one)}`);
    }
  }
  return parts.length > 0 ? `?${parts.join('&')}` : '';
};
const list = (
  params: Record<string, string | string[]> = {},
): RecordedRequest => ({
  method: 'GET',
  path: `${BASE}${query(params)}`,
});
const wallet = (id: string): RecordedRequest => ({
  method: 'GET',
  path: `${BASE}/${id}`,
});
const adjustments = (id: string): RecordedRequest => ({
  method: 'GET',
  path: `${BASE}/${id}/adjustments`,
});
const freezeLog = (
  id: string,
  params: Record<string, string | string[]> = {},
): RecordedRequest => ({
  method: 'GET',
  path: `${BASE}/${id}/freeze-log${query(params)}`,
});
const freeze = (id: string, body: unknown): RecordedRequest => ({
  method: 'PUT',
  path: `${BASE}/${id}/freeze`,
  body,
});
const unfreeze = (id: string, body: unknown): RecordedRequest => ({
  method: 'PUT',
  path: `${BASE}/${id}/unfreeze`,
  body,
});
const adjust = (
  id: string,
  body: unknown,
  key: string | null = 'step-key-0001',
): RecordedRequest => ({
  method: 'POST',
  path: `${BASE}/${id}/adjust`,
  ...(key === null ? {} : { headers: { 'idempotency-key': key } }),
  body,
});
const resolve = (
  conversionId: string | number,
  body: unknown,
): RecordedRequest => ({
  method: 'POST',
  path: `${BASE}/cashback-request/${conversionId}`,
  body,
});

const REASON = 'Synthetic reason the admin typed';
const credit = (amount: unknown, extra: Row = {}) => ({
  type: 'credit',
  amount,
  currency: 'THB',
  reason: REASON,
  ...extra,
});
const debit = (amount: unknown, extra: Row = {}) => ({
  type: 'debit',
  amount,
  currency: 'THB',
  reason: REASON,
  ...extra,
});
const ORDER = {
  reward_kind: 'compensation',
  order_partner: 'involve',
  order_shop_offer_id: 7001,
  order_number: 'ORD-5005',
};
const cashback = (n: number) => 6405_1100 + n;

const COUNTRY = (...codes: string[]): Row => ({
  scope: { kind: 'country', countryCodes: codes },
});
const REGION = (...ids: string[]): Row => ({
  scope: { kind: 'region', regionIds: ids },
});
const CUSTOM = (...permissions: string[]): Row => ({
  role: 'custom-role-recorded',
  permissions,
});
const ACCOUNTANT_ONLY = 'WITHDRAW_APPROVAL_ACCOUNTANT_ONLY';
const PAYOUT_SWITCH = 'PAYOUT_RECORD_DUAL_WRITE_ENABLED';
const FREEZE = 'MAINTENANCE_WRITES_FROZEN_ENABLED';

/* ---------- steps ---------- */

type Fail = {
  model: string;
  method: string;
  calls: number[];
  how?: 'exec' | 'reject';
};
/** What another writer does to one member or conversion at the seam. */
type Rival = {
  model: string;
  id: string;
  set: Row;
};
type Opts = {
  as?: Row;
  env?: Record<string, string | undefined>;
  /** What `checkWithdraw` answers; the default balance otherwise. */
  balance?: Balance;
  fail?: Fail;
  /** Runs right before the nth call of `model.method` reaches the store. */
  seam?: { model: string; method: string; nth: number; rival: Rival };
  /** The payout record collection has its origin index (apply mode). */
  payoutIndex?: boolean;
  /**
   * Rows this step seeds after the shared ones (#6405 Part 17c, PR A). A
   * step without it seeds exactly the shared rows.
   */
  extra?: Partial<Record<SeedName, Row[]>>;
};
type Step = [name: string, req: RecordedRequest, opts?: Opts];

const failing = (
  model: string,
  method: string,
  calls: number[],
  how: 'exec' | 'reject' = 'exec',
): Opts => ({ fail: { model, method, calls, how } });

const LIST_STEPS: Step[] = [
  [
    '01-viewer-lists-every-member-newest-first',
    list(),
    { as: { role: 'viewer' } },
  ],
  ['02-second-page-of-four', list({ page: '2', limit: '4' })],
  [
    '03-page-past-the-last-is-empty-and-keeps-the-count',
    list({ page: '9', limit: '4' }),
  ],
  ['04-limit-over-100-is-cut-to-100', list({ limit: '101' })],
  ['05-limit-of-0-reads-as-20', list({ limit: '0' })],
  ['06-limit-below-0-reads-as-1', list({ limit: '-5' })],
  ['07-page-of-0-reads-as-the-first', list({ page: '0', limit: '2' })],
  [
    '08-search-finds-part-of-an-email-in-any-case',
    list({ search: 'MEMBER.T' }),
  ],
  ['09-search-finds-part-of-a-username', list({ search: 'synthetic.ten' })],
  ['10-search-reads-a-pattern-character-as-text', list({ search: 'Nine (vn' })],
  ['11-search-with-spaces-around-is-trimmed', list({ search: '  one@  ' })],
  ['12-search-of-only-spaces-lists-everyone', list({ search: '   ' })],
  ['13-search-of-101-characters-is-refused', list({ search: 'a'.repeat(101) })],
  ['14-search-of-100-characters-is-read', list({ search: 'a'.repeat(100) })],
  ['15-page-that-is-not-a-number-is-refused', list({ page: 'two' })],
  ['16-limit-that-is-not-a-number-is-refused', list({ limit: 'many' })],
  ['17-another-query-key-is-refused', list({ market: 'TH' })],
  ['18-two-search-values-are-refused', list({ search: ['a', 'b'] })],
  [
    '19-search-that-matches-no-one-lists-nothing',
    list({ search: 'nobody-here' }),
  ],
];

const LIST_SCOPE_STEPS: Step[] = [
  ['20-country-team-lists-its-market', list(), { as: COUNTRY('TH') }],
  [
    '21-country-team-of-two-markets-lists-both',
    list(),
    { as: COUNTRY('VN', 'MY') },
  ],
  [
    '22-country-team-with-no-country-lists-nothing-and-reads-nothing',
    list(),
    { as: COUNTRY() },
  ],
  [
    '23-region-team-lists-the-markets-of-its-region',
    list(),
    { as: REGION('sea') },
  ],
  [
    '24-custom-role-is-refused-the-list-whatever-permission-it-holds',
    list(),
    { as: CUSTOM('withdraw:approve', 'user:read') },
  ],
  [
    '25-admin-with-no-identity-lists-and-is-refused-by-the-access-log',
    list(),
    { as: { sub: undefined } },
  ],
  [
    '26-write-freeze-sends-the-read-entry-to-the-log-and-writes-no-row',
    list(),
    { env: { [FREEZE]: '1' } },
  ],
  ['27-member-page-read-fails', list(), failing(User.name, 'find', [1])],
  ['28-member-count-fails', list(), failing(User.name, 'countDocuments', [1])],
  [
    '29-access-log-write-fails-and-the-list-is-not-answered',
    list(),
    failing(AdminActivityEvent.name, 'create', [1], 'reject'),
  ],
];

const WALLET_STEPS: Step[] = [
  [
    '30-viewer-opens-a-wallet-with-its-20-newest-rows-of-each-kind',
    wallet(m(1)),
    { as: { role: 'viewer' } },
  ],
  ['31-frozen-wallet-shows-who-froze-it', wallet(m(2))],
  [
    '32-member-with-no-fields-shows-the-defaults',
    wallet(m(8)),
    { balance: {} },
  ],
  [
    '33-balance-that-is-not-exact-in-binary-is-shown-as-summed',
    wallet(m(9)),
    { balance: { netAmount: 0.1, netAmountTHB: 0.1 + 0.2 } },
  ],
  [
    '34-balance-sent-as-text-is-shown-as-a-number',
    wallet(m(9)),
    { balance: { netAmountTHB: '12.345' } },
  ],
  ['35-id-that-is-not-an-object-id-is-not-found', wallet('not-an-id')],
  [
    '36-id-of-no-member-is-not-found',
    wallet(fixedId(0x11, 0xbeef).toHexString()),
  ],
  [
    '37-country-team-of-another-market-is-refused',
    wallet(m(1)),
    { as: COUNTRY('VN') },
  ],
  [
    '38-country-team-of-its-market-opens-it',
    wallet(m(9)),
    { as: COUNTRY('VN') },
  ],
  ['39-balance-read-fails', wallet(m(1)), { balance: 'fails' }],
  [
    '40-conversion-read-fails',
    wallet(m(1)),
    failing(Conversion.name, 'find', [1]),
  ],
  [
    '41-withdrawal-read-fails',
    wallet(m(1)),
    failing(Withdraw.name, 'find', [1]),
  ],
  ['42-member-read-fails', wallet(m(1)), failing(User.name, 'findById', [1])],
  ['43-merged-member-still-opens', wallet(m(6))],
  [
    '44-member-with-no-market-is-refused-to-a-country-team',
    wallet(m(8)),
    { as: COUNTRY('TH') },
  ],
];

const ADJUSTMENT_LIST_STEPS: Step[] = [
  [
    '45-viewer-lists-a-members-adjustments-newest-first',
    adjustments(m(1)),
    { as: { role: 'viewer' } },
  ],
  ['46-member-with-none-lists-nothing', adjustments(m(3))],
  ['47-id-that-is-not-an-object-id-is-not-found', adjustments('12345')],
  [
    '48-id-of-no-member-is-not-found',
    adjustments(fixedId(0x11, 0xbeef).toHexString()),
  ],
  [
    '49-country-team-of-another-market-is-refused',
    adjustments(m(9)),
    { as: COUNTRY('TH') },
  ],
  [
    '50-adjustment-read-fails',
    adjustments(m(1)),
    failing(WalletAdjustment.name, 'find', [1]),
  ],
];

const FREEZE_LOG_STEPS: Step[] = [
  [
    '51-viewer-reads-the-freeze-log-newest-first',
    freezeLog(m(2)),
    { as: { role: 'viewer' } },
  ],
  ['52-second-page-of-two', freezeLog(m(2), { page: '2', limit: '2' })],
  ['53-limit-over-100-is-refused', freezeLog(m(2), { limit: '101' })],
  ['54-page-of-0-is-refused', freezeLog(m(2), { page: '0' })],
  ['55-page-that-is-not-a-number-is-refused', freezeLog(m(2), { page: 'one' })],
  ['56-member-with-no-rows-lists-nothing', freezeLog(m(3))],
  ['57-id-that-is-not-an-object-id-is-not-found', freezeLog('zz')],
  [
    '58-country-team-of-another-market-is-refused',
    freezeLog(m(2)),
    { as: COUNTRY('TH') },
  ],
  [
    '59-log-read-fails',
    freezeLog(m(2)),
    failing(AdminActivityEvent.name, 'find', [1]),
  ],
];

const FREEZE_STEPS: Step[] = [
  [
    '60-approver-freezes-a-wallet',
    freeze(m(1), { reason: 'Synthetic chargeback' }),
    { as: { role: 'approver' } },
  ],
  [
    '61-freezing-a-frozen-wallet-is-refused',
    freeze(m(2), { reason: 'Synthetic chargeback' }),
  ],
  [
    '62-approver-unfreezes-a-wallet',
    unfreeze(m(2), { reason: 'Synthetic cleared' }),
    { as: { role: 'approver' } },
  ],
  [
    '63-unfreezing-a-wallet-that-is-not-frozen-is-refused',
    unfreeze(m(1), { reason: 'Synthetic cleared' }),
  ],
  [
    '64-unfreezing-a-wallet-stored-as-false-is-refused',
    unfreeze(m(10), { reason: 'Synthetic cleared' }),
  ],
  ['65-reason-of-4-characters-is-refused', freeze(m(1), { reason: 'abcd' })],
  [
    '66-reason-of-5-characters-after-trimming-freezes',
    freeze(m(1), { reason: '  abcde  ' }),
  ],
  [
    '67-reason-of-501-characters-is-refused',
    freeze(m(1), { reason: 'a'.repeat(501) }),
  ],
  [
    '68-reason-of-500-characters-freezes',
    freeze(m(1), { reason: 'a'.repeat(500) }),
  ],
  ['69-no-reason-is-refused', freeze(m(1), {})],
  ['70-reason-that-is-not-text-is-refused', freeze(m(1), { reason: 12345 })],
  [
    '71-another-body-key-is-refused',
    freeze(m(1), { reason: 'Synthetic chargeback', until: 'later' }),
  ],
  [
    '72-viewer-is-refused',
    freeze(m(1), { reason: 'Synthetic chargeback' }),
    { as: { role: 'viewer' } },
  ],
  [
    '73-merged-member-is-refused-as-merged',
    freeze(m(6), { reason: 'Synthetic chargeback' }),
  ],
  [
    '74-merged-member-unfreeze-is-refused-as-merged',
    unfreeze(m(6), { reason: 'Synthetic cleared' }),
  ],
  [
    '75-id-that-is-not-an-object-id-is-not-found',
    freeze('nope', { reason: 'Synthetic chargeback' }),
  ],
  [
    '76-id-of-no-member-is-not-found',
    freeze(fixedId(0x11, 0xbeef).toHexString(), {
      reason: 'Synthetic chargeback',
    }),
  ],
  [
    '77-country-team-of-another-market-is-refused',
    freeze(m(1), { reason: 'Synthetic chargeback' }),
    { as: COUNTRY('VN') },
  ],
  [
    '78-country-team-freezes-in-its-market-and-the-row-names-the-market',
    freeze(m(9), { reason: 'Synthetic chargeback' }),
    { as: { ...COUNTRY('VN'), role: 'approver' } },
  ],
  [
    '79-admin-with-no-identity-is-refused',
    freeze(m(1), { reason: 'Synthetic chargeback' }),
    { as: { sub: undefined } },
  ],
  [
    '80-audit-write-fails-and-the-freeze-is-rolled-back',
    freeze(m(1), { reason: 'Synthetic chargeback' }),
    failing(AdminActivityEvent.name, 'create', [1], 'reject'),
  ],
  [
    '81-freeze-write-fails-and-nothing-is-written',
    freeze(m(1), { reason: 'Synthetic chargeback' }),
    failing(User.name, 'findOneAndUpdate', [1]),
  ],
  [
    '82-another-admin-freezes-first-and-this-freeze-is-refused',
    freeze(m(1), { reason: 'Synthetic chargeback' }),
    {
      seam: {
        model: User.name,
        method: 'findOneAndUpdate',
        nth: 1,
        rival: { model: User.name, id: m(1), set: { wallet_frozen: true } },
      },
    },
  ],
  [
    '83-member-merged-after-the-read-is-refused-as-merged',
    unfreeze(m(2), { reason: 'Synthetic cleared' }),
    {
      seam: {
        model: User.name,
        method: 'findOneAndUpdate',
        nth: 1,
        rival: {
          model: User.name,
          id: m(2),
          set: { merged_into_user_id: member(9) },
        },
      },
    },
  ],
  [
    '84-member-with-no-market-is-frozen-by-head-office',
    freeze(m(8), { reason: 'Synthetic chargeback' }),
  ],
];

/** Every route-level refusal of the adjust body, before a store is read. */
const ADJUST_BODY_STEPS: Step[] = [
  ['100-superadmin-credits-a-wallet', adjust(m(1), credit(25))],
  ['101-superadmin-debits-within-the-balance', adjust(m(1), debit(100))],
  [
    '102-currency-defaults-to-usd',
    adjust(m(1), { type: 'credit', amount: 3, reason: REASON }),
  ],
  [
    '103-currency-in-small-letters-is-read-in-capitals',
    adjust(m(1), credit(3, { currency: ' usd ' })),
  ],
  [
    '104-debit-in-usd-reads-the-usd-balance',
    adjust(m(1), debit(10.5, { currency: 'USD' })),
  ],
  [
    '105-type-of-another-word-is-refused',
    adjust(m(1), credit(1, { type: 'refund' })),
  ],
  [
    '106-type-in-capitals-is-refused',
    adjust(m(1), credit(1, { type: 'CREDIT' })),
  ],
  [
    '107-currency-of-another-code-is-refused',
    adjust(m(1), credit(1, { currency: 'EUR' })),
  ],
  ['108-amount-of-0-is-refused', adjust(m(1), credit(0))],
  ['109-negative-amount-is-refused', adjust(m(1), credit(-1))],
  ['110-amount-as-text-is-read-as-a-number', adjust(m(1), credit('12.50'))],
  ['111-amount-that-is-not-a-number-is-refused', adjust(m(1), credit('ten'))],
  [
    '112-no-reason-is-refused',
    adjust(m(1), { type: 'credit', amount: 1, currency: 'THB' }),
  ],
  [
    '113-reason-of-only-spaces-is-refused',
    adjust(m(1), credit(1, { reason: '   ' })),
  ],
  [
    '114-reason-of-501-characters-is-refused',
    adjust(m(1), credit(1, { reason: 'a'.repeat(501) })),
  ],
  [
    '115-reason-of-500-characters-credits',
    adjust(m(1), credit(1, { reason: 'a'.repeat(500) })),
  ],
  ['116-another-body-key-is-refused', adjust(m(1), credit(1, { note: 'x' }))],
  ['117-no-idempotency-key-is-refused', adjust(m(1), credit(1), null)],
  [
    '118-key-of-129-characters-is-refused',
    adjust(m(1), credit(1), 'k'.repeat(129)),
  ],
  [
    '119-key-of-128-characters-credits',
    adjust(m(1), credit(1), 'k'.repeat(128)),
  ],
  [
    '120-key-with-a-space-inside-is-refused',
    adjust(m(1), credit(1), 'two words'),
  ],
  [
    '121-key-with-spaces-around-is-trimmed',
    adjust(m(1), credit(1), '  padded-key-0121  '),
  ],
  ['122-id-that-is-not-an-object-id-is-not-found', adjust('bad-id', credit(1))],
  [
    '123-id-of-no-member-is-not-found',
    adjust(fixedId(0x11, 0xbeef).toHexString(), credit(1)),
  ],
  [
    '124-approver-is-refused',
    adjust(m(1), credit(1)),
    { as: { role: 'approver' } },
  ],
  [
    '125-custom-role-is-refused-whatever-permission-it-holds',
    adjust(m(1), credit(1)),
    { as: CUSTOM('withdraw:approve') },
  ],
  [
    '126-accountant-only-switch-refuses-a-superadmin',
    adjust(m(1), credit(1)),
    { env: { [ACCOUNTANT_ONLY]: '1' } },
  ],
  [
    '127-accountant-only-switch-lets-the-accountant-credit',
    adjust(m(1), credit(1)),
    { as: { role: 'accountant' }, env: { [ACCOUNTANT_ONLY]: '1' } },
  ],
  [
    '128-accountant-credits-with-the-switch-off',
    adjust(m(1), credit(1)),
    { as: { role: 'accountant' } },
  ],
  [
    '129-admin-with-no-identity-is-refused',
    adjust(m(1), credit(1)),
    { as: { sub: undefined } },
  ],
];

const ADJUST_REWARD_STEPS: Step[] = [
  [
    '130-giveaway-credit-is-a-reward-record',
    adjust(
      m(1),
      credit(5, { reward_kind: 'giveaway', reference: 'Synthetic campaign' }),
    ),
  ],
  [
    '131-prize-in-capitals-is-read-in-small-letters',
    adjust(m(1), credit(5, { reward_kind: ' PRIZE ' })),
  ],
  [
    '132-reward-of-another-kind-is-refused',
    adjust(m(1), credit(5, { reward_kind: 'bonus' })),
  ],
  [
    '133-reward-on-a-debit-is-refused',
    adjust(m(1), debit(5, { reward_kind: 'giveaway' })),
  ],
  [
    '134-reference-alone-makes-a-reward-and-needs-a-kind',
    adjust(m(1), credit(5, { reference: 'Synthetic campaign' })),
  ],
  [
    '135-reward-with-3-decimals-is-refused',
    adjust(m(1), credit(5.125, { reward_kind: 'giveaway' })),
  ],
  [
    '136-compensation-for-an-order-resolves-its-shop',
    adjust(m(1), credit(20, ORDER)),
  ],
  [
    '137-compensation-for-a-legacy-shop-with-no-source',
    adjust(
      m(1),
      credit(20, {
        ...ORDER,
        order_shop_offer_id: 7002,
        order_number: 'ORD-5006',
      }),
    ),
  ],
  [
    '138-compensation-for-a-shop-not-in-the-catalogue-is-refused',
    adjust(m(1), credit(20, { ...ORDER, order_shop_offer_id: 9999 })),
  ],
  [
    '139-compensation-for-a-shop-with-no-merchant-is-refused',
    adjust(m(1), credit(20, { ...ORDER, order_shop_offer_id: 7003 })),
  ],
  [
    '140-compensation-with-two-of-three-order-fields-is-refused',
    adjust(
      m(1),
      credit(20, {
        reward_kind: 'compensation',
        order_partner: 'involve',
        order_number: 'ORD-5005',
      }),
    ),
  ],
  [
    '141-compensation-with-no-order-is-refused-inside-the-write',
    adjust(m(1), credit(20, { reward_kind: 'compensation' })),
  ],
  [
    '142-order-fields-on-a-giveaway-are-refused',
    adjust(m(1), credit(20, { ...ORDER, reward_kind: 'giveaway' })),
  ],
  [
    '143-order-number-that-is-a-date-is-refused',
    adjust(m(1), credit(20, { ...ORDER, order_number: '2026-11-15' })),
  ],
  [
    '144-order-already-compensated-names-the-bangkok-day',
    adjust(m(1), credit(20, { ...ORDER, order_number: 'ord-1001' })),
  ],
  [
    '145-order-the-partner-already-sent-is-refused',
    adjust(m(1), credit(20, { ...ORDER, order_number: 'ORD-3003' })),
  ],
  [
    '146-order-whose-only-conversion-was-rejected-is-compensated',
    adjust(m(1), credit(20, { ...ORDER, order_number: 'ORD-3004' })),
  ],
  [
    '147-order-with-an-open-claim-is-refused',
    adjust(m(1), credit(20, { ...ORDER, order_number: 'ORD-2002' })),
  ],
  [
    '148-order-whose-claim-was-rejected-is-compensated',
    adjust(m(1), credit(20, { ...ORDER, order_number: 'ORD-2003' })),
  ],
  [
    '149-compensation-not-for-an-order-names-its-ticket',
    adjust(
      m(1),
      credit(20, {
        reward_kind: 'compensation',
        not_for_order: true,
        reference: 'TICKET-4179',
      }),
    ),
  ],
  [
    '150-not-for-an-order-with-an-order-field-is-refused',
    adjust(
      m(1),
      credit(20, { ...ORDER, not_for_order: true, reference: 'TICKET-4179' }),
    ),
  ],
  [
    '151-not-for-an-order-on-a-giveaway-is-refused',
    adjust(
      m(1),
      credit(20, {
        reward_kind: 'giveaway',
        not_for_order: true,
        reference: 'TICKET-4179',
      }),
    ),
  ],
  [
    '152-not-for-an-order-with-no-ticket-is-refused',
    adjust(
      m(1),
      credit(20, { reward_kind: 'compensation', not_for_order: true }),
    ),
  ],
  [
    '153-not-for-an-order-set-to-false-is-no-mark',
    adjust(m(1), credit(20, { reward_kind: 'giveaway', not_for_order: false })),
  ],
  [
    '154-catalogue-read-fails',
    adjust(m(1), credit(20, ORDER)),
    failing(Offer.name, 'findOne', [1]),
  ],
];

/* ---------- #6405 Part 17c, PR A: the gaps of the three refusals ---------- */

/**
 * An earlier compensation of `orderKey` for member `owner`, written at `when`.
 * The rows a step adds come after the shared seeds, so a read with no sort
 * meets them in the order the step lists them.
 */
const earlierCompensation = (
  n: number,
  owner: number,
  orderKey: string,
  when: Date,
): Row => ({
  ...keyed(
    n,
    owner,
    `comp-key-${String(n).padStart(4, '0')}`,
    {
      type: 'credit',
      amount: 20,
      currency: 'THB',
      reason: 'Synthetic missing order',
      reward_kind: 'compensation',
    },
    0,
  ),
  compensation_order: {
    partner: 'involve',
    shop_offer_id: 7001,
    shop_merchant_id: 501,
    shop_name: 'Synthetic Partner Shop',
    order_number: orderKey,
    order_number_key: orderKey,
  },
  createdAt: when,
  updatedAt: when,
});

/** A partner row of member `owner`: an open (pending) order unless `fields` say otherwise. */
const partnerRow = (n: number, owner: number, fields: Row): Row => ({
  ...plainConversion(n, owner, n),
  conversion_status: 'pending',
  ...fields,
});

/** A legacy partner row: no `user_id`, only the `aff_sub1` tag of member `owner`. */
const legacyPartnerRow = (n: number, owner: number, fields: Row): Row => ({
  ...without(partnerRow(n, owner, fields), 'user_id'),
  aff_sub1: `user_id:${m(owner)}`,
});

/** A missing-order claim of member `owner`. */
const claimRow = (n: number, owner: number, fields: Row): Row => ({
  _id: claim(n),
  user_id: member(owner),
  ...fields,
});

/** Member 1 asks for a compensation of `orderNumber` at shop 7001. */
const compensate = (orderNumber: string): RecordedRequest =>
  adjust(m(1), credit(20, { ...ORDER, order_number: orderNumber }));

const COMPENSATION_GAP_STEPS: Step[] = [
  [
    // Listed newest first, with an older compensation of another order: only
    // the sort on createdAt and the order filter name 11 November.
    '144a-two-earlier-compensations-name-the-earliest-bangkok-day',
    compensate('ORD-6001'),
    {
      extra: {
        adjustments: [
          earlierCompensation(
            40,
            1,
            'ORD-6001',
            new Date('2026-11-20T05:00:00.000Z'),
          ),
          // 18:00 UTC on 10 November is 01:00 on 11 November in Bangkok.
          earlierCompensation(
            41,
            1,
            'ORD-6001',
            new Date('2026-11-10T18:00:00.000Z'),
          ),
          earlierCompensation(
            42,
            1,
            'ORD-6099',
            new Date('2026-11-01T01:00:00.000Z'),
          ),
        ],
      },
    },
  ],
  [
    '144b-another-members-compensation-of-the-order-does-not-refuse',
    compensate('ORD-6002'),
    {
      extra: {
        adjustments: [
          earlierCompensation(
            43,
            9,
            'ORD-6002',
            new Date('2026-11-12T05:00:00.000Z'),
          ),
        ],
      },
    },
  ],
  [
    // Compensated, tracked and claimed: the first check answers, and the
    // two later reads are never sent.
    '144c-order-hit-by-all-three-checks-is-refused-by-the-first',
    compensate('ORD-6003'),
    {
      extra: {
        adjustments: [
          earlierCompensation(
            44,
            1,
            'ORD-6003',
            new Date('2026-11-13T05:00:00.000Z'),
          ),
        ],
        conversions: [partnerRow(140, 1, { adv_sub1: 'ORD-6003' })],
        claims: [claimRow(10, 1, { order_id: 'ORD-6003', status: 'pending' })],
      },
    },
  ],
  [
    '145a-legacy-partner-row-tagged-only-by-aff-sub1-is-refused',
    compensate('ORD-6004'),
    {
      extra: {
        conversions: [legacyPartnerRow(141, 1, { adv_sub1: 'ORD-6004' })],
      },
    },
  ],
  [
    // Member 9's rows of the order, one by user_id and one by the legacy tag.
    '145b-another-members-partner-rows-of-the-order-do-not-refuse',
    compensate('ORD-6005'),
    {
      extra: {
        conversions: [
          partnerRow(142, 9, { adv_sub1: 'ORD-6005' }),
          legacyPartnerRow(143, 9, { adv_sub1: 'ORD-6005' }),
        ],
      },
    },
  ],
  [
    '145c-paid-partner-row-is-refused-as-approved',
    compensate('ORD-6006'),
    {
      extra: {
        conversions: [
          partnerRow(144, 1, {
            adv_sub1: 'ORD-6006',
            conversion_status: 'Paid',
          }),
        ],
      },
    },
  ],
  [
    '145d-partner-row-with-no-status-is-refused',
    compensate('ORD-6007'),
    {
      extra: {
        conversions: [
          without(
            partnerRow(145, 1, { adv_sub1: 'ORD-6007' }),
            'conversion_status',
          ),
        ],
      },
    },
  ],
  [
    '145e-order-in-a-part-of-adv-sub3-with-spaces-is-refused',
    compensate('ORD-6008'),
    {
      extra: {
        conversions: [
          partnerRow(146, 1, { adv_sub3: 'Synthetic label |  ORD-6008 ' }),
        ],
      },
    },
  ],
  [
    // The read returns the quest reward row; it names no order, so it is
    // not the partner's.
    '145f-quest-reward-row-naming-the-order-does-not-refuse',
    compensate('ORD-6009'),
    {
      extra: {
        conversions: [
          partnerRow(147, 1, {
            adv_sub1: 'ORD-6009',
            quest_synthetic_reward: true,
          }),
        ],
      },
    },
  ],
  [
    '145g-order-tracked-and-claimed-is-refused-as-tracked',
    compensate('ORD-6010'),
    {
      extra: {
        conversions: [partnerRow(148, 1, { adv_sub1: 'ORD-6010' })],
        claims: [claimRow(11, 1, { order_id: 'ORD-6010', status: 'pending' })],
      },
    },
  ],
  [
    '146a-order-declined-in-capitals-is-compensated',
    compensate('ORD-6011'),
    {
      extra: {
        conversions: [
          partnerRow(149, 1, {
            adv_sub1: 'ORD-6011',
            conversion_status: ' DECLINED ',
          }),
        ],
      },
    },
  ],
  [
    '146b-reversed-and-open-rows-of-one-order-are-refused-by-the-open-row',
    compensate('ORD-6012'),
    {
      extra: {
        conversions: [
          partnerRow(150, 1, {
            adv_sub1: 'ORD-6012',
            conversion_status: 'reversed',
          }),
          partnerRow(151, 1, { adv_sub2: 'ORD-6012' }),
        ],
      },
    },
  ],
  [
    '147a-claim-under-the-legacy-order-id-field-is-refused',
    compensate('ORD-6013'),
    {
      extra: {
        claims: [claimRow(12, 1, { orderId: 'ORD-6013', status: 'approved' })],
      },
    },
  ],
  [
    '147b-claim-with-no-status-is-refused-as-open',
    compensate('ORD-6014'),
    { extra: { claims: [claimRow(13, 1, { order_id: 'ORD-6014' })] } },
  ],
  [
    // The claim filter compares `rejected` exactly.
    '147c-claim-rejected-in-capitals-still-refuses',
    compensate('ORD-6015'),
    {
      extra: {
        claims: [claimRow(14, 1, { order_id: 'ORD-6015', status: 'Rejected' })],
      },
    },
  ],
  [
    '147d-another-members-open-claim-does-not-refuse',
    compensate('ORD-6016'),
    {
      extra: {
        claims: [claimRow(15, 9, { order_id: 'ORD-6016', status: 'pending' })],
      },
    },
  ],
  [
    '147e-claim-with-spaces-around-the-number-is-refused',
    compensate('ORD-6017'),
    {
      extra: {
        claims: [
          claimRow(16, 1, { order_id: '  ord-6017  ', status: 'pending' }),
        ],
      },
    },
  ],
  [
    // The first wallet adjustment read is the command's key replay; the
    // second is the earlier-compensation check.
    '154a-earlier-compensation-read-fails-and-the-write-rolls-back',
    adjust(m(1), credit(20, ORDER)),
    failing(WalletAdjustment.name, 'findOne', [2]),
  ],
  [
    '154b-tracked-order-read-fails-and-the-write-rolls-back',
    adjust(m(1), credit(20, ORDER)),
    failing(Conversion.name, 'find', [1]),
  ],
  [
    '154c-claim-read-fails-and-the-write-rolls-back',
    adjust(m(1), credit(20, ORDER)),
    failing(MissionOrder.name, 'findOne', [1]),
  ],
];

const ADJUST_STATE_STEPS: Step[] = [
  [
    '155-credit-to-the-admins-own-member-account-is-refused',
    adjust(m(7), credit(5)),
  ],
  [
    '156-credit-to-the-admins-address-with-a-tag-is-refused',
    adjust(m(11), credit(5)),
  ],
  [
    '157-debit-from-the-admins-own-member-account-goes-through',
    adjust(m(7), debit(5)),
  ],
  ['158-credit-to-a-frozen-wallet-is-refused', adjust(m(2), credit(5))],
  ['159-debit-from-a-frozen-wallet-goes-through', adjust(m(2), debit(5))],
  ['160-credit-to-a-disabled-account-is-refused', adjust(m(3), credit(5))],
  [
    '161-credit-to-an-anonymized-account-is-refused-as-closed',
    adjust(m(4), credit(5)),
  ],
  [
    '162-credit-to-an-account-due-for-deletion-is-refused-as-closed',
    adjust(m(5), credit(5)),
  ],
  [
    '163-credit-to-a-merged-account-is-refused-as-merged',
    adjust(m(6), credit(5)),
  ],
  [
    '164-replay-on-a-merged-account-answers-the-kept-accounts-row',
    adjust(m(6), credit(5, { reason: 'Synthetic refund' }), 'merged-key-0003'),
  ],
  [
    '165-other-send-of-a-merged-key-is-refused-as-merged',
    adjust(m(6), credit(6, { reason: 'Synthetic refund' }), 'merged-key-0003'),
  ],
  [
    '166-same-key-and-effect-replays-the-first-row',
    adjust(m(1), credit(5, { reason: 'Synthetic refund' }), 'spent-key-0001'),
  ],
  [
    '167-same-key-with-another-amount-is-refused',
    adjust(
      m(1),
      credit(5.01, { reason: 'Synthetic refund' }),
      'spent-key-0001',
    ),
  ],
  [
    '168-another-members-key-is-free-for-this-member',
    adjust(m(1), credit(5, { reason: 'Synthetic refund' }), 'spent-key-0005'),
  ],
  [
    '169-replay-of-a-spent-key-on-a-frozen-wallet-answers-the-first-row',
    adjust(m(1), credit(5, { reason: 'Synthetic refund' }), 'spent-key-0001'),
    {
      seam: {
        model: User.name,
        method: 'findOneAndUpdate',
        nth: 1,
        rival: { model: User.name, id: m(1), set: { wallet_frozen: true } },
      },
    },
  ],
  [
    '170-released-reward-key-is-refused',
    adjust(m(1), credit(5), 'released-key-0001'),
  ],
  [
    '171-key-held-for-another-member-is-refused',
    adjust(m(1), credit(5), 'refused-key-0001'),
  ],
  [
    '172-key-held-for-this-member-credits',
    adjust(m(1), credit(5), 'refused-key-0002'),
  ],
  [
    '173-wallet-frozen-after-the-read-is-refused-from-the-locked-row',
    adjust(m(1), credit(5)),
    {
      seam: {
        model: User.name,
        method: 'findOneAndUpdate',
        nth: 1,
        rival: { model: User.name, id: m(1), set: { wallet_frozen: true } },
      },
    },
  ],
  [
    '174-country-team-of-another-market-is-refused',
    adjust(m(1), credit(5)),
    { as: COUNTRY('VN') },
  ],
  [
    '175-member-read-fails',
    adjust(m(1), credit(5)),
    failing(User.name, 'findById', [1]),
  ],
  [
    '176-member-lock-fails',
    adjust(m(1), credit(5)),
    failing(User.name, 'findOneAndUpdate', [1]),
  ],
  [
    '177-adjustment-write-fails-and-nothing-is-written',
    adjust(m(1), credit(5)),
    failing(WalletAdjustment.name, 'create', [1], 'reject'),
  ],
  [
    '178-audit-write-fails-and-the-credit-is-rolled-back',
    adjust(m(1), credit(5)),
    failing(AdminActivityEvent.name, 'create', [1], 'reject'),
  ],
  [
    '179-balance-read-fails-and-the-debit-is-rolled-back',
    adjust(m(1), debit(5)),
    { balance: 'fails' },
  ],
];

/** D11: the minor-unit edges of an amount and of the balance a debit reads. */
const ADJUST_MONEY_STEPS: Step[] = [
  ['180-smallest-credit-of-one-satang', adjust(m(1), credit(0.01))],
  [
    '181-credit-with-a-third-decimal-is-stored-as-sent',
    adjust(m(1), credit(0.005)),
  ],
  ['182-largest-amount-credits', adjust(m(1), credit(100_000_000))],
  [
    '183-amount-a-satang-over-the-largest-is-refused',
    adjust(m(1), credit(100_000_000.01)),
  ],
  ['184-debit-equal-to-the-balance-goes-through', adjust(m(1), debit(350.25))],
  [
    '185-debit-a-satang-over-the-balance-is-refused',
    adjust(m(1), debit(350.26)),
  ],
  [
    '186-debit-within-a-millionth-of-the-balance-goes-through',
    adjust(m(1), debit(350.250001)),
  ],
  [
    '187-debit-over-a-balance-with-a-third-decimal-prints-it-cut',
    adjust(m(1), debit(100.02)),
    { balance: { netAmount: 1, netAmountTHB: 100.019 } },
  ],
  [
    '188-debit-of-a-sum-that-is-not-exact-in-binary-goes-through',
    adjust(m(1), debit(0.3)),
    { balance: { netAmount: 0, netAmountTHB: 0.1 + 0.2 } },
  ],
  [
    '189-debit-against-a-negative-balance-prints-0',
    adjust(m(1), debit(1)),
    { balance: { netAmount: 0, netAmountTHB: -12.5 } },
  ],
  [
    '190-debit-against-a-missing-balance-is-refused',
    adjust(m(1), debit(1)),
    { balance: { netAmount: 10 } },
  ],
  [
    '191-debit-in-usd-over-the-usd-balance-is-refused',
    adjust(m(1), debit(10.51, { currency: 'USD' })),
  ],
  [
    '192-reward-with-2-decimals-credits',
    adjust(m(1), credit(0.07, { reward_kind: 'prize' })),
  ],
  [
    '193-payout-record-dry-run-logs-after-the-commit',
    adjust(m(1), credit(5, { reward_kind: 'giveaway' })),
    { env: { [PAYOUT_SWITCH]: 'dry-run' } },
  ],
  [
    '194-payout-record-switch-on-with-no-index-skips-and-logs',
    adjust(m(1), credit(5, { reward_kind: 'giveaway' })),
    { env: { [PAYOUT_SWITCH]: '1' } },
  ],
  [
    '195-payout-record-switch-on-writes-the-record-in-the-credits-transaction',
    adjust(m(1), credit(5, { reward_kind: 'giveaway' })),
    { env: { [PAYOUT_SWITCH]: '1' }, payoutIndex: true },
  ],
  [
    '196-payout-record-switch-on-and-a-plain-debit',
    adjust(m(1), debit(5)),
    { env: { [PAYOUT_SWITCH]: '1' }, payoutIndex: true },
  ],
];

const CASHBACK_STEPS: Step[] = [
  [
    '200-superadmin-approves-a-request',
    resolve(cashback(101), {
      action: 'approve',
      reason: 'Synthetic check done',
    }),
  ],
  [
    '201-superadmin-rejects-a-request-with-no-reason',
    resolve(cashback(102), { action: 'reject' }),
  ],
  [
    '202-approving-an-approved-request-is-refused-with-its-status',
    resolve(cashback(103), { action: 'approve' }),
  ],
  [
    '203-rejecting-a-rejected-request-is-refused-with-its-status',
    resolve(cashback(122), { action: 'reject' }),
  ],
  [
    '204-conversion-that-is-not-a-request-is-refused',
    resolve(cashback(104), { action: 'approve' }),
  ],
  [
    '205-id-of-no-conversion-is-not-found',
    resolve(6405_9999, { action: 'approve' }),
  ],
  [
    '206-two-pending-requests-of-one-id-are-refused',
    resolve(cashback(105), { action: 'approve' }),
  ],
  [
    '207-country-team-outside-one-of-two-pending-requests-is-refused',
    resolve(cashback(105), { action: 'reject' }),
    { as: COUNTRY('TH') },
  ],
  [
    '208-approve-for-a-frozen-wallet-is-refused',
    resolve(cashback(107), { action: 'approve' }),
  ],
  [
    '209-reject-for-a-frozen-wallet-goes-through',
    resolve(cashback(107), { action: 'reject' }),
  ],
  [
    '210-approve-for-a-disabled-account-is-refused',
    resolve(cashback(108), { action: 'approve' }),
  ],
  [
    '211-approve-for-an-anonymized-account-is-refused-as-closed',
    resolve(cashback(109), { action: 'approve' }),
  ],
  [
    '212-approve-for-an-account-due-for-deletion-is-refused-as-closed',
    resolve(cashback(119), { action: 'approve' }),
  ],
  [
    '213-approve-for-a-merged-account-is-refused-as-merged',
    resolve(cashback(110), { action: 'approve' }),
  ],
  [
    '214-approve-for-the-admins-own-account-is-refused',
    resolve(cashback(111), { action: 'approve' }),
  ],
  [
    '215-approve-for-the-admins-address-with-a-tag-is-refused',
    resolve(cashback(120), { action: 'approve' }),
  ],
  [
    '216-reject-for-the-admins-own-account-goes-through',
    resolve(cashback(111), { action: 'reject' }),
  ],
  [
    '217-approve-of-a-request-naming-no-member-is-not-found',
    resolve(cashback(112), { action: 'approve' }),
  ],
  [
    '218-reject-of-a-request-naming-no-member-goes-through',
    resolve(cashback(112), { action: 'reject' }),
  ],
  [
    '219-request-naming-two-members-is-refused',
    resolve(cashback(113), { action: 'approve' }),
  ],
  [
    '220-legacy-request-credits-the-member-its-tag-names',
    resolve(cashback(114), { action: 'approve' }),
  ],
  [
    '221-request-of-a-member-that-does-not-exist-is-not-found',
    resolve(cashback(115), { action: 'approve' }),
  ],
  [
    '222-request-with-its-member-id-stored-as-text-is-approved',
    resolve(cashback(121), { action: 'approve' }),
  ],
  [
    '223-payout-that-is-not-exact-in-binary-and-no-currency-is-approved',
    resolve(cashback(118), { action: 'approve' }),
  ],
  [
    '224-reason-of-500-characters-is-kept',
    resolve(cashback(102), { action: 'reject', reason: 'r'.repeat(500) }),
  ],
  [
    '225-reason-of-501-characters-is-refused',
    resolve(cashback(102), { action: 'reject', reason: 'r'.repeat(501) }),
  ],
  [
    '226-reason-with-spaces-around-is-trimmed',
    resolve(cashback(102), { action: 'reject', reason: '  Synthetic  ' }),
  ],
  [
    '227-action-of-another-word-is-refused',
    resolve(cashback(101), { action: 'hold' }),
  ],
  ['228-no-action-is-refused', resolve(cashback(101), {})],
  [
    '229-another-body-key-is-refused',
    resolve(cashback(101), { action: 'approve', amount: 1 }),
  ],
  ['230-id-of-0-is-refused', resolve(0, { action: 'approve' })],
  [
    '231-id-that-is-not-a-number-is-refused',
    resolve('abc', { action: 'approve' }),
  ],
  ['232-id-with-a-fraction-is-refused', resolve('12.5', { action: 'approve' })],
  [
    '233-id-past-the-safe-integer-is-refused',
    resolve('9007199254740993', { action: 'approve' }),
  ],
  [
    '234-negative-id-is-read-and-not-found',
    resolve(-6405, { action: 'approve' }),
  ],
  [
    '235-approver-is-refused',
    resolve(cashback(101), { action: 'approve' }),
    { as: { role: 'approver' } },
  ],
  [
    '236-accountant-only-switch-refuses-a-superadmin-approve',
    resolve(cashback(101), { action: 'approve' }),
    { env: { [ACCOUNTANT_ONLY]: '1' } },
  ],
  [
    '237-accountant-only-switch-lets-a-superadmin-reject',
    resolve(cashback(102), { action: 'reject' }),
    { env: { [ACCOUNTANT_ONLY]: '1' } },
  ],
  [
    '238-accountant-only-switch-lets-the-accountant-approve',
    resolve(cashback(101), { action: 'approve' }),
    { as: { role: 'accountant' }, env: { [ACCOUNTANT_ONLY]: '1' } },
  ],
  [
    '239-admin-with-no-identity-is-refused',
    resolve(cashback(101), { action: 'approve' }),
    { as: { sub: undefined } },
  ],
  [
    '240-country-team-outside-the-members-market-is-refused',
    resolve(cashback(116), { action: 'approve' }),
    { as: COUNTRY('TH') },
  ],
  [
    '241-country-team-of-the-members-market-approves',
    resolve(cashback(116), { action: 'approve' }),
    { as: COUNTRY('VN') },
  ],
  [
    '242-country-team-outside-the-rows-market-is-refused-when-no-member-is-named',
    resolve(cashback(117), { action: 'reject' }),
    { as: COUNTRY('TH') },
  ],
  [
    '243-country-team-outside-a-resolved-request-is-refused-not-told-its-status',
    resolve(cashback(103), { action: 'approve' }),
    { as: COUNTRY('VN') },
  ],
  [
    '244-country-team-outside-the-second-member-of-a-two-member-request-is-refused',
    resolve(cashback(113), { action: 'approve' }),
    { as: COUNTRY('TH') },
  ],
  [
    '245-request-approved-by-another-admin-first-is-refused-as-resolved',
    resolve(cashback(101), { action: 'approve' }),
    {
      seam: {
        model: Conversion.name,
        method: 'findOneAndUpdate',
        nth: 1,
        rival: {
          model: Conversion.name,
          id: conversion(101).toHexString(),
          set: { conversion_status: 'approved' },
        },
      },
    },
  ],
  [
    '246-wallet-frozen-before-the-lock-is-refused',
    resolve(cashback(101), { action: 'approve' }),
    {
      seam: {
        model: User.name,
        method: 'findOneAndUpdate',
        nth: 1,
        rival: { model: User.name, id: m(1), set: { wallet_frozen: true } },
      },
    },
  ],
  [
    '247-audit-write-fails-and-the-approve-is-rolled-back',
    resolve(cashback(101), { action: 'approve' }),
    failing(AdminActivityEvent.name, 'create', [1], 'reject'),
  ],
  [
    '248-request-read-fails',
    resolve(cashback(101), { action: 'approve' }),
    failing(Conversion.name, 'findOne', [1]),
  ],
  [
    '249-member-lock-fails',
    resolve(cashback(101), { action: 'approve' }),
    failing(User.name, 'findOneAndUpdate', [1]),
  ],
  [
    '250-status-write-fails',
    resolve(cashback(101), { action: 'approve' }),
    failing(Conversion.name, 'findOneAndUpdate', [1]),
  ],
];

const STEPS: Step[] = [
  ...LIST_STEPS,
  ...LIST_SCOPE_STEPS,
  ...WALLET_STEPS,
  ...ADJUSTMENT_LIST_STEPS,
  ...FREEZE_LOG_STEPS,
  ...FREEZE_STEPS,
  ...ADJUST_BODY_STEPS,
  ...ADJUST_REWARD_STEPS,
  ...COMPENSATION_GAP_STEPS,
  ...ADJUST_STATE_STEPS,
  ...ADJUST_MONEY_STEPS,
  ...CASHBACK_STEPS,
];

describeLocalMongo('admin wallets, recorded responses (#6405 Part 11)', () => {
  jest.setTimeout(120_000);
  let side: Connection;
  const caller: Row = {
    ...structuredClone(RECORDING_ADMIN),
    email: ADMIN_EMAIL,
  };
  const sideConnection = (): Connection => side;
  const collectionOf = (model: string) =>
    connection().model(model).collection.collectionName;
  const seeded = () =>
    Object.values(SEEDS).map((seed) => collectionOf(seed.model));
  const activity = () => collectionOf(AdminActivityEvent.name);
  const commands = wireCommands(
    () => connection(),
    () => [...seeded(), activity(), PAYOUT_RECORDS_COLLECTION],
  );

  const { replay, connection } = useAdminSlice('admin-wallets', baseMongoUri!, {
    module: WalletsRecordedModule,
    guards: [AuthAdminGuard],
    user: caller,
    mongo: { monitorCommands: true },
    // Off for every step that does not say otherwise.
    env: {
      [ACCOUNTANT_ONLY]: undefined,
      [PAYOUT_SWITCH]: undefined,
      [FREEZE]: undefined,
    },
    // Read through the second connection, so the harness's read is not a
    // command.
    newRowsIn: [],
    effects: {
      admin_activity_events: newRowsVia(sideConnection, activity),
      balance_reads: balanceReads.source,
      commands,
      // The record's `_id` is the server's (an upsert), so its new rows are
      // kept without it.
      payout_records: newRowsVia(
        sideConnection,
        () => PAYOUT_RECORDS_COLLECTION,
      ),
      rows: rowChanges(sideConnection, seeded),
      logs: everyLogEffect(),
    },
  });

  /** What another writer does at the seam, through the second connection. */
  const rivalOf = (rival: Rival) => async () => {
    await side
      .collection(collectionOf(rival.model))
      .updateOne(
        { _id: new mongoose.Types.ObjectId(rival.id) },
        { $set: rival.set },
      );
  };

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
    // Every index exists before a seed, so a row the real collection could
    // not hold is refused here, and no collection is first made inside a
    // transaction.
    for (const seed of Object.values(SEEDS)) {
      await connection().model(seed.model).createIndexes();
    }
    await connection().model(AdminActivityEvent.name).createIndexes();
    await warmPool(connection());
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
      await replaceRows(side, collectionOf(seed.model), [
        ...seed.rows,
        ...(opts.extra?.[key] ?? []),
      ]);
    }
    await replaceRows(side, activity(), ACTIVITY);
    await side
      .collection(PAYOUT_RECORDS_COLLECTION)
      .drop()
      .catch(() => undefined);
    if (opts.payoutIndex) {
      const records = side.collection(PAYOUT_RECORDS_COLLECTION);
      for (const index of PAYOUT_RECORD_INDEXES) {
        const { key, ...options } = index;
        await records.createIndex(key as never, options as never);
      }
    }
    script.balance = opts.balance ?? DEFAULT_BALANCE;
    pinObjectIds();
    const spies: jest.SpyInstance[] = [];
    if (opts.fail) {
      const model = connection().model(opts.fail.model);
      spies.push(
        opts.fail.how === 'reject'
          ? rejectCalls(model, opts.fail.method, opts.fail.calls)
          : rejectAtExec(model, opts.fail.method, opts.fail.calls, () =>
              commands.quiet(4),
            ),
      );
    }
    if (opts.seam) {
      spies.push(
        beforeExec(
          connection().model(opts.seam.model),
          opts.seam.method,
          opts.seam.nth,
          rivalOf(opts.seam.rival),
        ),
      );
    }
    try {
      await withEnv(opts.env ?? {}, () =>
        asCaller(caller, opts.as ?? {}, () => replay(name, req)),
      );
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
