import { createElement } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * GoGoSpend must never paint a failed read as an empty ledger.
 *
 * Seen on the iPhone 17 Pro Max simulator on 2026-09-11: every spend read
 * returned 428 and the card rendered ฿0.00, "No last month to compare" and
 * "Nothing recorded yet". A member with a month of records would have been
 * told they had none — on the one screen in the app that is about their money.
 *
 * Two separate faults, pinned separately below:
 *
 *   · `refresh()` caught everything and left `summary` null, so every
 *     `summary?.<field> ?? 0` downstream rendered a confident zero.
 *   · the panel's feedback line is rendered AFTER the whole summary card while
 *     the Save button that sets it sits at the top of the page, so "Could not
 *     save that" landed a screenful below the fold and Save looked inert.
 *
 * The third test is about document order, not about the string existing. A
 * `findByText` on the message passes today — that is exactly why the bug
 * shipped.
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
  // Typed with its month argument: these tests drive it per-month, so a
  // zero-arg inference would not accept `mockImplementation((month) => ...)`.
  fetchSpendSummary: vi.fn(
    async (_month: string) => null as SpendSummaryShape | null,
  ),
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

type SpendSummaryShape = {
  month: string;
  expense_minor: number;
  income_minor: number;
  pie: Array<{ category: string; amount_minor: number }>;
  pie_in: Array<{ category: string; amount_minor: number }>;
  tx_count: number;
  successful_import_count: number;
};

/** A month that really did happen, so a zero on screen can only be a lie. */
function summaryFor(month: string): SpendSummaryShape {
  return {
    month,
    expense_minor: 1_234_56,
    income_minor: 50_000,
    pie: [{ category: "Food", amount_minor: 1_234_56 }],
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
  router.push.mockClear();
  // The first look hides the card entirely until this phone has dismissed it.
  setSpendIntroStoreForTests({
    getItem: (key) => (key === SPEND_INTRO_STORAGE_KEY ? "1" : null),
    setItem: () => undefined,
  });
});

describe("GoGoSpend summary > a failed read is not an empty month", () => {
  it("given the month will not load > then it says so and states no figure", async () => {
    spendApi.fetchSpendSummary.mockRejectedValue(new Error("428"));

    renderFrontPage();

    expect(await screen.findByText("We could not load this month")).toBeTruthy();
    /*
     * The two claims that must not survive a failure. Both are statements
     * about the member's data, and neither was true on the simulator.
     */
    expect(screen.queryByText("Nothing recorded yet")).toBeNull();
    expect(screen.queryByText("No last month to compare")).toBeNull();
  });

  it("given only last month will not load > then it claims nothing about last month", async () => {
    spendApi.fetchSpendSummary.mockImplementation(async (month: string) =>
      month === "2026-08" ? Promise.reject(new Error("428")) : summaryFor(month),
    );

    renderFrontPage();

    // This month arrived, so the card draws.
    expect(await screen.findByText("View all")).toBeTruthy();
    /*
     * "No last month to compare" is a claim that last month held nothing. We
     * do not know that — the request failed. Say nothing instead.
     */
    expect(screen.queryByText("No last month to compare")).toBeNull();
  });
});

describe("GoGoSpend save > the reason lands where the member is looking", () => {
  it("given the save fails > then the message renders inside the sheet, beside Save", async () => {
    spendApi.fetchSpendSummary.mockImplementation(async (month: string) =>
      summaryFor(month),
    );
    spendApi.addSpendTx.mockRejectedValue(new Error("428"));

    renderFrontPage();

    fireEvent.click(await screen.findByLabelText("Add a transaction"));
    const amount = await screen.findByLabelText("Amount in baht");
    fireEvent.change(amount, { target: { value: "1234.56" } });
    // A Pressable that has just become enabled drops a click sent in the same
    // tick under loop contention (#2219) — let the tree settle first.
    await act(async () => {});
    fireEvent.click(await screen.findByText("Save"));

    const message = await screen.findByText("Could not save that. Try again.");

    /*
     * The whole defect, and the assertion has got STRICTER since the panel
     * became a sheet. The string existing proves nothing: it existed on the
     * simulator too, a full screen below the button that produced it. It now
     * has to share an ancestor with the Save button that set it, which is a
     * containment claim rather than a document-order one — a message could
     * satisfy "before the summary card" and still be nowhere near the button.
     */
    const save = screen.getByText("Save");
    const sheet = save.closest('[class*="css-view"]')?.parentElement ?? null;
    expect(sheet).not.toBeNull();
    expect(sheet?.contains(message)).toBe(true);
  });

  it("given the save fails > then it does not read like a success", async () => {
    spendApi.fetchSpendSummary.mockImplementation(async (month: string) =>
      summaryFor(month),
    );
    spendApi.addSpendTx.mockRejectedValue(new Error("428"));

    renderFrontPage();

    fireEvent.click(await screen.findByLabelText("Add a transaction"));
    const amount = await screen.findByLabelText("Amount in baht");
    fireEvent.change(amount, { target: { value: "1234.56" } });
    await act(async () => {});
    fireEvent.click(await screen.findByText("Save"));

    const failure = await screen.findByText("Could not save that. Try again.");

    // Success and failure both rendered in `colors.ink` and were identical.
    await waitFor(() => {
      expect(spendApi.addSpendTx).toHaveBeenCalledTimes(1);
    });
    // `testID` lands as `data-testid` under react-native-web, which is how
    // AccountPageShell's own sticky header is pinned.
    expect(failure.getAttribute("data-testid")).toBe("spend-message-bad");
  });
});
