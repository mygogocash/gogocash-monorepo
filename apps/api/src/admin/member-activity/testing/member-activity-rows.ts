import { Types } from 'mongoose';

import type { Row } from './recorded-effects';

/**
 * The synthetic rows the `admin/member-activity` recorded spec seeds (#6402
 * Part 4b). Every value is plainly fake: ids are fixed hex (`64024b` marks
 * Part 4b), names say "Synthetic", addresses end in `.invalid`, and no row
 * holds a real member, message, token or key.
 *
 * Member 1 is the subject of most steps. Each row below says what it is for:
 * a wanted row, or a decoy that differs from a wanted row in ONE clause of the
 * read that must leave it out (another member, another market, another type,
 * the same instant just outside a window, a stored date that is a string).
 * Nothing a step does changes these rows: a step that needs others adds some
 * and takes them away.
 */
export const KIND = {
  user: 1,
  withdraw: 2,
  conversion: 3,
  adjustment: 4,
  point: 5,
  delivery: 6,
  signIn: 7,
  billing: 8,
  myCashback: 9,
  fee: 10,
  offer: 11,
} as const;

/** A fixed 24-hex id: `64024b`, the kind, then the row number. */
export const hexId = (kind: number, n: number): string =>
  `64024b${kind.toString(16).padStart(2, '0')}${n.toString(16).padStart(16, '0')}`;
export const objectId = (kind: number, n: number): Types.ObjectId =>
  new Types.ObjectId(hexId(kind, n));

export const userId = (n: number) => objectId(KIND.user, n);
export const userHex = (n: number) => hexId(KIND.user, n);
const myCashbackId = (n: number) => objectId(KIND.myCashback, n);

export const at = (iso: string): Date => new Date(iso);

/**
 * Fields the read must never return, so every row that could leak holds them.
 * The key is unique per row: the collections' unique partial indexes on it
 * would refuse a repeated one.
 */
const privateText = (tag: string): Row => ({
  account_number: 'synthetic-account-000',
  idempotency_key: `synthetic-idempotency-key-${tag}`,
  email: 'synthetic-private@example.invalid',
  phone: '+000-synthetic-phone',
});

/**
 * Values the seeds hold and no answer may carry: private fields of the rows a
 * route reads (an account number, an idempotency key, an address, a phone, a
 * User-Agent, a MyCashback token, a provider id, a store transaction id, the
 * words and amount of an in-app row). The spec scans every answer for them.
 */
export const NEVER_RETURNED = [
  'synthetic-account-000',
  'synthetic-idempotency-key',
  'synthetic-private@example.invalid',
  '+000-synthetic-phone',
  'synthetic-delivery-key',
  'Synthetic Agent/1',
  'synthetic-token',
  'synthetic-buyer',
  'synthetic-rc-user',
  'synthetic-store-transaction',
  'synthetic-billing-event',
  'synthetic-provider-message',
  '999.99',
] as const;

// ---- members ---------------------------------------------------------------
const memberRow = (n: number, over: Row = {}): Row => ({
  _id: userId(n),
  id_firebase: `synthetic-firebase-${n}`,
  email: `synthetic-member-${n}@example.invalid`,
  username: `synthetic-member-${n}`,
  market: 'TH',
  createdAt: at('2026-09-01T00:00:00.000Z'),
  ...over,
});

export const MEMBERS: Row[] = [
  // 1: the member most steps read.
  memberRow(1),
  // 2: another Thailand member. Every kind of row below also exists for 2, so a
  // dropped member clause would put 2's events on 1's timeline.
  memberRow(2),
  // 3: a Vietnam member (a Thailand admin may not read them).
  memberRow(3, { market: 'VN', mycashback_linked_ids: [myCashbackId(4)] }),
  // 4: a legacy member with no market (a country admin may not read them).
  memberRow(4, { market: undefined }),
  // 5: holds MyCashback account 1 through the persisted link.
  memberRow(5, { mycashback_linked_ids: [myCashbackId(1)] }),
  // 6: holds MyCashback account 3 as a STRING element: the ownership read
  // compares BSON values, so account 3 reads as unowned.
  memberRow(6, { mycashback_linked_ids: [hexId(KIND.myCashback, 3)] }),
  // 7: a RevenueCat app user id, for billing rows linked by that id alone.
  memberRow(7, { revenuecat_app_user_id: 'synthetic-rc-user-7' }),
  // 8: an erased account (billing reads nothing for it).
  memberRow(8, { anonymized_at: at('2026-11-01T00:00:00.000Z') }),
];

/** The friends of member 1 and the decoys that are not. */
const friendRow = (n: number, over: Row = {}): Row =>
  memberRow(n, { referred_by: userHex(1), ...over });

export const FRIENDS: Row[] = [
  // Wanted: Thailand, invited by member 1, a real date.
  friendRow(21, { createdAt: at('2026-11-13T02:00:00.000Z') }),
  friendRow(22, { createdAt: at('2026-11-14T02:00:00.000Z') }),
  // Decoy, market: a friend in Vietnam, and one with no market.
  friendRow(23, { market: 'VN', createdAt: at('2026-11-12T02:00:00.000Z') }),
  friendRow(24, {
    market: undefined,
    createdAt: at('2026-11-11T02:00:00.000Z'),
  }),
  // Decoy, inviter: invited by member 2.
  friendRow(25, {
    referred_by: userHex(2),
    createdAt: at('2026-11-13T03:00:00.000Z'),
  }),
  // Decoy, date type: a creation time that is text.
  friendRow(26, { createdAt: '2026-11-13T04:00:00.000Z' }),
  // Wanted, but old: outside every recent window.
  friendRow(27, { createdAt: at('2026-10-02T02:00:00.000Z') }),
];

