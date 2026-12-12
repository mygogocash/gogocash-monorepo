import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postcss, { type AcceptedPlugin, type Root } from "postcss";
import tailwind from "@tailwindcss/postcss";
import { beforeAll, describe, expect, it } from "vitest";

import { SKIN_CHIP_REMOVE } from "@/redesign/classicSkin";
import {
  contrastRatio,
  ggcColour,
  luminance,
  type Theme,
} from "@/redesign/testing/themeColours";

/**
 * The classic skin's token bridge (`classic-skin` piece, globals.css). About
 * 180 classic page bodies still draw with the old palette (`bg-white
 * dark:bg-gray-900 border-gray-200 text-brand-500`). Inside the skin's scope
 * those variables point at fixed GoGoCash ramps instead, so every classic page
 * in the frame takes the frame's colours without being rewritten.
 *
 * Each step is FIXED, the same in light and dark. Classic code writes its own
 * dark pairs (`text-gray-500 dark:text-gray-400`), so a step that flipped with
 * the theme would flip twice. Each step keeps the classic step's luminance and
 * takes the GoGoCash hue, or is the ggc token that plays the same part, so a
 * pair a page already wrote keeps its contrast. One step moves in dark:
 * error-500, which classic lines write as text with no dark twin, reads the
 * kit's dark danger there (DARK_SCOPE). The contrast half checks the pairs
 * classic pages write, in both themes.
 */

const adminRoot = resolve(__dirname, "../..");
const globalsPath = resolve(adminRoot, "src/app/globals.css");
const source = postcss.parse(readFileSync(globalsPath, "utf8"));

const FAMILIES = ["gray", "brand", "success", "error", "warning"] as const;
const STEPS = [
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
] as const;
type Family = (typeof FAMILIES)[number];
const SCOPE = "[data-classic-skin]";
/** The scope in dark: ThemeProvider sets the `dark` class on <html>. */
const DARK_SCOPE = ".dark [data-classic-skin]";
/**
 * The Loopo look's grey ramp for classic pages (`loopo` piece), pinned in
 * src/redesign/loopoTheme.test.ts. It points the classic grey steps at
 * `--loopo-gray-*`, never at a `--classic-skin-*` step.
 */
const LOOPO_SCOPE = '[data-ggc-theme="loopo"] [data-classic-skin]';

/** Every custom property set by a rule spelled exactly `selector`. */
function declared(root: Root, selector: string): Map<string, string> {
  const found = new Map<string, string>();
  root.walkRules((rule) => {
    if (rule.selector.trim() !== selector) return;
    rule.walkDecls((d) => {
      if (d.prop.startsWith("--")) found.set(d.prop, d.value.trim());
    });
  });
  return found;
}

/** Every `font-family` set by a rule spelled exactly `selector`. */
function fontFamilies(root: Root, selector: string): string[] {
  const found: string[] = [];
  root.walkRules((rule) => {
    if (rule.selector.trim() !== selector) return;
    rule.walkDecls("font-family", (d) => {
      found.push(d.value.trim());
    });
  });
  return found;
}

/** The classic palette as `@theme` declares it: `--color-gray-500` and so on. */
function classicPalette(): Map<string, string> {
  const found = new Map<string, string>();
  source.walkAtRules("theme", (at) => {
    if (at.params.trim() !== "") return;
    at.walkDecls((d) => {
      if (d.prop.startsWith("--color-")) {
        found.set(
          d.prop.slice("--color-".length),
          d.value.trim().toLowerCase(),
        );
      }
    });
  });
  return found;
}

/** The skin's ramps, from the `:root` rule that defines them. */
function skinRamps(): Map<string, string> {
  const found = new Map<string, string>();
  for (const [prop, value] of declared(source, ":root")) {
    if (prop.startsWith("--classic-skin-")) {
      found.set(prop.slice("--classic-skin-".length), value.toLowerCase());
    }
  }
  return found;
}

