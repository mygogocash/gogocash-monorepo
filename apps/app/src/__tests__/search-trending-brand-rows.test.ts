import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  resolveSearchSuggestionItem,
  SUGGESTION_FALLBACK_CATEGORY,
} from "@mobile/account/searchSuggestionResource";
import { excludeTrendingFromGrid } from "@mobile/screens/search/searchGridTerms";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const screen = readFileSync(resolve(root, "screens/CustomerSearchScreen.tsx"), "utf8");

const liveCard = {
  brand: "Klook Travel",
  cashback: "3.5%",
  category: "Travel",
  href: "/shop/abc",
  logoUri: "https://cdn/klook.webp",
  tint: "#7B3BD8",
} as never;

/**
 * Owner-approved mix, 2026-08-06: recent stays as chips, trending becomes brand
 * ROWS (logo / name / category / rate), and search results keep the existing card
 * grid.
 *
 * The banner went with it. `SearchPopularIntro` was a card with no onPress in the
 * top slot, and a comment in home-search-dropdown-layout.render.test.tsx had
 * already noted it "acts as a section label but was rendered as a full promo card".
 */
describe("trending row data", () => {
  it("row > given a live brand > then it carries the real category, not a placeholder", () => {
    const item = resolveSearchSuggestionItem("Klook Travel", [liveCard], "#000");

    expect(item.category).toBe("Travel");
    expect(item.cashback).toBe("3.5%");
    expect(item.logoUri).toBe("https://cdn/klook.webp");
  });

  /**
   * Only the live-card path has a category. Fixture and promo fallbacks do not, and
   * the owner chose an always-visible second line over a collapsing one, so those
   * get the same "Others" the catalog mapper already uses for uncategorised offers.
   */
  it("row > given a term with no live card > then the shared fallback category", () => {
    const item = resolveSearchSuggestionItem("not-a-live-brand", [], "#000");

    expect(item.category).toBe(SUGGESTION_FALLBACK_CATEGORY);
    expect(item.category.length).toBeGreaterThan(0);
  });

  it("row > given any term > then category is never empty, so every row is two lines", () => {
    for (const term of ["Klook Travel", "GoDaddy", "", "   ", "ไทย"]) {
      const item = resolveSearchSuggestionItem(term, [liveCard], "#000");
      expect(item.category.trim().length, `term "${term}"`).toBeGreaterThan(0);
    }
  });
});

/**
 * Both lists came off the SAME ranked array starting at index 0, so the grid
 * repeated the trending brands. As text chips that was easy to miss; as rows with
 * logos and rates it would show the same five brands twice, adjacent.
 */
describe("trending and grid never show the same brand twice", () => {
  it("grid > given the trending slice > then those terms are excluded", () => {
    const all = ["a", "b", "c", "d", "e", "f", "g"];
    const trending = ["a", "b", "c", "d", "e"];

    expect(excludeTrendingFromGrid(all, trending)).toEqual(["f", "g"]);
  });

  it("grid > given trending covers everything > then the grid is empty rather than duplicated", () => {
    const all = ["a", "b"];
    expect(excludeTrendingFromGrid(all, ["a", "b"])).toEqual([]);
  });

  it("grid > given differing case > then it still de-duplicates", () => {
    expect(excludeTrendingFromGrid(["GoDaddy", "Klook"], ["godaddy"])).toEqual(["Klook"]);
  });

  it("grid > given no trending > then the grid keeps every term", () => {
    expect(excludeTrendingFromGrid(["a", "b"], [])).toEqual(["a", "b"]);
  });
});

describe("search screen composition", () => {
  it("screen > given the page > then the popular banner is gone", () => {
    expect(screen).not.toContain("SearchPopularIntro");
    expect(screen).not.toContain("showPopularBelowQuery");
  });

  it("screen > given trending > then it renders the rows component, not chips", () => {
    expect(screen).toContain("SearchTrendingBrands");
    expect(screen).not.toContain("SearchTrendingChips");
  });

  it("screen > given the grid > then it excludes the trending brands", () => {
    expect(screen).toContain("excludeTrendingFromGrid");
  });

  it("screen > given a typed query > then recent stays and trending hides", () => {
    // SearchRecentChips renders unconditionally; trending is gated on !hasQuery.
    expect(screen).toMatch(/<SearchRecentChips/);
    expect(screen).toMatch(/!hasQuery \? \(\s*<SearchTrendingBrands/);
  });
});
