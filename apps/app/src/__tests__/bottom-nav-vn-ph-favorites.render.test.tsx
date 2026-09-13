import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const pathnameState = vi.hoisted(() => ({ pathname: "/" }));
const sessionState = vi.hoisted(() => ({
  session: { market: "TH" } as { market?: string } | null,
}));
const chromeState = vi.hoisted(() => ({
  chrome: {
    bottom_nav_4: "quest" as "quest" | "favorites" | "hidden",
    features: {
      golink: "live" as "live" | "hidden" | "coming_soon",
      quest: "live" as "live" | "hidden",
    },
    desktop: { quest_pill: true },
    profile_quest_history: true,
    mobile: { density: 5 as 3 | 5 },
  },
}));
const densityState = vi.hoisted(() => ({
  override: "country" as "country" | 3 | 5,
}));
const authState = vi.hoisted(() => ({ isAuthed: true, ready: true }));
const routerPush = vi.hoisted(() => vi.fn());
const routerNavigate = vi.hoisted(() => vi.fn());

vi.mock("expo-router", () => ({
  useRouter: () => ({
    push: routerPush,
    navigate: routerNavigate,
    replace: vi.fn(),
    back: vi.fn(),
  }),
  usePathname: () => pathnameState.pathname,
  useLocalSearchParams: () => ({}),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => sessionState.session,
}));

vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => authState,
}));

vi.mock("@mobile/navigation/appChrome", () => ({
  useAppChrome: () => chromeState.chrome,
  useMarketSpendEnabled: () => false,
  useMarketCompareEnabled: () => false,
  resolveMarketGoLinkMode: (
    chrome: { features: { golink: string } },
    envHidden: boolean,
  ) => {
    if (envHidden) return "hidden";
    if (chrome.features.golink === "hidden") return "hidden";
    if (chrome.features.golink === "coming_soon") return "comingSoon";
    return "enabled";
  },
}));

vi.mock("@mobile/navigation/NavDensityProvider", () => ({
  useNavDensityPreference: () => ({
    override: densityState.override,
    setOverride: () => undefined,
  }),
}));

import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";

describe("bottom nav Quest → Favorites from app chrome", () => {
  beforeEach(() => {
    pathnameState.pathname = "/";
    sessionState.session = { market: "TH" };
    chromeState.chrome = {
      bottom_nav_4: "quest",
      features: { golink: "live", quest: "live" },
      desktop: { quest_pill: true },
      profile_quest_history: true,
      mobile: { density: 5 },
    };
    densityState.override = "country";
    authState.isAuthed = true;
    authState.ready = true;
    routerPush.mockClear();
    routerNavigate.mockClear();
    delete process.env.EXPO_PUBLIC_ENABLE_GOLINK;
    delete process.env.EXPO_PUBLIC_GOLINK_COMING_SOON;
  });

  it("compiled default > given Quest chrome > then Quest stays and Favorites is not a tab", () => {
    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    expect(screen.getByRole("button", { name: "Quest" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Favorites" })).toBeNull();
  });

  it("favorites chrome > then Favorites replaces Quest and opens /favorite", () => {
    chromeState.chrome = {
      bottom_nav_4: "favorites",
      features: { golink: "live", quest: "live" },
      desktop: { quest_pill: true },
      profile_quest_history: true,
      mobile: { density: 5 },
    };
    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    expect(screen.queryByRole("button", { name: "Quest" })).toBeNull();
    const tab = screen.getByRole("button", { name: "Favorites" });
    fireEvent.click(tab);
    expect(routerNavigate).toHaveBeenCalledWith("/favorite");
  });

  it("hidden chrome > then the bar has four tabs and no Quest", () => {
    chromeState.chrome = {
      bottom_nav_4: "hidden",
      features: { golink: "live", quest: "hidden" },
      desktop: { quest_pill: false },
      profile_quest_history: false,
      mobile: { density: 5 },
    };
    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    expect(screen.queryByRole("button", { name: "Quest" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Favorites" })).toBeNull();
    expect(screen.getByRole("button", { name: "Home" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Wallet" })).toBeTruthy();
  });

  it("hydrate > given Favorites tap before session is ready > still navigates to /favorite for the route self-guard", () => {
    chromeState.chrome = {
      bottom_nav_4: "favorites",
      features: { golink: "live", quest: "live" },
      desktop: { quest_pill: true },
      profile_quest_history: true,
      mobile: { density: 5 },
    };
    sessionState.session = { market: "VN" };
    authState.ready = false;
    authState.isAuthed = false;
    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    fireEvent.click(screen.getByRole("button", { name: "Favorites" }));
    expect(routerNavigate).toHaveBeenCalledWith("/favorite");
  });

  it("country compact default > then Home · Wallet · Profile only", () => {
    chromeState.chrome = {
      ...chromeState.chrome,
      mobile: { density: 3 },
    };
    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    expect(screen.getByRole("button", { name: "Home" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Wallet" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Profile" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "GoGoLink" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Quest" })).toBeNull();
  });

  it("member compact override > then hides extra tabs on a 5-tab country default", () => {
    densityState.override = 3;
    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    expect(screen.queryByRole("button", { name: "GoGoLink" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Quest" })).toBeNull();
    expect(screen.getByRole("button", { name: "Wallet" })).toBeTruthy();
  });
});
