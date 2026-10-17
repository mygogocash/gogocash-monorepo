import { resolveFavoriteOfferId } from "@mobile/account/resolveFavoriteOfferId";
import { deriveCatalogTint } from "@mobile/api/catalogMapper";
import type {
  ShopListStore,
  ShopListTranslate,
} from "@mobile/components/v2/shops/shopListV2Model";

/*
 * /favorite v2 (GoFood "My favorites" pattern mapped to GoGoCash truth).
 *
 * Pure rules only: which rows are saved, what the search keeps, which state
 * the list is in, and the band geometry. The screen renders; this decides.
 * There are no collections, dishes or "recent" claims here — GoGoCash has a
 * list of saved brands and nothing else.
 */

/**
 * One saved brand as both sources deliver it: the server favorites list
 * (CatalogBrand, #1414) and the fixture / catalog rows (webFavoriteBrandsPage).
 */
export type FavoriteBrandRow = {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly cashback: string;
  readonly href: string;
  readonly showGrabCoupon?: boolean;
  readonly expireInDays?: number | null;
  readonly logo?: string;
  readonly tint?: string;
};

/** Band body below the status bar (spec: 0 → safeTop + 136). */
export const FAVORITES_V2_BAND_BODY = 136;
/** How far the title card rises over the band's bottom edge. */
export const FAVORITES_V2_CARD_OVERLAP = 24;
/** Back circle offset below the safe-area top. */
export const FAVORITES_V2_BACK_TOP = 6;
/** Reading column on tablets; phones use the full width. */
export const FAVORITES_V2_CONTENT_MAX_WIDTH = 640;
/** Where Back lands when there is no history (a deep link to /favorite). */
export const FAVORITES_V2_BACK_FALLBACK = "/profile";

/** GoFood doodle band drawn from glyphs: 20dp on a 44dp pitch, ±12°. */
export const FAVORITES_V2_PATTERN = {
  glyph: 20,
  pitch: 44,
  rotate: 12,
  /** The pattern drifts at 0.3× the page's scroll speed. */
  parallax: 0.3,
  /** White glyph opacity per theme (12% light, 8% dark). */
  opacityLight: 0.12,
  opacityDark: 0.08,
} as const;

export function favoritesV2BandHeight(insetTop: number): number {
  const safeTop = Number.isFinite(insetTop) && insetTop > 0 ? insetTop : 0;
  return safeTop + FAVORITES_V2_BAND_BODY;
}

/** The id the heart toggles, resolved exactly as ShopRowV2's heart does. */
export function favoriteOfferIdFor(brand: Pick<FavoriteBrandRow, "id" | "href" | "name">): string {
  return resolveFavoriteOfferId({ id: brand.id, href: brand.href, brand: brand.name });
}

/**
 * The member's saved brands.
 *
 * Source is the existing savedBrands rule: the server's own favorites list
 * (#1414) when it has settled, else the catalog rows intersected with the
 * saved ids (fixtures mode, where the parity rows share ids with the demo
 * catalog).
 *
 * The server list is a snapshot taken when the provider fetched it, so rows
 * the member has un-hearted since are dropped here against the live ids —
 * that is what lets a row leave the list the moment its heart is tapped. A
 * toggle the server rejects rolls the id back and the row returns.
 */
export function resolveSavedBrands<T extends FavoriteBrandRow>({
  favoriteBrands,
  catalogBrands,
  favoriteIds,
}: {
  readonly favoriteBrands: readonly T[] | null;
  readonly catalogBrands: readonly T[];
  readonly favoriteIds: readonly string[];
}): T[] {
  const saved = new Set(favoriteIds);
  const source = favoriteBrands ?? catalogBrands.filter((brand) => saved.has(brand.id));
  const seen = new Set<string>();
  return source.filter((brand) => {
    const offerId = favoriteOfferIdFor(brand);
    if (!saved.has(offerId) || seen.has(offerId)) return false;
    seen.add(offerId);
    return true;
  });
}

/**
 * In-memory search over the saved list (founder call 2026-08-14: a real
 * control, filtered here because every saved brand is already loaded). Matches
 * the brand name, the English category and, when `tc` is given, the category
 * as the member reads it.
 */
