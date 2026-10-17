import type { TopBrandCard } from "@mobile/account/topBrandResource";
import type { CatalogBrand } from "@mobile/api/catalogMapper";

/** The bank apps' favourites row holds four, then the add button. */
export const HOME_FAVORITE_SHOPS_MAX = 4;
export const ADD_FAVORITE_HREF = "/brand";

export type FavoriteShopChip = {
  readonly id: string;
  readonly name: string;
  readonly logoUri?: string;
  readonly tint: string;
  readonly href: string;
};

/**
 * The member's saved shops for the Home row: the server's own favourites list
 * when there is one (backend), else the Top Brands cards the member hearted
 * (the cards Home already shows, so a heart there lands here at once).
 */
export function resolveFavoriteShopChips(
  favoriteBrands: readonly CatalogBrand[] | null,
  favoriteIds: readonly string[],
  topBrands: readonly TopBrandCard[],
): readonly FavoriteShopChip[] {
  const chips: FavoriteShopChip[] = favoriteBrands
    ? favoriteBrands.map((brand) => ({
        id: brand.id,
        name: brand.name,
        logoUri: brand.logo,
        tint: brand.tint,
        href: brand.href,
      }))
    : topBrands
        .filter((card) => card.id !== undefined && favoriteIds.includes(card.id))
        .map((card) => ({
          id: card.id as string,
          name: card.brand,
          logoUri: card.logoUri || undefined,
          tint: card.tint,
          href: card.href ?? ADD_FAVORITE_HREF,
        }));
  return chips.slice(0, HOME_FAVORITE_SHOPS_MAX);
}
