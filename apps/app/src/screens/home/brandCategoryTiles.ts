/**
 * The four curated category tiles under Top Brands, matching the explore bar.
 *
 * All four ALWAYS render. They previously showed a cluster of three real brand
 * logos, so an empty tile was dropped — but BrandCategorySection now renders only
 * a glyph plus the label (no logos, no cashback), which made that filter
 * vestigial and actively harmful: the tiles are derived from the home grid's
 * first page (BRAND_CATALOG_PAGE_LIMIT = 20 offers), so a sparse category simply
 * falls off that window as the catalogue grows. Production had exactly 3
 * Electronics offers out of 115 — at catalogue positions 30/39/44 — so the
 * Electronics card silently vanished with no code change and no data error.
 *
 * `brandCount`, `logos` and `topCashback` are still computed for callers that
 * want to rank or preview a category; they no longer gate visibility.
 *
 * Fed from the same catalogue the home grid already loads, so this adds no fetch.
 */
import type { LiveCompactBrandCard } from "@mobile/account/brandCatalogResource";
import { isFixedAmountRate } from "@mobile/api/offerCashbackFormat";

export const BRAND_CATEGORY_TILE_LOGO_COUNT = 3;

type BrandCategoryDefinition = {
  readonly id: string;
  readonly label: string;
  /** Lowercase substrings matched against an offer's `categories` field. */
  readonly terms: readonly string[];
};

// #501 — ordered to match the explore-bar category taxonomy
// (webDesktopHeaderNavItems: … Fashion, Travel, Electronics, Health & Beauty).
export const BRAND_CATEGORY_DEFINITIONS: readonly BrandCategoryDefinition[] = [
  { id: "fashion", label: "Fashion", terms: ["fashion"] },
  { id: "travel", label: "Travel", terms: ["travel"] },
  { id: "electronics", label: "Electronics", terms: ["electronic"] },
  { id: "health-beauty", label: "Health & Beauty", terms: ["beauty", "health"] },
];

export type BrandCategoryLogo = {
  readonly logoUri?: string;
  readonly tint: string;
};

export type BrandCategoryTile = {
  readonly brandCount: number;
  readonly href: string;
  readonly id: string;
  readonly label: string;
  /**
   * Always BRAND_CATEGORY_TILE_LOGO_COUNT slots so every card keeps the same
   * three-cell grid. `null` is an intentional blank — the cluster must not
   * stretch one logo across the whole row.
   */
  readonly logos: readonly (BrandCategoryLogo | null)[];
  /** Formatted like the brand cards ("9.8%"), or "" when nothing is curated. */
  readonly topCashback: string;
};

export function brandCategoryHref(label: string): string {
  return `/category/${encodeURIComponent(label)}`;
}

/** A card's cashback as a percent; a fixed amount ("USD 17.64") is not one (#3129). */
function parseCashback(value: string): number {
  if (isFixedAmountRate(value)) return 0;
  const parsed = Number.parseFloat(String(value).replace(/[^0-9.]/g, ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

function matchesCategory(card: LiveCompactBrandCard, terms: readonly string[]): boolean {
  const normalized = card.category.toLowerCase();
  return terms.some((term) => normalized.includes(term));
}

export function resolveBrandCategoryTiles(
  cards: readonly LiveCompactBrandCard[],
): BrandCategoryTile[] {
  // No catalogue at all (still loading, or the fetch failed) means there is
  // nothing to categorise, so the section stays hidden rather than flashing four
  // cards. This is deliberately NOT the same as "this category has no brands on
  // the loaded page", which must still render its tile.
  if (cards.length === 0) {
    return [];
  }

  return BRAND_CATEGORY_DEFINITIONS.map((definition) => {
    const matched = cards.filter((card) => matchesCategory(card, definition.terms));
    const topCashback = matched.reduce(
      (best, card) => Math.max(best, parseCashback(card.cashback)),
      0,
    );

    return {
      brandCount: matched.length,
      href: brandCategoryHref(definition.label),
      id: definition.id,
      label: definition.label,
      logos: Array.from({ length: BRAND_CATEGORY_TILE_LOGO_COUNT }, (_, index) => {
        const card = matched[index];
        return card ? { logoUri: card.logoUri, tint: card.tint } : null;
      }),
      topCashback: topCashback > 0 ? `${topCashback}%` : "",
    };
  });
}
