import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Same seams as home-v2-composition.render.test.tsx: device locale,
// observability and the CMS carousel are not the behaviour under test.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/observability/client", () => ({
  resetObservabilityIdentity: vi.fn(),
}));
vi.mock("@mobile/screens/home/HomeV2HeroCarousel", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useHomeV2PromoBanners: () => ({ banners: [], loading: false }),
}));

import { FavoriteBrandsProvider } from "@mobile/account/FavoriteBrandsProvider";
import { ToastProvider } from "@mobile/components/Toast";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import {
  HOME_SERVICE_PREFERENCE_STORAGE_KEY,
  clearHomeServicePreference,
  resetHomeServicePreferenceForTests,
  saveHomeServicePreference,
  setHomeServicePreferenceStoreForTests,
} from "@mobile/navigation/homeServicePreference";
import { CustomerHomeScreen } from "@mobile/screens/CustomerHomeScreen";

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
            createElement(
              CustomerShellContext.Provider,
              { value: "v2" },
              createElement(CustomerHomeScreen),
            ),
          ),
        ),
      ),
    ),
  );
}

const tiles = () =>
  within(screen.getByTestId("customer-service-launcher"))
    .getAllByRole("button")
    .map((tile) => tile.getAttribute("aria-label"));

const memory = new Map<string, string>();

beforeEach(() => {
  memory.clear();
  setHomeServicePreferenceStoreForTests({
    getItem: (key) => memory.get(key) ?? null,
    setItem: (key, value) => void memory.set(key, value),
    removeItem: (key) => void memory.delete(key),
  });
  resetHomeServicePreferenceForTests();
});

afterEach(() => {
  setHomeServicePreferenceStoreForTests(null);
  resetHomeServicePreferenceForTests();
});

describe("v2 Home grid follows Your services", () => {
  it("restores a saved order on launch, More last", async () => {
    memory.set(HOME_SERVICE_PREFERENCE_STORAGE_KEY, '["deals","shop"]');
    renderHome();
    await act(async () => {
      await Promise.resolve();
    });
    expect(tiles()).toEqual(["Promos", "Shop", "More"]);
  });

  it("re-renders on a change made elsewhere, and on reset returns to the default", async () => {
    renderHome();
    await act(async () => {
      await Promise.resolve();
    });
    const byDefault = tiles();
    expect(byDefault.slice(0, 3)).toEqual(["Shop", "Travel", "Promos"]);
    await act(() => saveHomeServicePreference(["travel", "shop"]));
    expect(tiles()).toEqual(["Travel", "Shop", "More"]);
    await act(() => clearHomeServicePreference());
    expect(tiles()).toEqual(byDefault);
  });
});
