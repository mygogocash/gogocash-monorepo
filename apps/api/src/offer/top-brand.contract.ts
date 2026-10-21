import {
  memberCashbackRate,
  type MemberCashbackFields,
} from './member-cashback-rate';

export const MAX_TOP_BRANDS = 30;

export type TopBrandDevice = 'desktop' | 'mobile';

export type TopBrandEntryLike = {
  offerId?: unknown;
  cashback?: unknown;
};

export type TopBrandConfigLike = {
  brands?: TopBrandEntryLike[] | null;
  brandsDesktop?: TopBrandEntryLike[] | null;
  brandsMobile?: TopBrandEntryLike[] | null;
};

/**
 * Normalize curated top-brand identities: trim, drop empties/dupes, cap at
 * MAX_TOP_BRANDS. Cashback is never trusted at write time.
 */
export function normalizeTopBrandEntries(
  entries: TopBrandEntryLike[] | null | undefined,
): { offerId: string; cashback: string }[] {
  const seen = new Set<string>();
  const normalized: { offerId: string; cashback: string }[] = [];
  for (const entry of entries ?? []) {
    const offerId = String(entry?.offerId ?? '').trim();
    if (!offerId || seen.has(offerId)) continue;
    seen.add(offerId);
    normalized.push({ offerId, cashback: '' });
    if (normalized.length >= MAX_TOP_BRANDS) break;
  }
  return normalized;
}

/**
 * Resolve the ordered list for a device. Prefer the device-specific array when
 * present (including empty = intentionally cleared). Fall back to legacy
 * `brands` when the device field is absent/undefined (pre-Phase-2 docs).
 */
export function resolveDeviceBrandEntries(
  config: TopBrandConfigLike | null | undefined,
  device: TopBrandDevice,
): { offerId: string; cashback: string }[] {
  if (!config) return [];
  const deviceKey = device === 'desktop' ? 'brandsDesktop' : 'brandsMobile';
  const deviceEntries = config[deviceKey];
  if (deviceEntries !== undefined && deviceEntries !== null) {
    return normalizeTopBrandEntries(deviceEntries);
  }
  return normalizeTopBrandEntries(config.brands);
}

/**
 * Resolve the customer-facing rate from live offer economics.
 *
 * #3129 (founder decision, 2026-10-21): the member rate only, by the same
 * rule as the app (`memberCashbackRate`, see `member-cashback-rate.ts`):
 * `commission_store` above 0, or the member's product-type rows. Without a
 * member rate the label is '' (no figure). The partner's `commissions` are
 * never read, so the label is never the partner's rate or 70% of it.
 */
export function resolveOfferCashbackLabel(
  offer: MemberCashbackFields | null | undefined,
): string {
  if (!offer) return '';
  return memberCashbackRate(offer) ?? '';
}
