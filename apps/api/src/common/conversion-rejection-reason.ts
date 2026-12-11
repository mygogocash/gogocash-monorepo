/**
 * Rejection reason types for affiliate conversions (#3131 / #3127 D4).
 *
 * The vocabulary is mirrored in `packages/contracts/src/conversion-rejection-reason.ts`,
 * which the customer app reads. The API keeps its own copy (the same
 * convention as `withdraw-status.ts`), and
 * `conversion-rejection-reason.contract-parity.spec.ts` turns drift into a red
 * build.
 *
 * What this module does:
 *  1. Sorts a rejected order into one of six reason types: from the partner's
 *     note, an Optimise rejection code, or (with neither) the partner's own
 *     status word, then the status.
 *  2. Says when a note is one we could not sort, so it goes on the team list.
 *  3. Builds the two member-list fields the server decides: the type and the
 *     shop name.
 *
 * What it never does: change a status, an amount or a payout. The type is
 * bookkeeping on a rejected order. The partner's note itself is never part of
 * a member field; it stays on `affiliate_remarks` for the admin. Member copy
 * for each type lives in the app's en/th/vi catalogue, not here.
 */

import { partnerStatusWord } from 'src/common/partner-paid';
import { resolveCustomerOfferName } from 'src/offer/offer-display-name';
import { isSyntheticPayoutConversion } from 'src/withdraw/synthetic-payout-conversion';

export const CONVERSION_REJECTION_REASON_TYPES = [
  'cancelled_or_returned',
  'another_link',
  'item_no_earn',
  'shop_cant_find',
  'repeat',
  // The shop's own decision under its checks (partner fraud notes, #5455).
  // Member words never name the check (owner wording B, 12 Nov 2026).
  'shop_decided',
  'other',
] as const;

export type ConversionRejectionReasonType =
  (typeof CONVERSION_REJECTION_REASON_TYPES)[number];

export function isConversionRejectionReasonType(
  value: unknown,
): value is ConversionRejectionReasonType {
  return (
    typeof value === 'string' &&
    (CONVERSION_REJECTION_REASON_TYPES as readonly string[]).includes(value)
  );
}

/**
 * A partner note longer than this is cut before it is keyed or queued. Notes
 * are short in practice; the cap keeps one odd feed row from writing a large
 * document to the team list.
 */
export const MAX_PARTNER_NOTE_KEY_LENGTH = 500;

/** Partner notes we have already sorted, keyed by `partnerNoteKey`. */
const KNOWN_NOTE_TYPES: Readonly<
  Record<string, ConversionRejectionReasonType>
> = {
  'not match with advertiser report': 'shop_cant_find',
  'not attributed to ia': 'another_link',
};

/**
 * Keyword rules for notes not pinned above. The first matching rule wins.
 * They are deliberately narrow: a wrong type is worse than `other` plus a row
 * on the team list.
 */
