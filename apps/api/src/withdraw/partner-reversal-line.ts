import { createHash } from 'node:crypto';
import { Types, type ClientSession, type Model } from 'mongoose';

import type { PartnerReversalLine } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import {
  isConfirmedConversion,
  resolvePaidOnlyWithdrawFrom,
} from 'src/common/confirmed-conversion';
import {
  classifyRejectionReason,
  isConversionRejectionReasonType,
  type ConversionRejectionReasonType,
} from 'src/common/conversion-rejection-reason';
import {
  canonicalConversionStatus,
  isRejectedConversionStatus,
} from 'src/common/conversion-status';
import { hasOpenPartnerReversal } from 'src/common/partner-reversal';
import { resolveCustomerOfferName } from 'src/offer/offer-display-name';
import {
  friendNetCashbackFrom,
  type FeeSingleton,
} from 'src/point/referral-bonus-hook';
import {
  rawMergeLinkLoader,
  resolveMergedUserId,
} from 'src/user/merged-account';
import type { User } from 'src/user/schemas/user.schema';

import {
  conversionConfiguredMaxCap,
  isManualCatalogConversion,
  loadOfferMaxCapIndex,
  type ConversionCapIdentity,
  type OfferMaxCapReader,
} from './conversion-offer-identity.util';
import { resolveConversionUserId } from './conversion-user-id.util';
import { cutMoney2 } from './cut-money';
import { storedRowFilter } from './purchase-terms-snapshot';
import { isSyntheticPayoutConversion } from './synthetic-payout-conversion';
import {
  purchaseTermsFieldsOf,
  type PurchaseTermsFields,
} from './withdraw-conversion-cap';

/**
 * #3107 D3-B (founder decision D3: "B as recommended in #3783"): a partner
 * reversal after Confirmed becomes its own line on the member's next cashback
 * ("<Brand> notice: <reason>"), and the order keeps its status. Statuses only
 * move forward, nothing already stored is re-priced, and the member is never
 * asked for cash back: the line is a `walletadjustments` debit, which the
 * withdraw gate and the wallet summary already apply (`signedWalletAdjustment`),
 * and the withdrawable never goes below 0, so the next cashback covers it.
 *
 * Confirmed is the #3107 rule (`isConfirmedConversion`), and an order with an
 * open take-back stays Confirmed, so the cut-over set after the line was written
 * cannot take its cashback twice. The amount is the
 * order's member cashback as the payment engine works it out
 * (`friendNetCashbackFrom`, which pays a #3106 locked amount first), cut to 2
 * decimals. When the authoritative pull reads the order as approved or paid
 * again, one credit for the same amount restores it.
 *
 * Kill switch `PARTNER_REVERSAL_LINE_ENABLED`: only the literal `1` turns it on.
 * Off, no take-back or restore is written; a reversal for an order whose
 * take-back is still open is still refused, so a cashback is never taken twice.
 *
 * A line is written before its marker (the take-back), or before the marker is
 * cleared (the restore). When a crash or a failed write splits the pair, the
 * order's next judged notice finishes it from the idempotency-keyed line
 * (`finishSplitPair`), whatever the switch or the cut-over says by then.
 *
 * A notice is judged only against its own order (`isNoticeOrder`): for Involve
 * the stored row is read by `conversion_id` alone, and a row stored before
 * #3110 keeps another network's id, so a row of another network, or of another
 * member than the one the notice names, is left to the status move.
 *
 * #6358 Part 2 A2: a caller may pass a `session`. Every read and write that
 * decides the line or its marker then runs in that session's transaction, so
 * they commit or abort with it. Without one, every call is exactly as before.
 */

type Doc = Record<string, unknown>;

/** The last argument of a read or write that runs it in the caller's transaction. */
type InSession = { session: ClientSession };

/** The conversion reads and the marker write; a Mongoose model fits. */
type ReversalConversionStore = {
  findOne: (
    filter: Doc,
    projection?: null,
    options?: InSession,
  ) => { lean: () => PromiseLike<unknown> };
  updateOne: (
    filter: Doc,
    update: Doc,
    options?: InSession,
  ) => PromiseLike<unknown>;
};

