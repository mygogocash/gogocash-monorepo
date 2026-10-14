// Verbatim ports of the pure Nest functions GET /admin/landing-rails runs:
// apps/api/src/offer/top-brand.contract.ts:1-112 and
// apps/api/src/offer/landing-rail.contract.ts:10-16,97-160. Behaviour must stay
// identical: test/landing-rails-parity.spec.ts compares every export with
// Nest's own module.
// Not exported: Nest exports MAX_LANDING_RAIL_BRANDS as an alias of it, which knip reports as a duplicate export.
const MAX_TOP_BRANDS = 16;
export const MAX_LANDING_RAIL_BRANDS = MAX_TOP_BRANDS;
export const MAX_LANDING_RAILS = 12;
export const DEFAULT_LANDING_RAIL_CARD_VARIANT = "brandLogoBadge";

export type TopBrandDevice = "desktop" | "mobile";
export type TopBrandEntryLike = { offerId?: unknown; cashback?: unknown };
export type TopBrandConfigLike = {
  brands?: TopBrandEntryLike[] | null;
  brandsDesktop?: TopBrandEntryLike[] | null;
  brandsMobile?: TopBrandEntryLike[] | null;
};
export type LandingRailConfigLike = TopBrandConfigLike & {
  railId?: unknown;
  title?: unknown;
  emoji?: unknown;
  link?: unknown;
  cardVariant?: unknown;
  position?: unknown;
  enabled?: unknown;
};
export type NormalizedLandingRailMeta = {
  railId: string;
  title: string;
  emoji: string;
  link: string;
  cardVariant: string;
  position: number;
  enabled: boolean;
};

export function normalizeTopBrandEntries(
  entries: TopBrandEntryLike[] | null | undefined,
): { offerId: string; cashback: string }[] {
  const seen = new Set<string>();
  const normalized: { offerId: string; cashback: string }[] = [];
  for (const entry of entries ?? []) {
    const offerId = String(entry?.offerId ?? "").trim();
    if (!offerId || seen.has(offerId)) continue;
    seen.add(offerId);
    normalized.push({ offerId, cashback: "" });
    if (normalized.length >= MAX_TOP_BRANDS) break;
  }
  return normalized;
}

export function resolveDeviceBrandEntries(
  config: TopBrandConfigLike | null | undefined,
  device: TopBrandDevice,
): { offerId: string; cashback: string }[] {
  if (!config) return [];
  const deviceKey = device === "desktop" ? "brandsDesktop" : "brandsMobile";
  const deviceEntries = config[deviceKey];
  if (deviceEntries !== undefined && deviceEntries !== null) {
    return normalizeTopBrandEntries(deviceEntries);
  }
  return normalizeTopBrandEntries(config.brands);
}

type OfferCashbackSource = {
  commission_store?: unknown;
  commissions?: unknown;
};

function parsePercent(value: unknown): number | null {
  if (value == null) return null;
  const match = String(value)
    .trim()
    .match(/([\d.]+)\s*%/);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function bestPartnerPercent(commissions: unknown): number {
  if (!Array.isArray(commissions)) return 0;

  let best = 0;
  for (const row of commissions) {
    const values =
      row != null && typeof row === "object" && !Array.isArray(row) ? Object.values(row as Record<string, unknown>) : [row];
    for (const value of values) {
      const percent = parsePercent(value);
      if (percent != null) best = Math.max(best, percent);
    }
  }
  return best;
}

function formatPercent(value: number): string {
  // #3106: cut to 2 decimals, never round (partner × 0.7 display).
  const cut = Math.trunc(Number((value * 100).toFixed(6))) / 100;
  return `${cut}%`;
}

/** The customer-facing rate from the offer's cast commission_store and commissions (top-brand.contract.ts:98-112). */
export function resolveOfferCashbackLabel(offer: OfferCashbackSource | null | undefined): string {
  if (!offer) return "";

  const storeRate = Number(String(offer.commission_store ?? "").replace(/%/g, ""));
  if (Number.isFinite(storeRate) && storeRate > 0) {
    return formatPercent(storeRate);
  }

  const partnerRate = bestPartnerPercent(offer.commissions);
  return partnerRate > 0 ? formatPercent(partnerRate * 0.7) : "";
}

export function normalizeLandingRailId(value: unknown): string {
  const slug = String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-");
  const withoutLeadingDash = slug.startsWith("-") ? slug.slice(1) : slug;
  return withoutLeadingDash.endsWith("-") ? withoutLeadingDash.slice(0, -1) : withoutLeadingDash;
}

function toTrimmedString(value: unknown): string {
  return String(value ?? "").trim();
}

function toPosition(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function toEnabled(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === "boolean") return value;
  const normalized = toTrimmedString(value).toLowerCase();
  return !(normalized === "false" || normalized === "0" || normalized === "no");
}

export function normalizeLandingRailMeta(
  rail: LandingRailConfigLike | null | undefined,
  index = 0,
): NormalizedLandingRailMeta {
  return {
    railId: normalizeLandingRailId(rail?.railId),
    title: toTrimmedString(rail?.title),
    emoji: toTrimmedString(rail?.emoji),
    link: toTrimmedString(rail?.link),
    cardVariant: toTrimmedString(rail?.cardVariant) || DEFAULT_LANDING_RAIL_CARD_VARIANT,
    position: toPosition(rail?.position, index),
    enabled: toEnabled(rail?.enabled),
  };
}

/** Stable sort by numeric position, then the slugged railId with localeCompare, exactly as Nest sorts. Keep localeCompare: it agrees with code-unit order on slugs (test P-collation). */
export function sortLandingRails<T extends { position?: unknown; railId?: unknown }>(rails: readonly T[]): T[] {
  return [...(rails ?? [])].sort((a, b) => {
    const posA = toPosition(a?.position, 0);
    const posB = toPosition(b?.position, 0);
    if (posA !== posB) return posA - posB;
    return normalizeLandingRailId(a?.railId).localeCompare(normalizeLandingRailId(b?.railId));
  });
}
