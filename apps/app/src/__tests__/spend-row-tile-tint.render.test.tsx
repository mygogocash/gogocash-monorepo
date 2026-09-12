import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The record row's category tile is the one SURFACE in GoGoSpend that carries a
 * category's identity, and the spec allows colour exactly there: colour attaches
 * to surfaces and categories, never to the figures.
 *
 * It used to be painted `hue + "1A"` — the hue at a tenth of its alpha over
 * whatever happened to be behind it. That is a colour no test can measure,
 * because its actual value is a property of the stacking context rather than of
 * the category. `spendCategoryPaint().tint` is opaque and derived from the exact
 * card this row sits on, so this test can name the pixel it expects.
 *
 * The amount on the same row is deliberately not asserted here: it never takes a
 * category colour at all, and `spend-figures-stay-monochrome` is what holds that.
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
import { spendCategoryPaint } from "@mobile/spend/spendCategoryPaint";
import {
  SPEND_INTRO_STORAGE_KEY,
  setSpendIntroStoreForTests,
} from "@mobile/spend/spendIntro";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

/**
 * Food's hue, and the tint it mixes to on the light card.
 *
 * Pinned as a literal rather than only computed from the module: a test that
 * only compares the screen against `spendCategoryPaint` would still pass if the
 * module and the screen drifted together. The literal is what a member's eye
 * actually receives. react-native-web normalises every colour to this rgba()
 * form — see `customer-auth-social.render.test.tsx` for the same pin.
 */
const FOOD_HUE = "#F0A868";
const FOOD_TINT_LIGHT = "rgba(252, 241, 232, 1.00)";

/**
 * The harness renders light: `ThemeProvider` defaults to "system", and happy-dom
 * reports no dark colour-scheme preference.
 */
function renderRecordsPage() {
  return render(
    createElement(
      ThemeProvider,
      {},
      createElement(LocaleProvider, {}, createElement(CustomerSpendAllScreen)),
    ),
  );
}

beforeEach(() => {
  for (const fn of Object.values(spendApi)) fn.mockReset();
  spendApi.addSpendTx.mockResolvedValue({ id: "tx-new" });
  spendApi.fetchSpendCategories.mockResolvedValue([]);
  spendApi.fetchSpendMonths.mockResolvedValue([]);
  spendApi.fetchSpendSummary.mockResolvedValue(null);
  spendApi.fetchSpendTxs.mockResolvedValue([
    {
      id: "r1",
      occurred_on: "2026-09-06",
      type: "expense",
      amount_minor: 26_000,
      category: "Food",
      source: "manual",
    },
  ]);
  setSpendIntroStoreForTests({
    getItem: (key) => (key === SPEND_INTRO_STORAGE_KEY ? "1" : null),
    setItem: () => undefined,
  });
});

describe("the record row's category tile", () => {
  it("given a row in a hued category > then the tile is that category's computed tint", async () => {
    renderRecordsPage();

    const tile = await screen.findByTestId("spend-row-tile-r1");
    expect(getComputedStyle(tile).backgroundColor).toBe(FOOD_TINT_LIGHT);
  });

  it("given the shipped tint > then the screen and the module agree on it", async () => {
    /*
     * The wiring half. The pin above says what colour arrives; this says the
     * colour came from `spendCategoryPaint` rather than from a second copy of
     * the arithmetic living in the screen.
     */
    expect(spendCategoryPaint(FOOD_HUE, false).tint).toBe("#FCF1E8");

    renderRecordsPage();
    const tile = await screen.findByTestId("spend-row-tile-r1");
    expect(getComputedStyle(tile).backgroundColor).toBe(FOOD_TINT_LIGHT);
  });

  it("given a tint > then it is opaque, never the old alpha composite", async () => {
    /*
     * The regression that matters. `#F0A868` + `"1A"` rendered as
     * `rgba(240, 168, 104, 0.10)` — the hue itself, at a tenth, over whatever
     * was behind it. An opaque tint is a surface; an alpha wash is a filter over
     * one, and its real colour cannot be measured from the element alone.
     */
    renderRecordsPage();

    const tile = await screen.findByTestId("spend-row-tile-r1");
    const painted = getComputedStyle(tile).backgroundColor;
    expect(painted).not.toContain("0.10");
    expect(painted).toContain("1.00");
  });
});
