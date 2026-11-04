import { afterEach, describe, expect, it, vi } from "vitest";

import { DESIGN_MIX_PIECES, isDesignMixOn, parseDesignMix } from "@mobile/design/designMix";

const ALL_PIECES = [...DESIGN_MIX_PIECES].sort();

describe("parseDesignMix", () => {
  it("parseDesignMix > given 'all' > then every piece is on, night mode included", () => {
    expect([...parseDesignMix("all")].sort()).toEqual(ALL_PIECES);
    expect(parseDesignMix("all").has("guideDark")).toBe(true);
  });

  it("parseDesignMix > given a list > then only the listed known pieces are on", () => {
    const pieces = parseDesignMix(" shopPage , goLink,notAPiece ");
    expect([...pieces].sort()).toEqual(["goLink", "shopPage"]);
  });

  // Owner, 2026-10-23: the new design is the default for every build and update.
  it("parseDesignMix > given nothing set > then every piece is on (the new design is the default)", () => {
    expect([...parseDesignMix(undefined)].sort()).toEqual(ALL_PIECES);
    expect([...parseDesignMix("")].sort()).toEqual(ALL_PIECES);
    expect([...parseDesignMix("  ")].sort()).toEqual(ALL_PIECES);
  });

  it("parseDesignMix > given 'none' > then no piece is on (the old design, opted into on purpose)", () => {
    expect(parseDesignMix("none").size).toBe(0);
    expect(parseDesignMix(" none ").size).toBe(0);
  });

  it("parseDesignMix > given 'none' next to pieces > then 'none' wins", () => {
    expect(parseDesignMix("none,shopPage").size).toBe(0);
    expect(parseDesignMix("all,none").size).toBe(0);
  });
});

describe("isDesignMixOn > release builds (owner, 2026-10-23)", () => {
  const original = process.env.EXPO_PUBLIC_DESIGN_MIX;
  const originalDev = (globalThis as { __DEV__?: boolean }).__DEV__;
  afterEach(() => {
    if (original === undefined) delete process.env.EXPO_PUBLIC_DESIGN_MIX;
    else process.env.EXPO_PUBLIC_DESIGN_MIX = original;
    (globalThis as { __DEV__?: boolean }).__DEV__ = originalDev;
  });

  it("isDesignMixOn > given a release build with the lane value set > then the listed pieces are on", () => {
    (globalThis as { __DEV__?: boolean }).__DEV__ = false;
    process.env.EXPO_PUBLIC_DESIGN_MIX = "shopPage";
    expect(isDesignMixOn("shopPage")).toBe(true);
    expect(isDesignMixOn("guideHome")).toBe(false);
  });

  it("isDesignMixOn > given a release build with the lane value unset > then members see the new design", () => {
    (globalThis as { __DEV__?: boolean }).__DEV__ = false;
    delete process.env.EXPO_PUBLIC_DESIGN_MIX;
    expect(isDesignMixOn("guideHome")).toBe(true);
    process.env.EXPO_PUBLIC_DESIGN_MIX = "";
    expect(isDesignMixOn("guideHome")).toBe(true);
  });

  it("isDesignMixOn > given a release build with the lane value 'none' > then members see the old design", () => {
    (globalThis as { __DEV__?: boolean }).__DEV__ = false;
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    expect(isDesignMixOn("guideHome")).toBe(false);
  });

  // The text-rules gate caches per env value. Its first read in an unset build
  // must not be mistaken for "already read, off".
  it("isDesignMixTextRulesOn > given a fresh start with the lane value unset > then the text rules are on", async () => {
    delete process.env.EXPO_PUBLIC_DESIGN_MIX;
    vi.resetModules();
    const { isDesignMixTextRulesOn } = await import("@mobile/design/designMixType");
    expect(isDesignMixTextRulesOn()).toBe(true);
  });

  it("isDesignMixTextRulesOn > given a fresh start with the lane value 'none' > then the text rules are off", async () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    vi.resetModules();
    const { isDesignMixTextRulesOn } = await import("@mobile/design/designMixType");
    expect(isDesignMixTextRulesOn()).toBe(false);
  });
});
