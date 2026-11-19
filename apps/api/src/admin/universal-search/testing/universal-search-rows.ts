import { Types } from 'mongoose';

import type { Row } from 'src/admin/member-activity/testing/recorded-effects';

/**
 * The synthetic rows the `admin/universal-search` recorded spec seeds (#6402
 * Part 4b). Every value is plainly fake: ids are fixed hex (`64024c` marks the
 * universal search spec of Part 4b), names say "Synthetic", addresses end in
 * `.invalid`, and no row holds a real member, order, token or key.
 *
 * Member 1 is the subject of most steps. Each row says what it is for: a wanted
 * row, or a decoy that differs from a wanted row in ONE clause of the read that
 * must leave it out (another member, another market, another kind, another
 * credit kind). Nothing a step does changes these rows: a step that needs
 * others adds some and takes them away.
 */
export const KIND = {
  user: 1,
  conversion: 2,
  claim: 3,
  tap: 4,
  payout: 5,
  compensation: 6,
} as const;

/** A fixed 24-hex id: `64024c`, the kind, then the row number. */
export const hexId = (kind: number, n: number): string =>
  `64024c${kind.toString(16).padStart(2, '0')}${n.toString(16).padStart(16, '0')}`;
export const objectId = (kind: number, n: number): Types.ObjectId =>
  new Types.ObjectId(hexId(kind, n));

export const userId = (n: number) => objectId(KIND.user, n);
export const userHex = (n: number) => hexId(KIND.user, n);
export const at = (iso: string): Date => new Date(iso);

/**
 * Values the seeds hold and no chain may carry: a member's whole email, phone
 * and username, and the private fields of a compensation line. The spec scans
 * the `chains` of every answer for them (the typed query is echoed on its own).
 */
export const NEVER_RETURNED = [
  'main.synthetic-1@example.invalid',
  'second.synthetic-2@example.invalid',
  'otp.synthetic-5@example.invalid',
  'six.synthetic-6@example.invalid',
  'seven.synthetic-7@example.invalid',
  'user.six@example.invalid',
  '0001000001',
  '+66000100901',
  '+66 000 100 007',
  'otp.synthetic-5',
  'Synthetic private reason',
  'synthetic-reference',
  'synthetic-admin',
  'synthetic-idempotency-key',
  'no-at-sign-synthetic',
] as const;

// ---- members ---------------------------------------------------------------
export const memberRow = (n: number, over: Row = {}): Row => ({
  _id: userId(n),
  id_firebase: `synthetic-firebase-${n}`,
  email: `member.synthetic-${n}@example.invalid`,
  market: 'TH',
  createdAt: at('2026-09-01T00:00:00.000Z'),
  ...over,
});

export const MEMBERS: Row[] = [
  // 1: the member most steps find, by id, email or phone (compact form stored).
  memberRow(1, {
    email: 'main.synthetic-1@example.invalid',
    username: 'synthetic-main',
    mobile: '0001000001',
    verified_phone_e164: '+66000100901',
  }),
  // 2: another Thailand member. Every kind of row below also exists for 2, so a
  // dropped member clause would put 2's rows on 1's chain.
  memberRow(2, {
    email: 'second.synthetic-2@example.invalid',
    mobile: '0001000002',
  }),
  // 3: a Vietnam member (a Thailand admin may not see them).
  memberRow(3, {
    market: 'VN',
    email: 'vn.synthetic-3@example.invalid',
    verified_phone_e164: '+84000100003',
  }),
  // 4: a legacy member with no market.
  memberRow(4, {
    market: undefined,
    email: 'legacy.synthetic-4@example.invalid',
  }),
  // 5: a sign-up whose username is the email's local part: masked.
  memberRow(5, {
    email: 'otp.synthetic-5@example.invalid',
    username: 'otp.synthetic-5',
  }),
  // 6: a username that is an email itself: masked.
  memberRow(6, {
    email: 'six.synthetic-6@example.invalid',
    username: 'user.six@example.invalid',
  }),
  // 7: a username that is a phone number: masked.
  memberRow(7, {
    email: 'seven.synthetic-7@example.invalid',
    username: '+66 000 100 007',
  }),
  // 8: no username and no email, a phone only.
  memberRow(8, {
    email: undefined,
    username: undefined,
    mobile: '0001000008',
  }),
  // 9: an email stored with capitals, as typed.
  memberRow(9, { email: 'Mixed.Case.Synthetic-9@Example.invalid' }),
  // 10: a phone stored with dashes, as typed.
  memberRow(10, {
    email: 'dash.synthetic-10@example.invalid',
    mobile: '000-100-0010',
  }),
  // 11: an email with no at sign. 12: a username and no email.
  memberRow(11, { email: 'no-at-sign-synthetic', mobile: '0001000011' }),
  memberRow(12, {
    email: undefined,
    username: 'synthetic-noemail',
    mobile: '0001000012',
  }),
];

