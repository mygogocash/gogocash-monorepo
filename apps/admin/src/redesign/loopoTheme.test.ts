import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { isLoopoThemeOn, loopoThemeAttrs } from "./loopoTheme";
import { contrastRatio, luminance } from "./testing/themeColours";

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
  const GRAY_STEPS = [
    "25",
    "50",
    "100",
    "200",
    "300",
    "400",
    "500",
    "600",
    "700",
    "800",
    "900",
    "950",
    "dark",
  ];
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

  it("given each mode > then both define the same --loopo-* values, the fixed grey ramp aside", () => {
    const themed = [...light.keys()].filter(
      (name) => !name.startsWith("--loopo-gray-"),
    );
    expect([...dark.keys()].sort()).toEqual(themed.sort());
    expect(themed.length).toBeGreaterThan(20);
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

  it("given classic pages > then every classic grey step reads the Loopo ramp, and nothing else moves", () => {
    const classic = propsOf('[data-ggc-theme="loopo"] [data-classic-skin]');
    expect([...classic.keys()].sort()).toEqual(
      GRAY_STEPS.map((step) => `--color-gray-${step}`).sort(),
    );
    for (const step of GRAY_STEPS) {
      expect(classic.get(`--color-gray-${step}`)).toBe(
        `var(--loopo-gray-${step})`,
      );
      expect(light.get(`--loopo-gray-${step}`)).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it("given the Loopo grey ramp > then each step is darker than the one before", () => {
    const values = GRAY_STEPS.filter((step) => step !== "dark").map((step) =>
      luminance(light.get(`--loopo-gray-${step}`) ?? ""),
    );
    for (let i = 1; i < values.length; i += 1) {
      expect(values[i]).toBeLessThanOrEqual(values[i - 1]);
    }
  });

  it.each([
    // Light: the grey text classic pages write, on the light grounds.
    ...["500", "600", "700", "800", "900"].flatMap((text) =>
      ["#ffffff", "25", "50", "100"].map((ground) => [text, ground]),
    ),
    // Dark: the light text classic pages write, on the dark grounds.
    ...["#ffffff", "100", "200", "300", "400"].flatMap((text) =>
      ["800", "900", "950", "dark"].map((ground) => [text, ground]),
    ),
  ])(
    "given gray-%s text on gray-%s > then it reads at 4.5:1 or better",
    (text, ground) => {
      const colour = (step: string) =>
        step.startsWith("#") ? step : (light.get(`--loopo-gray-${step}`) ?? "");
      expect(
        contrastRatio(colour(text), colour(ground)),
      ).toBeGreaterThanOrEqual(4.5);
    },
  );

  it("given every ggc colour the swap names > then globals.css defines it", () => {
    const outside = css.replace(section, "");
    for (const name of swap.keys()) {
      if (!name.startsWith("--color-ggc-")) continue;
      expect(outside, name).toContain(`${name}:`);
    }
  });
});
