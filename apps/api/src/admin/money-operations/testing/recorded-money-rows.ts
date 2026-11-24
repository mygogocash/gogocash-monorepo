import { fixedId, type Row } from './recording-effects';

/**
 * The rows of `admin-money-operations.recorded.mongo.spec.ts` (#6405 Part 1):
 * the held conversions, the unclaimed orders and their claims, and the
 * MyCashback accounts with the members and withdrawals around them.
 * Test-only: no production file imports this.
 *
 * Everything is synthetic: a shop is "Synthetic Shop ...", an address ends
 * `.invalid`, a phone is a plainly counted one (`0800000101`), an order
 * number is `64050000000000NN`, an id is `fixedId(group, n)` with a group from
 * 0x20 to 0x2f. Every amount is an input of
 * `packages/contracts/src/money-vectors.json`.
 */
export const conversion = (n: number) => fixedId(0x20, n);
export const person = (n: number) => fixedId(0x21, n);
export const link = (n: number) => fixedId(0x22, n);
const offer = (n: number) => fixedId(0x23, n);
export const account = (n: number) => fixedId(0x24, n);
const payout = (n: number) => fixedId(0x25, n);
export const claim = (n: number) => fixedId(0x26, n);
const brand = (n: number) => fixedId(0x29, n);

export const p = (n: number) => person(n).toHexString();
export const a = (n: number) => account(n).toHexString();

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
export const at = (iso: string) => new Date(`2099-${iso}:00.000Z`);

function clean(row: Row): Row {
  for (const key of Object.keys(row)) {
    if (row[key] === undefined) delete row[key];
  }
  return row;
}

/** When held row `n` reached us: an hour apart, so the list has one order. */
const ingestedAt = (n: number) =>
  new Date(at('11-01T03:00').getTime() + n * HOUR_MS);

/** The conversion id of held row `n`, as the routes take it. */
export const heldId = (n: number) => String(9000 + n);

export function heldRow(n: number, extra: Row = {}): Row {
  return clean({
    _id: conversion(n),
    conversion_id: 9000 + n,
    source: 'involve',
    offer_id: 301,
    offer_name: 'Synthetic Shop 301',
    merchant_id: 77,
    payout: 97.87,
    sale_amount: 1000,
    currency: 'THB',
    market: 'TH',
    conversion_status: 'quarantined',
    flag_reason: 'unmatched_attribution',
    // Ordered an hour before it reached us.
    datetime_conversion: new Date(ingestedAt(n).getTime() - HOUR_MS),
    createdAt: ingestedAt(n),
    updatedAt: ingestedAt(n),
    raw: { original_conversion_status: 'approved' },
    ...extra,
  });
}

/**
 * The held conversions. Rows 1 to 16 are held for a reason the reviewed
 * release takes, in the order the list shows them; 17 to 19 differ from them
 * in one clause of the list's filter (the PR's decoy table).
 */
