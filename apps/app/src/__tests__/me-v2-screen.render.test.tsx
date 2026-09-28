import { createElement, useEffect, useSyncExternalStore, type EffectCallback } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Same seams as customer-profile.render.test.tsx: device locale and the
// observability client are not under test.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/observability/client", () => ({
  resetObservabilityIdentity: vi.fn(),
}));
const { openedExternal } = vi.hoisted(() => ({ openedExternal: [] as string[] }));
vi.mock("@mobile/components/openExternalUrl", () => ({
  openExternalUrl: (url: string) => {
    openedExternal.push(url);
  },
}));
// Route test only: an authenticated, hydrated session.
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ ready: true, isAuthed: true }),
}));
// The render stub's useFocusEffect is a no-op. With `focus.modelled` set, it
// behaves like React Navigation: the effect runs while the screen is focused
// and its cleanup runs on blur. Other tests keep the no-op.
const focus = vi.hoisted(() => ({
  modelled: false,
  focused: true,
  listeners: new Set<() => void>(),
}));
vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("expo-router")>()),
  useFocusEffect: (effect: EffectCallback) => {
    const focused = useSyncExternalStore(
      (notify) => {
        focus.listeners.add(notify);
        return () => focus.listeners.delete(notify);
      },
      () => focus.focused,
    );
    useEffect(
      () => (focus.modelled && focused ? effect() : undefined),
      [effect, focused],
    );
  },
}));

// Welcome 2.0 is off by default; a case can turn it on for the market to see
// the How cashback works row. Everything else reads the real chrome.
const welcome = vi.hoisted(() => ({
  live: false,
  events: [] as Array<[string, Record<string, unknown>]>,
}));
vi.mock("@mobile/navigation/appChrome", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/navigation/appChrome")>();
  return {
    ...actual,
    useSessionAppChrome: () => {
      const chrome = actual.useSessionAppChrome();
      return welcome.live
        ? { ...chrome, features: { ...chrome.features, welcome_v2: "live" as const } }
        : chrome;
    },
  };
});
vi.mock("@mobile/analytics/bus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/analytics/bus")>();
  return {
    ...actual,
    trackClientEvent: ((name: string, props: Record<string, unknown>) => {
      welcome.events.push([name, props]);
    }) as typeof actual.trackClientEvent,
  };
});

import { router } from "expo-router";
import { ToastProvider } from "@mobile/components/Toast";
import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import {
  BottomNavHostProvider,
  useHostedBottomNavSuppressed,
} from "@mobile/navigation/bottomNavHost";
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import { resolveCustomerV2PrimaryItems } from "@mobile/navigation/customerShellVariant";
import { CustomerProfileScreen } from "@mobile/screens/CustomerProfileScreen";
import { CustomerMeV2Screen } from "@mobile/screens/v2/me/CustomerMeV2Screen";
import ProfileRoute from "../../app/(tabs)/profile";

function mount(node: ReturnType<typeof createElement>, variant: "legacy" | "v2" = "legacy") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        ToastProvider,
        {},
        createElement(CustomerShellContext.Provider, { value: variant }, node),
      ),
    ),
  );
}

let pushed: string[] = [];

