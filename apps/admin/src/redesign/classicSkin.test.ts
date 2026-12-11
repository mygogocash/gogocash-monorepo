import { afterEach, describe, expect, it, vi } from "vitest";

import { classicSkinScope, isClassicSkinOn } from "./classicSkin";

/**
 * The classic skin is one design-mix piece, `classic-skin`, and it only ever
 * dresses classic pages inside the frame. Production runs
 * "frame,auth,errors,account,admin-users", so it must stay off there until the
 * owner adds the piece; preview runs "all".
 */
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("classic skin > the gate", () => {
  it.each([
    ["", false],
    ["frame,auth,errors,account,admin-users", false],
    ["classic-skin", false],
    ["frame,classic-skin", true],
    [" Frame , CLASSIC-SKIN ", true],
    ["all", true],
    ["frame,classic-skin,none", false],
  ])("given the mix %j > then the skin is on: %s", (mix, on) => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);

    expect(isClassicSkinOn()).toBe(on);
    expect(classicSkinScope()).toEqual(on ? { "data-classic-skin": "" } : {});
  });
});
