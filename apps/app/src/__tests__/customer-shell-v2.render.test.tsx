import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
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
import { measureWalletFabOrigin } from "@mobile/lib/measureWalletFabOrigin";
import {
  CustomerShellContext,
  CustomerShellProvider,
  useCustomerShellVariant,
} from "@mobile/navigation/CustomerShellProvider";
import {
  HomeServiceLauncher,
  HomeMembershipStrip,
} from "@mobile/screens/home/HomeServiceLauncher";
import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import { NavDensityProvider } from "@mobile/navigation/NavDensityProvider";
import { NavigationBarSection } from "@mobile/components/NavigationBarSection";
import { NAV_DENSITY_STORAGE_KEY } from "@mobile/navigation/navDensityPreference";

beforeEach(() => {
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
  it("switches Activity to Promos with POP_TO so a copy already behind is reused, never stacked", () => {
    state.path = "/wallet";
    state.authed = true;
    render(
      <CustomerShellContext.Provider value="v2">
        {dock}
      </CustomerShellContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Promos" }));
    expect(state.dismissTo).toHaveBeenCalledWith("/coupons");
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
  it("renders five controls (no Me) and keeps guest Activity behind login", () => {
    render(
      <CustomerShellContext.Provider value="v2">
        {dock}
      </CustomerShellContext.Provider>,
    );
    expect(
      screen
        .getAllByRole("button")
        .map((node) => node.getAttribute("aria-label")),
    ).toEqual(["Home", "GoGoLink", "Promos", "Quest", "Activity"]);
    expect(screen.queryByRole("button", { name: "Me" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Deals" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Activity" }));
    expect(state.push).toHaveBeenLastCalledWith(
      expect.stringContaining("callbackUrl=%2Fwallet"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Promos" }));
    expect(state.navigate).toHaveBeenLastCalledWith("/coupons");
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
    ).toEqual(["false", "false", "false", "false", "false"]);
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
    expect(screen.getByRole("button", { name: "Promos" })).toBeTruthy();
    view.rerender(tree("legacy"));
    expect(screen.getByRole("radiogroup")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Promos" })).toBeNull();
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

it("shows the membership strip only for an eligible registry entry and preserves login intent", () => {
  const view = render(<HomeMembershipStrip />);
  expect(screen.queryByText("Explore GoGoPass")).toBeNull();
  view.rerender(
    <HomeMembershipStrip
      service={{
        id: "membership",
        href: "/membership",
        label: "GoGoPass",
        requiresAuth: true,
        state: "available",
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Explore GoGoPass" }));
  expect(state.push).toHaveBeenLastCalledWith(
    "/login?callbackUrl=%2Fmembership",
  );
});
