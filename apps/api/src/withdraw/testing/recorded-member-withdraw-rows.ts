import { fixedId } from 'src/admin/money-operations/testing/recording-effects';

/**
 * The synthetic rows `withdraw-member-a.recorded.mongo.spec.ts` seeds before
 * each step (#6405 Part 22a). Every id is `fixedId(group, n)`, so a recording
 * names the same row on every run; the groups are:
 *
 * 0x22 members, 0x23 conversions, 0x24 withdrawals, 0x25 wallet adjustments,
 * 0x26 offers, 0x27 MyCashback accounts, 0x28 saved withdraw methods,
 * 0x29 the fee row.
 *
 * Amounts come from the shared money vectors
 * (`packages/contracts/src/money-vectors.json`): plain, cut, binary dust, six
 * USD decimals and large values, so a move that rounds or sums differently
 * changes a recorded digit.
 *
 * The members:
 * 1. a full wallet: purchases of every kind, withdrawals in every state,
 *    wallet adjustments and two linked MyCashback accounts;
 * 2. an empty wallet: no purchase, no withdrawal, no link;
 * 3. a manual-catalog purchase whose policy is unresolved;
 * 4. a partner take-back larger than the balance;
 * 5. another member, whose rows the reads of members 1 to 4 must never see;
 * 6. the owner of a MyCashback account member 1 has withdrawn against.
 */
type Row = Record<string, unknown>;

const member = (n: number) => fixedId(0x22, n);
const conversion = (n: number) => fixedId(0x23, n);
const withdrawal = (n: number) => fixedId(0x24, n);
const adjustment = (n: number) => fixedId(0x25, n);
const offer = (n: number) => fixedId(0x26, n);
const account = (n: number) => fixedId(0x27, n);
const method = (n: number) => fixedId(0x28, n);

/** The hex ids a step sends (a caller's `sub`, a path parameter). */
export const hexOf = {
  member: (n: number) => member(n).toHexString(),
  withdrawal: (n: number) => withdrawal(n).toHexString(),
  account: (n: number) => account(n).toHexString(),
};

const at = (iso: string) => new Date(iso);

/** `aff_sub1` as the click tracker stores the member id (`user_id:<hex>`). */
const affSub1 = (n: number) => `user_id:${hexOf.member(n)}`;

export const FEE_RATES: Row[] = [
  {
    _id: fixedId(0x29, 1),
    system: 10,
    max_cap: 60,
    fee_withdraw_thb: 15,
    fee_withdraw_usd: 0.5,
    createdAt: at('2026-01-05T03:00:00.000Z'),
    updatedAt: at('2026-01-05T03:00:00.000Z'),
  },
];

export const USERS: Row[] = [
  {
    _id: member(1),
    id_firebase: 'recorded-member-1',
    email: 'member-1@example.invalid',
    mobile: '0800000001',
    username: 'member-one',
    address: '',
    market: 'TH',
    // Account 1 is listed twice: the resolver drops the repeat.
    mycashback_linked_ids: [account(1), account(2), account(1)],
    createdAt: at('2026-02-01T03:00:00.000Z'),
    updatedAt: at('2026-02-02T03:00:00.000Z'),
  },
  {
    _id: member(2),
    id_firebase: 'recorded-member-2',
    email: 'member-2@example.invalid',
    username: 'member-two',
    market: 'TH',
    mycashback_linked_ids: [],
    createdAt: at('2026-03-01T03:00:00.000Z'),
    updatedAt: at('2026-03-01T03:00:00.000Z'),
  },
  {
    _id: member(3),
    id_firebase: 'recorded-member-3',
    email: 'member-3@example.invalid',
    market: 'TH',
    createdAt: at('2026-04-01T03:00:00.000Z'),
    updatedAt: at('2026-04-01T03:00:00.000Z'),
  },
  {
    _id: member(4),
    id_firebase: 'recorded-member-4',
    email: 'member-4@example.invalid',
    market: 'TH',
    createdAt: at('2026-05-01T03:00:00.000Z'),
    updatedAt: at('2026-05-01T03:00:00.000Z'),
  },
  {
    _id: member(5),
    id_firebase: 'recorded-member-5',
    email: 'member-5@example.invalid',
    market: 'TH',
    mycashback_linked_ids: [account(5)],
    createdAt: at('2026-06-01T03:00:00.000Z'),
    updatedAt: at('2026-06-01T03:00:00.000Z'),
  },
  {
    _id: member(6),
    id_firebase: 'recorded-member-6',
    email: 'member-6@example.invalid',
    market: 'TH',
    mycashback_linked_ids: [account(4)],
    createdAt: at('2026-06-02T03:00:00.000Z'),
    updatedAt: at('2026-06-02T03:00:00.000Z'),
  },
];