/**
 * Not seeded: two Thailand friends of member 3 (Vietnam). Two steps add them:
 * head office lists them, and a Vietnam admin, whose markets leave Thailand
 * out, lists none (#6823 review, L2).
 */
export const THAILAND_FRIENDS_OF_MEMBER_3: Row[] = [
  friendRow(28, {
    referred_by: userHex(3),
    createdAt: at('2026-11-11T05:00:00.000Z'),
  }),
  friendRow(29, {
    referred_by: userHex(3),
    createdAt: at('2026-11-13T05:00:00.000Z'),
  }),
];

/**
 * 1: linked to member 5. 2: unlinked. 3: named only as a string by member 6.
 * 4: linked to member 3 (Vietnam).
 */
export const MY_CASHBACK: Row[] = [1, 2, 3, 4].map((n) => ({
  _id: myCashbackId(n),
  buyerId: `synthetic-buyer-${n}`,
  buyerToken: `synthetic-token-${n}`,
  createdAt: at('2026-09-01T00:00:00.000Z'),
}));

export const FEE_RATES: Row[] = [
  {
    _id: objectId(KIND.fee, 1),
    system: 10,
    max_cap: 400,
    createdAt: at('2026-08-01T05:00:00.000Z'),
  },
];

/** `offers` rows the conversion pipeline joins for the shop's Max cap. */
export const OFFERS: Row[] = [
  {
    _id: objectId(KIND.offer, 1),
    offer_id: 101,
    source: 'involve',
    offer_name: 'Synthetic Shop A',
    max_cap: 80,
  },
  {
    _id: objectId(KIND.offer, 2),
    offer_id: 102,
    source: 'involve',
    offer_name: 'Synthetic Shop B',
  },
  // 3 to 5 (#6823 review, L5). 3: shop A's offer id on another network, with
  // its own Max cap: a purchase joins its own network's row only.
  {
    _id: objectId(KIND.offer, 3),
    offer_id: 101,
    source: 'accesstrade',
    offer_name: 'Synthetic Shop A on another network',
    max_cap: 7,
  },
  // 4: shop A stored a second time with another cap: the join takes the first
  // stored row, once.
  {
    _id: objectId(KIND.offer, 4),
    offer_id: 101,
    source: 'involve',
    offer_name: 'Synthetic Shop A stored twice',
    max_cap: 60,
  },
  // 5: a legacy row with no network, which the join reads as Involve.
  {
    _id: objectId(KIND.offer, 5),
    offer_id: 103,
    offer_name: 'Synthetic Shop E',
    max_cap: 30,
  },
];

// ---- withdrawals ------------------------------------------------------------
const withdrawRow = (n: number, user: number, over: Row = {}): Row => ({
  _id: objectId(KIND.withdraw, n),
  user_id: userId(user),
  status: 'pending',
  amount_total: 100,
  amount_net: 97,
  currency: 'THB',
  createdAt: at('2026-11-10T03:00:00.000Z'),
  updatedAt: at('2026-11-10T03:00:00.000Z'),
  ...privateText(`withdraw-${n}`),
  ...over,
});

export const WITHDRAWS: Row[] = [
  // 1: pending. Events: requested only.
  withdrawRow(1, 1),
  // 2: approved, no net amount: the amount falls back to the total, and no
  // currency reads as THB. Events: requested, approved.
  withdrawRow(2, 1, {
    status: 'approved',
    amount_total: 200,
    amount_net: undefined,
    currency: undefined,
    createdAt: at('2026-11-05T04:00:00.000Z'),
    approved_at: at('2026-11-06T04:00:00.000Z'),
  }),
  // 3: paid, in dollars. Events: requested, approved, paid.
  withdrawRow(3, 1, {
    status: 'paid',
    amount_net: 50.5,
    currency: 'USD',
    createdAt: at('2026-10-20T05:00:00.000Z'),
    approved_at: at('2026-10-21T05:00:00.000Z'),
    paid_at: at('2026-10-22T05:00:00.000Z'),
  }),
  // 4: rejected, its net amount is text: the total is used. A rejection is
  // dated by the last update. Events: requested, rejected.
  withdrawRow(4, 1, {
    status: 'rejected',
    amount_total: 70,
    amount_net: 'abc',
    createdAt: at('2026-10-25T05:00:00.000Z'),
    updatedAt: at('2026-10-26T05:00:00.000Z'),
  }),
  // 5: returned. Events: requested, returned.
  withdrawRow(5, 1, {
    status: 'returned',
    amount_total: 30,
    amount_net: undefined,
    createdAt: at('2026-10-15T05:00:00.000Z'),
    returned_at: at('2026-10-18T05:00:00.000Z'),
  }),
  // 6: decoy, date type: rejected, but its last update is text, so it has no
  // rejected event.
  withdrawRow(6, 1, {
    status: 'rejected',
    createdAt: at('2026-11-02T05:00:00.000Z'),
    updatedAt: '2026-11-04T05:00:00.000Z',
  }),
  // 7: no status, no amount, a blank currency: nulls and the THB default.
  withdrawRow(7, 1, {
    status: undefined,
    amount_total: undefined,
    amount_net: undefined,
    currency: '   ',
    createdAt: at('2026-11-03T05:00:00.000Z'),
  }),
  // 8: decoy, date type: approved, but the approval time is text.
  withdrawRow(8, 1, {
    status: 'approved',
    createdAt: at('2026-11-07T05:00:00.000Z'),
    approved_at: '2026-11-07T06:00:00.000Z',
  }),
  // 9: decoy, status: pending with a later update, so no rejected event.
  withdrawRow(9, 1, { updatedAt: at('2026-11-11T05:00:00.000Z') }),
  // Member 2 has a withdrawal of every shape at the same instants.
  withdrawRow(10, 2, {
    status: 'paid',
    createdAt: at('2026-11-10T03:00:00.000Z'),
    approved_at: at('2026-11-10T04:00:00.000Z'),
    paid_at: at('2026-11-10T05:00:00.000Z'),
    returned_at: at('2026-11-10T06:00:00.000Z'),
  }),
  withdrawRow(11, 2, {
    status: 'rejected',
    createdAt: at('2026-11-05T04:00:00.000Z'),
    updatedAt: at('2026-11-06T04:00:00.000Z'),
  }),
];

