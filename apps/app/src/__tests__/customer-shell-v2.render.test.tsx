import { fireEvent, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  chats: "available" as "available" | "pending" | "hidden",
  path: "/",
  callback: undefined as string | undefined,
  authed: false,
  ready: true,
  flag: "legacy",
  push: vi.fn(),
  navigate: vi.fn(),
  dismissTo: vi.fn(),
  replace: vi.fn(),
}));
vi.mock("expo-router", () => ({
  usePathname: () => state.path,
  useLocalSearchParams: () => ({ callbackUrl: state.callback }),
  useRouter: () => ({
    push: state.push,
    navigate: state.navigate,
    replace: state.replace,
    dismissTo: state.dismissTo,
  }),
}));
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: state.authed, ready: state.ready }),
}));
vi.mock("@mobile/analytics/uiFlags", () => ({ getUiFlag: () => state.flag }));
vi.mock("@mobile/lib/measureWalletFabOrigin", () => ({
  measureWalletFabOrigin: vi.fn(),
}));
// With EXPO_PUBLIC_ENABLE_CHAT_HUB at "1" the bar mounts the chat source,
// which reports whether Messages exists (the badge tests cover the real one).
vi.mock("@mobile/chat/ActivityTabUnreadSource", () => ({
  ActivityTabUnreadSource: ({
    onChatsChange,
  }: {
    onChatsChange?: (chats: typeof state.chats) => void;
  }) => {
    const chats = state.chats;
    useEffect(() => onChatsChange?.(chats), [chats, onChatsChange]);
    return null;
  },
  lastReportedChatsAvailability: () => state.chats,
}));
import { measureWalletFabOrigin } from "@mobile/lib/measureWalletFabOrigin";
import {
  CustomerShellContext,
  CustomerShellProvider,
  useCustomerShellVariant,
} from "@mobile/navigation/CustomerShellProvider";
import {
  HomeServiceLauncher,
} from "@mobile/screens/home/HomeServiceLauncher";
import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import { NavDensityProvider } from "@mobile/navigation/NavDensityProvider";
import { NavigationBarSection } from "@mobile/components/NavigationBarSection";
import { NAV_DENSITY_STORAGE_KEY } from "@mobile/navigation/navDensityPreference";
import { messageModuleRouteTitle } from "@mobile/screens/v2/activity/CustomerActivityV2Screen";