export const OFFERS: Row[] = [
  {
    _id: offer(1),
    offer_id: 'OF-1',
    source: 'involve',
    offer_name: 'Recorded Shop One',
    max_cap: 40,
    logo_desktop: 'https://cdn.example.invalid/of-1-desktop.png',
    status: 'active',
  },
  {
    // Same partner id under another source: the source-pinned join skips it.
    _id: offer(2),
    offer_id: 'OF-1',
    source: 'shopee',
    offer_name: 'Recorded Shop One (Shopee)',
    max_cap: 5,
    logo_desktop: 'https://cdn.example.invalid/of-1-shopee.png',
    status: 'active',
  },
  {
    // A cap of 0 means "no offer cap": the fee row's max_cap applies.
    _id: offer(3),
    offer_id: 'OF-3',
    source: 'involve',
    offer_name: 'Recorded Shop Three',
    max_cap: 0,
    logo_circle: 'https://cdn.example.invalid/of-3-circle.png',
    status: 'active',
  },
  {
    // An upsize event: cap 70 from 09:00 on 15 October to the end of
    // 20 October, Bangkok time (no end clock: 23:59:59). The base cap is 10.
    _id: offer(4),
    offer_id: 'OF-4',
    source: 'involve',
    offer_name: 'Recorded Shop Four',
    max_cap: 10,
    upsize_max_cap: 70,
    upsize_start_date: '2026-10-15',
    upsize_start_time: '09:00',
    upsize_end_date: '2026-10-20',
    upsize_end_time: '',
    logo_mobile: 'https://cdn.example.invalid/of-4-mobile.png',
    status: 'active',
  },
];

/** A conversion with what every row carries; `fields` override. */
const purchase = (n: number, fields: Row): Row => ({
  _id: conversion(n),
  conversion_id: `REC-${String(n).padStart(4, '0')}`,
  offer_id: 'OF-1',
  offer_name: 'Recorded Shop One',
  source: 'involve',
  currency: 'THB',
  conversion_status: 'approved',
  datetime_conversion: at(
    `2026-10-${String(n).padStart(2, '0')}T04:00:00.000Z`,
  ),
  ...fields,
});

