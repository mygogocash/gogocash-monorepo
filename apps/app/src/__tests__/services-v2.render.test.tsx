import { resolveAppChrome } from "@gogocash/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  resolveCustomerServices,
  type CustomerServiceEntry,
} from "@mobile/navigation/customerServiceRegistry";

const state = vi.hoisted(() => ({
  authed: false,
  back: vi.fn(),
  dismissTo: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  services: [] as readonly unknown[],
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("expo-router")>()),
  usePathname: () => "/services",
  useRouter: () => ({
    back: state.back,
    canGoBack: () => true,
    dismissTo: state.dismissTo,
    navigate: vi.fn(),
    push: state.push,
    replace: state.replace,
  }),
}));
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ ready: true, isAuthed: state.authed }),
}));
vi.mock("@mobile/navigation/useCustomerServices", () => ({
  useCustomerServices: () => state.services,
}));

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import { CustomerServicesScreen } from "@mobile/screens/CustomerServicesScreen";

const chrome = resolveAppChrome([], "TH");

function services(
  goLinkMode: "hidden" | "comingSoon" | "enabled",
  allowedProfileHrefs: readonly string[] = ["/spend"],
): readonly CustomerServiceEntry[] {
  return resolveCustomerServices({ chrome, goLinkMode, allowedProfileHrefs });
}

function mount(variant: "legacy" | "v2" = "v2") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <CustomerShellContext.Provider value={variant}>
          <CustomerServicesScreen />
        </CustomerShellContext.Provider>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  state.authed = false;
  state.back.mockClear();
  state.dismissTo.mockClear();
  state.push.mockClear();
  state.replace.mockClear();
  state.services = services("comingSoon");
});

describe("v2 More (/services)", () => {
  it("shows Your services and categorised rows from the resolved registry only", () => {
    mount();
    expect(screen.getByTestId("services-v2-screen")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "All services" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Your services" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Shop and earn" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Money tools" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Shop, Earn cashback at partner shops" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "GoGoSpend, Track your spending" }),
    ).toBeTruthy();
    // Not approved by the profile filter, so not listed anywhere.
    expect(screen.queryByText("GoGoTrack")).toBeNull();
    expect(screen.queryByText("My Rating Score")).toBeNull();
  });

  it("keeps GoLink coming-soon visible with Soon but not tappable", () => {
    mount();
    const tile = screen.getByTestId("services-v2-tile-golink");
    expect(tile.getAttribute("aria-label")).toBe("GoLink, Coming soon");
    expect(within(tile).getByText("Soon")).toBeTruthy();
    fireEvent.click(tile);
    const row = screen.getByTestId("services-v2-row-golink");
    expect(within(row).getByText("Soon")).toBeTruthy();
    expect(within(row).queryByRole("button")).toBeNull();
    fireEvent.click(row);
    expect(state.push).not.toHaveBeenCalled();
  });

  it("leaves a hidden GoLink out entirely", () => {
    state.services = services("hidden");
    mount();
    expect(screen.queryByText("GoLink")).toBeNull();
    expect(screen.queryByTestId("services-v2-tile-golink")).toBeNull();
  });

  it("opens public services directly and protected ones through sign-in", () => {
    mount();
    fireEvent.click(screen.getByTestId("services-v2-tile-shop"));
    // /shops is a (tabs) route: return to the existing tab navigator rather
    // than pushing a second (tabs) on top of /services.
    expect(state.dismissTo).toHaveBeenLastCalledWith("/shops");
    expect(state.push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("services-v2-tile-favorite"));
    expect(state.push).toHaveBeenLastCalledWith("/login?callbackUrl=%2Ffavorite");
  });

  it("opens protected services directly once signed in", () => {
    state.authed = true;
    mount();
    fireEvent.click(
      screen.getByRole("button", { name: "Favorites, Shops you saved" }),
    );
    expect(state.push).toHaveBeenLastCalledWith("/favorite");
  });

  it("goes back from the header, announcing the page it leaves like other sub-pages", () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Back: All services" }));
    expect(state.back).toHaveBeenCalled();
  });

  it("leaves legacy and desktop on the existing launcher", () => {
    mount("legacy");
    expect(screen.queryByTestId("services-v2-screen")).toBeNull();
    expect(screen.getByTestId("customer-service-launcher")).toBeTruthy();
  });
});
