import { getCategoryArtPalette } from "@mobile/theme/categoryColors";

import { resolveArtShapes, type ResolvedArt } from "../serviceArt/resolveServiceArt";

import { categoryArtShapes, resolveCategoryArtId, type CategoryArtId } from "./categoryArtShapes";

export type ResolvedCategoryArt = ResolvedArt & {
  readonly artId: CategoryArtId;
};

/**
 * Resolve a category's art to concrete colours through the same rules as the
 * service art (resolveArtShapes). Pure and theme-free: the art is identical in
 * light and dark and only the plate behind it re-tints (getCategoryTone).
 * Unknown keys draw the neutral "default" art.
 */
export function resolveCategoryArt(key: string): ResolvedCategoryArt {
  const artId = resolveCategoryArtId(key);
  return {
    artId,
    ...resolveArtShapes(categoryArtShapes(artId), getCategoryArtPalette(artId)),
  };
}
