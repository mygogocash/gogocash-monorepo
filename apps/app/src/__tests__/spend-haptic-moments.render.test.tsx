import { createElement } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The first test in this app that asserts a MOMENT fires a KIND of haptic
 * (the haptic language, owner approved 2026-10-22: valueChanged, press,
 * success, failure, attention).
 *
 * `motion-haptic-policy.test.ts` could only ever compare strings, because
 * nothing read the table. `haptic-moments.test.ts` proves the reader. This
 * proves the wiring: press the control a member presses, and see the motor
 * the policy names — and, for the moments the policy silences, see nothing.
 *
 * The silent half is the half that rots. Nobody notices a haptic that was
 * never added; everybody notices one that was.
 */
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const haptics = vi.hoisted(() => ({
  moment: vi.fn(async (_kind: string) => {}),
}));
vi.mock("@mobile/lib/haptics", () => ({ haptics }));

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
import { CustomerSpendAllScreen } from "@mobile/screens/CustomerSpendAllScreen";
import {
  SPEND_INTRO_STORAGE_KEY,
  setSpendIntroStoreForTests,
} from "@mobile/spend/spendIntro";
import { spendMonthLabel } from "@mobile/spend/spendFrontPage";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

/** Which kinds ran, in no particular order — the assertion every test makes. */
function fired() {
  return [...new Set(haptics.moment.mock.calls.map(([kind]) => kind))].sort();
}

/** How many times one kind ran. */
function times(kind: string) {
  return haptics.moment.mock.calls.filter(([fired]) => fired === kind).length;
}