/**
 * The `walletadjustments` reads and writes; a Mongoose model fits. With a
 * session a line is created as `create([doc], { session })`: Mongoose reads
 * options only after an array.
 */
export type ReversalLineStore = {
  findOne: (
    filter: Doc,
    projection?: null,
    options?: InSession,
  ) => { lean: () => PromiseLike<unknown> };
  create: (doc: Doc | Doc[], options?: InSession) => PromiseLike<unknown>;
};

/** The Fee Structure singleton read; a Mongoose FeeRate model fits. */
type ReversalFeeReader = {
  findOne: (
    filter?: Doc,
    projection?: null,
    options?: InSession,
  ) => { lean: () => PromiseLike<unknown> };
};

/** The offers read `loadOfferMaxCapIndex` makes; a Mongoose Offer model fits. */
type ReversalOfferReader = {
  find: (
    filter: Doc,
    projection: Record<string, 1>,
    options?: InSession,
  ) => { lean: () => PromiseLike<unknown[]> };
};

type PartnerReversalDeps = {
  conversionModel: ReversalConversionStore;
  offerModel: ReversalOfferReader;
  feeRateModel: ReversalFeeReader | null;
  walletAdjustmentModel: ReversalLineStore | null;
  /**
   * #5862 X2: the member collection, read only to follow a merge pointer
   * from the order's owner (`lineOwnerOf`). Absent: every line goes to the
   * owner as stored, as before.
   */
  userModel?: Pick<Model<User>, 'findById'> | null;
  env?: NodeJS.Dict<string>;
  now?: () => Date;
  /**
   * #6358 Part 2 A2: the caller's transaction. Present, every read and write
   * below runs in it and a duplicate line key escapes to the caller. Absent,
   * nothing runs in a transaction, as before.
   */
  session?: ClientSession | null;
};

/** `{ session }` after a write's update, or nothing, so the call is as before. */
function writeArgs(
  session: ClientSession | null | undefined,
): [] | [InSession] {
  return session ? [{ session }] : [];
}

/** `findOne(filter)` as before, or with a session `findOne(filter, null, { session })`. */
function findOneIn<Query>(
  model: {
    findOne: (filter: Doc, projection?: null, options?: InSession) => Query;
  },
  filter: Doc,
  session: ClientSession | null | undefined,
): Query {
  return session
    ? model.findOne(filter, null, { session })
    : model.findOne(filter);
}

type PartnerReversalContext = {
  /** The lifecycle adapter of this write; `admin` and `break_glass` are never priced or lined, only refused when they would move an order with an open take-back off approved. */
  adapter?: string;
  /** Only an authoritative read (the partner pull) may restore a take-back. */
  authoritative: boolean;
  /** The partner's own status word before the paid fold, when the feed sent one. */
  partnerWord?: string;
};

export type PartnerReversalVerdict = {
  /** True: do not write this notice (the take-back line stands for it). */
  refuseNotice: boolean;
  outcome:
    | 'off'
    | 'not_judged'
    | 'not_confirmed'
    | 'take_back_recorded'
    | 'take_back_repeat'
    | 'take_back_skipped'
    | 'restored'
    | 'restore_skipped'
    /** #3107 D3-B follow-up 2: an admin or break-glass write would move an order with an open take-back off approved; refused. */
    | 'operator_refused';
  reason?: string;
  episode?: number;
  amount?: number;
  currency?: 'THB' | 'USD';
};

const OPERATOR_ADAPTERS: ReadonlySet<string> = new Set([
  'admin',
  'break_glass',
]);
const LINE_ADMIN_ID = 'system:partner-reversal';
const LINE_ADMIN_NAME = 'Partner notice (automatic)';
/** The `walletadjustments.amount` schema maximum. */
const MAX_LINE_AMOUNT = 100_000_000;
const BRAND_MAX_LENGTH = 200;
const WORD_MAX_LENGTH = 32;
const DUPLICATE_KEY_ERROR = 11000;
/**
 * #3107 D3-B follow-up 2: what an admin or break-glass write gets when it
 * would move an order with an open take-back line off approved (HTTP 409).
 */
