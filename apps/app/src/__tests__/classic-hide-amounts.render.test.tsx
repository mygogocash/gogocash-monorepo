import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #5933: wide windows (1024+) and design-mix off use the classic layouts.
 * Those layouts never read the guide eye, so a stored "hidden" still showed
 * 633.60, 3,504.60 and 3,180.24. This file pins both widths with the choice
 * stored as hidden, and again as shown.
 *
 * The render config already sets EXPO_PUBLIC_DESIGN_MIX to "none". Restate it
 * here so a later hoist in this file cannot inherit the guide suite's flags.
 */
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

const viewport = { fontScale: 1, height: 844, scale: 1, width: 390 };
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return { ...actual, useWindowDimensions: () => viewport };
});

vi.mock("@mobile/observability/client", () => ({
  resetObservabilityIdentity: vi.fn(),
}));

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerProfileBar } from "@mobile/components/CustomerProfileBar";
import { CustomerProfileMenu } from "@mobile/components/CustomerProfileMenu";
import { CustomerMyCashbackSetupScreen } from "@mobile/screens/CustomerMyCashbackSetupScreen";
import { CustomerProfileScreen } from "@mobile/screens/CustomerProfileScreen";
import { CustomerWalletScreen } from "@mobile/screens/CustomerWalletScreen";
import {
  HIDE_AMOUNTS_STORAGE_NAME,
  areAmountsHidden,
  resetHideAmountsForTests,
  setAmountsHidden,
} from "@mobile/wallet/hideAmounts";

const MASK = "*****";

function providers(child: ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return createElement(
    QueryClientProvider,
    { client: queryClient },
    createElement(ToastProvider, null, child),
  );
}

function pageText(): string {
  return document.body.textContent ?? "";
}

function expectMaskedWalletFigures() {
  const text = pageText();
  expect(text).not.toContain("633.60");
  expect(text).not.toContain("3,504.60");
  expect(text).not.toContain("+120.00");
  expect(text).not.toContain("0.00");
  expect(text).toContain(MASK);
  expect(text).toContain("THB");
}

function expectShownWalletFigures() {
  const text = pageText();
  expect(text).toContain("633.60");
  expect(text).toContain("3,504.60");
  expect(text).toContain("+120.00");
  expect(text).toContain("THB");
}

