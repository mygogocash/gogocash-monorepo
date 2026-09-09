import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Same seam the sibling wallet render suites mock: the screen module pulls in
// AccountPageShell -> ... -> expo-localization, which needs the native `expo`
// global that does not exist under happy-dom.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import type { WalletTxRow } from "@mobile/api/walletTransactions";
import { ToastProvider } from "@mobile/components/Toast";
import { webWalletEmptyState } from "@mobile/design/webDesignParity";
import { WalletTransactions } from "@mobile/screens/CustomerWalletScreen";

// #1864 — the transaction list adopts the shared CustomerRouteState and stops
// telling a member with fifty-two transactions and a typo that their wallet is
// empty. Zero-state (nothing ever earned) and no-results (filters matched
// nothing) are distinct answers, and no-results carries a clear-filters reset.
const BASE_TS = 1774656000000; // ~Mar 28, 2026 — matches the screen's anchor.

function txRow(index: number): WalletTxRow {
  return {
    amount: "+120.00",
    brand: `Brand ${String(index).padStart(2, "0")}`,
    brandIsLabel: false,
    currency: "THB",
    dateLabel: "Mar 28, 2026",
    id: `tx-${index}`,
    identifiers: [],
    info: "Vitamin C Serum 30ml",
    infoIsOrderId: false,
    infoIsStatusFallback: false,
    kind: "earn",
    status: "success",
    statusLabel: "Success",
    ts: BASE_TS,
  };
}

const ROWS: readonly WalletTxRow[] = Array.from({ length: 3 }, (_, i) =>
  txRow(i + 1),
);

function renderList(rows: readonly WalletTxRow[]) {
  return render(
    createElement(
      ToastProvider,
      null,
      createElement(WalletTransactions, { rows }),
    ),
  );
}

const NO_RESULTS_TITLE = "No transactions match";
const NO_RESULTS_BODY = "Try a different word, status or date range.";

beforeEach(() => {
  // scrollIntoView is not implemented by happy-dom; filter resets call it on web.
  Element.prototype.scrollIntoView = vi.fn();
});

describe("wallet transactions — zero-state vs no-results (#1864)", () => {
  it("zero-state > given no transactions at all > shows the invite copy and founder illustration", () => {
    renderList([]);
    expect(screen.getByText(webWalletEmptyState.title)).toBeTruthy();
    expect(screen.getByText(webWalletEmptyState.subtitle)).toBeTruthy();
    expect(screen.getByTestId("wallet-empty-illustration")).toBeTruthy();
    // A member who never earned is not told their FILTERS failed.
    expect(screen.queryByText(NO_RESULTS_TITLE)).toBeNull();
    expect(screen.queryByText("Clear filters")).toBeNull();
  });

  it("no-results > given a search that matches nothing > shows distinct copy, not the zero-state lie", () => {
    renderList(ROWS);
    fireEvent.change(screen.getByPlaceholderText("Search"), {
      target: { value: "no-such-brand" },
    });

    expect(screen.getByText(NO_RESULTS_TITLE)).toBeTruthy();
    expect(screen.getByText(NO_RESULTS_BODY)).toBeTruthy();
    // The zero-state invite ("go shopping!") would be a lie here.
    expect(screen.queryByText(webWalletEmptyState.title)).toBeNull();
    expect(screen.queryByTestId("wallet-empty-illustration")).toBeNull();
  });

  it("no-results > clear filters resets every narrowing control and brings the rows back", () => {
    renderList(ROWS);
    fireEvent.change(screen.getByPlaceholderText("Search"), {
      target: { value: "no-such-brand" },
    });
    expect(screen.getByText(NO_RESULTS_TITLE)).toBeTruthy();

    fireEvent.click(screen.getByText("Clear filters"));

    expect(screen.queryByText(NO_RESULTS_TITLE)).toBeNull();
    expect(screen.getByText("Brand 01")).toBeTruthy();
    expect((screen.getByPlaceholderText("Search") as HTMLInputElement).value).toBe("");
  });
});
