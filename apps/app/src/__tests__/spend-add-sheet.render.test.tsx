import { createElement } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Adding moves into a sheet so the month's numbers own the first screen.
 *
 * This REVERSES an owner call of 2026-08-30 — "adding comes first and stays
 * open: no button to press before you can type" — approved on 2026-09-11 on
 * the evidence that the always-open panel pushed the summary card below the
 * fold on every phone. That is how the fabricated ฿0.00 in `1be840dd` went
 * unseen for as long as it did: nobody scrolled far enough to disbelieve it.
 *
 * The trade the reversal makes is one tap before typing. The first test is
 * what that tap buys, and is the point of the whole change.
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

function renderFrontPage() {
  spendApi.fetchSpendSummary.mockImplementation(async (month: string) => ({
    month,
    expense_minor: 123_456,
    income_minor: 0,
    pie: [{ category: "Food", amount_minor: 123_456 }],
    pie_in: [],
    tx_count: 1,
    successful_import_count: 0,
  }));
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

describe("GoGoSpend add sheet", () => {
  it("given the page opens > then the month's numbers lead and the form is away", async () => {
    renderFrontPage();

    // The whole reason for the reversal: the card is no longer pushed down the
    // page by a form nobody asked for yet.
    expect(await screen.findByText("View all")).toBeTruthy();
    expect(screen.queryByLabelText("Amount in baht")).toBeNull();
  });

  it("given the page opens > then a button offers to add one", async () => {
    renderFrontPage();

    expect(await screen.findByLabelText("Add a transaction")).toBeTruthy();
  });

  it("given the button is pressed > then the form arrives", async () => {
    renderFrontPage();

    fireEvent.click(await screen.findByLabelText("Add a transaction"));

    expect(await screen.findByLabelText("Amount in baht")).toBeTruthy();
  });

  it("given an amount and a category > then it saves and the sheet closes", async () => {
    renderFrontPage();

    fireEvent.click(await screen.findByLabelText("Add a transaction"));
    const amount = await screen.findByLabelText("Amount in baht");
    fireEvent.change(amount, { target: { value: "240.50" } });
    // A Pressable that has just become enabled drops a click sent in the same
    // tick under loop contention (#2219) — let the tree settle first.
    await act(async () => {});
    fireEvent.click(await screen.findByText("Save"));

    await waitFor(() => {
      expect(spendApi.addSpendTx).toHaveBeenCalledTimes(1);
    });
    expect(spendApi.addSpendTx).toHaveBeenCalledWith(
      expect.objectContaining({ amount_minor: 24050, type: "expense" }),
    );
    await waitFor(() => {
      expect(screen.queryByLabelText("Amount in baht")).toBeNull();
    });
  });

  it("given the save fails > then the sheet stays open and says why", async () => {
    renderFrontPage();
    spendApi.addSpendTx.mockRejectedValue(new Error("428"));

    fireEvent.click(await screen.findByLabelText("Add a transaction"));
    const amount = await screen.findByLabelText("Amount in baht");
    fireEvent.change(amount, { target: { value: "10" } });
    await act(async () => {});
    fireEvent.click(await screen.findByText("Save"));

    /*
     * Closing on failure would throw away what they typed AND hide the reason
     * — the exact pairing that made Save look inert before `1be840dd`.
     */
    expect(
      await screen.findByText("Could not save that. Try again."),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Amount in baht")).toBeTruthy();
  });

  it("given the sheet is open > then it can be closed without saving", async () => {
    renderFrontPage();

    fireEvent.click(await screen.findByLabelText("Add a transaction"));
    expect(await screen.findByLabelText("Amount in baht")).toBeTruthy();
    fireEvent.click(await screen.findByLabelText("Close"));

    await waitFor(() => {
      expect(screen.queryByLabelText("Amount in baht")).toBeNull();
    });
    expect(spendApi.addSpendTx).not.toHaveBeenCalled();
  });
});
