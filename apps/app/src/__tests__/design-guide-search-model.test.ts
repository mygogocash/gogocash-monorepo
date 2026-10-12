import { describe, expect, it } from "vitest";

import { searchCategoryGrid } from "@mobile/screens/guide/search/searchGuideModel";

/*
 * Search before typing, design C (owner picked 2026-10-11, canvas "ค้นหา" C1):
 * a grid of the categories with the most shops, Others last.
 */
const row = (title: string, count: number) => ({ count, href: `/category/${title}`, logos: [], title });

describe("searchCategoryGrid", () => {
  it("given today's categories > then the eight with most shops, most first, Others last", () => {
    const rows = [
      row("Travel", 26),
      row("Finance", 2),
      row("Education", 4),
      row("Others", 8),
      row("Health & Beauty", 6),
      row("Marketplace", 8),
      row("Electronics", 6),
      row("Fashion", 11),
      row("Digital Services", 22),
      row("Home & Living", 3),
      row("Food & Grocery", 2),
    ];

    expect(searchCategoryGrid(rows).map((cell) => cell.title)).toEqual([
      "Travel",
      "Digital Services",
      "Fashion",
      "Marketplace",
      "Health & Beauty",
      "Electronics",
      "Education",
      "Others",
    ]);
  });

  it("given categories with no shops > then they still show, after those with shops (as the Categories page lists them)", () => {
    expect(searchCategoryGrid([row("Beauty", 0), row("Others", 0), row("Travel", 3)]).map((cell) => cell.title)).toEqual([
      "Travel",
      "Beauty",
      "Others",
    ]);
  });

  it("given no Others category > then the eight with most shops", () => {
    const rows = Array.from({ length: 10 }, (_, n) => row(`C${n}`, 10 - n));

    expect(searchCategoryGrid(rows).map((cell) => cell.title)).toEqual(["C0", "C1", "C2", "C3", "C4", "C5", "C6", "C7"]);
  });
});
