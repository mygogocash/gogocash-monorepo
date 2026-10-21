import { Types } from 'mongoose';
import type { FlashSaleItem } from '@gogocash/contracts';

import { projectIntegrationWithBrandPresentation } from 'src/brand/brand-presentation';
import type { Brand } from 'src/brand/schemas/brand.schema';
import {
  couponPromoValue,
  engagementBrandName,
} from 'src/offer/engagement-card-values';
import type { Offer } from 'src/offer/schemas/offer.schema';
import { resolveOfferCashbackLabel } from 'src/offer/top-brand.contract';

/**
 * Row -> Flash Sale card mapping. Every card is built field by field from an
 * allowlist, so nothing a stored row carries (voucher code, tracking link,
 * partner destination, competitor rates) can reach the payload by accident.
 * The projections below keep those fields out of memory in the first place.
 */

/**
 * Coupon fields the public read loads: what `isPublicCouponEligible` needs
 * plus what the card shows. Deliberately NOT `PUBLIC_COUPON_SELECT`, which
 * carries the voucher `code` for the shop page.
 */
export const FLASH_SALE_COUPON_SELECT = [
  '_id',
  'name',
  'offer_id',
  'discount',
  'discount_type',
  'discount_currency',
  'start_date',
  'end_date',
  'start_time',
  'end_time',
  'quantity',
  'quantity_used',
  'unlimited_amount_enabled',
  'disabled',
].join(' ');

/**
 * Offer fields for the brand name, logo and cover, the linked Brand, the
 * shop-detail gate (`source`, `offer_id`, `merchant_id`) and the brand card's
 * member rate (`commission_store`, `product_type`: what
 * `resolveOfferCashbackLabel` reads, #3129). No partner `commissions`, no
 * `tracking_link`, no `competitor_rates`.
 */
export const FLASH_SALE_OFFER_SELECT = [
  '_id',
  'brand_id',
  'source',
  'offer_id',
  'merchant_id',
  'offer_name',
  'offer_name_display',
  'commission_store',
  'product_type',
  'logo',
  'logo_desktop',
  'logo_mobile',
  'logo_circle',
  'logo_asset',
  'banner',
  'banner_mobile',
  'banner_asset',
].join(' ');

const MAX_MEDIA_URL_LENGTH = 2048;
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

type Row = Record<string, unknown>;

function trimmed(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** An ObjectId (or its hex string) as lower-case hex, or null. */
export function objectIdHex(value: unknown): string | null {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string' && OBJECT_ID_HEX.test(value.trim())) {
    return value.trim().toLowerCase();
  }
  return null;
}

/**
 * An image URL the app may put in an `<Image>`: https, no embedded
 * credentials, bounded length. Anything else (http, `javascript:`, data URIs,
 * bare Drive ids, relative paths) becomes null and the app draws its tint +
 * logo fallback, which is the honest empty state.
 */
export function flashSaleMediaUrl(value: unknown): string | null {
  const text = trimmed(value);
  if (!text || text.length > MAX_MEDIA_URL_LENGTH) return null;
  try {
    const url = new URL(text);
    if (url.protocol !== 'https:' || url.username || url.password) {
      return null;
    }
    return text;
  } catch {
    return null;
  }
}

/**
 * Logo and cover through the same Brand presentation every other public read
 * uses (the home feed, the shop page): the linked Brand's assets first, the
 * offer's legacy media as fallback, and only URLs on the GoGoCash media host.
 * A partner, affiliate-network or tracker URL becomes null, so no card makes
 * a member's device fetch from a third-party host.
 */
function brandMedia(
  offer: Row,
  brand: Row | undefined,
): Pick<FlashSaleItem, 'logoUrl' | 'imageUrl'> {
  const projected = projectIntegrationWithBrandPresentation(
    (brand ?? {}) as unknown as Brand,
    offer as unknown as Offer,
  ) as unknown as Row;
  return {
    logoUrl: flashSaleMediaUrl(
      trimmed(projected.logo_circle) || trimmed(projected.logo),
    ),
    imageUrl: flashSaleMediaUrl(projected.banner),
  };
}

/**
 * A live coupon under its (already market-checked) parent offer. `brand` is
 * the parent's linked, enabled Brand, when it has one.
 */
export function toCouponFlashSaleItem(
  coupon: Row,
  offer: Row,
  brand?: Row,
): FlashSaleItem | null {
  const id = objectIdHex(coupon._id);
  const brandId = objectIdHex(offer._id);
  const name = engagementBrandName(offer, brand);
  const title = trimmed(coupon.name);
  if (!id || !brandId || !name || !title) return null;
  return {
    kind: 'coupon',
    id,
    brandId,
    brandName: name,
    ...brandMedia(offer, brand),
    title,
    value: couponPromoValue(coupon),
  };
}

/**
 * A brand (catalogue offer) card. There is no boosted rate in v1 and the
 * offer's cashback text is not a promo value, so `value` is always null. The
 * rate travels as `cashbackRate`: the same customer-facing label the home feed
 * sends (`resolveOfferCashbackLabel`), or null when the offer has none.
 */
export function toBrandFlashSaleItem(
  offer: Row,
  brand?: Row,
): FlashSaleItem | null {
  const id = objectIdHex(offer._id);
  const name = engagementBrandName(offer, brand);
  if (!id || !name) return null;
  return {
    kind: 'brand',
    id,
    brandId: id,
    brandName: name,
    ...brandMedia(offer, brand),
    title: name,
    value: null,
    cashbackRate: resolveOfferCashbackLabel(offer) || null,
  };
}
