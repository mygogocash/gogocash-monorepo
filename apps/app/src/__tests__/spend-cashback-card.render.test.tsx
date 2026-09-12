import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Cashback in second position, behind the month's own figures (owner call
 * 2026-09-11).
 *
 * The card has two halves and they are not the same kind of number. EARNED is
 * money GoGoCash already paid, mirrored into the diary as autolog income.
 * OPPORTUNITIES is a count of purchases at brands that pay cashback — and only
 * ever a count, because the offer match carries `{ href, offer_name }` and no
 * rate at all. A baht figure on that half could only be invented.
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
vi.mock("@mobile/spend/spendTelemetry", () => ({ trackSpendTxAdded: vi.fn() }));

import { CustomerSpendScreen } from "@mobile/screens/CustomerSpendScreen";
import {
  SPEND_INTRO_STORAGE_KEY,
  setSpendIntroStoreForTests,
} from "@mobile/spend/spendIntro";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

function summaryFor(
  month: string,
  extra: { cashback_minor?: number; missed_offer_count?: number } = {},
) {
  return {
    month,
    expense_minor: 123_456,
    income_minor: 88_000,
    pie: [{ category: "Food", amount_minor: 123_456 }],
    pie_in: [],
    tx_count: 3,
    successful_import_count: 0,
    ...extra,
  };
}

function renderWith(extra: {
  cashback_minor?: number;
  missed_offer_count?: number;
}) {
  spendApi.fetchSpendSummary.mockImplementation(async (month: string) =>
    summaryFor(month, extra),
  );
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
  router.push.mockClear();
  setSpendIntroStoreForTests({
    getItem: (key) => (key === SPEND_INTRO_STORAGE_KEY ? "1" : null),
    setItem: () => undefined,
  });
});

describe("GoGoSpend cashback card", () => {
  it("given cashback was earned > then it states the amount as money", async () => {
    renderWith({ cashback_minor: 38_000, missed_offer_count: 0 });

    expect(await screen.findByTestId("spend-cashback-card")).toBeTruthy();
    expect(await screen.findByText("฿380.00")).toBeTruthy();
  });

  it("given purchases matched a live offer > then it counts them and names no baht", async () => {
    renderWith({ cashback_minor: 0, missed_offer_count: 2 });

    const offers = await screen.findByTestId("spend-missed-offers");
    expect(offers.textContent).toContain("2");
    /*
     * The assertion that matters. There is no rate in the offer data, so any
     * figure here would be a guess about money — on the screen a member opens
     * to find out what their money actually did.
     */
    expect(offers.textContent).not.toContain("฿");
  });

  it("given no cashback and no offer matched > then the card stays away", async () => {
    renderWith({ cashback_minor: 0, missed_offer_count: 0 });

    // Waiting on something that does render, so the absence below is real
    // rather than a card that simply had not arrived yet.
    expect(await screen.findByText("View all")).toBeTruthy();
    expect(screen.queryByTestId("spend-cashback-card")).toBeNull();
  });

  it("given an older API with neither field > then the card stays away", async () => {
    renderWith({});

    expect(await screen.findByText("View all")).toBeTruthy();
    expect(screen.queryByTestId("spend-cashback-card")).toBeNull();
  });
});
