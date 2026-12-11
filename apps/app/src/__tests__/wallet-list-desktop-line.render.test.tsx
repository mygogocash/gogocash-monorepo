import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The Wallet draws the design guide's page below 1024 wide and the desktop list
 * from 1024 up (the classic phone list too, with the guide off). A rotation, a
 * resize or a fold can cross that line, and each crossing used to drop the
 * list's search, tab, filters, page, month sheet and cashback help.
 */
const GUIDE_ON = "appTextRules,guideWallet";
vi.hoisted(() => {
  // designMix.ts reads this on use; the guide-off case sets its own.
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules,guideWallet";
});
const screenSize = vi.hoisted(() => ({ width: 390 }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: screenSize.width }),
  };
});
vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("expo-router")>()),
  useRouter: () => ({ back: vi.fn(), canGoBack: () => false, navigate: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));

import type { WalletTxRow } from "@mobile/api/walletTransactions";
import { ToastProvider } from "@mobile/components/Toast";
import { CustomerWalletScreen, WalletTransactions } from "@mobile/screens/CustomerWalletScreen";
import { useWalletListView, WalletGuidePage } from "@mobile/screens/guide/wallet/WalletGuide";

const GUIDE_SEARCH = "Search shop or transaction ID";
// The first help line; the others repeat as metric hints on the desktop list.
const HELP_LINE = /Total accumulated cashback from all confirmed transactions\./;

/** Redraws the tree after each width change, as a fold or a rotation does. */
function drawAt(tree: () => ReturnType<typeof createElement>, width: number) {
  screenSize.width = width;
  const view = render(tree());
  return {
    resizeTo(next: number) {
      screenSize.width = next;
      act(() => view.rerender(tree()));
    },
  };
}

function drawWallet(width: number) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return drawAt(
    () => createElement(QueryClientProvider, { client: queryClient }, createElement(ToastProvider, null, createElement(CustomerWalletScreen))),
    width,
  );
}

const inputValue = (placeholder: string) => (screen.getByPlaceholderText(placeholder) as HTMLInputElement).value;
const selected = (role: "tab", name: string) => screen.getByRole(role, { name }).getAttribute("aria-selected");

/** A filter pill is named by its label; its choices open in a sheet and close on a pick. */
function pickFilter(pill: RegExp, option: string) {
  fireEvent.click(screen.getByRole("button", { name: pill }));
  fireEvent.click(screen.getByRole("button", { name: option }));
}
const monthPill = async () => (await screen.findByTestId("guide-wallet-month-pill")).textContent;
// The summary reads "Page 2 of 3 <middle dot> 38 transactions"; the test file stays ASCII.
const pageSummary = (page: number) => new RegExp(`^Page ${page} of 3 . 38 transactions$`);

beforeAll(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 9, 8, 12));
});
afterAll(() => vi.useRealTimers());
beforeEach(() => {
  // happy-dom has no scrollIntoView; paging calls it on web.
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = GUIDE_ON;
});

