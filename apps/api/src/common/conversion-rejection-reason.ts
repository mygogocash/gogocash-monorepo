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
 *  1. Sorts a partner's note (and, when the note is empty, the status) into
 *     one of six reason types.
 *  2. Says when a note is one we could not sort, so it goes on the team list.
 *  3. Builds the two member-list fields the server decides: the type and the
 *     shop name.
 *
 * What it never does: change a status, an amount or a payout. The type is
 * bookkeeping on a rejected order. The partner's note itself is never part of
 * a member field; it stays on `affiliate_remarks` for the admin. Member copy
 * for each type lives in the app's en/th/vi catalogue, not here.
 */

import { resolveCustomerOfferName } from 'src/offer/offer-display-name';
import { isSyntheticPayoutConversion } from 'src/withdraw/synthetic-payout-conversion';

export const CONVERSION_REJECTION_REASON_TYPES = [
  'cancelled_or_returned',
  'another_link',
  'item_no_earn',
  'shop_cant_find',
  'repeat',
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
    pattern: /\b(cancel+ed?|returned|refund(ed)?|charge[\s-]?back)\b/i,
  },
  {
    type: 'another_link',
    pattern:
      /\b(another\s+link|other\s+link|not\s+tracked|cookie|last\s+click|wrong\s+link)\b/i,
  },
  {
    type: 'item_no_earn',
    pattern:
      /\b(not\s+eligible|ineligible|excluded|no\s+commission|does\s+not\s+earn|non[\s-]?commissionable)\b/i,
  },
  {
    type: 'shop_cant_find',
    pattern:
      /\b(not\s+found|cannot\s+find|can't\s+find|no\s+match|advertiser\s+report)\b/i,
  },
  {
    type: 'repeat',
    pattern: /\b(duplicate|repeat|already\s+(claimed|filed|submitted))\b/i,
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
 * The note in the form it is matched and queued by: lower case, single
 * spaces, no trailing full stop. Same rule as the app's #3052 map, since the
 * network does not keep its own casing steady.
 */
export function partnerNoteKey(note: string): string {
  return note
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/\.+$/, '')
    .slice(0, MAX_PARTNER_NOTE_KEY_LENGTH)
    .trim();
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
 * - Team mapping, then a known note, then a keyword rule: typed.
 * - Any other non-empty note: `other`, and `unmapped` so it reaches the team.
 * - Empty note, or a remark that is a merchant order code: the status
 *   fallback when there is one, else `other`. Nothing is queued, because
 *   there is nothing for the team to map.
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
    const known = KNOWN_NOTE_TYPES[noteKey];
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

  const statusType = STATUS_FALLBACK_TYPES[lowerStatus(input.status)];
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
