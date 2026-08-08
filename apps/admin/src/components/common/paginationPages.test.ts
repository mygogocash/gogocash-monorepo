import { describe, expect, it } from "vitest";

import { paginationPages } from "./paginationPages";

/**
 * The page-number strip under a table.
 *
 * Extracted from OffersTable so the quest list can show the same control
 * rather than carrying a second copy of the ellipsis rules — two hand-written
 * copies of this drift the moment one of them is tweaked.
 */
describe("paginationPages", () => {
  it("given few enough pages > then every page is listed", () => {
    expect(paginationPages(1, 5)).toEqual([1, 2, 3, 4, 5]);
  });

  it("given a single page > then it is the only entry", () => {
    expect(paginationPages(1, 1)).toEqual([1]);
  });

  it("given no pages at all > then nothing is listed", () => {
    expect(paginationPages(1, 0)).toEqual([]);
  });

  /**
   * The threshold is 20: at or below it every page is shown, above it the
   * middle collapses. Pinned because it is the line the two branches meet on.
   */
  it("given exactly the collapse threshold > then nothing is collapsed", () => {
    expect(paginationPages(10, 20)).not.toContain("ellipsis");
    expect(paginationPages(10, 20)).toHaveLength(20);
  });

  it("given a current page in the middle of many > then both ends collapse", () => {
    expect(paginationPages(10, 50)).toEqual([
      1,
      "ellipsis",
      9,
      10,
      11,
      "ellipsis",
      50,
    ]);
  });

  it("given the first page of many > then only the tail collapses", () => {
    expect(paginationPages(1, 50)).toEqual([1, 2, "ellipsis", 50]);
  });

  it("given the last page of many > then only the head collapses", () => {
    expect(paginationPages(50, 50)).toEqual([1, "ellipsis", 49, 50]);
  });

  it("given any page > then it is never listed twice", () => {
    for (const current of [1, 2, 3, 25, 48, 49, 50]) {
      const pages = paginationPages(current, 50).filter(
        (page): page is number => page !== "ellipsis",
      );
      expect(new Set(pages).size).toBe(pages.length);
    }
  });

  it("given any page > then the numbers only ever go up", () => {
    const pages = paginationPages(25, 50).filter(
      (page): page is number => page !== "ellipsis",
    );
    expect([...pages].sort((a, b) => a - b)).toEqual(pages);
  });

  it("given the current page > then it is always listed", () => {
    for (const current of [1, 2, 17, 49, 50]) {
      expect(paginationPages(current, 50)).toContain(current);
    }
  });
});