const HELD: Row[] = [
  // Names its member by `user_id`; the member has a link to the same shop.
  // It reached us two hours BEFORE its order time, so the click window ends
  // at the ingest, not at the order.
  heldRow(1, {
    user_id: person(1),
    datetime_conversion: new Date(ingestedAt(1).getTime() + 2 * HOUR_MS),
  }),
  // Names its member by the sub alone; a postback-trust hold whose partner
  // status was pending.
  heldRow(2, {
    aff_sub1: `user_id:${p(2)}`,
    flag_reason: 'predates_mint',
    payout: 24.958,
    raw: { original_conversion_status: 'pending' },
  }),
  // Still waiting for an FX rate, in another currency.
  heldRow(3, {
    user_id: person(3),
    flag_reason: 'unconfirmed_first_approval',
    ingest_fx_pending: true,
    payout: 12.345678,
    currency: 'USD',
  }),
  // The status the partner sent was not kept.
  heldRow(4, { user_id: person(4), raw: {} }),
  // Names no member, and the partner had rejected it.
  heldRow(5, { raw: { original_conversion_status: 'rejected' } }),
  // Released already: the receipt the release path writes.
  heldRow(6, {
    hold_release: {
      at: at('11-02T03:00'),
      by: 'reviewer@example.invalid',
      reason: 'unmatched_attribution',
    },
  }),
  // A reviewed release was refused before.
  heldRow(7, {
    raw: {
      original_conversion_status: 'approved',
      release_refused_reason: 'original_status_not_releasable',
    },
  }),
  // An amount the ingest's own guard holds (over 10,000,000).
  heldRow(8, { payout: 74835839.85 }),
  // Kept, with the Keep record.
  heldRow(9, {
    user_id: person(1),
    hold_keep: {
      at: at('11-03T03:00'),
      by: 'keeper@example.invalid',
      note: 'Synthetic note of the first keep',
    },
  }),
  // Kept, and its note changed once.
  heldRow(10, {
    hold_keep: {
      at: at('11-03T03:00'),
      by: 'keeper@example.invalid',
      note: 'Synthetic note of the first keep',
      note_change: {
        note: 'Synthetic note after a change',
        by: 'second-keeper@example.invalid',
        at: at('11-04T03:00'),
      },
      version: 1,
    },
  }),
  // Kept before the Keep record existed: only the stamp in `raw`.
  heldRow(11, {
    raw: {
      original_conversion_status: 'approved',
      hold_kept_at: '2099-11-03T03:00:00.000Z',
      hold_kept_by: 'keeper@example.invalid',
      hold_kept_note: 'Synthetic note of a keep before the record',
    },
  }),
  // Another network, for the same member.
  heldRow(12, {
    user_id: person(1),
    source: 'optimise',
    offer_id: 305,
    offer_name: 'Synthetic Shop 305',
    merchant_id: 88,
  }),
  // A receipt that cannot be read still closes the hold.
  heldRow(13, { hold_release: 'yes' }),
  // The member's id stored as text.
  heldRow(14, { user_id: p(4) }),
  // A member whose username is blank.
  heldRow(15, { user_id: person(5) }),
  // Nothing but the hold: no member, shop, amount, currency, market or date.
  clean({
    _id: conversion(16),
    conversion_id: 9016,
    conversion_status: 'quarantined',
    flag_reason: 'unmatched_attribution',
    createdAt: ingestedAt(16),
    updatedAt: ingestedAt(16),
  }),
  // Held for the reason the Unclaimed list reads, not one the release takes.
  heldRow(17, { flag_reason: 'unattributed_manual_link' }),
  // The same reason, and no longer held.
  heldRow(18, { conversion_status: 'approved', user_id: person(1) }),
  // Held for a reason the reviewed release does not take.
  heldRow(19, { flag_reason: 'amount_out_of_range' }),
];

function member(n: number, extra: Row = {}): Row {
  return clean({
    _id: person(n),
    id_firebase: `synthetic-firebase-uid-money-${n}`,
    market: 'TH',
    createdAt: new Date(Date.UTC(2099, 2, n, 5)),
    ...extra,
  });
}

/** The members the held rows name. Member 3 has no account row at all. */
const USERS: Row[] = [
  member(1, { username: 'Synthetic Held One' }),
  member(2, { username: 'Synthetic Held Two' }),
  member(4, { username: 'Synthetic Held Four' }),
  member(5, { username: '   ' }),
];

/** The click window of held row 1: the 30 days up to its ingest. */
const WINDOW_END = ingestedAt(1);
const WINDOW_START = new Date(WINDOW_END.getTime() - 30 * DAY_MS);

