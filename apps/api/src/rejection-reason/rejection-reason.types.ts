/**
 * Runtime copy of `@gogocash/contracts` rejection-reason-types (#3131).
 * Duplicated because the API's SWC build cannot load that source-consumed
 * package at runtime. `rejection-reason.contract-parity.spec.ts` fences drift.
 */

export const REJECTION_REASON_TYPES = [
  'cancelled_or_returned',
  'another_link',
  'item_no_earn',
  'shop_cant_find',
  'repeat',
  'other',
] as const;

export type RejectionReasonType = (typeof REJECTION_REASON_TYPES)[number];

export function isRejectionReasonType(
  value: unknown,
): value is RejectionReasonType {
  return (
    typeof value === 'string' &&
    (REJECTION_REASON_TYPES as readonly string[]).includes(value)
  );
}

export type RejectionNoticeLocale = 'en' | 'th' | 'vi';

export const REJECTION_REASON_LABELS: Readonly<
  Record<RejectionReasonType, Readonly<Record<RejectionNoticeLocale, string>>>
> = {
  cancelled_or_returned: {
    en: 'cancelled or returned',
    th: 'ยกเลิกหรือคืนสินค้า',
    vi: 'đã hủy hoặc trả hàng',
  },
  another_link: {
    en: 'bought through another link',
    th: 'ซื้อผ่านลิงก์อื่น',
    vi: 'mua qua liên kết khác',
  },
  item_no_earn: {
    en: "item doesn't earn cashback",
    th: 'รายการนี้ไม่ได้รับแคชแบ็ก',
    vi: 'sản phẩm không được hoàn tiền',
  },
  shop_cant_find: {
    en: "shop can't find the order",
    th: 'ร้านค้าไม่พบคำสั่งซื้อ',
    vi: 'cửa hàng không tìm thấy đơn',
  },
  repeat: {
    en: 'repeat order',
    th: 'คำสั่งซื้อซ้ำ',
    vi: 'đơn trùng lặp',
  },
  other: {
    en: 'the store did not confirm this order',
    th: 'ร้านค้าไม่ยืนยันคำสั่งซื้อนี้',
    vi: 'cửa hàng không xác nhận đơn này',
  },
};

export const REJECTION_NOTICE_CONNECTOR: Readonly<
  Record<RejectionNoticeLocale, string>
> = {
  en: 'notice',
  th: 'แจ้ง',
  vi: 'thông báo',
};

const REJECTION_NOTICE_FALLBACK_BRAND: Readonly<
  Record<RejectionNoticeLocale, string>
> = {
  en: 'Shop',
  th: 'ร้านค้า',
  vi: 'Cửa hàng',
};

export function normalizeRejectionNoticeLocale(
  value: string | null | undefined,
): RejectionNoticeLocale {
  if (typeof value !== 'string') return 'en';
  const primary = value.trim().toLowerCase().split(/[-_]/)[0];
  if (primary === 'th' || primary === 'vi' || primary === 'en') return primary;
  return 'en';
}

export function formatRejectionNotice(input: {
  brand: string;
  reasonType: RejectionReasonType;
  locale: RejectionNoticeLocale;
}): string {
  const brand =
    input.brand.trim() || REJECTION_NOTICE_FALLBACK_BRAND[input.locale];
  const connector = REJECTION_NOTICE_CONNECTOR[input.locale];
  const reason = REJECTION_REASON_LABELS[input.reasonType][input.locale];
  return `${brand} ${connector}: ${reason}`;
}
