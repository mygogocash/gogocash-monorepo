import { HttpException } from '@nestjs/common';

import { callLog } from 'src/test-support/recorded-response';

import {
  STEP_CLOCK,
  fixedId,
  type Row,
} from '../../money-operations/testing/recording-effects';

/**
 * The rows and the one stand-in of `member-merge.recorded.mongo.spec.ts`
 * (#6405 Part 1). Test-only: no production file imports this.
 *
 * Everything is synthetic: a name is "Synthetic ...", an address ends
 * `.invalid`, a phone is a plainly counted one (`0800000001`), an id is
 * `fixedId(group, n)`. The money a member's balance holds is an input of
 * `packages/contracts/src/money-vectors.json`.
 */
const DAY_MS = 24 * 60 * 60 * 1000;

export const member = (n: number) => fixedId(1, n);
export const hex = (n: number) => member(n).toHexString();
const admin = (n: number) => fixedId(2, n);
const tier = (n: number) => fixedId(3, n);

/** The Bangkok month the step clock is in: November 2099. */
const MONTH_START = new Date('2099-10-31T17:00:00.000Z');
const NEXT_MONTH_START = new Date('2099-11-30T17:00:00.000Z');
const MID_MONTH = new Date('2099-11-10T05:00:00.000Z');
const NEXT_YEAR = new Date('2100-06-01T05:00:00.000Z');
const LAST_MONTH = new Date('2099-10-01T05:00:00.000Z');
const FROZEN_AT = new Date('2099-11-05T03:00:00.000Z');

/** The day a member joined: one day apart, so no two share `memberSince`. */
const joined = (n: number) => new Date(Date.UTC(2099, 0, n, 5));

function user(n: number, username: string | null, extra: Row = {}): Row {
  const row: Row = {
    _id: member(n),
    username,
    id_firebase: `synthetic-firebase-uid-${n}`,
    market: 'TH',
    createdAt: joined(n),
    updatedAt: joined(n),
    ...extra,
  };
  for (const key of Object.keys(row)) {
    if (row[key] === undefined) delete row[key];
  }
  return row;
}

/**
 * Who a preview can compare. Each block and each fact has its own member, so
 * a step shows one of them at a time (the PR's decoy table).
 */
