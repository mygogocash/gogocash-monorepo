import { act, createEvent, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { Linking } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FloatingWidget } from "@gogocash/contracts";

const state = vi.hoisted(() => ({
  widget: null as FloatingWidget | null,
  reduced: false,
  openLink: vi.fn(),
  track: vi.fn(),
}));

vi.mock("@mobile/analytics/bus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/analytics/bus")>()),
  trackClientEvent: state.track,
}));
vi.mock("@mobile/navigation/useOpenCustomerV2Link", () => ({
  useOpenCustomerV2Link: () => state.openLink,
}));
vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: () => state.reduced,
}));
vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const React = await import("react");
  return { ...actual, useSharedValue: <T,>(initial: T) => React.useState(() => ({ value: initial }))[0] };
});
vi.mock("@mobile/screens/home/floatingWidget/useFloatingWidget", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@mobile/screens/home/floatingWidget/useFloatingWidget")
  >()),
  useFloatingWidget: (enabled: boolean) => (enabled ? state.widget : null),
}));
// Exposes what expo-image was asked to show: the source and the autoplay flag.
vi.mock("expo-image", () => ({
  Image: (props: { source: { uri: string }; autoplay?: boolean; contentFit?: string; onError?: () => void; testID?: string }) =>
    createElement("img", {
      "data-autoplay": String(props.autoplay),
      "data-fit": props.contentFit,
      "data-testid": props.testID,
      onError: props.onError,
      src: props.source.uri,
    }),
}));

import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import { HomeV2FloatingWidget } from "@mobile/screens/home/floatingWidget/HomeV2FloatingWidget";
import {
  FLOATING_WIDGET_DISMISSAL_STORAGE_KEY,
  FLOATING_WIDGET_POSITION_STORAGE_KEY,
  bangkokDayKey,
  resetFloatingWidgetSessionForTests,
  type FloatingWidgetBounds,
} from "@mobile/screens/home/floatingWidget/floatingWidgetModel";

const BOUNDS: FloatingWidgetBounds = { width: 390, height: 844, top: 128, bottom: 110 };

const STATIC_URL = "https://media.gogocash.co/floating-widget/static.webp";
const ANIMATED_URL = "https://media.gogocash.co/floating-widget/animated.webp";
const EXTERNAL_URL = "https://gogocash.co/songkran";

function widget(patch: Partial<FloatingWidget> = {}): FloatingWidget {
  return {
    id: "songkran_2026",
    label: "Songkran rewards",
    imageUrl: STATIC_URL,
    animatedImageUrl: ANIMATED_URL,
    motion: "bob",
    link: { kind: "app", destination: "quest" },
    endsAt: "2099-01-01T00:00:00Z",
    ...patch,
  };
}

function trackedCalls(name: string): unknown[] {
  return state.track.mock.calls.filter(([event]) => event === name).map(([, payload]) => payload);
}

/**
 * A mouse event react-native-web's responder system will track. happy-dom
 * leaves `pageX`/`pageY` at 0, and the responder reads them, so set them.
 */
function pointer(
  type: "mouseDown" | "mouseMove" | "mouseUp",
  element: Element,
  x: number,
  y: number,
): void {
  const event = createEvent[type](element, {
    button: 0,
    buttons: type === "mouseUp" ? 0 : 1,
    clientX: x,
    clientY: y,
  });
  Object.defineProperty(event, "pageX", { value: x });
  Object.defineProperty(event, "pageY", { value: y });
  fireEvent(element, event);
}

/** Lets the async device-store read settle. */
async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/**
 * The bubble, once a pointer gesture can reach it. react-native-web registers
 * a node's responder handlers (the frame's PanResponder) in a passive effect,
 * and `findByRole` resolves as soon as the node is in the DOM. On a loaded
 * machine (CI under coverage) the first mousedown could land before that
 * effect ran: no responder, so a drag was never recognised and the click that
 * follows opened the link. Those handlers are child effects of the bubble, so
 * they have run once the bubble's own view report has (same flush, children
 * first); waiting for that report is waiting for the wiring, as the "reports
 * one view per session" test already does for the report itself.
 */
async function findWiredBubble(): Promise<HTMLElement> {
  const bubble = await screen.findByRole("link", { name: "Songkran rewards" });
  await waitFor(() => expect(trackedCalls("floating_widget_viewed")).toHaveLength(1));
  return bubble;
}