// ---- partner records (conversions) -------------------------------------------
export const conversionRow = (n: number, over: Row = {}): Row => ({
  _id: objectId(KIND.conversion, n),
  conversion_id: 640240000 + n,
  user_id: userId(1),
  source: 'involve',
  market: 'TH',
  merchant_id: 9100 + n,
  offer_name: 'Synthetic Shop A',
  conversion_status: 'pending',
  datetime_conversion: at('2026-11-10T05:00:00.000Z'),
  ...over,
});

export const CONVERSIONS: Row[] = [
  // 1: an ordinary shop: the order is `adv_sub2`. Its key is stored.
  conversionRow(1, {
    conversion_status: 'approved',
    adv_sub2: 'ORD-1001',
    order_number_keys: ['ORD-1001'],
    tap_id: hexId(KIND.tap, 1),
  }),
  // 2: Shopee: the order is the second part of `adv_sub1`; every part is a key.
  conversionRow(2, {
    offer_name: 'Synthetic Shopee Mall',
    adv_sub1: 'CHK-2002|SHP-2002',
    provider_conversion_id: 'synthetic-provider-2002',
    datetime_conversion: at('2026-11-09T05:00:00.000Z'),
    order_number_keys: ['CHK-2002', 'SHP-2002'],
  }),
  // 3: Trip.com: the booking id, not the booking type.
  conversionRow(3, {
    offer_name: 'Synthetic Trip.com Booking',
    conversion_status: 'rejected',
    adv_sub1: 'hotel',
    adv_sub3: 'BK-3003',
    datetime_conversion: at('2026-11-08T05:00:00.000Z'),
    order_number_keys: ['hotel', 'BK-3003'],
  }),
  // 4: an order with no member of its own (untagged): a claim links to it.
  conversionRow(4, {
    user_id: undefined,
    adv_sub2: 'ORD-4004',
    datetime_conversion: at('2026-11-07T05:00:00.000Z'),
    order_number_keys: ['ORD-4004'],
  }),
  // 5: a quest prize: it carries a key, but is never read as an order.
  conversionRow(5, {
    offer_name: 'reward_conversion_quest',
    adv_sub2: 'ORD-5005',
    datetime_conversion: at('2026-11-06T05:00:00.000Z'),
    order_number_keys: ['ORD-5005'],
  }),
  // 6: an order stored before keys were written: no key list at all.
  conversionRow(6, {
    adv_sub2: 'ORD-7007',
    datetime_conversion: at('2026-11-05T05:00:00.000Z'),
  }),
  // 7: a stale key list: it holds another number than the order.
  conversionRow(7, {
    adv_sub2: 'ORD-7008',
    datetime_conversion: at('2026-11-04T05:00:00.000Z'),
    order_number_keys: ['OLD-0000'],
  }),
  // 8: a 52-bit id stored as a number. 9: another stored as text.
  conversionRow(8, {
    conversion_id: 9007199254740991,
    datetime_conversion: at('2026-11-03T05:00:00.000Z'),
  }),
  conversionRow(9, {
    conversion_id: '9007199254740990',
    datetime_conversion: at('2026-11-02T05:00:00.000Z'),
  }),
  // 10: no market: reads as the home market. (Member 2's, so that member 1's
  // chain stays under the ten rows one chain shows.)
  conversionRow(10, {
    user_id: userId(2),
    market: undefined,
    adv_sub2: 'ORD-1010',
    datetime_conversion: at('2026-11-01T05:00:00.000Z'),
    order_number_keys: ['ORD-1010'],
  }),
  // 11: a record of member 2 in another market.
  conversionRow(11, {
    user_id: userId(2),
    market: 'VN',
    adv_sub2: 'ORD-1011',
    datetime_conversion: at('2026-10-31T05:00:00.000Z'),
    order_number_keys: ['ORD-1011'],
  }),
  // Member 2: the same order number as record 1 (two members, one number), a
  // record whose key is a checkout id and not the order, and a plain one.
  conversionRow(20, {
    user_id: userId(2),
    adv_sub2: 'ORD-1001',
    order_number_keys: ['ORD-1001'],
    datetime_conversion: at('2026-11-10T06:00:00.000Z'),
  }),
  conversionRow(21, {
    user_id: userId(2),
    offer_name: 'Synthetic Shopee Mall',
    adv_sub1: 'ORD-1001|SIB-8008',
    provider_conversion_id: 'synthetic-provider-8008',
    order_number_keys: ['ORD-1001', 'SIB-8008'],
    datetime_conversion: at('2026-11-10T07:00:00.000Z'),
  }),
  conversionRow(22, {
    user_id: userId(2),
    adv_sub2: 'ORD-2222',
    order_number_keys: ['ORD-2222'],
    datetime_conversion: at('2026-11-09T05:00:00.000Z'),
  }),
  // Member 3 (Vietnam): the same order number again, in its own market.
  conversionRow(30, {
    user_id: userId(3),
    market: 'VN',
    adv_sub2: 'ORD-1001',
    order_number_keys: ['ORD-1001'],
    datetime_conversion: at('2026-11-10T08:00:00.000Z'),
  }),
];

