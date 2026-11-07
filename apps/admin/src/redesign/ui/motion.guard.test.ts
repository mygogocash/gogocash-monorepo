import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The `motion` library's lazy-loading contract in apps/admin (#5709 M2). The
 * founder approved the dependency on 7 Nov 2026 on the condition that it is
 * loaded lazily where possible. One MotionRoot at the frame's root holds the
 * only `MotionConfig` and `LazyMotion`; motion's features are a chunk of their
 * own that only MotionRoot asks for, through `import()`; the kit draws with
 * the light `m` component, never the full `motion` one, which would pull every
 * feature into the page's first load; and `framer-motion` is never imported
 * by its old name.
 */

const srcDir = resolve(__dirname, "../..");

const sources = () =>
  (readdirSync(srcDir, { recursive: true, encoding: "utf8" }) as string[])
    .filter((p) => /\.tsx?$/.test(p) && !/\.test\.tsx?$/.test(p))
    .map((p) => ({ path: p, text: readFileSync(resolve(srcDir, p), "utf8") }));

/** Each `import … from "<module>"` statement's named bindings, per file. */
function importsOf(text: string, module: string): string[][] {
  const found: string[][] = [];
  const pattern = new RegExp(
    `import\\s*(?:type\\s*)?(\\{[^}]*\\}|\\*\\s*as\\s*\\w+|\\w+)\\s*from\\s*["']${module.replace(/[/]/g, "\\/")}["']`,
    "g",
  );
  for (const m of text.matchAll(pattern)) {
    found.push(
      m[1]
        .replace(/[{}]/g, "")
        .split(",")
        .map((name) => name.trim().replace(/^type\s+/, ""))
        .filter(Boolean),
    );
  }
  return found;
}

/**
 * The only paths of the library admin source may load: `motion/react` for
 * the root, AnimatePresence and the hooks, and `motion/react-m` for the light
 * `m` parts. `motion/react-client` is the full `motion` part under other
 * names, and the bare `motion` and `framer-motion` paths bring the rest.
 */
const ALLOWED_MOTION_PATHS = new Set(["motion/react", "motion/react-m"]);

/**
 * Every way a source names the full `motion` component or a path of the
 * library outside ALLOWED_MOTION_PATHS (review round 1, L2): a static or
 * type import, an `export … from`, a side-effect import, `import()` or
 * `require()` of any `motion` or `framer-motion` path; the `motion` binding
 * from any of them; and a namespace import's `.motion` member.
 */
function motionBreaches(text: string): string[] {
  const breaches: string[] = [];
  const pathPattern =
    /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)["']((?:framer-)?motion(?:\/[^"']*)?)["']/g;
  for (const match of text.matchAll(pathPattern)) {
    if (!ALLOWED_MOTION_PATHS.has(match[1])) {
      breaches.push(`path ${match[1]}`);
    }
  }
  const named =
    /\b(?:import|export)\s*(?:type\s*)?\{([^}]*)\}\s*from\s*["'](?:framer-)?motion(?:\/[^"']*)?["']/g;
  for (const match of text.matchAll(named)) {
    const names = match[1]
      .split(",")
      .map((name) => name.trim().replace(/^type\s+/, ""));
    if (names.some((name) => /^motion(\s+as\s+\w+)?$/.test(name))) {
      breaches.push("the motion binding");
    }
  }
  const namespace =
    /\bimport\s*\*\s*as\s*(\w+)\s*from\s*["'](?:framer-)?motion(?:\/react)?["']/g;
  for (const match of text.matchAll(namespace)) {
    const member = new RegExp(
      `\\b${match[1]}\\s*(?:\\.\\s*motion\\b|\\[\\s*["']motion["']\\s*\\])`,
    );
    if (member.test(text)) breaches.push(`${match[1]}.motion`);
  }
  return breaches;
}

const where = (names: (p: { path: string; text: string }) => boolean) =>
  sources()
    .filter(names)
    .map((s) => s.path)
    .sort();

