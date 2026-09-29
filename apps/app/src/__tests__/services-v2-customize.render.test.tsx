import { resolveAppChrome } from "@gogocash/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { AccessibilityInfo } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  resolveCustomerServices,
  resolveHomeCustomerServices,
  type CustomerServiceEntry,
} from "@mobile/navigation/customerServiceRegistry";

const state = vi.hoisted(() => ({
  push: vi.fn(),
  dismissTo: vi.fn(),
  track: vi.fn(),
  services: [] as readonly unknown[],
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("expo-router")>()),
  usePathname: () => "/services",
  useRouter: () => ({
    back: vi.fn(),
    canGoBack: () => true,
    dismissTo: state.dismissTo,
    navigate: vi.fn(),
    push: state.push,
    replace: vi.fn(),
  }),
}));
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ ready: true, isAuthed: true }),
}));
vi.mock("@mobile/navigation/useCustomerServices", () => ({
  useCustomerServices: () => state.services,
}));
vi.mock("@mobile/analytics/bus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/analytics/bus")>();
  return { ...actual, trackClientEvent: state.track };
});

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import {
  getHomeServicePreference,
  resetHomeServicePreferenceForTests,
  saveHomeServicePreference,
  setHomeServicePreferenceStoreForTests,
  useHomeServicePreference,
} from "@mobile/navigation/homeServicePreference";
import { CustomerServicesScreen } from "@mobile/screens/CustomerServicesScreen";
import { HomeServiceLauncher } from "@mobile/screens/home/HomeServiceLauncher";

const chrome = resolveAppChrome([], "TH");

/** Eleven services: the default Home grid is already full (7). */
const everything = resolveCustomerServices({
  chrome: {
    ...chrome,
    features: { ...chrome.features, quest: "live", referral: "live" },
  },
  goLinkMode: "comingSoon",
  allowedProfileHrefs: ["/membership", "/gototrack", "/spend", "/credit-score"],
});
/** A narrower member: Shop, Travel, Promos, Favorites, GoLink, GoGoSpend. */
const some = resolveCustomerServices({
  chrome: {
    ...chrome,
    features: { ...chrome.features, quest: "hidden", referral: "hidden" },
  },
  goLinkMode: "comingSoon",
  allowedProfileHrefs: ["/spend"],
});

/**
 * Home's exact wiring (CustomerHomeScreen HomeServices): the registry list,
 * the shared preference hook, the v2 launcher. Mounted beside All services so
 * one edit is observed on both surfaces without a restart.
 */
function HomeGrid() {
  const { preference } = useHomeServicePreference();
  return (
    <HomeServiceLauncher
      services={resolveHomeCustomerServices(
        state.services as readonly CustomerServiceEntry[],
        preference,
      )}
    />
  );
}

function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <CustomerShellContext.Provider value="v2">
          <CustomerServicesScreen />
          <HomeGrid />
        </CustomerShellContext.Provider>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const memory = new Map<string, string>();

beforeEach(() => {
  memory.clear();
  setHomeServicePreferenceStoreForTests({
    getItem: (key) => memory.get(key) ?? null,
    setItem: (key, value) => void memory.set(key, value),
    removeItem: (key) => void memory.delete(key),
  });
  resetHomeServicePreferenceForTests();
  state.services = some;
  state.track.mockClear();
  state.push.mockClear();
});

afterEach(() => {
  setHomeServicePreferenceStoreForTests(null);
  resetHomeServicePreferenceForTests();
  vi.restoreAllMocks();
});

const editRowIds = () =>
  [
    ...screen
      .getByTestId("services-v2-edit-list")
      .querySelectorAll("[data-testid]"),
  ]
    .map((node) => node.getAttribute("data-testid") ?? "")
    .filter((id) => id.startsWith("services-v2-edit-row-"))
    .map((id) => id.replace("services-v2-edit-row-", ""));

