import { describe, expect, it } from "vitest";

import { resolveCategoryChips } from "@mobile/catalog/categoryChips";
import {
  webCategoryExploreHealthBeauty,
  webCategoryDirectory,
} from "@mobile/design/webDesignParity";

const TAXONOMY = webCategoryExploreHealthBeauty.categories;

/*
 * #1416 — the chip row is driven by a FIXED taxonomy while the routes that reach
 * this screen are not constrained to it.
 *
 * `active={category === activeCategory}` compares the route param against
 * webCategoryExploreHealthBeauty.categories. When the param is not in that list
 * NO chip matches, so the row shows a set of unselected chips and the member
 * cannot tell which category they are in — indistinguishable from the reported
 * "All is selected".
 *
 * This is not hypothetical. The Home "Popular" tiles ship
 * { title: "Beauty", href: "/category/Beauty" } while the taxonomy contains
 * "Health & Beauty" and no "Beauty". Tapping that tile reaches the broken state
 * today, from a link in the product.
 */
describe("resolveCategoryChips", () => {
  it("returns the taxonomy unchanged for a category it already contains", () => {
    expect(resolveCategoryChips(TAXONOMY, "Fashion")).toEqual([...TAXONOMY]);
  });

  it("surfaces a category the taxonomy does not know, so something is always selected", () => {
    const chips = resolveCategoryChips(TAXONOMY, "Beauty");

    expect(chips).toContain("Beauty");
    expect(chips.filter((c) => c === "Beauty")).toHaveLength(1);
  });

  it("puts the unknown category first, where the member is looking", () => {
    // The ticket's own ask: the active chip is the reference point and belongs
    // at the start of the row rather than appended out of sight.
    expect(resolveCategoryChips(TAXONOMY, "Beauty")[0]).toBe("Beauty");
  });

  it("keeps every known category reachable when it adds one", () => {
    const chips = resolveCategoryChips(TAXONOMY, "Beauty");
    for (const known of TAXONOMY) {
      expect(chips).toContain(known);
    }
  });

  it("never duplicates or reorders for a known category", () => {
    for (const known of TAXONOMY) {
      expect(resolveCategoryChips(TAXONOMY, known)).toEqual([...TAXONOMY]);
    }
  });

  it("leaves the taxonomy alone when there is no active category", () => {
    expect(resolveCategoryChips(TAXONOMY, "")).toEqual([...TAXONOMY]);
  });
});

/*
 * The regression fence. Every in-product link into /category/<name> must resolve
 * to a chip, or it lands a member on a page where nothing is selected.
 */
describe("shipped category links stay inside the chip taxonomy", () => {
  const shippedCategoryNames = webCategoryDirectory.cards
    .map((tile) => String(tile.href ?? ""))
    .filter((href) => href.startsWith("/category/"))
    .map((href) => decodeURIComponent(href.replace("/category/", "")));

  it("finds the shipped Popular-tile category links", () => {
    // Guards the fence itself: if the fixture shape changes, the loop below
    // would silently pass over an empty set.
    expect(shippedCategoryNames.length).toBeGreaterThan(0);
  });

  it.each(shippedCategoryNames)(
    "/category/%s selects a chip",
    (categoryName) => {
      const chips = resolveCategoryChips(TAXONOMY, categoryName);
      expect(chips).toContain(categoryName);
    },
  );
});
