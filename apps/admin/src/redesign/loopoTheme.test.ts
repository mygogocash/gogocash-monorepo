import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { isLoopoThemeOn, loopoThemeAttrs } from "./loopoTheme";

/**
 * The Loopo look is one design-mix piece, `loopo`, and it only ever dresses
 * the frame. Production runs "frame,auth,errors,account,admin-users", so it
 * stays off there until the owner adds the piece; preview runs "all".
 */
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Loopo look > the gate", () => {
  it.each([
    ["", false],
    ["frame,auth,errors,account,admin-users", false],
    ["loopo", false],
    ["frame,loopo", true],
    [" Frame , LOOPO ", true],
    ["all", true],
    ["frame,loopo,none", false],
  ])("given the mix %j > then the look is on: %s", (mix, on) => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);

    expect(isLoopoThemeOn()).toBe(on);
    expect(loopoThemeAttrs()).toEqual(on ? { "data-ggc-theme": "loopo" } : {});
  });
});

/**
 * globals.css: every ggc value the look swaps reads a `--loopo-*` value that
 * both modes define, so dark never falls back to a light value or to nothing,
 * and the swap never writes a literal (the design-token audit skips only the
 * `:root` and `.dark` token blocks).
 */
describe("Loopo look > the token swap in globals.css", () => {
  const css = readFileSync(resolve(__dirname, "../app/globals.css"), "utf8");
  const LOOPO_START = "/* loopo-theme:start */";
  const LOOPO_END = "/* loopo-theme:end */";
  const section = css.slice(css.indexOf(LOOPO_START), css.indexOf(LOOPO_END));

  /** The custom properties one rule sets, by its exact selector. */
  function propsOf(selector: string): Map<string, string> {
    const start = section.indexOf(`${selector} {`);
    expect(start, `rule ${selector}`).toBeGreaterThan(-1);
    const body = section.slice(
      section.indexOf("{", start) + 1,
      section.indexOf("}", start),
    );
    const props = new Map<string, string>();
    for (const match of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
      props.set(match[1], match[2].replace(/\s+/g, " ").trim());
    }
    return props;
  }

  const light = propsOf(":root");
  const dark = propsOf(".dark");
  const swap = propsOf('[data-ggc-theme="loopo"]');

  it("given the markers > then the section exists once", () => {
    expect(css.split(LOOPO_START)).toHaveLength(2);
    expect(css.split(LOOPO_END)).toHaveLength(2);
  });

  it("given each mode > then both define the same --loopo-* values", () => {
    expect([...dark.keys()].sort()).toEqual([...light.keys()].sort());
    expect(light.size).toBeGreaterThan(20);
  });

  it("given the swap > then it only points ggc tokens at --loopo-* values", () => {
    expect(swap.size).toBeGreaterThan(20);
    for (const [name, value] of swap) {
      expect(name).toMatch(/^--(color-ggc|radius-ggc|ggc-shadow)-[a-z0-9-]+$/);
      const used = /^var\((--loopo-[a-z0-9-]+)\)$/.exec(value)?.[1];
      expect(used, `${name}: ${value}`).toBeDefined();
      expect(light.has(used ?? ""), `${used} in :root`).toBe(true);
    }
  });

  it("given the accent > then GoGoCash green stays: no accent or focus token is swapped", () => {
    const swapped = [...swap.keys()];
    expect(swapped.filter((name) => /accent|focus/.test(name))).toEqual([]);
  });

  it("given every ggc colour the swap names > then globals.css defines it", () => {
    const outside = css.replace(section, "");
    for (const name of swap.keys()) {
      if (!name.startsWith("--color-ggc-")) continue;
      expect(outside, name).toContain(`${name}:`);
    }
  });
});
