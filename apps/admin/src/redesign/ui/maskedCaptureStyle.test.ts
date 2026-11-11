/**
 * How the masked screenshot reads a box's computed style (#5710 E4). Each rule
 * is judged on a plain stand-in for `CSSStyleDeclaration`: the walk over the
 * page (`maskedCaptureSnapshot.test.ts`) relies on these answers and does not
 * test them again.
 */
import { describe, expect, it } from "vitest";

import {
  FALLBACK_INK,
  alphaOf,
  borderSide,
  clipsContent,
  fontOf,
  layerOf,
  numberOr,
  px,
  radiiOf,
  shadowsOf,
} from "./maskedCaptureStyle";

/** A computed style with only `values` set, read both ways a browser allows. */
function css(values: Record<string, string>): CSSStyleDeclaration {
  return {
    ...values,
    getPropertyValue: (name: string) => values[name] ?? "",
  } as unknown as CSSStyleDeclaration;
}

const BOX = { x: 0, y: 0, w: 100, h: 40 };

describe("numbers", () => {
  it("reads pixels, and anything else as 0 or the fallback", () => {
    expect(px("12.5px")).toBe(12.5);
    expect(px("")).toBe(0);
    expect(px(undefined)).toBe(0);
    expect(px("auto")).toBe(0);
    expect(numberOr("0.4", 1)).toBe(0.4);
    expect(numberOr("", 1)).toBe(1);
  });
});

describe("alphaOf", () => {
  it("is 0 for a colour that paints nothing, and the colour's own alpha otherwise", () => {
    expect(alphaOf("")).toBe(0);
    expect(alphaOf(undefined)).toBe(0);
    expect(alphaOf("transparent")).toBe(0);
    expect(alphaOf("rgb(10, 20, 30)")).toBe(1);
    expect(alphaOf("rgba(10, 20, 30, 0.5)")).toBe(0.5);
    expect(alphaOf("rgba(10, 20, 30, 0)")).toBe(0);
    expect(alphaOf("rgb(10 20 30 / 40%)")).toBe(0.4);
    expect(alphaOf("color(srgb 0.1 0.2 0.3 / 0.25)")).toBe(0.25);
    expect(alphaOf("#ff0000")).toBe(1);
  });
});

describe("radiiOf", () => {
  it("reads each corner in pixels or as a share of the shorter side", () => {
    const style = css({
      borderTopLeftRadius: "4px",
      borderTopRightRadius: "10%",
      borderBottomRightRadius: "0px",
      borderBottomLeftRadius: "6px 2px",
    });
    expect(radiiOf(style, BOX)).toEqual([4, 4, 0, 6]);
  });

  it("scales every corner down together when two would overlap, as CSS does", () => {
    const style = css({
      borderTopLeftRadius: "9999px",
      borderTopRightRadius: "9999px",
      borderBottomRightRadius: "9999px",
      borderBottomLeftRadius: "9999px",
    });
    const [tl, tr, br, bl] = radiiOf(style, BOX);
    // A pill: each corner is half the height.
    expect(tl).toBeCloseTo(20);
    expect(tr).toBeCloseTo(20);
    expect(br).toBeCloseTo(20);
    expect(bl).toBeCloseTo(20);
  });
});

describe("shadowsOf", () => {
  it("reads outer shadows, skips an inset one, and keeps a colour with commas whole", () => {
    const shadows = shadowsOf(
      css({
        boxShadow:
          "rgba(0, 0, 0, 0.1) 0px 1px 2px 0px, inset 0px 0px 0px 1px red, 2px 3px 4px rgb(1, 2, 3)",
      }),
    );
    expect(shadows).toEqual([
      { x: 0, y: 1, blur: 2, spread: 0, color: "rgba(0, 0, 0, 0.1)" },
      { x: 2, y: 3, blur: 4, spread: 0, color: "rgb(1, 2, 3)" },
    ]);
  });

  it("draws none for none, at most three, and a fallback colour when none is given", () => {
    expect(shadowsOf(css({ boxShadow: "none" }))).toEqual([]);
    expect(shadowsOf(css({}))).toEqual([]);
    const many = shadowsOf(
      css({ boxShadow: "1px 1px red, 2px 2px red, 3px 3px red, 4px 4px red" }),
    );
    expect(many).toHaveLength(3);
    const [plain] = shadowsOf(css({ boxShadow: "0px 2px 8px" }));
    expect(plain.color).toMatch(/^rgba\(/);
  });
});

describe("borderSide", () => {
  it("reads a side's width, colour and style, and no width for none or hidden", () => {
    expect(
      borderSide(
        css({
          "border-top-width": "2px",
          "border-top-style": "dashed",
          "border-top-color": "rgb(1, 2, 3)",
        }),
        "Top",
      ),
    ).toEqual({ width: 2, color: "rgb(1, 2, 3)", style: "dashed" });
    expect(
      borderSide(
        css({ "border-left-width": "3px", "border-left-style": "none" }),
        "Left",
      ).width,
    ).toBe(0);
    expect(
      borderSide(
        css({ "border-left-width": "3px", "border-left-style": "hidden" }),
        "Left",
      ).width,
    ).toBe(0);
  });

  it("falls back to the camel-case property, a solid line and the ink colour", () => {
    expect(
      borderSide(
        css({ borderRightWidth: "1px", borderRightStyle: "groove" }),
        "Right",
      ),
    ).toEqual({ width: 1, color: FALLBACK_INK, style: "solid" });
  });
});

describe("fontOf", () => {
  it("builds the canvas font from the longhands, with defaults for what is empty", () => {
    expect(
      fontOf(
        css({
          fontStyle: "italic",
          fontWeight: "600",
          fontSize: "14px",
          fontFamily: "Inter, sans-serif",
        }),
      ),
    ).toBe("italic 600 14px Inter, sans-serif");
    expect(fontOf(css({ fontStyle: "normal" }))).toBe("normal 16px sans-serif");
  });
});

describe("layerOf", () => {
  it("puts a box in its own layer when it is positioned, faded or transformed", () => {
    expect(layerOf(css({ position: "static" }), false)).toEqual({
      positioned: false,
      z: 0,
    });
    expect(layerOf(css({ position: "relative", zIndex: "3" }), false)).toEqual({
      positioned: true,
      z: 3,
    });
    expect(layerOf(css({ opacity: "0.5" }), false).positioned).toBe(true);
    expect(
      layerOf(css({ transform: "matrix(1, 0, 0, 1, 4, 0)" }), false),
    ).toEqual({
      positioned: true,
      z: 0,
    });
    expect(layerOf(css({ transform: "none" }), false).positioned).toBe(false);
  });

  it("honours a z-index on a static box only inside a flex or grid parent", () => {
    expect(layerOf(css({ zIndex: "-1" }), false)).toEqual({
      positioned: false,
      z: 0,
    });
    expect(layerOf(css({ zIndex: "-1" }), true)).toEqual({
      positioned: true,
      z: -1,
    });
  });
});

describe("clipsContent", () => {
  it("clips for hidden, clip, auto and scroll on either axis, and not for visible", () => {
    for (const value of ["hidden", "clip", "auto", "scroll"]) {
      expect(clipsContent(css({ overflowX: value }))).toBe(true);
      expect(clipsContent(css({ overflowY: value }))).toBe(true);
    }
    expect(clipsContent(css({ overflow: "visible" }))).toBe(false);
    expect(clipsContent(css({}))).toBe(false);
  });
});