export const USERS: Row[] = [
  // Every fact filled: rows in the two stored forms of the id, a tier.
  user(1, 'Synthetic Alpha', {
    email: 'alpha@example.invalid',
    mobile: '0800000001',
    provider: 'password',
    credit_score: 720,
  }),
  // Nothing but the account: every count is 0.
  user(2, 'Synthetic Bravo', {
    verified_phone_e164: '+66800000002',
    provider: 'google.com',
    id_google: 'synthetic-google-2',
    referred_by: hex(1),
  }),
  // Another market.
  user(3, 'Synthetic Charlie', {
    market: 'VN',
    email: 'charlie@example.invalid',
    mobile: '+84900000003',
    provider: 'phone',
    referred_by: hex(15),
  }),
  // No market at all: head office reads it, a country team does not.
  user(4, 'Synthetic Delta', {
    market: undefined,
    email: 'delta@example.invalid',
  }),
  // Erased.
  user(5, 'Synthetic Echo', {
    email: 'echo@example.invalid',
    anonymized_at: new Date('2099-10-20T00:00:00.000Z'),
  }),
  // Asked to be deleted.
  user(6, 'Synthetic Foxtrot', {
    deletion_requested_at: new Date('2099-11-01T00:00:00.000Z'),
  }),
  // Closed into account 1: the pointer is an ObjectId.
  user(7, 'Synthetic Golf', { merged_into_user_id: member(1) }),
  // Closed into account 3, of another market: the pointer is a hex string.
  user(8, 'Synthetic Hotel', { merged_into_user_id: hex(3) }),
  // A pointer that is not an id.
  user(9, 'Synthetic India', { merged_into_user_id: 'not-an-id' }),
  // A pointer to an account that is gone.
  user(10, 'Synthetic Juliet', { merged_into_user_id: member(99) }),
  // Frozen by an admin who has a row.
  user(11, 'Synthetic Kilo', {
    wallet_frozen: true,
    wallet_frozen_by: admin(1).toHexString(),
    wallet_frozen_at: FROZEN_AT,
  }),
  // Frozen by a label that is not an id, with no date.
  user(12, 'Synthetic Lima', {
    wallet_frozen: true,
    wallet_frozen_by: 'legacy-admin-label',
  }),
  // Frozen by an admin whose row is gone.
  user(13, 'Synthetic Mike', {
    wallet_frozen: true,
    wallet_frozen_by: admin(99).toHexString(),
    wallet_frozen_at: FROZEN_AT,
  }),
  // Disabled.
  user(14, 'Synthetic November', { disabled: true, referred_by: hex(1) }),
  // A renewing pass from the App Store.
  user(15, 'Synthetic Oscar', { email: 'oscar@example.invalid' }),
  // A deletion scheduled, with no request date.
  user(16, 'Synthetic Papa', {
    deletion_scheduled_for: new Date('2099-12-01T00:00:00.000Z'),
  }),
  // Frozen, and who froze it is blank.
  user(17, 'Synthetic Quebec', { wallet_frozen: true, wallet_frozen_by: '  ' }),
  // A renewing pass from Google Play.
  user(18, 'Synthetic Romeo'),
  // A pass bought on the web that will not renew.
  user(19, 'Synthetic Sierra'),
  // One withdrawal in progress.
  user(20, 'Synthetic Tango'),
  // Odd values: no name, a blank email, a phone that is not one, a score
  // that is not a number, no join date, a stand-in Firebase id.
  user(21, '   ', {
    email: '   ',
    mobile: 'n/a',
    credit_score: 'high',
    createdAt: undefined,
    id_firebase: 'line_synthetic21',
    provider: 'password',
    id_line: 'synthetic-line-21',
    id_password: 'synthetic-password-21',
  }),
  // Apple, a verified phone and Google together.
  user(22, 'Synthetic Victor', {
    provider: 'apple.com',
    verified_phone_e164: '+66800000022',
    id_google: 'synthetic-google-22',
  }),
  // A pass whose period has ended.
  user(23, 'Synthetic Whiskey'),
  // A pass of the other RevenueCat environment.
  user(24, 'Synthetic Xray'),
  // A pass RevenueCat says has expired, although its date is ahead.
  user(25, 'Synthetic Yankee'),
  // A tier membership that was cancelled.
  user(26, 'Synthetic Zulu'),
  // A tier membership that has ended.
  user(27, 'Synthetic Member 27'),
  // A tier membership whose tier is gone.
  user(28, 'Synthetic Member 28'),
  // A tier membership stored under the string form of the id.
  user(29, 'Synthetic Member 29'),
  // A tier with a blank name.
  user(30, 'Synthetic Member 30'),
  // Points exactly on the month's two edges.
  user(31, 'Synthetic Member 31'),
  // A RevenueCat row that is not the pass.
  user(32, 'Synthetic Member 32'),
  // Frozen by an admin whose username is blank.
  user(33, 'Synthetic Member 33', {
    wallet_frozen: true,
    wallet_frozen_by: admin(2).toHexString(),
  }),
  // Points that are not whole, and one that is not a number.
  user(34, 'Synthetic Member 34'),
  // More points taken back than added.
  user(35, 'Synthetic Member 35'),
  // Unfrozen, with the date of an old freeze still stored.
  user(36, 'Synthetic Member 36', {
    wallet_frozen: false,
    wallet_frozen_by: admin(1).toHexString(),
    wallet_frozen_at: FROZEN_AT,
  }),
  // A pass from a store the code does not list.
  user(37, 'Synthetic Member 37'),
];

export const ADMINS: Row[] = [
  {
    _id: admin(1),
    username: 'Synthetic Freezer',
    email: 'freezer@example.invalid',
    role: 'superadmin',
  },
  {
    _id: admin(2),
    username: '   ',
    email: 'blank-name@example.invalid',
    role: 'approver',
  },
];

