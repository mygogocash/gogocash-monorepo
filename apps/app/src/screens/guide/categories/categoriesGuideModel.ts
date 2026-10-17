import { filterDirectoryStores, type CategoryDirectoryCard } from "@mobile/account/directoryCatalogResource";
import type { BrandDirectoryStore } from "@mobile/screens/discovery/discoveryTypes";

/** How many shop logos a category row shows. */
export const ROW_LOGOS = 3;

export type CategoryGuideRow = CategoryDirectoryCard & {
  count: number;
  logos: readonly { brand: string; logoUri: string }[];
};

/**
 * Categories, design B (owner, 2026-10-10): each of today's categories with its
 * shop count and its first shops in All shops' default order (highest cashback
 * first), matched the way the shop list matches a category.
 */
export function categoryGuideRows(
  cards: readonly CategoryDirectoryCard[],
  stores: readonly BrandDirectoryStore[],
): CategoryGuideRow[] {
  return cards.map((card) => {
    const shops = filterDirectoryStores({ category: card.title, sortBy: "highest_cashback", stores });
    return {
      ...card,
      count: shops.length,
      logos: shops.slice(0, ROW_LOGOS).map(({ brand, logoUri }) => ({ brand, logoUri })),
    };
  });
}

/**
 * Today's category search, also matching the name the member sees: today's
 * filter compares the English name only, so Thai words found nothing (owner,
 * 2026-10-10: "fix thai search"). New page only.
 */
export function matchCategories(
  cards: readonly CategoryDirectoryCard[],
  query: string,
  translate: (words: string) => string,
): CategoryDirectoryCard[] {
  const words = query.trim().toLowerCase();
  if (!words) return [...cards];
  return cards.filter((card) =>
    [card.title, translate(card.title)].some((name) => name.toLowerCase().includes(words)),
  );
}