// ---- conversions ------------------------------------------------------------
export const conversionRow = (n: number, over: Row = {}): Row => ({
  _id: objectId(KIND.conversion, n),
  conversion_id: 640240000 + n,
  user_id: userId(1),
  offer_id: 102,
  offer_name: 'Synthetic Shop B',
  source: 'involve',
  market: 'TH',
  currency: 'THB',
  conversion_status: 'pending',
  payout: 50,
  datetime_conversion: at('2026-11-09T05:00:00.000Z'),
  ...over,
});

export const CONVERSIONS: Row[] = [
  // 1: a purchase at shop A, approved and dated: a tracked event and an
  // approved event. Its amount is capped by the shop's Max cap.
  conversionRow(1, {
    offer_id: 101,
    offer_name: 'Synthetic Shop A',
    conversion_status: 'approved',
    payout: 100,
    datetime_conversion: at('2026-11-11T05:00:00.000Z'),
    lifecycle_occurred_at: at('2026-11-12T05:00:00.000Z'),
  }),
  // 2: a pending purchase at shop B: tracked only. No shop cap: the global cap.
  conversionRow(2),
  // 3: the legacy link (`aff_sub1`, no `user_id`), status spelled with spaces
  // and capitals: tracked and approved.
  conversionRow(3, {
    user_id: undefined,
    aff_sub1: `user_id:${userHex(1)}`,
    conversion_status: '  PAID  ',
    payout: 20,
    datetime_conversion: at('2026-11-08T05:00:00.000Z'),
    lifecycle_occurred_at: at('2026-11-08T07:00:00.000Z'),
  }),
  // 4: brand terms saved on the row: its own fee and cap.
  conversionRow(4, {
    payout: 100,
    terms_fee_percent: 20,
    terms_max_cap: 10,
    datetime_conversion: at('2026-11-07T05:00:00.000Z'),
  }),
  // 5: decoy, status: rejected, with a lifecycle time. Tracked, not approved.
  conversionRow(5, {
    conversion_status: 'rejected',
    datetime_conversion: at('2026-11-06T05:00:00.000Z'),
    lifecycle_occurred_at: at('2026-11-06T08:00:00.000Z'),
  }),
  // 6: approved with no purchase time: an approved event only.
  conversionRow(6, {
    conversion_status: 'approved',
    datetime_conversion: undefined,
    lifecycle_occurred_at: at('2026-11-05T05:00:00.000Z'),
  }),
  // 7: decoy, date type: the purchase time is text.
  conversionRow(7, {
    datetime_conversion: '2026-11-04T05:00:00.000Z',
  }),
  // 8: a quest prize: a reward, paid in full, not a purchase.
  conversionRow(8, {
    offer_name: 'reward_conversion_quest',
    payout: 30,
    datetime_conversion: at('2026-11-04T09:00:00.000Z'),
  }),
  // 9: an admin reward flagged synthetic: a reward through the second branch.
  conversionRow(9, {
    offer_name: 'Synthetic Admin Reward',
    quest_synthetic_reward: true,
    payout: 15,
    datetime_conversion: at('2026-11-03T09:00:00.000Z'),
  }),
  // 10: decoy, flag: the same name, flag false: an ordinary purchase.
  conversionRow(10, {
    offer_name: 'Synthetic Admin Reward',
    quest_synthetic_reward: false,
    payout: 10,
    datetime_conversion: at('2026-11-03T05:00:00.000Z'),
  }),
  // 11: decoy, name: an invite bonus that is also flagged synthetic: an invite
  // reward, never a reward.
  conversionRow(11, {
    offer_name: 'referral_bonus_conversion',
    quest_synthetic_reward: true,
    conversion_status: 'approved',
    payout: 5,
    datetime_conversion: at('2026-11-02T09:00:00.000Z'),
  }),
  // 12: an invite reward, paid, never taken back.
  conversionRow(12, {
    offer_name: 'referral_bonus_conversion',
    conversion_status: 'approved',
    payout: 5,
    datetime_conversion: at('2026-11-02T05:00:00.000Z'),
  }),
  // 13: paid and taken back, still open.
  conversionRow(13, {
    offer_name: 'referral_bonus_conversion',
    conversion_status: 'approved',
    payout: 5,
    datetime_conversion: at('2026-11-01T05:00:00.000Z'),
    referral_bonus_reversal_open_at: at('2026-11-01T06:00:00.000Z'),
  }),
  // 14: paid and taken back for good (the final marker wins over the open one).
  conversionRow(14, {
    offer_name: 'referral_bonus_conversion',
    conversion_status: 'approved',
    payout: 5,
    datetime_conversion: at('2026-10-31T05:00:00.000Z'),
    referral_bonus_reversal_open_at: at('2026-10-31T06:00:00.000Z'),
    referral_bonus_reversal_final_at: at('2026-10-31T07:00:00.000Z'),
  }),
  // 15: not paid yet, with an open marker: never titled taken back.
  conversionRow(15, {
    offer_name: 'referral_bonus_conversion',
    conversion_status: 'pending',
    payout: 5,
    datetime_conversion: at('2026-10-30T05:00:00.000Z'),
    referral_bonus_reversal_open_at: at('2026-10-30T06:00:00.000Z'),
  }),
  // Member 2 has the same kinds of row at the same instants, through both
  // links: a dropped member clause or a dropped legacy branch shows them.
  conversionRow(20, {
    user_id: userId(2),
    conversion_status: 'approved',
    datetime_conversion: at('2026-11-11T05:00:00.000Z'),
    lifecycle_occurred_at: at('2026-11-12T05:00:00.000Z'),
  }),
  conversionRow(21, {
    user_id: undefined,
    aff_sub1: `user_id:${userHex(2)}`,
    datetime_conversion: at('2026-11-08T05:00:00.000Z'),
  }),
  conversionRow(22, {
    user_id: userId(2),
    offer_name: 'reward_conversion_quest',
    datetime_conversion: at('2026-11-04T09:00:00.000Z'),
  }),
  conversionRow(23, {
    user_id: userId(2),
    offer_name: 'referral_bonus_conversion',
    datetime_conversion: at('2026-11-02T05:00:00.000Z'),
  }),
];