export const TIERS: Row[] = [
  { _id: tier(1), name: 'Synthetic Gold' },
  { _id: tier(2), name: 'Synthetic Silver' },
  { _id: tier(3), name: '   ' },
];

function conversion(n: number, extra: Row): Row {
  return {
    _id: fixedId(4, n),
    conversion_id: 640500 + n,
    source: 'involve',
    conversion_status: 'approved',
    payout: 97.87,
    currency: 'THB',
    ...extra,
  };
}

/** Account 1 has four, one in each form a row names its member by. */
export const CONVERSIONS: Row[] = [
  conversion(1, { user_id: member(1) }),
  conversion(2, { user_id: member(1) }),
  conversion(3, { user_id: hex(1) }),
  conversion(4, { aff_sub1: `user_id:${hex(1)}` }),
  // Another member's.
  conversion(5, { user_id: member(15) }),
  // A sub that only starts like account 1's.
  conversion(6, { aff_sub1: `user_id:${hex(1)}0` }),
  // The same sub in capitals is another text.
  conversion(7, { aff_sub1: `USER_ID:${hex(1).toUpperCase()}` }),
];

function withdrawal(n: number, userId: unknown, status: string): Row {
  return {
    _id: fixedId(5, n),
    user_id: userId,
    status,
    amount_total: 100,
    currency: 'THB',
    createdAt: MID_MONTH,
    updatedAt: MID_MONTH,
  };
}

export const WITHDRAWALS: Row[] = [
  withdrawal(1, member(1), 'pending'),
  withdrawal(2, hex(1), 'awaiting_payout_details'),
  withdrawal(3, member(1), 'paid'),
  withdrawal(4, member(1), 'rejected'),
  withdrawal(5, member(20), 'pending'),
  // Another member's, and finished.
  withdrawal(6, member(15), 'approved'),
];

export const PAYOUT_METHODS: Row[] = [
  { _id: fixedId(6, 1), user_id: member(1), account_no: '0000000001' },
  { _id: fixedId(6, 2), user_id: hex(1), account_no: '0000000002' },
  { _id: fixedId(6, 3), user_id: member(15), account_no: '0000000003' },
];

function points(n: number, userId: unknown, extra: Row): Row {
  return {
    _id: fixedId(7, n),
    user_id: userId,
    type: 'add',
    action: 'purchase',
    createdAt: MID_MONTH,
    updatedAt: MID_MONTH,
    ...extra,
  };
}

export const POINTS: Row[] = [
  points(1, member(1), { point: 250 }),
  points(2, hex(1), { point: 1000 }),
  points(3, member(1), { point: 250, type: 'remove' }),
  // The millisecond before the month, and the first of the next one.
  points(4, member(1), {
    point: 500,
    createdAt: new Date(MONTH_START.getTime() - 1),
  }),
  points(5, member(1), { point: 500, createdAt: NEXT_MONTH_START }),
  // Another member's.
  points(6, member(15), { point: 1 }),
  // On the month's two edges.
  points(7, member(31), { point: 1, createdAt: MONTH_START }),
  points(8, member(31), {
    point: 2,
    createdAt: new Date(NEXT_MONTH_START.getTime() - 1),
  }),
  // Not whole, and not a number.
  points(9, hex(34), { point: 10.9 }),
  points(10, member(34), { point: 'x', type: 'remove' }),
  points(11, member(34), { point: 8, type: 'remove' }),
  // More taken back than added.
  points(12, member(35), { point: 1 }),
  points(13, member(35), { point: 250, type: 'remove' }),
];

function pass(n: number, userId: unknown, extra: Row = {}): Row {
  return {
    _id: fixedId(8, n),
    user_id: userId,
    source: 'revenuecat',
    status: 'active',
    end_date: new Date(STEP_CLOCK.getTime() + 30 * DAY_MS),
    provider_entitlement_id: 'gogopass',
    provider_environment: 'production',
    provider_product_id: `synthetic-product-${n}`,
    provider_app_user_id: `synthetic-rc-user-${n}`,
    provider_status: 'active',
    provider_store: 'app_store',
    will_renew: true,
    ...extra,
  };
}

