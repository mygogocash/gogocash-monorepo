import { createElement } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The first test in this app that asserts a MOMENT fires a VERB.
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
  error: vi.fn(async () => {}),
  impact: vi.fn(async () => {}),
  selection: vi.fn(async () => {}),
  success: vi.fn(async () => {}),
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

/**
 * The overview opens on the current Bangkok month, so fixtures built from a
 * fixed date go stale when the calendar turns (they broke on 2026-10-01).
 * Same rule as CustomerSpendScreen's bangkokMonth: UTC+7, whole months.
 */
function bangkokMonth(offset: number): string {
  const now = new Date(Date.now() + 7 * 60 * 60 * 1000);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1))
    .toISOString()
    .slice(0, 7);
}
const THIS_MONTH = bangkokMonth(0);
const LAST_MONTH = bangkokMonth(-1);

/** Which motors ran, in no particular order — the assertion every test makes. */
function fired() {
  return Object.entries(haptics)
    .filter(([, fn]) => fn.mock.calls.length > 0)
    .map(([verb]) => verb)
    .sort();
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
  it("given the direction filter changes > then it fires selection, once", async () => {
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

    expect(fired()).toEqual(["selection"]);
    expect(haptics.selection).toHaveBeenCalledTimes(1);
  });

  it("given the add button is pressed > then the sheet rises on an impact", async () => {
    renderOverview();

    fireEvent.click(await screen.findByLabelText("Add a transaction"));

    expect(fired()).toEqual(["impact"]);
  });

  it("given the sheet's Expense/Income switch > then it fires selection", async () => {
    renderOverview();
    fireEvent.click(await screen.findByLabelText("Add a transaction"));
    await act(async () => {});
    haptics.impact.mockClear();

    // The panel's own switch, inside the sheet — the same words as the filter
    // above, so scope the query to the sheet's copy by picking the second one.
    const switches = await screen.findAllByText("Income");
    fireEvent.click(switches[switches.length - 1]);

    expect(fired()).toEqual(["selection"]);
  });

  it("given a category chip is picked > then it fires selection", async () => {
    renderOverview();
    fireEvent.click(await screen.findByLabelText("Add a transaction"));
    await act(async () => {});
    haptics.impact.mockClear();

    fireEvent.click(await screen.findByText("Travel"));

    expect(fired()).toEqual(["selection"]);
  });

  it("given a save lands > then it fires success and never error", async () => {
    renderOverview();
    fireEvent.click(await screen.findByLabelText("Add a transaction"));
    const amount = await screen.findByLabelText("Amount in baht");
    fireEvent.change(amount, { target: { value: "240.50" } });
    // #2219: a just-enabled Pressable drops a click sent in the same tick.
    await act(async () => {});
    haptics.impact.mockClear();
    fireEvent.click(await screen.findByText("Save"));

    await waitFor(() => {
      expect(haptics.success).toHaveBeenCalledTimes(1);
    });
    expect(haptics.error).not.toHaveBeenCalled();
  });

  it("given the save fails > then it fires error and never success", async () => {
    renderOverview();
    spendApi.addSpendTx.mockRejectedValue(new Error("428"));
    fireEvent.click(await screen.findByLabelText("Add a transaction"));
    const amount = await screen.findByLabelText("Amount in baht");
    fireEvent.change(amount, { target: { value: "10" } });
    await act(async () => {});
    haptics.impact.mockClear();
    fireEvent.click(await screen.findByText("Save"));

    await waitFor(() => {
      expect(haptics.error).toHaveBeenCalledTimes(1);
    });
    expect(haptics.success).not.toHaveBeenCalled();
  });

  it("given a month is picked > then it fires selection", async () => {
    spendApi.fetchSpendMonths.mockResolvedValue([
      { month: THIS_MONTH, expense_minor: 123_456, income_minor: 0 },
      { month: LAST_MONTH, expense_minor: 90_000, income_minor: 0 },
    ]);
    renderOverview();

    fireEvent.click(
      await screen.findByLabelText(spendMonthLabel(THIS_MONTH, "en")),
    );
    // #2219: the month row this click is about to hit was just mounted by
    // the click above (opening the dropdown) — a just-enabled Pressable
    // drops a click sent in the same tick.
    await act(async () => {});
    haptics.selection.mockClear();
    fireEvent.click(await screen.findByText(spendMonthLabel(LAST_MONTH, "en")));

    expect(fired()).toEqual(["selection"]);
  });
});

