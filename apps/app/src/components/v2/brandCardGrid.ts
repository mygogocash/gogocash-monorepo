import {
  type BrandCardScaleOptions,
  fitBrandCardColumns,
  getBrandCardLargeHeight,
  PHONE_CARD_SCALE,
} from "@mobile/components/brandCardMetrics";
import { v2Space } from "@mobile/theme/v2Tokens";

/*
 * Home's Top Brands template on other v2 grids (owner 2026-09-27: "use the
 * brand card the same template as the home page"). The Flash Sale page and the
 * More from GoGoCash feed draw their brand items with the shared BrandCard "L",
 * sized exactly as HomeV2TopBrandsRail sizes it, beside their own promo cards.
 */

/** Card and row gap of Home's Top Brands grid. */
export const BRAND_CARD_GRID_GAP = v2Space.sm;

/**
 * BrandCard "L" size for a two-up grid `contentWidth` wide, as on Home.
 *
 * `fontScale` is the OS text multiplier (`useWindowDimensions().fontScale`):
 * like Home's Top Brands, the card grows so its name and cashback rate are
 * never clipped at large text (200% device pass 2026-09-27). The width never
 * changes, every brand card in the grid gets the same height, and omitted or
 * 1 is today's exact card.
 */
export function brandCardGridMetrics(
  contentWidth: number,
  { fontScale }: Pick<BrandCardScaleOptions, "fontScale"> = {},
): {
  readonly cardWidth: number;
  readonly cardHeight: number;
} {
  const { cardWidth } = fitBrandCardColumns({
    contentWidth,
    gap: BRAND_CARD_GRID_GAP,
    maxColumns: 2,
    minColumns: 2,
    size: "L",
  });
  return {
    cardWidth,
    cardHeight: getBrandCardLargeHeight(cardWidth, { ...PHONE_CARD_SCALE, fontScale }),
  };
}

/**
 * Two-up rows in which a brand card only ever sits beside another brand card.
 * BrandCard "L" has a fixed height from its own metrics while promo cards grow
 * with their text, so a mixed row could never be one height.
 *
 * Each kind keeps its order, and each row sits where its first card was. A
 * lone card waits in its half row for the next card of its kind, so appending
 * a page fills that gap in place and never moves a row above it.
 */
export function pairGridRows<T>(items: readonly T[], isBrand: (item: T) => boolean): T[][] {
  const rows: T[][] = [];
  let waitingBrand: T[] | null = null;
  let waitingOther: T[] | null = null;
  for (const item of items) {
    const brand = isBrand(item);
    const waiting = brand ? waitingBrand : waitingOther;
    if (waiting) {
      waiting.push(item);
      if (brand) waitingBrand = null;
      else waitingOther = null;
      continue;
    }
    const row = [item];
    rows.push(row);
    if (brand) waitingBrand = row;
    else waitingOther = row;
  }
  return rows;
}