export const PARTNER_REVERSAL_OPEN_CODE = 'PARTNER_REVERSAL_OPEN';
export const PARTNER_REVERSAL_OPEN_MESSAGE =
  'This order has an open take-back line, so it stays approved: moving it off approved would take its cashback back a second time. Nothing was changed.';

/**
 * The admin-facing reason after "<Brand> notice: ". The same English sentences
 * the app shows for a failed order (apps/app/src/api/walletTransactions.ts);
 * the member's own words, in en/th/vi, come with the member display.
 */
const TAKE_BACK_REASON_BY_TYPE: Readonly<
  Record<ConversionRejectionReasonType, string>
> = {
  cancelled_or_returned: 'Order was cancelled or returned',
  another_link: 'Bought through another link or not tracked to us',
  item_no_earn: 'This item does not earn cashback',
  shop_cant_find: 'The store did not confirm this order',
  repeat: 'Repeat order',
  shop_decided: 'The store decided this order is outside its cashback terms',
  other: 'The store did not confirm this order',
};

function isPartnerReversalLineEnabled(env: NodeJS.Dict<string>): boolean {
  return env.PARTNER_REVERSAL_LINE_ENABLED === '1';
}

function lowerWord(value: unknown, fallback: string): string {
  const word = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return (word || fallback).slice(0, WORD_MAX_LENGTH);
}

function brandOf(row: Doc): string {
  const name = resolveCustomerOfferName({
    offer_name_display:
      typeof row.offer_name_display === 'string' ? row.offer_name_display : '',
    offer_name: typeof row.offer_name === 'string' ? row.offer_name : '',
  }).trim();
  return (name || 'Partner').slice(0, BRAND_MAX_LENGTH);
}

function lineKey(
  rowId: unknown,
  episode: number,
  kind: 'take_back' | 'restore',
): string {
  return `partner-reversal:${String(rowId)}:${episode}:${kind}`;
}

export function lineEffectHash(effect: {
  amount: number;
  currency: string;
  episode: number;
  kind: 'take_back' | 'restore';
  conversion: string;
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        amount: effect.amount,
        conversion: effect.conversion,
        currency: effect.currency,
        episode: effect.episode,
        kind: effect.kind,
      }),
    )
    .digest('hex');
}

function priorCountOf(row: Doc): number {
  const count = row.partner_reversal_count;
  return typeof count === 'number' && Number.isInteger(count) && count > 0
    ? count
    : 0;
}

/** The member whose balance counts this order, as the gate matches it. */
export function memberIdOf(row: Doc): Types.ObjectId | null {
  let id: string;
  try {
    id = resolveConversionUserId(
      row as { user_id?: { toString(): string } | string; aff_sub1?: string },
    );
  } catch {
    return null;
  }
  return /^[0-9a-f]{24}$/i.test(id) ? new Types.ObjectId(id) : null;
}

/**
 * The take-back line's amount and currency as the line schema stores them (a
 * number above 0, THB or USD), or null.
 */
export function lineEffectOf(
  line: Doc | null,
): { amount: number; currency: 'THB' | 'USD' } | null {
  const amount = line ? line.amount : undefined;
  const currency = line ? line.currency : undefined;
  if (typeof amount !== 'number' || !(amount > 0)) return null;
  return currency === 'THB' || currency === 'USD' ? { amount, currency } : null;
}

/**
 * The account a line is written to (`owner`), and the accounts its key is
 * looked up on (`ids`: the owner first).
 */
type LineOwner = { owner: Types.ObjectId; ids: Types.ObjectId[] };

