import { readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/*
 * Two files in one directory that differ only by letter case are a portability
 * hazard: on a case-insensitive volume (macOS APFS by default) module resolvers
 * probe extensions in order and can land on the wrong one. That is exactly how
 * `productAccessGrantPicker.ts` (helpers) shadowed `ProductAccessGrantPicker.tsx`
 * (component) for knip on developer machines — the component was reported as an
 * unused file and its constant imports as unused exports — while Linux CI, being
 * case-sensitive, resolved them correctly and stayed green. The helpers module is
 * now `productAccessGrantSearch.ts`; this guard keeps the class of bug out.
 *
 * It compares stems (the name without its last extension), because the
 * resolver probes extensions: `CountUp.tsx` and `countUp.ts` clash on an
 * import of `./CountUp` even though their full names differ. Two files with
 * the same stem in the same case (`page.ts`, `page.tsx`) do not clash, but
 * two full names that differ only by case (`rules.ts`, `rules.TS`) still do.
 */

/** The name without its last extension: `countUp.test.ts` -> `countUp.test`. */
function stemOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

/**
 * Groups of names in one directory that clash on a case-insensitive file
 * system: their stems differ only by case, or their full names do.
 */
function caseCollisions(names: readonly string[]): string[][] {
  const byStem = new Map<string, string[]>();
  for (const name of names) {
    const key = stemOf(name).toLowerCase();
    byStem.set(key, [...(byStem.get(key) ?? []), name]);
  }
  return [...byStem.values()].filter(
    (group) =>
      new Set(group.map(stemOf)).size > 1 ||
      new Set(group.map((name) => name.toLowerCase())).size < group.length,
  );
}

const adminSrc = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

describe("case collision check", () => {
  it("flags names whose stems differ only by case, whatever their extensions", () => {
    expect(caseCollisions(["CountUp.tsx", "countUp.ts"])).toEqual([
      ["CountUp.tsx", "countUp.ts"],
    ]);
    expect(caseCollisions(["Toast.tsx", "toast.tsx"])).toHaveLength(1);
  });

  it("flags full names that differ only by case, even with one stem", () => {
    expect(caseCollisions(["rules.ts", "rules.TS"])).toEqual([
      ["rules.ts", "rules.TS"],
    ]);
  });

  it("lets the same stem in the same case through", () => {
    expect(caseCollisions(["page.ts", "page.tsx", "page.test.tsx"])).toEqual(
      [],
    );
  });
});

describe("admin source tree", () => {
  it("has no two files in one directory whose stems differ only by case", () => {
    const byDir = new Map<string, string[]>();
    for (const file of walk(adminSrc)) {
      const dir = dirname(file);
      byDir.set(dir, [...(byDir.get(dir) ?? []), file.slice(dir.length + 1)]);
    }
    const collisions = [...byDir.entries()].flatMap(([dir, names]) =>
      caseCollisions(names).map((group) =>
        group.map((name) => join(dir, name).slice(adminSrc.length + 1)),
      ),
    );
    expect(collisions).toEqual([]);
  });
});