/**
 * Not seeded: a purchase whose stored payout is text. The conversion pipeline
 * multiplies the payout, so one such row makes the whole timeline fail (500);
 * one step adds it and takes it away.
 */
export const CONVERSION_WITH_A_TEXT_PAYOUT: Row = conversionRow(16, {
  payout: 'abc',
  datetime_conversion: at('2026-10-29T05:00:00.000Z'),
});

/**
 * Not seeded: purchases of 100 at a 10% fee that show which shop row the
 * timeline joins for the Max cap (offers 3 to 5). Each step adds one (#6823
 * review, L5).
 */
// Shop A's offer id on the other network: offer 3, cap 7.
export const CONVERSION_ON_ANOTHER_NETWORK: Row = conversionRow(31, {
  offer_id: 101,
  source: 'accesstrade',
  offer_name: 'Synthetic Shop A on another network',
  payout: 100,
  datetime_conversion: at('2026-10-28T05:00:00.000Z'),
});
// An offer id no shop row has: no shop cap, so the global cap.
export const CONVERSION_WITH_NO_OFFER: Row = conversionRow(32, {
  offer_id: 199,
  offer_name: 'Synthetic Shop F with no offer row',
  payout: 100,
  datetime_conversion: at('2026-10-27T05:00:00.000Z'),
});
// An Involve purchase at the shop with no network: offer 5, cap 30.
export const CONVERSION_AT_A_SHOP_WITH_NO_NETWORK: Row = conversionRow(33, {
  offer_id: 103,
  offer_name: 'Synthetic Shop E',
  payout: 100,
  datetime_conversion: at('2026-10-26T05:00:00.000Z'),
});

// ---- wallet adjustments -------------------------------------------------------
export const adjustmentRow = (
  n: number,
  user: number,
  over: Row = {},
): Row => ({
  _id: objectId(KIND.adjustment, n),
  user_id: userId(user),
  type: 'credit',
  amount: 100,
  currency: 'THB',
  reason: 'Synthetic goodwill credit',
  createdAt: at('2026-11-13T05:00:00.000Z'),
  ...privateText(`adjustment-${n}`),
  ...over,
});