beforeEach(() => {
  state.chats = "available";
  state.path = "/";
  state.callback = undefined;
  state.authed = false;
  state.ready = true;
  state.flag = "legacy";
  state.push.mockClear();
  state.navigate.mockClear();
  state.dismissTo.mockClear();
  state.replace.mockClear();
  localStorage.clear();
});
afterEach(() => {
  vi.unstubAllEnvs();
});
const dock = <CustomerMobileBottomNav bottomInset={0} />;
describe("v2 shared dock", () => {
  it("returns from Deals to the existing Home instead of appending another tab navigator", () => {
    state.path = "/coupons";
    render(
      <CustomerShellContext.Provider value="v2">
        {dock}
      </CustomerShellContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    expect(state.dismissTo).toHaveBeenCalledWith("/");
    expect(state.navigate).not.toHaveBeenCalled();
  });
  it("switches the module's Promos host (/coupons) to /wallet with POP_TO so a copy already behind is reused, never stacked", () => {
    state.path = "/coupons";
    state.authed = true;
    render(
      <CustomerShellContext.Provider value="v2">
        {dock}
      </CustomerShellContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Activity" }));
    expect(state.dismissTo).toHaveBeenCalledWith("/wallet");
    expect(state.replace).not.toHaveBeenCalled();
    expect(state.navigate).not.toHaveBeenCalled();
  });
  it("returns to the existing Activity from its own Withdraw child instead of appending one", () => {
    state.path = "/withdraw";
    state.authed = true;
    render(
      <CustomerShellContext.Provider value="v2">
        {dock}
      </CustomerShellContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Activity" }));
    expect(state.dismissTo).toHaveBeenCalledWith("/wallet");
    expect(state.navigate).not.toHaveBeenCalled();
  });
  it("keeps the guest callback while replacing Promos with sign-in", () => {
    state.path = "/coupons";
    render(
      <CustomerShellContext.Provider value="v2">
        {dock}
      </CustomerShellContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Activity" }));
    expect(state.replace).toHaveBeenCalledWith(
      expect.stringContaining("callbackUrl=%2Fwallet"),
    );
    expect(state.push).not.toHaveBeenCalled();
  });
  it("renders four controls (no Me, no Promos) and keeps guest Activity behind login", () => {
    // Chat flag unset, as in production: the Message tab is named Activity.
    render(
      <CustomerShellContext.Provider value="v2">
        {dock}
      </CustomerShellContext.Provider>,
    );
    expect(
      screen
        .getAllByRole("button")
        .map((node) => node.getAttribute("aria-label")),
    ).toEqual(["Home", "GoGoLink", "Quest", "Activity"]);
    expect(screen.queryByRole("button", { name: "Me" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Deals" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Promos" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Activity" }));
    expect(state.push).toHaveBeenLastCalledWith("/login?callbackUrl=%2Fwallet");
  });
  it("selects no tab on Profile (opened from Home's avatar) and returns Home without stacking", () => {
    state.path = "/profile";
    state.authed = true;
    render(
      <CustomerShellContext.Provider value="v2">
        {dock}
      </CustomerShellContext.Provider>,
    );
    expect(
      screen
        .getAllByRole("button")
        .map((node) => node.getAttribute("aria-selected")),
    ).toEqual(["false", "false", "false", "false"]);
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    // (tabs) → (tabs): a tab switch inside the same navigator, never a push.
    expect(state.navigate).toHaveBeenCalledWith("/");
    expect(state.push).not.toHaveBeenCalled();
    expect(state.dismissTo).not.toHaveBeenCalled();
  });
  it("retains the requested Activity tab during login", () => {
    state.path = "/login";
    state.callback = "/wallet";
    render(
      <CustomerShellContext.Provider value="v2">
        {dock}
      </CustomerShellContext.Provider>,
    );
    expect(
      screen
        .getByRole("button", { name: "Activity" })
        .getAttribute("aria-selected"),
    ).toBe("true");
  });
  it("opens authenticated Activity immediately without measuring or playing the wallet reveal", () => {
    state.authed = true;
    render(
      <CustomerShellContext.Provider value="v2">
        {dock}
      </CustomerShellContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Activity" }));
    expect(state.navigate).toHaveBeenCalledWith("/wallet");
    expect(measureWalletFabOrigin).not.toHaveBeenCalled();
    expect(state.push).not.toHaveBeenCalled();
  });
  it("sends a tap during hydration to the existing route self-guard", () => {
    state.ready = false;
    render(
      <CustomerShellContext.Provider value="v2">
        {dock}
      </CustomerShellContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Activity" }));
    expect(state.push).not.toHaveBeenCalled();
    expect(state.navigate).toHaveBeenCalledWith("/wallet");
  });
  it("restores the saved density when rolled back without rewriting the preference", () => {
    localStorage.setItem(NAV_DENSITY_STORAGE_KEY, "3");
    const tree = (variant: "legacy" | "v2") => (
      <NavDensityProvider>
        <CustomerShellContext.Provider value={variant}>
          {dock}
          <NavigationBarSection />
        </CustomerShellContext.Provider>
      </NavDensityProvider>
    );
    const view = render(tree("v2"));
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.getByRole("button", { name: "Activity" })).toBeTruthy();
    view.rerender(tree("legacy"));
    expect(screen.getByRole("radiogroup")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Activity" })).toBeNull();
    expect(screen.queryByRole("button", { name: "GoGoLink" })).toBeNull();
    expect(localStorage.getItem(NAV_DENSITY_STORAGE_KEY)).toBe("3");
  });
  it("keeps the sampled launch variant when flags change", () => {
    function Sample() {
      return <span>{useCustomerShellVariant()}</span>;
    }
    const view = render(
      <CustomerShellProvider>
        <Sample />
      </CustomerShellProvider>,
    );
    state.flag = "v2";
    view.rerender(
      <CustomerShellProvider>
        <Sample />
      </CustomerShellProvider>,
    );
    expect(screen.getByText("legacy")).toBeTruthy();
    view.unmount();
    render(
      <CustomerShellProvider>
        <Sample />
      </CustomerShellProvider>,
    );
    expect(screen.getByText("v2")).toBeTruthy();
  });
});

describe("v2 Message tab (chat flag on)", () => {
  const v2Dock = () =>
    render(
      <CustomerShellContext.Provider value="v2">
        {dock}
      </CustomerShellContext.Provider>,
    );
  beforeEach(() => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_CHAT_HUB", "1");
  });

  it("renders Home / GoGoLink / Quest / Message", () => {
    v2Dock();
    expect(
      screen
        .getAllByRole("button")
        .map((node) => node.getAttribute("aria-label")),
    ).toEqual(["Home", "GoGoLink", "Quest", "Message"]);
  });

  it("lands a member on the Messages tab, not on cashback history, credited to the bar", () => {
    state.authed = true;
    v2Dock();
    fireEvent.click(screen.getByRole("button", { name: "Message" }));
    expect(state.navigate).toHaveBeenCalledWith("/wallet?tab=messages&src=activity_tab");
    expect(measureWalletFabOrigin).not.toHaveBeenCalled();
  });

  it("keeps today's /wallet guard for a guest, with the Messages tab kept through sign-in", () => {
    v2Dock();
    fireEvent.click(screen.getByRole("button", { name: "Message" }));
    expect(state.push).toHaveBeenLastCalledWith(
      "/login?callbackUrl=%2Fwallet%3Ftab%3Dmessages%26src%3Dactivity_tab",
    );
  });

  it("sends a tap during hydration to the route's own guard, on the Messages tab", () => {
    state.ready = false;
    v2Dock();
    fireEvent.click(screen.getByRole("button", { name: "Message" }));
    expect(state.push).not.toHaveBeenCalled();
    expect(state.navigate).toHaveBeenCalledWith("/wallet?tab=messages&src=activity_tab");
  });

  it("is selected on /coupons (the module on Promos) and a tap opens Messages in its place", () => {
    state.path = "/coupons";
    state.authed = true;
    v2Dock();
    expect(
      screen.getByRole("button", { name: "Message" }).getAttribute("aria-selected"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Message" }));
    expect(state.dismissTo).toHaveBeenCalledWith("/wallet?tab=messages&src=activity_tab");
  });

  it("stays selected on /login while signing in for Messages", () => {
    state.path = "/login";
    state.callback = "/wallet?tab=messages&src=activity_tab";
    v2Dock();
    expect(
      screen.getByRole("button", { name: "Message" }).getAttribute("aria-selected"),
    ).toBe("true");
    // Re-tapping the tab you are signing in for never stacks another login.
    fireEvent.click(screen.getByRole("button", { name: "Message" }));
    expect(state.push).not.toHaveBeenCalled();
    expect(state.replace).not.toHaveBeenCalled();
  });

  it("renames the tab in place (Message to Activity) without remounting it, so focus is kept", () => {
    const view = v2Dock();
    const tab = screen.getByRole("button", { name: "Message" });
    state.chats = "hidden";
    // A fresh element, so the bar (and the source under it) re-renders.
    view.rerender(
      <CustomerShellContext.Provider value="v2">
        <CustomerMobileBottomNav bottomInset={0} />
      </CustomerShellContext.Provider>,
    );
    expect(screen.getByRole("button", { name: "Activity" })).toBe(tab);
  });

  it("names the loading screen like the bar, from the last reported availability", () => {
    state.chats = "available";
    expect(messageModuleRouteTitle()).toBe("Message");
    state.chats = "hidden";
    expect(messageModuleRouteTitle()).toBe("Activity");
    vi.stubEnv("EXPO_PUBLIC_ENABLE_CHAT_HUB", "");
    state.chats = "available";
    expect(messageModuleRouteTitle()).toBe("Activity");
  });

  it("falls back to Activity, landing on a bare /wallet, when the market has no Messages", () => {
    state.chats = "hidden";
    state.authed = true;
    v2Dock();
    expect(screen.queryByRole("button", { name: "Message" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Activity" }));
    expect(state.navigate).toHaveBeenCalledWith("/wallet");
  });
});

describe("v2 service entry", () => {
  it.each([false, true])(
    "preserves a protected service callback while ready=%s",
    (ready) => {
      state.ready = ready;
      render(
        <HomeServiceLauncher
          services={[
            {
              id: "referral",
              label: "Invite Friends",
              href: "/referral",
              requiresAuth: true,
              state: "available",
            },
          ]}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: "Invite Friends" }));
      expect(state.push).toHaveBeenLastCalledWith(
        "/login?callbackUrl=%2Freferral",
      );
    },
  );
  it("does not open a coming-soon service", () => {
    render(
      <HomeServiceLauncher
        services={[
          {
            id: "golink",
            label: "GoLink",
            href: "/golink",
            requiresAuth: false,
            state: "comingSoon",
          },
        ]}
      />,
    );
    // Screen readers hear the coming-soon state, like the visible "Soon" badge.
    fireEvent.click(screen.getByRole("button", { name: "GoLink, Coming soon" }));
    expect(state.push).not.toHaveBeenCalled();
  });
});

describe("shell bootstrap lifetime", () => {
  it("samples at readiness and keeps the same variant through a later bootstrap cycle", () => {
    function Sample() {
      return <span>{useCustomerShellVariant()}</span>;
    }
    const tree = (ready: boolean) => (
      <CustomerShellProvider ready={ready}>
        <Sample />
      </CustomerShellProvider>
    );
    const view = render(tree(false));
    state.flag = "v2";
    view.rerender(tree(true));
    expect(screen.getByText("v2")).toBeTruthy();
    state.flag = "legacy";
    view.rerender(tree(false));
    view.rerender(tree(true));
    expect(screen.getByText("v2")).toBeTruthy();
  });
});
