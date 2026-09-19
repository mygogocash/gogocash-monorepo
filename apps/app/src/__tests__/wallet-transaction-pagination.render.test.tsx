import { createElement } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Same seam the sibling wallet render suite mocks: the screen module pulls in
// AccountPageShell -> ... -> expo-localization, which needs the native `expo`
// global that does not exist under happy-dom.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import type { WalletTxRow } from "@mobile/api/walletTransactions";
import { ToastProvider } from "@mobile/components/Toast";
import { WalletTransactions } from "@mobile/screens/CustomerWalletScreen";
import { WALLET_TX_PAGE_SIZE } from "@mobile/wallet/transactionPagination";

// #1420 — the endless list. The screen's own fixture set is 9 rows (one page),
// so the paged behaviour can only be proven against a history with real depth.
// 38 rows = 3 pages: a full first page, a full middle page, a short last one.
const DAY_MS = 86400000;
// UX-02: the date window is calendar time anchored on the clock, so fixtures
// stay current relative to Date.now() — stale rows would all fall outside
// "Last 7 days" and the count below would stop proving the page reset.
const NOW_TS = Date.now();

function txRow(index: number): WalletTxRow {
  const earn = index % 4 !== 0;
  return {
    amount: earn ? "+120.00" : "-500.00",
    brand: `Brand ${String(index).padStart(2, "0")}`,
    brandIsLabel: false,
    currency: "THB",
    dateLabel: "Mar 28, 2026",
    id: `tx-${index}`,
    identifiers: [],
    info: earn ? "Vitamin C Serum 30ml" : "Bank transfer",
    infoIsOrderId: false,
    infoIsStatusFallback: !earn,
    kind: earn ? "earn" : "withdraw",
    status: "success",
    statusLabel: "Success",
    // Within the last 3 days: the Date Range filter is not under test here,
    // and a stale spread would let "Last 7 days" empty the list instead of
    // keeping the count that proves the page reset below.
    ts: NOW_TS - (index % 3) * DAY_MS,
  };
}

const ROWS: readonly WalletTxRow[] = Array.from({ length: 38 }, (_, i) =>
  txRow(i + 1),
);

function renderList(rows: readonly WalletTxRow[] = ROWS) {
  return render(
    createElement(
      ToastProvider,
      null,
      createElement(WalletTransactions, { rows }),
    ),
  );
}

const toolbar = (placement: "top" | "bottom") =>
  screen.getByTestId(`wallet-tx-pagination-${placement}`);

const next = (placement: "top" | "bottom") =>
  screen.getByTestId(`wallet-tx-pagination-${placement}-next`);

const prev = (placement: "top" | "bottom") =>
  screen.getByTestId(`wallet-tx-pagination-${placement}-prev`);

/** Brand cells are the only per-row text unique to a row, so they count rows. */
const visibleBrands = () =>
  screen.queryAllByText(/^Brand \d\d$/).map((node) => node.textContent);

// react-native-web renders a disabled Pressable as <button disabled aria-disabled>.
// No jest-dom in this harness, so assert the attributes directly.
const isDisabled = (node: HTMLElement) =>
  node.hasAttribute("disabled") && node.getAttribute("aria-disabled") === "true";

beforeEach(() => {
  // scrollIntoView is not implemented by happy-dom; paging calls it on web.
  Element.prototype.scrollIntoView = vi.fn();
});

describe("wallet transaction pagination (render, #1420)", () => {
  it("splits the list into pages of 15 instead of running endlessly", () => {
    renderList();

    expect(WALLET_TX_PAGE_SIZE).toBe(15);
    expect(visibleBrands()).toHaveLength(15);
    // The 16th row exists in the data but must not be on page 1.
    expect(screen.queryByText("Brand 16")).toBeNull();
    expect(screen.getByText("Brand 01")).toBeTruthy();
    expect(screen.getByText("Brand 15")).toBeTruthy();
  });

  it("renders ONE toolbar, after the rows", () => {
    // #1420 rendered a second copy above the list so paging never needed a scroll back
    // up. Founder call 2026-08-13 removed it: two identical toolbars a screen apart
    // read as two controls. The scroll-back is what makes one toolbar workable, and
    // "returns to the top of the listing area" below is now load-bearing for that.
    renderList();

    expect(toolbar("bottom")).toBeTruthy();
    expect(within(toolbar("bottom")).getByLabelText("Next page")).toBeTruthy();
    expect(screen.queryByTestId("wallet-tx-pagination-top")).toBeNull();
  });

  it("shows the page position and the total alongside the controls", () => {
    renderList();

    // "how much is there" — the question the endless list never answered. Once now,
    // and the count is the guard that the removed top copy has not returned.
    expect(
      screen.getAllByText("Page 1 of 3 · 38 transactions"),
    ).toHaveLength(1);
  });

  it("advances a page from either toolbar and keeps both in sync", () => {
    renderList();

    fireEvent.click(next("bottom"));

    expect(screen.getByText("Brand 16")).toBeTruthy();
    expect(screen.queryByText("Brand 15")).toBeNull();
    expect(visibleBrands()).toHaveLength(15);
    expect(screen.getAllByText("Page 2 of 3 · 38 transactions")).toHaveLength(1);

    fireEvent.click(prev("bottom"));
    expect(screen.getByText("Brand 01")).toBeTruthy();
    expect(screen.getAllByText("Page 1 of 3 · 38 transactions")).toHaveLength(1);
  });

  it("returns to the top of the listing area on a page change", () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    renderList();

    fireEvent.click(next("bottom"));

    // The anchor used to be the top toolbar. With one toolbar it is a dedicated
    // zero-height marker where that toolbar stood — without it the shopper stays at
    // row 15 of the new page, which reads as "nothing happened".
    expect(scrollIntoView).toHaveBeenCalled();
    expect(scrollIntoView.mock.instances[0]).toBe(
      screen.getByTestId("wallet-tx-list-anchor"),
    );
  });

  it("shows the remainder on the last page and disables Next there", () => {
    renderList();

    fireEvent.click(next("bottom"));
    fireEvent.click(next("bottom"));

    expect(visibleBrands()).toHaveLength(8);
    expect(screen.getByText("Brand 38")).toBeTruthy();
    expect(isDisabled(next("bottom"))).toBe(true);
    expect(isDisabled(next("bottom"))).toBe(true);
    expect(isDisabled(prev("bottom"))).toBe(false);

    // Clamped, not merely styled: tapping past the end must not blank the list.
    fireEvent.click(next("bottom"));
    expect(visibleBrands()).toHaveLength(8);
    expect(screen.getByText("Brand 38")).toBeTruthy();
  });

  it("disables Previous on page 1", () => {
    renderList();

    expect(isDisabled(prev("bottom"))).toBe(true);
    expect(isDisabled(prev("bottom"))).toBe(true);
    expect(isDisabled(next("bottom"))).toBe(false);

    fireEvent.click(prev("bottom"));
    expect(screen.getByText("Brand 01")).toBeTruthy();
    expect(visibleBrands()).toHaveLength(15);
  });
});

