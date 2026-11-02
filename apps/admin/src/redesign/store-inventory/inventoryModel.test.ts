import { describe, expect, it } from "vitest";

import {
  FIXTURE_INVENTORY,
  FIXTURE_STALE_CURRENT,
  FIXTURE_STALE_ERROR,
} from "./inventoryFixtures";
import {
  applyCurrentStock,
  availableCount,
  countStockChanges,
  draftFromRows,
  filterStockRows,
  isRunningLow,
  isSoldOut,
  paginateStockRows,
  stockConflictFromError,
  stockRowsFromProducts,
  stockSavesFromDraft,
} from "./inventoryModel";

describe("inventoryModel", () => {
  const rows = stockRowsFromProducts(FIXTURE_INVENTORY);

  it("flattens one row per size and a product-level row when there are no variants", () => {
    expect(rows.map((row) => row.key)).toEqual([
      "665f0c0ffee00000000000e1:GH-EAR-001",
      "665f0c0ffee00000000000e3:GH-CASE-RED",
      "665f0c0ffee00000000000e3:GH-CASE-BLU",
      "665f0c0ffee00000000000e3:GH-CASE-LRG",
      "665f0c0ffee00000000000e2:SM-TOTE-002",
    ]);
    expect(rows.find((row) => row.sku === "SM-TOTE-002")?.productLevel).toBe(
      true,
    );
    expect(rows.find((row) => row.sku === "GH-CASE-LRG")?.sizeLabel).toBe(
      "Size L",
    );
  });

  it("marks sold out and running low from available counts", () => {
    expect(availableCount(42, 3)).toBe(39);
    expect(isSoldOut(0, 0)).toBe(true);
    expect(isSoldOut(3, 3)).toBe(true);
    expect(isRunningLow(3, 0)).toBe(true);
    expect(isRunningLow(4, 0)).toBe(false);
    expect(isRunningLow(0, 0)).toBe(false);
  });

  it("filters sold out and search on the page", () => {
    const draft = draftFromRows(rows);
    const soldOut = filterStockRows(rows, { filter: "sold_out", draft });
    expect(soldOut.map((row) => row.sku)).toEqual(["SM-TOTE-002"]);

    const search = filterStockRows(rows, { search: "case", draft });
    expect(search.map((row) => row.sku)).toEqual([
      "GH-CASE-RED",
      "GH-CASE-BLU",
      "GH-CASE-LRG",
    ]);
  });

  it("counts dirty in-stock edits and builds one save per product", () => {
    const draft = draftFromRows(rows);
    draft["665f0c0ffee00000000000e1:GH-EAR-001"] = 50;
    draft["665f0c0ffee00000000000e3:GH-CASE-RED"] = 12;
    expect(countStockChanges(rows, draft)).toBe(2);

    const saves = stockSavesFromDraft(FIXTURE_INVENTORY, rows, draft);
    expect(saves).toHaveLength(2);
    expect(saves[0]).toEqual({
      productId: "665f0c0ffee00000000000e1",
      body: {
        expected_updated_at: "2026-10-28T09:30:00.000Z",
        variants: [
          expect.objectContaining({
            sku: "GH-EAR-001",
            inventory_quantity: 50,
          }),
        ],
      },
    });
    expect(saves[1]?.body.variants).toHaveLength(3);
    expect(
      saves[1]?.body.variants?.find((variant) => variant.sku === "GH-CASE-RED")
        ?.inventory_quantity,
    ).toBe(12);
  });

  it("pages the filtered list", () => {
    const draft = draftFromRows(rows);
    const filtered = filterStockRows(rows, { draft });
    const page = paginateStockRows(filtered, 1, 2);
    expect(page.total).toBe(5);
    expect(page.rows).toHaveLength(2);
  });

  it("applies a stale current_stock and reads the conflict from the error", () => {
    const conflict = stockConflictFromError(FIXTURE_STALE_ERROR);
    expect(conflict?.message).toMatch(/Someone changed this product/);
    expect(conflict?.current).toEqual(FIXTURE_STALE_CURRENT);

    const next = applyCurrentStock(
      FIXTURE_INVENTORY,
      "665f0c0ffee00000000000e1",
      FIXTURE_STALE_CURRENT,
    );
    expect(next[0]?.inventory_quantity).toBe(40);
    expect(next[0]?.updatedAt).toBe("2026-10-28T10:00:00.000Z");
    expect(next[0]?.variants[0]?.inventory_quantity).toBe(40);
  });
});
