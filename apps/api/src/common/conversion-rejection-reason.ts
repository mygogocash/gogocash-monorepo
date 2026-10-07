/**
 * Rejection reason types for affiliate conversions (#3131 / D4).
 *
 * Vocabulary is mirrored in `packages/contracts/src/conversion-rejection-reason.ts`.
 * The API keeps its own copy because SWC cannot load the contracts package at
 * runtime; `conversion-rejection-reason.contract-parity.spec.ts` fences drift.
 *
 * Responsibilities:
 *  1. Classify a partner note / status into one of six types.
 *  2. Render the member line "<Brand> notice: <reason>" in en/th/vi.
 *  3. Say when a note should go on the team's unmapped list.
 */

import {
  DEFAULT_USER_LOCALE,
  normalizeUserLocale,
  type UserLocale,
} from '@gogocash/contracts';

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

/** Involve / partner notes we have already sorted (keyed normalised). */
const KNOWN_NOTE_TYPES: Readonly<
  Record<string, ConversionRejectionReasonType>
> = {
  'not match with advertiser report': 'shop_cant_find',
};

/**
 * Keyword rules for notes we have not pinned by exact string. Order matters:
 * the first matching rule wins. Keep these conservative — a wrong type is
 * worse than `other` + the team list.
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

/** Statuses that themselves imply a type when the note is empty or unmapped. */
const STATUS_FALLBACK_TYPES: Readonly<
  Record<string, ConversionRejectionReasonType>
> = {
  cancelled: 'cancelled_or_returned',
  reversed: 'cancelled_or_returned',
};

const REASON_COPY: Record<
  UserLocale,
  Record<ConversionRejectionReasonType, string>
> = {
  en: {
    cancelled_or_returned: 'Order was cancelled or returned',
    another_link: 'Bought through another link or not tracked to us',
    item_no_earn: 'This item does not earn cashback',
    shop_cant_find: 'The shop could not find this order',
    repeat: 'Repeat order',
    other: 'The store did not confirm this order',
  },
  th: {
    cancelled_or_returned: 'คำสั่งซื้อถูกยกเลิกหรือคืนสินค้า',
    another_link: 'ซื้อผ่านลิงก์อื่น หรือระบบติดตามไม่ถึงเรา',
    item_no_earn: 'รายการนี้ไม่มีแคชแบ็ก',
    shop_cant_find: 'ร้านค้าไม่พบคำสั่งซื้อนี้',
    repeat: 'คำสั่งซื้อซ้ำ',
    other: 'ร้านค้าไม่ยืนยันคำสั่งซื้อนี้',
  },
  vi: {
    cancelled_or_returned: 'Đơn hàng đã bị hủy hoặc trả lại',
    another_link: 'Mua qua liên kết khác hoặc không theo dõi được về chúng tôi',
    item_no_earn: 'Mặt hàng này không được hoàn tiền',
    shop_cant_find: 'Cửa hàng không tìm thấy đơn hàng này',
    repeat: 'Đơn hàng trùng',
    other: 'Cửa hàng không xác nhận đơn hàng này',
  },
};

const NOTICE_TEMPLATE: Record<UserLocale, (brand: string, reason: string) => string> =
  {
    en: (brand, reason) => `${brand} notice: ${reason}`,
    th: (brand, reason) => `${brand} แจ้งเตือน: ${reason}`,
    vi: (brand, reason) => `${brand} thông báo: ${reason}`,
  };

/** Same normalisation the #3052 client map used. */
export function partnerNoteKey(note: string): string {
  return note.trim().toLowerCase().replace(/\s+/g, ' ').replace(/\.+$/, '');
}

export type ClassifyRejectionReasonInput = {
  readonly note?: unknown;
  readonly status?: unknown;
  /** Admin / DB overrides keyed by partnerNoteKey. */
  readonly overrides?: Readonly<
    Partial<Record<string, ConversionRejectionReasonType>>
  >;
};