describe("wallet pagination resets with the filters (render, #1420)", () => {
  it("returns to page 1 when the search changes", () => {
    renderList();
    fireEvent.click(next("bottom"));
    expect(screen.getByText("Brand 16")).toBeTruthy();

    // Filtering from page 2 must not land on an empty page that reads as
    // "no results".
    fireEvent.change(screen.getByPlaceholderText("Search"), {
      target: { value: "Brand 0" },
    });

    // 9 matches (Brand 01..09) — one page, so the controls disappear entirely.
    expect(screen.getByText("Brand 01")).toBeTruthy();
    expect(visibleBrands()).toHaveLength(9);
    expect(screen.queryByTestId("wallet-tx-pagination-top")).toBeNull();
    expect(screen.queryByTestId("wallet-tx-pagination-bottom")).toBeNull();
  });

  it("returns to page 1 when the tab changes", () => {
    renderList();
    fireEvent.click(next("bottom"));

    fireEvent.click(screen.getByText("Earning Transactions"));

    // 29 of the 38 rows are earnings — the total tracks the ACTIVE tab, so all
    // three tabs get their own count rather than the unfiltered list length.
    expect(screen.getByText("Brand 01")).toBeTruthy();
    expect(screen.getAllByText("Page 1 of 2 · 29 transactions")).toHaveLength(1);
  });

  it("counts the Withdraw tab separately too", () => {
    renderList();

    fireEvent.click(screen.getByText("Withdraw Transactions"));

    // 9 withdrawals is a single page: the controls stand down on this tab.
    expect(visibleBrands()).toHaveLength(9);
    expect(screen.queryByTestId("wallet-tx-pagination-top")).toBeNull();
  });

  it("returns to page 1 when the status filter changes", () => {
    renderList();
    fireEvent.click(next("bottom"));

    fireEvent.click(screen.getByText("Status"));
    fireEvent.click(screen.getByRole("button", { name: "Success" }));

    expect(screen.getByText("Brand 01")).toBeTruthy();
    expect(screen.getAllByText("Page 1 of 3 · 38 transactions")).toHaveLength(1);
  });

  it("returns to page 1 when the date range changes", () => {
    renderList();
    fireEvent.click(next("bottom"));

    fireEvent.click(screen.getByText("Date Range"));
    fireEvent.click(screen.getByRole("button", { name: "Last 7 days" }));

    expect(screen.getByText("Brand 01")).toBeTruthy();
    expect(screen.getAllByText("Page 1 of 3 · 38 transactions")).toHaveLength(1);
  });
});

describe("wallet pagination stays out of the way when it has nothing to do (render, #1420)", () => {
  it("hides both toolbars for a single page of results", () => {
    renderList(ROWS.slice(0, WALLET_TX_PAGE_SIZE));

    expect(visibleBrands()).toHaveLength(WALLET_TX_PAGE_SIZE);
    expect(screen.queryByTestId("wallet-tx-pagination-top")).toBeNull();
    expect(screen.queryByTestId("wallet-tx-pagination-bottom")).toBeNull();
  });

  it("hides both toolbars for an empty result set", () => {
    renderList([]);

    expect(screen.queryByTestId("wallet-tx-pagination-top")).toBeNull();
    expect(screen.queryByTestId("wallet-tx-pagination-bottom")).toBeNull();
  });

  it("shows them at exactly one row past a full page", () => {
    renderList(ROWS.slice(0, WALLET_TX_PAGE_SIZE + 1));

    expect(screen.getAllByText("Page 1 of 2 · 16 transactions")).toHaveLength(1);
  });
});
