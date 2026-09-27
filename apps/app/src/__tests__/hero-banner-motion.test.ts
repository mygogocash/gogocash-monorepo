import { Animated } from "react-native";
import { describe, expect, it } from "vitest";
import { createHeroDotOffset } from "@mobile/screens/home/heroBannerMotion";

// react-native-web exposes this value reader for checking the composed graph;
// native animation nodes are intentionally opaque in the public TS surface.
const readOffset = (node: unknown) =>
  (node as { __getValue(): number }).__getValue();

describe("looped hero dot animation", () => {
  it("follows the scroll value directly across real slides and both cloned seams", () => {
    const scroll = new Animated.Value(0);
    const dots = createHeroDotOffset(scroll, 300, 3);
    for (const [offset, expected] of [
      [0, 600],
      [300, 0],
      [450, 150],
      [600, 300],
      [900, 600],
      [1200, 0],
    ]) {
      scroll.setValue(offset);
      expect(readOffset(dots)).toBe(expected);
    }
  });
  it.each([
    [0, 3],
    [300, 0],
    [300, 1],
  ])(
    "holds the first dot without a layout or a second slide (%s, %s)",
    (width, count) => {
      const scroll = new Animated.Value(750);
      expect(readOffset(createHeroDotOffset(scroll, width, count))).toBe(0);
    },
  );
});