const homeTileLabels = () =>
  within(screen.getByTestId("customer-service-launcher"))
    .getAllByRole("button")
    .map((tile) => tile.getAttribute("aria-label"));

const events = () =>
  state.track.mock.calls
    .filter((call) => call[0] === "home_services_customized")
    .map((call) => call[1]);

function startEditing() {
  fireEvent.click(screen.getByRole("button", { name: "Edit your services" }));
}

describe("All services > customise Your services", () => {
  it("toggles edit mode: list of rows with controls, then Done back to the grid", () => {
    mount();
    expect(screen.getByTestId("services-v2-grid")).toBeTruthy();
    expect(screen.queryByTestId("services-v2-edit-list")).toBeNull();
    startEditing();
    expect(screen.queryByTestId("services-v2-grid")).toBeNull();
    expect(editRowIds()).toEqual([
      "shop",
      "travel",
      "deals",
      "favorite",
      "golink",
      "spend",
    ]);
    expect(
      screen.getByText("Add, remove or reorder the services on Home"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByTestId("services-v2-grid")).toBeTruthy();
    expect(screen.queryByTestId("services-v2-edit-list")).toBeNull();
  });

  it("labels every control and disables the ones that cannot act", () => {
    mount();
    startEditing();
    const firstUp = screen.getByRole("button", { name: "Move Shop up" });
    expect(firstUp.getAttribute("aria-disabled")).toBe("true");
    expect(
      screen
        .getByRole("button", { name: "Move GoGoSpend down" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    expect(
      screen
        .getByRole("button", { name: "Move Travel up" })
        .getAttribute("aria-disabled"),
    ).not.toBe("true");
    expect(
      screen.getByRole("button", { name: "Remove Travel from your services" }),
    ).toBeTruthy();
    // Already on Home: a spoken check, no Add.
    expect(screen.getByLabelText("Shop, in your services")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Add Shop to your services" }),
    ).toBeNull();
    // Rows never navigate while editing.
    fireEvent.click(screen.getByTestId("services-v2-row-travel"));
    expect(state.push).not.toHaveBeenCalled();
    expect(state.dismissTo).not.toHaveBeenCalled();
  });

  it("moves a service and Home follows at once", () => {
    const announce = vi.spyOn(AccessibilityInfo, "announceForAccessibility");
    mount();
    startEditing();
    fireEvent.click(screen.getByRole("button", { name: "Move Shop down" }));
    expect(editRowIds().slice(0, 2)).toEqual(["travel", "shop"]);
    expect(homeTileLabels().slice(0, 2)).toEqual(["Travel", "Shop"]);
    expect(getHomeServicePreference()).toEqual([
      "travel",
      "shop",
      "deals",
      "favorite",
      "golink",
      "spend",
    ]);
    expect(announce).toHaveBeenLastCalledWith("Shop moved down");
    expect(events()).toEqual([
      { action: "move", service_id: "shop", count: 6 },
    ]);
  });

  it("removes and adds services, updating Your services and Home", () => {
    const announce = vi.spyOn(AccessibilityInfo, "announceForAccessibility");
    mount();
    startEditing();
    fireEvent.click(
      screen.getByRole("button", { name: "Remove Travel from your services" }),
    );
    expect(editRowIds()).not.toContain("travel");
    expect(homeTileLabels()).not.toContain("Travel");
    expect(announce).toHaveBeenLastCalledWith(
      "Travel removed from your services",
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Add Travel to your services" }),
    );
    expect(editRowIds().at(-1)).toBe("travel");
    // More stays last on Home.
    expect(homeTileLabels().slice(-2)).toEqual(["Travel", "More"]);
    expect(announce).toHaveBeenLastCalledWith("Travel added to your services");
    expect(events()).toEqual([
      { action: "remove", service_id: "travel", count: 5 },
      { action: "add", service_id: "travel", count: 6 },
    ]);
  });

  it("disables Add with the reason once seven services are pinned", () => {
    state.services = everything;
    mount();
    startEditing();
    expect(editRowIds()).toHaveLength(7);
    expect(screen.getByTestId("services-v2-limit").textContent).toBe(
      "You can pin up to 7 services",
    );
    const add = screen.getByRole("button", {
      name: "Add GoGoSpend to your services",
    });
    expect(add.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(add);
    expect(editRowIds()).not.toContain("spend");
    expect(events()).toEqual([]);
  });

  it("keeps the last service: its Remove is disabled with a note", async () => {
    await act(() => saveHomeServicePreference(["deals"]));
    mount();
    startEditing();
    expect(editRowIds()).toEqual(["deals"]);
    const remove = screen.getByRole("button", {
      name: "Remove Promos from your services",
    });
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(remove);
    expect(editRowIds()).toEqual(["deals"]);
    expect(screen.getByTestId("services-v2-keep-one").textContent).toBe(
      "Keep at least one service",
    );
    expect(homeTileLabels()).toEqual(["Promos", "More"]);
  });

  it("Reset to default restores today's list and forgets the saved order", async () => {
    const announce = vi.spyOn(AccessibilityInfo, "announceForAccessibility");
    mount();
    startEditing();
    const reset = screen.getByRole("button", { name: "Reset to default" });
    expect(reset.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(
      screen.getByRole("button", { name: "Remove Shop from your services" }),
    );
    expect(
      screen
        .getByRole("button", { name: "Reset to default" })
        .getAttribute("aria-disabled"),
    ).not.toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Reset to default" }));
    expect(editRowIds()).toEqual([
      "shop",
      "travel",
      "deals",
      "favorite",
      "golink",
      "spend",
    ]);
    expect(getHomeServicePreference()).toBeNull();
    expect(memory.size).toBe(0);
    expect(announce).toHaveBeenLastCalledWith(
      "Your services are back to the default",
    );
    expect(events().at(-1)).toEqual({ action: "reset", count: 6 });
  });

  it("keeps a pinned service that is not available right now when saving an edit", async () => {
    // Quest and Invite are hidden for this member today (flag off, other
    // country); an edit to what they can see must not unpin them for good.
    await act(() => saveHomeServicePreference(["quest", "travel", "referral", "shop"]));
    mount();
    startEditing();
    expect(editRowIds()).toEqual(["travel", "shop"]);
    fireEvent.click(screen.getByRole("button", { name: "Move Shop up" }));
    expect(editRowIds()).toEqual(["shop", "travel"]);
    expect(homeTileLabels()).toEqual(["Shop", "Travel", "More"]);
    expect(getHomeServicePreference()).toEqual(["quest", "shop", "referral", "travel"]);

    fireEvent.click(
      screen.getByRole("button", { name: "Add Promos to your services" }),
    );
    expect(getHomeServicePreference()).toEqual([
      "quest",
      "shop",
      "referral",
      "travel",
      "deals",
    ]);
    fireEvent.click(
      screen.getByRole("button", { name: "Remove Shop from your services" }),
    );
    expect(getHomeServicePreference()).toEqual(["quest", "travel", "referral", "deals"]);
    // Counted by what the member sees, as before.
    expect(events().at(-1)).toEqual({ action: "remove", service_id: "shop", count: 2 });
  });

  it("never offers More or GoGoPass for editing", () => {
    state.services = everything;
    mount();
    startEditing();
    expect(editRowIds()).not.toContain("more");
    expect(editRowIds()).not.toContain("membership");
    expect(screen.queryByTestId("services-v2-add-membership")).toBeNull();
    expect(screen.queryByTestId("services-v2-pinned-membership")).toBeNull();
    expect(
      within(screen.getByTestId("services-v2-screen")).queryByRole("button", {
        name: /More/,
      }),
    ).toBeNull();
    expect(homeTileLabels().at(-1)).toBe("More");
  });
});
