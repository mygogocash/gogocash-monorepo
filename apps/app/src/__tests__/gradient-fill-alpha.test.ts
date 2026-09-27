import { describe, expect, it } from "vitest";

import { toSvgStop } from "@mobile/components/gradientStop";

/*
 * Android's react-native-svg ignores the alpha inside an rgba() stopColor: the
 * v2 bottom-bar glow, meant to fade from 12% brand green to nothing, painted a
 * solid 26dp block on the Seeker. Alpha must travel as stopOpacity.
 */
describe("gradient stop alpha", () => {
  it("given an rgba stop > then the colour is opaque and the alpha rides on stopOpacity", () => {
    expect(toSvgStop("rgba(0, 204, 153, 0.12)")).toEqual({
      stopColor: "rgb(0, 204, 153)",
      stopOpacity: 0.12,
    });
    expect(toSvgStop("rgba(255,255,255,0)")).toEqual({
      stopColor: "rgb(255, 255, 255)",
      stopOpacity: 0,
    });
  });

  it("given an opaque colour > then it passes through at full opacity", () => {
    expect(toSvgStop("#00CC99")).toEqual({ stopColor: "#00CC99", stopOpacity: 1 });
    expect(toSvgStop("rgb(1, 2, 3)")).toEqual({ stopColor: "rgb(1, 2, 3)", stopOpacity: 1 });
  });

  it("given an out-of-range alpha > then it is clamped", () => {
    expect(toSvgStop("rgba(0, 0, 0, 1.4)").stopOpacity).toBe(1);
  });
});
