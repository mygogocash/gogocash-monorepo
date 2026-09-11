import { createElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Owner's GoGoSpend pass, 2026-09-11 — the two changes that are behaviour
 * rather than markup, mounted for real:
 *
 *   · the records page can now save an expense without leaving for the panel
 *   · the summary card's body is the View all target, and the filters inside
 *     that card still filter instead of navigating
 *
 * The source-level pins live in `spend-uiux-round.test.ts`. They cannot catch
 * the failure that matters here: on web a Pressable renders a <button>, so a
 * filter nested inside the navigating Pressable would fire BOTH handlers and
 * no string assertion would notice.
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
  // Spread the real module: the page shell around this screen also reaches for
  // `usePathname`, `Link` and friends, and a bare mock takes those away.
  const actual = await importOriginal<typeof import("expo-router")>();
  return {
    ...actual,
    Redirect: () => null,
    useRouter: () => router,
    usePathname: () => "/spend/all",
  };
});

vi.mock("@mobile/config/featureFlags", async () => {
  const actual = await vi.importActual<
    typeof import("@mobile/config/featureFlags")
  >("@mobile/config/featureFlags");
  return { ...actual, isSpendEnabled: () => true };
});
vi.mock("@mobile/navigation/appChrome", async (importOriginal) => {
  // Only the flag is forced; the bottom nav around the page needs the rest.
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
  fetchSpendSummary: vi.fn(async () => null),
  fetchSpendTxs: vi.fn(async () => [] as unknown[]),
  updateSpendTx: vi.fn(async () => undefined),
}));
vi.mock("@mobile/spend/spendResource", () => spendApi);
vi.mock("@mobile/spend/spendTelemetry", () => ({
  trackSpendTxAdded: vi.fn(),
}));

import { CustomerSpendAllScreen } from "@mobile/screens/CustomerSpendAllScreen";
import { CustomerSpendScreen } from "@mobile/screens/CustomerSpendScreen";
import {
  SPEND_INTRO_STORAGE_KEY,
  setSpendIntroStoreForTests,
} from "@mobile/spend/spendIntro";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

function renderRecordsPage() {
  return render(
    createElement(
      ThemeProvider,
      {},
      createElement(LocaleProvider, {}, createElement(CustomerSpendAllScreen)),
    ),
  );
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
  for (const fn of Object.values(spendApi)) fn.mockClear();
  router.push.mockClear();
  /*
   * The front page shows its one-off first look until this phone has dismissed
   * it, and the summary card is not rendered underneath — so the intro has to
   * be marked seen before the card can be reached at all.
   */
  setSpendIntroStoreForTests({
    getItem: (key) => (key === SPEND_INTRO_STORAGE_KEY ? "1" : null),
    setItem: () => undefined,
  });
});

describe("GoGoSpend records page > add an expense from here", () => {
  it("given an amount and a category > then it saves without leaving the page", async () => {
    renderRecordsPage();

    fireEvent.click(await screen.findByText("＋ Add expense"));

    const amount = await screen.findByLabelText("Amount in baht");
    fireEvent.change(amount, { target: { value: "240.50" } });
    fireEvent.click(await screen.findByText("Travel"));
    fireEvent.click(await screen.findByText("Save"));

    await waitFor(() => {
      expect(spendApi.addSpendTx).toHaveBeenCalledTimes(1);
    });
    expect(spendApi.addSpendTx).toHaveBeenCalledWith(
      expect.objectContaining({
        amount_minor: 24050,
        category: "Travel",
        type: "expense",
      }),
    );
    // Filed under a real day, and the list re-read so the row shows up.
    const [body] = spendApi.addSpendTx.mock.calls[0] as unknown as [
      { occurred_on: string },
    ];
    expect(body.occurred_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(spendApi.fetchSpendTxs).toHaveBeenCalledTimes(2);
    expect(router.push).not.toHaveBeenCalled();
  });

  it("given no amount > then it says so and saves nothing", async () => {
    renderRecordsPage();

    fireEvent.click(await screen.findByText("＋ Add expense"));
    fireEvent.click(await screen.findByText("Save"));

    expect(await screen.findByText("Type an amount first.")).toBeTruthy();
    expect(spendApi.addSpendTx).not.toHaveBeenCalled();
  });

  it("given the form is open > then Cancel closes it again", async () => {
    renderRecordsPage();

    fireEvent.click(await screen.findByText("＋ Add expense"));
    fireEvent.click(await screen.findByText("Cancel"));

    await waitFor(() => {
      expect(screen.queryByLabelText("Amount in baht")).toBeNull();
    });
  });
});

describe("GoGoSpend summary card > the body is the View all target", () => {
  it("given a tap on the month's numbers > then the records page opens", async () => {
    renderFrontPage();

    /*
     * "This month so far" is inside the tappable body and is not itself a
     * control — exactly the kind of spot a finger lands on.
     */
    const [figureLabel] = await screen.findAllByText("Left over");
    fireEvent.click(figureLabel);

    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith("/spend/all");
    });
  });

  it("given a tap on a direction filter > then it filters and does NOT navigate", async () => {
    renderFrontPage();

    /*
     * The filters sit in the same card. On web every Pressable is a <button>,
     * so nesting them inside the navigating one would fire both handlers and
     * leave the page the member was filtering.
     */
    // "Income" since the 2026-09-11 rename; findAll because the word now
    // appears on the panel switch as well as this filter.
    const [incomeFilter] = await screen.findAllByRole("button", {
      name: "Income",
    });
    fireEvent.click(incomeFilter);

    // The chart retitles itself for the chosen direction — the filter worked…
    expect(await screen.findByText("Where it came from")).toBeTruthy();
    // …and the page did not move out from under it.
    expect(router.push).not.toHaveBeenCalled();
  });

  it("given the panel's own switch > then it reads Expense and Income", async () => {
    renderFrontPage();

    // The panel moved into a sheet so the month's numbers own the first
    // screen; the switch it holds is unchanged.
    fireEvent.click(await screen.findByLabelText("Add a transaction"));

    /*
     * Scoped to the sheet, because the 2026-09-11 rename put the same two words
     * on the summary filters below. An unscoped `getByText` would now be
     * ambiguous — and a `findAll` that merely counted them would pass even if
     * the switch itself had lost its labels.
     */
    const save = await screen.findByText("Save");
    const sheet = save.closest('[class*="css-view"]')?.parentElement ?? null;
    expect(sheet).not.toBeNull();
    const inSheet = (label: string) =>
      Array.from(sheet?.querySelectorAll("*") ?? []).some(
        (node) => node.textContent === label,
      );
    expect(inSheet("Expense")).toBe(true);
    expect(inSheet("Income")).toBe(true);
  });
});