const RAMPS: Record<Family, Record<string, string>> = {
  gray: {
    "25": "#fcfdfc",
    "50": "#f9faf9",
    "100": "#f4f6f5",
    "200": "#e6eae8",
    "300": "#c9d1cd",
    "400": "#9aa3a0",
    "500": "#69726e",
    "600": "#4c5552",
    "700": "#3a4440",
    "800": "#2a322f",
    "900": "#151917",
    "950": "#121614",
    dark: "#1a1f1d",
  },
  brand: {
    "25": "#f3fbf8",
    "50": "#e7f6f0",
    "100": "#cdebdf",
    "200": "#bdddcf",
    "300": "#5fe0bd",
    "400": "#20c7a1",
    "500": "#00805f",
    "600": "#006b52",
    "700": "#005941",
    "800": "#2c4a3f",
    "900": "#1f3a31",
    "950": "#1e2b26",
  },
  success: {
    "25": "#f6fdfa",
    "50": "#f3fbf8",
    "100": "#e7f6f0",
    "200": "#cdebdf",
    "300": "#5fe0bd",
    "400": "#20c7a1",
    "500": "#15b588",
    "600": "#019676",
    "700": "#047859",
    "800": "#0b5f46",
    "900": "#0e4e3a",
    "950": "#0c3325",
  },
  error: {
    "25": "#fffbfa",
    "50": "#fde8e1",
    "100": "#ffded8",
    "200": "#fecdca",
    "300": "#ffa69a",
    "400": "#ff9b78",
    "500": "#c2410c",
    "600": "#be2e22",
    "700": "#b42318",
    "800": "#912018",
    "900": "#7a271a",
    "950": "#3a2320",
  },
  warning: {
    "25": "#fffbf5",
    "50": "#fdf1e4",
    "100": "#ffe4d3",
    "200": "#f6d9b8",
    "300": "#f3c08e",
    "400": "#f0a35e",
    "500": "#f98d36",
    "600": "#c3660a",
    "700": "#a35300",
    "800": "#7a3e00",
    "900": "#6f3700",
    "950": "#33281d",
  },
};

/** The steps that are a ggc token, because they play that token's part. */
const ANCHORS: [step: string, token: string, theme: Theme][] = [
  ["gray-50", "chat-list", "light"],
  ["gray-100", "subtle", "light"],
  ["gray-200", "line", "light"],
  ["gray-300", "line-strong", "light"],
  ["gray-700", "line-strong", "dark"],
  ["gray-800", "line", "dark"],
  ["gray-900", "field", "dark"],
  ["gray-950", "page", "dark"],
  ["gray-dark", "surface", "dark"],
  ["brand-25", "accent-tint", "light"],
  ["brand-50", "accent-soft", "light"],
  ["brand-100", "accent-tint-line", "light"],
  ["brand-300", "accent-strong", "dark"],
  ["brand-400", "accent", "dark"],
  ["brand-500", "accent", "light"],
  ["brand-600", "accent-strong", "light"],
  ["brand-800", "accent-tint-line", "dark"],
  ["brand-900", "accent-soft", "dark"],
  ["brand-950", "accent-tint", "dark"],
  ["success-50", "accent-tint", "light"],
  ["success-100", "accent-soft", "light"],
  ["success-200", "accent-tint-line", "light"],
  ["success-300", "accent-strong", "dark"],
  ["success-400", "accent", "dark"],
  ["error-50", "danger-soft", "light"],
  ["error-300", "danger-strong", "dark"],
  ["error-400", "danger", "dark"],
  ["error-500", "danger", "light"],
  ["error-700", "danger-strong", "light"],
  ["error-950", "danger-soft", "dark"],
  ["warning-25", "notice", "light"],
  ["warning-50", "warning-soft", "light"],
  ["warning-200", "notice-line", "light"],
  ["warning-300", "notice-ink", "dark"],
  ["warning-400", "warning", "dark"],
  ["warning-700", "warning", "light"],
  ["warning-800", "notice-ink", "light"],
  ["warning-950", "warning-soft", "dark"],
];