/**
 * #5862 X2: the account the order's owner ends on after merges, as
 * conversion ingest forwards the order itself (`forwardMergedOwner`) and the
 * referral bonus forwards its inviter. This writer takes no member lock (it
 * runs in the partner ingest, outside any transaction unless its caller
 * passes a session, #6358 Part 2), so the merge's NOT_MERGED refusal has no
 * lock to hang on and a refusal would only drop the partner's notice;
 * forwarding lands the line where the order's money lives. With a session
 * the pointer is read in it. A line a racing write still put on the closed
 * account is moved by the merge's late sweep (`ledgerMover.afterCommit`).
 *
 * Never merged: one read by `_id`, and the owner as stored, so every lookup
 * and write is the one it was. Merged: the kept account, with the closed one
 * kept in `ids`, so a line already written there (not swept yet) is found
 * and never written twice. A merge link that cannot be followed throws
 * (`MergedAccountUnresolvedError`): nothing of the notice is written, and
 * its re-send or the next pull tries again, never a line on a guess.
 */
async function lineOwnerOf(
  deps: PartnerReversalDeps,
  row: Doc,
): Promise<LineOwner | null> {
  const stored = memberIdOf(row);
  if (!stored) return null;
  if (!deps.userModel) return { owner: stored, ids: [stored] };
  const kept = await resolveMergedUserId(
    stored,
    rawMergeLinkLoader(deps.userModel, deps.session),
  );
  return kept.equals(stored)
    ? { owner: stored, ids: [stored] }
    : { owner: kept, ids: [kept, stored] };
}

/** The line with `key` on any of the owner's accounts, or null. */
async function findOwnedLine(
  store: ReversalLineStore,
  owner: LineOwner,
  key: string,
  session: ClientSession | null | undefined,
): Promise<Doc | null> {
  return (await findOneIn(
    store,
    {
      user_id: owner.ids.length === 1 ? owner.ids[0] : { $in: owner.ids },
      idempotency_key: key,
    },
    session,
  ).lean()) as Doc | null;
}

/** `writeLineOnce` on the owner's account, once across all of its accounts. */
async function writeOwnedLineOnce(
  store: ReversalLineStore,
  owner: LineOwner,
  key: string,
  doc: Doc,
  session: ClientSession | null | undefined,
): Promise<'created' | 'existed'> {
  if (
    owner.ids.length > 1 &&
    (await findOwnedLine(store, owner, key, session))
  ) {
    return 'existed';
  }
  return writeLineOnce(
    store,
    owner.owner,
    key,
    { ...doc, user_id: owner.owner },
    session,
  );
}

/**
 * True when the stored row is the notice's own order: the same network (a
 * missing source reads as Involve) and, when the notice names a member, the
 * same member. A notice that names no member is matched on the network alone.
 */
function isNoticeOrder(row: Doc, conversion: Doc): boolean {
  if (
    lowerWord(row.source, 'involve') !== lowerWord(conversion.source, 'involve')
  ) {
    return false;
  }
  const noticeMember = memberIdOf(conversion);
  if (noticeMember === null) return true;
  const storedMember = memberIdOf(row);
  return storedMember !== null && storedMember.equals(noticeMember);
}

/** Open take-back `episode` on the order, only from the state the caller read. */
async function openMarker(
  deps: PartnerReversalDeps,
  rowId: unknown,
  episode: number,
): Promise<Date> {
  const openAt = deps.now ? deps.now() : new Date();
  await deps.conversionModel.updateOne(
    {
      _id: rowId,
      partner_reversal_open_at: { $exists: false },
      partner_reversal_count: episode === 1 ? { $exists: false } : episode - 1,
    },
    {
      $set: {
        partner_reversal_open_at: openAt,
        partner_reversal_count: episode,
      },
    },
    ...writeArgs(deps.session),
  );
  return openAt;
}

/** Close take-back `episode` on the order, only while that episode is open. */
async function closeMarker(
  deps: PartnerReversalDeps,
  rowId: unknown,
  episode: number,
): Promise<void> {
  await deps.conversionModel.updateOne(
    {
      _id: rowId,
      partner_reversal_open_at: { $exists: true },
      partner_reversal_count: episode,
    },
    { $unset: { partner_reversal_open_at: '' } },
    ...writeArgs(deps.session),
  );
}