// ---- claims (missing-order claims, `missionorders`) ------------------------------
export const claimRow = (n: number, over: Row = {}): Row => ({
  _id: objectId(KIND.claim, n),
  user_id: userId(1),
  order_id: `CLM-${n}000`,
  status: 'pending',
  purchase_date: at('2026-11-10T05:00:00.000Z'),
  createdAt: at('2026-11-11T05:00:00.000Z'),
  offer_snapshot: { name: 'Synthetic Shop A' },
  ...over,
});

export const CLAIMS: Row[] = [
  // 1: a claim of the order record 1 tracked, linking record 1 by its id.
  claimRow(1, {
    order_id: 'ORD-1001',
    partner_record_status: 'approved',
    partner_record_conversion_ids: ['640240001'],
  }),
  // 2: typed with spaces and lower case, linking the untagged record 4.
  claimRow(2, {
    order_id: ' ord-4004 ',
    createdAt: at('2026-11-09T05:00:00.000Z'),
    partner_record_conversion_ids: ['640240004', ' ', 7],
  }),
  // 3: a legacy claim: the number is in `orderId`.
  claimRow(3, {
    order_id: undefined,
    orderId: 'LEG-9009',
    status: 'approved',
    createdAt: at('2026-11-08T05:00:00.000Z'),
  }),
  // 4: another member's claim of the SAME order number. It also links record 1,
  // which claim 1 links first: the first claimant keeps the record.
  claimRow(4, {
    user_id: userId(2),
    order_id: 'ORD-1001',
    createdAt: at('2026-11-10T05:00:00.000Z'),
    partner_record_conversion_ids: ['640240001'],
  }),
  // 5: a Vietnam member's claim.
  claimRow(5, {
    user_id: userId(3),
    order_id: 'VN-5005',
    createdAt: at('2026-11-07T05:00:00.000Z'),
  }),
  // 6: a claim with no member, linking record 6.
  claimRow(6, {
    user_id: undefined,
    order_id: 'NOUSER-6006',
    createdAt: at('2026-11-06T05:00:00.000Z'),
    partner_record_conversion_ids: ['640240006'],
  }),
  // 7: a claim whose member has no record.
  claimRow(7, {
    user_id: objectId(KIND.user, 999),
    order_id: 'GONE-7007',
    createdAt: at('2026-11-05T05:00:00.000Z'),
  }),
  // 8: a claim of an order that only the claimant's own records show (record 6,
  // stored with no key list).
  claimRow(8, {
    order_id: 'ORD-7007',
    createdAt: at('2026-11-04T05:00:00.000Z'),
  }),
  // 9: a rejected claim: still shown.
  claimRow(9, {
    order_id: 'REJ-9999',
    status: 'rejected',
    createdAt: at('2026-11-03T05:00:00.000Z'),
    offer_snapshot: undefined,
  }),
  // 10: decoy, anchor: a legacy member's claim whose number holds ORD-1001
  // inside a longer one.
  claimRow(10, {
    user_id: userId(4),
    order_id: 'PRE-ORD-1001',
    createdAt: at('2026-11-02T05:00:00.000Z'),
  }),
];

// ---- taps -----------------------------------------------------------------------
export const tapRow = (n: number, over: Row = {}): Row => ({
  _id: objectId(KIND.tap, n),
  user_id: userId(1),
  occurred_at: at('2026-11-10T04:00:00.000Z'),
  flow: 'affiliate_tracking_link',
  partner: 'involve',
  offer_id: 101,
  result: 'success',
  ...over,
});

