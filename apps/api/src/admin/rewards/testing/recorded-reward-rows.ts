import { Types } from 'mongoose';

import { fromMinorUnits } from '@gogocash/contracts';

import { fixedId } from '../../money-operations/testing/recording-effects';
import { walletAdjustmentEffectHash } from '../../wallets/wallet-adjustment-command';

/**
 * #6405 Part 14: the rows `rewards.recorded.mongo.spec.ts` seeds before every
 * step. Synthetic: every name, address and reason is made up, and the
 * addresses end in `.invalid`. Test-only: no production file imports this.
 *
 * The step clock is 15/11/2099 in Bangkok (`STEP_CLOCK`), so the summary's
 * month is November 2099 (from 2099-10-31T17:00:00.000Z) and its year 2099
 * (from 2098-12-31T17:00:00.000Z). The dates below sit on both edges of each.
 */
export type Row = Record<string, unknown>;

const at = (iso: string) => new Date(iso);

/** Ids by kind: one group each, so a recording says what an id is. */
export const member = (n: number) => fixedId(0x14, n);
export const adjustment = (n: number) => fixedId(0x15, n);
const conversion = (n: number) => fixedId(0x16, n);
export const payout = (n: number) => fixedId(0x17, n);
const adminId = (n: number) => fixedId(0x18, n);
const activity = (n: number) => fixedId(0x19, n);
const refusal = (n: number) => fixedId(0x1a, n);
const release = (n: number) => fixedId(0x1b, n);

export const hex = (id: Types.ObjectId) => id.toHexString();

/** The admins a giver row names: A, B and C are stored, D is not, E is blank. */
export const ADMIN = {
  A: hex(adminId(1)),
  B: hex(adminId(2)),
  C: hex(adminId(3)),
  D: hex(adminId(4)),
  E: hex(adminId(5)),
};

/** The member a step names by number; 12 has no account. */
export const MISSING_MEMBER = 12;

/**
 * The key a list row binds to its effect, as `RewardListService.planRow`
 * hashes it (the contract's whole minor units, the reason trimmed, the
 * reference trimmed when sent, the pay_at in UTC ms or null).
 */
export function listEffectHash(row: {
  amountMinor: number;
  currency: 'THB' | 'USD';
  reason: string;
  reward_kind: 'giveaway' | 'prize';
  reference?: string;
  payAtMs: number | null;
}): string {
  const reference = row.reference?.trim();
  return walletAdjustmentEffectHash({
    type: 'credit',
    amount: fromMinorUnits(row.amountMinor),
    currency: row.currency,
    reason: row.reason.trim(),
    reward_kind: row.reward_kind,
    ...(reference ? { reference } : {}),
    pay_at: row.payAtMs,
  });
}

export const USERS: Row[] = [
  {
    _id: member(1),
    id_firebase: 'recorded-member-1',
    username: 'member.one',
    email: 'member.one@example.invalid',
    market: 'TH',
    withdraw_lock_seq: 3,
  },
  {
    _id: member(2),
    id_firebase: 'recorded-member-2',
    username: 'member.two',
    email: 'member.two@example.invalid',
    market: 'VN',
  },
  {
    _id: member(3),
    id_firebase: 'recorded-member-3',
    username: 'member.three',
  },
  {
    _id: member(4),
    id_firebase: 'recorded-member-4',
    username: 'frozen.member',
    market: 'TH',
    wallet_frozen: true,
  },
  {
    _id: member(5),
    id_firebase: 'recorded-member-5',
    username: 'erased.member',
    market: 'TH',
    anonymized_at: at('2099-10-01T00:00:00.000Z'),
  },
  {
    _id: member(6),
    id_firebase: 'recorded-member-6',
    username: 'leaving.member',
    market: 'TH',
    deletion_scheduled_for: at('2099-12-01T00:00:00.000Z'),
  },
  {
    _id: member(7),
    id_firebase: 'recorded-member-7',
    username: 'disabled.member',
    market: 'TH',
    disabled: true,
  },
  {
    _id: member(8),
    id_firebase: 'recorded-member-8',
    username: 'merged.member',
    market: 'TH',
    merged_into_user_id: member(1),
  },
  {
    _id: member(9),
    id_firebase: 'recorded-member-9',
    username: 'admin.own.member',
    email: 'Own.Admin@Example.invalid',
    market: 'TH',
  },
  {
    _id: member(10),
    id_firebase: 'recorded-member-10',
    username: 'member.ten',
    market: 'SG',
  },
  {
    _id: member(11),
    id_firebase: 'recorded-member-11',
    username: 'shop (special) member',
    market: 'TH',
  },
];