export function filterSavedBrands<T extends Pick<FavoriteBrandRow, "name" | "category">>(
  brands: readonly T[],
  query: string,
  tc?: ShopListTranslate,
): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...brands];
  return brands.filter((brand) => {
    const category = brand.category ?? "";
    return (
      brand.name.toLowerCase().includes(needle) ||
      category.toLowerCase().includes(needle) ||
      (tc && category ? tc(category).toLowerCase().includes(needle) : false)
    );
  });
}

/**
 * The server favorites list has not settled yet. Only backend mode with an
 * API asks the server; everywhere else the list is known immediately, so a
 * skeleton would never end.
 */
export function isSavedListLoading({
  favoriteBrands,
  accountDataSource,
  apiUrl,
}: {
  readonly favoriteBrands: readonly unknown[] | null;
  readonly accountDataSource: string;
  readonly apiUrl?: string | null;
}): boolean {
  return favoriteBrands === null && accountDataSource === "backend" && Boolean(apiUrl);
}

export type SavedListState = "loading" | "empty" | "noMatch" | "list";

/**
 * Why the list shows what it shows (#1864). "noMatch" answers only a search
 * that narrowed a list which had something in it; a member with nothing saved
 * keeps the zero state (and its one line on how to fill it) while typing.
 */
export function resolveSavedListState({
  loading,
  savedCount,
  visibleCount,
}: {
  readonly loading: boolean;
  readonly savedCount: number;
  readonly visibleCount: number;
}): SavedListState {
  if (loading) return "loading";
  if (savedCount === 0) return "empty";
  if (visibleCount === 0) return "noMatch";
  return "list";
}

/** A saved brand as the v2 kit's row reads it. No field is invented. */
export function toFavoriteShopStore(brand: FavoriteBrandRow): ShopListStore {
  return {
    id: brand.id,
    brand: brand.name,
    cashback: brand.cashback,
    category: brand.category,
    href: brand.href,
    logoUri: brand.logo,
    tint: brand.tint ?? deriveCatalogTint(brand.name),
    showGrabCoupon: brand.showGrabCoupon,
    expireInDays: brand.expireInDays ?? null,
  };
}

export type BandGlyphKind = "heart" | "tag" | "bag" | "ticket";

const GLYPH_CYCLE: readonly BandGlyphKind[] = ["heart", "tag", "bag", "ticket"];

export type BandGlyph = {
  readonly key: string;
  readonly kind: BandGlyphKind;
  /** Top-left of the glyph box inside the pattern layer (dp). */
  readonly x: number;
  readonly y: number;
  readonly rotate: number;
};

/**
 * The doodle grid: a brick pattern (odd rows shift half a pitch) of four
 * glyphs cycling diagonally, alternately tilted ±12°. `overscanRows` extra
 * rows sit above the band so the 0.3× parallax never uncovers its top edge.
 */
export function buildBandGlyphGrid({
  width,
  height,
  overscanRows = 2,
  pitch = FAVORITES_V2_PATTERN.pitch,
  glyph = FAVORITES_V2_PATTERN.glyph,
  rotate = FAVORITES_V2_PATTERN.rotate,
}: {
  readonly width: number;
  readonly height: number;
  readonly overscanRows?: number;
  readonly pitch?: number;
  readonly glyph?: number;
  readonly rotate?: number;
}): BandGlyph[] {
  if (!(width > 0) || !(height > 0) || !(pitch > 0)) return [];
  const inset = (pitch - glyph) / 2;
  const rows = Math.ceil(height / pitch) + overscanRows;
  const columns = Math.ceil(width / pitch) + 1;
  const glyphs: BandGlyph[] = [];
  for (let row = 0; row < rows; row += 1) {
    const shift = row % 2 === 1 ? pitch / 2 : 0;
    for (let column = 0; column < columns; column += 1) {
      const x = column * pitch + shift - pitch / 2 + inset;
      if (x > width) continue;
      glyphs.push({
        key: `${row}-${column}`,
        kind: GLYPH_CYCLE[(row + column) % GLYPH_CYCLE.length],
        x,
        y: row * pitch + inset,
        rotate: (row + column) % 2 === 0 ? -rotate : rotate,
      });
    }
  }
  return glyphs;
}
