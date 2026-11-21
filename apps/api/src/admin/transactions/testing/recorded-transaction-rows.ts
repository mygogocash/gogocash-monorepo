import {
  fixedId,
  type Row,
} from '../../money-operations/testing/recording-effects';

/**
 * The rows of `transactions.recorded.mongo.spec.ts` (#6405 Part 1).
 * Test-only: no production file imports this.
 *
 * Everything is synthetic: a shop is "Synthetic Shop ...", a phone is a
 * plainly counted one (`0800000007`), an id is `fixedId(group, n)`. Every
 * amount is an input of `packages/contracts/src/money-vectors.json`.
 *
 * The step clock is 12:00 on 15/11/2099 in Bangkok, so the three windows the
 * list reads start at 00:00 Bangkok on 9/11 (7 days), 17/10 (30 days) and
 * 18/8 (90 days). Each window has a row on its first instant and one a
 * millisecond before it.
 */
export const conversion = (n: number) => fixedId(0x10, n);
export const withdrawal = (n: number) => fixedId(0x11, n);
export const member = (n: number) => fixedId(0x12, n);
const account = (n: number) => fixedId(0x13, n);

const WINDOW_7D = new Date('2099-11-08T17:00:00.000Z');
const WINDOW_30D = new Date('2099-10-16T17:00:00.000Z');
const WINDOW_90D = new Date('2099-08-17T17:00:00.000Z');
const before = (at: Date) => new Date(at.getTime() - 1);
const on = (iso: string) => new Date(`2099-${iso}:00.000Z`);

function bought(n: number, at: Date | undefined, extra: Row = {}): Row {
  const row: Row = {
    _id: conversion(n),
    conversion_id: 6405100 + n,
    source: 'involve',
    offer_id: 500 + n,
    offer_name: `Synthetic Shop ${n}`,
    payout: 97.87,
    currency: 'THB',
    conversion_status: 'approved',
    datetime_conversion: at,
    market: 'TH',
    createdAt: at,
    updatedAt: at,
    ...extra,
  };
  for (const key of Object.keys(row)) {
    if (row[key] === undefined) delete row[key];
  }
  return row;
}

/**
 * The conversions. A row differs from the one a step wants in one clause
 * (the PR's decoy table): its status, its market, its date, its flag, or
 * how its `aff_sub1` names (or does not name) a person.
 */