type PricedTakeBack = {
  amount: number;
  currency: 'THB' | 'USD';
};

/** `loadOfferMaxCapIndex`'s reader: the model, or one that reads in the session. */
function offerReaderOf(deps: PartnerReversalDeps): OfferMaxCapReader {
  const { offerModel, session } = deps;
  if (!session) return offerModel;
  return {
    find: (filter, projection) =>
      offerModel.find(filter, projection, { session }),
  };
}

/** The order's member cashback as the withdraw gate counts it, cut to 2 decimals. */
async function takeBackAmountOf(
  deps: PartnerReversalDeps,
  row: Doc,
): Promise<PricedTakeBack | { skip: string }> {
  // #5862 X2: the line's account is `lineOwnerOf`'s; this only checks one exists.
  if (!memberIdOf(row)) return { skip: 'no_member' };
  // The gate groups a row with no currency as USD; the ledger holds THB and USD.
  const rawCurrency = String(row.currency || 'USD')
    .trim()
    .toUpperCase();
  const currency =
    rawCurrency === 'THB' || rawCurrency === 'USD' ? rawCurrency : null;
  if (currency === null) return { skip: 'currency_unsupported' };
  const payout = row.payout;
  if (typeof payout !== 'number' || !Number.isFinite(payout) || payout < 0) {
    return { skip: 'payout_unreadable' };
  }
  if (row.ingest_fx_pending === true) return { skip: 'fx_pending' };
  const capIdentity = row as ConversionCapIdentity;
  if (
    isManualCatalogConversion(capIdentity) &&
    typeof row.catalog_max_cap !== 'number'
  ) {
    return { skip: 'price_unresolved' };
  }
  const fee = deps.feeRateModel
    ? ((await (
        deps.session
          ? deps.feeRateModel.findOne({}, null, { session: deps.session })
          : deps.feeRateModel.findOne()
      ).lean()) as FeeSingleton | undefined)
    : null;
  if (!fee) return { skip: 'fee_unreadable' };
  const offerMaxCaps = await loadOfferMaxCapIndex(offerReaderOf(deps), [
    capIdentity,
  ]);
  const net = friendNetCashbackFrom(fee, {
    sourceRawPayout: payout,
    sourceMaxCap: conversionConfiguredMaxCap(capIdentity, offerMaxCaps),
    sourceDatetimeConversion: row.datetime_conversion as
      Date | string | number | null | undefined,
    sourceFirstStoredAt: row.createdAt as
      Date | string | number | null | undefined,
    sourcePurchaseTerms: purchaseTermsFieldsOf(row as PurchaseTermsFields),
  });
  const amount = cutMoney2(net);
  if (!Number.isFinite(amount) || amount <= 0) {
    return { skip: 'nothing_to_take_back' };
  }
  if (amount > MAX_LINE_AMOUNT) return { skip: 'amount_out_of_range' };
  return { amount, currency };
}

/**
 * Write one line once: an existing key, or a racing writer's, counts as written.
 * Only this call's own create says `created`, so a caller can act once per line
 * (18B slice 2: the inviter's notice).
 *
 * #6358 Part 2 A2: with a session, the key is read and the line created in the
 * caller's transaction, and a racing writer's duplicate key is never caught.
 * MongoDB has already aborted the transaction by then (8.3.7 answers its next
 * statement and its commit with NoSuchTransaction), so the error escapes and
 * ends the caller's transaction. The caller decides whether to run it again;
 * a run after the racing writer's commit reads that line and answers
 * `existed`.
 */
export async function writeLineOnce(
  store: ReversalLineStore,
  userId: Types.ObjectId,
  key: string,
  doc: Doc,
  session?: ClientSession | null,
): Promise<'created' | 'existed'> {
  const existing = await findOneIn(
    store,
    { user_id: userId, idempotency_key: key },
    session,
  ).lean();
  if (existing) return 'existed';
  if (session) {
    await store.create([doc], { session });
    return 'created';
  }
  try {
    await store.create(doc);
    return 'created';
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === DUPLICATE_KEY_ERROR) {
      return 'existed';
    }
    throw error;
  }
}

