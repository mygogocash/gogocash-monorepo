import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postcss, {
  type AcceptedPlugin,
  type AtRule,
  type Declaration,
  type Root,
  type Rule,
} from "postcss";
import tailwind from "@tailwindcss/postcss";
import { beforeAll, describe, expect, it } from "vitest";

import { luminance } from "@/redesign/testing/themeColours";

/**
 * The ggc block in globals.css is a hand copy of the redesign's design tokens
 * (docs/design/admin-redesign/canvas/project/ds/ggcadmin/tokens.json). The
 * first half compares every value the block carries with that file, light and
 * dark, both ways, so a hand edit on either side fails (#4358, from #3350).
 *
 * The second half compiles the stylesheet the way the app builds it, because
 * matching text does not make a working dark mode: Tailwind copies a shadow's
 * value into its utility, and a colour under `@theme inline` never reads its
 * variable, so either would keep a page light under `.dark` while the text
 * still matched.
 */

type Themed = { light: string; dark: string };
type Named<V> = { name: string; value: V };
type TypeStyle = {
  name: string;
  fontSize: string;
  lineHeight: string;
  fontWeight: number;
};
type TokenFile = {
  color: { tokens: Named<Themed>[] };
  shadow: { tokens: Named<Themed>[] };
  type: {
    families: { sans: string; mono: string };
    groups: { styles: TypeStyle[] }[];
  };
  spacing: { tokens: Named<string>[] };
  radius: { tokens: Named<string>[] };
  size: { tokens: Named<string>[] };
  motion: { tokens: Named<string>[] };
};

const adminRoot = resolve(__dirname, "../..");
const globalsPath = resolve(adminRoot, "src/app/globals.css");
const tokens = JSON.parse(
  readFileSync(
    resolve(
      adminRoot,
      "../../docs/design/admin-redesign/canvas/project/ds/ggcadmin/tokens.json",
    ),
    "utf8",
  ),
) as TokenFile;
const styles = tokens.type.groups.flatMap((group) => group.styles);

/** Styles that are another style in a heavier weight: no size of their own. */
const WEIGHT_ONLY: Record<string, string> = {
  "body-strong": "body",
  label: "body",
  "caption-strong": "caption",
};

/** The sizes the block carries, as `--spacing-ggc-<name>`. */
const MIRRORED_SIZES = ["control-height", "control-height-sm", "panel-width"];

/**
 * tokens.json values the block does not carry: pages take spacing from
 * Tailwind's own scale and these sizes as literals. Pinned with their values,
 * so a hand edit fails and a new token has to be placed one way or the other
 * (#4358).
 */
const NOT_MIRRORED = {
  spacing: {
    "space-2": "2px",
    "space-4": "4px",
    "space-6": "6px",
    "space-8": "8px",
    "space-10": "10px",
    "space-12": "12px",
    "space-16": "16px",
    "space-20": "20px",
    "space-24": "24px",
    "space-48": "48px",
  },
  size: {
    "icon-button": "24px",
    "rail-width": "64px",
    "content-max": "1040px",
    "list-card-height": "340px",
  },
};

/**
 * The weight tokens.json gives each type style. The block carries none: pages
 * set weights with font-* classes.
 */
const WEIGHTS: Record<string, number> = {
  "page-title": 700,
  "section-title": 700,
  "card-title": 700,
  body: 400,
  "body-strong": 700,
  label: 500,
  caption: 400,
  "caption-strong": 500,
  "stat-large": 700,
  stat: 700,
  id: 400,
  "id-body": 400,
};

/** The block's one size tokens.json lacks: the small button text (24 Oct). */
const CSS_ONLY: Record<string, string> = {
  "--text-ggc-control-sm": "13px",
  "--text-ggc-control-sm--line-height": "18px",
};