export const LINKS: Row[] = [
  // Member 1, the held row's own shop: a click on each edge of the window,
  // one a millisecond outside each edge, one in the middle, and one an hour
  // after held row 1 reached us (before its stated order time).
  {
    _id: link(1),
    user_id: person(1),
    offer_id: 301,
    click_date: [
      WINDOW_START,
      new Date(WINDOW_START.getTime() - 1),
      WINDOW_END,
      new Date(WINDOW_END.getTime() + 1),
      // After the row reached us, before its stated order time.
      new Date(WINDOW_END.getTime() + HOUR_MS),
      at('10-20T03:00'),
    ],
    createdAt: at('09-01T03:00'),
  },
  // Member 1 again, found by `owner_id` and the text form of the id: a shop
  // of the same brand, with no click list (the link's own date counts).
  {
    _id: link(2),
    owner_id: p(1),
    offer_id: 302,
    createdAt: at('10-25T03:00'),
  },
  // Member 2: only a shop of the same brand.
  {
    _id: link(3),
    user_id: person(2),
    offer_id: 302,
    createdAt: at('10-01T03:00'),
  },
  // Member 3: only a shop of another brand.
  {
    _id: link(4),
    user_id: person(3),
    offer_id: 303,
    createdAt: at('10-01T03:00'),
  },
  // Another member's link to the held shop.
  {
    _id: link(5),
    user_id: person(9),
    offer_id: 301,
    createdAt: at('10-01T03:00'),
  },
  // Member 5: the held shop.
  {
    _id: link(6),
    user_id: person(5),
    offer_id: 301,
    createdAt: at('10-30T03:00'),
  },
  // Member 1: the shop of the other network.
  {
    _id: link(7),
    user_id: person(1),
    offer_id: 305,
    createdAt: at('10-30T03:00'),
  },
];

export const OFFERS: Row[] = [
  { _id: offer(1), offer_id: 301, source: 'involve', brand_id: brand(1) },
  { _id: offer(2), offer_id: 302, source: 'involve', brand_id: brand(1) },
  { _id: offer(3), offer_id: 303, source: 'involve', brand_id: brand(2) },
  { _id: offer(4), offer_id: 304, source: 'involve' },
  { _id: offer(5), offer_id: 305, source: 'optimise', brand_id: brand(3) },
];

/** The key of member `n`'s click-proof read of a shop (Involve 301, merchant 77). */
export const shopKey = (
  n: number,
  offerId = 301,
  source = 'involve',
  merchant = 77,
) => `${p(n)}|${offerId}|${source}|${merchant}`;

/** The conversion id of unclaimed row `n`. */
export const unclaimedId = (n: number) => String(9100 + n);
export const orderNumber = (n: number) =>
  `64050000000000${String(n).padStart(2, '0')}`;

function unclaimedRow(n: number, extra: Row = {}): Row {
  return clean({
    _id: conversion(100 + n),
    conversion_id: 9100 + n,
    source: 'involve',
    offer_id: 301,
    offer_name: 'Synthetic Shop 301',
    merchant_id: 77,
    payout: 97.87,
    sale_amount: 1000,
    currency: 'THB',
    market: 'TH',
    conversion_status: 'quarantined',
    flag_reason: 'unattributed_manual_link',
    datetime_conversion: new Date(ingestedAt(100 + n).getTime() - HOUR_MS),
    createdAt: ingestedAt(100 + n),
    updatedAt: ingestedAt(100 + n),
    raw: { original_conversion_status: 'approved' },
    adv_sub1: orderNumber(n),
    ...extra,
  });
}

