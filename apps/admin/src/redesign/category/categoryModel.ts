import {
  CATEGORY_ICON_KEYS,
  CATEGORY_ICON_LABELS,
  type CategoryIconKey,
} from "@gogocash/contracts";

import type { ResCategoryList } from "@/types/category";

/** Board page 33: ten glyphs for the picker (contracts keep the full set). */
export const CATEGORY_BOARD_ICON_KEYS = CATEGORY_ICON_KEYS.slice(
  0,
  10,
) as readonly CategoryIconKey[];

export type CategoryListRow = {
  id: string;
  name: string;
  iconKey: CategoryIconKey | null;
  iconSrc: string | null;
  bannerSrc: string | null;
  hasBanner: boolean;
};

export function categoryIconLabel(key: CategoryIconKey): string {
  return CATEGORY_ICON_LABELS[key];
}

export function buildCategoryListRow(
  category: ResCategoryList,
): CategoryListRow {
  const iconKey =
    typeof category.icon_key === "string" ? category.icon_key : null;
  return {
    id: category._id,
    name: category.name?.trim() || "Untitled category",
    iconKey: iconKey as CategoryIconKey | null,
    iconSrc: category.image?.trim() || null,
    bannerSrc: category.banner?.trim() || null,
    hasBanner: Boolean(category.banner?.trim()),
  };
}

export function countMissingBanners(
  categories: readonly ResCategoryList[],
): number {
  return categories.filter((row) => !String(row.banner ?? "").trim()).length;
}

/** Case-insensitive name clash against the loaded list (board 1C). */
export function categoryNameAlreadyUsed(
  name: string,
  categories: readonly ResCategoryList[],
  exceptId?: string,
): boolean {
  const needle = name.trim().toLowerCase();
  if (!needle) return false;
  return categories.some((row) => {
    if (exceptId && row._id === exceptId) return false;
    return (
      String(row.name ?? "")
        .trim()
        .toLowerCase() === needle
    );
  });
}

/** Banner upload rules from the board copy (client gate before upload). */
export const CATEGORY_BANNER_MAX_BYTES = 2 * 1024 * 1024;
export const CATEGORY_BANNER_HINT =
  "1216 × 400 px or bigger, under 2 MB. The same banner in every country.";

export const CATEGORY_BANNER_TYPES = [
  "image/webp",
  "image/png",
  "image/jpeg",
] as const;
