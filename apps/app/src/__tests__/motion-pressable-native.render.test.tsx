import { act, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { Text } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";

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

afterEach(() => {
  vi.useRealTimers();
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

  it("press > given a press that is let go without a tap > then press-in and press-out fire but press does not", () => {
    vi.useFakeTimers();
    const { button, handlers } = renderPressable();
    pressIn(button);
    act(() => pointer("mouseUp", button));
    expect(handlers.onPressIn).toHaveBeenCalledTimes(1);
    expect(handlers.onPressOut).toHaveBeenCalledTimes(1);
    expect(handlers.onPress).not.toHaveBeenCalled();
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
