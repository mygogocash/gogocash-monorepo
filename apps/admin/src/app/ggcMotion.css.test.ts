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

/**
 * The kit's motion (#5709 M1): four durations and three curves in tokens.json,
 * mirrored in globals.css, and one Tailwind utility for each, plus
 * `transition-ggc`, the property list for anything that moves.
 *
 * The rule the card sets: `prefers-reduced-motion: reduce` swaps movement for
 * a short fade, everywhere, and a test pins it. So the stylesheet is compiled
 * the way the app builds it and every motion utility must carry its own
 * reduced-motion rule, after its base rule, in which nothing moves: durations
 * fall to the micro duration, curves to linear, and `transition-ggc` stops
 * transitioning transform, translate, scale and rotate.
 */

type Named = { name: string; value: string; usage: string };
type TokenFile = { motion?: { note?: string; tokens: Named[] } };

const adminRoot = resolve(__dirname, "../..");
const repoRoot = resolve(adminRoot, "../..");
const globalsPath = resolve(adminRoot, "src/app/globals.css");
const canvasTokensPath = resolve(
  repoRoot,
  "docs/design/admin-redesign/canvas/project/ds/ggcadmin/tokens.json",
);
const guideTokensPath = resolve(
  repoRoot,
  "docs/design/admin-redesign/guide/tokens.json",
);
const cardDir = resolve(
  repoRoot,
  "docs/design/admin-redesign/guide/components/Motion",
);

const readTokens = (path: string) =>
  JSON.parse(readFileSync(path, "utf8")) as TokenFile;
const motion = readTokens(canvasTokensPath).motion?.tokens ?? [];
const durations = motion.filter((t) => t.name.startsWith("duration-"));
const curves = motion.filter((t) => t.name.startsWith("ease-"));

/** `duration-medium` -> `medium`. */
const suffix = (name: string) => name.replace(/^(?:duration|ease)-/, "");

const DURATION_UTILITIES = durations.map(
  (t) => `duration-ggc-${suffix(t.name)}`,
);
const CURVE_UTILITIES = curves.map((t) => `ease-ggc-${suffix(t.name)}`);
const UTILITIES = [...DURATION_UTILITIES, ...CURVE_UTILITIES, "transition-ggc"];

/** Movement: what reduced motion must never transition. */
const MOVEMENT = ["transform", "translate", "scale", "rotate"];

/**
 * Layout properties: the card's rule is transform and opacity, never layout,
 * so the kit's property list names none of them (nor `all`).
 */
const LAYOUT =
  /^(?:all|width|height|min-|max-|inset|top|right|bottom|left|margin|padding|flex|grid|gap|border-width|font-size|line-height)/;

/** One spelling per value: single spaces, `0.10` as `0.1`. */
const norm = (value: string) =>
  value
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .replace(/\d*\.\d+/g, (n) => String(Number(n)));

const list = (value: string) => norm(value).split(/\s*,\s*/);

/** A CSS time in milliseconds: `120ms` and `.12s` are both 120. */
const ms = (value: string) => {
  const m = /^([\d.]+)(ms|s)$/.exec(value.trim());
  if (!m) throw new Error(`not a CSS time: ${value}`);
  return Math.round(Number(m[1]) * (m[2] === "s" ? 1000 : 1));
};

/** A cubic-bezier's progress at time `x`, solved for its parameter. */
function bezier(value: string) {
  const m =
    /^cubic-bezier\(\s*([\d.-]+)\s*,\s*([\d.-]+)\s*,\s*([\d.-]+)\s*,\s*([\d.-]+)\s*\)$/.exec(
      value,
    );
  if (!m) throw new Error(`not a CSS cubic-bezier: ${value}`);
  const [x1, y1, x2, y2] = m.slice(1).map(Number);
  const at = (t: number, a: number, b: number) =>
    3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t ** 2 * b + t ** 3;
  const samples = Array.from({ length: 2001 }, (_, i) => i / 2000).map((t) => ({
    x: at(t, x1, x2),
    y: at(t, y1, y2),
  }));
  return {
    progressAt: (x: number) =>
      samples.reduce((best, s) =>
        Math.abs(s.x - x) < Math.abs(best.x - x) ? s : best,
      ).y,
    peak: Math.max(...samples.map((s) => s.y)),
    floor: Math.min(...samples.map((s) => s.y)),
  };
}

const byName = (tokens: Named[]) =>
  Object.fromEntries(tokens.map((t) => [t.name, t.value]));

