import { act, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { Text } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";

const reducedMotionState = vi.hoisted(() => ({ enabled: false }));
vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: () => reducedMotionState.enabled,
}));

import { GuideCollapse, guideChevronAngle } from "@mobile/design/guide/GuideCollapse";
import { holdAnimationCallbacks } from "@mobile/test-support/reanimatedStub";

function box(open: boolean, lines: string[] = ["Coupon code"]) {
  return createElement(GuideCollapse, {
    children: lines.map((line) => createElement(Text, { key: line }, line)),
    open,
    testID: "box",
  });
}

afterEach(() => {
  reducedMotionState.enabled = false;
});

// Boxes open and close smoothly instead of popping (founder option B,
// 2026-10-23). The test stub settles animations at once; holdAnimationCallbacks
// keeps a close "running" so the content can be seen leaving.
describe("GuideCollapse", () => {
  it("closed > given the box is closed > then its content is not drawn", () => {
    render(box(false));
    expect(screen.queryByText("Coupon code")).toBeNull();
  });

  it("open > given the box opens > then its content is drawn", () => {
    const view = render(box(false));
    view.rerender(box(true));
    expect(screen.getByText("Coupon code")).toBeTruthy();
  });

  it("close > given the box closes > then the content stays while it folds away, then goes", () => {
    const view = render(box(true));
    const flush = holdAnimationCallbacks();
    view.rerender(box(false));
    expect(screen.getByText("Coupon code")).toBeTruthy();
    act(() => flush());
    expect(screen.queryByText("Coupon code")).toBeNull();
  });

  it("reduce motion > given the phone asks for less motion > then closing removes the content at once", () => {
    reducedMotionState.enabled = true;
    const view = render(box(true));
    view.rerender(box(false));
    expect(screen.queryByText("Coupon code")).toBeNull();
  });

  it("grow > given the content grows while open > then the box stays open with the new line shown", () => {
    const view = render(box(true));
    view.rerender(box(true, ["Coupon code", "This code has expired"]));
    expect(screen.getByText("Coupon code")).toBeTruthy();
    expect(screen.getByText("This code has expired")).toBeTruthy();
  });
});

describe("guideChevronAngle", () => {
  it("guideChevronAngle > given open or closed > then the arrow points up or down", () => {
    expect(guideChevronAngle(true)).toBe(180);
    expect(guideChevronAngle(false)).toBe(0);
  });
});