function renderOverview() {
  spendApi.fetchSpendSummary.mockImplementation(async (month: string) => ({
    month,
    expense_minor: 123_456,
    income_minor: 20_000,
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
  for (const fn of Object.values(haptics)) fn.mockReset();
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

describe("GoGoSpend overview > moments that fire", () => {
  it("given the direction filter changes > then it fires valueChanged, once", async () => {
    renderOverview();

    /*
     * Plain "Income" text is ambiguous on this screen even before the sheet
     * opens: the frame card and the duo bar both print the bare word too
     * (CustomerSpendScreen.tsx:1262,1326), and neither is the filter. Scoped
     * to the accessible button name, which only the segment control carries —
     * the frame/duo copy sits inside the "View all" Pressable, whose
     * accessibilityLabel overrides its own text for the accessible name.
     */
    fireEvent.click(await screen.findByRole("button", { name: "Income" }));

    expect(fired()).toEqual(["valueChanged"]);
    expect(times("valueChanged")).toBe(1);
  });

  it("given the add button is pressed > then the sheet rises in silence (sheets get no haptic)", async () => {
    renderOverview();

    fireEvent.click(await screen.findByLabelText("Add a transaction"));

    expect(fired()).toEqual([]);
  });

  it("given the sheet's Expense/Income switch > then it fires valueChanged", async () => {
    renderOverview();
    fireEvent.click(await screen.findByLabelText("Add a transaction"));
    await act(async () => {});
    haptics.moment.mockClear();

    // The panel's own switch, inside the sheet — the same words as the filter
    // above, so scope the query to the sheet's copy by picking the second one.
    const switches = await screen.findAllByText("Income");
    fireEvent.click(switches[switches.length - 1]);

    expect(fired()).toEqual(["valueChanged"]);
  });

  it("given a category chip is picked > then it fires valueChanged", async () => {
    renderOverview();
    fireEvent.click(await screen.findByLabelText("Add a transaction"));
    await act(async () => {});
    haptics.moment.mockClear();

    fireEvent.click(await screen.findByText("Travel"));

    expect(fired()).toEqual(["valueChanged"]);
  });

  it("given a save lands > then it fires success and never failure", async () => {
    renderOverview();
    fireEvent.click(await screen.findByLabelText("Add a transaction"));
    const amount = await screen.findByLabelText("Amount in baht");
    fireEvent.change(amount, { target: { value: "240.50" } });
    // #2219: a just-enabled Pressable drops a click sent in the same tick.
    await act(async () => {});
    haptics.moment.mockClear();
    fireEvent.click(await screen.findByText("Save"));

    await waitFor(() => {
      expect(times("success")).toBe(1);
    });
    expect(times("failure")).toBe(0);
  });

  it("given the save fails > then it fires failure and never success", async () => {
    renderOverview();
    spendApi.addSpendTx.mockRejectedValue(new Error("428"));
    fireEvent.click(await screen.findByLabelText("Add a transaction"));
    const amount = await screen.findByLabelText("Amount in baht");
    fireEvent.change(amount, { target: { value: "10" } });
    await act(async () => {});
    haptics.moment.mockClear();
    fireEvent.click(await screen.findByText("Save"));

    await waitFor(() => {
      expect(times("failure")).toBe(1);
    });
    expect(times("success")).toBe(0);
  });

  it("given a month is picked > then it fires valueChanged", async () => {
    const currentMonth = new Date(Date.now() + 7 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 7);
    spendApi.fetchSpendMonths.mockResolvedValue([
      { month: currentMonth, expense_minor: 123_456, income_minor: 0 },
      { month: "2026-08", expense_minor: 90_000, income_minor: 0 },
    ]);
    renderOverview();

    fireEvent.click(
      await screen.findByLabelText(spendMonthLabel(currentMonth, "en")),
    );
    // #2219: the month row this click is about to hit was just mounted by
    // the click above (opening the dropdown) — a just-enabled Pressable
    // drops a click sent in the same tick.
    await act(async () => {});
    haptics.moment.mockClear();
    fireEvent.click(await screen.findByText(spendMonthLabel("2026-08", "en")));

    expect(fired()).toEqual(["valueChanged"]);
  });
});

describe("GoGoSpend overview > moments the policy silences", () => {
  it("given the month menu is opened > then nothing fires", async () => {
    /*
     * Opening a menu commits nothing. The policy's rule is feedback only where
     * something COMMITTED, and a buzz on open followed by a buzz on pick is the
     * double-tap that makes a phone feel cheap rather than expensive.
     */
    const currentMonth = new Date(Date.now() + 7 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 7);
    spendApi.fetchSpendMonths.mockResolvedValue([
      { month: currentMonth, expense_minor: 123_456, income_minor: 0 },
      { month: "2026-08", expense_minor: 90_000, income_minor: 0 },
    ]);
    renderOverview();

    fireEvent.click(
      await screen.findByLabelText(spendMonthLabel(currentMonth, "en")),
    );

    expect(fired()).toEqual([]);
  });

  it("given View all navigates away > then nothing fires (motion.haptic.navigate)", async () => {
    renderOverview();

    fireEvent.click(await screen.findByText("View all"));

    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith("/spend/all");
    });
    expect(fired()).toEqual([]);
  });
});

function renderRecords() {
  return render(
    createElement(
      ThemeProvider,
      {},
      createElement(LocaleProvider, {}, createElement(CustomerSpendAllScreen)),
    ),
  );
}

describe("GoGoSpend records > moments that fire", () => {
  it("given the add panel is opened > then it rises in silence (sheets get no haptic)", async () => {
    renderRecords();

    fireEvent.click(await screen.findByText("＋ Add expense"));

    expect(fired()).toEqual([]);
  });

  it("given the add panel is cancelled > then nothing fires", async () => {
    /*
     * Closing is not a commit. The policy names `sheetOpen`, not "sheetToggle",
     * and abandoning a half-typed expense is not a moment to celebrate.
     */
    renderRecords();
    fireEvent.click(await screen.findByText("＋ Add expense"));
    await act(async () => {});
    haptics.moment.mockClear();

    fireEvent.click(await screen.findByText("Cancel"));

    expect(fired()).toEqual([]);
  });

  it("given the direction filter changes > then it fires valueChanged", async () => {
    renderRecords();

    /*
     * Plain "Expense" text is ambiguous on this screen: the totals row prints
     * the bare word too (CustomerSpendAllScreen.tsx's framesRow), and that
     * frame is not a control. Scoped to the accessible button name, which
     * only the segment button carries — the frame's label sits in a plain
     * `View`/`Text` pair with no button role at all.
     */
    fireEvent.click(await screen.findByRole("button", { name: "Expense" }));

    expect(fired()).toEqual(["valueChanged"]);
  });

  it("given a category chip is picked > then it fires valueChanged", async () => {
    renderRecords();
    fireEvent.click(await screen.findByText("＋ Add expense"));
    await act(async () => {});
    haptics.moment.mockClear();

    fireEvent.click(await screen.findByText("Travel"));

    expect(fired()).toEqual(["valueChanged"]);
  });

  it("given a save lands > then it fires success and never failure", async () => {
    renderRecords();
    fireEvent.click(await screen.findByText("＋ Add expense"));
    const amount = await screen.findByLabelText("Amount in baht");
    fireEvent.change(amount, { target: { value: "240.50" } });
    await act(async () => {});
    haptics.moment.mockClear();
    fireEvent.click(await screen.findByText("Save"));

    await waitFor(() => {
      expect(times("success")).toBe(1);
    });
    expect(times("failure")).toBe(0);
  });

  it("given a rejected save > then it fires failure only", async () => {
    renderRecords();
    spendApi.addSpendTx.mockRejectedValue(new Error("428"));
    fireEvent.click(await screen.findByText("＋ Add expense"));
    const amount = await screen.findByLabelText("Amount in baht");
    fireEvent.change(amount, { target: { value: "10" } });
    await act(async () => {});
    haptics.moment.mockClear();
    fireEvent.click(await screen.findByText("Save"));

    await waitFor(() => {
      expect(times("failure")).toBe(1);
    });
    expect(times("success")).toBe(0);
  });

  it("given an amount that is not a number > then nothing fires before the write", async () => {
    /*
     * `onAdd` returns early on a bad amount. A member who typed nothing has
     * committed nothing, so the buzz belongs after the guards, not before.
     */
    renderRecords();
    fireEvent.click(await screen.findByText("＋ Add expense"));
    await act(async () => {});
    haptics.moment.mockClear();

    fireEvent.click(await screen.findByText("Save"));

    expect(await screen.findByText("Type an amount first.")).toBeTruthy();
    expect(fired()).toEqual([]);
    expect(spendApi.addSpendTx).not.toHaveBeenCalled();
  });
});

/*
 * #6058 task 4: "never on re-select". A segment, chip or menu row that is
 * already on changes nothing, so pressing it is silent. (Each control above
 * ticks when it really changes; these are the other half, and they used to
 * tick anyway.)
 */
describe("GoGoSpend overview > re-selecting what is already on stays silent", () => {
  it("given the status segment already on > then nothing fires", async () => {
    renderOverview();

    fireEvent.click(await screen.findByRole("button", { name: "All" }));

    expect(fired()).toEqual([]);
  });

  it("given the month already shown is picked again > then nothing fires", async () => {
    const currentMonth = new Date(Date.now() + 7 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 7);
    spendApi.fetchSpendMonths.mockResolvedValue([
      { month: currentMonth, expense_minor: 123_456, income_minor: 0 },
      { month: "2026-08", expense_minor: 90_000, income_minor: 0 },
    ]);
    renderOverview();
    fireEvent.click(
      await screen.findByLabelText(spendMonthLabel(currentMonth, "en")),
    );
    await act(async () => {});
    haptics.moment.mockClear();

    // The toggle names the month as well as the menu, so take the menu's row (the later one).
    const rows = await screen.findAllByText(spendMonthLabel(currentMonth, "en"));
    fireEvent.click(rows[rows.length - 1]);

    expect(fired()).toEqual([]);
  });

  it("given the sheet's type switch already on > then nothing fires", async () => {
    renderOverview();
    fireEvent.click(await screen.findByLabelText("Add a transaction"));
    await act(async () => {});
    haptics.moment.mockClear();

    const switches = await screen.findAllByText("Expense");
    fireEvent.click(switches[switches.length - 1]);

    expect(fired()).toEqual([]);
  });

  it("given the category chip already picked > then nothing fires", async () => {
    renderOverview();
    fireEvent.click(await screen.findByLabelText("Add a transaction"));
    await act(async () => {});
    haptics.moment.mockClear();

    // The first starter category is the one picked when the sheet opens.
    const chips = await screen.findAllByText("Food");
    fireEvent.click(chips[chips.length - 1]);

    expect(fired()).toEqual([]);
  });
});

describe("GoGoSpend records > re-selecting what is already on stays silent", () => {
  it("given the direction segment already on > then nothing fires", async () => {
    renderRecords();

    fireEvent.click(await screen.findByRole("button", { name: "All" }));

    expect(fired()).toEqual([]);
  });

  it("given the category chip already picked in the add panel > then nothing fires", async () => {
    renderRecords();
    fireEvent.click(await screen.findByText("＋ Add expense"));
    await act(async () => {});
    haptics.moment.mockClear();

    const chips = await screen.findAllByText("Food");
    fireEvent.click(chips[chips.length - 1]);

    expect(fired()).toEqual([]);
  });
});
