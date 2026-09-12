import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * GoGoSpend is three screens that used to be reachable only in a line —
 * Overview, then "View all" one tap away, then "More ways to add" one tap past
 * that. The strip puts all three a tap apart.
 *
 * It is NOT a new navigation concept: `CustomerSectionTabs` is Quest's strip,
 * already carrying Wallet, Referral, Missing Orders and both legal screens, and
 * it renders `accessibilityRole="tablist"` for free.
 *
 * Overview stays home. Each sub-page already owns a `goBackToSpend` that pops
 * history when there is any and falls back to /spend when there is not, so the
 * back contract `spend-subpage-back` pins is unchanged by adding the strip —
 * which is why the segments navigate between the real routes rather than
 * swapping bodies inside one.
 */
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const router = vi.hoisted(() => ({
  back: vi.fn(),
  canGoBack: vi.fn(() => true),
  push: vi.fn(),
  replace: vi.fn(),
}));
vi.mock("expo-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("expo-router")>();
  return {
    ...actual,
    Redirect: () => null,
    useRouter: () => router,
    usePathname: () => "/spend",
  };
});

vi.mock("@mobile/config/featureFlags", async () => {
  const actual = await vi.importActual<
    typeof import("@mobile/config/featureFlags")
  >("@mobile/config/featureFlags");
  return { ...actual, isSpendEnabled: () => true };
});
vi.mock("@mobile/navigation/appChrome", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/navigation/appChrome")>();
  return { ...actual, useMarketSpendEnabled: () => true };
});
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: true }),
}));

type SpendSummaryShape = {
  month: string;
  expense_minor: number;
  income_minor: number;
  pie: Array<{ category: string; amount_minor: number }>;
  pie_in: Array<{ category: string; amount_minor: number }>;
  tx_count: number;
  successful_import_count: number;
};

const spendApi = vi.hoisted(() => ({
  addSpendTx: vi.fn(async () => ({ id: "tx-new" })),
  deleteSpendTx: vi.fn(async () => undefined),
  fetchSpendCategories: vi.fn(async () => [] as unknown[]),
  fetchSpendMonths: vi.fn(async () => [] as unknown[]),
  fetchSpendSummary: vi.fn(async (_month: string) => null as unknown),
  fetchSpendTxs: vi.fn(async () => [] as unknown[]),
  updateSpendTx: vi.fn(async () => undefined),
}));
vi.mock("@mobile/spend/spendResource", () => spendApi);
vi.mock("@mobile/spend/spendTelemetry", () => ({
  trackSpendTxAdded: vi.fn(),
}));

import { CustomerSpendScreen } from "@mobile/screens/CustomerSpendScreen";
import {
  SPEND_INTRO_STORAGE_KEY,
  setSpendIntroStoreForTests,
} from "@mobile/spend/spendIntro";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

function summaryFor(month: string): SpendSummaryShape {
  return {
    month,
    expense_minor: 123_456,
    income_minor: 50_000,
    pie: [{ category: "Food", amount_minor: 123_456 }],
    pie_in: [],
    tx_count: 3,
    successful_import_count: 0,
  };
}

function renderFrontPage() {
  return render(
    createElement(
      ThemeProvider,
      {},
      createElement(LocaleProvider, {}, createElement(CustomerSpendScreen)),
    ),
  );
}

beforeEach(() => {
  for (const fn of Object.values(spendApi)) fn.mockReset();
  spendApi.addSpendTx.mockResolvedValue({ id: "tx-new" });
  spendApi.fetchSpendCategories.mockResolvedValue([]);
  spendApi.fetchSpendMonths.mockResolvedValue([]);
  spendApi.fetchSpendTxs.mockResolvedValue([]);
  spendApi.fetchSpendSummary.mockImplementation(async (month: string) =>
    summaryFor(month),
  );
  router.push.mockClear();
  router.replace.mockClear();
  setSpendIntroStoreForTests({
    getItem: (key) => (key === SPEND_INTRO_STORAGE_KEY ? "1" : null),
    setItem: () => undefined,
  });
});

describe("GoGoSpend section tabs", () => {
  it("given the front page > then all three sections are one tap apart", async () => {
    renderFrontPage();

    expect(await screen.findByText("Overview")).toBeTruthy();
    expect(await screen.findByText("Records")).toBeTruthy();
    expect(await screen.findByText("Add")).toBeTruthy();
  });

  it("given the front page > then Overview is the selected tab", async () => {
    renderFrontPage();

    const overview = await screen.findByText("Overview");
    const tab = overview.closest('[role="tab"]');
    expect(tab?.getAttribute("aria-selected")).toBe("true");
  });

  it("given a tap on Records > then the records page opens", async () => {
    renderFrontPage();

    fireEvent.click(await screen.findByText("Records"));

    expect(router.push).toHaveBeenCalledWith("/spend/all");
  });

  it("given a tap on Add > then the import page opens", async () => {
    renderFrontPage();

    fireEvent.click(await screen.findByText("Add"));

    expect(router.push).toHaveBeenCalledWith("/spend/import");
  });

  it("given a tap on Overview while already there > then it navigates nowhere", async () => {
    renderFrontPage();

    fireEvent.click(await screen.findByText("Overview"));

    expect(router.push).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
  });
});
