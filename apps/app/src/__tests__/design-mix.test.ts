import { afterEach, describe, expect, it } from "vitest";

import { DESIGN_MIX_PIECES, isDesignMixOn, parseDesignMix } from "@mobile/design/designMix";

describe("parseDesignMix", () => {
  it("parseDesignMix > given 'all' > then every piece is on, except night mode until it is named", () => {
    expect([...parseDesignMix("all")].sort()).toEqual(DESIGN_MIX_PIECES.filter((piece) => piece !== "guideDark").sort());
    // Night mode waits until every guide area reads useGuide() (owner, 2026-10-18).
    expect(parseDesignMix("all").has("guideDark")).toBe(false);
    expect(parseDesignMix("all,guideDark").has("guideDark")).toBe(true);
    expect(parseDesignMix("all,guideDark").size).toBe(DESIGN_MIX_PIECES.length);
  });

  it("parseDesignMix > given a list > then only the listed known pieces are on", () => {
    const pieces = parseDesignMix(" shopPage , goLink,notAPiece ");
    expect([...pieces].sort()).toEqual(["goLink", "shopPage"]);
  });

  it("parseDesignMix > given nothing set > then no piece is on (fails closed)", () => {
    expect(parseDesignMix(undefined).size).toBe(0);
    expect(parseDesignMix("").size).toBe(0);
  });
});

describe("isDesignMixOn > release builds (owner, 2026-10-09)", () => {
  const original = process.env.EXPO_PUBLIC_DESIGN_MIX;
  const originalDev = (globalThis as { __DEV__?: boolean }).__DEV__;
  afterEach(() => {
    if (original === undefined) delete process.env.EXPO_PUBLIC_DESIGN_MIX;
    else process.env.EXPO_PUBLIC_DESIGN_MIX = original;
    (globalThis as { __DEV__?: boolean }).__DEV__ = originalDev;
  });

  it("isDesignMixOn > given a release build with the lane value set > then the listed pieces are on", () => {
    (globalThis as { __DEV__?: boolean }).__DEV__ = false;
    process.env.EXPO_PUBLIC_DESIGN_MIX = "all";
    expect(isDesignMixOn("guideHome")).toBe(true);
  });

  it("isDesignMixOn > given a release build with the lane value unset > then members see main's design", () => {
    (globalThis as { __DEV__?: boolean }).__DEV__ = false;
    delete process.env.EXPO_PUBLIC_DESIGN_MIX;
    expect(isDesignMixOn("guideHome")).toBe(false);
    process.env.EXPO_PUBLIC_DESIGN_MIX = "";
    expect(isDesignMixOn("guideHome")).toBe(false);
  });
});