/** Stored admins, for the Given by list. */
export const ADMINS: Row[] = [
  {
    _id: adminId(1),
    email: 'admin-1@example.invalid',
    username: 'alice@example.invalid',
    role: 'superadmin',
  },
  {
    _id: adminId(2),
    email: 'admin-2@example.invalid',
    username: 'bob',
    role: 'accountant',
  },
  {
    _id: adminId(3),
    email: 'admin-3@example.invalid',
    username: 'carol@example.invalid',
    role: 'admin',
  },
  {
    _id: adminId(5),
    email: 'admin-5@example.invalid',
    username: '   ',
    role: 'viewer',
  },
];

const credit = (
  n: number,
  user: Types.ObjectId,
  fields: Row,
  createdAt: Date,
): Row => ({
  _id: adjustment(n),
  user_id: user,
  type: 'credit',
  currency: 'THB',
  createdAt,
  updatedAt: createdAt,
  ...fields,
});

/** The row without a `currency` field at all (not a null one). */
function withoutCurrency(row: Row): Row {
  const copy = { ...row };
  delete copy.currency;
  return copy;
}

/** Reward records and the other wallet adjustments the reads must skip. */
export const ADJUSTMENTS: Row[] = [
  credit(
    1,
    member(1),
    {
      amount: 100,
      reason: 'Launch giveaway',
      reward_kind: 'giveaway',
      reference: 'REF-001 Campaign X',
      admin_id: ADMIN.A,
      admin_name: 'alice@example.invalid',
      idempotency_key: 'seed-key-a1',
      idempotency_effect_hash: listEffectHash({
        amountMinor: 10_000,
        currency: 'THB',
        reason: 'Launch giveaway',
        reward_kind: 'giveaway',
        reference: 'REF-001 Campaign X',
        payAtMs: null,
      }),
    },
    at('2099-11-10T03:00:00.000Z'),
  ),
  // The first instant of the Bangkok month.
  credit(
    2,
    member(2),
    {
      amount: 25.5,
      currency: 'USD',
      reason: 'Tournament prize',
      reward_kind: 'prize',
      admin_id: ADMIN.B,
      admin_name: 'bob',
    },
    at('2099-10-31T17:00:00.000Z'),
  ),
  // The last instant before the Bangkok month: this year only.
  credit(
    3,
    member(3),
    {
      amount: 300,
      reason: 'Late payout compensation',
      reward_kind: 'compensation',
      reference: 'TICKET-77',
      admin_id: ADMIN.A,
      admin_name: 'alice@example.invalid',
    },
    at('2099-10-31T16:59:59.999Z'),
  ),
  // Old "Add extra cashback" credits: the reason is the type.
  credit(
    4,
    member(1),
    {
      amount: 20,
      reason: '  Giveaway ',
      admin_id: ADMIN.C,
      admin_name: 'carol',
    },
    at('2099-06-01T00:00:00.000Z'),
  ),
  // The first instant of the Bangkok year.
  credit(
    5,
    member(10),
    { amount: 15, reason: 'reward', admin_id: ADMIN.B, admin_name: 'bob' },
    at('2098-12-31T17:00:00.000Z'),
  ),
  // The last instant before the Bangkok year: in the list, not the totals.
  credit(
    6,
    member(1),
    {
      amount: 9,
      reason: 'Extra cashback',
      admin_id: 'not-an-admin-id',
      admin_name: 'legacy tool',
    },
    at('2098-12-31T16:59:59.999Z'),
  ),
  // Not rewards: a debit and a partner restore line.
  {
    ...credit(
      7,
      member(1),
      {
        amount: 50,
        reason: 'Take back',
        admin_id: ADMIN.A,
        admin_name: 'alice',
      },
      at('2099-11-11T00:00:00.000Z'),
    ),
    type: 'debit',
  },
  credit(
    8,
    member(1),
    {
      amount: 70,
      reason: 'Giveaway',
      partner_reversal: { partner: 'involve', order: 'synthetic-1' },
      admin_id: ADMIN.C,
      admin_name: 'carol',
    },
    at('2099-11-11T01:00:00.000Z'),
  ),
  // No currency (read as USD) and an amount with three decimals.
  withoutCurrency(
    credit(
      9,
      member(2),
      {
        amount: 7.129,
        reason: 'Prize with no currency',
        reward_kind: 'prize',
        admin_id: ADMIN.B,
        admin_name: '  ',
      },
      at('2099-11-09T00:00:00.000Z'),
    ),
  ),
  // A record a later payout paid, late.
  credit(
    10,
    member(1),
    {
      amount: 12,
      reason: 'Paid later',
      reward_kind: 'giveaway',
      admin_id: ADMIN.A,
      admin_name: 'alice@example.invalid',
      scheduled_id: payout(5),
      pay_at: at('2099-11-12T03:00:00.000Z'),
      late: true,
      idempotency_key: 'seed-later-paid',
    },
    at('2099-11-12T03:07:00.000Z'),
  ),
  // The last instant of the Bangkok year, after now.
  credit(
    11,
    member(4),
    {
      amount: 40,
      reason: 'Year end giveaway',
      reward_kind: 'giveaway',
      admin_id: ADMIN.C,
      admin_name: 'carol',
    },
    at('2099-12-31T16:59:59.999Z'),
  ),
  // The first instant of the next Bangkok year.
  credit(
    12,
    member(3),
    {
      amount: 60,
      reason: 'Next year prize',
      reward_kind: 'prize',
      admin_id: ADMIN.A,
      admin_name: 'alice',
    },
    at('2099-12-31T17:00:00.000Z'),
  ),
  // A record whose member has no account.
  credit(
    13,
    member(MISSING_MEMBER),
    {
      amount: 5,
      reason: 'Orphan giveaway',
      reward_kind: 'giveaway',
      admin_id: ADMIN.D,
      admin_name: 'dave',
    },
    at('2099-11-11T02:00:00.000Z'),
  ),
  credit(
    14,
    member(11),
    {
      amount: 1,
      reason: 'Search me (a+b)*',
      reward_kind: 'prize',
      admin_id: ADMIN.E,
      admin_name: 'erin',
    },
    at('2099-11-08T00:00:00.000Z'),
  ),
];