export const ADJUSTMENTS: Row[] = [
  // 1: a credit with a reason. 2: a debit.
  adjustmentRow(1, 1),
  adjustmentRow(2, 1, {
    type: 'debit',
    amount: 40,
    reason: 'Synthetic correction (50% off)',
    createdAt: at('2026-11-12T05:00:00.000Z'),
  }),
  // 3, 4: the nightly clawback's two lines, titled for what they are.
  adjustmentRow(3, 1, {
    type: 'debit',
    amount: 5,
    reason: 'Synthetic clawback line',
    createdAt: at('2026-11-10T05:00:00.000Z'),
    partner_reversal: { kind: 'take_back', subject: 'referral_bonus' },
  }),
  adjustmentRow(4, 1, {
    type: 'credit',
    amount: 5,
    reason: 'Synthetic give-back line',
    createdAt: at('2026-11-09T05:00:00.000Z'),
    partner_reversal: { kind: 'restore', subject: 'referral_bonus' },
  }),
  // 5: a partner's take-back: still an admin debit.
  adjustmentRow(5, 1, {
    type: 'debit',
    amount: 7,
    reason: 'Synthetic partner take-back',
    createdAt: at('2026-11-08T05:00:00.000Z'),
    partner_reversal: { kind: 'take_back', subject: 'partner' },
  }),
  // 6: the right subject, an unknown kind: still an admin credit.
  adjustmentRow(6, 1, {
    amount: 8,
    reason: 'Synthetic odd kind',
    createdAt: at('2026-11-07T05:00:00.000Z'),
    partner_reversal: { kind: 'other', subject: 'referral_bonus' },
  }),
  // 7: no amount, no currency, no reason.
  adjustmentRow(7, 1, {
    amount: undefined,
    currency: undefined,
    reason: undefined,
    createdAt: at('2026-11-06T05:00:00.000Z'),
  }),
  // 8: decoy, type: neither a credit nor a debit.
  adjustmentRow(8, 1, {
    type: 'freeze',
    reason: 'Synthetic freeze note',
    createdAt: at('2026-11-05T05:00:00.000Z'),
  }),
  // Member 2.
  adjustmentRow(10, 2, { createdAt: at('2026-11-13T05:00:00.000Z') }),
  adjustmentRow(11, 2, {
    type: 'debit',
    createdAt: at('2026-11-12T05:00:00.000Z'),
  }),
];

// ---- points -----------------------------------------------------------------
export const pointRow = (n: number, user: number, over: Row = {}): Row => ({
  _id: objectId(KIND.point, n),
  user_id: userId(user),
  type: 'add',
  point: 10,
  action: 'Synthetic quest',
  createdAt: at('2026-11-01T05:00:00.000Z'),
  ...privateText(`point-${n}`),
  ...over,
});

export const POINTS: Row[] = [
  // 1 to 4: four instants around the Bangkok day 10 Nov 2026
  // (09 Nov 17:00 UTC to 10 Nov 17:00 UTC): out, in, in, out.
  pointRow(1, 1, { createdAt: at('2026-11-09T16:59:59.999Z'), point: 1 }),
  pointRow(2, 1, { createdAt: at('2026-11-09T17:00:00.000Z'), point: 2 }),
  pointRow(3, 1, { createdAt: at('2026-11-10T16:59:59.999Z'), point: 3 }),
  pointRow(4, 1, { createdAt: at('2026-11-10T17:00:00.000Z'), point: 4 }),
  // 5, 6: the same instant, stored with the lower `_id` first, so the answer's
  // order comes from the `_id` tie-break and not from the stored order.
  pointRow(5, 1, { createdAt: at('2026-11-06T05:00:00.000Z'), point: 5 }),
  pointRow(6, 1, { createdAt: at('2026-11-06T05:00:00.000Z'), point: 6 }),
  // 7: points removed. 8: a removal with no action and a text amount.
  pointRow(7, 1, {
    type: 'remove',
    point: 20,
    action: 'Synthetic redeem',
    createdAt: at('2026-11-05T05:00:00.000Z'),
  }),
  pointRow(8, 1, {
    type: 'remove',
    point: 'many',
    action: undefined,
    createdAt: at('2026-11-04T05:00:00.000Z'),
  }),
  // 9, 10, 11: older earned points, so the page's per-type reads have rows past
  // the page (a page of 2 asks each type for 4 rows).
  pointRow(9, 1, { createdAt: at('2026-10-20T05:00:00.000Z'), point: 9 }),
  pointRow(10, 1, { createdAt: at('2026-10-19T05:00:00.000Z'), point: 10 }),
  pointRow(11, 1, { createdAt: at('2026-10-18T05:00:00.000Z'), point: 11 }),
  // 12: decoy, type: neither added nor removed.
  pointRow(12, 1, {
    type: 'expire',
    createdAt: at('2026-11-03T05:00:00.000Z'),
  }),
  // Member 2.
  pointRow(20, 2, { createdAt: at('2026-11-10T05:00:00.000Z') }),
  pointRow(21, 2, {
    type: 'remove',
    createdAt: at('2026-11-05T05:00:00.000Z'),
  }),
  // Member 5 (the holder of MyCashback account 1) and member 3 (Vietnam): one
  // row each, so a page shows whose it is.
  pointRow(30, 5, { createdAt: at('2026-11-12T05:00:00.000Z'), point: 30 }),
  pointRow(40, 3, { createdAt: at('2026-11-12T05:00:00.000Z'), point: 40 }),
];

// ---- member deliveries (the Messages tab) -------------------------------------
export const deliveryRow = (n: number, user: number, over: Row = {}): Row => ({
  _id: objectId(KIND.delivery, n),
  user_id: userId(user),
  event_key: 'withdrawal.paid',
  channel: 'email',
  status: 'sent',
  provider_message_id: `synthetic-provider-message-${n}`,
  sent_at: at('2026-11-14T05:00:05.000Z'),
  createdAt: at('2026-11-14T05:00:00.000Z'),
  // Never returned: the idempotency key names the withdrawal, and the words
  // and amount of the in-app row stay on the server.
  idempotency_key: `synthetic-delivery-key-${n}`,
  vars: { amount: 999.99, merchant: 'Synthetic Shop A', reason: 'Synthetic' },
  ...over,
});

const at05 = (day: string, minutes = 0): Date =>
  at(`2026-11-${day}T05:${String(minutes).padStart(2, '0')}:00.000Z`);

