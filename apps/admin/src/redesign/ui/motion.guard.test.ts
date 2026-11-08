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

/**
 * The only paths of the library admin source may load: `motion/react` for
 * the root, AnimatePresence and the hooks, and `motion/react-m` for the light
 * `m` parts. `motion/react-client` is the full `motion` part under other
 * names, and the bare `motion` and `framer-motion` paths bring the rest.
 */
const ALLOWED_MOTION_PATHS = new Set(["motion/react", "motion/react-m"]);

/** A quote around a path: `"`, `'`, or a backtick with no `${…}` inside. */
const QUOTE = String.raw`["'\x60]`;
/** A path's own characters: anything but a quote or a `${`'s dollar. */
const PATH_CHAR = String.raw`[^"'\x60$]`;
/** Any path of the library, quoted: `motion`, `motion/…`, `framer-motion`, `framer-motion/…`. */
const MOTION_PATH = String.raw`${QUOTE}(?:framer-)?motion(?:\/${PATH_CHAR}*)?${QUOTE}`;
/**
 * The bracket of `import(` or `require(` up to the path, past any comments
 * there, such as `/* webpackChunkName: … *\/` (review round 3, L4).
 */
const CALL_OPEN = String.raw`\s*\(\s*(?:\/\*[\s\S]*?\*\/\s*|\/\/[^\n]*\n\s*)*`;
/** `import("<a motion path>")` or `require("<a motion path>")`. */
const MOTION_LOAD = String.raw`(?:\bimport|\brequire)${CALL_OPEN}${MOTION_PATH}\s*\)`;
/** Reading the `motion` member: `.motion`, `?.motion`, `["motion"]` or `?.["motion"]`. */
const MOTION_MEMBER = String.raw`\s*(?:\??\.\s*motion\b|(?:\?\.)?\s*\[\s*["'\x60]motion["'\x60]\s*\])`;

/**
 * Whether a `{ … }` list of import names or destructured keys takes `motion`
 * (`motion`, `motion as M`, `motion: M`, `motion = …`), and the name a
 * `...rest` element gathers the remaining members under, if any.
 */
