import { createElement } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * All services in the design mix (owner, 2026-10-12: layout A). The page Home's
 * "More" tile opens: every service as Home's own tile, grouped, with Edit to pick
 * and order the seven on Home. Phone width only; the mix piece is "guideServices".
 * It has a back arrow and stands the bottom bar down, as All shops.
 */
const nav = vi.hoisted(() => ({ back: vi.fn(), canGoBack: vi.fn(() => true), navigate: vi.fn(), open: vi.fn() }));
const dock = vi.hoisted(() => ({ suppress: vi.fn() }));
const pins = vi.hoisted(() => ({
  clear: vi.fn(async () => {}),
  preference: null as readonly string[] | null,
  ready: true,
  save: vi.fn(async (_ids: readonly string[]) => {}),
}));
const screenSize = vi.hoisted(() => ({ width: 390 }));
const extra = vi.hoisted(() => ({ services: [] as { href: string; id: string; label: string; requiresAuth: boolean; state: "available" | "comingSoon" }[] }));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return { ...actual, useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: screenSize.width }) };
});
vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return { ...actual, useRouter: () => ({ back: nav.back, canGoBack: nav.canGoBack, navigate: nav.navigate, push: vi.fn(), replace: vi.fn() }) };
});
vi.mock("@mobile/navigation/bottomNavHost", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/navigation/bottomNavHost")>();
  return { ...actual, useSuppressHostedBottomNav: dock.suppress };
});
// As the v2 page: a signed-in member's tap opens the link through the v2 link rules.
vi.mock("@mobile/navigation/useOpenCustomerV2Link", () => ({ useOpenCustomerV2Link: () => nav.open }));
vi.mock("@mobile/auth/useAuthGuardSession", () => ({ useAuthGuardSession: () => ({ isAuthed: true, ready: true }) }));
vi.mock("@mobile/navigation/homeServicePreference", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/navigation/homeServicePreference")>();
  return {
    ...actual,
    clearHomeServicePreference: pins.clear,
    saveHomeServicePreference: pins.save,
    useHomeServicePreference: () => ({ preference: pins.preference, ready: pins.ready }),
  };
});
vi.mock("@mobile/navigation/useCustomerServices", () => {
  const entry = (id: string, label: string, href: string) => ({ href, id, label, requiresAuth: false, state: "available" as const });
  // The nine services the 19007 preview lists today (TH), in registry order.
  const services = [
    entry("shop", "Shop", "/shops"),
    entry("travel", "Travel", "/category/Travel"),
    entry("deals", "Promos", "/coupons"),
    entry("quest", "Quests", "/quest"),
    entry("favorite", "Favorites", "/favorite"),
    { ...entry("golink", "GoLink", "/golink"), state: "comingSoon" as const },
    entry("gototrack", "GoGoTrack", "/gototrack"),
    entry("credit-score", "My Rating Score", "/credit-score"),
    entry("referral", "Invite Friends", "/referral"),
  ];
  // A gated service (GoGoPass) comes before Invite friends, as in the registry.
  return { useCustomerServices: () => [...services.slice(0, -1), ...extra.services, ...services.slice(-1)] };
});
// The icon stub drops colour; this probe writes the Edit pill's pencil colour onto the element.
vi.mock("@mobile/theme/icons", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/theme/icons")>();
  const { View } = await vi.importActual<typeof import("react-native")>("react-native");
  const PencilLine = (props: { color?: string }) => createElement(View as never, { dataSet: { color: props.color }, testID: "icon-pencil" });
  return { ...actual, PencilLine };
});
vi.mock("@mobile/design/guide/GuideServiceTile", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/design/guide/GuideServiceTile")>();
  return { ...actual, useGuideServiceRates: () => ({ all: "12.81%", travel: "4.9%" }) };
});

import { CustomerServicesScreen } from "@mobile/screens/CustomerServicesScreen";

const HOME_SEVEN = ["shop", "travel", "deals", "quest", "favorite", "golink", "gototrack"];

/** Words and icons on a pale mint pill take the Home menu icon green (owner, 2026-10-15). */
const HOME_ICON_GREEN = "#00AA80";
/** Hex → the channel list a computed colour reports (react-native-web writes rgb() or rgba(…, 1.00)). */
const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
};
const channels = (css: string) => (css.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => String(Math.round(Number(v)))).join(",");

