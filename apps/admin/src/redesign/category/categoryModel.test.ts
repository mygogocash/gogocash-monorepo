import { describe, expect, it } from "vitest";

import {
  FIXTURE_LIST,
  FIXTURE_NO_BANNER,
  FIXTURE_WITH_BANNER,
} from "./categoryFixtures";
import {
  buildCategoryListRow,
  categoryBrandCountLabel,
  categoryNameAlreadyUsed,
  countMissingBanners,
  orderCategoriesByIds,
  CATEGORY_BOARD_ICON_KEYS,
} from "./categoryModel";

describe("categoryModel", () => {
  it("exposes ten board icon keys", () => {
    expect(CATEGORY_BOARD_ICON_KEYS).toHaveLength(10);
  });

  it("builds list rows and counts missing banners", () => {
    const row = buildCategoryListRow(FIXTURE_NO_BANNER);
    expect(row.name).toBe("Food");
    expect(row.hasBanner).toBe(false);
    expect(row.brandCount).toBeNull();
    expect(countMissingBanners(FIXTURE_LIST)).toBe(1);
    expect(buildCategoryListRow(FIXTURE_WITH_BANNER).hasBanner).toBe(true);
  });

  it("attaches live brand counts when the summary is present", () => {
    const row = buildCategoryListRow(FIXTURE_WITH_BANNER, {
      "cat-fashion": 12,
    });
    expect(row.brandCount).toBe(12);
    expect(
      buildCategoryListRow(FIXTURE_NO_BANNER, { "cat-fashion": 12 }).brandCount,
    ).toBe(0);
    expect(categoryBrandCountLabel(1)).toBe("1 brand");
    expect(categoryBrandCountLabel(12)).toBe("12 brands");
  });

  it("orders categories by id list", () => {
    const ordered = orderCategoriesByIds(FIXTURE_LIST, [
      "cat-food",
      "cat-fashion",
    ]);
    expect(ordered.map((row) => row._id)).toEqual(["cat-food", "cat-fashion"]);
  });

  it("detects a name already used", () => {
    expect(categoryNameAlreadyUsed("fashion", FIXTURE_LIST)).toBe(true);
    expect(categoryNameAlreadyUsed("Travel", FIXTURE_LIST)).toBe(false);
    expect(
      categoryNameAlreadyUsed("Fashion", FIXTURE_LIST, "cat-fashion"),
    ).toBe(false);
  });
});