describe("HomeV2FloatingWidget", () => {
  beforeEach(() => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_FLOATING_WIDGET", "1");
    globalThis.localStorage.clear();
    resetSessionEntrances();
    resetFloatingWidgetSessionForTests();
    state.widget = widget();
    state.reduced = false;
    state.openLink.mockClear();
    state.track.mockClear();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([48, 64, 80] as const)("renders every shape at %idp with a 44dp dismiss target", async (size) => {
    for (const shape of ["circle", "rounded-square", "artwork"] as const) {
      state.widget = widget({ appearance: { size, shape, corner: "bottom-right" } });
      const view = render(<HomeV2FloatingWidget bounds={BOUNDS} />);
      const open = await screen.findByTestId("home-v2-floating-widget-open");
      expect(getComputedStyle(open).width).toBe(`${size}px`);
      const plate = getComputedStyle(open.firstElementChild as HTMLElement);
      expect(plate.height).toBe(`${size}px`);
      expect(plate.borderRadius).toBe(`${shape === "circle" ? size / 2 : shape === "rounded-square" ? size / 4 : 0}px`);
      expect(screen.getByTestId("home-v2-floating-widget-image").getAttribute("data-fit")).toBe(shape === "artwork" ? "contain" : "cover");
      if (shape === "artwork") {
        expect(plate.backgroundColor).toBe("rgba(0, 0, 0, 0.00)");
        expect(plate.borderWidth).toBe("0px");
        expect(plate.boxShadow).toBe("none");
      }
      const close = getComputedStyle(screen.getByTestId("home-v2-floating-widget-dismiss"));
      expect(close.width).toBe("44px");
      expect(close.height).toBe("44px");
      view.unmount();
    }
  });

  it("moves an unsaved widget through all admin corners and reclamps when size or bounds change", async () => {
    state.reduced = true;
    const view = render(<HomeV2FloatingWidget bounds={BOUNDS} />);
    await screen.findByTestId("home-v2-floating-widget");
    for (const [corner, x, y] of [
      ["top-left", 0, 106], ["top-right", 266, 106], ["bottom-left", 0, 632], ["bottom-right", 266, 632],
    ] as const) {
      state.widget = widget({ appearance: { size: 80, shape: "artwork", corner } });
      view.rerender(<HomeV2FloatingWidget bounds={BOUNDS} />);
      await settle();
      view.rerender(<HomeV2FloatingWidget bounds={BOUNDS} />);
      expect(screen.getByTestId("home-v2-floating-widget").style.transform).toBe(`translateX(${x}px) translateY(${y}px)`);
    }
    const rotated = { width: 844, height: 390, top: 100, bottom: 160 };
    view.rerender(<HomeV2FloatingWidget bounds={rotated} />);
    await settle();
    view.rerender(<HomeV2FloatingWidget bounds={rotated} />);
    expect(screen.getByTestId("home-v2-floating-widget").style.transform).toBe("translateX(720px) translateY(128px)");
    expect(globalThis.localStorage.getItem(FLOATING_WIDGET_POSITION_STORAGE_KEY)).toBeNull();
  });

  it("keeps the saved position and dismissal when the same widget changes appearance", async () => {
    globalThis.localStorage.setItem(FLOATING_WIDGET_POSITION_STORAGE_KEY,
      JSON.stringify({ v: 1, widgetId: "songkran_2026", side: "left", y: 400 }));
    const view = render(<HomeV2FloatingWidget bounds={BOUNDS} />);
    await screen.findByTestId("home-v2-floating-widget");
    state.widget = widget({ appearance: { size: 80, shape: "rounded-square", corner: "top-right" } });
    view.rerender(<HomeV2FloatingWidget bounds={BOUNDS} />);
    await settle();
    view.rerender(<HomeV2FloatingWidget bounds={BOUNDS} />);
    expect(screen.getByTestId("home-v2-floating-widget").style.transform).toBe("translateX(0px) translateY(378px)");
    fireEvent.click(screen.getByTestId("home-v2-floating-widget-dismiss"));
    state.widget = widget({ appearance: { size: 48, shape: "artwork", corner: "bottom-right" } });
    view.rerender(<HomeV2FloatingWidget bounds={BOUNDS} />);
    await settle();
    expect(screen.queryByTestId("home-v2-floating-widget")).toBeNull();
  });

  it("renders nothing while the build flag is off (unset or not the literal 1)", async () => {
    for (const value of [undefined, "0", "true", " 1"]) {
      if (value === undefined) vi.unstubAllEnvs();
      else vi.stubEnv("EXPO_PUBLIC_ENABLE_FLOATING_WIDGET", value);
      const view = render(<HomeV2FloatingWidget bounds={BOUNDS} />);
      await settle();
      expect(screen.queryByTestId("home-v2-floating-widget")).toBeNull();
      view.unmount();
    }
    expect(state.track).not.toHaveBeenCalled();
  });

  it("shows the admin label as a link and reports one view per session", async () => {
    const view = render(<HomeV2FloatingWidget bounds={BOUNDS} />);
    expect(await screen.findByRole("link", { name: "Songkran rewards" })).toBeTruthy();
    // The view is reported from an effect after the first paint; under a
    // loaded full-suite run it can land a tick after the link appears.
    await waitFor(() =>
      expect(trackedCalls("floating_widget_viewed")).toEqual([{ widget_id: "songkran_2026" }]),
    );

    view.unmount();
    render(<HomeV2FloatingWidget bounds={BOUNDS} />);
    await screen.findByRole("link", { name: "Songkran rewards" });
    expect(trackedCalls("floating_widget_viewed")).toHaveLength(1);
  });

  it("a tap opens the closed in-app destination", async () => {
    render(<HomeV2FloatingWidget bounds={BOUNDS} />);
    fireEvent.click(await screen.findByRole("link", { name: "Songkran rewards" }));
    expect(state.openLink).toHaveBeenCalledWith("/quest");
    expect(trackedCalls("floating_widget_clicked")).toEqual([
      { widget_id: "songkran_2026", destination_kind: "app" },
    ]);
  });

  it("a tap opens an https link outside the app and keeps the URL out of analytics", async () => {
    const openURL = vi.spyOn(Linking, "openURL").mockResolvedValue(true);
    state.widget = widget({ link: { kind: "external", url: EXTERNAL_URL } });
    render(<HomeV2FloatingWidget bounds={BOUNDS} />);
    fireEvent.click(await screen.findByRole("link", { name: "Songkran rewards" }));
    expect(openURL).toHaveBeenCalledWith(EXTERNAL_URL);
    expect(state.openLink).not.toHaveBeenCalled();
    expect(trackedCalls("floating_widget_clicked")).toEqual([
      { widget_id: "songkran_2026", destination_kind: "external" },
    ]);
    expect(JSON.stringify(state.track.mock.calls)).not.toContain("gogocash.co/songkran");
  });

  it("an image that fails to load hides the widget instead of leaving an empty bubble", async () => {
    // Device review 2026-10-23: the image failed on Android and an empty white circle with
    // a × sat over Home, a control that looks broken and opens nothing recognisable.
    render(<HomeV2FloatingWidget bounds={BOUNDS} />);
    const image = await screen.findByTestId("home-v2-floating-widget-image");
    act(() => {
      fireEvent.error(image);
    });
    await waitFor(() => expect(screen.queryByTestId("home-v2-floating-widget")).toBeNull());
  });

  it("an invalid link hides the widget instead of opening anything", async () => {
    for (const link of [
      { kind: "app", destination: "withdraw" },
      { kind: "external", url: "http://gogocash.co/songkran" },
      { kind: "external", url: "javascript:alert(1)" },
    ] as const) {
      state.widget = widget({ link });
      const view = render(<HomeV2FloatingWidget bounds={BOUNDS} />);
      await settle();
      expect(screen.queryByTestId("home-v2-floating-widget")).toBeNull();
      view.unmount();
    }
    expect(state.track).not.toHaveBeenCalled();
  });

  it("× hides it until the next Bangkok day and reports the dismissal", async () => {
    const view = render(<HomeV2FloatingWidget bounds={BOUNDS} />);
    await screen.findByRole("link", { name: "Songkran rewards" });
    fireEvent.click(screen.getByRole("button", { name: "Hide until tomorrow" }));
    await settle();
    expect(screen.queryByTestId("home-v2-floating-widget")).toBeNull();
    expect(trackedCalls("floating_widget_dismissed")).toEqual([{ widget_id: "songkran_2026" }]);
    expect(
      JSON.parse(globalThis.localStorage.getItem(FLOATING_WIDGET_DISMISSAL_STORAGE_KEY) ?? ""),
    ).toEqual({ v: 1, widgetId: "songkran_2026", dayKey: bangkokDayKey(Date.now()) });

    // A cold start the same day still honours it (the store, not the latch).
    view.unmount();
    resetFloatingWidgetSessionForTests();
    render(<HomeV2FloatingWidget bounds={BOUNDS} />);
    await settle();
    expect(screen.queryByTestId("home-v2-floating-widget")).toBeNull();
  });

  it("the × hit box barely reaches into the bubble, so a tap on the artwork opens it", async () => {
    render(<HomeV2FloatingWidget bounds={BOUNDS} />);
    await screen.findByRole("link", { name: "Songkran rewards" });
    const px = (element: HTMLElement, key: "left" | "top" | "width" | "height" | "paddingLeft" | "paddingTop") =>
      Number.parseFloat(getComputedStyle(element)[key]);
    const bubble = screen.getByTestId("home-v2-floating-widget-open");
    const hit = screen.getByTestId("home-v2-floating-widget-dismiss");
    expect(px(hit, "width")).toBeGreaterThanOrEqual(44);
    expect(px(hit, "height")).toBeGreaterThanOrEqual(44);
    // At most 22dp into the bubble's corner square: about 9% of the 64dp disc
    // (it was 30dp, about 21%, which dismissed taps on the artwork).
    expect(px(hit, "left") + px(hit, "width") - px(bubble, "left")).toBeLessThanOrEqual(22);
    expect(px(hit, "top") + px(hit, "height") - px(bubble, "top")).toBeLessThanOrEqual(22);
    // The visible × still sits on the bubble's rim, wholly inside its hit box.
    const glyph = screen.getByTestId("home-v2-floating-widget-dismiss-glyph");
    const glyphLeft = px(hit, "left") + px(hit, "paddingLeft");
    const glyphTop = px(hit, "top") + px(hit, "paddingTop");
    expect(glyphLeft + px(glyph, "width") / 2 - px(bubble, "left")).toBe(8);
    expect(glyphTop + px(glyph, "height") / 2 - px(bubble, "top")).toBe(8);
    expect(glyphLeft + px(glyph, "width")).toBeLessThanOrEqual(px(hit, "left") + px(hit, "width"));
    expect(glyphTop + px(glyph, "height")).toBeLessThanOrEqual(px(hit, "top") + px(hit, "height"));
  });

  it("a dismissal from yesterday, or of another widget, does not hide today's widget", async () => {
    globalThis.localStorage.setItem(
      FLOATING_WIDGET_DISMISSAL_STORAGE_KEY,
      JSON.stringify({ v: 1, widgetId: "songkran_2026", dayKey: "2000-01-01" }),
    );
    const view = render(<HomeV2FloatingWidget bounds={BOUNDS} />);
    expect(await screen.findByRole("link", { name: "Songkran rewards" })).toBeTruthy();
    view.unmount();

    globalThis.localStorage.setItem(
      FLOATING_WIDGET_DISMISSAL_STORAGE_KEY,
      JSON.stringify({ v: 1, widgetId: "old_widget", dayKey: bangkokDayKey(Date.now()) }),
    );
    render(<HomeV2FloatingWidget bounds={BOUNDS} />);
    expect(await screen.findByRole("link", { name: "Songkran rewards" })).toBeTruthy();
  });

  it("plays the animated image only without Reduce Motion", async () => {
    const view = render(<HomeV2FloatingWidget bounds={BOUNDS} />);
    const animated = await screen.findByTestId("home-v2-floating-widget-image");
    expect(animated.getAttribute("src")).toBe(ANIMATED_URL);
    expect(animated.getAttribute("data-autoplay")).toBe("true");
    view.unmount();

    state.reduced = true;
    render(<HomeV2FloatingWidget bounds={BOUNDS} />);
    const still = await screen.findByTestId("home-v2-floating-widget-image");
    expect(still.getAttribute("src")).toBe(STATIC_URL);
    expect(still.getAttribute("data-autoplay")).toBe("false");
  });

  it("stays hidden while Home reports a keyboard, search overlay or sheet", async () => {
    const view = render(<HomeV2FloatingWidget bounds={BOUNDS} hidden />);
    await settle();
    expect(screen.queryByTestId("home-v2-floating-widget")).toBeNull();

    view.rerender(<HomeV2FloatingWidget bounds={BOUNDS} hidden={false} />);
    expect(await screen.findByRole("link", { name: "Songkran rewards" })).toBeTruthy();
  });

  it("renders nothing without an active widget or before the frame is measured", async () => {
    state.widget = null;
    const view = render(<HomeV2FloatingWidget bounds={BOUNDS} />);
    await settle();
    expect(screen.queryByTestId("home-v2-floating-widget")).toBeNull();
    view.unmount();

    state.widget = widget();
    render(<HomeV2FloatingWidget bounds={{ width: 0, height: 0, top: 0, bottom: 0 }} />);
    await settle();
    expect(screen.queryByTestId("home-v2-floating-widget")).toBeNull();
  });

  it("a drag past 6dp moves and snaps the bubble instead of opening it", async () => {
    render(<HomeV2FloatingWidget bounds={BOUNDS} />);
    const bubble = await findWiredBubble();

    // Touch-style drag (native, mobile web: no click follows a moved touch).
    // From the default corner (right edge, bottom-most), up and past the midline.
    pointer("mouseDown", bubble, 320, 650);
    pointer("mouseMove", bubble, 300, 600);
    pointer("mouseMove", bubble, 60, 400);
    pointer("mouseUp", bubble, 60, 400);
    await settle();
    expect(state.openLink).not.toHaveBeenCalled();
    expect(
      JSON.parse(globalThis.localStorage.getItem(FLOATING_WIDGET_POSITION_STORAGE_KEY) ?? ""),
    ).toEqual({ v: 1, widgetId: "songkran_2026", side: "left", y: 670 - 250 });

    // The next touch-down clears the drag: a still press opens.
    pointer("mouseDown", bubble, 48, 452);
    pointer("mouseUp", bubble, 48, 452);
    fireEvent.click(bubble, { clientX: 48, clientY: 452 });
    expect(state.openLink).toHaveBeenCalledTimes(1);
    expect(state.openLink).toHaveBeenCalledWith("/quest");

    // Mouse drag: desktop browsers click after mouseup on the same element;
    // react-native-web turns that click into onPress, which must not open.
    pointer("mouseDown", bubble, 48, 452);
    pointer("mouseMove", bubble, 120, 452);
    pointer("mouseMove", bubble, 300, 300);
    pointer("mouseUp", bubble, 300, 300);
    fireEvent.click(bubble, { clientX: 300, clientY: 300 });
    await settle();
    expect(state.openLink).toHaveBeenCalledTimes(1);
    expect(trackedCalls("floating_widget_clicked")).toHaveLength(1);
    expect(
      JSON.parse(globalThis.localStorage.getItem(FLOATING_WIDGET_POSITION_STORAGE_KEY) ?? "").side,
    ).toBe("right");
  });

  it("restores a remembered side and clamps it into the current frame", async () => {
    globalThis.localStorage.setItem(
      FLOATING_WIDGET_POSITION_STORAGE_KEY,
      JSON.stringify({ v: 1, widgetId: "songkran_2026", side: "left", y: 9000 }),
    );
    render(<HomeV2FloatingWidget bounds={BOUNDS} />);
    const frame = await screen.findByTestId("home-v2-floating-widget");
    // Frame translate = bubble corner − 22dp pad: x 22 − 22, y (844 − 110 − 64) − 22.
    const transform = frame.style.transform;
    expect(transform).toContain("translateX(0px)");
    expect(transform).toContain("translateY(648px)");
  });
});

describe("HomeV2FloatingWidget — stress", () => {
  beforeEach(() => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_FLOATING_WIDGET", "1");
    globalThis.localStorage.clear();
    resetSessionEntrances();
    resetFloatingWidgetSessionForTests();
    state.widget = widget();
    state.reduced = false;
    state.openLink.mockClear();
    state.track.mockClear();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const savedPosition = () =>
    JSON.parse(globalThis.localStorage.getItem(FLOATING_WIDGET_POSITION_STORAGE_KEY) ?? "null");
  /** The bubble's corner from the frame transform (the frame sits 22dp up-left of it). */
  const corner = () => {
    const transform = screen.getByTestId("home-v2-floating-widget").style.transform;
    const x = Number(/translateX\((-?[\d.]+)px\)/.exec(transform)?.[1]);
    const y = Number(/translateY\((-?[\d.]+)px\)/.exec(transform)?.[1]);
    return { x: x + 22, y: y + 22 };
  };

  it("a drag far past every edge keeps the bubble in the frame and snaps it to the nearest side", async () => {
    const view = render(<HomeV2FloatingWidget bounds={BOUNDS} />);
    const bubble = await findWiredBubble();

    pointer("mouseDown", bubble, 320, 650);
    pointer("mouseMove", bubble, 300, 600);
    pointer("mouseMove", bubble, -5_000, -5_000);
    pointer("mouseUp", bubble, -5_000, -5_000);
    await settle();
    // Left edge (22dp inset), top of the range (headerBottom + 22 = 128).
    expect(savedPosition()).toEqual({ v: 1, widgetId: "songkran_2026", side: "left", y: 128 });

    pointer("mouseDown", bubble, 40, 150);
    pointer("mouseMove", bubble, 60, 170);
    pointer("mouseMove", bubble, 50_000, 50_000);
    pointer("mouseUp", bubble, 50_000, 50_000);
    await settle();
    // Right edge, lowest top edge: 844 − 110 − 64 = 670.
    expect(savedPosition()).toEqual({ v: 1, widgetId: "songkran_2026", side: "right", y: 670 });
    expect(state.openLink).not.toHaveBeenCalled();

    // The harness's shared values do not persist across renders, so the
    // resting corner is read from a fresh mount of the saved drop.
    view.unmount();
    render(<HomeV2FloatingWidget bounds={BOUNDS} />);
    await screen.findByRole("link", { name: "Songkran rewards" });
    expect(corner()).toEqual({ x: 390 - 22 - 64, y: 670 });
  });

  it("movement within 6dp (straight or diagonal) is a tap; anything past it is a drag", async () => {
    render(<HomeV2FloatingWidget bounds={BOUNDS} />);
    const bubble = await findWiredBubble();
    // Separate, deliberate presses: two seconds apart, past the double-tap guard.
    let clock = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    const press = (dx: number, dy: number) => {
      clock += 2_000;
      pointer("mouseDown", bubble, 320, 650);
      pointer("mouseMove", bubble, 320 + dx, 650 + dy);
      pointer("mouseUp", bubble, 320 + dx, 650 + dy);
      fireEvent.click(bubble, { clientX: 320 + dx, clientY: 650 + dy });
    };
    press(6, 0);
    press(0, -6);
    press(4, 4); // 5.66dp
    expect(state.openLink).toHaveBeenCalledTimes(3);
    press(7, 0);
    press(5, 5); // 7.07dp
    await settle();
    expect(state.openLink).toHaveBeenCalledTimes(3);
    expect(trackedCalls("floating_widget_clicked")).toHaveLength(3);
  });

  it("a rotation re-places the remembered side inside the new frame, and rotating back restores its height", async () => {
    globalThis.localStorage.setItem(
      FLOATING_WIDGET_POSITION_STORAGE_KEY,
      JSON.stringify({ v: 1, widgetId: "songkran_2026", side: "left", y: 400 }),
    );
    // Landscape: 390 − 90 − 64 = 236 is the lowest the bubble may sit.
    const landscape: FloatingWidgetBounds = { width: 844, height: 390, top: 80, bottom: 90 };
    const view = render(<HomeV2FloatingWidget bounds={landscape} />);
    await screen.findByRole("link", { name: "Songkran rewards" });
    expect(corner()).toEqual({ x: 22, y: 236 });

    // A frame too short for the bubble hides it rather than overlapping the tab bar.
    view.rerender(<HomeV2FloatingWidget bounds={{ width: 844, height: 60, top: 0, bottom: 0 }} />);
    expect(screen.queryByTestId("home-v2-floating-widget")).toBeNull();

    // Back to portrait: the remembered height, not the landscape clamp.
    view.rerender(<HomeV2FloatingWidget bounds={BOUNDS} />);
    await screen.findByRole("link", { name: "Songkran rewards" });
    expect(corner()).toEqual({ x: 22, y: 400 });
    expect(savedPosition()).toEqual({ v: 1, widgetId: "songkran_2026", side: "left", y: 400 });
  });

  it("a triple tap on × reports one dismissal", async () => {
    render(<HomeV2FloatingWidget bounds={BOUNDS} />);
    await screen.findByRole("link", { name: "Songkran rewards" });
    const hide = screen.getByRole("button", { name: "Hide until tomorrow" });
    act(() => {
      fireEvent.click(hide);
      fireEvent.click(hide);
      fireEvent.click(hide);
    });
    await settle();
    expect(screen.queryByTestId("home-v2-floating-widget")).toBeNull();
    expect(trackedCalls("floating_widget_dismissed")).toHaveLength(1);
  });

  it("a double tap on the bubble opens its destination once", async () => {
    render(<HomeV2FloatingWidget bounds={BOUNDS} />);
    const bubble = await screen.findByRole("link", { name: "Songkran rewards" });
    act(() => {
      fireEvent.click(bubble);
      fireEvent.click(bubble);
    });
    expect(state.openLink).toHaveBeenCalledTimes(1);
    expect(trackedCalls("floating_widget_clicked")).toHaveLength(1);
  });
});