const rewardConversion = (
  n: number,
  user: Types.ObjectId,
  fields: Row,
  when: Date,
): Row => ({
  _id: conversion(n),
  conversion_id: 6_405_140 + n,
  user_id: user,
  offer_name: 'reward_conversion_quest',
  conversion_status: 'approved',
  datetime_conversion: when,
  ...fields,
});

/** Old Create Reward grants and quest prizes, and rows the reads skip. */
export const CONVERSIONS: Row[] = [
  rewardConversion(
    1,
    member(1),
    {
      payout: 40,
      currency: 'THB',
      adv_sub1: 'Quest prize week 1',
      adv_sub3: 'quest-1',
      reward_idempotency_key: 'conv-key-1',
      reward_idempotency_actor_id: ADMIN.B,
    },
    at('2099-11-05T00:00:00.000Z'),
  ),
  // No currency (read as THB), no quest, no admin id.
  rewardConversion(
    2,
    member(2),
    { payout: 10, adv_sub1: 'Old grant' },
    at('2099-09-01T00:00:00.000Z'),
  ),
  // Held money is not a reward.
  rewardConversion(
    3,
    member(1),
    {
      payout: 999,
      currency: 'THB',
      conversion_status: 'quarantined',
      adv_sub1: 'Quarantined grant',
      reward_idempotency_actor_id: ADMIN.C,
    },
    at('2099-11-06T00:00:00.000Z'),
  ),
  // Another offer: not a reward.
  rewardConversion(
    4,
    member(3),
    {
      offer_name: 'Synthetic Shop',
      payout: 3,
      reward_idempotency_actor_id: ADMIN.C,
    },
    at('2099-11-06T00:00:00.000Z'),
  ),
  // An admin id the admins collection does not hold.
  rewardConversion(
    5,
    member(10),
    {
      payout: 8,
      currency: 'USD',
      adv_sub1: 'Quest prize SG',
      adv_sub3: 'quest-sg',
      reward_idempotency_actor_id: ADMIN.D,
    },
    at('2099-11-14T00:00:00.000Z'),
  ),
];

/** Who granted the first conversion, as the history reads it. */
export const ACTIVITY: Row[] = [
  {
    _id: activity(1),
    occurred_at: at('2099-11-05T00:00:00.000Z'),
    actor_type: 'admin',
    actor_id: ADMIN.B,
    actor_label: 'bob',
    action: 'conversion.reward_granted',
    entity_type: 'conversion',
    entity_id: hex(conversion(1)),
    summary: 'Granted a reward',
    metadata: {},
  },
];

const scheduled = (
  n: number,
  user: Types.ObjectId,
  fields: Row,
  payAt: Date,
): Row => ({
  _id: payout(n),
  user_id: user,
  idempotency_key: `sched-key-${n}`,
  idempotency_effect_hash: 'f'.repeat(64),
  reward_kind: 'giveaway',
  reason: `Later payout ${n}`,
  amount_minor: 1_500,
  currency: 'THB',
  pay_at: payAt,
  status: 'scheduled',
  admin_id: ADMIN.A,
  admin_name: 'alice@example.invalid',
  attempts: 0,
  createdAt: at('2099-11-01T00:00:00.000Z'),
  updatedAt: at('2099-11-01T00:00:00.000Z'),
  ...fields,
});

