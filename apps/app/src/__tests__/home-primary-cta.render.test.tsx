import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/observability/client", () => ({
  resetObservabilityIdentity: vi.fn(),
}));

const viewport = { width: 390, height: 844, scale: 2, fontScale: 1 };
vi.mock("react-native", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("react-native");
  return { ...actual, useWindowDimensions: () => viewport };
});

import { FavoriteBrandsProvider } from "@mobile/account/FavoriteBrandsProvider";
import { ToastProvider } from "@mobile/components/Toast";
import {
  HOME_PASTE_AND_GO_LABEL,
  HOME_PRIMARY_CTA_HREF,
  HOME_PRIMARY_CTA_LABEL,
  HOME_PRIMARY_CTA_TEST_ID,
} from "@mobile/features/homePrimaryCta";
import {
  ORDER_ID_CLAIM_MENU_LABEL,
  ORDER_ID_CLAIM_ROUTE,
  isOrderIdClaimHref,
} from "@mobile/features/orderIdClaim";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { CustomerHomeScreen } from "@mobile/screens/CustomerHomeScreen";

function setViewportWidth(width: number) {
  viewport.width = width;
}

function renderHome() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    createElement(
      LocaleProvider,
      {},
      createElement(
        ToastProvider,
        {},
        createElement(
          FavoriteBrandsProvider,
          {},
          createElement(
            QueryClientProvider,
            { client: queryClient },
            createElement(CustomerHomeScreen),
          ),
        ),
      ),
    ),
  );
}

afterEach(() => {
  setViewportWidth(390);
});

describe("GGC-283 homepage primary CTA (render)", () => {
  it("desktop home > given first paint > then shop-pick is the primary CTA and Paste and Go is secondary", () => {
    setViewportWidth(1280);
    renderHome();

    const primary = screen.getByTestId(HOME_PRIMARY_CTA_TEST_ID);
    expect(primary).toBeTruthy();
    expect(primary.getAttribute("href")).toBe(HOME_PRIMARY_CTA_HREF);
    expect(
      screen.getByRole("link", { name: HOME_PRIMARY_CTA_LABEL }),
    ).toBeTruthy();

    const pasteButtons = screen.getAllByRole("button", {
      name: HOME_PASTE_AND_GO_LABEL,
    });
    expect(pasteButtons.length).toBeGreaterThan(0);

    expect(
      primary.compareDocumentPosition(pasteButtons[0]) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("mobile home > given first paint > then shop-pick is absent and Paste and Go is covered", () => {
    setViewportWidth(390);
    renderHome();

    expect(screen.queryByTestId(HOME_PRIMARY_CTA_TEST_ID)).toBeNull();
    expect(
      screen.queryByRole("link", { name: HOME_PRIMARY_CTA_LABEL }),
    ).toBeNull();
    expect(
      screen.queryByText("Had a MyCashBack account? Link it to recover your balance."),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: HOME_PASTE_AND_GO_LABEL }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show GoLink banner" }));
    expect(
      screen.getAllByRole("button", { name: HOME_PASTE_AND_GO_LABEL }).length,
    ).toBeGreaterThan(0);
  });

  it.each([390, 1280] as const)(
    "home width %s > given first paint > then order-ID claim is not a homepage CTA",
    (width) => {
      setViewportWidth(width);
      renderHome();

      if (width >= 1280) {
        const primary = screen.getByTestId(HOME_PRIMARY_CTA_TEST_ID);
        expect(isOrderIdClaimHref(primary.getAttribute("href"))).toBe(false);
        expect(primary.getAttribute("href")).toBe(HOME_PRIMARY_CTA_HREF);
      } else {
        expect(screen.queryByTestId(HOME_PRIMARY_CTA_TEST_ID)).toBeNull();
      }
      expect(
        screen.queryByRole("link", { name: ORDER_ID_CLAIM_MENU_LABEL }),
      ).toBeNull();
      expect(
        screen.queryAllByRole("link").some((node) =>
          isOrderIdClaimHref(node.getAttribute("href")),
        ),
      ).toBe(false);
      expect(ORDER_ID_CLAIM_ROUTE).toBe("/missing-orders");
    },
  );
});
