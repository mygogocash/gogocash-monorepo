import { describe, expect, it } from "vitest";

import {
  fitBrandCardColumns,
  getBrandCardLargeHeight,
  PHONE_CARD_SCALE,
} from "@mobile/components/brandCardMetrics";
import {
  BRAND_CARD_GRID_GAP,
  brandCardGridMetrics,
  pairGridRows,
} from "@mobile/components/v2/brandCardGrid";
import { v2Space } from "@mobile/theme/v2Tokens";

type Cell = { readonly id: string; readonly brand: boolean };
const b = (id: string): Cell => ({ id, brand: true });
const c = (id: string): Cell => ({ id, brand: false });
const ids = (rows: Cell[][]) => rows.map((row) => row.map((cell) => cell.id));
const isBrand = (cell: Cell) => cell.brand;

describe("brand card grid (Home's Top Brands template on other surfaces)", () => {
  it("sizes the shared BrandCard L exactly like Home's two-up Top Brands grid", () => {
    expect(BRAND_CARD_GRID_GAP).toBe(v2Space.sm);
    for (const contentWidth of [328, 358, 398, 688]) {
      const { cardWidth } = fitBrandCardColumns({
        contentWidth,
        gap: v2Space.sm,
        maxColumns: 2,
        minColumns: 2,
        size: "L",
      });
      expect(brandCardGridMetrics(contentWidth)).toEqual({
        cardWidth,
        cardHeight: getBrandCardLargeHeight(cardWidth, PHONE_CARD_SCALE),
      });
    }
  });

  it("grows the card for large OS text exactly as Home's Top Brands does, at the same width", () => {
    for (const contentWidth of [328, 358, 398, 688]) {
      const plain = brandCardGridMetrics(contentWidth);
      const large = brandCardGridMetrics(contentWidth, { fontScale: 2 });
      // 200% text (device pass 2026-09-27): the name and rate line boxes grow,
      // so the reserved height does; the two-up column width never changes.
      expect(large).toEqual({
        cardWidth: plain.cardWidth,
        cardHeight: getBrandCardLargeHeight(plain.cardWidth, {
          ...PHONE_CARD_SCALE,
          fontScale: 2,
        }),
      });
      expect(large.cardHeight, `@${contentWidth}`).toBeGreaterThan(plain.cardHeight);
    }
  });

  it("keeps today's exact 1x card when the text scale is default, below it, or unknown", () => {
    for (const contentWidth of [328, 358, 398, 688]) {
      const plain = brandCardGridMetrics(contentWidth);
      for (const fontScale of [1, 0.85, Number.NaN, undefined]) {
        expect(brandCardGridMetrics(contentWidth, { fontScale }), `${fontScale}`).toEqual(plain);
      }
    }
  });

  it("keeps the given order when kinds already pair up", () => {
    expect(ids(pairGridRows([c("c1"), c("d1"), c("c2"), c("d2"), b("b1"), b("b2")], isBrand))).toEqual([
      ["c1", "d1"],
      ["c2", "d2"],
      ["b1", "b2"],
    ]);
  });

  it("never puts a brand card beside a promo card, so every row can be one height", () => {
    const rows = pairGridRows([b("b1"), c("c1"), c("c2"), b("b2"), c("c3"), b("b3")], isBrand);
    for (const row of rows) {
      expect(new Set(row.map(isBrand)).size, JSON.stringify(row)).toBe(1);
    }
    // Each row sits where its first card was; a lone card waits for its kind.
    expect(ids(rows)).toEqual([["b1", "b2"], ["c1", "c2"], ["c3"], ["b3"]]);
  });

  it("an appended page only fills the waiting half row; rows above never move", () => {
    const firstPage = [c("c1"), c("d1"), b("b1")];
    const both = [...firstPage, c("c2"), b("b2"), c("d2")];
    expect(ids(pairGridRows(firstPage, isBrand))).toEqual([["c1", "d1"], ["b1"]]);
    expect(ids(pairGridRows(both, isBrand))).toEqual([
      ["c1", "d1"],
      ["b1", "b2"],
      ["c2", "d2"],
    ]);
  });

  it("handles an empty list", () => {
    expect(pairGridRows([], isBrand)).toEqual([]);
  });
});
