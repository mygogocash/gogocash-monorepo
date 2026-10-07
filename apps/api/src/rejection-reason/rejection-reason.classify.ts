/**
 * Involve-first mapping from partner notes / status to rejection reason types
 * (#3131 / #3127 D4). Pure — no I/O. Override maps from admin are applied by
 * the service before calling this.
 */

import {
  isRejectionReasonType,
  type RejectionReasonType,
} from './rejection-reason.types';

export const REJECTION_NETWORK_STATUSES = new Set([
  'rejected',
  'reversed',
  'cancelled',
  'canceled',
  'declined',
  'failed',
]);

export const INVOLVE_EXACT_NOTE_MAP: Readonly<
  Record<string, RejectionReasonType>
> = {
  'not match with advertiser report': 'shop_cant_find',
};

type KeywordRule = {
  type: RejectionReasonType;
  needles: readonly string[];
};

const KEYWORD_RULES: readonly KeywordRule[] = [
  {
    type: 'repeat',
    needles: ['duplicate', 'repeat', 'already claimed', 'already recorded'],
  },
  {
    type: 'another_link',
    needles: [
      'another link',
      'different link',
      'wrong link',
      'last click',
      'not tracked',
      'other affiliate',
      'other network',
    ],
  },
  {
    type: 'item_no_earn',
    needles: [
      'not eligible',
      'non-commissionable',
      'non commissionable',
      'no cashback',
      'does not earn',
      "doesn't earn",
      'excluded item',
      'excluded product',
      'category excluded',
    ],
  },
  {
    type: 'shop_cant_find',
    needles: [
      'not match',
      'no match',
      'not found',
      "can't find",
      'cannot find',
      'advertiser report',
      'missing from',
      'no order found',
    ],
  },
  {
    type: 'cancelled_or_returned',
    needles: [
      'cancelled',
      'canceled',
      'returned',
      'refund',
      'return request',
      'buyer cancel',
      'customer cancel',
    ],
  },
];

export function normalizePartnerNoteKey(note: string): string {
  return note.trim().toLowerCase().replace(/\s+/g, ' ').replace(/\.+$/, '');
}

export function isRejectionNetworkStatus(status: unknown): boolean {
  const normalized = String(status ?? '')
    .trim()
    .toLowerCase();
  return REJECTION_NETWORK_STATUSES.has(normalized);
}

export type ClassifyRejectionInput = {
  affiliateRemarks: string | null | undefined;
  conversionStatus: string | null | undefined;
  noteOverrides?: ReadonlyMap<string, RejectionReasonType> | null;
};

export type ClassifyRejectionResult =
  | {
      type: RejectionReasonType;
      source: 'override' | 'exact' | 'keyword' | 'empty_status' | 'fallback';
      unmapped: boolean;
      noteKey: string;
    }
  | { type: null; unmapped: false; noteKey: '' };

export function classifyRejectionReason(
  input: ClassifyRejectionInput,
): ClassifyRejectionResult {
  if (!isRejectionNetworkStatus(input.conversionStatus)) {
    return { type: null, unmapped: false, noteKey: '' };
  }

  const raw = String(input.affiliateRemarks ?? '').trim();
  const noteKey = raw ? normalizePartnerNoteKey(raw) : '';

  if (!noteKey) {
    return {
      type: 'cancelled_or_returned',
      source: 'empty_status',
      unmapped: false,
      noteKey: '',
    };
  }

  const override = input.noteOverrides?.get(noteKey);
  if (override && isRejectionReasonType(override)) {
    return {
      type: override,
      source: 'override',
      unmapped: false,
      noteKey,
    };
  }

  const exact = INVOLVE_EXACT_NOTE_MAP[noteKey];
  if (exact) {
    return {
      type: exact,
      source: 'exact',
      unmapped: false,
      noteKey,
    };
  }

  for (const rule of KEYWORD_RULES) {
    if (rule.needles.some((needle) => noteKey.includes(needle))) {
      return {
        type: rule.type,
        source: 'keyword',
        unmapped: false,
        noteKey,
      };
    }
  }

  return {
    type: 'other',
    source: 'fallback',
    unmapped: true,
    noteKey,
  };
}