function motionIn(list: string): { takes: boolean; rest: string | null } {
  const names = list
    .split(",")
    .map((name) => name.trim().replace(/^type\s+/, ""));
  return {
    takes: names.some((name) =>
      /^["']?motion["']?\s*(?:\bas\b|:|=|$)/.test(name),
    ),
    rest:
      names.map((name) => /^\.\.\.\s*(\w+)$/.exec(name)?.[1]).find(Boolean) ??
      null,
  };
}

/**
 * Every way a source names the full `motion` component or a path of the
 * library outside ALLOWED_MOTION_PATHS (review rounds 1 and 2, L2 and L3): a
 * static or type import, an `export … from`, an `export *`, a side-effect
 * import, `import()` or `require()` of any `motion` or `framer-motion` path;
 * the `motion` binding from any of them, destructured from `import()`,
 * `require()` or their `.then`; and the `.motion` member of anything that
 * holds the whole module: a namespace import, a binding of `import()` or
 * `require()`, a `...rest` of one, or the call itself.
 */
function motionBreaches(text: string): string[] {
  const breaches: string[] = [];
  const pathPattern = new RegExp(
    String.raw`(?:\bfrom\s*|\bimport${CALL_OPEN}|\brequire${CALL_OPEN}|\bimport\s+)${QUOTE}((?:framer-)?motion(?:\/${PATH_CHAR}*)?)${QUOTE}`,
    "g",
  );
  for (const match of text.matchAll(pathPattern)) {
    if (!ALLOWED_MOTION_PATHS.has(match[1])) {
      breaches.push(`path ${match[1]}`);
    }
  }
  // `export *` hands on every member, `motion` among them.
  if (
    new RegExp(String.raw`\bexport\s*\*[^;'"]*?\bfrom\s*${MOTION_PATH}`).test(
      text,
    )
  ) {
    breaches.push("export * of the library");
  }
  // Names that hold the whole module.
  const wholes = new Set<string>();
  const takesFrom = (list: string, where: string) => {
    const { takes, rest } = motionIn(list);
    if (takes) breaches.push(`the motion binding (${where})`);
    if (rest) wholes.add(rest);
  };
  const named = new RegExp(
    String.raw`\b(?:import|export)\s*(?:type\s*)?\{([^}]*)\}\s*from\s*${MOTION_PATH}`,
    "g",
  );
  for (const match of text.matchAll(named)) takesFrom(match[1], "import");
  const namespace = new RegExp(
    String.raw`\bimport\s*\*\s*as\s*(\w+)\s*from\s*${MOTION_PATH}`,
    "g",
  );
  for (const match of text.matchAll(namespace)) wholes.add(match[1]);
  // const M = await import("motion/react"), const M = require("motion/react"),
  // and M = await import("motion/react") after `let M;` (review round 3, L4).
  const bound = new RegExp(
    String.raw`\b(\w+)\s*=\s*(?:await\s+)?${MOTION_LOAD}`,
    "g",
  );
  for (const match of text.matchAll(bound)) wholes.add(match[1]);
  // const { motion } = await import("motion/react").
  const destructured = new RegExp(
    String.raw`\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*(?:await\s+)?${MOTION_LOAD}`,
    "g",
  );
  for (const match of text.matchAll(destructured))
    takesFrom(match[1], "import()");
  // import("motion/react").then(({ motion }) => …) or .then((M) => M.motion).
  const thenParam = String.raw`${MOTION_LOAD}\s*\.\s*then\s*\(\s*(?:async\s+)?(?:function\b\s*\w*\s*)?`;
  for (const match of text.matchAll(
    new RegExp(String.raw`${thenParam}\(\s*\{([^}]*)\}`, "g"),
  )) {
    takesFrom(match[1], "import().then");
  }
  for (const match of text.matchAll(
    new RegExp(String.raw`${thenParam}\(?\s*(\w+)\s*\)?\s*(?:=>|\{)`, "g"),
  )) {
    wholes.add(match[1]);
  }
  // (await import("motion/react")).motion, require("motion/react").motion.
  if (new RegExp(String.raw`${MOTION_LOAD}\s*\)?${MOTION_MEMBER}`).test(text)) {
    breaches.push("the motion member of import() or require()");
  }
  for (const name of wholes) {
    if (new RegExp(String.raw`\b${name}${MOTION_MEMBER}`).test(text)) {
      breaches.push(`${name}.motion`);
    }
    // M[k], M?.[pick()]: a member named by anything but a plain string may
    // be `motion` (review round 3, L4).
    if (
      new RegExp(
        String.raw`\b${name}\s*(?:\?\.)?\s*\[(?!\s*${QUOTE}\w*${QUOTE}\s*\])`,
      ).test(text)
    ) {
      breaches.push(`a computed member of ${name}`);
    }
    // const { motion } = M, for any M that holds the whole module.
    for (const match of text.matchAll(
      new RegExp(
        String.raw`\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*${name}\b`,
        "g",
      ),
    )) {
      if (motionIn(match[1]).takes) breaches.push(`motion from ${name}`);
    }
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
    [
      `import * as M from "motion/react";\nconst P = M?.motion;`,
      "a namespace's motion member through ?.",
    ],
    [
      `import * as M from "motion/react";\nconst { motion } = M;`,
      "motion destructured from a namespace import",
    ],
    [
      `const { motion } = await import("motion/react");`,
      "motion destructured from import() (review round 2, L3)",
    ],
    [
      `const { AnimatePresence, motion: M } = await import("motion/react");`,
      "motion renamed in a destructure of import()",
    ],
    [
      `const { motion } = require("motion/react");`,
      "motion destructured from require()",
    ],
    [
      `const M = await import("motion/react");\nconst x = <M.motion.div />;`,
      "a namespace taken from import() (review round 2, L3)",
    ],
    [
      `const M = require("motion/react");\nconst P = M["motion"];`,
      "a namespace taken from require()",
    ],
    [
      `const M = await import("motion/react");\nconst { motion } = M;`,
      "motion destructured from a namespace taken from import()",
    ],
    [
      `const { AnimatePresence, ...rest } = await import("motion/react");\nconst x = <rest.motion.div />;`,
      "the rest of a destructured import()",
    ],
    [
      `const P = (await import("motion/react")).motion;`,
      "the motion member straight off import()",
    ],
    [
      `const P = require("motion/react").motion;`,
      "the motion member straight off require()",
    ],
    [
      `import("motion/react").then(({ motion }) => motion);`,
      "motion destructured in import().then",
    ],
    [
      `import("motion/react").then((M) => M.motion);`,
      "a namespace taken in import().then",
    ],
    [`export * from "motion/react";`, "export * (review round 2, L3)"],
    [`export * as M from "motion/react";`, "export * as a namespace"],
    [`export * from "framer-motion";`, "export * of framer-motion"],
    [
      `const C = await import(/* webpackChunkName: "m" */ "motion/react-client");`,
      "a comment inside import() (review round 3, L4)",
    ],
    [
      `const C = require(// the client\n  "motion/react-client");`,
      "a line comment inside require()",
    ],
    ["const C = await import(`motion/react-client`);", "a path in backticks"],
    ["const F = require(`framer-motion`);", "framer-motion in backticks"],
    [
      `let M;\nM = await import("motion/react");\nconst D = M.motion.div;`,
      "a namespace assigned from import() after its declaration",
    ],
    [
      `import * as M from "motion/react";\nconst k = "motion";\nconst D = M[k].div;`,
      "a computed member of a namespace",
    ],
    [
      `const M = await import("motion/react");\nconst D = M?.[pick()];`,
      "a computed member through ?. of a namespace taken from import()",
    ],
  ])("given %s (%s) > then it is a breach", (source) => {
    expect(motionBreaches(source)).not.toEqual([]);
  });

  it.each([
    [`import * as m from "motion/react-m";\nconst x = <m.div />;`],
    [`import { AnimatePresence, useIsPresent } from "motion/react";`],
    [`import * as M from "motion/react";\nconst x = M.AnimatePresence;`],
    [`import * as M from "motion/react";\nconst { AnimatePresence } = M;`],
    [`import { motionFeatures } from "./motionFeatures";`],
    [`import MotionRoot from "../ui/MotionRoot";`],
    [`const { AnimatePresence } = await import("motion/react");`],
    [`const M = await import("motion/react");\nconst x = M.AnimatePresence;`],
    [`const M = await import("motion/react");\nconst { AnimatePresence } = M;`],
    [`const mm = await import("motion/react-m");\nconst x = <mm.div />;`],
    [`import("motion/react").then(({ AnimatePresence }) => AnimatePresence);`],
    [`import("motion/react").then((M) => M.AnimatePresence);`],
    [`const { motionValue } = await import("motion/react");`],
    [`export { AnimatePresence } from "motion/react";`],
    [`export * from "./motionTokens";`],
    [`const f = import(/* webpackChunkName: "motion" */ "./motionFeatures");`],
    ["const { AnimatePresence } = await import(`motion/react`);"],
    [`import * as M from "motion/react";\nconst P = M["AnimatePresence"];`],
    [`let M;\nM = await import("motion/react");\nconst P = M.AnimatePresence;`],
    [`const rows = list[index];\nconst same = a == b;`],
  ])("given %s > then it is allowed", (source) => {
    expect(motionBreaches(source)).toEqual([]);
  });
});

describe("motion's lazy-loading contract", () => {
  it("given every admin source > then none imports framer-motion by its old name", () => {
    const oldName = new RegExp(
      String.raw`(?:from\s*|\bimport${CALL_OPEN}|\brequire${CALL_OPEN})${QUOTE}framer-motion`,
    );
    expect(where(({ text }) => oldName.test(text))).toEqual([]);
  });

  it("given every admin source > then none loads the full motion component or a library path beyond motion/react and motion/react-m", () => {
    expect(
      sources()
        .map(({ path, text }) => ({ path, breaches: motionBreaches(text) }))
        .filter(({ breaches }) => breaches.length > 0),
    ).toEqual([]);
  });

  it("given every admin source > then only the features chunk names motion's feature bundles, by any route: a static import, import(), require() or a member (review round 2, L3 sibling)", () => {
    expect(
      where(({ text }) => /\bdom(?:Animation|Max|Min)\b/.test(text)),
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
