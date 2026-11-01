import { describe, expect, it } from "vitest";

import {
  FIXTURE_LIST,
  FIXTURE_NO_BANNER,
  FIXTURE_WITH_BANNER,
} from "./categoryFixtures";
import {
  buildCategoryListRow,
  categoryNameAlreadyUsed,
  countMissingBanners,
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
    expect(countMissingBanners(FIXTURE_LIST)).toBe(1);
    expect(buildCategoryListRow(FIXTURE_WITH_BANNER).hasBanner).toBe(true);
  });

  it("detects a name already used", () => {
    expect(categoryNameAlreadyUsed("fashion", FIXTURE_LIST)).toBe(true);
    expect(categoryNameAlreadyUsed("Travel", FIXTURE_LIST)).toBe(false);
    expect(
      categoryNameAlreadyUsed("Fashion", FIXTURE_LIST, "cat-fashion"),
    ).toBe(false);
  });
});
