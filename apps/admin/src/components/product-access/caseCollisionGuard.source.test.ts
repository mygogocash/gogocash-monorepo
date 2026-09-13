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
 */

const adminSrc = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

describe("admin source tree", () => {
  it("has no two files in one directory that differ only by case", () => {
    const byDir = new Map<string, Map<string, string[]>>();
    for (const file of walk(adminSrc)) {
      const dir = dirname(file);
      const key = file.slice(dir.length + 1).toLowerCase();
      const bucket = byDir.get(dir) ?? new Map<string, string[]>();
      bucket.set(key, [
        ...(bucket.get(key) ?? []),
        file.slice(adminSrc.length + 1),
      ]);
      byDir.set(dir, bucket);
    }
    const collisions = [...byDir.values()]
      .flatMap((bucket) => [...bucket.values()])
      .filter((names) => names.length > 1);
    expect(collisions).toEqual([]);
  });
});