function tileLabels(groupId: string) {
  return within(screen.getByTestId(`guide-services-group-${groupId}`))
    .getAllByRole("button")
    .map((tile) => tile.getAttribute("aria-label"));
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideServices,homeSoonTags";
  nav.back.mockReset();
  nav.navigate.mockReset();
  nav.open.mockReset();
  nav.canGoBack.mockReturnValue(true);
  dock.suppress.mockReset();
  pins.preference = null;
  pins.ready = true;
  screenSize.width = 390;
  extra.services = [];
  pins.save.mockClear();
  pins.clear.mockClear();
});

afterEach(() => {
  delete process.env.EXPO_PUBLIC_DESIGN_MIX;
});

describe("All services · the page", () => {
  it("mix on > given a phone > the three groups in the drawn order, each tile as on Home", () => {
    render(createElement(CustomerServicesScreen));

    expect(screen.getByTestId("guide-services-screen")).toBeTruthy();
    expect(screen.getAllByRole("heading").map((heading) => heading.textContent)).toEqual(["All services", "Shop and earn", "Rewards", "Money tools"]);
    expect(tileLabels("shop")).toEqual([
      "Shop, Up to 12.81%",
      "Travel, Up to 4.9%",
      "Promos",
      "My favorites",
      "GoLink, Coming soon",
      "GoGoTrack, Coming soon",
    ]);
    expect(tileLabels("rewards")).toEqual(["Quests", "Invite friends"]);
    expect(tileLabels("money")).toEqual(["My Rating Score"]);
  });

  it("rates > given today's top rates > Shop and Travel carry 'Up to' as on Home, nothing else does", () => {
    render(createElement(CustomerServicesScreen));

    expect(screen.getByLabelText("Shop, Up to 12.81%").textContent).toContain("Up to 12.81%");
    expect(screen.getByLabelText("Travel, Up to 4.9%").textContent).toContain("Up to 4.9%");
    expect(screen.getAllByText(/^Up to /)).toHaveLength(2);
  });

  it("soon > given GoLink and GoGoTrack > disabled, and a tap goes nowhere", () => {
    render(createElement(CustomerServicesScreen));

    const golink = screen.getByLabelText("GoLink, Coming soon");
    expect(golink.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(golink);
    expect(nav.open).not.toHaveBeenCalled();
  });

  it("tap > given Shop > the brand page, as Home's Shop tile; any other its own page", () => {
    render(createElement(CustomerServicesScreen));

    fireEvent.click(screen.getByLabelText("Shop, Up to 12.81%"));
    fireEvent.click(screen.getByLabelText("Promos"));
    fireEvent.click(screen.getByLabelText("Quests"));

    expect(nav.open.mock.calls).toEqual([["/brand"], ["/coupons"], ["/quest"]]);
  });

  it("wide screen > given the mix on > today's page, the guide page is phone only", () => {
    screenSize.width = 1280;
    render(createElement(CustomerServicesScreen));

    expect(screen.queryByTestId("guide-services-screen")).toBeNull();
  });

  it("GoGoPass > given a member who has it > it sits under Rewards, and is never offered for Home", () => {
    extra.services = [{ href: "/membership", id: "membership", label: "GoGoPass", requiresAuth: true, state: "available" }];
    render(createElement(CustomerServicesScreen));

    expect(tileLabels("rewards")).toEqual(["Quests", "GoGoPass", "Invite friends"]);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.queryByLabelText("Add GoGoPass to your services")).toBeNull();
  });

  it("edit pill > given Edit and Done on the mint pill > the pencil and the words are the Home menu icon green #00AA80 (owner, 2026-10-15)", () => {
    render(createElement(CustomerServicesScreen));

    const edit = screen.getByRole("button", { name: "Edit" });
    expect(within(edit).getByTestId("icon-pencil").getAttribute("data-color")).toBe(HOME_ICON_GREEN);
    expect(channels(getComputedStyle(within(edit).getByText("Edit")).color)).toBe(rgb(HOME_ICON_GREEN));
    fireEvent.click(edit);
    const done = screen.getByRole("button", { name: "Done" });
    expect(channels(getComputedStyle(within(done).getByText("Done")).color)).toBe(rgb(HOME_ICON_GREEN));
  });

  it("mix off > given a phone > today's page", () => {
    delete process.env.EXPO_PUBLIC_DESIGN_MIX;
    render(createElement(CustomerServicesScreen));

    expect(screen.queryByTestId("guide-services-screen")).toBeNull();
  });

  it("bottom bar > given the page in front > asks the bar to stand down", () => {
    render(createElement(CustomerServicesScreen));

    expect(dock.suppress).toHaveBeenLastCalledWith(true);
  });

  it("back > given somewhere to go back to > goes back; otherwise Home", () => {
    render(createElement(CustomerServicesScreen));

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(nav.back).toHaveBeenCalledTimes(1);

    nav.canGoBack.mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(nav.navigate).toHaveBeenCalledWith("/");
  });
});

