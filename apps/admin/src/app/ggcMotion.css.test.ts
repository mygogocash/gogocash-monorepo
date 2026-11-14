import { readdirSync, readFileSync } from "node:fs";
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
 * reduced-motion rule, after its base rule: durations fall to the micro
 * duration, curves to linear, and `transition-ggc` stops transitioning
 * transform, translate, scale and rotate. Only `transition-ggc` stops
 * movement (#5709 review round 1, L1): Tailwind's own moving transitions keep
 * transform, so the redesign scan below asks each of them for
 * `motion-reduce:transition-none`.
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
 * Paint-heavy properties: a shadow or a filter repaints on every frame, which
 * the card's 60 fps budget cannot afford (#5709 review round 1, L4).
 */
const PAINT_HEAVY = ["box-shadow", "filter", "backdrop-filter", "text-shadow"];

/**
 * Tailwind's own property utilities that keep transform in their list, so an
 * element on them still slides under reduced motion, on any duration
 * (#5709 review round 1, L1).
 */
const TAILWIND_MOVING = [
  "transition",
  "transition-all",
  "transition-transform",
];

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
  it("given the motion standard > then four durations: micro 120, small 200, medium 280 and page 360 ms", () => {
    expect(byName(durations)).toMatchObject({
      "duration-micro": "120ms",
      "duration-small": "200ms",
      "duration-medium": "280ms",
      "duration-page": "360ms",
    });
  });

  /**
   * The owner's pick of 14 Nov 2026, "Like the app": the customer app's own
   * timings (apps/app/src/theme/motion.ts), from a 90 ms press to a 460 ms
   * toast settle, the longest motion in the admin.
   */
  it("given the owner's 14 Nov pick > then the app's timings: press 90, glide 220, release 290, fold 300 and drop 460 ms, and nothing else", () => {
    expect(byName(durations)).toEqual({
      "duration-micro": "120ms",
      "duration-small": "200ms",
      "duration-medium": "280ms",
      "duration-page": "360ms",
      "duration-press": "90ms",
      "duration-glide": "220ms",
      "duration-release": "290ms",
      "duration-fold": "300ms",
      "duration-drop": "460ms",
    });
  });

  it("given the curves > then enter, exit, spring and glide, each a CSS cubic-bezier, settle a CSS linear(), and nothing else is a motion token", () => {
    expect(curves.map((t) => t.name).sort()).toEqual([
      "ease-enter",
      "ease-exit",
      "ease-glide",
      "ease-settle",
      "ease-spring",
    ]);
    expect(motion).toHaveLength(durations.length + curves.length);
    for (const t of curves.filter((c) => c.name !== "ease-settle")) {
      expect(() => bezier(t.value), t.name).not.toThrow();
    }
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

  it("given the settle curve > then it is the app's critically damped spring: it starts at 0, only rises, and lands on 1 without passing it", () => {
    const stops = /^linear\((.*)\)$/
      .exec(norm(byName(curves)["ease-settle"]))?.[1]
      ?.split(/\s*,\s*/)
      .map(Number);
    expect(stops, "ease-settle stops").toBeDefined();
    expect(stops?.[0]).toBe(0);
    expect(stops?.at(-1)).toBe(1);
    for (const [i, stop] of (stops ?? []).entries()) {
      expect(stop).toBeLessThanOrEqual(1);
      if (i > 0) expect(stop).toBeGreaterThan(stops?.[i - 1] ?? 0);
    }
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
    const source = `${readFileSync(globalsPath, "utf8")}\n@source inline("${[...UTILITIES, ...TAILWIND_MOVING].join(" ")}");\n`;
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
    expect(UTILITIES).toHaveLength(15);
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
    // A focus ring is outline-color. Listing it would fade the ring in (#5709 M3).
    expect(props).not.toContain("outline-color");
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
    // The reduced list is a property list of its own: layout stays out of it
    // too (#5709 review round 1, L3).
    expect(props.filter((p) => LAYOUT.test(p))).toEqual([]);
    expect(props).not.toContain("outline-color");
    expect(value(rule, "transition-duration")).toBe(
      "var(--duration-ggc-micro)",
    );
    expect(value(rule, "transition-timing-function")).toBe("linear");
  });

  it("given .transition-ggc, with or without reduced motion > then it never transitions a shadow or a filter, which repaint every frame", () => {
    const { base, reduced } = rulesFor("transition-ggc");
    for (const rule of [...base, ...reduced]) {
      const props = list(value(rule, "transition-property"));
      expect(props.filter((p) => PAINT_HEAVY.includes(p))).toEqual([]);
    }
  });

  /**
   * The fact the guide states (#5709 review round 1, L1): the kit's durations
   * and curves shorten and straighten motion, but they do not choose what
   * transitions. Tailwind's own transitions keep transform in their list and
   * have no reduced-motion rule, so only `transition-ggc` stops movement.
   */
  it.each(TAILWIND_MOVING)(
    "given reduced motion and Tailwind's .%s > then transform is still transitioned: only transition-ggc stops movement",
    (className) => {
      const { base, reduced } = rulesFor(className);
      expect(base, `.${className} base rules`).toHaveLength(1);
      // `transition-all` lists `all`, which transform is part of.
      const props = list(value(base[0], "transition-property"));
      expect(
        props.filter((p) => p === "transform" || p === "all"),
      ).toHaveLength(1);
      expect(reduced, `.${className} reduced-motion rules`).toEqual([]);
    },
  );
});

/**
 * A Tailwind property-list class, behind any variant: `transition-all`,
 * `transition-transform`, or an arbitrary list such as `transition-[transform]`
 * or `transition-[translate,opacity]` (group 1 holds the list).
 */
const TRANSITION_CLASS =
  /(?<![\w$@/.:[\]!-])(?:[^\s"'`{}]*:)?!?transition-(?:all|transform|\[([^\]\s]+)\])!?(?![\w[\]-])/g;
const TURNED_OFF = /(?<![\w-])motion-reduce:transition-none(?![\w-])/;

/** The names in an arbitrary list that move an element. */
const MOVING_NAMES = new Set(["all", ...MOVEMENT]);

/**
 * The classes on one source line that keep moving an element under reduced
 * motion, and whether the line turns them off (`motion-reduce:transition-none`).
 * An arbitrary list moves when it names all, transform, translate, scale or
 * rotate (`transition-[opacity]` does not). Behind `motion-safe:` a class runs
 * only when no reduction is asked for.
 */
function movingTransitions(line: string) {
  const moving = [...line.matchAll(TRANSITION_CLASS)]
    .filter(
      ([, list]) =>
        list === undefined ||
        list.split(/[,_]/).some((name) => MOVING_NAMES.has(name)),
    )
    .map((m) => m[0])
    .filter((className) => !className.includes("motion-safe:"));
  return { moving, off: TURNED_OFF.test(line) };
}

/**
 * The matcher on its own (#5709 review round 2, L2): the tree holds no
 * `transition-all` and no `motion-safe:` today, so only these rows keep those
 * branches honest.
 */
describe("the moving-transition matcher", () => {
  it.each([
    ['className="transition-transform"', ["transition-transform"], false],
    [
      'className="transition-all duration-ggc-small"',
      ["transition-all"],
      false,
    ],
    [
      'className="transition-transform motion-reduce:transition-none"',
      ["transition-transform"],
      true,
    ],
    ['className="hover:transition-all!"', ["hover:transition-all!"], false],
    ['className="motion-safe:transition-transform"', [], false],
    ['className="motion-safe:transition-all"', [], false],
    ['className="transition-[transform]"', ["transition-[transform]"], false],
    [
      'className="transition-[translate,opacity]"',
      ["transition-[translate,opacity]"],
      false,
    ],
    [
      'className="md:transition-[opacity,scale] motion-reduce:transition-none"',
      ["md:transition-[opacity,scale]"],
      true,
    ],
    ['className="transition-[rotate]"', ["transition-[rotate]"], false],
    ['className="transition-[all]"', ["transition-[all]"], false],
    ['className="motion-safe:transition-[transform]"', [], false],
    ['className="transition-[opacity]"', [], false],
    ['className="transition-[color,background-color]"', [], false],
    ['className="transition-[transform-origin]"', [], false],
    [
      'className="transition-colors transition-opacity transition-ggc"',
      [],
      false,
    ],
    ["Members transition to the new plan.", [], false],
  ])("given %s > then moving %j, turned off %s", (line, moving, off) => {
    expect(movingTransitions(line)).toEqual({ moving, off });
  });
});

/**
 * Under src/redesign, an element moved by Tailwind's `transition-transform`,
 * `transition-all` or an arbitrary `transition-[…]` list that names movement
 * turns it off under reduced motion on the same line
 * (`motion-reduce:transition-none`), as the side panel and both switch thumbs
 * do (#5709 review round 1, L1). A bare `transition` is also an English word,
 * so this scan leaves it to review; the redesign uses none today.
 */
describe("Tailwind's moving transitions under src/redesign", () => {
  const redesignDir = resolve(adminRoot, "src/redesign");

  const sources = () =>
    (
      readdirSync(redesignDir, {
        recursive: true,
        encoding: "utf8",
      }) as string[]
    )
      .filter((p) => /\.tsx?$/.test(p) && !/\.test\.tsx?$/.test(p))
      .map((p) => ({
        path: p,
        text: readFileSync(resolve(redesignDir, p), "utf8"),
      }));

  it("given every page and kit file > then each moving transition is off under reduced motion", () => {
    const moving: string[] = [];
    const unreduced: string[] = [];
    for (const { path, text } of sources()) {
      text.split("\n").forEach((line, i) => {
        const found = movingTransitions(line);
        if (found.moving.length === 0) return;
        moving.push(`${path}:${i + 1}`);
        if (!found.off) unreduced.push(`${path}:${i + 1}`);
      });
    }
    // The scan finds what it is for: the side panel and the two switch thumbs.
    expect(moving).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^ui\/DetailPanel\.tsx:/),
        expect.stringMatching(/^sign-in-options\/ProviderSwitch\.tsx:/),
        expect.stringMatching(/^sponsors\/SponsorsPanels\.tsx:/),
      ]),
    );
    expect(unreduced).toEqual([]);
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

  /**
   * #5709 review round 1, L1: "every utility swaps movement for a short fade"
   * held only with `transition-ggc`. Each place that states the rule says
   * that only `transition-ggc` stops movement, and that Tailwind's own moving
   * transitions need `motion-reduce:transition-none`.
   */
  it("given reduced motion > then the readme says only transition-ggc stops movement, and what Tailwind's transitions need", () => {
    const section = readme()
      .split(/^## Reduced motion$/m)[1]
      ?.split(/^## /m)[0];
    expect(section, "the readme's Reduced motion section").toBeDefined();
    expect(section).not.toMatch(/every utility swaps movement/i);
    expect(section).toMatch(/only `transition-ggc` stops movement/i);
    for (const className of TAILWIND_MOVING) {
      expect(section).toContain(`\`${className}\``);
    }
    expect(section).toContain("`motion-reduce:transition-none`");
  });

  it("given reduced motion > then the preview, the guide and the tokens say movement stops only with transition-ggc", () => {
    expect(preview()).not.toMatch(/the kit's utilities fade/i);
    expect(preview()).toMatch(/only transition-ggc stops movement/i);
    const guide = readFileSync(
      resolve(repoRoot, "docs/design/admin-redesign/guide/README.md"),
      "utf8",
    );
    const motionParagraph = guide
      .split("\n")
      .find((line) => line.startsWith("**Motion.**"));
    expect(motionParagraph).toBeDefined();
    expect(motionParagraph).not.toMatch(/short fade everywhere/i);
    expect(motionParagraph).toMatch(/only `transition-ggc` stops movement/i);
    expect(motionParagraph).toContain("`motion-reduce:transition-none`");
    expect(readTokens(canvasTokensPath).motion?.note).toMatch(
      /only transition-ggc stops movement/,
    );
  });

  /**
   * #5709 review round 2, M1: on 7 Nov 2026 the founder chose an expressive
   * feel and approved the `motion` library for panels, dialogs, sheets, the
   * dock, lists and routes, with CSS kept for press and hover (card comment).
   * Later slices read these files, so each one that states the feel says so,
   * and none keeps the overridden default.
   */
  const guideMotionParagraph = () =>
    readFileSync(
      resolve(repoRoot, "docs/design/admin-redesign/guide/README.md"),
      "utf8",
    )
      .split("\n")
      .find((line) => line.startsWith("**Motion.**")) ?? "";
  const section = (heading: string) =>
    readme()
      .split(new RegExp(`^## ${heading}$`, "m"))[1]
      ?.split(/^## /m)[0] ?? "";

  it("given the founder's 7 Nov decision > then the card's Source line names it, and nothing still calls the feel subtle and fast", () => {
    const cardLine = section("Source")
      .split("\n")
      .find((line) => line.startsWith("- Card #5709"));
    expect(cardLine, "the Source line for card #5709").toBeDefined();
    expect(cardLine).toMatch(/7 Nov 2026/);
    expect(cardLine).toMatch(/expressive/i);
    expect(cardLine).toContain("`motion`");
    expect(cardLine).not.toMatch(/subtle and fast/i);
    expect(cardLine).not.toMatch(/defaults to/i);

    const intro = readme().split(/^## /m)[0];
    const [canvasNote, guideNote] = [canvasTokensPath, guideTokensPath].map(
      (path) => readTokens(path).motion?.note ?? "",
    );
    const states: [string, string][] = [
      ["the card's intro", intro],
      ["the guide's Motion paragraph", guideMotionParagraph()],
      ["the canvas tokens.json note", canvasNote],
      ["the guide tokens.json note", guideNote],
    ];
    for (const [where, text] of states) {
      expect(text, where).toMatch(/expressive/i);
      expect(text, where).toMatch(/`motion`|\bmotion library\b/);
    }
    for (const [where, text] of [
      ...states,
      ["the card", readme()],
      ["the preview", preview()],
    ]) {
      expect(text, where).not.toMatch(/subtle and fast/i);
    }
  });

  it("given How to write it > then panels, dialogs, sheets and the dock are built with motion from M2, and CSS keeps the press", () => {
    const howTo = section("How to write it");
    const bullets = howTo.split("\n").filter((line) => line.startsWith("- "));
    const motionBuilt = bullets.filter((line) =>
      /^- (?:A side panel|The dock indicator)/.test(line),
    );
    expect(motionBuilt).toHaveLength(2);
    for (const line of motionBuilt) {
      expect(line).toContain("`motion`");
      expect(line).toContain("M2");
      expect(line).not.toContain("transition-ggc");
    }
    expect(motionBuilt.join(" ")).toMatch(/dialog/);
    expect(motionBuilt.join(" ")).toMatch(/sheet/);
    // The old CSS recipe for a panel or a dialog is gone.
    expect(howTo).not.toContain("transition-ggc duration-ggc-medium");
    expect(bullets.find((line) => line.startsWith("- A press"))).toContain(
      "`transition-ggc",
    );

    const springRow =
      readme()
        .split("\n")
        .find((line) => line.startsWith("| `ease-spring`")) ?? "";
    expect(springRow).not.toBe("");
    if (/dock/i.test(springRow)) expect(springRow).toContain("`motion`");
    expect(readme()).toMatch(/spring parameters for `motion` come with M2/i);
  });
});