describe("GoGoSpend overview > moments the policy silences", () => {
  it("given the month menu is opened > then nothing fires", async () => {
    /*
     * Opening a menu commits nothing. The policy's rule is feedback only where
     * something COMMITTED, and a buzz on open followed by a buzz on pick is the
     * double-tap that makes a phone feel cheap rather than expensive.
     */
    spendApi.fetchSpendMonths.mockResolvedValue([
      { month: THIS_MONTH, expense_minor: 123_456, income_minor: 0 },
      { month: LAST_MONTH, expense_minor: 90_000, income_minor: 0 },
    ]);
    renderOverview();

    fireEvent.click(
      await screen.findByLabelText(spendMonthLabel(THIS_MONTH, "en")),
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
  it("given the add panel is opened > then it rises on an impact", async () => {
    renderRecords();

    fireEvent.click(await screen.findByText("＋ Add expense"));

    expect(fired()).toEqual(["impact"]);
  });

  it("given the add panel is cancelled > then nothing fires", async () => {
    /*
     * Closing is not a commit. The policy names `sheetOpen`, not "sheetToggle",
     * and abandoning a half-typed expense is not a moment to celebrate.
     */
    renderRecords();
    fireEvent.click(await screen.findByText("＋ Add expense"));
    await act(async () => {});
    haptics.impact.mockClear();

    fireEvent.click(await screen.findByText("Cancel"));

    expect(fired()).toEqual([]);
  });

  it("given the direction filter changes > then it fires selection", async () => {
    renderRecords();

    /*
     * Plain "Expense" text is ambiguous on this screen: the totals row prints
     * the bare word too (CustomerSpendAllScreen.tsx's framesRow), and that
     * frame is not a control. Scoped to the accessible button name, which
     * only the segment button carries — the frame's label sits in a plain
     * `View`/`Text` pair with no button role at all.
     */
    fireEvent.click(await screen.findByRole("button", { name: "Expense" }));

    expect(fired()).toEqual(["selection"]);
  });

  it("given a category chip is picked > then it fires selection", async () => {
    renderRecords();
    fireEvent.click(await screen.findByText("＋ Add expense"));
    await act(async () => {});
    haptics.impact.mockClear();

    fireEvent.click(await screen.findByText("Travel"));

    expect(fired()).toEqual(["selection"]);
  });

  it("given a save lands > then it fires success, and a failure fires error", async () => {
    renderRecords();
    fireEvent.click(await screen.findByText("＋ Add expense"));
    const amount = await screen.findByLabelText("Amount in baht");
    fireEvent.change(amount, { target: { value: "240.50" } });
    await act(async () => {});
    haptics.impact.mockClear();
    fireEvent.click(await screen.findByText("Save"));

    await waitFor(() => {
      expect(haptics.success).toHaveBeenCalledTimes(1);
    });
    expect(haptics.error).not.toHaveBeenCalled();
  });

  it("given a rejected save > then it fires error only", async () => {
    renderRecords();
    spendApi.addSpendTx.mockRejectedValue(new Error("428"));
    fireEvent.click(await screen.findByText("＋ Add expense"));
    const amount = await screen.findByLabelText("Amount in baht");
    fireEvent.change(amount, { target: { value: "10" } });
    await act(async () => {});
    haptics.impact.mockClear();
    fireEvent.click(await screen.findByText("Save"));

    await waitFor(() => {
      expect(haptics.error).toHaveBeenCalledTimes(1);
    });
    expect(haptics.success).not.toHaveBeenCalled();
  });

  it("given an amount that is not a number > then nothing fires before the write", async () => {
    /*
     * `onAdd` returns early on a bad amount. A member who typed nothing has
     * committed nothing, so the buzz belongs after the guards, not before.
     */
    renderRecords();
    fireEvent.click(await screen.findByText("＋ Add expense"));
    await act(async () => {});
    haptics.impact.mockClear();

    fireEvent.click(await screen.findByText("Save"));

    expect(await screen.findByText("Type an amount first.")).toBeTruthy();
    expect(fired()).toEqual([]);
    expect(spendApi.addSpendTx).not.toHaveBeenCalled();
  });
});