describe("the full-motion detector (review round 1, L2)", () => {
  it.each([
    [`import { motion } from "motion/react";`, "the named binding"],
    [`import { motion as M } from "motion/react";`, "a renamed binding"],
    [
      `import { AnimatePresence, motion } from "motion/react";`,
      "a binding beside others",
    ],
    [`export { motion } from "motion/react";`, "a re-export"],
    [`import { div } from "motion/react-client";`, "react-client"],
    [
      `import * as MC from "motion/react-client";`,
      "react-client as a namespace",
    ],
    [`import "motion/react-client";`, "a side-effect import"],
    [`const C = await import("motion/react-client");`, "import()"],
    [`const C = require("motion/react-client");`, "require()"],
    [`import { animate } from "motion";`, "the bare path"],
    [`import { motion } from "framer-motion";`, "framer-motion"],
    [`import { m } from "framer-motion/m";`, "a framer-motion path"],
    [
      `import * as M from "motion/react";\nconst x = <M.motion.div />;`,
      "a namespace's motion member",
    ],
    [
      `import * as M from "motion/react";\nconst P = M["motion"];`,
      "a namespace's motion member by name",
    ],
  ])("given %s (%s) > then it is a breach", (source) => {
    expect(motionBreaches(source)).not.toEqual([]);
  });

  it.each([
    [`import * as m from "motion/react-m";\nconst x = <m.div />;`],
    [`import { AnimatePresence, useIsPresent } from "motion/react";`],
    [`import * as M from "motion/react";\nconst x = M.AnimatePresence;`],
    [`import { motionFeatures } from "./motionFeatures";`],
    [`import MotionRoot from "../ui/MotionRoot";`],
  ])("given %s > then it is allowed", (source) => {
    expect(motionBreaches(source)).toEqual([]);
  });
});

describe("motion's lazy-loading contract", () => {
  it("given every admin source > then none imports framer-motion by its old name", () => {
    expect(
      where(({ text }) =>
        /(?:from\s*|import\s*\(\s*|require\s*\(\s*)["']framer-motion/.test(
          text,
        ),
      ),
    ).toEqual([]);
  });

  it("given every admin source > then none loads the full motion component or a library path beyond motion/react and motion/react-m", () => {
    expect(
      sources()
        .map(({ path, text }) => ({ path, breaches: motionBreaches(text) }))
        .filter(({ breaches }) => breaches.length > 0),
    ).toEqual([]);
  });

  it("given every admin source > then only the features chunk names motion's feature bundles", () => {
    expect(
      where(({ text }) =>
        importsOf(text, "motion/react").some((names) =>
          names.some((name) => /^dom(Animation|Max|Min)\b/.test(name)),
        ),
      ),
    ).toEqual(["redesign/ui/motionFeatures.ts"]);
  });

  it("given every admin source > then only MotionRoot asks for the features chunk, and only through import()", () => {
    expect(
      where(({ text }) => /["']\.\/motionFeatures["']/.test(text)),
    ).toEqual(["redesign/ui/MotionRoot.tsx"]);
    const root = readFileSync(
      resolve(srcDir, "redesign/ui/MotionRoot.tsx"),
      "utf8",
    );
    expect(root).toMatch(/import\(\s*["']\.\/motionFeatures["']\s*\)/);
    expect(root).not.toMatch(/from\s*["']\.\/motionFeatures["']/);
  });

  it("given every admin source > then MotionRoot holds the only MotionConfig and LazyMotion", () => {
    expect(
      where(({ text }) => /<(MotionConfig|LazyMotion)\b/.test(text)),
    ).toEqual(["redesign/ui/MotionRoot.tsx"]);
    const root = readFileSync(
      resolve(srcDir, "redesign/ui/MotionRoot.tsx"),
      "utf8",
    );
    expect(root).toMatch(/<MotionConfig\s+reducedMotion="user"/);
    expect(root).toMatch(/<LazyMotion[^>]*\bstrict\b/);
  });

  it("given the frame > then MotionRoot wraps it, so every page in it gets the kit's motion", () => {
    const frame = readFileSync(
      resolve(srcDir, "redesign/frame/AdminFrame.tsx"),
      "utf8",
    );
    expect(frame).toMatch(
      /import MotionRoot(?:, \{[^}]*\})? from "\.\.\/ui\/MotionRoot";/,
    );
    expect(frame).toMatch(/return \(\s*(?:\/\/[^\n]*\n\s*)*<MotionRoot>/);
  });
});
