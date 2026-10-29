import { createHash } from 'node:crypto';
import { Types } from 'mongoose';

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
  conversionConfiguredMaxCap,
  isManualCatalogConversion,
  loadOfferMaxCapIndex,
  type ConversionCapIdentity,
  type OfferMaxCapReader,
} from './conversion-offer-identity.util';
import { resolveConversionUserId } from './conversion-user-id.util';
import { cutMoney2 } from './cut-money';
import {
  storedRowFilter,
  type PurchaseTermsFeeReader,
} from './purchase-terms-snapshot';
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
 */

type Doc = Record<string, unknown>;

/** The conversion reads and the marker write; a Mongoose model fits. */
type ReversalConversionStore = {
  findOne: (filter: Doc) => { lean: () => PromiseLike<unknown> };
  updateOne: (filter: Doc, update: Doc) => PromiseLike<unknown>;
};

/** The `walletadjustments` reads and writes; a Mongoose model fits. */
type ReversalLineStore = {
  findOne: (filter: Doc) => { lean: () => PromiseLike<unknown> };
  create: (doc: Doc) => PromiseLike<unknown>;
};

type PartnerReversalDeps = {
  conversionModel: ReversalConversionStore;
  offerModel: OfferMaxCapReader;
  feeRateModel: PurchaseTermsFeeReader | null;
  walletAdjustmentModel: ReversalLineStore | null;
  env?: NodeJS.Dict<string>;
  now?: () => Date;
};

type PartnerReversalContext = {
  /** The lifecycle adapter of this write; `admin` and `break_glass` are never judged. */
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
    | 'restore_skipped';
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

function lineEffectHash(effect: {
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
function memberIdOf(row: Doc): Types.ObjectId | null {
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

type PricedTakeBack = {
  amount: number;
  currency: 'THB' | 'USD';
  userId: Types.ObjectId;
};

/** The order's member cashback as the withdraw gate counts it, cut to 2 decimals. */
async function takeBackAmountOf(
  deps: PartnerReversalDeps,
  row: Doc,
): Promise<PricedTakeBack | { skip: string }> {
  const userId = memberIdOf(row);
  if (!userId) return { skip: 'no_member' };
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
    ? ((await deps.feeRateModel.findOne().lean()) as FeeSingleton | undefined)
    : null;
  if (!fee) return { skip: 'fee_unreadable' };
  const offerMaxCaps = await loadOfferMaxCapIndex(deps.offerModel, [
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
  return { amount, currency, userId };
}

/** Write one line once: an existing key, or a racing writer's, counts as written. */
async function writeLineOnce(
  store: ReversalLineStore,
  userId: Types.ObjectId,
  key: string,
  doc: Doc,
): Promise<void> {
  const existing = await store
    .findOne({ user_id: userId, idempotency_key: key })
    .lean();
  if (existing) return;
  try {
    await store.create(doc);
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === DUPLICATE_KEY_ERROR) {
      return;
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
  await writeLineOnce(store, priced.userId, key, {
    user_id: priced.userId,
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
  });
  await deps.conversionModel.updateOne(
    {
      _id: row._id,
      partner_reversal_open_at: { $exists: false },
      partner_reversal_count: episode === 1 ? { $exists: false } : episode - 1,
    },
    {
      $set: {
        partner_reversal_open_at: deps.now ? deps.now() : new Date(),
        partner_reversal_count: episode,
      },
    },
  );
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
  const userId = memberIdOf(row);
  const takeBackLine =
    userId && episode > 0
      ? ((await store
          .findOne({
            user_id: userId,
            idempotency_key: lineKey(row._id, episode, 'take_back'),
          })
          .lean()) as Doc | null)
      : null;
  const amount = takeBackLine ? takeBackLine.amount : undefined;
  const lineCurrency = takeBackLine ? takeBackLine.currency : undefined;
  const currency =
    lineCurrency === 'THB' || lineCurrency === 'USD' ? lineCurrency : null;
  if (
    !userId ||
    typeof amount !== 'number' ||
    !(amount > 0) ||
    currency === null
  ) {
    return {
      refuseNotice: false,
      outcome: 'restore_skipped',
      reason: 'take_back_line_missing',
      episode,
    };
  }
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
  await writeLineOnce(store, userId, key, {
    user_id: userId,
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
  });
  await deps.conversionModel.updateOne(
    {
      _id: row._id,
      partner_reversal_open_at: { $exists: true },
      partner_reversal_count: episode,
    },
    { $unset: { partner_reversal_open_at: '' } },
  );
  return {
    refuseNotice: false,
    outcome: 'restored',
    episode,
    amount,
    currency,
  };
}

/**
 * Judge one incoming partner notice before it is written. Returns what it did;
 * a store error is thrown to the caller, so the notice is not written and its
 * re-send (or the next pull) tries again: the line and the marker are written
 * once whatever the number of tries.
 */
export async function applyPartnerReversal(
  deps: PartnerReversalDeps,
  conversion: Doc,
  context: PartnerReversalContext,
): Promise<PartnerReversalVerdict> {
  const env = deps.env ?? process.env;
  const enabled = isPartnerReversalLineEnabled(env);
  if (context.adapter !== undefined && OPERATOR_ADAPTERS.has(context.adapter)) {
    return {
      refuseNotice: false,
      outcome: 'not_judged',
      reason: 'operator_write',
    };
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
  const row = (await deps.conversionModel
    .findOne(storedRowFilter(conversion))
    .lean()) as Doc | null;
  if (!row || row._id === undefined || row._id === null) {
    return {
      refuseNotice: false,
      outcome: enabled ? 'not_judged' : 'off',
      reason: 'not_stored',
    };
  }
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
    ? takeBack(deps, env, conversion, context, row)
    : restore(deps, conversion, context, row);
}