describe("the motion tokens in tokens.json", () => {
  it("given the motion standard > then four durations: micro 120, small 200, medium 280 and page 360 ms at most", () => {
    expect(byName(durations)).toEqual({
      "duration-micro": "120ms",
      "duration-small": "200ms",
      "duration-medium": "280ms",
      "duration-page": "360ms",
    });
  });

  it("given the curves > then enter, exit and spring, each a CSS cubic-bezier, and nothing else is a motion token", () => {
    expect(curves.map((t) => t.name).sort()).toEqual([
      "ease-enter",
      "ease-exit",
      "ease-spring",
    ]);
    expect(motion).toHaveLength(durations.length + curves.length);
    for (const t of curves) expect(() => bezier(t.value), t.name).not.toThrow();
    for (const t of motion) expect(t.usage, `${t.name} usage`).toMatch(/\S/);
  });

  it("given the enter curve > then it is an emphasized decelerate: most of the way in the first quarter, never past the end", () => {
    const enter = bezier(byName(curves)["ease-enter"]);
    expect(enter.progressAt(0.25)).toBeGreaterThan(0.6);
    expect(enter.peak).toBeLessThanOrEqual(1);
    expect(enter.floor).toBeGreaterThanOrEqual(0);
  });

  it("given the exit curve > then it is a standard accelerate: a slow start, then away, never past the end", () => {
    const exit = bezier(byName(curves)["ease-exit"]);
    expect(exit.progressAt(0.5)).toBeLessThan(0.4);
    expect(exit.peak).toBeLessThanOrEqual(1);
    expect(exit.floor).toBeGreaterThanOrEqual(0);
  });

  it("given the spring curve > then it overshoots gently (1 to 5%) and settles on the end", () => {
    const spring = bezier(byName(curves)["ease-spring"]);
    expect(spring.peak).toBeGreaterThan(1.01);
    expect(spring.peak).toBeLessThan(1.05);
    expect(spring.progressAt(1)).toBeCloseTo(1, 5);
  });

  it("given the guide's copy of tokens.json > then it carries the same motion tokens", () => {
    expect(readTokens(guideTokensPath).motion).toEqual(
      readTokens(canvasTokensPath).motion,
    );
  });
});

