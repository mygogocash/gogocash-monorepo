import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { paginateWalletTransactions } from "@mobile/wallet/transactionPagination";

const walletSource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../screens/CustomerWalletScreen.tsx",
  ),
  "utf8",
);

// Read code, not prose — a comment naming a symbol is not a call site.
const walletCode = walletSource.replace(/\/\/.*$/gm, "");

const rowsOf = (count: number) =>
  Array.from({ length: count }, (_, index) => `row-${index + 1}`);

describe("wallet transaction pagination (#1340)", () => {
  it("page size > given more than one page of results > then a page holds at most 20 rows", () => {
    const { pageCount, pageRows } = paginateWalletTransactions(rowsOf(45), 1);

    expect(pageRows).toHaveLength(20);
    expect(pageCount).toBe(3);
    expect(pageRows[0]).toBe("row-1");
    expect(pageRows[19]).toBe("row-20");
  });

  it("page traversal > given page 2 and 3 > then rows continue without gaps or repeats", () => {
    const rows = rowsOf(45);
    const second = paginateWalletTransactions(rows, 2).pageRows;
    const third = paginateWalletTransactions(rows, 3).pageRows;

    expect(second[0]).toBe("row-21");
    expect(second).toHaveLength(20);
    expect(third[0]).toBe("row-41");
    // Final page is the remainder, not padded.
    expect(third).toHaveLength(5);

    const seen = [
      ...paginateWalletTransactions(rows, 1).pageRows,
      ...second,
      ...third,
    ];
    expect(seen).toEqual(rows);
    expect(new Set(seen).size).toBe(rows.length);
  });

  // The bug this function exists to make unrepresentable: the shopper is on
  // page 3, then types a search that leaves 4 results. A stored-only page would
  // render nothing.
  it("shrinking results > given a page beyond the new result count > then clamps to the last page with rows", () => {
    const { pageCount, pageRows, safePage } = paginateWalletTransactions(
      rowsOf(4),
      3,
    );

    expect(safePage).toBe(1);
    expect(pageCount).toBe(1);
    expect(pageRows).toHaveLength(4);
    expect(pageRows).not.toHaveLength(0);
  });

  it("empty results > given no rows > then one empty page, never a negative slice", () => {
    const { pageCount, pageRows, safePage } = paginateWalletTransactions([], 5);

    expect(pageCount).toBe(1);
    expect(safePage).toBe(1);
    expect(pageRows).toEqual([]);
  });

  it("exact multiple > given exactly 40 rows > then 2 pages, no trailing empty page", () => {
    expect(paginateWalletTransactions(rowsOf(40), 1).pageCount).toBe(2);
    expect(paginateWalletTransactions(rowsOf(20), 1).pageCount).toBe(1);
  });

  it("hostile input > given zero, negative or non-finite pages > then resolves to a valid page", () => {
    const rows = rowsOf(45);

    for (const requested of [0, -3, Number.NaN, Number.POSITIVE_INFINITY]) {
      const { pageRows, safePage } = paginateWalletTransactions(rows, requested);
      expect(safePage).toBeGreaterThanOrEqual(1);
      expect(safePage).toBeLessThanOrEqual(3);
      expect(pageRows.length).toBeGreaterThan(0);
    }
  });

  it("screen wiring > given the transaction list > then it renders the page slice and resets on filter change", () => {
    // Rendering `rows` again would silently restore the unbounded list.
    expect(walletCode).toContain("{pageRows.map((row) => (");
    expect(walletCode).not.toContain("{rows.map((row) => (");

    // Every filter mutation funnels through applyFilter, which resets to page 1.
    expect(walletCode).toMatch(
      /const applyFilter = \(mutate: \(\) => void\) => \{[\s\S]*?setPage\(1\)/,
    );
    expect(walletCode).toContain("applyFilter(() => setActiveTab(index))");
    expect(walletCode).toContain("applyFilter(() => setSearch(next))");
    expect(walletCode).toContain("applyFilter(() => setStatusFilter(opt.value))");
    expect(walletCode).toContain("applyFilter(() => setDateDays(opt.value))");

    // Controls live outside the list ScrollView so they cannot scroll away.
    expect(walletCode).toMatch(
      /<\/ScrollView>[\s\S]{0,400}\{showPagination \?/,
    );
  });
});
