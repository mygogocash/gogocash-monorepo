import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * If the scale already has this exact value, use the scale.
 *
 * This is deliberately NARROW. The app hand-types 38 distinct shadow values
 * and 37 of them match no level — those are bespoke looks, and converting one
 * would CHANGE it, which is a design decision and not a guard's to force. The
 * rule here fires only where a literal is character-for-character a level that
 * already exists, because that is not a design choice, it is a duplicate.
 *
 * Why it matters beyond tidiness: `elevationCss` resolves per palette, and a
 * hand-typed light value is used unchanged on dark, where a faint black shadow
 * is no shadow at all. `profileSurfaceMobile` read flat on dark for exactly
 * this reason.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(testDir, "..");
const elevation = fs.readFileSync(
  path.join(srcRoot, "theme/elevation.ts"),
  "utf8",
);

/** The light palette's levels, in the CSS form `elevationCss` emits. */
function lightLevels(): Map<string, string> {
  const block = /LIGHT_SHADOWS[\s\S]*?\n\};/.exec(elevation);
  if (!block) throw new Error("LIGHT_SHADOWS not found");
  const out = new Map<string, string>();
  const entry =
    /(\w+): \{\s*shadowOffset: \{ width: (-?\d+), height: (-?\d+) \},\s*shadowOpacity: ([\d.]+),\s*shadowRadius: (\d+),/g;
  let match: RegExpExecArray | null;
  while ((match = entry.exec(block[0]))) {
    const [, name, width, height, opacity, radius] = match;
    out.set(
      `${width}px ${height}px ${radius}px rgba(0, 0, 0, ${opacity})`,
      name,
    );
  }
  return out;
}

const levels = lightLevels();

/** `0 4px 10px rgba(0, 0, 0, 0.1)` and `0px 4px 10px ...` are the same shadow. */
function normalise(value: string): string {
  return value.replace(/^0 /, "0px ").replace(/\s+/g, " ").trim();
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, item.name);
    if (item.isDirectory()) {
      if (item.name === "__tests__" || item.name === "test-support") continue;
      out.push(...walk(full));
    } else if (/\.tsx?$/.test(item.name)) out.push(full);
  }
  return out;
}

/**
 * Sites that cannot call `elevationCss` because they have no theme in scope.
 * Recorded, not ignored: a new one fails here and gets a deliberate answer.
 */
const NO_THEME_IN_SCOPE = new Set([
  // A module-level const, outside any `createStyles(colors)` factory.
  "components/CustomerDesktopBrandLink.tsx",
]);

describe("hand-typed shadows", () => {
  it("knows the levels it is comparing against", () => {
    // Without this a rename empties the map and every check below passes.
    expect(levels.size).toBeGreaterThanOrEqual(3);
    expect([...levels.values()]).toContain("raised");
  });

  it("never restate a level the elevation scale already defines", () => {
    const duplicates: string[] = [];
    for (const file of walk(srcRoot)) {
      const rel = path.relative(srcRoot, file);
      if (NO_THEME_IN_SCOPE.has(rel)) continue;
      const source = fs.readFileSync(file, "utf8");
      for (const match of source.matchAll(/boxShadow:\s*"([^"]+)"/g)) {
        const level = levels.get(normalise(match[1]));
        if (level) duplicates.push(`${rel} restates "${level}"`);
      }
    }
    expect(duplicates).toEqual([]);
  });
});