describe("the motion utilities, as compiled CSS", () => {
  let root: Root;

  beforeAll(async () => {
    const source = `${readFileSync(globalsPath, "utf8")}\n@source inline("${UTILITIES.join(" ")}");\n`;
    // The plugin ships a looser type than postcss's own `AcceptedPlugin`;
    // this is the same object Next feeds postcss at build time. Optimised as
    // in a production build (unminified, so it reads): Lightning CSS turns
    // each utility's nested reduced-motion block into its own media rule.
    const plugin = tailwind({
      base: adminRoot,
      optimize: { minify: false },
    }) as AcceptedPlugin;
    const result = await postcss([plugin]).process(source, {
      from: globalsPath,
    });
    root = postcss.parse(result.css);
  }, 60_000);

  const reducedMedia = (node: Rule) => {
    for (let at = node.parent; at && at.type !== "root"; at = at.parent) {
      if (
        at.type === "atrule" &&
        (at as AtRule).name === "media" &&
        /prefers-reduced-motion:\s*reduce/.test((at as AtRule).params)
      ) {
        return true;
      }
    }
    return false;
  };

  /** Every rule for `.className`, in stylesheet order, split by the media. */
  const rulesFor = (className: string) => {
    const base: Rule[] = [];
    const reduced: Rule[] = [];
    root.walkRules((rule) => {
      if (!rule.selectors.some((s) => s.trim() === `.${className}`)) return;
      (reducedMedia(rule) ? reduced : base).push(rule);
    });
    return { base, reduced };
  };

  const value = (rule: Rule | undefined, prop: string) =>
    norm(
      rule?.nodes.find(
        (n): n is Declaration => n.type === "decl" && n.prop === prop,
      )?.value ?? "",
    );

  /** The theme's own value for a custom property, from the compiled `:root`. */
  const rootValue = (prop: string) => {
    let found = "";
    root.walkRules((rule) => {
      if (!rule.selectors.some((s) => s.trim() === ":root")) return;
      for (const n of rule.nodes) {
        if (n.type === "decl" && n.prop === prop) found = norm(n.value);
      }
    });
    return found;
  };

  /** Position in the compiled stylesheet: a later rule wins a tie. */
  const order = (rule: Rule) => {
    let index = -1;
    let i = 0;
    root.walkRules((r) => {
      if (r === rule) index = i;
      i += 1;
    });
    return index;
  };

  it("given globals.css > then its motion utilities are exactly the tokens' and transition-ggc", () => {
    const css = readFileSync(globalsPath, "utf8");
    const declared = [
      ...css.matchAll(/@utility\s+((?:duration|ease|transition)-ggc[\w-]*)/g),
    ].map((m) => m[1]);
    expect(declared.sort()).toEqual([...UTILITIES].sort());
    expect(UTILITIES).toHaveLength(8);
  });

  it.each(DURATION_UTILITIES)(
    "given .%s > then one rule sets the duration from its token, which the theme defines",
    (className) => {
      const name = className.replace("duration-ggc-", "");
      const { base } = rulesFor(className);
      expect(base, `.${className} base rules`).toHaveLength(1);
      expect(value(base[0], "transition-duration")).toBe(
        `var(--duration-ggc-${name})`,
      );
      expect(value(base[0], "--tw-duration")).toBe(
        `var(--duration-ggc-${name})`,
      );
      // Lightning CSS writes 120ms as .12s: compare the time, not the text.
      expect(ms(rootValue(`--duration-ggc-${name}`))).toBe(
        ms(byName(durations)[`duration-${name}`]),
      );
    },
  );

  it.each(CURVE_UTILITIES)(
    "given .%s > then one rule sets the curve from its token, which the theme defines",
    (className) => {
      const name = className.replace("ease-ggc-", "");
      const { base } = rulesFor(className);
      expect(base, `.${className} base rules`).toHaveLength(1);
      expect(value(base[0], "transition-timing-function")).toBe(
        `var(--easing-ggc-${name})`,
      );
      expect(value(base[0], "--tw-ease")).toBe(`var(--easing-ggc-${name})`);
      expect(rootValue(`--easing-ggc-${name}`)).toBe(
        norm(byName(curves)[`ease-${name}`]),
      );
    },
  );

  it("given .transition-ggc > then it transitions movement, opacity and colour, no layout, at small and enter unless told", () => {
    const { base } = rulesFor("transition-ggc");
    expect(base).toHaveLength(1);
    const props = list(value(base[0], "transition-property"));
    for (const prop of [...MOVEMENT, "opacity", "color", "background-color"]) {
      expect(props, prop).toContain(prop);
    }
    expect(props.filter((p) => LAYOUT.test(p))).toEqual([]);
    expect(value(base[0], "transition-duration")).toBe(
      "var(--tw-duration, var(--duration-ggc-small))",
    );
    expect(value(base[0], "transition-timing-function")).toBe(
      "var(--tw-ease, var(--easing-ggc-enter))",
    );
  });

  it.each(UTILITIES)(
    "given .%s > then it has one reduced-motion rule, after its base rule",
    (className) => {
      const { base, reduced } = rulesFor(className);
      expect(reduced, `.${className} reduced-motion rules`).toHaveLength(1);
      expect(order(reduced[0])).toBeGreaterThan(order(base[0]));
    },
  );

  it.each(DURATION_UTILITIES)(
    "given reduced motion and .%s > then the duration is the micro one, a short fade",
    (className) => {
      const [rule] = rulesFor(className).reduced;
      expect(value(rule, "transition-duration")).toBe(
        "var(--duration-ggc-micro)",
      );
      expect(value(rule, "--tw-duration")).toBe("var(--duration-ggc-micro)");
    },
  );

  it.each(CURVE_UTILITIES)(
    "given reduced motion and .%s > then the curve is linear: nothing overshoots",
    (className) => {
      const [rule] = rulesFor(className).reduced;
      expect(value(rule, "transition-timing-function")).toBe("linear");
      expect(value(rule, "--tw-ease")).toBe("linear");
    },
  );

  it("given reduced motion and .transition-ggc > then movement is no longer transitioned, and opacity still fades, short and linear", () => {
    const [rule] = rulesFor("transition-ggc").reduced;
    const props = list(value(rule, "transition-property"));
    expect(props).toContain("opacity");
    expect(props.filter((p) => MOVEMENT.includes(p))).toEqual([]);
    expect(value(rule, "transition-duration")).toBe(
      "var(--duration-ggc-micro)",
    );
    expect(value(rule, "transition-timing-function")).toBe("linear");
  });
});

describe("the Motion guide card", () => {
  const readme = () => readFileSync(resolve(cardDir, "README.md"), "utf8");
  const preview = () => readFileSync(resolve(cardDir, "preview.html"), "utf8");

  it("given the card > then it is a guide card with a preview", () => {
    expect(readme()).toMatch(/^# Motion\n/);
    expect(preview()).toMatch(/^<!-- @dsCard group="[^"]+" height=\d+ -->\n/);
  });

  it.each(motion.map((t) => t.name))(
    "given the %s token > then the preview plays it and the readme names it",
    (name) => {
      expect(preview()).toContain(`var(--${name},`);
      expect(readme()).toContain(`\`${name}\``);
    },
  );

  it.each(UTILITIES)(
    "given the %s utility > then the readme says when to use it",
    (className) => {
      expect(readme()).toContain(`\`${className}\``);
    },
  );

  it("given reduced motion > then the readme and the preview both say what happens", () => {
    expect(readme()).toMatch(/reduced motion/i);
    expect(preview()).toMatch(/reduced motion/i);
  });
});
