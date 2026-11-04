import { act, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { Text } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";

const reducedMotionState = vi.hoisted(() => ({ enabled: false }));
vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: () => reducedMotionState.enabled,
}));

import { NativeMotionPressable } from "@mobile/components/MotionPressable";

/** A mouse event react-native-web's responder system tracks (happy-dom leaves pageX/pageY at 0). */
function pointer(type: "mouseDown" | "mouseUp", element: Element) {
  const event = createEvent[type](element, { button: 0, buttons: type === "mouseUp" ? 0 : 1, clientX: 10, clientY: 10 });
  Object.defineProperty(event, "pageX", { value: 10 });
  Object.defineProperty(event, "pageY", { value: 10 });
  fireEvent(element, event);
}

/** Press in and hold: react-native-web holds onPressIn back 50 ms (its default press delay). */
function pressIn(element: Element) {
  act(() => pointer("mouseDown", element));
  act(() => {
    vi.advanceTimersByTime(60);
  });
}

function renderPressable(props: Partial<Parameters<typeof NativeMotionPressable>[0]> = {}) {
  const handlers = { onPress: vi.fn(), onPressIn: vi.fn(), onPressOut: vi.fn() };
  render(
    createElement(
      NativeMotionPressable,
      {
        accessibilityRole: "button",
        pressedTint: "#123456",
        style: ({ pressed }: { pressed: boolean }) => ({ borderRadius: 12, opacity: pressed ? 0.5 : 1 }),
        testID: "p",
        ...handlers,
        ...props,
      },
      createElement(Text, {}, "Next"),
    ),
  );
  return { button: screen.getByTestId("p"), handlers };
}

/** The scale the control is drawn at (the test stub settles animations at once). */
function drawnScale(element: Element): string {
  return getComputedStyle(element).transform;
}

afterEach(() => {
  vi.useRealTimers();
  reducedMotionState.enabled = false;
});

describe("NativeMotionPressable (the phone press, founder option B, 2026-10-23)", () => {
  it("press > given a full tap > then press-in, press-out and press each fire once", () => {
    vi.useFakeTimers();
    const { button, handlers } = renderPressable();
    pressIn(button);
    act(() => pointer("mouseUp", button));
    act(() => fireEvent.click(button));
    expect(handlers.onPressIn).toHaveBeenCalledTimes(1);
    expect(handlers.onPressOut).toHaveBeenCalledTimes(1);
    expect(handlers.onPress).toHaveBeenCalledTimes(1);
  });

  // Review Focus 3: the press is taken away before a tap (the finger slides
  // off, or a scroll takes over). react-native-web terminates the responder
  // when a container of the control scrolls, as a phone's scroll view does.
  // The control springs back, the caller hears press-in and press-out, and
  // press never fires.
  it("press > given a scroll takes the press away before a tap > then it springs back, press-in and press-out fire, press does not", () => {
    vi.useFakeTimers();
    const { button, handlers } = renderPressable();
    pressIn(button);
    expect(drawnScale(button)).toContain("scale(0.97)");
    act(() => {
      fireEvent.scroll(button.parentElement as HTMLElement);
    });
    expect(handlers.onPressIn).toHaveBeenCalledTimes(1);
    expect(handlers.onPressOut).toHaveBeenCalledTimes(1);
    expect(handlers.onPress).not.toHaveBeenCalled();
    expect(drawnScale(button)).toContain("scale(1)");
  });

  it("scale > given the finger is down > then the control is drawn at the press scale, and back at 1 once let go", () => {
    vi.useFakeTimers();
    const { button } = renderPressable();
    expect(drawnScale(button)).toContain("scale(1)");
    pressIn(button);
    expect(drawnScale(button)).toContain("scale(0.97)");
    act(() => pointer("mouseUp", button));
    expect(drawnScale(button)).toContain("scale(1)");
  });

  it("reduce motion > given the phone asks for less motion > then a press does not shrink the control", () => {
    reducedMotionState.enabled = true;
    vi.useFakeTimers();
    const { button } = renderPressable();
    pressIn(button);
    expect(drawnScale(button)).toContain("scale(1)");
  });

  it("style > given the finger is down > then the caller's style function sees pressed", () => {
    vi.useFakeTimers();
    const { button } = renderPressable();
    expect(getComputedStyle(button).opacity).toBe("1");
    pressIn(button);
    expect(getComputedStyle(button).opacity).toBe("0.5");
    act(() => pointer("mouseUp", button));
    expect(getComputedStyle(button).opacity).toBe("1");
  });

  it("tint > given a pressed tint > then a layer with the resolved corner radius sits under the content and takes no touches", () => {
    const { button } = renderPressable();
    const tint = screen.getByTestId("press-tint:p");
    expect(button.contains(tint)).toBe(true);
    expect(button.firstElementChild).toBe(tint);
    const style = getComputedStyle(tint);
    expect(style.borderTopLeftRadius || style.borderRadius).toBe("12px");
    expect(style.pointerEvents).toBe("none");
  });

  it("tint > given no pressed tint > then no layer is drawn", () => {
    renderPressable({ pressedTint: undefined });
    expect(screen.queryByTestId("press-tint:p")).toBeNull();
  });

  it("disabled > given a disabled control > then no handler fires", () => {
    vi.useFakeTimers();
    const { button, handlers } = renderPressable({ disabled: true });
    pressIn(button);
    act(() => pointer("mouseUp", button));
    act(() => fireEvent.click(button));
    expect(handlers.onPressIn).not.toHaveBeenCalled();
    expect(handlers.onPressOut).not.toHaveBeenCalled();
    expect(handlers.onPress).not.toHaveBeenCalled();
  });
});