describe("classic skin bridge > the variable map", () => {
  const scope = declared(source, SCOPE);

  it("given the scope > then every classic colour step reads its fixed skin step", () => {
    const wrong: string[] = [];
    for (const family of FAMILIES) {
      for (const step of [...STEPS, ...(family === "gray" ? ["dark"] : [])]) {
        const name = `${family}-${step}`;
        const want = `var(--classic-skin-${name})`;
        if (scope.get(`--color-${name}`) !== want) {
          wrong.push(`--color-${name}: ${scope.get(`--color-${name}`)}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  it("given the scope > then the classic face and the two big corners follow the kit", () => {
    expect(scope.get("--font-outfit")).toBe(
      'var(--font-ggc-face), system-ui, -apple-system, "Segoe UI", sans-serif',
    );
    // Cards (`rounded-2xl`, 16px) and modals (`rounded-3xl`, 24px) take the
    // kit's card and dialog corners.
    expect(scope.get("--radius-2xl")).toBe("var(--radius-ggc-xl)");
    expect(scope.get("--radius-3xl")).toBe("var(--radius-ggc-2xl)");
  });

  it("given the scope > then it draws in the face it maps", () => {
    // CodeRabbit on #8909: font-family inherits as a computed value, so the
    // variable alone leaves text that inherits Outfit from <body> in Outfit:
    // the modal and the row menu, portaled outside the frame's `font-ggc`.
    expect(fontFamilies(source, SCOPE)).toEqual(["var(--font-outfit)"]);
  });

  it("given the scope > then it sets nothing else", () => {
    const expected = new Set([
      ...FAMILIES.flatMap((family) =>
        STEPS.map((step) => `--color-${family}-${step}`),
      ),
      "--color-gray-dark",
      "--font-outfit",
      "--radius-2xl",
      "--radius-3xl",
    ]);
    expect([...scope.keys()].filter((prop) => !expected.has(prop))).toEqual([]);
  });

  it("given dark mode > then only error-500 moves, to the kit's dark danger", () => {
    // Classic lines write `text-error-500` with no dark twin (field errors,
    // form hints, table cells), so in dark that step reads error-400, the ggc
    // danger's dark value (ANCHORS). Nothing else changes with the theme.
    expect(Object.fromEntries(declared(source, DARK_SCOPE))).toEqual({
      "--color-error-500": "var(--classic-skin-error-400)",
    });
  });

  it("given the ramps > then they are these fixed values", () => {
    const ramps = skinRamps();
    const actual = Object.fromEntries(
      FAMILIES.map((family) => [
        family,
        Object.fromEntries(
          [...ramps]
            .filter(([name]) => name.startsWith(`${family}-`))
            .map(([name, value]) => [name.slice(family.length + 1), value]),
        ),
      ]),
    );
    expect(actual).toEqual(RAMPS);
  });

  it("given the ramps > then every step is a plain colour that no theme or rule redefines", () => {
    for (const value of skinRamps().values()) {
      expect(value).toMatch(/^#[0-9a-f]{6}$/);
    }
    const elsewhere: string[] = [];
    source.walkDecls((d) => {
      const rule = d.parent?.type === "rule" ? d.parent : null;
      const selector = rule && "selector" in rule ? rule.selector.trim() : "";
      if (d.prop.startsWith("--classic-skin-") && selector !== ":root") {
        elsewhere.push(`${selector} ${d.prop}`);
      }
    });
    source.walkRules((rule) => {
      if (
        rule.selector.includes("data-classic-skin") &&
        rule.selector !== SCOPE &&
        rule.selector !== DARK_SCOPE &&
        rule.selector !== LOOPO_SCOPE
      ) {
        elsewhere.push(rule.selector);
      }
    });
    expect(elsewhere).toEqual([]);
  });

  it.each(ANCHORS)(
    "given %s > then it is the ggc %s value from the %s theme",
    (step, token, theme) => {
      expect(skinRamps().get(step)).toBe(ggcColour(token, theme));
    },
  );

  it.each(FAMILIES)(
    "given the %s ramp > then each step is darker than the one before",
    (family) => {
      const ramp = skinRamps();
      const values = STEPS.map((step) =>
        luminance(ramp.get(`${family}-${step}`) ?? ""),
      );
      for (let i = 1; i < values.length; i += 1) {
        expect(values[i], `${family}-${STEPS[i]}`).toBeLessThanOrEqual(
          values[i - 1],
        );
      }
    },
  );
});

const channels = (hex: string) =>
  [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

/** `colour` at `share` opacity laid over `ground`, as the browser blends it. */
function over(colour: string, share: number, ground: string): string {
  const [c, g] = [channels(colour), channels(ground)];
  return `#${c
    .map((x, i) => Math.round(share * x + (1 - share) * g[i]))
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("")}`;
}

describe("classic skin bridge > contrast of the pairs classic pages write", () => {
  const skin = skinRamps();
  const classic = classicPalette();
  const step = (ramp: Map<string, string>, name: string) => {
    if (name.startsWith("#")) return name;
    const value = ramp.get(name);
    if (!value) throw new Error(`no step "${name}"`);
    return value;
  };
  // A step as dark mode draws it: the step DARK_SCOPE points it at, if any.
  const darkMap = declared(source, DARK_SCOPE);
  const darkStep = (name: string) => {
    const to = /^var\(--classic-skin-([a-z]+-\w+)\)$/.exec(
      darkMap.get(`--color-${name}`) ?? "",
    );
    return step(skin, to ? to[1] : name);
  };
  // The dark grounds a skinned page sits on: the frame's own surface, a
  // classic card on it (`dark:bg-white/[0.03]`), and the classic fills.
  const frame = ggcColour("surface", "dark");
  const card = over("#ffffff", 0.03, frame);
  const darkGround = (name: string) =>
    name === "frame" ? frame : name === "card" ? card : darkStep(name);
  const darkGrounds = [
    "gray-900",
    "gray-950",
    "gray-dark",
    "gray-800",
    "frame",
    "card",
  ];

  type Pair = [text: string, ground: string];
  const cross = (texts: string[], grounds: string[]): Pair[] =>
    texts.flatMap((t) => grounds.map((g): Pair => [t, g]));

  /** Pairs every theme-correct page needs at 4.5:1 or better (WCAG AA text). */
  const AA_LIGHT: Pair[] = [
    ...cross(
      ["gray-500", "gray-600", "gray-700", "gray-800", "gray-900"],
      ["#ffffff", "gray-25", "gray-50", "gray-100"],
    ),
    ...cross(
      ["brand-500", "brand-600", "brand-700"],
      ["#ffffff", "gray-50", "brand-25"],
    ),
    ...cross(["brand-600", "brand-700"], ["brand-50"]),
    ...cross(
      ["#ffffff"],
      [
        "brand-500",
        "brand-600",
        "brand-700",
        "error-500",
        "error-600",
        "error-700",
      ],
    ),
    ...cross(["success-700", "success-800"], ["#ffffff", "success-50"]),
    ...cross(["error-500"], ["#ffffff"]),
    ...cross(["error-600", "error-700", "error-800"], ["#ffffff", "error-50"]),
    ...cross(["warning-700", "warning-800"], ["#ffffff", "warning-50"]),
  ];
  const AA_DARK: Pair[] = [
    ...cross(
      ["#ffffff", "gray-100", "gray-200", "gray-300", "gray-400"],
      darkGrounds,
    ),
    ...cross(
      [
        "brand-100",
        "brand-300",
        "brand-400",
        "success-300",
        "success-400",
        "success-500",
        "error-300",
        "error-400",
        "error-500",
        "warning-300",
        "warning-400",
        "warning-500",
      ],
      ["gray-900", "frame", "card"],
    ),
    ...cross(["#ffffff"], ["brand-500"]),
  ];
  /** A tinted badge or alert in dark: text on its own colour at low opacity. */
  const AA_DARK_TINTED: [text: string, tint: string, share: number][] = [
    ["brand-400", "brand-500", 0.15],
    ["success-400", "success-500", 0.15],
    ["error-400", "error-500", 0.15],
    ["warning-400", "warning-500", 0.15],
    ["error-200", "error-950", 0.3],
  ];
  /** Pairs classic drew under 4.5:1: the skin may not make them worse. */
  const LEGACY: Pair[] = [
    ["gray-400", "#ffffff"],
    ["gray-400", "gray-50"],
    ["gray-500", "gray-900"],
    ["brand-500", "brand-50"],
    ["success-600", "#ffffff"],
    ["success-600", "success-50"],
    ["error-500", "error-50"],
    ["warning-600", "#ffffff"],
    ["warning-600", "warning-50"],
  ];
  /**
   * The same in dark. success-600 is text in both themes (a paid pill reads
   * `text-success-600 dark:text-success-600`), so it keeps the classic
   * luminance rather than darkening for light mode alone. error-500 is text in
   * both themes too: about 20 classic lines write `text-error-500` with no
   * dark twin, so in dark it reads the kit's dark danger (DARK_SCOPE); the
   * light danger drew 3.22:1 on the frame there, where classic drew 4.44.
   */
  const LEGACY_DARK: Pair[] = cross(
    ["gray-500", "success-600", "error-500"],
    ["frame", "card"],
  );
  const LEGACY_DARK_TINTED: [text: string, tint: string, share: number][] = [
    ["success-600", "success-500", 0.15],
  ];

  const AA = 4.5;
  const ratio = (a: string, b: string) => contrastRatio(a, b);

  it("given light mode > then every text role reads at 4.5:1 or better", () => {
    const low = AA_LIGHT.map(
      ([t, g]) => [t, g, ratio(step(skin, t), step(skin, g))] as const,
    )
      .filter(([, , r]) => r < AA)
      .map(([t, g, r]) => `${t} on ${g}: ${r.toFixed(2)}`);
    expect(low).toEqual([]);
    expect(AA_LIGHT.length).toBeGreaterThan(50);
  });

  it("given dark mode > then every text role reads at 4.5:1 or better", () => {
    const low = [
      ...AA_DARK.map(
        ([t, g]) =>
          [`${t} on ${g}`, ratio(darkStep(t), darkGround(g))] as const,
      ),
      ...AA_DARK_TINTED.map(
        ([t, tint, share]) =>
          [
            `${t} on ${tint}/${share * 100} over a card`,
            ratio(darkStep(t), over(darkStep(tint), share, card)),
          ] as const,
      ),
    ]
      .filter(([, r]) => r < AA)
      .map(([pair, r]) => `${pair}: ${r.toFixed(2)}`);
    expect(low).toEqual([]);
  });

  it("given a pair classic drew under 4.5:1 > then the skin draws it no worse", () => {
    const worse = [
      ...LEGACY.map(([t, g]) => ({
        pair: `${t} on ${g}`,
        now: ratio(step(skin, t), step(skin, g)),
        before: ratio(step(classic, t), step(classic, g)),
      })),
      // The frame and a card on it are the same grounds with the skin off.
      ...LEGACY_DARK.map(([t, g]) => ({
        pair: `${t} on ${g} (dark)`,
        now: ratio(darkStep(t), darkGround(g)),
        before: ratio(step(classic, t), darkGround(g)),
      })),
      ...LEGACY_DARK_TINTED.map(([t, tint, share]) => ({
        pair: `${t} on ${tint}/${share * 100} over a card (dark)`,
        now: ratio(darkStep(t), over(darkStep(tint), share, card)),
        before: ratio(step(classic, t), over(step(classic, tint), share, card)),
      })),
    ]
      // Two decimals, as a contrast checker reports it.
      .filter(({ now, before }) => now < Math.min(before, AA) - 0.005)
      .map(
        ({ pair, now, before }) =>
          `${pair}: ${now.toFixed(2)} (classic ${before.toFixed(2)})`,
      );
    expect(worse).toEqual([]);
  });

  it("given a classic chip's remove mark > then the skin's mark reads 4.5:1 or better on the chip, at rest and on hover, in both themes", () => {
    // Search config's keyword chip is `bg-brand-50 dark:bg-brand-500/15` on a
    // card. Classic drew its remove mark in brand-400 there (2.58:1); the
    // skin's brand-400 is the dark accent text (1.93:1 on the chip), so under
    // the skin the mark is SKIN_CHIP_REMOVE, in kit colours for both themes.
    const token = (variant: string) => {
      const found = SKIN_CHIP_REMOVE.split(" ").filter((c) =>
        c.startsWith(`${variant}text-ggc-`),
      );
      expect(found, `${variant || "resting "}text colour`).toHaveLength(1);
      return found[0].slice(`${variant}text-ggc-`.length);
    };
    const chip = {
      light: step(skin, "brand-50"),
      dark: over(darkStep("brand-500"), 0.15, card),
    };
    const low = (["light", "dark"] as const)
      .flatMap((theme) =>
        [token(""), token("hover:")].map(
          (name) =>
            [
              `${name} on the ${theme} chip`,
              ratio(ggcColour(name, theme), chip[theme]),
            ] as const,
        ),
      )
      .filter(([, r]) => r < AA)
      .map(([pair, r]) => `${pair}: ${r.toFixed(2)}`);
    expect(low).toEqual([]);
  });
});

describe("classic skin bridge > as compiled CSS", () => {
  let root: Root;

  beforeAll(async () => {
    const probes =
      "bg-gray-900 border-gray-200 text-brand-500 bg-brand-500/15 placeholder:text-gray-400 font-outfit rounded-2xl rounded-3xl";
    const css = `${readFileSync(globalsPath, "utf8")}\n@source inline("${probes}");\n`;
    const plugin = tailwind({
      base: adminRoot,
      optimize: false,
    }) as AcceptedPlugin;
    const result = await postcss([plugin]).process(css, { from: globalsPath });
    root = postcss.parse(result.css);
  }, 60_000);

  /** The declarations of the compiled utility whose selector starts `selector`. */
  const utility = (selector: string) => {
    const values: string[] = [];
    root.walkRules((rule) => {
      if (rule.selector.startsWith(selector)) {
        rule.walkDecls((d) => {
          values.push(`${d.prop}: ${d.value}`);
        });
      }
    });
    return values.join("; ");
  };

  // The bridge works only while these utilities read the variable. A colour
  // moved under `@theme inline` would be copied into its utility and keep the
  // old palette under the scope, with every other check here still passing.
  it.each([
    [".bg-gray-900", "var(--color-gray-900)"],
    [".border-gray-200", "var(--color-gray-200)"],
    [".text-brand-500", "var(--color-brand-500)"],
    [".bg-brand-500\\/15", "var(--color-brand-500)"],
    [".placeholder\\:text-gray-400", "var(--color-gray-400)"],
    [".font-outfit", "var(--font-outfit)"],
    [".rounded-2xl", "var(--radius-2xl)"],
    [".rounded-3xl", "var(--radius-3xl)"],
  ])("given %s > then it reads %s", (selector, variable) => {
    expect(utility(selector)).toContain(variable);
  });

  it("given the build > then the scope rule survives with its map", () => {
    const scope = declared(root, SCOPE);
    expect(scope.get("--color-gray-900")).toBe("var(--classic-skin-gray-900)");
    expect(declared(root, ":root").get("--classic-skin-gray-900")).toBe(
      RAMPS.gray["900"],
    );
    expect(declared(root, DARK_SCOPE).get("--color-error-500")).toBe(
      "var(--classic-skin-error-400)",
    );
    expect(fontFamilies(root, SCOPE)).toEqual(["var(--font-outfit)"]);
  });
});