beforeEach(() => {
  // GoGoPass fails closed (brief section 9): only "1" shows the card and row.
  vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "1");
  pushed = [];
  openedExternal.length = 0;
  welcome.live = false;
  welcome.events = [];
  resetSessionEntrances();
  vi.spyOn(router, "push").mockImplementation((href: unknown) => {
    pushed.push(String(href));
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** Destinations the legacy hub renders for this session. */
function harvestLegacyDestinations(): Set<string> {
  const { container, unmount } = mount(createElement(CustomerProfileScreen));
  const hrefs = new Set<string>();
  container.querySelectorAll("a[href]").forEach((anchor) => {
    const href = anchor.getAttribute("href");
    if (href) hrefs.add(href);
  });
  // The invite row navigates with router.push rather than a Link.
  fireEvent.click(screen.getByRole("button", { name: "Open referral page" }));
  pushed.forEach((href) => hrefs.add(href));
  if (screen.queryAllByText("Log Out").length > 0) hrefs.add("logout");
  unmount();
  pushed = [];
  return hrefs;
}

/** Press every control on the v2 page and record where each one goes. */
function harvestV2Destinations(): Set<string> {
  mount(createElement(CustomerMeV2Screen));
  const reached = new Set<string>();
  const page = screen.getByTestId("me-v2-screen");
  const buttons = within(page).getAllByRole("button");
  for (const button of buttons) {
    fireEvent.click(button);
  }
  pushed.forEach((href) => reached.add(href));
  openedExternal.forEach((href) => reached.add(href));
  if (screen.queryByText("Log out of GoGoCash?")) reached.add("logout");
  return reached;
}

function normalize(href: string): string {
  // RNW renders app routes as relative anchors; externals stay absolute.
  return href.startsWith("http") ? href.replace(/\/$/, "") : href;
}

describe("CustomerMeV2Screen — FE-080: every legacy destination stays reachable", () => {
  it("a representative fixtures session reaches every legacy profile destination from v2", () => {
    const legacy = harvestLegacyDestinations();
    // Sanity: the harvest really saw the legacy hub, not an empty tree.
    for (const href of ["/profile/info", "/credit-score", "/method", "/language", "/withdraw", "/referral", "/faqs", "/legal-terms", "logout"]) {
      expect(legacy.has(href), href).toBe(true);
    }
    const v2 = harvestV2Destinations();
    // The v2 bottom bar (Home, Deals, Activity=/wallet, Me) is always on screen with Me.
    for (const item of resolveCustomerV2PrimaryItems()) v2.add(item.href);
    const reached = new Set([...v2].map(normalize));
    const missing = [...legacy].map(normalize).filter((href) => !reached.has(href));
    expect(missing).toEqual([]);
    // The destinations v2 adds on purpose.
    expect(reached.has("/account-deletion")).toBe(true);
  });

  it("the GoGoPass flag hides the row in both shells (same filter)", () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "0");
    const legacy = harvestLegacyDestinations();
    const v2 = harvestV2Destinations();
    expect(legacy.has("/membership")).toBe(false);
    expect(v2.has("/membership")).toBe(false);
  });
});

describe("CustomerMeV2Screen — layout and product truth (fixtures mode)", () => {
  it("renders the identity card, grouped sections, manage account and version footer", () => {
    mount(createElement(CustomerMeV2Screen));
    expect(screen.getByRole("heading", { name: "Me" })).toBeTruthy();
    expect(screen.getByTestId("me-v2-identity")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit profile" })).toBeTruthy();
    for (const title of ["Shopping & tracking", "Money", "Account", "Help & privacy", "Manage account"]) {
      expect(screen.getByRole("heading", { name: title })).toBeTruthy();
    }
    expect(screen.getByRole("button", { name: "Delete account" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Log out" })).toBeTruthy();
    expect(screen.getByTestId("me-v2-version").textContent).toContain("GoGoCash · Version 1.0.0 (1)");
    // Account Setting carries the current language as its value.
    expect(screen.getByRole("button", { name: "Account Setting, English" })).toBeTruthy();
  });

  it("never paints fixture money: no balance without a backend wallet response", () => {
    mount(createElement(CustomerMeV2Screen));
    expect(screen.getByTestId("me-v2-cashback-unavailable")).toBeTruthy();
    expect(screen.getByText("Couldn't load your balance")).toBeTruthy();
    expect(screen.queryByText(/0\.00/)).toBeNull();
    expect(screen.queryByText(/3,180/)).toBeNull();
    expect(screen.queryByTestId("me-v2-cashback-summary")).toBeNull();
    // Withdraw stays reachable, as on the legacy hero.
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    expect(pushed).toContain("/withdraw");
  });

  it("does not invent an invite count or a GoGoPass card in fixtures mode", () => {
    mount(createElement(CustomerMeV2Screen));
    expect(screen.getByText("Share your invite link")).toBeTruthy();
    expect(screen.queryByText(/invited$/)).toBeNull();
    expect(screen.queryByTestId("me-v2-gogopass-active")).toBeNull();
    expect(screen.queryByTestId("me-v2-gogopass-promo")).toBeNull();
    // With no card, GoGoPass stays reachable as a Money row.
    fireEvent.click(screen.getByTestId("me-v2-row-/membership"));
    expect(pushed).toContain("/membership");
  });

  it("logout opens the shared confirm card instead of signing out on tap", () => {
    mount(createElement(CustomerMeV2Screen));
    expect(screen.queryByText("Log out of GoGoCash?")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Log out" }));
    expect(screen.getByText("Log out of GoGoCash?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("Log out of GoGoCash?")).toBeNull();
  });

  it("external help links open outside the app, never as in-app routes", () => {
    mount(createElement(CustomerMeV2Screen));
    fireEvent.click(screen.getByRole("button", { name: "Help Center" }));
    expect(openedExternal).toEqual(["https://lin.ee/7om5sAr"]);
    expect(pushed).not.toContain("https://lin.ee/7om5sAr");
  });
});

describe("CustomerMeV2Screen — How cashback works in Help (Welcome 2.0)", () => {
  // Home's guest card is dismissible for good; the replay stays here.
  it("adds a How cashback works row under Help & privacy that opens the W2 replay", () => {
    welcome.live = true;
    mount(createElement(CustomerMeV2Screen));
    const help = screen.getByTestId("me-v2-group-help");
    const row = within(help).getByRole("button", { name: "How cashback works" });
    expect(screen.queryByText("How you earn")).toBeNull();

    fireEvent.click(row);
    expect(screen.getByText("How you earn")).toBeTruthy();
    expect(screen.getByTestId("home-v2-guest-how-steps")).toBeTruthy();
    expect(welcome.events).toContainEqual([
      "onboarding_started",
      { entry_point: "replay", variant: "welcome_v2" },
    ]);
    expect(pushed).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByText("How you earn")).toBeNull();
  });

  it("has no such row while Welcome 2.0 is off for the market", () => {
    mount(createElement(CustomerMeV2Screen));
    expect(screen.queryByRole("button", { name: "How cashback works" })).toBeNull();
  });
});

describe("CustomerMeV2Screen — logout dialog and the shared dock", () => {
  beforeEach(() => {
    focus.modelled = true;
    focus.focused = true;
  });
  afterEach(() => {
    focus.modelled = false;
    focus.focused = true;
  });

  function setFocused(value: boolean) {
    act(() => {
      focus.focused = value;
      focus.listeners.forEach((notify) => notify());
    });
  }

  it("closes the dialog and gives the dock back when Me loses focus with it open", () => {
    // Web / LINE browser Back switches tabs without unmounting Me, and the
    // web dialog is a plain fixed View with no back handling of its own.
    let dockSuppressed: boolean | undefined;
    function DockProbe() {
      dockSuppressed = useHostedBottomNavSuppressed();
      return null;
    }
    mount(
      createElement(
        BottomNavHostProvider,
        null,
        createElement(CustomerMeV2Screen),
        createElement(DockProbe),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Log out" }));
    expect(screen.getByText("Log out of GoGoCash?")).toBeTruthy();
    expect(dockSuppressed).toBe(true);

    setFocused(false);
    expect(dockSuppressed).toBe(false);
    expect(screen.queryByText("Log out of GoGoCash?")).toBeNull();

    // Coming back to Me shows the page, not a stale dialog.
    setFocused(true);
    expect(screen.queryByText("Log out of GoGoCash?")).toBeNull();
    expect(dockSuppressed).toBe(false);
  });
});

describe("ProfileRoute shell branch", () => {
  it("v2 mounts the Me v2 screen inside the menu shell", async () => {
    mount(createElement(ProfileRoute), "v2");
    expect(await screen.findByTestId("me-v2-screen")).toBeTruthy();
    expect(screen.queryByTestId("account-wallet-hero")).toBeNull();
  });

  it("legacy keeps CustomerProfileScreen", async () => {
    mount(createElement(ProfileRoute), "legacy");
    await waitFor(() => expect(screen.getByTestId("account-wallet-hero")).toBeTruthy());
    expect(screen.queryByTestId("me-v2-screen")).toBeNull();
  });
});
