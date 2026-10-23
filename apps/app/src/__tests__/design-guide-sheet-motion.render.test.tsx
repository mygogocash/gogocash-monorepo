import { act, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const reducedMotionState = vi.hoisted(() => ({ enabled: false }));
vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: () => reducedMotionState.enabled,
}));

import { GuideSheet } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { holdAnimationCallbacks } from "@mobile/test-support/reanimatedStub";

function sheet(visible: boolean, handlers: { onClose: () => void; onDismissed: () => void }) {
  return createElement(GuideSheet, {
    children: createElement(GText, { size: 14 }, "body"),
    onClose: handlers.onClose,
    onDismissed: handlers.onDismissed,
    title: "Check",
    visible,
  });
}

function setup() {
  const handlers = { onClose: vi.fn(), onDismissed: vi.fn() };
  const view = render(sheet(true, handlers));
  return { ...view, handlers, show: (visible: boolean) => view.rerender(sheet(visible, handlers)) };
}

afterEach(() => {
  reducedMotionState.enabled = false;
});

// Sheets slide up and down instead of fading as a whole (founder option B,
// 2026-10-23). The test stub settles animations at once; holdAnimationCallbacks
// keeps an exit "running" so the steps in between can be seen.
describe("GuideSheet motion", () => {
  it("open > given visible > then the panel is shown", () => {
    setup();
    expect(screen.getByTestId("guide-sheet-panel")).toBeTruthy();
  });

  it("close > given visible turns false > then the panel stays while it slides out, then goes and reports the dismissal once", () => {
    const { handlers, show } = setup();
    const flush = holdAnimationCallbacks();
    show(false);
    expect(screen.getByTestId("guide-sheet-panel")).toBeTruthy();
    expect(handlers.onDismissed).not.toHaveBeenCalled();
    act(() => flush());
    expect(screen.queryByTestId("guide-sheet-panel")).toBeNull();
    expect(handlers.onDismissed).toHaveBeenCalledTimes(1);
  });

  // Review (2026-10-23): a sheet sliding out stays on screen for its exit, and
  // a "Confirm and withdraw" tapped then would act on a sheet the member left.
  it("close > given the sheet is sliding out > then nothing on it takes a tap, and it takes taps again when reopened", () => {
    const { show } = setup();
    const root = () => screen.getByTestId("guide-sheet-panel").parentElement as HTMLElement;
    expect(getComputedStyle(root()).pointerEvents).not.toBe("none");
    const flush = holdAnimationCallbacks();
    show(false);
    expect(getComputedStyle(root()).pointerEvents).toBe("none");
    show(true);
    expect(getComputedStyle(root()).pointerEvents).not.toBe("none");
    act(() => flush());
  });

  // Review (2026-10-23): the first exit's completion can land after the sheet
  // was reopened and closed again; only the latest exit may end the sheet.
  it("close, reopen, close > given both exits finish > then the dismissal is reported once", () => {
    const { handlers, show } = setup();
    const flush = holdAnimationCallbacks();
    show(false);
    show(true);
    show(false);
    act(() => flush());
    expect(screen.queryByTestId("guide-sheet-panel")).toBeNull();
    expect(handlers.onDismissed).toHaveBeenCalledTimes(1);
  });

  it("reopen > given it is reopened while still sliding out > then it stays open and nothing reports a dismissal", () => {
    const { handlers, show } = setup();
    const flush = holdAnimationCallbacks();
    show(false);
    show(true);
    act(() => flush());
    expect(screen.getByTestId("guide-sheet-panel")).toBeTruthy();
    expect(handlers.onDismissed).not.toHaveBeenCalled();
  });

  it("leave > given the screen goes away mid-exit > then nothing errors and no late dismissal fires", () => {
    const { handlers, show, unmount } = setup();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const flush = holdAnimationCallbacks();
    show(false);
    unmount();
    act(() => flush());
    expect(errors).not.toHaveBeenCalled();
    expect(handlers.onDismissed).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it("reduce motion > given the phone asks for less motion > then closing removes the panel at once", () => {
    reducedMotionState.enabled = true;
    const { handlers, show } = setup();
    show(false);
    expect(screen.queryByTestId("guide-sheet-panel")).toBeNull();
    expect(handlers.onDismissed).toHaveBeenCalledTimes(1);
  });

  it("back > given the system back (Escape on web) > then it asks the screen to close it", async () => {
    const { handlers } = setup();
    await act(async () => {
      // react-native-web's Modal listens for Escape on keyup.
      document.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "Escape" }));
    });
    expect(handlers.onClose).toHaveBeenCalledTimes(1);
  });

  it("dim > given a tap on the dim area > then it asks the screen to close it", () => {
    const { handlers } = setup();
    fireEvent.click(screen.getByTestId("guide-sheet-dim"));
    expect(handlers.onClose).toHaveBeenCalledTimes(1);
  });
});