/** The held untagged orders no member can see, oldest first. */
const UNCLAIMED: Row[] = [
  // One member claimed it, twice: once in the legacy field.
  unclaimedRow(1),
  // Two order numbers, claimed by two members.
  unclaimedRow(2, { adv_sub1: `${orderNumber(2)}|${orderNumber(3)}` }),
  // No order number.
  unclaimedRow(3, { adv_sub1: undefined }),
  // Another network.
  unclaimedRow(4, { source: 'optimise' }),
  // The partner rejected it.
  unclaimedRow(5, { raw: { original_conversion_status: 'rejected' } }),
  // The partner's status was not kept.
  unclaimedRow(6, { raw: {} }),
  // Still waiting for an FX rate.
  unclaimedRow(7, {
    ingest_fx_pending: true,
    payout: 12.345678,
    currency: 'USD',
  }),
  // A legacy row with no source; its claims are a rejected one, a guest's and
  // one whose status is stored as ' Rejected '.
  unclaimedRow(8, { source: undefined }),
  // An amount that is not a plain decimal.
  unclaimedRow(9, { payout: '12,50', sale_amount: 'n/a' }),
  // Two rows that reached us at the same moment: the id decides.
  unclaimedRow(11, { createdAt: ingestedAt(110), adv_sub1: undefined }),
  unclaimedRow(10, { createdAt: ingestedAt(110), adv_sub1: undefined }),
  // An order number no member claimed.
  unclaimedRow(12, { adv_sub1: orderNumber(12) }),
  // Held for this reason once, and released since.
  unclaimedRow(13, { conversion_status: 'approved' }),
  // Nothing but the hold: no id, network, shop, amount, market or dates.
  clean({
    _id: conversion(114),
    conversion_status: 'quarantined',
    flag_reason: 'unattributed_manual_link',
  }),
];

function claimRow(n: number, userId: unknown, extra: Row = {}): Row {
  return clean({
    _id: claim(n),
    user_id: userId,
    order_id: orderNumber(1),
    status: 'pending',
    offer_snapshot: { name: 'Synthetic Shop 301', provider_offer_id: 301 },
    createdAt: new Date(at('11-10T03:00').getTime() + n * HOUR_MS),
    updatedAt: new Date(at('11-10T03:00').getTime() + n * HOUR_MS),
    ...extra,
  });
}

/** The missing-order claims: members 6 and 7 file them. */
export const CLAIMS: Row[] = [
  claimRow(1, p(6)),
  claimRow(2, p(6), { order_id: orderNumber(2), status: 'under_review' }),
  claimRow(3, p(7), { order_id: orderNumber(3), status: 'approved' }),
  // Rejected: the read leaves it out.
  claimRow(4, p(7), { order_id: orderNumber(8), status: 'rejected' }),
  // A legacy claim: the number is in `orderId`, and it was filed first.
  claimRow(5, p(6), {
    order_id: '  ',
    orderId: orderNumber(1),
    createdAt: at('11-09T03:00'),
    offer_snapshot: undefined,
  }),
  // Not a member id.
  claimRow(6, 'guest', { order_id: orderNumber(8) }),
  // A status no writer sets: the read keeps it, and it counts as pending.
  claimRow(7, p(7), { order_id: orderNumber(8), status: ' Rejected ' }),
  // No order number at all.
  claimRow(8, p(7), { order_id: undefined }),
  // No member at all.
  claimRow(9, undefined, { order_id: orderNumber(1) }),
  // Member 6 again, filed at the same moment as claim 1, with a blank
  // programme name and a provider id that is not a number.
  claimRow(10, p(6), {
    createdAt: new Date(at('11-10T03:00').getTime() + HOUR_MS),
    offer_snapshot: { name: '  ', provider_offer_id: 'n/a' },
  }),
  // Member 6 again, with a filing date that cannot be read.
  claimRow(11, p(6), { createdAt: 'not-a-date' }),
];

function wallet(n: number, extra: Row = {}): Row {
  return clean({
    _id: account(n),
    buyerId: `tmn.08000001${String(n).padStart(2, '0')}`,
    phoneNumber: `08000001${String(n).padStart(2, '0')}`,
    email: `buyer.${n}@example.invalid`,
    balance: [{ amount: 97.87, currency: 'THB' }],
    ...extra,
  });
}