export const DELIVERIES: Row[] = [
  // 1: an email, sent and delivered.
  deliveryRow(1, 1, { provider_outcome: { delivered_at: at05('14', 1) } }),
  // 2: delivered and then bounced: the most telling outcome is listed.
  deliveryRow(2, 1, {
    createdAt: at05('13'),
    sent_at: at05('13', 1),
    provider_outcome: {
      delivered_at: at05('13', 2),
      bounced_at: at05('13', 3),
    },
  }),
  // 3: an email that failed, with the reason; no provider id, no sent time.
  deliveryRow(3, 1, {
    event_key: 'withdrawal.approved',
    status: 'failed',
    provider_error_kind: 'rate_limited',
    provider_message_id: undefined,
    sent_at: undefined,
    createdAt: at05('12'),
  }),
  // 4: a push. 5: a LINE message still claimed. 6: an in-app row.
  deliveryRow(4, 1, {
    event_key: 'cashback.tracked',
    channel: 'push',
    provider_message_id: undefined,
    createdAt: at05('11'),
  }),
  deliveryRow(5, 1, {
    event_key: 'withdrawal.requested',
    channel: 'line',
    status: 'claimed',
    provider_message_id: undefined,
    sent_at: undefined,
    createdAt: at05('10'),
  }),
  deliveryRow(6, 1, {
    event_key: 'quest.points_earned',
    channel: 'in_app',
    provider_message_id: undefined,
    createdAt: at05('09'),
  }),
  // 7: an event the catalog no longer has, and a status the contract does not
  // know (read as claimed).
  deliveryRow(7, 1, {
    event_key: 'legacy.retired_event',
    status: 'weird',
    provider_message_id: '   ',
    createdAt: at05('08'),
  }),
  // 8: decoy, channel: the promotional push daily-cap slot is a counter.
  deliveryRow(8, 1, {
    event_key: 'quest.points_earned',
    channel: 'promo_push_cap',
    provider_message_id: undefined,
    createdAt: at05('15'),
  }),
  // 9: a failed push: its reason is trimmed. 10: a SENT email that carries a
  // reason: not shown. 11: a failed email whose reason is blank: not shown.
  deliveryRow(9, 1, {
    channel: 'push',
    status: 'failed',
    provider_error_kind: '  network  ',
    provider_message_id: undefined,
    createdAt: at05('07'),
  }),
  deliveryRow(10, 1, {
    provider_error_kind: 'stale',
    createdAt: at05('06'),
  }),
  deliveryRow(11, 1, {
    status: 'failed',
    provider_error_kind: '   ',
    createdAt: at05('05'),
  }),
  // 12 to 16: each other provider outcome, and one with no readable time.
  deliveryRow(12, 1, {
    provider_outcome: { complained_at: at05('04', 1) },
    createdAt: at05('04'),
  }),
  deliveryRow(13, 1, {
    provider_outcome: { suppressed_at: at05('03', 1) },
    createdAt: at05('03'),
  }),
  deliveryRow(14, 1, {
    provider_outcome: { failed_at: at05('02', 1) },
    createdAt: at05('02'),
  }),
  deliveryRow(15, 1, {
    provider_outcome: { delivery_delayed_at: at05('01', 1) },
    createdAt: at05('01'),
  }),
  deliveryRow(16, 1, {
    provider_outcome: { delivered_at: 'not a date' },
    createdAt: at('2026-10-31T05:00:00.000Z'),
  }),
  // 17: no creation time at all: the listed time is empty, and it sorts last.
  deliveryRow(17, 1, { createdAt: undefined }),
  // 18, 19: the same instant, stored with the lower `_id` first.
  deliveryRow(18, 1, {
    channel: 'push',
    provider_message_id: undefined,
    createdAt: at('2026-10-30T05:00:00.000Z'),
  }),
  deliveryRow(19, 1, {
    channel: 'push',
    provider_message_id: undefined,
    createdAt: at('2026-10-30T05:00:00.000Z'),
  }),
  // Member 2: a row on every channel at the newest instants.
  deliveryRow(30, 2, { createdAt: at05('14', 30) }),
  deliveryRow(31, 2, {
    channel: 'push',
    provider_message_id: undefined,
    createdAt: at05('13', 30),
  }),
  deliveryRow(32, 2, {
    channel: 'line',
    provider_message_id: undefined,
    createdAt: at05('12', 30),
  }),
  deliveryRow(33, 2, {
    channel: 'in_app',
    provider_message_id: undefined,
    createdAt: at05('11', 30),
  }),
  // Member 5 and member 3: one row each.
  deliveryRow(40, 5, { createdAt: at05('14', 40) }),
  deliveryRow(41, 3, { createdAt: at05('14', 41) }),
  // 42: no member at all (`user_id` left out). An id that names no member
  // reads no delivery; a read of `user_id: null` would list this row (#6823
  // review, L4).
  deliveryRow(42, 1, { user_id: undefined, createdAt: at05('14', 42) }),
];

// ---- sign-ins --------------------------------------------------------------------
const signInRow = (n: number, user: number, over: Row = {}): Row => ({
  _id: objectId(KIND.signIn, n),
  user_id: userId(user),
  at: at('2026-11-14T03:00:00.000Z'),
  action: 'sign_in',
  auth_method: 'firebase',
  ip: '203.0.113.5',
  ip_trusted: true,
  platform: 'ios',
  app_version: '1.0.12',
  // Never returned to the admin.
  user_agent: 'Synthetic Agent/1',
  // The collection's TTL index deletes a row once this has passed; far ahead,
  // so no recording depends on the date a replay runs.
  expires_at: at('2099-01-01T00:00:00.000Z'),
  ...over,
});

