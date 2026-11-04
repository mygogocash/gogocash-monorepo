import { render, screen } from "@testing-library/react";
import { createElement } from "react";
import { describe, expect, it } from "vitest";

import { GuideSwitch } from "@mobile/design/guide/GuideControls";

// A switch's knob slides and its green fades in, instead of jumping (founder
// option B, 2026-10-23). The test stub shows each state's end.
describe("GuideSwitch", () => {
  it("on > given it is on > then the knob sits right and the green shows", () => {
    render(createElement(GuideSwitch, { on: true, testID: "sw" }));
    expect(getComputedStyle(screen.getByTestId("sw-knob")).transform).toContain("translateX(20px)");
    expect(getComputedStyle(screen.getByTestId("sw-on")).opacity).toBe("1");
  });

  it("off > given it is off > then the knob sits left and the green is hidden", () => {
    render(createElement(GuideSwitch, { on: false, testID: "sw" }));
    expect(getComputedStyle(screen.getByTestId("sw-knob")).transform).toContain("translateX(0px)");
    expect(getComputedStyle(screen.getByTestId("sw-on")).opacity).toBe("0");
  });
});