export type ClassifyRejectionReasonResult = {
  readonly type: ConversionRejectionReasonType;
  /** True when the note had content we could not sort — queue for the team. */
  readonly unmapped: boolean;
  readonly noteKey: string;
};

function rejectedStatus(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase();
}

function isRejectedStatus(status: string): boolean {
  return (
    status === 'rejected' ||
    status === 'failed' ||
    status === 'cancelled' ||
    status === 'declined' ||
    status === 'reversed'
  );
}

/**
 * Classify a partner note (and optional status) into a reason type.
 *
 * Empty notes: status fallback if known, else `other` and not unmapped (there
 * is nothing for the team to map).
 * Known / keyword / override hits: typed, not unmapped.
 * Other non-empty notes: `other` AND unmapped so they land on the team list.
 */
export function classifyRejectionReason(
  input: ClassifyRejectionReasonInput,
): ClassifyRejectionReasonResult {
  const note =
    typeof input.note === 'string' ? input.note : String(input.note ?? '');
  const noteKey = partnerNoteKey(note);
  const status = rejectedStatus(input.status);

  if (noteKey && input.overrides?.[noteKey]) {
    return {
      type: input.overrides[noteKey]!,
      unmapped: false,
      noteKey,
    };
  }

  if (noteKey && KNOWN_NOTE_TYPES[noteKey]) {
    return {
      type: KNOWN_NOTE_TYPES[noteKey]!,
      unmapped: false,
      noteKey,
    };
  }

  if (noteKey) {
    for (const rule of NOTE_KEYWORD_RULES) {
      if (rule.pattern.test(noteKey)) {
        return { type: rule.type, unmapped: false, noteKey };
      }
    }
    return { type: 'other', unmapped: true, noteKey };
  }

  if (STATUS_FALLBACK_TYPES[status]) {
    return {
      type: STATUS_FALLBACK_TYPES[status]!,
      unmapped: false,
      noteKey: '',
    };
  }

  return {
    type: 'other',
    unmapped: false,
    noteKey: '',
  };
}

/** True when a conversion status should carry a rejection reason type. */
export function shouldStampRejectionReasonType(status: unknown): boolean {
  return isRejectedStatus(rejectedStatus(status));
}

export function rejectionReasonLabel(
  type: ConversionRejectionReasonType,
  locale: string | null | undefined = DEFAULT_USER_LOCALE,
): string {
  const loc = normalizeUserLocale(locale);
  return REASON_COPY[loc][type] ?? REASON_COPY.en[type];
}

/**
 * Member line decided on the server (#3131): "<Brand> notice: <reason>".
 * Brand is the admin display name when present; falls back to the network title.
 */
export function formatRejectionNotice(input: {
  readonly brand: unknown;
  readonly type: ConversionRejectionReasonType;
  readonly locale?: string | null;
}): string {
  const loc = normalizeUserLocale(input.locale);
  const brand = String(input.brand ?? '')
    .trim()
    .replace(/\s*-\s*CPS\s*$/i, '')
    .trim();
  const brandLabel = brand || 'Store';
  const reason = rejectionReasonLabel(input.type, loc);
  return NOTICE_TEMPLATE[loc](brandLabel, reason);
}

export function resolveMemberRejectionFields(input: {
  readonly status: unknown;
  readonly note?: unknown;
  readonly brand?: unknown;
  readonly locale?: string | null;
  readonly storedType?: unknown;
  readonly overrides?: ClassifyRejectionReasonInput['overrides'];
}): {
  readonly rejection_reason_type: ConversionRejectionReasonType | null;
  readonly rejection_notice: string | null;
} {
  if (!shouldStampRejectionReasonType(input.status)) {
    return { rejection_reason_type: null, rejection_notice: null };
  }
  const type = isConversionRejectionReasonType(input.storedType)
    ? input.storedType
    : classifyRejectionReason({
        note: input.note,
        status: input.status,
        overrides: input.overrides,
      }).type;
  return {
    rejection_reason_type: type,
    rejection_notice: formatRejectionNotice({
      brand: input.brand,
      type,
      locale: input.locale,
    }),
  };
}