export const CONVERSIONS: Row[] = [
  // A member's row, named by `user_id` and by the stored sub.
  bought(1, on('11-14T03:00'), {
    user_id: member(1),
    aff_sub1: `user_id:${member(1).toHexString()}`,
  }),
  // Stored `paid`: listed, exported and filtered as approved.
  bought(2, on('11-13T03:00'), {
    user_id: member(1),
    aff_sub1: `user_id:${member(1).toHexString()}`,
    conversion_status: 'paid',
    payout: 24.958,
  }),
  // An odd spelling of paid, no market, and a guest's sub.
  bought(3, on('11-12T03:00'), {
    conversion_status: '  PAID  ',
    payout: 0.03,
    market: undefined,
    aff_sub1: 'guest-click-0003',
  }),
  // Another market and another currency.
  bought(4, on('11-11T03:00'), {
    user_id: member(4),
    conversion_status: 'pending',
    market: 'VN',
    currency: 'VND',
    payout: 100,
  }),
  // Rejected, and held by the system.
  bought(5, on('11-10T03:00'), {
    conversion_status: 'rejected',
    flagged: true,
    flag_reason: 'amount_out_of_range',
    flag_source: 'system',
    payout: 74835839.85,
  }),
  // Flagged by an admin, with the note of that flag.
  bought(6, on('11-09T12:00'), {
    conversion_status: 'quarantined',
    flagged: true,
    flag_source: 'admin',
    admin_flag_reason: 'Synthetic note of an admin flag',
    admin_flag_reason_flagged: true,
    payout: 2.675,
  }),
  // A MyCashback buyer: the sub is the buyer's phone, the account is linked.
  bought(7, on('11-08T18:00'), {
    aff_sub1: 'tmn.0800000007',
    payout: 0.019,
  }),
  // A buyer's row a claim gave a member; the sub has a space and capitals.
  bought(8, on('11-07T03:00'), {
    aff_sub1: ' TMN.0800000008',
    user_id: member(3),
    payout: 99.999,
  }),
  // A buyer's row whose sub names no stored account.
  bought(9, on('10-20T03:00'), { aff_sub1: 'tmn.0800000009' }),
  // A legacy row: the member's bare id, between spaces, and no `user_id`. It
  // is on the first instant of the 30-day window.
  bought(10, WINDOW_30D, {
    aff_sub1: `  ${member(1).toHexString()}  `,
  }),
  // A millisecond before the 30-day window.
  bought(11, before(WINDOW_30D)),
  // The first instant of the 90-day window, and a millisecond before it.
  bought(12, WINDOW_90D),
  bought(13, before(WINDOW_90D)),
  // The first instant of the 7-day window, and a millisecond before it by
  // its order date, though it was stored inside the window: the window
  // reads the order date.
  bought(14, WINDOW_7D),
  bought(15, before(WINDOW_7D), {
    createdAt: WINDOW_7D,
    updatedAt: WINDOW_7D,
  }),
  // A flag stored before the source was kept: a machine reason reads as
  // the system's, none reads as an admin's.
  bought(16, on('10-05T03:00'), {
    flagged: true,
    flag_reason: 'unmatched_attribution',
  }),
  bought(17, on('10-04T03:00'), { flagged: true }),
  // A source no writer sets reads as the system's.
  bought(18, on('10-03T03:00'), { flagged: true, flag_source: 'robot' }),
  // A Remove flag note on a row the flag has moved past is not the row's.
  bought(19, on('10-02T03:00'), {
    flagged: true,
    flag_source: 'system',
    flag_reason: 'predates_mint',
    admin_flag_reason: 'Synthetic note of a removed flag',
    admin_flag_reason_flagged: false,
  }),
  // A note with no marker, on a row the system stamped since.
  bought(20, on('10-01T03:00'), {
    flagged: false,
    flag_source: 'system',
    admin_flag_reason: 'Synthetic note with no marker',
  }),
  // A blank note, and a shop name with a character a pattern would read.
  bought(21, on('09-30T03:00'), {
    offer_name: 'Synthetic Shop (21)',
    admin_flag_reason: '   ',
  }),
  // A buyer's row whose account is stored in capitals.
  bought(22, on('09-29T03:00'), { aff_sub1: 'TMN.0800000022' }),
  // Part of a member's id in the sub: never found by part of it.
  bought(23, on('09-28T03:00'), {
    aff_sub1: `user_id:${member(5).toHexString()}`,
    user_id: member(5),
  }),
  // A legacy row whose sub holds member 11's id in capitals (the id ends in
  // the letter b), and no `user_id`: only a search that ignores case finds it.
  bought(24, on('09-27T03:00'), {
    aff_sub1: member(11).toHexString().toUpperCase(),
  }),
];

function paidOut(n: number, at: Date, extra: Row = {}): Row {
  const row: Row = {
    _id: withdrawal(n),
    user_id: member(1),
    amount_total: 100,
    currency: 'THB',
    status: 'pending',
    market: 'TH',
    createdAt: at,
    updatedAt: at,
    ...extra,
  };
  for (const key of Object.keys(row)) {
    if (row[key] === undefined) delete row[key];
  }
  return row;
}

