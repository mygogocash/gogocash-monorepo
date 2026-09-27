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
vi.mock("@mobile/screens/home/floatingWidget/useFloatingWidget", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@mobile/screens/home/floatingWidget/useFloatingWidget")
  >()),
  useFloatingWidget: (enabled: boolean) => (enabled ? state.widget : null),
}));
// Exposes what expo-image was asked to show: the source and the autoplay flag.
vi.mock("expo-image", () => ({
  Image: (props: { source: { uri: string }; autoplay?: boolean; testID?: string }) =>
    createElement("img", {
      "data-autoplay": String(props.autoplay),
      "data-testid": props.testID,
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
    const bubble = await screen.findByRole("link", { name: "Songkran rewards" });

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
    // Frame translate = bubble corner − 22dp pad: x 16 − 22, y (844 − 110 − 64) − 22.
    const transform = frame.style.transform;
    expect(transform).toContain("translateX(-6px)");
    expect(transform).toContain("translateY(648px)");
  });
});
