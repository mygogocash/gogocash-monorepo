import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * The admin image (apps/admin/Dockerfile, also Railway's admin build) copies
 * only apps/admin, packages and scripts into the build context, and
 * `next build` runs `tsc` over every .ts/.tsx file the tsconfig includes,
 * tests too. A static import that resolves into another app (apps/api,
 * apps/app) passes locally, where the whole monorepo is on disk, and breaks
 * the image build with TS2307. #3865 did exactly that and every admin image
 * bake failed until the import was removed.
 *
 * A test that needs another app's code reads or loads it at run time from a
 * computed path (see memberCashbackRate.parity.test.ts), which `tsc` does
 * not follow.
 */

const adminRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const appsRoot = resolve(adminRoot, "..");

const SKIP_DIRS = new Set(["node_modules", ".next", "out", "coverage"]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return SKIP_DIRS.has(entry.name) ? [] : sourceFiles(path);
    }
    return /\.(ts|tsx|mts|cts)$/.test(entry.name) ? [path] : [];
  });
}

// `import x from "…"`, `import type …`, `export … from "…"`, `import "…"`,
// and `import("…")` / `require("…")` with a string literal: every form tsc
// resolves.
const SPECIFIER =
  /(?:\b(?:import|export)\b[^'"`;]*?\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)(['"])([^'"]+)\1/g;

function crossAppImports(file: string): string[] {
  const source = readFileSync(file, "utf8");
  const found: string[] = [];
  for (const match of source.matchAll(SPECIFIER)) {
    const specifier = match[2];
    if (!specifier.startsWith(".")) continue;
    const target = resolve(dirname(file), specifier);
    const insideAdmin = (target + sep).startsWith(adminRoot + sep);
    const insideAnotherApp =
      !insideAdmin && (target + sep).startsWith(appsRoot + sep);
    if (insideAnotherApp) {
      found.push(`${relative(adminRoot, file)} -> ${specifier}`);
    }
  }
  return found;
}

describe("admin build context", () => {
  it("no admin source statically imports another app's files", () => {
    const files = sourceFiles(adminRoot);
    expect(files.length).toBeGreaterThan(100);
    expect(files.flatMap(crossAppImports)).toEqual([]);
  });
});