/** The payout `sched-key-1` holds, so a list that sends it again replays. */
export const SCHEDULED_ONE = {
  key: 'sched-key-1',
  user: hex(member(1)),
  reward_kind: 'giveaway' as const,
  reason: 'Later payout 1',
  reference: 'REF-S1',
  amount: '15.00',
  currency: 'THB' as const,
  pay_at: '2099-11-20T10:00:00+07:00',
};

export const SCHEDULED: Row[] = [
  scheduled(
    1,
    member(1),
    {
      reference: 'REF-S1',
      idempotency_effect_hash: listEffectHash({
        amountMinor: 1_500,
        currency: 'THB',
        reason: 'Later payout 1',
        reward_kind: 'giveaway',
        reference: 'REF-S1',
        payAtMs: Date.parse('2099-11-20T03:00:00.000Z'),
      }),
    },
    at('2099-11-20T03:00:00.000Z'),
  ),
  scheduled(
    2,
    member(2),
    {
      reward_kind: 'prize',
      amount_minor: 250,
      currency: 'USD',
      admin_id: ADMIN.B,
      admin_name: 'bob',
    },
    at('2099-11-16T03:00:00.000Z'),
  ),
  scheduled(
    3,
    member(1),
    {
      status: 'cancelled',
      cancelled_at: at('2099-11-14T00:00:00.000Z'),
      cancelled_by: 'carol',
      cancelled_by_id: ADMIN.C,
      cancel_reason: 'Sent twice',
    },
    at('2099-11-18T03:00:00.000Z'),
  ),
  scheduled(
    4,
    member(3),
    { status: 'not_given', not_given_code: 'wallet_frozen', attempts: 1 },
    at('2099-11-13T03:00:00.000Z'),
  ),
  scheduled(
    5,
    member(1),
    {
      status: 'paid',
      record_id: adjustment(10),
      idempotency_key: 'seed-later-paid',
      amount_minor: 1_200,
    },
    at('2099-11-12T03:00:00.000Z'),
  ),
  scheduled(
    6,
    member(10),
    { status: 'failed', not_given_code: 'failed', attempts: 5 },
    at('2099-11-14T03:00:00.000Z'),
  ),
  // A payout the worker holds a lease on. The lease runs past the clock of
  // every step (the last is 526 minutes after `STEP_CLOCK`, 13:46Z on the
  // 15th), so step 401 cancels while the lease is still active.
  scheduled(
    7,
    member(1),
    {
      lease_token: 'synthetic-lease',
      lease_expires_at: at('2099-11-16T00:00:00.000Z'),
      attempts: 1,
    },
    at('2099-11-15T06:00:00.000Z'),
  ),
  scheduled(8, member(MISSING_MEMBER), {}, at('2099-11-17T03:00:00.000Z')),
  // Cancelled before the cancel kept who and why.
  scheduled(
    9,
    member(2),
    { status: 'cancelled' },
    at('2099-11-19T03:00:00.000Z'),
  ),
];

const refused = (
  n: number,
  key: string,
  user: Types.ObjectId,
  fields: Row = {},
): Row => ({
  _id: refusal(n),
  idempotency_key: key,
  user_id: user,
  actor_id: 'other-admin',
  actor_label: 'Other Admin',
  code: 'wallet_frozen',
  source: 'list',
  createdAt: at('2099-11-14T00:00:00.000Z'),
  ...fields,
});

/** Keys the server refused, for the release and the list's key checks. */
export const REFUSALS: Row[] = [
  refused(1, 'refused-key-1', member(4)),
  refused(2, 'refused-by-me', member(5), {
    actor_id: 'recorder-admin',
    actor_label: 'recorder@example.invalid',
    code: 'account_closed',
  }),
  refused(3, 'seed-key-a1', member(4)),
  refused(4, 'conv-key-1', member(5), {
    code: 'account_closed',
    source: 'single',
  }),
  refused(5, 'sched-key-2', member(6), { code: 'account_closed' }),
  refused(6, 'released-key', member(7), { code: 'account_disabled' }),
  refused(7, 'refused-missing', member(MISSING_MEMBER), {
    code: 'member_not_found',
  }),
  refused(8, 'refused-for-m4', member(4)),
];

export const RELEASES: Row[] = [
  {
    _id: release(1),
    idempotency_key: 'released-key',
    user_id: member(7),
    refusal_code: 'account_disabled',
    asked_by_id: 'other-admin',
    asked_by: 'Other Admin',
    released_by_id: ADMIN.B,
    released_by: 'bob',
    reason: 'Member asked to drop it',
    released_at: at('2099-11-14T01:00:00.000Z'),
    createdAt: at('2099-11-14T01:00:00.000Z'),
    updatedAt: at('2099-11-14T01:00:00.000Z'),
  },
];
