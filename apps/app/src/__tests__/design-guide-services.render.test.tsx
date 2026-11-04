import { createElement } from "react";
import { act, createEvent, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * All services in the design mix (owner, 2026-10-12: layout A). The page Home's
 * "More" tile opens: every service as Home's own tile, grouped, with Edit to pick
 * and order the seven on Home. Phone width only; the mix piece is "guideServices".
 * It has a back arrow and stands the bottom bar down, as All shops.
 */
const nav = vi.hoisted(() => ({ back: vi.fn(), canGoBack: vi.fn(() => true), navigate: vi.fn(), replace: vi.fn(), open: vi.fn() }));
const dock = vi.hoisted(() => ({ suppress: vi.fn() }));
const pins = vi.hoisted(() => ({
  clear: vi.fn(async () => {}),
  preference: null as readonly string[] | null,
  ready: true,
  save: vi.fn(async (_ids: readonly string[]) => {}),
}));
const screenSize = vi.hoisted(() => ({ width: 390 }));
const motionPrefs = vi.hoisted(() => ({ reduced: false }));
const feel = vi.hoisted(() => ({ play: vi.fn() }));
const extra = vi.hoisted(() => ({ services: [] as { href: string; id: string; label: string; requiresAuth: boolean; state: "available" | "comingSoon" }[] }));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return { ...actual, useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: screenSize.width }) };
});
vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return { ...actual, useRouter: () => ({ back: nav.back, canGoBack: nav.canGoBack, navigate: nav.navigate, push: vi.fn(), replace: nav.replace }) };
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
vi.mock("@mobile/hooks/useReducedMotion", () => ({ useReducedMotion: () => motionPrefs.reduced }));
vi.mock("@mobile/lib/hapticMoment", () => ({ playHaptic: feel.play }));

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

/** The labels of "Your services", top to bottom, as a screen reader meets them. */
function pinnedLabels() {
  return within(screen.getByTestId("guide-services-pinned"))
    .getAllByTestId(/^guide-services-pinned-/)
    .map((row) => row.querySelector("[aria-label]")?.getAttribute("aria-label"));
}

/** Each pointer event a frame after the last: PanResponder drops a move stamped with the time of the one before. */
let pointerClock = 0;

/**
 * A mouse event react-native-web's responder system will track (as the floating
 * widget's drag test): happy-dom leaves `pageX`/`pageY` at 0, and the responder reads them.
 */
function pointer(type: "mouseDown" | "mouseMove" | "mouseUp", element: Element, x: number, y: number) {
  const event = createEvent[type](element, { button: 0, buttons: type === "mouseUp" ? 0 : 1, clientX: x, clientY: y });
  pointerClock += 16;
  Object.defineProperty(event, "pageX", { value: x });
  Object.defineProperty(event, "pageY", { value: y });
  Object.defineProperty(event, "timeStamp", { value: pointerClock });
  fireEvent(element, event);
}

/** Holds a pinned row still past the lift delay. */
function hold(id: string, y = 300) {
  const row = screen.getByTestId(`guide-services-pinned-${id}`);
  pointer("mouseDown", row, 200, y);
  act(() => {
    vi.advanceTimersByTime(350);
  });
  return row;
}

type A11yProps = {
  accessibilityActions?: readonly { label?: string; name: string }[];
  onAccessibilityAction?: (event: { nativeEvent: { actionName: string } }) => void;
};
type A11yFiber = { memoizedProps?: A11yProps; return?: A11yFiber | null };

/**
 * The row's screen-reader actions. react-native-web draws no DOM for
 * accessibilityActions, so read them off the View that owns the label.
 */
function a11y(label: string): Required<A11yProps> {
  const element = screen.getByLabelText(label);
  const key = Object.keys(element).find((name) => name.startsWith("__reactFiber$"));
  let fiber: A11yFiber | null = key ? (element as unknown as Record<string, A11yFiber>)[key] : null;
  while (fiber) {
    const props = fiber.memoizedProps;
    if (props?.onAccessibilityAction && props.accessibilityActions) return props as Required<A11yProps>;
    fiber = fiber.return ?? null;
  }
  throw new Error(`no accessibility actions on ${label}`);
}

function scrollOverflow() {
  return getComputedStyle(screen.getByTestId("guide-services-scroll")).overflowY;
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideServices,homeSoonTags";
  nav.back.mockReset();
  nav.navigate.mockReset();
  nav.replace.mockReset();
  nav.open.mockReset();
  nav.canGoBack.mockReturnValue(true);
  dock.suppress.mockReset();
  pins.preference = null;
  pins.ready = true;
  screenSize.width = 390;
  extra.services = [];
  pins.save.mockClear();
  pins.clear.mockClear();
  motionPrefs.reduced = false;
  feel.play.mockReset();
});

afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
  vi.useRealTimers();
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
      // GoGoTrack page redesign (2026-10-23): where GoGoTrack is on, the tile
      // opens its page, as Profile does; only GoLink stays Soon.
      "GoGoTrack",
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

  it("soon > given GoLink > disabled, and a tap goes nowhere", () => {
    render(createElement(CustomerServicesScreen));

    const golink = screen.getByLabelText("GoLink, Coming soon");
    expect(golink.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(golink);
    expect(nav.open).not.toHaveBeenCalled();
  });

  it("GoGoTrack > given GoGoTrack on for this build > the tile opens the GoGoTrack page, as Profile does", () => {
    render(createElement(CustomerServicesScreen));

    fireEvent.click(screen.getByLabelText("GoGoTrack"));
    expect(nav.open.mock.calls).toEqual([["/gototrack"]]);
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
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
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
    // No page behind: the fallback takes this page's place (goBackOr, owner 2026-10-18).
    expect(nav.replace).toHaveBeenCalledWith("/");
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

  it("edit > given Home's seven > no up or down buttons: a row is held and dragged, a grip on each (owner, 2026-10-18)", () => {
    render(createElement(CustomerServicesScreen));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    expect(screen.queryByLabelText(/^Move .+ (up|down)$/)).toBeNull();
    expect(pinnedLabels()).toEqual(["Shop", "Travel", "Promos", "Quests", "My favorites", "GoLink", "GoGoTrack"]);
    expect(within(screen.getByTestId("guide-services-pinned")).getAllByTestId("guide-services-grip")).toHaveLength(7);
  });

  it("screen reader > given the first, a middle and the last row > each offers only the moves that exist", () => {
    render(createElement(CustomerServicesScreen));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    expect(a11y("Shop").accessibilityActions.map((action) => action.label)).toEqual(["Move down"]);
    expect(a11y("Promos").accessibilityActions.map((action) => action.label)).toEqual(["Move up", "Move down"]);
    expect(a11y("GoGoTrack").accessibilityActions.map((action) => action.label)).toEqual(["Move up"]);
  });

  it("remove > given Travel > Home is saved without it", () => {
    render(createElement(CustomerServicesScreen));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    fireEvent.click(screen.getByLabelText("Remove Travel from your services"));

    expect(pins.save).toHaveBeenCalledWith(HOME_SEVEN.filter((id) => id !== "travel"));
  });

  it("screen reader > given Move up on Promos > Home is saved with Promos before Travel", () => {
    render(createElement(CustomerServicesScreen));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    act(() => a11y("Promos").onAccessibilityAction({ nativeEvent: { actionName: "moveUp" } }));

    expect(pins.save).toHaveBeenCalledWith(["shop", "deals", "travel", "quest", "favorite", "golink", "gototrack"]);
  });

  it("screen reader > given Move down on Shop > Home is saved with Travel first", () => {
    render(createElement(CustomerServicesScreen));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    act(() => a11y("Shop").onAccessibilityAction({ nativeEvent: { actionName: "moveDown" } }));

    expect(pins.save).toHaveBeenCalledWith(["travel", "shop", "deals", "quest", "favorite", "golink", "gototrack"]);
  });

  it("drag > given Shop held, then dragged two rows down > Home is saved with Shop third, once", () => {
    motionPrefs.reduced = true;
    vi.useFakeTimers();
    render(createElement(CustomerServicesScreen));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    const shop = hold("shop");
    pointer("mouseMove", shop, 200, 330);
    pointer("mouseMove", shop, 200, 420);
    pointer("mouseUp", shop, 200, 420);

    expect(pins.save).toHaveBeenCalledTimes(1);
    expect(pins.save).toHaveBeenCalledWith(["travel", "deals", "shop", "quest", "favorite", "golink", "gototrack"]);
  });

  it("drag > given GoGoTrack held, then dragged far up > it can only reach the top: Home is saved with it first", () => {
    motionPrefs.reduced = true;
    vi.useFakeTimers();
    render(createElement(CustomerServicesScreen));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    const track = hold("gototrack", 600);
    pointer("mouseMove", track, 200, 560);
    pointer("mouseMove", track, 200, -4_000);
    pointer("mouseUp", track, 200, -4_000);

    expect(pins.save).toHaveBeenCalledWith(["gototrack", "shop", "travel", "deals", "quest", "favorite", "golink"]);
  });

  it("drag > given a row dropped where it started > nothing is saved", () => {
    motionPrefs.reduced = true;
    vi.useFakeTimers();
    render(createElement(CustomerServicesScreen));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    const promos = hold("deals");
    pointer("mouseMove", promos, 200, 380);
    pointer("mouseMove", promos, 200, 310);
    pointer("mouseUp", promos, 200, 310);

    expect(pins.save).not.toHaveBeenCalled();
  });

  it("drag > given a finger that moves before the hold ends > a scroll, so nothing lifts and nothing is saved", () => {
    motionPrefs.reduced = true;
    vi.useFakeTimers();
    render(createElement(CustomerServicesScreen));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    const shop = screen.getByTestId("guide-services-pinned-shop");
    pointer("mouseDown", shop, 200, 300);
    pointer("mouseMove", shop, 200, 330);
    act(() => {
      vi.advanceTimersByTime(350);
    });
    pointer("mouseMove", shop, 200, 450);
    pointer("mouseUp", shop, 200, 450);

    expect(feel.play).not.toHaveBeenCalled();
    expect(scrollOverflow()).not.toBe("hidden");
    expect(pins.save).not.toHaveBeenCalled();
  });

  it("drag > given a row held > the page stops scrolling until the drop, then scrolls again", () => {
    motionPrefs.reduced = true;
    vi.useFakeTimers();
    render(createElement(CustomerServicesScreen));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(scrollOverflow()).not.toBe("hidden");

    const shop = hold("shop");
    expect(scrollOverflow()).toBe("hidden");

    pointer("mouseUp", shop, 200, 300);
    expect(scrollOverflow()).not.toBe("hidden");
  });

  it("drag > given a lift and two slots passed > one lift buzz, then one tick per slot", () => {
    motionPrefs.reduced = true;
    vi.useFakeTimers();
    render(createElement(CustomerServicesScreen));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    const shop = hold("shop");
    expect(feel.play.mock.calls).toEqual([["dragLift"]]);
    pointer("mouseMove", shop, 200, 340);
    pointer("mouseMove", shop, 200, 350);
    pointer("mouseMove", shop, 200, 400);
    pointer("mouseUp", shop, 200, 400);

    expect(feel.play.mock.calls).toEqual([["dragLift"], ["dragStep"], ["dragStep"]]);
  });

  it("drag > given Reduce Motion > the lifted row does not grow and the others jump straight to their new slots", () => {
    motionPrefs.reduced = true;
    vi.useFakeTimers();
    render(createElement(CustomerServicesScreen));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    const shop = hold("shop");
    pointer("mouseMove", shop, 200, 330);
    pointer("mouseMove", shop, 200, 420);

    expect(shop.style.transform).toContain("translateY(120px)");
    expect(shop.style.transform).not.toMatch(/scale\((?!1\))/);
    expect(screen.getByTestId("guide-services-pinned-travel").style.transform).toContain("translateY(-56px)");
    expect(screen.getByTestId("guide-services-pinned-deals").style.transform).toContain("translateY(-56px)");
    expect(screen.getByTestId("guide-services-pinned-quest").style.transform).toContain("translateY(0px)");
  });

  // react-native-web runs Animated's mock under test (Platform.isTesting): a glide lands at once,
  // so this pins where the row ends up, not the frames on the way (checked on a phone).
  it("drag > given motion on > the held row grows as it lifts; after the drop every row rests in the saved order", () => {
    vi.useFakeTimers();
    const { rerender } = render(createElement(CustomerServicesScreen));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    const shop = hold("shop");
    expect(shop.style.transform).toContain("scale(1.02)");
    pointer("mouseMove", shop, 200, 330);
    pointer("mouseMove", shop, 200, 420);
    expect(screen.getByTestId("guide-services-pinned-deals").style.transform).toContain("translateY(-56px)");
    pointer("mouseUp", shop, 200, 420);

    const saved = ["travel", "deals", "shop", "quest", "favorite", "golink", "gototrack"];
    expect(pins.save).toHaveBeenCalledWith(saved);
    // The store is mocked here, so hand the saved order back as the live one would.
    pins.preference = saved;
    rerender(createElement(CustomerServicesScreen));
    expect(pinnedLabels()).toEqual(["Travel", "Promos", "Shop", "Quests", "My favorites", "GoLink", "GoGoTrack"]);
    for (const id of saved) {
      expect(screen.getByTestId(`guide-services-pinned-${id}`).style.transform).toBe("translateY(0px) scale(1)");
    }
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