describe("Wallet list across the desktop line (1024)", () => {
  it("guide > a search, the Earned tab and September, then 1280 wide > the desktop list has the search and tab, and back at 390 the guide has all three", async () => {
    const page = drawWallet(390);
    fireEvent.change(screen.getByPlaceholderText(GUIDE_SEARCH), { target: { value: "Glow" } });
    fireEvent.click(screen.getByRole("tab", { name: "Earned" }));
    fireEvent.click(screen.getByTestId("guide-wallet-month-pill"));
    fireEvent.click(await screen.findByLabelText("Sep 2026"));
    fireEvent.click(await screen.findByText("OK"));

    page.resizeTo(1280);
    expect(inputValue("Search")).toBe("Glow");
    expect(selected("tab", "Earning Transactions")).toBe("true");

    page.resizeTo(390);
    expect(inputValue(GUIDE_SEARCH)).toBe("Glow");
    expect(selected("tab", "Earned")).toBe("true");
    expect(await monthPill()).toContain("September 2026");
  });

  it("desktop > a search, Pending, Last 30 days and the cashback help, then 390 wide > the guide has the search, and back at 1280 the list has them all", () => {
    const page = drawWallet(1280);
    fireEvent.change(screen.getByPlaceholderText("Search"), { target: { value: "Glow" } });
    pickFilter(/Status/, "Pending");
    pickFilter(/Date Range/, "Last 30 days");
    fireEvent.click(screen.getByLabelText("Explain total, withdrawable, and withdrawn cashback"));

    page.resizeTo(390);
    expect(inputValue(GUIDE_SEARCH)).toBe("Glow");

    page.resizeTo(1280);
    expect(inputValue("Search")).toBe("Glow");
    expect(screen.getByRole("button", { name: "Pending" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Last 30 days" })).toBeTruthy();
    expect(screen.getByText(HELP_LINE)).toBeTruthy();
  });

  it("month sheet > August tapped but not confirmed, then 1280 wide and back > the sheet is open on August, and OK picks it", async () => {
    const page = drawWallet(390);
    fireEvent.click(screen.getByTestId("guide-wallet-month-pill"));
    fireEvent.click(await screen.findByLabelText("Aug 2026"));

    page.resizeTo(1280);
    expect(screen.queryByText("Choose month")).toBeNull();
    page.resizeTo(390);

    expect(await screen.findByText("Choose month")).toBeTruthy();
    fireEvent.click(await screen.findByText("OK"));
    expect(await monthPill()).toContain("August 2026");
  });

  it("guide off > a search, Pending and the cashback help on the phone list, then 1280 wide and back > each stays", () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    const page = drawWallet(390);
    fireEvent.change(screen.getByPlaceholderText("Search"), { target: { value: "Glow" } });
    pickFilter(/Status/, "Pending");
    fireEvent.click(screen.getByLabelText("Explain total, withdrawable, and withdrawn cashback"));

    for (const width of [1280, 390]) {
      page.resizeTo(width);
      expect(inputValue("Search")).toBe("Glow");
      expect(screen.getByRole("button", { name: "Pending" })).toBeTruthy();
      expect(screen.getByText(HELP_LINE)).toBeTruthy();
    }
  });
});

describe("Wallet list: one place for both layouts", () => {
  const rows: readonly WalletTxRow[] = Array.from({ length: 38 }, (_, index) => ({
    amount: "+120.00",
    brand: `Brand ${String(index + 1).padStart(2, "0")}`,
    brandIsLabel: false,
    currency: "THB",
    dateLabel: "Oct 8, 2026",
    id: `tx-${index + 1}`,
    identifiers: [],
    info: "Vitamin C Serum 30ml",
    infoIsOrderId: false,
    infoIsStatusFallback: false,
    kind: "earn",
    status: "success",
    statusLabel: "Success",
    ts: new Date(2026, 9, 8, 12).getTime(),
  }));
  const money = { adjustments: null, amount: "0.00", currency: "THB", fees: "0.00", inProgress: null, myCashback: null, pending: "0.00", rejected: "0.00", total: "0.00", withdrawn: "0.00" };

  /** The screen's switch, cut down: one place, and the desktop list or the guide below the line. */
  function Layouts() {
    const listView = useWalletListView();
    return screenSize.width >= 1024
      ? createElement(WalletTransactions, { rows, viewState: listView })
      : createElement(WalletGuidePage, { money, rows, viewState: listView });
  }
  const drawLayouts = () => drawAt(() => createElement(ToastProvider, null, createElement(Layouts)), 1280);

  it("desktop page 2, then the guide and back with nothing shared changed > still page 2", () => {
    const page = drawLayouts();
    fireEvent.click(screen.getByTestId("wallet-tx-pagination-bottom-next"));

    page.resizeTo(390);
    page.resizeTo(1280);

    expect(screen.getByText(pageSummary(2))).toBeTruthy();
  });

  it("desktop page 2, then a search typed on the guide > the desktop list starts again at page 1", () => {
    const page = drawLayouts();
    fireEvent.click(screen.getByTestId("wallet-tx-pagination-bottom-next"));

    page.resizeTo(390);
    fireEvent.change(screen.getByPlaceholderText(GUIDE_SEARCH), { target: { value: "Brand" } });
    page.resizeTo(1280);

    expect(screen.getByText(pageSummary(1))).toBeTruthy();
  });
});
