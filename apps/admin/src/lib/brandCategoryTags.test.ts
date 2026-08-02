import { describe, expect, it } from "vitest";

import { normalizeBrandCategoryTags } from "./brandCategoryTags";

// #728/#724: enabled must always follow the label so a picked GoGoCash brand
// category is never left inert on save (the Ninja Wifi gotcha).
describe("normalizeBrandCategoryTags", () => {
  it("auto-enables when a category label is set", () => {
    const out = normalizeBrandCategoryTags({
      brand_category_enabled: false, // stale/off toggle
      brand_category_label: "Digital Services",
      extra_cashback_tag: true,
    });
    expect(out.brand_category_enabled).toBe(true);
    expect(out.brand_category_label).toBe("Digital Services");
    expect(out.extra_cashback_tag).toBe(true); // other tags preserved
  });

  it("disables and clears when no category is set (use partner feed)", () => {
    const out = normalizeBrandCategoryTags({
      brand_category_enabled: true,
      brand_category_label: "",
    });
    expect(out.brand_category_enabled).toBe(false);
    expect(out.brand_category_label).toBe("");
  });

  it("treats a whitespace-only label as unset", () => {
    const out = normalizeBrandCategoryTags({
      brand_category_enabled: true,
      brand_category_label: "   ",
    });
    expect(out.brand_category_enabled).toBe(false);
    expect(out.brand_category_label).toBe("");
  });
});