function tierRow(n: number, userId: unknown, extra: Row = {}): Row {
  return {
    _id: fixedId(8, n),
    user_id: userId,
    source: 'admin',
    status: 'active',
    end_date: NEXT_YEAR,
    tier_id: tier(1),
    ...extra,
  };
}

export const MEMBERSHIPS: Row[] = [
  tierRow(1, member(1)),
  pass(2, member(15)),
  pass(3, member(18), { provider_store: 'play_store' }),
  pass(5, member(19), { provider_store: 'stripe', will_renew: false }),
  pass(6, member(23), { end_date: LAST_MONTH }),
  pass(7, member(24), { provider_environment: 'sandbox' }),
  pass(8, member(25), { provider_status: 'Expired' }),
  tierRow(9, member(26), { status: 'cancelled' }),
  tierRow(10, member(27), { end_date: LAST_MONTH }),
  tierRow(11, member(28), { tier_id: tier(99) }),
  // Account 29: `memberships.user_id` is an ObjectId path, so the read asks
  // for the ObjectId alone and a row stored under the string is not found.
  tierRow(13, hex(29), { tier_id: tier(2) }),
  tierRow(14, member(30), { tier_id: tier(3) }),
  pass(15, member(32), { provider_entitlement_id: 'other-pass' }),
  pass(16, member(37), { provider_store: 'promotional' }),
];

/**
 * What the balance gate's stand-in answers for each member: the signed THB
 * total, an input of `money-vectors.json`. A member not listed has 0.
 */
const BALANCES: Record<string, number> = {
  [hex(1)]: 24.958,
  [hex(3)]: 97.87,
  [hex(4)]: 0.30000000000000004,
  [hex(5)]: 99.999,
  [hex(6)]: -24.958,
  [hex(7)]: 6.369999999999999,
  [hex(11)]: 2.675,
  [hex(15)]: 74835839.85,
  [hex(18)]: 0.019,
  [hex(20)]: -0.009,
  [hex(21)]: 100,
};

type GateScript = Record<string, () => never>;

/**
 * Stands in for `WithdrawService` (`withdraw/` is founder-locked and the
 * harness cannot boot it). The preview calls ONE method of it,
 * `checkWithdraw(memberId, access, fx)`, and reads `totalPayoutTHB` from the
 * answer. The stand-in keeps what it was called with, answers the member's
 * amount from `BALANCES`, and throws what a step's script names for a
 * member. It reads and writes nothing.
 */
export function balanceGateStandIn() {
  const calls = callLog();
  let script: GateScript = {};
  let before: () => Promise<void> = async () => undefined;
  return {
    calls: calls.source,
    /**
     * `wait` runs before a scripted failure is thrown: the real gate reads
     * the store before it refuses, so the reads the preview started beside
     * it are sent by then.
     */
    reset(next: GateScript = {}, wait?: () => Promise<void>) {
      script = next;
      before = wait ?? (async () => undefined);
    },
    standIn: {
      checkWithdraw: async (id: string, access: unknown, fx: unknown) => {
        calls.record('checkWithdraw', id, access, fx);
        const fail = script[id];
        if (fail) {
          await before();
          fail();
        }
        return { totalPayoutTHB: BALANCES[id] ?? 0 };
      },
    },
  };
}

/** The balance gate refuses with `status`, and `code` when one is given. */
export function gateRefuses(status: number, code?: string): () => never {
  return () => {
    throw new HttpException(
      code
        ? { code, message: 'The balance cannot be read right now.' }
        : 'The balance cannot be read right now.',
      status,
    );
  };
}

/** The balance gate fails with an error that is not an HTTP answer. */
export function gateBreaks(): never {
  throw new Error('mongo down');
}