export const CONVERSIONS: Row[] = [
  // Member 1, by user_id: capped by the offer (after the max-cap cut-off).
  purchase(1, { user_id: member(1), payout: 97.87 }),
  // Stored as 'Paid': the user_id branch matches it whatever the case.
  purchase(2, {
    user_id: member(1),
    conversion_status: 'Paid',
    payout: 24.958,
    // Before the max-cap cut-off: the fee only.
    datetime_conversion: at('2026-05-01T04:00:00.000Z'),
  }),
  // Member 1, by aff_sub1 only, in USD.
  purchase(3, {
    aff_sub1: affSub1(1),
    offer_id: 'OF-3',
    offer_name: 'Recorded Shop Three',
    currency: 'USD',
    payout: 12.345678,
  }),
  // By aff_sub1 as 'Approved': that branch matches the exact word only.
  purchase(4, {
    aff_sub1: affSub1(1),
    conversion_status: 'Approved',
    payout: 0.019,
  }),
  purchase(5, {
    user_id: member(1),
    conversion_status: 'pending',
    payout: 100,
  }),
  purchase(6, {
    user_id: member(1),
    conversion_status: 'rejected',
    affiliate_remarks: 'Order cancelled by customer',
    payout: 2.675,
  }),
  // Held by the risk check: withdrawable until the held-order switch is on.
  purchase(7, {
    user_id: member(1),
    flagged: true,
    flag_reason: 'manual_review',
    payout: 6.369999999999999,
  }),
  // Saved purchase-time terms: 15 % fee, capped at 20.
  purchase(8, {
    user_id: member(1),
    terms_fee_percent: 15,
    terms_max_cap: 20,
    payout: 99.999,
  }),
  // A locked amount, read only while the lock switch is on.
  purchase(9, { user_id: member(1), locked_cashback: 3.5, payout: 40 }),
  // A quest reward: no fee, no cap.
  purchase(10, {
    user_id: member(1),
    offer_id: 'QUEST',
    offer_name: 'reward_conversion_quest',
    quest_synthetic_reward: true,
    source: 'gogocash',
    payout: 0.03,
  }),
  // VND, converted through the FX table.
  purchase(11, {
    user_id: member(1),
    offer_id: 'OF-3',
    offer_name: 'Recorded Shop Three',
    currency: 'VND',
    payout: 74835839.85,
  }),
  // A manual-catalog row with a resolved policy.
  purchase(12, {
    user_id: member(1),
    catalog_offer_source: 'manual',
    catalog_offer_id: 'MAN-1',
    catalog_max_cap: 30,
    catalog_policy_version: 2,
    catalog_currency: 'THB',
    payout: 0.30000000000000004,
  }),
  // Approved by the partner after the paid-only cut-over, not yet paid.
  purchase(13, {
    user_id: member(1),
    partner_approved_at: at('2099-11-05T00:00:00.000Z'),
    datetime_conversion: at('2099-11-04T00:00:00.000Z'),
    payout: 1,
  }),
  // Member 5's purchase: never in member 1's sums.
  purchase(14, { user_id: member(5), payout: 123456789.99 }),
  // Member 3: a manual row with no policy, so the balance refuses.
  purchase(15, {
    user_id: member(3),
    catalog_offer_source: 'manual',
    catalog_offer_id: 'MAN-2',
    payout: 50,
  }),
  // Member 4: a small balance.
  purchase(16, { user_id: member(4), payout: 10 }),
  // Member 1 at the upsize offer (read only while the upsize switch is on).
  // Inside the window, no snapshot: the live upsize cap.
  purchase(17, {
    user_id: member(1),
    offer_id: 'OF-4',
    offer_name: 'Recorded Shop Four',
    payout: 97.87,
  }),
  // One second after the window closes (23:59:59 Bangkok on 20 October).
  purchase(18, {
    user_id: member(1),
    offer_id: 'OF-4',
    offer_name: 'Recorded Shop Four',
    datetime_conversion: at('2026-10-20T17:00:00.000Z'),
    payout: 24.951,
  }),
  // One second before the window opens (09:00 Bangkok on 15 October).
  purchase(19, {
    user_id: member(1),
    offer_id: 'OF-4',
    offer_name: 'Recorded Shop Four',
    datetime_conversion: at('2026-10-15T01:59:59.000Z'),
    payout: 99.999,
  }),
  // Outside the live window, but the purchase saved a matched snapshot.
  purchase(20, {
    user_id: member(1),
    offer_id: 'OF-4',
    offer_name: 'Recorded Shop Four',
    datetime_conversion: at('2026-10-25T04:00:00.000Z'),
    upsize_window_matched: true,
    upsize_max_cap_snapshot: 45,
    payout: 74.958,
  }),
  // Inside the live window, but the saved snapshot says it did not match.
  purchase(21, {
    user_id: member(1),
    offer_id: 'OF-4',
    offer_name: 'Recorded Shop Four',
    datetime_conversion: at('2026-10-16T04:00:00.000Z'),
    upsize_window_matched: false,
    payout: 100,
  }),
];

