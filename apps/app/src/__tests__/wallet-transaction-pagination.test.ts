import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  formatWalletPageSummary,
  paginateWalletTransactions,
  shouldShowWalletPagination,
  WALLET_TX_PAGE_SIZE,
  WALLET_TX_PAGE_SUMMARY_TEMPLATE,
} from "@mobile/wallet/transactionPagination";

const here = dirname(fileURLToPath(import.meta.url));
const read = (relative: string) => readFileSync(resolve(here, relative), "utf8");

const walletSource = read("../screens/CustomerWalletScreen.tsx");
const paginationSource = read("../components/ListPagination.tsx");

// Read code, not prose — a comment naming a symbol is not a call site.
const focusSource = readFileSync(
  resolve(here, "../wallet/walletListFocus.ts"),
  "utf8",
);
const walletCode = walletSource.replace(/\/\/.*$/gm, "");

const rowsOf = (count: number) =>
  Array.from({ length: count }, (_, index) => `row-${index + 1}`);

describe("wallet transaction pagination (#1340, #1420)", () => {
  it("page size > given more than one page of results > then a page holds at most 15 rows", () => {
    // #1420 dropped 20 -> 15: every row carries brand, date, product line,
    // Conversion ID, Order ID, amount and status, so 20 was still a long scroll.
    expect(WALLET_TX_PAGE_SIZE).toBe(15);

    const { pageCount, pageRows } = paginateWalletTransactions(rowsOf(45), 1);

    expect(pageRows).toHaveLength(15);
    expect(pageCount).toBe(3);
    expect(pageRows[0]).toBe("row-1");
    expect(pageRows[14]).toBe("row-15");
  });

  it("page traversal > given page 2 and 3 > then rows continue without gaps or repeats", () => {
    const rows = rowsOf(35);
    const second = paginateWalletTransactions(rows, 2).pageRows;
    const third = paginateWalletTransactions(rows, 3).pageRows;

    expect(second[0]).toBe("row-16");
    expect(second).toHaveLength(15);
    expect(third[0]).toBe("row-31");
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

  it("exact multiple > given exactly 30 rows > then 2 pages, no trailing empty page", () => {
    expect(paginateWalletTransactions(rowsOf(30), 1).pageCount).toBe(2);
    expect(paginateWalletTransactions(rowsOf(15), 1).pageCount).toBe(1);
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
});

// #1420 — "Empty and single-page cases should hide the controls rather than
// showing 'Page 1 of 1'". The boundary is the page size itself: 15 rows fit one
// page, 16 do not.
describe("wallet pagination visibility (#1420)", () => {
  it("hides the controls for empty and single-page result sets", () => {
    expect(shouldShowWalletPagination(0)).toBe(false);
    expect(shouldShowWalletPagination(1)).toBe(false);
    expect(shouldShowWalletPagination(WALLET_TX_PAGE_SIZE)).toBe(false);
  });

  it("shows the controls as soon as a second page exists", () => {
    expect(shouldShowWalletPagination(WALLET_TX_PAGE_SIZE + 1)).toBe(true);
    expect(shouldShowWalletPagination(203)).toBe(true);
  });
});

// #1420 — the total is the half of the ask the old "Page 1 / 3" label never
// answered: "how much is there".
describe("wallet pagination summary (#1420)", () => {
  it("renders page, page count and total from the English template", () => {
    expect(
      formatWalletPageSummary(WALLET_TX_PAGE_SUMMARY_TEMPLATE, {
        page: 2,
        pageCount: 14,
        total: 203,
      }),
    ).toBe("Page 2 of 14 · 203 transactions");
  });

  it("groups thousands so a long history stays readable", () => {
    expect(
      formatWalletPageSummary(WALLET_TX_PAGE_SUMMARY_TEMPLATE, {
        page: 100,
        pageCount: 137,
        total: 2045,
      }),
    ).toBe("Page 100 of 137 · 2,045 transactions");
  });

  it("leaves no placeholder unfilled, whatever order a translation puts them in", () => {
    const thaiShaped = "{total} รายการ · หน้า {page} จาก {pageCount}";
    const filled = formatWalletPageSummary(thaiShaped, {
      page: 3,
      pageCount: 9,
      total: 130,
    });

    expect(filled).toBe("130 รายการ · หน้า 3 จาก 9");
    expect(filled).not.toMatch(/\{(page|pageCount|total)\}/);
  });

  it("fills a repeated placeholder rather than leaking braces to the shopper", () => {
    expect(
      formatWalletPageSummary("{page}/{pageCount} ({page})", {
        page: 4,
        pageCount: 7,
        total: 99,
      }),
    ).toBe("4/7 (4)");
  });
});

describe("wallet pagination screen wiring (#1340, #1420)", () => {
  it("renders the page slice, never the unbounded row list", () => {
    // Rendering `rows` again would silently restore the endless list.
    expect(walletCode).toContain("{pageRows.map((row) => (");
    expect(walletCode).not.toContain("{rows.map((row) => (");
  });

  it("resets to page 1 on every filter mutation", () => {
    // Every filter mutation funnels through applyFilter, which resets to page 1 —
    // otherwise filtering from page 7 lands on an empty page that reads as
    // "no results".
    expect(walletCode).toMatch(
      /const applyFilter = \(mutate: \(\) => void\) => \{[\s\S]*?setPage\(1\)/,
    );
    // The toolbar itself moved into the shared `ListFilterBar` on 2026-08-14, so these
    // read the CALLBACKS the wallet now hands it. The guarantee is unchanged: all four
    // entry points still funnel through applyFilter.
    expect(walletCode).toContain("applyFilter(() => setActiveTab(tabId))");
    expect(walletCode).toContain("applyFilter(() => setSearch(next))");
    expect(walletCode).toContain("applyFilter(() => setStatusFilter(");
    expect(walletCode).toContain("applyFilter(() => setDateDays(Number(value)))");
  });

  it("orders the listing area tabs -> filters -> rows -> pagination", () => {
    // #1420 also placed a toolbar above the list; the founder removed it on
    // 2026-08-13 because two identical toolbars a screen apart read as two controls.
    // One toolbar, and it is the one at the end of the rows.
    //
    // Bounded by the next top-level function rather than by the dropdown markup that
    // used to follow — that markup moved into ListFilterBar, and an end marker that no
    // longer exists would silently slice to the end of the file.
    const areaStart = walletCode.indexOf("styles.transactionArea");
    const nextFunction = walletCode.indexOf("\nfunction ", areaStart);
    const area = walletCode.slice(
      areaStart,
      nextFunction === -1 ? undefined : nextFunction,
    );

    const filters = area.indexOf("<ListFilterBar");
    const list = area.indexOf("{pageRows.map((row) => (");
    const bottomControls = area.indexOf('placement="bottom"');

    expect(filters).toBeGreaterThan(-1);
    expect(list).toBeGreaterThan(filters);
    expect(bottomControls).toBeGreaterThan(list);
    expect(area).not.toContain('placement="top"');
  });

  it("keeps the toolbar outside the list ScrollView so it cannot scroll away", () => {
    expect(walletCode).toMatch(/<\/ScrollView>[\s\S]{0,400}\{showPagination \?/);
  });

  it("sends a paging shopper back to the top of the listing area", () => {
    // Paging from the bottom control otherwise leaves them at row 15 of the new
    // page, which reads as "nothing happened".
    expect(walletCode).toMatch(
      /const goToPage = \(next: number\) => \{[\s\S]*?scrollListToTop\(\)/,
    );
    expect(walletCode).toContain("scrollWalletListIntoView(");
    // Native has no DOM to scrollIntoView: it measures the anchor against the
    // shell's page ScrollView, which the screen must therefore hand down.
    expect(walletCode).toContain("scrollRef={pageScrollRef}");
    expect(walletCode).toContain("anchor.measureLayout(");
    // The anchor used to ride on the top toolbar. With that gone it needs an element of
    // its own, or `scrollListToTop` measures nothing and paging from the bottom leaves
    // the member at row 15 of the new page — the very defect this test guards.
    expect(walletCode).toMatch(
      /<View\s+collapsable=\{false\}\s+ref=\{listAnchorRef\}\s+style=\{styles\.listAnchor\}\s+testID=\{WALLET_TX_LIST_ANCHOR_TEST_ID\}\s*\/>/,
    );
    // collapsable={false} is load-bearing on ANDROID: a zero-height View that draws
    // nothing is exactly what RN collapses away, and `measureLayout` then measures
    // nothing. The removed top toolbar carried the same flag. Web would keep working,
    // so nothing here would notice — hence the explicit assertion.
    // The web path finds the anchor by that constant. Hardcoding the string on either
    // side is how the scroll-back broke when the top toolbar was removed: the selector
    // still named a toolbar that no longer rendered.
    expect(walletCode).toContain("WALLET_TX_LIST_ANCHOR_TEST_ID,");
    expect(focusSource).toContain(
      'export const WALLET_TX_LIST_ANCHOR_TEST_ID = "wallet-tx-list-anchor";',
    );
    // Zero height, so removing the toolbar left no gap where it used to be.
    expect(walletCode).toMatch(/listAnchor: \{\s*height: 0,\s*\},/);
  });

  it("drives the toolbar from the shared component, never a local copy", () => {
    expect(walletCode).not.toContain("styles.txPagination");
    expect(walletCode).not.toContain('`${tc("Page")} ${safePage} / ${pageCount}`');
    expect(paginationSource).toContain("WALLET_TX_PAGE_SUMMARY_TEMPLATE");
    // Reports the FILTERED total, not the unfiltered row count. One toolbar now, so
    // one occurrence — two would mean the removed top control had come back.
    expect(walletCode.match(/total=\{rows\.length\}/g)).toHaveLength(1);
  });
});