describe("classic hide amounts (#5933)", () => {
  beforeEach(() => {
    globalThis.localStorage.removeItem(HIDE_AMOUNTS_STORAGE_NAME);
    resetHideAmountsForTests();
    viewport.width = 390;
    viewport.height = 844;
  });

  afterEach(() => {
    resetHideAmountsForTests();
    globalThis.localStorage.removeItem(HIDE_AMOUNTS_STORAGE_NAME);
  });

  describe("classic wallet", () => {
    it("phone 390 > hidden > masks the hero, the summary and the transaction row, with one eye", async () => {
      await setAmountsHidden(true);
      render(providers(createElement(CustomerWalletScreen)));

      expectMaskedWalletFigures();
      expect(pageText()).not.toContain("3,180.24");
      expect(screen.getAllByTestId("hide-amounts-eye")).toHaveLength(1);
      expect(screen.getByTestId("hide-amounts-eye").getAttribute("aria-label")).toBe("Show balance");
      expect(screen.getByTestId("wallet-dashboard").getAttribute("aria-label") ?? "").not.toContain("3,180.24");
    });

    it("phone 390 > shown > keeps the real figures and offers Hide balance", () => {
      render(providers(createElement(CustomerWalletScreen)));

      expectShownWalletFigures();
      // The phone hero shows the withdrawable fixture (633.60). 3,180.24 is the
      // summary card's accessibility label, not a second figure on the page.
      expect(screen.getByTestId("account-wallet-hero")).toBeTruthy();
      expect(screen.getAllByTestId("hide-amounts-eye")).toHaveLength(1);
      expect(screen.getByTestId("hide-amounts-eye").getAttribute("aria-label")).toBe("Hide balance");
      expect(screen.getByTestId("wallet-dashboard").getAttribute("aria-label") ?? "").toContain("3,180.24");
    });

    it("desktop 1280 > hidden > masks the summary and the rows, and the card label drops the fixture total", async () => {
      viewport.width = 1280;
      viewport.height = 800;
      await setAmountsHidden(true);
      render(providers(createElement(CustomerWalletScreen)));

      expectMaskedWalletFigures();
      expect(pageText()).not.toContain("3,180.24");
      expect(screen.getAllByTestId("hide-amounts-eye")).toHaveLength(1);
      expect(screen.queryByTestId("account-wallet-hero")).toBeNull();
      expect(screen.getByTestId("wallet-dashboard").getAttribute("aria-label") ?? "").not.toContain("3,180.24");
    });

    it("desktop 1280 > the card eye writes the same choice the guide pages read", async () => {
      viewport.width = 1280;
      viewport.height = 800;
      render(providers(createElement(CustomerWalletScreen)));

      expectShownWalletFigures();
      expect(screen.getByTestId("wallet-dashboard").getAttribute("aria-label") ?? "").toContain("3,180.24");
      expect(areAmountsHidden()).toBe(false);

      fireEvent.click(screen.getByTestId("hide-amounts-eye"));

      await waitFor(() => {
        expect(areAmountsHidden()).toBe(true);
        expect(pageText()).not.toContain("633.60");
      });
      expect(pageText()).toContain(MASK);
      expect(pageText()).toContain("THB");
      expect(screen.getByTestId("wallet-dashboard").getAttribute("aria-label") ?? "").not.toContain("3,180.24");
    });
  });

  describe("classic profile", () => {
    it("phone 390 > hidden > masks the hero amount and keeps one eye", async () => {
      await setAmountsHidden(true);
      render(providers(createElement(CustomerProfileScreen)));

      expect(pageText()).not.toContain("3,180.24");
      expect(pageText()).toContain(MASK);
      expect(pageText()).toContain("THB");
      expect(screen.getAllByTestId("hide-amounts-eye")).toHaveLength(1);
    });

    it("phone 390 > shown > shows the hero amount", () => {
      render(providers(createElement(CustomerProfileScreen)));

      expect(pageText()).toContain("3,180.24");
      expect(screen.getByTestId("hide-amounts-eye").getAttribute("aria-label")).toBe("Hide balance");
    });
  });

  describe("desktop header pill and menu", () => {
    it("the pill masks 3,180.24 and has no eye of its own", async () => {
      await setAmountsHidden(true);
      render(providers(createElement(CustomerProfileBar, { session: {} })));

      expect(pageText()).not.toContain("3,180.24");
      expect(pageText()).toContain(MASK);
      expect(pageText()).toContain("THB");
      expect(screen.queryByTestId("hide-amounts-eye")).toBeNull();
    });

    it("the pill shows 3,180.24 THB when amounts are shown", () => {
      render(providers(createElement(CustomerProfileBar, { session: {} })));

      expect(pageText()).toContain("3,180.24");
      expect(pageText()).toContain("THB");
    });

    it("the menu hero masks the amount and keeps THB, with no extra eye", async () => {
      await setAmountsHidden(true);
      render(providers(createElement(CustomerProfileMenu, { onNavigate: () => {}, session: {} })));

      expect(pageText()).not.toContain("3,180.24");
      expect(pageText()).toContain(MASK);
      expect(pageText()).toContain("THB");
      expect(screen.queryByTestId("hide-amounts-eye")).toBeNull();
    });

    it("the menu hero shows 3,180.24 when amounts are shown", () => {
      render(providers(createElement(CustomerProfileMenu, { onNavigate: () => {}, session: {} })));

      expect(pageText()).toContain("3,180.24");
      expect(pageText()).toContain("THB");
    });
  });

  describe("MyCashback setup", () => {
    async function renderSetup(width: number) {
      viewport.width = width;
      render(providers(createElement(CustomerMyCashbackSetupScreen)));
      expect(await screen.findByText("MyCashBack Setup")).toBeTruthy();
    }

    it.each([390, 1280])("width %s > hidden > masks the card and leaves the condition sentences", async (width) => {
      await setAmountsHidden(true);
      await renderSetup(width);

      const text = pageText();
      expect(text).not.toContain("3,180.24");
      expect(text).not.toContain("675.00");
      expect(text).not.toContain("2,505.24");
      expect(text).toContain(MASK);
      expect(text).toContain("Have at least 50 THB");
      expect(text).toContain("25 THB");
      expect(screen.getAllByTestId("hide-amounts-eye")).toHaveLength(1);
    });

    it.each([390, 1280])("width %s > shown > keeps the fixture card figures", async (width) => {
      await renderSetup(width);

      const text = pageText();
      expect(text).toContain("3,180.24");
      expect(text).toContain("675.00");
      expect(text).toContain("2,505.24");
      expect(screen.getByTestId("hide-amounts-eye").getAttribute("aria-label")).toBe("Hide balance");
    });
  });
});