/** A withdrawal with what every row carries; `fields` override. */
const payout = (n: number, fields: Row): Row => ({
  _id: withdrawal(n),
  user_id: member(1),
  method: 'bank',
  currency: 'THB',
  mycashback_id: [],
  bank_name: 'Krung Example Bank',
  account_name: 'Member One',
  account_number: '0000000001',
  createdAt: at(`2026-10-${String(n).padStart(2, '0')}T06:00:00.000Z`),
  updatedAt: at(`2026-10-${String(n).padStart(2, '0')}T07:00:00.000Z`),
  ...fields,
});

export const WITHDRAWALS: Row[] = [
  payout(1, { status: 'pending', amount_total: 10, amount_net: 9 }),
  payout(2, {
    status: 'awaiting_payout_details',
    amount_total: 5.5,
    amount_net: 5.5,
  }),
  payout(3, {
    status: 'approved',
    amount_total: 20,
    amount_net: 18.5,
    staff_note: 'synthetic staff note, admin only',
  }),
  payout(4, {
    status: 'paid',
    method: 'crypto',
    currency: 'USD',
    address: '0x0000000000000000000000000000000000000001',
    amount_total: 1.234567,
    amount_net: 1.2,
  }),
  payout(5, {
    status: 'completed',
    method: 'crypto',
    currency: 'USDT',
    amount_total: 2,
    amount_net: 2,
  }),
  payout(6, { status: 'rejected', amount_total: 1000, amount_net: 985 }),
  payout(7, {
    status: 'returned',
    amount_total: 300,
    amount_net: 285,
    bank_name: 'Siam Example Bank',
    account_number: '0000000002',
    payout_correction_fields: ['account_number'],
    payout_correction_note: 'The account number did not match',
    return_fixed_at: null,
    payout_correction_expires_at: at('2026-11-30T00:00:00.000Z'),
  }),
  // Stored with spaces and capitals: the exact $in match does not see it.
  payout(8, { status: ' Paid ', amount_total: 7, amount_net: 6.5 }),
  payout(9, { status: 'Pending', amount_total: 3, amount_net: 3 }),
  // MyCashback withdrawals against account 1.
  payout(10, {
    status: 'approved',
    mycashback_id: [account(1)],
    amount_total: 4,
    amount_net: 4,
  }),
  payout(11, {
    status: 'pending',
    mycashback_id: [account(1)],
    mycashback_voided_at: at('2026-10-12T00:00:00.000Z'),
    amount_total: 8.88,
    amount_net: 8.88,
  }),
  // Member 6 drew on account 1: the MyCashback sum has no member filter.
  payout(12, {
    user_id: member(6),
    status: 'paid',
    mycashback_id: [account(1)],
    amount_total: 2,
    amount_net: 2,
    account_name: 'Member Six',
  }),
  // Member 5's withdrawal: member 1's detail read must not return it.
  payout(13, {
    user_id: member(5),
    status: 'pending',
    amount_total: 50,
    amount_net: 49,
    account_name: 'Member Five',
    account_number: '0000000005',
  }),
  // A legacy row with no `mycashback_id`: `{ mycashback_id: [] }` misses it.
  (() => {
    const row = payout(14, {
      status: 'pending',
      amount_total: 8,
      amount_net: 8,
    });
    delete row.mycashback_id;
    return row;
  })(),
];

const ledger = (n: number, fields: Row): Row => ({
  _id: adjustment(n),
  user_id: member(1),
  reason: 'synthetic adjustment',
  createdAt: at(`2026-09-${String(n).padStart(2, '0')}T05:00:00.000Z`),
  updatedAt: at(`2026-09-${String(n).padStart(2, '0')}T05:00:00.000Z`),
  ...fields,
});

