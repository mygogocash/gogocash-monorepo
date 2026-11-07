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

const where = (names: (p: { path: string; text: string }) => boolean) =>
  sources()
    .filter(names)
    .map((s) => s.path)
    .sort();

describe("motion's lazy-loading contract", () => {
  it("given every admin source > then none imports framer-motion by its old name", () => {
    expect(where(({ text }) => /from\s*["']framer-motion/.test(text))).toEqual(
      [],
    );
  });

  it("given every admin source > then none imports the full motion component, only the light m one", () => {
    expect(
      where(({ text }) =>
        importsOf(text, "motion/react").some((names) =>
          names.some((name) => /^motion(\s+as\s+\w+)?$/.test(name)),
        ),
      ),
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
