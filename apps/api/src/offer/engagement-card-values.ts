import {
  isDisplayablePromoValue,
  type EngagementPromoValue,
} from '@gogocash/contracts';

import { resolveCustomerOfferName } from './offer-display-name';
import { parseOptionalNumber } from './public-coupon-eligibility';

/**
 * The card values the v2 engagement surfaces share: the "More from GoGoCash"
 * feed (S13) and the Flash Sale bar and page (S14) can show the same coupon,
 * and must then print the same promo tag and the same brand name. Both map
 * their rows through these functions only.
 */

const CARD_TEXT_MAX_CHARS = 160;
const CURRENCY_PATTERN = /^[A-Z]{3}$/;

type Row = Record<string, unknown>;

/** Trimmed text capped at 160 characters (code points), or ''. */
export function boundedCardText(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  const chars = Array.from(trimmed);
  return chars.length > CARD_TEXT_MAX_CHARS
    ? chars.slice(0, CARD_TEXT_MAX_CHARS).join('').trimEnd()
    : trimmed;
}

/** An upper-cased ISO 4217 code, or null. */
export function isoCurrency(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return CURRENCY_PATTERN.test(text) ? text : null;
}

/**
 * A plain decimal with at most two fractional digits -> integer hundredths,
 * parsed from the digits rather than through binary floating point. Commas are
 * read as thousands separators. Anything else (exponents, three decimals,
 * words, zero or negative) is `null`: a money figure is never rounded into
 * existence.
 */
export function decimalToMinor(value: unknown): number | null {
  let text: string;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    text = String(value);
  } else if (typeof value === 'string') {
    text = value.trim().replace(/,/g, '');
  } else {
    return null;
  }
  const match = text.match(/^(\d{1,12})(?:\.(\d{1,2}))?$/);
  if (!match) return null;
  const minor =
    Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}

/**
 * The coupon's real discount as a promo tag, or null. Percent is sent as
 * stored; cash is integer hundredths (`decimalToMinor`) with its stored ISO
 * 4217 currency. A missing type or currency is null rather than a guess, and
 * `isDisplayablePromoValue` keeps "0% off" and "฿0" off every card.
 */
export function couponPromoValue(coupon: Row): EngagementPromoValue | null {
  let value: EngagementPromoValue | null = null;
  if (coupon.discount_type === 'percent') {
    const percent = parseOptionalNumber(coupon.discount);
    value = percent === null ? null : { type: 'percent', percent };
  } else if (coupon.discount_type === 'cash') {
    const amountMinor = decimalToMinor(coupon.discount);
    const currency = isoCurrency(coupon.discount_currency);
    value =
      amountMinor !== null && currency
        ? { type: 'cash', amountMinor, currency }
        : null;
  }
  return isDisplayablePromoValue(value) ? value : null;
}

/**
 * The name a card shows for a brand: the linked, enabled Brand's
 * `brand_name` first (the same Brand that supplies the card's logo and
 * cover), then the offer's display name, then its catalogue name — the last
 * two without partner programme text ("Adidas MY - CPS" -> "Adidas", #2839),
 * exactly as the browse and shop reads show them. '' when none is usable, and
 * the caller drops the card.
 */
export function engagementBrandName(offer: Row, brand?: Row | null): string {
  const text = (value: unknown) =>
    typeof value === 'string' ? value : undefined;
  return boundedCardText(
    resolveCustomerOfferName({
      brandName: text(brand?.brand_name),
      offer_name_display: text(offer.offer_name_display),
      offer_name: text(offer.offer_name),
    }),
  );
}