export const ADJUSTMENTS: Row[] = [
  ledger(1, { type: 'credit', amount: 25.5, currency: 'THB' }),
  ledger(2, { type: 'debit', amount: 4.25, currency: 'THB' }),
  ledger(3, { type: 'credit', amount: 0.5, currency: 'USD' }),
  ledger(4, { type: 'credit', amount: 3, currency: 'EUR' }),
  // Neither credit nor debit, and a negative amount: both count as 0.
  ledger(5, { type: 'refund', amount: 9, currency: 'THB' }),
  ledger(6, { type: 'credit', amount: -5, currency: 'THB' }),
  // No currency: read as USD.
  ledger(7, { type: 'credit', amount: 0.1234567 }),
  // A partner take-back and a restore on member 1.
  ledger(8, {
    type: 'debit',
    amount: 2.5,
    currency: 'THB',
    partner_reversal: {
      kind: 'take_back',
      brand: 'Recorded Shop One',
      conversion_id: 'REC-0001',
    },
  }),
  ledger(9, {
    type: 'credit',
    amount: 1.25,
    currency: 'THB',
    partner_reversal: {
      kind: 'restore',
      brand: '',
      conversion_id: 'REC-0001',
    },
  }),
  // Member 4: a take-back larger than the balance.
  ledger(10, {
    user_id: member(4),
    type: 'debit',
    amount: 500,
    currency: 'THB',
    partner_reversal: {
      kind: 'take_back',
      brand: 'Recorded Shop One',
      conversion_id: 'REC-0016',
    },
  }),
  // Member 5's credit: never in member 1's sums.
  ledger(11, {
    user_id: member(5),
    type: 'credit',
    amount: 74835839.85,
    currency: 'THB',
  }),
];

const wallet = (n: number, balance: Row[]): Row => ({
  _id: account(n),
  buyerId: `recorded-buyer-${n}`,
  buyerToken: 'synthetic',
  phoneNumber: `080000000${n}`,
  balance,
  createdAt: at('2026-01-10T03:00:00.000Z'),
  updatedAt: at('2026-01-10T03:00:00.000Z'),
});

export const ACCOUNTS: Row[] = [
  // Linked to member 1.
  wallet(1, [
    { amount: 120.5, currency: 'THB' },
    { amount: 3.25, currency: 'USD' },
  ]),
  // Linked to member 1; a blank currency reads as THB.
  wallet(2, [{ amount: 10, currency: '' }]),
  // Nobody links it.
  wallet(3, [{ amount: 999, currency: 'THB' }]),
  // Linked to member 6.
  wallet(4, [{ amount: 77, currency: 'THB' }]),
  // Linked to member 5.
  wallet(5, [{ amount: 55, currency: 'USD' }]),
];

export const METHODS: Row[] = [
  {
    _id: method(1),
    user_id: member(1),
    account_no: '0000000001',
    account_name: 'Member One',
    bank_name: 'Krung Example Bank',
    bank_code: '000',
    is_default: false,
    createdAt: at('2026-08-01T03:00:00.000Z'),
    updatedAt: at('2026-08-01T03:00:00.000Z'),
  },
  {
    _id: method(2),
    user_id: member(1),
    account_no: '0000000002',
    account_name: 'Member One',
    bank_name: 'Siam Example Bank',
    bank_code: '001',
    is_default: true,
    needs_update_at: at('2026-10-08T00:00:00.000Z'),
    needs_update_reason: 'transfer_returned',
    createdAt: at('2026-07-01T03:00:00.000Z'),
    updatedAt: at('2026-07-01T03:00:00.000Z'),
  },
  {
    _id: method(3),
    user_id: member(5),
    account_no: '0000000005',
    account_name: 'Member Five',
    bank_name: 'Krung Example Bank',
    bank_code: '000',
    is_default: true,
    createdAt: at('2026-08-02T03:00:00.000Z'),
    updatedAt: at('2026-08-02T03:00:00.000Z'),
  },
];