export const WITHDRAWALS: Row[] = [
  // The newest row of both lists, with a bank account.
  paidOut(1, on('11-14T06:00'), {
    account_name: 'Synthetic Account One',
    account_number: '0000000001',
    bank_name: 'Synthetic Bank North',
  }),
  // Paid to a wallet address.
  paidOut(2, on('11-12T12:00'), {
    status: 'paid',
    amount_total: 24.951,
    address: '0xSYNTHETIC0000000000000000000000000000002',
  }),
  // Another market, another member, no currency stored.
  paidOut(3, on('11-10T12:00'), {
    user_id: member(4),
    status: 'approved',
    market: 'VN',
    currency: undefined,
    account_name: 'Synthetic Account Three',
  }),
  // Ended by the system: the export prints "Expired".
  paidOut(4, on('11-09T00:00'), {
    status: 'rejected',
    rejection_code: 'payout_details_expired',
    amount_total: 6.369999999999999,
  }),
  // No market and no payout account, on the first instant of 7 days.
  paidOut(5, WINDOW_7D, {
    status: 'awaiting_payout_details',
    market: undefined,
    user_id: member(2),
  }),
  // Held by the system.
  paidOut(6, on('10-30T03:00'), {
    flagged: true,
    flag_reason: 'chain_record',
    flag_source: 'system',
    bank_name: 'Synthetic Bank South',
  }),
  // Returned, with the account a correction replaced.
  paidOut(7, on('10-10T03:00'), {
    status: 'returned',
    user_id: member(3),
    payout_correction_previous_account_name: 'Synthetic Old Name',
  }),
  // Found by its bank alone: the account name is blank.
  paidOut(8, on('10-09T03:00'), {
    account_name: '   ',
    bank_name: 'Synthetic Bank Eight',
    user_id: member(5),
  }),
  // Flagged by an admin.
  paidOut(9, on('10-08T03:00'), {
    flagged: true,
    flag_source: 'admin',
    admin_flag_reason: 'Synthetic note on a withdrawal',
    admin_flag_reason_flagged: true,
    user_id: member(3),
  }),
  // The member's id stored as text: the id search does not find it.
  paidOut(10, on('10-07T03:00'), {
    user_id: member(1).toHexString(),
    status: 'paid',
  }),
  // A rejection with another code keeps its status word in the export.
  paidOut(11, on('10-06T03:00'), {
    status: 'rejected',
    rejection_code: 'other_code',
    user_id: member(3),
  }),
  // The first instant of the 30-day window, and a millisecond before it.
  paidOut(12, WINDOW_30D, { user_id: member(3) }),
  paidOut(13, before(WINDOW_30D), { user_id: member(3) }),
  // The first instant of the 90-day window, and a millisecond before it.
  paidOut(14, WINDOW_90D, { user_id: member(3) }),
  paidOut(15, before(WINDOW_90D), { user_id: member(3) }),
  // A millisecond before the 7-day window, and updated inside it: the
  // window reads the request date.
  paidOut(16, before(WINDOW_7D), {
    user_id: member(3),
    updatedAt: WINDOW_7D,
  }),
];

/** MyCashback accounts: `buyerId` is the phone sub a buyer's row carries. */
export const ACCOUNTS: Row[] = [
  { _id: account(1), buyerId: 'tmn.0800000007', phoneNumber: '0800000007' },
  { _id: account(2), buyerId: 'tmn.0800000008', phoneNumber: '0800000008' },
  // Stored in capitals: found as stored, not in lower case.
  { _id: account(3), buyerId: 'TMN.0800000022', phoneNumber: '0800000022' },
  // Another buyer's.
  { _id: account(9), buyerId: 'tmn.0800000099', phoneNumber: '0800000099' },
];

function person(n: number, extra: Row = {}): Row {
  return {
    _id: member(n),
    username: `Synthetic Member ${n}`,
    id_firebase: `synthetic-firebase-uid-tx-${n}`,
    market: 'TH',
    ...extra,
  };
}

export const USERS: Row[] = [
  person(1),
  // Linked account 1: the buyer of conversion 7 is this member too.
  person(2, { mycashback_linked_ids: [account(1)] }),
  person(3),
  person(4, { market: 'VN' }),
  person(5),
  // Linked account 3 (stored in capitals).
  person(6, { mycashback_linked_ids: [account(3)] }),
  // Linked another buyer's account, and a released link (an empty list).
  person(7, { mycashback_linked_ids: [account(9)] }),
  person(8, { mycashback_linked_ids: [] }),
];