export const TAPS: Row[] = [
  // 1: the tap record 1 came from. 2: an older failed tap.
  tapRow(1),
  tapRow(2, {
    occurred_at: at('2026-11-08T04:00:00.000Z'),
    result: 'failure',
    offer_id: 102,
    flow: 'involve_xtra_click',
  }),
  // 3: member 2's tap. 4: a tap with no member. 5: a Vietnam member's tap.
  tapRow(3, {
    user_id: userId(2),
    occurred_at: at('2026-11-09T04:00:00.000Z'),
  }),
  tapRow(4, {
    user_id: undefined,
    occurred_at: at('2026-11-07T04:00:00.000Z'),
    offer_id: undefined,
  }),
  tapRow(5, {
    user_id: userId(3),
    occurred_at: at('2026-11-06T04:00:00.000Z'),
  }),
];

// ---- payouts (withdrawals) -----------------------------------------------------------
export const payoutRow = (n: number, user: number, over: Row = {}): Row => ({
  _id: objectId(KIND.payout, n),
  user_id: userId(user),
  status: 'paid',
  amount_net: 97,
  currency: 'THB',
  market: 'TH',
  createdAt: at('2026-11-10T03:00:00.000Z'),
  ...over,
});

export const PAYOUTS: Row[] = [
  // 1: paid. 2: ended by the system, with its code. 3: no market.
  payoutRow(1, 1),
  payoutRow(2, 1, {
    status: 'rejected',
    rejection_code: 'payout_details_expired',
    amount_net: 50,
    createdAt: at('2026-11-09T03:00:00.000Z'),
  }),
  payoutRow(3, 1, {
    market: undefined,
    createdAt: at('2026-11-08T03:00:00.000Z'),
  }),
  // 4: a code the search does not know, and an amount that is text.
  payoutRow(4, 1, {
    rejection_code: 'something_else',
    amount_net: 'abc',
    currency: '   ',
    createdAt: at('2026-11-07T03:00:00.000Z'),
  }),
  // 5: member 2's payout. 6: a Vietnam member's.
  payoutRow(5, 2, { createdAt: at('2026-11-10T04:00:00.000Z') }),
  payoutRow(6, 3, { market: 'VN', createdAt: at('2026-11-10T05:00:00.000Z') }),
  // 7: member 1's payout in another market.
  payoutRow(7, 1, { market: 'VN', createdAt: at('2026-11-06T03:00:00.000Z') }),
];

// ---- compensations (wallet adjustments) ---------------------------------------------------
export const compensationRow = (
  n: number,
  user: number,
  over: Row = {},
): Row => ({
  _id: objectId(KIND.compensation, n),
  user_id: userId(user),
  type: 'credit',
  reward_kind: 'compensation',
  amount: 25,
  currency: 'THB',
  createdAt: at('2026-11-12T05:00:00.000Z'),
  compensation_order: {
    partner: 'involve',
    shop_offer_id: 101,
    shop_name: 'Synthetic Shop A',
    order_number: 'ORD-1001',
  },
  // Never returned.
  reason: 'Synthetic private reason',
  reference: 'synthetic-reference',
  admin: 'synthetic-admin',
  idempotency_key: `synthetic-idempotency-key-${n}`,
  ...over,
});

export const COMPENSATIONS: Row[] = [
  // 1: a compensation tied to an order. 2: an older one with no order.
  compensationRow(1, 1),
  compensationRow(2, 1, {
    compensation_order: undefined,
    createdAt: at('2026-11-05T05:00:00.000Z'),
  }),
  // 3: decoy, type: a debit of the same kind. 4: decoy, kind: another credit.
  compensationRow(3, 1, {
    type: 'debit',
    createdAt: at('2026-11-11T05:00:00.000Z'),
  }),
  compensationRow(4, 1, {
    reward_kind: 'goodwill',
    createdAt: at('2026-11-10T05:00:00.000Z'),
  }),
  // 5: member 2's compensation.
  compensationRow(5, 2, { createdAt: at('2026-11-12T06:00:00.000Z') }),
  // 6: an order link whose offer id is not a whole number and a missing amount.
  compensationRow(6, 1, {
    amount: undefined,
    createdAt: at('2026-11-04T05:00:00.000Z'),
    compensation_order: { partner: 'involve', shop_offer_id: 1.5 },
  }),
];