/** MyCashback accounts: 1, 6 and 7 are funded and nobody holds a link. */
export const ACCOUNTS: Row[] = [
  // Two THB entries, one of another currency.
  wallet(1, {
    balance: [
      { amount: 97.87, currency: 'THB' },
      { amount: 24.958, currency: 'thb ' },
      { amount: 12.345678, currency: 'USD' },
    ],
  }),
  // Funded, and member 12 holds the link.
  wallet(2),
  // No balance entry.
  wallet(3, { balance: [] }),
  // Money in another currency only.
  wallet(4, { balance: [{ amount: 12.345678, currency: 'USD' }] }),
  // A negative total.
  wallet(5, { balance: [{ amount: -24.958, currency: 'THB' }] }),
  // A phone in + form, an email in mixed case, an entry with no currency
  // (read as THB) and one whose amount is not a number (skipped).
  wallet(6, {
    phoneNumber: '+66800000106',
    email: 'Buyer.Six@Example.invalid',
    balance: [{ amount: 0.03 }, { amount: 'n/a', currency: 'THB' }],
  }),
  // No phone and no email.
  wallet(7, {
    phoneNumber: undefined,
    email: undefined,
    balance: [{ amount: 100, currency: 'THB' }],
  }),
  // A zero total.
  wallet(8, { balance: [{ amount: 0, currency: 'THB' }] }),
  // No buyer id; entries that are not objects are skipped.
  wallet(10, {
    buyerId: undefined,
    balance: [null, 7, { amount: 2.675, currency: 'THB' }],
  }),
  // A balance that is not a list.
  wallet(11, { balance: 'n/a' }),
];

/** Who can be given an account, and who already has a say in one. */
const CLAIMANTS: Row[] = [
  // Matches account 1 by its mobile.
  member(11, { mobile: '0800000101', email: 'eleven@example.invalid' }),
  // Holds the link to account 2.
  member(12, { mycashback_linked_ids: [account(2)] }),
  // Matches account 1 by the verified number, in + form.
  member(13, { verified_phone_e164: '+66800000101' }),
  // Matches account 1 by its email, in another case; disabled.
  member(14, { email: 'BUYER.1@example.invalid', disabled: true }),
  // Matches nothing; settled withdrawals name them against account 7.
  member(15),
  // Erased; a settled withdrawal names them against account 6.
  member(16, { anonymized_at: at('10-20T00:00') }),
  // Asked to be deleted.
  member(17, { deletion_requested_at: at('11-01T00:00') }),
  // Holds a link to another account.
  member(18, { mycashback_linked_ids: [account(9)] }),
  // Matches nothing and holds nothing: the clean pick.
  member(19),
  // Holds an empty link list.
  member(20, { mycashback_linked_ids: [] }),
  // Their emails hold account 1's email with more text before or after it,
  // so only a match of the whole email leaves them out.
  member(21, { email: 're.buyer.1@example.invalid' }),
  member(22, { email: 'buyer.1@example.invalidated.invalid' }),
];

function withdrawRow(n: number, extra: Row): Row {
  return clean({
    _id: payout(n),
    user_id: person(15),
    status: 'paid',
    amount_net: 24.951,
    currency: 'THB',
    mycashback_id: [account(7)],
    createdAt: at('10-10T03:00'),
    ...extra,
  });
}

/** Withdrawals that drew a MyCashback balance. */
export const WITHDRAWALS: Row[] = [
  // Account 7, member 15, with the account id stored both ways.
  withdrawRow(1, {}),
  withdrawRow(2, { amount_net: 0.019, mycashback_id: [a(7)] }),
  // Not settled.
  withdrawRow(3, { status: 'rejected', user_id: person(19) }),
  // Another account's.
  withdrawRow(4, { mycashback_id: [account(2)], user_id: person(12) }),
  // Account 6, settled to the erased member 16.
  withdrawRow(5, { mycashback_id: [account(6)], user_id: person(16) }),
];

export const CONVERSIONS: Row[] = [...HELD, ...UNCLAIMED];
export const PEOPLE: Row[] = [...USERS, ...CLAIMANTS];