async function takeBack(
  deps: PartnerReversalDeps,
  env: NodeJS.Dict<string>,
  conversion: Doc,
  context: PartnerReversalContext,
  row: Doc,
  owner: LineOwner | null,
): Promise<PartnerReversalVerdict> {
  if (!isConfirmedConversion(row, resolvePaidOnlyWithdrawFrom(env))) {
    return { refuseNotice: false, outcome: 'not_confirmed' };
  }
  const store = deps.walletAdjustmentModel;
  if (!store) {
    return {
      refuseNotice: false,
      outcome: 'take_back_skipped',
      reason: 'line_store_missing',
    };
  }
  const priced = await takeBackAmountOf(deps, row);
  if ('skip' in priced) {
    return {
      refuseNotice: false,
      outcome: 'take_back_skipped',
      reason: priced.skip,
    };
  }
  // Priced means the row names a member, so the owner was resolved.
  if (!owner) {
    return {
      refuseNotice: false,
      outcome: 'take_back_skipped',
      reason: 'no_member',
    };
  }
  const episode = priorCountOf(row) + 1;
  const key = lineKey(row._id, episode, 'take_back');
  // The type the ingest stamped from the partner's note (#3131) wins.
  const stampedType = conversion.rejection_reason_type;
  const reasonType: ConversionRejectionReasonType =
    isConversionRejectionReasonType(stampedType)
      ? stampedType
      : classifyRejectionReason({
          note: conversion.affiliate_remarks,
          status: lowerWord(conversion.conversion_status, 'rejected'),
          source: conversion.source,
          raw: conversion.raw,
        }).type;
  const brand = brandOf(row);
  const partnerReversal: PartnerReversalLine = {
    kind: 'take_back',
    conversion_object_id: row._id as Types.ObjectId,
    conversion_id: String(row.conversion_id),
    source: lowerWord(row.source, 'involve'),
    episode,
    partner_status: lowerWord(
      context.partnerWord ?? conversion.conversion_status,
      'rejected',
    ),
    reason_type: reasonType,
    brand,
  };
  await writeOwnedLineOnce(
    store,
    owner,
    key,
    {
      type: 'debit',
      amount: priced.amount,
      currency: priced.currency,
      reason: `${brand} notice: ${TAKE_BACK_REASON_BY_TYPE[reasonType]}`,
      partner_reversal: partnerReversal,
      admin_id: LINE_ADMIN_ID,
      admin_name: LINE_ADMIN_NAME,
      idempotency_key: key,
      idempotency_effect_hash: lineEffectHash({
        amount: priced.amount,
        currency: priced.currency,
        episode,
        kind: 'take_back',
        conversion: String(row._id),
      }),
    },
    deps.session,
  );
  await openMarker(deps, row._id, episode);
  return {
    refuseNotice: true,
    outcome: 'take_back_recorded',
    episode,
    amount: priced.amount,
    currency: priced.currency,
  };
}

