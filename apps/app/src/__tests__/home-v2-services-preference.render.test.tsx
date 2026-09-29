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
import {
  resetMobileSessionSnapshotCacheForTests,
  writeMobileSessionSnapshotCache,
} from "@mobile/auth/mobileSessionSnapshotCache";
import type { MobileSession } from "@mobile/auth/session";
import {
  getSharedSessionStore,
  resetSharedSessionStoreForTests,
} from "@mobile/auth/sharedSessionStore";
import { ToastProvider } from "@mobile/components/Toast";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import {
  clearHomeServicePreference,
  homeServicePreferenceStorageKey,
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

const member = (id: string) =>
  ({ _id: id, access_token: `token-${id}` }) as unknown as MobileSession;
let currentSession: MobileSession | null = null;

/** Sign in (or out) the way the app does: the store and the snapshot cache agree. */
function signIn(session: MobileSession | null) {
  currentSession = session;
  writeMobileSessionSnapshotCache(session);
}

beforeEach(async () => {
  resetSharedSessionStoreForTests();
  resetMobileSessionSnapshotCacheForTests();
  await getSharedSessionStore(async () => ({
    clearSession: vi.fn(async () => {}),
    getSession: vi.fn(async () => currentSession),
    setSession: vi.fn(async () => {}),
  }) as never);
  signIn(member("user-a"));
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
  currentSession = null;
  resetSharedSessionStoreForTests();
  resetMobileSessionSnapshotCacheForTests();
});

const settle = () =>
  act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

describe("v2 Home grid follows Your services", () => {
  it("restores a saved order on launch, More last", async () => {
    memory.set(homeServicePreferenceStorageKey("user-a"), '["deals","shop"]');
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

  it("shows one member's order only to that member", async () => {
    memory.set(homeServicePreferenceStorageKey("user-a"), '["deals","shop"]');
    renderHome();
    await settle();
    expect(tiles()).toEqual(["Promos", "Shop", "More"]);
    const byDefault = ["Shop", "Travel", "Promos"];

    await act(async () => signIn(member("user-b")));
    await settle();
    expect(tiles().slice(0, 3)).toEqual(byDefault);

    await act(async () => signIn(null));
    await settle();
    expect(tiles().slice(0, 3)).toEqual(byDefault);
  });

  it("holds the grid back until the saved order is read, so the default never shows first", async () => {
    let release: (value: string | null) => void = () => {};
    setHomeServicePreferenceStoreForTests({
      getItem: () =>
        new Promise<string | null>((resolve) => {
          release = resolve;
        }),
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    renderHome();
    await settle();
    // The placeholder keeps the grid's footprint but is hidden and inert.
    const pending = screen.getByTestId("home-services-pending");
    expect(pending.getAttribute("aria-hidden")).toBe("true");
    expect(within(pending).queryAllByRole("button")).toEqual([]);

    await act(async () => release('["deals","shop"]'));
    await settle();
    expect(screen.queryByTestId("home-services-pending")).toBeNull();
    expect(tiles()).toEqual(["Promos", "Shop", "More"]);
  });

  it("holds the grid until a native cold start has read the session", async () => {
    memory.set(homeServicePreferenceStorageKey("user-a"), '["deals","shop"]');
    const pendingReads: ((session: MobileSession | null) => void)[] = [];
    resetSharedSessionStoreForTests();
    await getSharedSessionStore(async () => ({
      clearSession: vi.fn(async () => {}),
      getSession: () =>
        new Promise<MobileSession | null>((resolve) => {
          pendingReads.push(resolve);
        }),
      setSession: vi.fn(async () => {}),
    }) as never);
    // Native: nothing is known until the store's first read lands.
    resetMobileSessionSnapshotCacheForTests({ hydrated: false });
    renderHome();
    await settle();
    // Not the signed-out default grid: the member's order is not read yet.
    expect(screen.getByTestId("home-services-pending")).toBeTruthy();
    expect(screen.queryByTestId("customer-service-launcher")).toBeNull();

    await act(async () => {
      for (const resolve of pendingReads) resolve(member("user-a"));
    });
    await settle();
    expect(screen.queryByTestId("home-services-pending")).toBeNull();
    expect(tiles()).toEqual(["Promos", "Shop", "More"]);
  });
});