export const SIGN_INS: Row[] = [
  // 1: a trusted sign-in. 2: a registration from a neighbouring address.
  signInRow(1, 1),
  signInRow(2, 1, {
    at: at('2026-11-13T03:00:00.000Z'),
    action: 'register',
    auth_method: 'line',
    ip: '203.0.113.50',
    ip_trusted: false,
    platform: 'android',
    app_version: '2.0.0',
  }),
  // 3: IPv6. 4: no address and no build. 5: an upper-case address stored as
  // typed by a legacy writer (the read compares without case).
  signInRow(3, 1, {
    at: at('2026-11-12T03:00:00.000Z'),
    auth_method: 'telegram',
    ip: '2001:db8::1',
  }),
  signInRow(4, 1, {
    at: at('2026-11-11T03:00:00.000Z'),
    auth_method: 'minipay',
    ip: '',
    ip_trusted: false,
    platform: null,
    app_version: null,
  }),
  signInRow(5, 1, {
    at: at('2026-11-10T20:00:00.000Z'),
    auth_method: 'telegram_miniapp',
    ip: '2001:DB8::AB',
  }),
  // 6 to 9: four instants around the Bangkok day 10 Nov 2026: out, in, in, out.
  signInRow(6, 1, {
    at: at('2026-11-09T16:59:59.999Z'),
    ip: '198.51.100.1',
  }),
  signInRow(7, 1, {
    at: at('2026-11-09T17:00:00.000Z'),
    ip: '198.51.100.1',
  }),
  signInRow(8, 1, {
    at: at('2026-11-10T16:59:59.999Z'),
    ip: '198.51.100.1',
  }),
  signInRow(9, 1, {
    at: at('2026-11-10T17:00:00.000Z'),
    ip: '198.51.100.1',
  }),
  // 10: decoy, anchor: the prefix 203.0.113 sits inside this address.
  signInRow(10, 1, {
    at: at('2026-11-08T03:00:00.000Z'),
    ip: '10.203.0.113',
  }),
  // 11: decoy, escape: it matches the prefix 203.0.113. only when its dots are
  // read as "any character".
  signInRow(11, 1, {
    at: at('2026-11-07T03:00:00.000Z'),
    ip: '2039001139',
  }),
  // 12, 13: the same instant, stored with the lower `_id` first.
  signInRow(12, 1, { at: at('2026-11-06T03:00:00.000Z'), ip: '192.0.2.1' }),
  signInRow(13, 1, { at: at('2026-11-06T03:00:00.000Z'), ip: '192.0.2.2' }),
  // Member 2: the same addresses at the newest instants.
  signInRow(20, 2, { at: at('2026-11-14T04:00:00.000Z') }),
  signInRow(21, 2, {
    at: at('2026-11-13T04:00:00.000Z'),
    ip: '203.0.113.50',
  }),
  // Member 5 and member 3: one row each.
  signInRow(30, 5, { at: at('2026-11-14T05:00:00.000Z'), ip: '192.0.2.50' }),
  signInRow(31, 3, { at: at('2026-11-14T06:00:00.000Z'), ip: '192.0.2.60' }),
];

/**
 * Not seeded: an address that holds the dotted prefix `203.0.113.` after its
 * start (IPv6 with its last 32 bits written as IPv4). One step adds it, and only
 * the anchored prefix search leaves it out (#6823 review, L1).
 */
export const SIGN_IN_WITH_THE_PREFIX_INSIDE: Row = signInRow(14, 1, {
  at: at('2026-11-14T02:00:00.000Z'),
  ip: '2001:db8::203.0.113.7',
});

// ---- GoGoPass billing ledger -------------------------------------------------------
const billingRow = (n: number, over: Row = {}): Row => ({
  _id: objectId(KIND.billing, n),
  provider: 'revenuecat',
  verification: 'reported',
  event_id: `synthetic-billing-event-${n}`,
  provider_event_type: 'INITIAL_PURCHASE',
  event_type: 'initial',
  store: 'app_store',
  store_transaction_id: `synthetic-store-transaction-${n}`,
  product_id: 'synthetic_plan_monthly',
  period_type: 'normal',
  environment: 'production',
  price_minor: 9900,
  currency: 'THB',
  is_family_share: false,
  purchased_at: at('2026-11-01T05:00:00.000Z'),
  expires_at: at('2026-12-01T05:00:00.000Z'),
  observed_at: at('2026-11-01T05:00:00.000Z'),
  received_at: at('2026-11-01T05:00:05.000Z'),
  createdAt: at('2026-11-01T05:00:05.000Z'),
  // Never returned: the member link and the provider's own id.
  app_user_id: undefined,
  user_id: userId(1),
  ...over,
});