async function restore(
  deps: PartnerReversalDeps,
  conversion: Doc,
  context: PartnerReversalContext,
  row: Doc,
  owner: LineOwner | null,
): Promise<PartnerReversalVerdict> {
  if (!hasOpenPartnerReversal(row)) {
    return {
      refuseNotice: false,
      outcome: 'not_judged',
      reason: 'no_open_take_back',
    };
  }
  const episode = priorCountOf(row);
  if (!context.authoritative) {
    return {
      refuseNotice: false,
      outcome: 'restore_skipped',
      reason: 'not_authoritative',
      episode,
    };
  }
  const store = deps.walletAdjustmentModel;
  if (!store) {
    return {
      refuseNotice: false,
      outcome: 'restore_skipped',
      reason: 'line_store_missing',
      episode,
    };
  }
  const effect =
    owner && episode > 0
      ? lineEffectOf(
          await findOwnedLine(
            store,
            owner,
            lineKey(row._id, episode, 'take_back'),
            deps.session,
          ),
        )
      : null;
  if (!owner || !effect) {
    return {
      refuseNotice: false,
      outcome: 'restore_skipped',
      reason: 'take_back_line_missing',
      episode,
    };
  }
  const { amount, currency } = effect;
  const key = lineKey(row._id, episode, 'restore');
  const brand = brandOf(row);
  const partnerReversal: PartnerReversalLine = {
    kind: 'restore',
    conversion_object_id: row._id as Types.ObjectId,
    conversion_id: String(row.conversion_id),
    source: lowerWord(row.source, 'involve'),
    episode,
    partner_status: lowerWord(
      context.partnerWord ?? conversion.conversion_status,
      'approved',
    ),
    brand,
  };
  await writeOwnedLineOnce(
    store,
    owner,
    key,
    {
      type: 'credit',
      amount,
      currency,
      reason: `${brand} notice: confirmed again`,
      partner_reversal: partnerReversal,
      admin_id: LINE_ADMIN_ID,
      admin_name: LINE_ADMIN_NAME,
      idempotency_key: key,
      idempotency_effect_hash: lineEffectHash({
        amount,
        currency,
        episode,
        kind: 'restore',
        conversion: String(row._id),
      }),
    },
    deps.session,
  );
  await closeMarker(deps, row._id, episode);
  return {
    refuseNotice: false,
    outcome: 'restored',
    episode,
    amount,
    currency,
  };
}

type SettledRow = { row: Doc; verdict?: PartnerReversalVerdict };

/**
 * #3107 D3-B: a take-back line is written before its marker, and a restore
 * line before the marker is cleared, so a crash or a failed marker write
 * between the two leaves a line without its marker. The idempotency-keyed
 * line proves what was written, so the pair is finished here, before the
 * notice is judged, whatever the switch or the cut-over says now:
 * - a take-back line for the next episode and no open marker: the take-back
 *   stands, so the marker is written. A refusal is then answered as that
 *   take-back (`take_back_recorded`, so the ingest logs it and the sponsor
 *   ledger hears it); an approval goes on to the restore.
 * - an open marker and a restore line for that episode: the restore stands,
 *   so the marker is cleared and a refusal is judged as a new reversal. An
 *   approval needs nothing here: `restore` finds its own line and clears it.
 * Both writes are guarded on the state read, so a racing writer is not undone.
 */
async function finishSplitPair(
  deps: PartnerReversalDeps,
  row: Doc,
  refusal: boolean,
  owner: LineOwner | null,
): Promise<SettledRow> {
  const store = deps.walletAdjustmentModel;
  if (!store || !owner) return { row };
  const count = priorCountOf(row);
  if (hasOpenPartnerReversal(row)) {
    if (!refusal) return { row };
    const restoreLine = await findOwnedLine(
      store,
      owner,
      lineKey(row._id, count, 'restore'),
      deps.session,
    );
    if (!restoreLine) return { row };
    await closeMarker(deps, row._id, count);
    const closed: Doc = { ...row };
    delete closed.partner_reversal_open_at;
    return { row: closed };
  }
  const episode = count + 1;
  const effect = lineEffectOf(
    await findOwnedLine(
      store,
      owner,
      lineKey(row._id, episode, 'take_back'),
      deps.session,
    ),
  );
  if (!effect) return { row };
  const openAt = await openMarker(deps, row._id, episode);
  if (refusal) {
    return {
      row,
      verdict: {
        refuseNotice: true,
        outcome: 'take_back_recorded',
        episode,
        amount: effect.amount,
        currency: effect.currency,
      },
    };
  }
  return {
    row: {
      ...row,
      partner_reversal_open_at: openAt,
      partner_reversal_count: episode,
    },
  };
}