/** One spelling per value: single spaces, lower-case hex, `0.10` as `0.1`. */
const norm = (value: string) =>
  value
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .replace(/#[0-9a-f]{3,8}\b/gi, (hex) => hex.toLowerCase())
    .replace(/\d*\.\d+/g, (n) => String(Number(n)));

/** tokens.json writes the focus colour as an alias, `{accent}`. */
const colour = (value: string) => {
  const alias = /^\{([a-z-]+)\}$/.exec(value);
  return alias ? `var(--color-ggc-${alias[1]})` : value;
};

const shadowKey = (name: string) => name.replace(/^shadow-/, "");

/**
 * A motion token's variable (#5709). `duration-medium` is
 * `--duration-ggc-medium` and `ease-enter` is `--easing-ggc-enter`: neither is
 * a Tailwind theme namespace (`--transition-duration-*`, `--ease-*`), so
 * Tailwind makes no second `duration-ggc-*` or `ease-ggc-*` utility without
 * the reduced-motion rule the kit's own utilities carry.
 */
const motionVar = (name: string) => {
  const m = /^(duration|ease)-(.+)$/.exec(name);
  if (!m)
    throw new Error(`motion token ${name} is neither duration- nor ease-`);
  return `--${m[1] === "ease" ? "easing" : "duration"}-ggc-${m[2]}`;
};

const normalised = (map: Record<string, string>) =>
  Object.fromEntries(Object.entries(map).map(([k, v]) => [k, norm(v)]));

/** A token list as name -> value, the shape NOT_MIRRORED pins. */
const byName = (list: Named<string>[]) =>
  Object.fromEntries(list.map((t) => [t.name, t.value]));

function expectedLight() {
  const out: Record<string, string> = { ...CSS_ONLY };
  for (const t of tokens.color.tokens) {
    out[`--color-ggc-${t.name}`] = colour(t.value.light);
  }
  for (const t of tokens.shadow.tokens) {
    const key = shadowKey(t.name);
    out[`--shadow-ggc-${key}`] = `var(--ggc-shadow-${key}, ${t.value.light})`;
  }
  for (const style of styles) {
    if (style.name in WEIGHT_ONLY) continue;
    out[`--text-ggc-${style.name}`] = style.fontSize;
    out[`--text-ggc-${style.name}--line-height`] = style.lineHeight;
  }
  out["--font-ggc-mono"] = tokens.type.families.mono;
  for (const t of tokens.radius.tokens) {
    out[`--radius-ggc-${t.name.replace(/^radius-/, "")}`] = t.value;
  }
  for (const t of tokens.size.tokens) {
    if (MIRRORED_SIZES.includes(t.name)) {
      out[`--spacing-ggc-${t.name}`] = t.value;
    }
  }
  for (const t of tokens.motion.tokens) {
    out[motionVar(t.name)] = t.value;
  }
  return normalised(out);
}

function expectedDark() {
  const out: Record<string, string> = {};
  for (const t of tokens.color.tokens) {
    out[`--color-ggc-${t.name}`] = colour(t.value.dark);
  }
  for (const t of tokens.shadow.tokens) {
    out[`--ggc-shadow-${shadowKey(t.name)}`] = t.value.dark;
  }
  return normalised(out);
}

/** A block's own declarations whose names pass `keep`, values normalised. */
const declarations = (node: AtRule | Rule, keep: (prop: string) => boolean) =>
  Object.fromEntries(
    (node.nodes ?? [])
      .filter((n): n is Declaration => n.type === "decl" && keep(n.prop))
      .map((d) => [d.prop, norm(d.value)]),
  );

describe("the ggc block, against tokens.json", () => {
  const source = postcss.parse(readFileSync(globalsPath, "utf8"));

  const themeBlocks = (params: string) => {
    const found: AtRule[] = [];
    source.walkAtRules("theme", (at) => {
      if (at.params.trim() === params) found.push(at);
    });
    return found;
  };

  /** Rules spelled `.dark` that set a ggc colour: the dark block. */
  const darkBlocks = () => {
    const found: Rule[] = [];
    source.walkRules((rule) => {
      const setsGgc = rule.some(
        (n) => n.type === "decl" && n.prop.startsWith("--color-ggc-"),
      );
      if (rule.selector.trim() === ".dark" && setsGgc) found.push(rule);
    });
    return found;
  };

  it("given the stylesheet > then one @theme block holds the light values and one .dark rule the dark ones", () => {
    expect(themeBlocks("")).toHaveLength(1);
    expect(darkBlocks()).toHaveLength(1);
  });

  it("given tokens.json's light values > then the @theme block carries exactly them under ggc, and nothing more", () => {
    const [theme] = themeBlocks("");
    expect(declarations(theme, (prop) => /^--[a-z]+-ggc-/.test(prop))).toEqual(
      expectedLight(),
    );
  });

  it("given tokens.json's dark values > then the .dark rule carries exactly them, and nothing more", () => {
    const [dark] = darkBlocks();
    expect(dark, "no .dark rule sets a ggc colour").toBeDefined();
    expect(declarations(dark, () => true)).toEqual(expectedDark());
  });

  it("given the sans family > then the inline block names the next/font face, then tokens.json's fallbacks", () => {
    // layout.test.tsx pins that --font-ggc-face is DM Sans from next/font.
    const [inline] = themeBlocks("inline");
    const [first, ...fallbacks] = tokens.type.families.sans
      .split(",")
      .map((part) => part.trim());
    expect(first).toBe('"DM Sans"');
    expect(declarations(inline, (prop) => prop === "--font-ggc")).toEqual({
      "--font-ggc": norm(["var(--font-ggc-face)", ...fallbacks].join(", ")),
    });
  });

  it("given a style that is another in a heavier weight > then tokens.json gives it that style's size", () => {
    const byName = new Map(styles.map((style) => [style.name, style]));
    for (const [name, base] of Object.entries(WEIGHT_ONLY)) {
      const style = byName.get(name);
      const of = byName.get(base);
      expect(style, name).toBeDefined();
      expect([style?.fontSize, style?.lineHeight], name).toEqual([
        of?.fontSize,
        of?.lineHeight,
      ]);
    }
  });

  it("given tokens.json's spacing and sizes > then each is in the block or pinned with its value", () => {
    expect(byName(tokens.spacing.tokens)).toEqual(NOT_MIRRORED.spacing);
    expect(
      byName(
        tokens.size.tokens.filter((t) => !MIRRORED_SIZES.includes(t.name)),
      ),
    ).toEqual(NOT_MIRRORED.size);
    expect(tokens.size.tokens.map((t) => t.name).sort()).toEqual(
      [...MIRRORED_SIZES, ...Object.keys(NOT_MIRRORED.size)].sort(),
    );
  });

  it("given tokens.json's type styles > then each carries the weight the test pins", () => {
    expect(
      Object.fromEntries(styles.map((style) => [style.name, style.fontWeight])),
    ).toEqual(WEIGHTS);
  });

  it("given tokens.json > then every colour and shadow has a light and a dark value", () => {
    for (const t of [...tokens.color.tokens, ...tokens.shadow.tokens]) {
      expect(t.value.light, `${t.name} light`).toMatch(/\S/);
      expect(t.value.dark, `${t.name} dark`).toMatch(/\S/);
    }
  });
});

describe("the ggc dark values, as compiled CSS", () => {
  let root: Root;

  beforeAll(async () => {
    const probes =
      "bg-ggc-surface text-ggc-ink outline-ggc-focus shadow-ggc-panel shadow-ggc-dialog shadow-ggc-selected shadow-ggc-pin-start shadow-ggc-pin-end bg-ggc-scrim/55 bg-ggc-scrim/40 bg-ggc-ink/55 bg-ggc-ink/40";
    const source = `${readFileSync(globalsPath, "utf8")}\n@source inline("${probes}");\n`;
    // The plugin ships a looser type than postcss's own `AcceptedPlugin`;
    // this is the same object Next feeds postcss at build time.
    const plugin = tailwind({
      base: adminRoot,
      optimize: false,
    }) as AcceptedPlugin;
    const result = await postcss([plugin]).process(source, {
      from: globalsPath,
    });
    root = postcss.parse(result.css);
  }, 60_000);

  /** Layer names in declaration order, from the `@layer a, b;` statements. */
  const layerOrder = () => {
    const names: string[] = [];
    root.walkAtRules("layer", (at) => {
      if (!at.nodes) {
        for (const name of at.params.split(",")) names.push(name.trim());
      }
    });
    return names;
  };

  /** A later layer beats an earlier one; a rule in no layer beats them all. */
  const layerRank = (node: Rule) => {
    for (let at = node.parent; at && at.type !== "root"; at = at.parent) {
      if (at.type === "atrule" && (at as AtRule).name === "layer") {
        return layerOrder().indexOf((at as AtRule).params.trim());
      }
    }
    return Number.POSITIVE_INFINITY;
  };

  /** Every rule listing `selector` that declares `prop` itself. */
  const rulesDeclaring = (selector: string, prop: string) => {
    const found: Rule[] = [];
    root.walkRules((rule) => {
      if (!rule.selectors.some((s) => s.trim() === selector)) return;
      if (rule.some((n) => n.type === "decl" && n.prop === prop)) {
        found.push(rule);
      }
    });
    return found;
  };

  /** A rule's own value for `prop`, normalised (prettier may wrap it). */
  const valueOf = (rule: Rule, prop: string) =>
    norm(
      rule.nodes.find(
        (n): n is Declaration => n.type === "decl" && n.prop === prop,
      )?.value ?? "",
    );

  it.each([
    ["bg-ggc-surface", "background-color", "var(--color-ggc-surface)"],
    ["text-ggc-ink", "color", "var(--color-ggc-ink)"],
    ["outline-ggc-focus", "outline-color", "var(--color-ggc-focus)"],
  ])(
    "given .%s > then it reads the variable the .dark rule replaces",
    (className, prop, value) => {
      const rules = rulesDeclaring(`.${className}`, prop);
      expect(rules, `.${className} produced no ${prop} rule`).toHaveLength(1);
      expect(valueOf(rules[0], prop)).toBe(value);
    },
  );

  it.each(["panel", "dialog", "selected", "pin-start", "pin-end"])(
    "given .shadow-ggc-%s > then it reads its --ggc-shadow variable first, so the dark value arrives",
    (key) => {
      const rules = rulesDeclaring(`.shadow-ggc-${key}`, "--tw-shadow");
      expect(rules, `.shadow-ggc-${key} produced no rule`).toHaveLength(1);
      expect(valueOf(rules[0], "--tw-shadow")).toMatch(
        new RegExp(`^var\\(--ggc-shadow-${key}, `),
      );
    },
  );

  it("given the dark values > then they sit in a later cascade layer than the light ones", () => {
    const light = rulesDeclaring(":root", "--color-ggc-surface");
    const dark = rulesDeclaring(".dark", "--color-ggc-surface");
    expect(light).toHaveLength(1);
    expect(dark, "no compiled .dark rule sets a ggc colour").toHaveLength(1);
    expect(layerRank(dark[0])).toBeGreaterThan(layerRank(light[0]));
  });

  it("given the compiled .dark rule > then it holds every tokens.json dark value", () => {
    const [dark] = rulesDeclaring(".dark", "--color-ggc-surface");
    expect(dark, "no compiled .dark rule sets a ggc colour").toBeDefined();
    expect(declarations(dark, () => true)).toEqual(expectedDark());
  });

  /** Every background-color a rule sets, its @supports branch included. */
  const backgrounds = (rule: Rule) => {
    const found: string[] = [];
    rule.walkDecls("background-color", (d) => {
      found.push(norm(d.value));
    });
    return found;
  };

  // #5705: the dialog (55%) and the phone drawer (40%) dim the page with the
  // scrim token. Ink, which they used before, turns near-white in dark.
  it.each(["55", "40"])(
    "given .bg-ggc-scrim/%s > then it mixes the scrim variable the .dark rule replaces, and compiles exactly as ink did, so light is unchanged",
    (alpha) => {
      const scrim = rulesDeclaring(
        `.bg-ggc-scrim\\/${alpha}`,
        "background-color",
      );
      const ink = rulesDeclaring(`.bg-ggc-ink\\/${alpha}`, "background-color");
      expect(scrim, `.bg-ggc-scrim/${alpha} produced no rule`).toHaveLength(1);
      expect(ink).toHaveLength(1);
      expect(backgrounds(scrim[0])).toContain(
        `color-mix(in oklab, var(--color-ggc-scrim) ${alpha}%, transparent)`,
      );
      expect(
        backgrounds(scrim[0]).map((value) =>
          value.replace("--color-ggc-scrim", "--color-ggc-ink"),
        ),
      ).toEqual(backgrounds(ink[0]));
    },
  );
});

describe("the scrim token (#5705)", () => {
  const colourToken = (name: string) => {
    const found = tokens.color.tokens.find((t) => t.name === name);
    if (!found) throw new Error(`tokens.json has no ${name} colour`);
    return found.value;
  };

  it("given light > then the scrim is the ink colour, so dialogs and the phone drawer dim exactly as before", () => {
    expect(colourToken("scrim").light).toBe(colourToken("ink").light);
  });

  it("given dark > then the scrim is black-based, no lighter than the dark page, never ink's near-white wash", () => {
    const { dark } = colourToken("scrim");
    expect(luminance(dark)).toBeLessThanOrEqual(
      luminance(colourToken("page").dark),
    );
    expect(luminance(colourToken("ink").dark)).toBeGreaterThan(0.8);
  });
});