const NOTE_KEYWORD_RULES: ReadonlyArray<{
  readonly type: ConversionRejectionReasonType;
  readonly pattern: RegExp;
}> = [
  {
    type: 'cancelled_or_returned',
    pattern:
      /\b(cancel+ed?|returned|refund(ed|s)?|charge[\s-]?back|appeal\s+failed)\b/i,
  },
  {
    type: 'another_link',
    pattern:
      /\b(another\s+link|other\s+link|not\s+tracked|cookie|last\s+click|wrong\s+link|not\s+attributed\s+to\s+ia)\b/i,
  },
  {
    type: 'item_no_earn',
    pattern:
      /\b(not\s+eligible|ineligible|excluded|no\s+commission|does\s+not\s+earn|non[\s-]?commissionable|(did|does)\s+not\s+meet(\s+the)?\s+criteria)\b/i,
  },
  {
    type: 'shop_cant_find',
    pattern:
      /\b(not\s+found|cannot\s+find|can't\s+find|no\s+match|advertiser\s+report)\b/i,
  },
  {
    type: 'repeat',
    pattern:
      /\b(duplicate|repeat|already\s+(claimed|filed|submitted)|tracked\s+in\s+the\s+system)\b/i,
  },
  // After `cancelled_or_returned`, so "Order cancelled/fraud" stays cancelled.
  {
    type: 'shop_decided',
    pattern: /\bfraud(ulent)?\b/i,
  },
];

/** Statuses that name a type themselves when the note is empty. */
const STATUS_FALLBACK_TYPES: Readonly<
  Record<string, ConversionRejectionReasonType>
> = {
  cancelled: 'cancelled_or_returned',
  reversed: 'cancelled_or_returned',
};

/**
 * Optimise rejection codes that name one type (#3131 S1). Codes and wording
 * are Optimise's own: its API reference lists "Rejection Codes" (310 to 360)
 * and "Legacy Rejection Reasons" (202 to 234) at
 * https://docs.optimisemedia.com/docs/tools/apireference (read 28 Oct 2026).
 * A code left out (fraud, test orders, limits, terms, payment issues) names no
 * type a member can act on, so the order is sorted by its note, then its
 * status, as for any partner.
 */
const OPTIMISE_REJECTION_CODE_TYPES: Readonly<
  Record<string, ConversionRejectionReasonType>
> = {
  202: 'cancelled_or_returned', // Goods returned, transaction voided
  204: 'another_link', // Another marketing channel was credited with the sale
  205: 'cancelled_or_returned', // Order cancelled or returned
  208: 'another_link', // Another channel was credited, through a voucher code
  216: 'shop_cant_find', // No transaction recorded / cannot be traced
  226: 'repeat', // Duplicate sale
  234: 'item_no_earn', // No commissionable items purchased
  310: 'another_link', // Another channel attributed the sale
  313: 'shop_cant_find', // No matching conversion found
  320: 'cancelled_or_returned', // Order cancelled
  321: 'cancelled_or_returned', // Order fully returned / refunded
  331: 'item_no_earn', // No commissionable items
  350: 'repeat', // Duplicate transaction
};

/**
 * Partner status words that name a type when the order has no note (#3131
 * S1). Optimise and AccessTrade fold these into `rejected`, so the word is
 * read from the partner's own payload on `raw`, the key `partnerReceiptOf`
 * reads (#3484). AccessTrade documents no reason field, so its word is all it
 * sends; its `rejected` and `failed` stay `other`.
 */
const OPTIMISE_STATUS_TYPES: Readonly<
  Record<string, ConversionRejectionReasonType>
> = {
  cancelled: 'cancelled_or_returned',
};

const ACCESSTRADE_STATUS_TYPES: Readonly<
  Record<string, ConversionRejectionReasonType>
> = {
  cancel: 'cancelled_or_returned',
};

/** A table read that never returns an inherited key such as `constructor`. */
function ownType(
  table: Readonly<Record<string, ConversionRejectionReasonType>>,
  key: string,
): ConversionRejectionReasonType | null {
  return Object.prototype.hasOwnProperty.call(table, key)
    ? (table[key] ?? null)
    : null;
}

function rawField(raw: unknown, key: string): unknown {
  return raw && typeof raw === 'object'
    ? (raw as Record<string, unknown>)[key]
    : undefined;
}

/**
 * The type an Optimise rejection code names, or null. Optimise's reference
 * shows `rejectionCode` as a string in one response and a number in another,
 * so both are read; any other value is no code.
 */
function partnerCodeType(
  source: unknown,
  raw: unknown,
): ConversionRejectionReasonType | null {
  if (source !== 'optimise') return null;
  const value = rawField(raw, 'rejectionCode');
  const code =
    typeof value === 'number' && Number.isSafeInteger(value)
      ? String(value)
      : typeof value === 'string' && /^\d{3}$/.test(value.trim())
        ? value.trim()
        : '';
  return code ? ownType(OPTIMISE_REJECTION_CODE_TYPES, code) : null;
}

/** The type the partner's own status word names, or null. */
function partnerStatusType(
  source: unknown,
  raw: unknown,
): ConversionRejectionReasonType | null {
  const word = partnerStatusWord(
    rawField(raw, 'status') ?? rawField(raw, 'conversion_status'),
  );
  if (word === undefined) return null;
  if (source === 'optimise') return ownType(OPTIMISE_STATUS_TYPES, word);
  if (source === 'accesstrade') return ownType(ACCESSTRADE_STATUS_TYPES, word);
  return null;
}

/**
 * The statuses the customer app reads as a store's refusal (Failed), in the
 * exact lower-case form ingest stores them.
 */
export const REJECTED_CONVERSION_STATUSES = [
  'rejected',
  'failed',
  'cancelled',
  'declined',
  'reversed',
] as const;

const REJECTED_STATUS_SET: ReadonlySet<string> = new Set(
  REJECTED_CONVERSION_STATUSES,
);

function lowerStatus(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/**
 * The note in the form it is matched and queued by: first line only (before
 * \r\n / \n, dropping subsequent product lines #5455), lower case, single
 * spaces, no trailing full stop. Same rule as the app's #3052 map, since the
 * network does not keep its own casing steady.
 */
export function partnerNoteKey(note: string): string {
  const trimmed = note.trim();
  const cr = trimmed.indexOf('\r');
  const lf = trimmed.indexOf('\n');
  let lineEnd = trimmed.length;
  if (cr >= 0 && cr < lineEnd) lineEnd = cr;
  if (lf >= 0 && lf < lineEnd) lineEnd = lf;

  const collapsed = trimmed
    .slice(0, lineEnd)
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  let end = collapsed.length;
  while (end > 0 && collapsed.charCodeAt(end - 1) === 46) {
    end -= 1;
  }
  return collapsed.slice(0, end).slice(0, MAX_PARTNER_NOTE_KEY_LENGTH).trim();
}

/**
 * True when the remark is a merchant order code (`QXK680118`,
 * `order_123`), not a note. Same heuristic as the app's `looksLikeOrderId`
 * (#3052): an order code is data, shown to the member as the Order ID, so it
 * is never sorted as a reason or put on the team list.
 */
function looksLikeOrderCode(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length < 4 || trimmed.length > 40) return false;
  if (/\s/.test(trimmed)) return false;
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return false;
  if (/^user_id:/i.test(trimmed)) return false;
  if (/^order[_-]?[\w-]+$/i.test(trimmed)) return true;
  return /^[A-Za-z0-9._/-]+$/.test(trimmed) && /\d/.test(trimmed);
}

/** True for a status the store used to turn the order down. */
function isRejectedConversionStatus(status: unknown): boolean {
  return REJECTED_STATUS_SET.has(lowerStatus(status));
}

export type ClassifyRejectionReasonInput = {
  readonly note?: unknown;
  readonly status?: unknown;
  /** Team mappings keyed by `partnerNoteKey`; they win over built-in rules. */
  readonly overrides?: Readonly<
    Partial<Record<string, ConversionRejectionReasonType>>
  >;
  /**
   * The network that sent the order, and its own payload as stored on `raw`
   * (#3131 S1). Only Optimise and AccessTrade are read from them; every other
   * network is sorted exactly as before.
   */
  readonly source?: unknown;
  readonly raw?: unknown;
};

export type ClassifyRejectionReasonResult = {
  readonly type: ConversionRejectionReasonType;
  /** True when the note had text we could not sort: queue it for the team. */
  readonly unmapped: boolean;
  readonly noteKey: string;
};

/**
 * Sort a partner note (and status) into a reason type.
 *
 * - A team mapping for the note: typed.
 * - An Optimise rejection code that names a type: typed, nothing queued.
 * - A known note, then a keyword rule: typed.
 * - Any other non-empty note: `other`, and `unmapped` so it reaches the team.
 * - Empty note, or a remark that is a merchant order code: the partner's own
 *   status word (Optimise `cancelled`, AccessTrade `cancel`), then the status
 *   fallback, else `other`. Nothing is queued, because there is nothing for
 *   the team to map.
 */
export function classifyRejectionReason(
  input: ClassifyRejectionReasonInput,
): ClassifyRejectionReasonResult {
  const note = typeof input.note === 'string' ? input.note : '';
  const noteKey = looksLikeOrderCode(note) ? '' : partnerNoteKey(note);

  if (noteKey) {
    const override = input.overrides?.[noteKey];
    if (isConversionRejectionReasonType(override)) {
      return { type: override, unmapped: false, noteKey };
    }
  }
  const codeType = partnerCodeType(input.source, input.raw);
  if (codeType) {
    return { type: codeType, unmapped: false, noteKey };
  }
  if (noteKey) {
    const known = ownType(KNOWN_NOTE_TYPES, noteKey);
    if (known) {
      return { type: known, unmapped: false, noteKey };
    }
    for (const rule of NOTE_KEYWORD_RULES) {
      if (rule.pattern.test(noteKey)) {
        return { type: rule.type, unmapped: false, noteKey };
      }
    }
    return { type: 'other', unmapped: true, noteKey };
  }

  const statusType =
    partnerStatusType(input.source, input.raw) ??
    ownType(STATUS_FALLBACK_TYPES, lowerStatus(input.status));
  return { type: statusType ?? 'other', unmapped: false, noteKey: '' };
}

/**
 * True when an incoming conversion should carry a reason type: a store
 * refusal, and not a payout GoGoCash minted (a quest prize or a referral
 * bonus is never the store's to refuse).
 */
export function shouldStampRejectionReasonType(conversion: {
  readonly conversion_status?: unknown;
  readonly offer_name?: unknown;
  readonly quest_synthetic_reward?: unknown;
}): boolean {
  return (
    isRejectedConversionStatus(conversion.conversion_status) &&
    !isSyntheticPayoutConversion(conversion)
  );
}

export type MemberRejectionFields = {
  readonly rejection_reason_type: ConversionRejectionReasonType | null;
  /** The shop name for "<Brand> notice", programme text stripped. */
  readonly rejection_brand: string | null;
};

const NO_MEMBER_REJECTION: MemberRejectionFields = {
  rejection_reason_type: null,
  rejection_brand: null,
};

/**
 * The member-list fields for one conversion row, decided on the server.
 *
 * Only an ended purchase gets them: a refusal status, or a hold whose
 * network status before the hold was a refusal (the app reads both as
 * Failed). A stored type wins; a row stored before types existed is sorted
 * from its note on read, so it is typed before any backfill runs.
 */
export function resolveMemberRejectionFields(row: {
  readonly conversion_status?: unknown;
  readonly original_conversion_status?: unknown;
  readonly affiliate_remarks?: unknown;
  readonly rejection_reason_type?: unknown;
  readonly offer_name?: unknown;
  readonly offer_name_display?: unknown;
}): MemberRejectionFields {
  const status = lowerStatus(row.conversion_status);
  const refusalStatus = isRejectedConversionStatus(status)
    ? status
    : status === 'quarantined' &&
        isRejectedConversionStatus(row.original_conversion_status)
      ? lowerStatus(row.original_conversion_status)
      : '';
  if (!refusalStatus || isSyntheticPayoutConversion(row)) {
    return NO_MEMBER_REJECTION;
  }
  const type = isConversionRejectionReasonType(row.rejection_reason_type)
    ? row.rejection_reason_type
    : classifyRejectionReason({
        note: row.affiliate_remarks,
        status: refusalStatus,
      }).type;
  const brand = resolveCustomerOfferName({
    offer_name_display:
      typeof row.offer_name_display === 'string' ? row.offer_name_display : '',
    offer_name: typeof row.offer_name === 'string' ? row.offer_name : '',
  });
  return { rejection_reason_type: type, rejection_brand: brand || null };
}

/**
 * A conversion row as a member may read it: on an ended purchase that carries
 * a reason type, the partner's note is removed, because the type now says why
 * and the note itself is admin-only (#3052, #3131). A remark that is a
 * merchant order code is data, shown as the Order ID, so it stays. Every other
 * row is returned as the same object, untouched.
 *
 * Call it on member routes only, after `resolveMemberRejectionFields`; admin
 * routes keep the full row.
 */
export function withoutPartnerRejectionNote<T>(row: T): T {
  if (!row || typeof row !== 'object') return row;
  const stored = row as Record<string, unknown>;
  if (!isConversionRejectionReasonType(stored.rejection_reason_type)) {
    return row;
  }
  const remark = stored.affiliate_remarks;
  if (typeof remark !== 'string' || looksLikeOrderCode(remark)) {
    return row;
  }
  const { affiliate_remarks: _partnerNote, ...memberRow } = stored;
  return memberRow as T;
}

/**
 * `withoutPartnerRejectionNote` over a list of rows. The same array comes back
 * when no row carries a note to remove, so the common case copies nothing.
 */
export function withoutPartnerRejectionNotes<T>(
  rows: readonly T[],
): readonly T[] {
  const projected = rows.map((row) => withoutPartnerRejectionNote(row));
  return projected.every((row, i) => row === rows[i]) ? rows : projected;
}