export const BILLING: Row[] = [
  // 1: a first purchase, in a trial period: trial use starts here.
  billingRow(1, {
    period_type: 'trial',
    price_minor: 0,
    observed_at: at('2026-10-20T05:00:00.000Z'),
  }),
  // 2: a renewal. 3: a cancellation with a reason, a family share and no price.
  billingRow(2, {
    event_type: 'renewal',
    provider_event_type: 'RENEWAL',
    observed_at: at('2026-11-01T05:00:00.000Z'),
  }),
  billingRow(3, {
    event_type: 'cancel',
    provider_event_type: 'CANCELLATION',
    reason: 'unsubscribe',
    is_family_share: true,
    price_minor: undefined,
    currency: undefined,
    observed_at: at('2026-11-05T05:00:00.000Z'),
  }),
  // 4: a refund: a negative amount, and a plan switch (a new product).
  billingRow(4, {
    event_type: 'refund',
    provider_event_type: 'REFUND',
    price_minor: -9900,
    observed_at: at('2026-11-06T05:00:00.000Z'),
  }),
  billingRow(5, {
    event_type: 'product_change',
    provider_event_type: 'PRODUCT_CHANGE',
    new_product_id: 'synthetic_plan_yearly',
    observed_at: at('2026-11-07T05:00:00.000Z'),
  }),
  // 6: decoy, environment: a sandbox trial, earlier than the real one.
  billingRow(6, {
    period_type: 'trial',
    environment: 'sandbox',
    observed_at: at('2026-10-10T05:00:00.000Z'),
  }),
  // 7: an amount that is not a whole number of minor units, and a store that is
  // not reported; no environment.
  billingRow(7, {
    event_type: 'billing_issue',
    provider_event_type: 'BILLING_ISSUE',
    price_minor: 12.5,
    store: undefined,
    environment: undefined,
    period_type: undefined,
    observed_at: at('2026-11-08T05:00:00.000Z'),
  }),
  // 8: no observation time: counted, never listed.
  billingRow(8, { observed_at: undefined }),
  // 9: the same instant as 2, stored after it: the `_id` tie-break.
  billingRow(9, {
    event_type: 'uncancel',
    provider_event_type: 'UNCANCELLATION',
    observed_at: at('2026-11-01T05:00:00.000Z'),
  }),
  // Member 2: a trial earlier than member 1's, and a plain row.
  billingRow(20, {
    user_id: userId(2),
    period_type: 'trial',
    observed_at: at('2026-10-01T05:00:00.000Z'),
  }),
  billingRow(21, {
    user_id: userId(2),
    event_type: 'renewal',
    observed_at: at('2026-11-02T05:00:00.000Z'),
  }),
  // Member 7: a row linked by the member, and rows with the provider's id only.
  billingRow(30, {
    user_id: userId(7),
    observed_at: at('2026-11-03T05:00:00.000Z'),
  }),
  billingRow(31, {
    user_id: undefined,
    app_user_id: 'synthetic-rc-user-7',
    event_type: 'renewal',
    observed_at: at('2026-11-04T05:00:00.000Z'),
  }),
  // 32: decoy, link: the provider's id, but linked to another member.
  billingRow(32, {
    user_id: userId(2),
    app_user_id: 'synthetic-rc-user-7',
    observed_at: at('2026-11-04T06:00:00.000Z'),
  }),
  // 33: decoy, id: another provider id, no link.
  billingRow(33, {
    user_id: undefined,
    app_user_id: 'synthetic-rc-user-other',
    observed_at: at('2026-11-04T07:00:00.000Z'),
  }),
  // 70: decoy, owner: no member link and no provider id (the link was removed
  // by an erasure). A member with no provider id must not select it.
  billingRow(70, {
    user_id: undefined,
    app_user_id: undefined,
    observed_at: at('2026-11-04T08:00:00.000Z'),
  }),
  // Member 5 and member 3: one row each.
  billingRow(50, {
    user_id: userId(5),
    observed_at: at('2026-11-03T05:00:00.000Z'),
  }),
  billingRow(60, {
    user_id: userId(3),
    observed_at: at('2026-11-03T06:00:00.000Z'),
  }),
  // Member 8 (erased): a row that a webhook linked after the erasure.
  billingRow(40, {
    user_id: userId(8),
    observed_at: at('2026-11-02T05:00:00.000Z'),
  }),
];

/**
 * Not seeded: a second real trial of member 1, later than the first (row 1).
 * One step adds it: trial use is still dated from the earliest real trial
 * (#6823 review, L3).
 */
export const BILLING_LATER_TRIAL: Row = billingRow(10, {
  period_type: 'trial',
  price_minor: 0,
  observed_at: at('2026-11-09T05:00:00.000Z'),
});

/**
 * Not seeded: one row of each billing event type the rows above have none of,
 * by timeline type. The timeline step for that type alone adds it, so every
 * GoGoPass type step lists a row (#9126). As the writer does, a non-money
 * event records 0 and a transfer with no store transaction is keyed by its
 * event id.
 */
export const BILLING_TYPE_STEP_ROWS: Readonly<Partial<Record<string, Row>>> = {
  gogopass_expiration: billingRow(11, {
    event_type: 'expiration',
    provider_event_type: 'EXPIRATION',
    price_minor: 0,
    observed_at: at('2026-11-10T05:00:00.000Z'),
  }),
  gogopass_refund_reversed: billingRow(12, {
    event_type: 'refund_reversed',
    provider_event_type: 'REFUND_REVERSED',
    observed_at: at('2026-11-11T05:00:00.000Z'),
  }),
  gogopass_transfer: billingRow(13, {
    event_type: 'transfer',
    provider_event_type: 'TRANSFER',
    store_transaction_id: 'event:synthetic-billing-event-13',
    price_minor: 0,
    observed_at: at('2026-11-12T05:00:00.000Z'),
  }),
};
