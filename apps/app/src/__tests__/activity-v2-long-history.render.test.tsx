import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * A long Activity history (500 rows): only the first page renders, every row
 * gets its own position in the list, and paging in more renders only the new
 * rows — the rows already on screen are memoised and do not render again.
 */

const state = vi.hoisted(() => ({
  post: vi.fn(),
  // Each render of a row calls useSessionEntrance("activity-rows", index).
  rowRenders: [] as number[],
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ accountDataSource: "backend", apiUrl: "https://api.test" }),
}));
vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({ get: state.post, post: state.post }),
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({
    _id: "user-a",
    access_token: "user-a-token",
    region: "TH",
  }),
}));
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ ready: true, isAuthed: true }),
}));
vi.mock("@mobile/i18n/LocaleProvider", () => ({
  useLocale: () => ({ locale: "en", region: "TH" }),
  useRegion: () => ({ region: "TH", regionSource: "default", setRegion: () => {} }),
}));
vi.mock("@mobile/navigation/appChrome", () => ({
  useSessionAppChrome: () => ({
    features: { missing_order: "live", support_chat: "hidden" },
  }),
}));
vi.mock("expo-router", () => ({
  Link: ({ children }: { children: ReactNode }) => children,
  useRouter: () => ({
    back: vi.fn(),
    canGoBack: () => false,
    dismissTo: vi.fn(),
    navigate: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
  }),
  usePathname: () => "/wallet",
  useLocalSearchParams: () => ({}),
}));
vi.mock("@mobile/components/v2/useSessionEntrance", () => ({
  resetSessionEntrances: () => {},
  useSessionEntrance: (key: string, index = 0) => {
    if (key === "activity-rows") state.rowRenders.push(index);
    return { firstPlay: false, style: {} };
  },
}));

import { CustomerActivityV2Screen } from "@mobile/screens/v2/activity/CustomerActivityV2Screen";
import { WALLET_TX_PAGE_SIZE } from "@mobile/wallet/transactionPagination";

const ROW_COUNT = 500;
const START = Date.now();

// Newest first: conversion i is i seconds old, so it is the i-th row shown.
const conversions = Array.from({ length: ROW_COUNT }, (_, index) => ({
  conversion_id: 600000 + index,
  conversion_status: "approved",
  currency: "THB",
  datetime_conversion: new Date(START - index * 1_000).toISOString(),
  offer_name_display: `Shop ${index + 1}`,
  payoutNew: 10,
}));

function serve() {
  state.post.mockImplementation(async (path: string) => {
    if (path.includes("list-check")) {
      return {
        allConversions: conversions,
        withdrawList: [],
        totalsByStatusAndCurrency: [{ status: "approved", totalTHB: ROW_COUNT * 10 }],
        withdrawSumThbApproved: { netAmount: 0 },
      };
    }
    if (path.includes("check-my-cashback")) {
      return { availableTHB: 0, totalMyCashbackTHB: 0, myCashbackUserUnlinked: true };
    }
    if (path.includes("/withdraw/check")) return { netAmountTHB: 0, totalPayoutTHB: 0 };
    return {};
  });
}

function renderedRowIds(): string[] {
  return screen
    .queryAllByTestId(/^activity-row-/)
    .map((node) => node.getAttribute("data-testid") ?? "");
}

function expectedRowIds(count: number): string[] {
  return conversions.slice(0, count).map((row) => `activity-row-conv-${row.conversion_id}`);
}

const range = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, offset) => from + offset);

beforeEach(() => {
  state.post.mockReset();
  state.rowRenders = [];
});

describe("Activity v2 — long history", () => {
  it("renders one page of 500 rows, indexes each by position, and re-renders none on Show more", async () => {
    serve();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <CustomerActivityV2Screen />
      </QueryClientProvider>,
    );

    expect(await screen.findByText(`Shop ${WALLET_TX_PAGE_SIZE}`)).toBeTruthy();
    // Not every row: only the first page, newest first.
    expect(renderedRowIds()).toEqual(expectedRowIds(WALLET_TX_PAGE_SIZE));
    expect(screen.queryByText(`Shop ${ROW_COUNT}`)).toBeNull();
    // Each rendered row got its own position, in list order.
    expect(state.rowRenders).toEqual(range(0, WALLET_TX_PAGE_SIZE));

    state.rowRenders = [];
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));

    expect(renderedRowIds()).toEqual(expectedRowIds(WALLET_TX_PAGE_SIZE * 2));
    // Only the new page renders; the first page's rows are memoised.
    expect(state.rowRenders).toEqual(range(WALLET_TX_PAGE_SIZE, WALLET_TX_PAGE_SIZE * 2));
    expect(screen.getByRole("button", { name: "Show more" })).toBeTruthy();
  });
});
