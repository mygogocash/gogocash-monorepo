import { render, screen } from "@testing-library/react";
import { createElement } from "react";
import { describe, expect, it } from "vitest";

import { GuideSelectedFill } from "@mobile/design/guide/GuideMotion";

// A selected chip, tab or row fades its fill in instead of snapping (founder
// option B, 2026-10-23). Tests see the end state: the stub settles at once.
describe("GuideSelectedFill", () => {
  it("selected > given the option is chosen > then its fill shows at full strength with the element's corners", () => {
    render(createElement(GuideSelectedFill, { color: "#e8f8f1", radius: 18, selected: true, testID: "fill" }));
    const style = getComputedStyle(screen.getByTestId("fill"));
    expect(style.opacity).toBe("1");
    // react-native-web writes colours as rgba(…, 1.00).
    expect(style.backgroundColor).toMatch(/^rgba?\(232, 248, 241(, 1(\.0+)?)?\)$/);
    expect(style.borderTopLeftRadius || style.borderRadius).toBe("18px");
    expect(style.pointerEvents).toBe("none");
  });

  it("selected > given the option is not chosen > then its fill is hidden", () => {
    render(createElement(GuideSelectedFill, { color: "#e8f8f1", radius: 18, selected: false, testID: "fill" }));
    expect(getComputedStyle(screen.getByTestId("fill")).opacity).toBe("0");
  });

  it("outset > given a chip with its own 1 point edge > then the fill reaches over that edge, so the chosen chip shows one edge", () => {
    render(createElement(GuideSelectedFill, { borderColor: "#2fbf86", color: "#e8f8f1", outset: 1, radius: 18, selected: true, testID: "fill" }));
    const style = getComputedStyle(screen.getByTestId("fill"));
    expect(style.top).toBe("-1px");
    expect(style.left).toBe("-1px");
    expect(style.right).toBe("-1px");
    expect(style.bottom).toBe("-1px");
  });

  it("edge width > given a tile whose chosen edge is 2 points > then the fill draws it 2 points wide", () => {
    render(createElement(GuideSelectedFill, { borderColor: "#2fbf86", color: "#e8f8f1", edgeWidth: 2, outset: 1, radius: 16, selected: true, testID: "fill" }));
    const style = getComputedStyle(screen.getByTestId("fill"));
    expect(style.borderTopWidth || style.borderWidth).toBe("2px");
  });

  it("style > given a raised pill's shadow > then the shadow fades in with the fill", () => {
    render(createElement(GuideSelectedFill, { color: "#ffffff", radius: 18, selected: true, style: { boxShadow: "0px 1px 3px rgba(16, 24, 20, 0.12)" }, testID: "fill" }));
    expect(getComputedStyle(screen.getByTestId("fill")).boxShadow).toContain("0px 1px 3px");
  });

  it("border > given a selected border colour > then the fill draws a 1 point edge in it", () => {
    render(createElement(GuideSelectedFill, { borderColor: "#2fbf86", color: "#e8f8f1", radius: 18, selected: true, testID: "fill" }));
    const style = getComputedStyle(screen.getByTestId("fill"));
    expect(style.borderTopWidth || style.borderWidth).toBe("1px");
  });
});
