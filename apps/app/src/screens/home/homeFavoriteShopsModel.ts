import type { TopBrandCard } from "@mobile/account/topBrandResource";
import type { CatalogBrand } from "@mobile/api/catalogMapper";

/**
 * How many saved shops fit beside the add button without scrolling (the bank
 * apps' favourites row: four, then add). Up to this many, the row keeps its
 * drawn spread; past it, the row scrolls sideways (founder report 2026-11-08:
 * Home showed four at most and could not swipe). Layout only: the model never
 * drops a saved shop.
 */
export const HOME_FAVORITE_SHOPS_FIT = 4;
export const ADD_FAVORITE_HREF = "/brand";

export type FavoriteShopChip = {
  readonly id: string;
  readonly name: string;
  readonly logoUri?: string;
  readonly tint: string;
  readonly href: string;
};

/**
 * The member's saved shops for the Home row, every one of them, in order: the
 * server's own favourites list when there is one (backend), else the Top
 * Brands cards the member hearted (the cards Home already shows, so a heart
 * there lands here at once).
 */
export function resolveFavoriteShopChips(
  favoriteBrands: readonly CatalogBrand[] | null,
  favoriteIds: readonly string[],
  topBrands: readonly TopBrandCard[],
): readonly FavoriteShopChip[] {
  if (favoriteBrands) {
    return favoriteBrands.map((brand) => ({
      id: brand.id,
      name: brand.name,
      logoUri: brand.logo,
      tint: brand.tint,
      href: brand.href,
    }));
  }
  return topBrands
    .filter((card) => card.id !== undefined && favoriteIds.includes(card.id))
    .map((card) => ({
      id: card.id as string,
      name: card.brand,
      logoUri: card.logoUri || undefined,
      tint: card.tint,
      href: card.href ?? ADD_FAVORITE_HREF,
    }));
}

/** True when the row holds more shops than fit beside the add button, so it scrolls sideways. */
export function favoriteShopsOverflow(count: number): boolean {
  return count > HOME_FAVORITE_SHOPS_FIT;
}