describe("All services · Edit", () => {
  it("edit > given Home full at seven > Home's seven listed to move or remove, the rest to add, adding off", () => {
    render(createElement(CustomerServicesScreen));

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    const editing = screen.getByTestId("guide-services-editing");
    expect(within(editing).getByText("7/7")).toBeTruthy();
    expect(within(editing).getAllByLabelText(/^Remove .+ from your services$/)).toHaveLength(7);
    expect(screen.getByLabelText("Add My Rating Score to your services").getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByLabelText("Add Invite friends to your services").getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("You can pin up to 7 services")).toBeTruthy();
    expect(screen.queryByTestId("guide-services-group-shop")).toBeNull();
  });

  it("edit > given the saved Home order not read yet > no Edit, so an edit cannot overwrite it", () => {
    pins.ready = false;
    render(createElement(CustomerServicesScreen));

    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("edit > given the first and last of Home > the first cannot move up, the last cannot move down", () => {
    render(createElement(CustomerServicesScreen));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    expect(screen.getByLabelText("Move Shop up").getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByLabelText("Move GoGoTrack down").getAttribute("aria-disabled")).toBe("true");
  });

  it("remove > given Travel > Home is saved without it", () => {
    render(createElement(CustomerServicesScreen));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    fireEvent.click(screen.getByLabelText("Remove Travel from your services"));

    expect(pins.save).toHaveBeenCalledWith(HOME_SEVEN.filter((id) => id !== "travel"));
  });

  it("move > given Promos up > Home is saved with Promos before Travel", () => {
    render(createElement(CustomerServicesScreen));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    fireEvent.click(screen.getByLabelText("Move Promos up"));

    expect(pins.save).toHaveBeenCalledWith(["shop", "deals", "travel", "quest", "favorite", "golink", "gototrack"]);
  });

  it("move > given Shop down > Home is saved with Travel first", () => {
    render(createElement(CustomerServicesScreen));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    fireEvent.click(screen.getByLabelText("Move Shop down"));

    expect(pins.save).toHaveBeenCalledWith(["travel", "shop", "deals", "quest", "favorite", "golink", "gototrack"]);
  });

  it("remove > given one service left on Home > it cannot be removed", () => {
    pins.preference = ["shop"];
    render(createElement(CustomerServicesScreen));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    const remove = screen.getByLabelText("Remove Shop from your services");
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(remove);
    expect(pins.save).not.toHaveBeenCalled();
  });

  it("add > given a free slot > the service is added to the end of Home", () => {
    pins.preference = ["shop", "travel"];
    render(createElement(CustomerServicesScreen));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    fireEvent.click(screen.getByLabelText("Add My Rating Score to your services"));

    expect(pins.save).toHaveBeenCalledWith(["shop", "travel", "credit-score"]);
  });

  it("reset > given a saved order > Home goes back to the default; Done returns to the groups", () => {
    pins.preference = ["shop", "travel"];
    render(createElement(CustomerServicesScreen));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    fireEvent.click(screen.getByRole("button", { name: "Reset to default" }));
    expect(pins.clear).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByTestId("guide-services-editing")).toBeNull();
    expect(screen.getByTestId("guide-services-group-shop")).toBeTruthy();
  });

  it("reset > given no saved order > nothing to reset, so it is off", () => {
    render(createElement(CustomerServicesScreen));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    expect(screen.getByRole("button", { name: "Reset to default" }).getAttribute("aria-disabled")).toBe("true");
  });
});