/**
 * #3107 D3-B follow-up 2: an admin or break-glass write is not a partner
 * notice and is never priced or lined here. But while an order's take-back
 * line is open the order must stay approved: the line and the order cancel in
 * the withdraw gate, so moving it to rejected, pending or a hold would take
 * its cashback back a second time. Such a write is refused, whatever the
 * switch says. An approval is never refused and reads nothing.
 */
async function judgeOperatorWrite(
  deps: PartnerReversalDeps,
  conversion: Doc,
): Promise<PartnerReversalVerdict> {
  if (canonicalConversionStatus(conversion.conversion_status) === 'approved') {
    return {
      refuseNotice: false,
      outcome: 'not_judged',
      reason: 'operator_write',
    };
  }
  const row = (await findOneIn(
    deps.conversionModel,
    storedRowFilter(conversion),
    deps.session,
  ).lean()) as Doc | null;
  if (row && hasOpenPartnerReversal(row)) {
    return {
      refuseNotice: true,
      outcome: 'operator_refused',
      reason: 'open_take_back',
      episode: priorCountOf(row),
    };
  }
  return {
    refuseNotice: false,
    outcome: 'not_judged',
    reason: 'operator_write',
  };
}

/**
 * Judge one incoming partner notice before it is written. Returns what it did;
 * a store error is thrown to the caller, so the notice is not written and its
 * re-send (or the next pull) tries again: the line and the marker are written
 * once whatever the number of tries, and a line written before the failure
 * gets its marker on the order's next judged notice (`finishSplitPair`).
 *
 * #6358 Part 2 A2: with `deps.session`, every read and write runs in the
 * caller's transaction, so the line and its marker commit or abort with it.
 * Inside a transaction no store error is caught here, a duplicate key included.
 */
export async function applyPartnerReversal(
  deps: PartnerReversalDeps,
  conversion: Doc,
  context: PartnerReversalContext,
): Promise<PartnerReversalVerdict> {
  const env = deps.env ?? process.env;
  const enabled = isPartnerReversalLineEnabled(env);
  if (context.adapter !== undefined && OPERATOR_ADAPTERS.has(context.adapter)) {
    return judgeOperatorWrite(deps, conversion);
  }
  const refusal = isRejectedConversionStatus(conversion.conversion_status);
  const approval =
    !refusal &&
    canonicalConversionStatus(conversion.conversion_status) === 'approved';
  // Off, only a refusal is read: an order whose take-back is still open must
  // never also move to rejected, or its cashback would be taken twice.
  if (!refusal && !(approval && enabled)) {
    return { refuseNotice: false, outcome: enabled ? 'not_judged' : 'off' };
  }
  const found = (await findOneIn(
    deps.conversionModel,
    storedRowFilter(conversion),
    deps.session,
  ).lean()) as Doc | null;
  if (!found || found._id === undefined || found._id === null) {
    return {
      refuseNotice: false,
      outcome: enabled ? 'not_judged' : 'off',
      reason: 'not_stored',
    };
  }
  // Another network's order, or another member's, with the same number is
  // left to the status move (review r2 LOW 2).
  if (!isNoticeOrder(found, conversion)) {
    return {
      refuseNotice: false,
      outcome: 'not_judged',
      reason: 'other_order',
    };
  }
  // #5862 X2: once per judged notice, before any line is read or written.
  const owner = deps.walletAdjustmentModel
    ? await lineOwnerOf(deps, found)
    : null;
  const settled = await finishSplitPair(deps, found, refusal, owner);
  if (settled.verdict) return settled.verdict;
  const row = settled.row;
  if (refusal && hasOpenPartnerReversal(row)) {
    return {
      refuseNotice: true,
      outcome: 'take_back_repeat',
      episode: priorCountOf(row),
    };
  }
  if (!enabled) return { refuseNotice: false, outcome: 'off' };
  if (isSyntheticPayoutConversion(row)) {
    return {
      refuseNotice: false,
      outcome: 'not_judged',
      reason: 'minted_payout',
    };
  }
  return refusal
    ? takeBack(deps, env, conversion, context, row, owner)
    : restore(deps, conversion, context, row, owner);
}
