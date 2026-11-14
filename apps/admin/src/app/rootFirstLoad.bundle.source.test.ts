import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

/**
 * Follow-up to #6316 (review M1). The admin's icon table (`FRAME_ICON_PATHS`,
 * about 10 KB gzip) and the whole classic admin shell sat on the first load of
 * every route, because the root `app/not-found.tsx` imported `NotFoundRoute`
 * statically, and `NotFoundRoute` imported `AdminLayout` and `NotFoundPage`
 * (which draws icons through `ErrorState`). A not-found boundary is part of
 * every route, so the median page went to 399.4 KB against a 380.0 KB budget.
 *
 * This file pins the property, not one import line: from each file that rides
 * along with every route (or every admin route), no chain of static imports
 * reaches the icon tables, and the root not-found never reaches the admin
 * shell. Only `dynamic(() => import(...))` inside a client file keeps a module
 * off the first load, so that is the one form the walk does not follow. A
 * `dynamic()` in a server file (a `page.tsx`, `not-found.tsx`) does not help:
 * the client body stays in the route's first-load chunks.
 */
const SRC = resolve(__dirname, "..");

const CODE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx"];

const isCode = (file: string) =>
  CODE_EXTENSIONS.some((extension) => file.endsWith(extension));

/**
 * Every module a source file pulls in statically: `import ... from`, a bare
 * `import "..."`, `export ... from` and `require("...")`. A type-only import is
 * erased at build time and a dynamic `import("...")` is the form that keeps a
 * module off the first load, so neither is listed. Comments are blanked first,
 * so prose about an import never counts (the same cleaning as
 * `(admin)/layout.bundle.source.test.ts`).
 */
function staticSpecifiers(source: string): string[] {
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[\s;{}(),])\/\/.*$/gm, "$1");
  const specifiers: string[] = [];
  for (const match of code.matchAll(
    /\b(?:import|export)\s+(type\s+)?(?:[^"'`;]*?\sfrom\s*)?["']([^"']+)["']/g,
  )) {
    if (!match[1]) specifiers.push(match[2]);
  }
  for (const match of code.matchAll(
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  )) {
    specifiers.push(match[1]);
  }
  return specifiers;
}

/** The file a specifier names inside `srcDir`, or null for a package. */
function resolveSpecifier(
  srcDir: string,
  from: string,
  specifier: string,
): string | null {
  const base = specifier.startsWith("@/")
    ? join(srcDir, specifier.slice(2))
    : specifier.startsWith(".")
      ? resolve(dirname(from), specifier)
      : null;
  if (base === null) return null;
  const candidates = [
    base,
    ...CODE_EXTENSIONS.map((extension) => base + extension),
    ...CODE_EXTENSIONS.map((extension) => join(base, `index${extension}`)),
  ];
  return (
    candidates.find((file) => existsSync(file) && statSync(file).isFile()) ??
    null
  );
}

/**
 * The first chain of static imports from `root` to `target`, as paths inside
 * `srcDir` (root first), or null when there is none. A root that does not
 * exist throws, so a moved file cannot turn a pin into a vacuous pass.
 */
function staticChain(
  srcDir: string,
  root: string,
  target: string,
): string[] | null {
  const start = join(srcDir, root);
  const goal = join(srcDir, target);
  const parent = new Map<string, string | null>([[start, null]]);
  const queue = [start];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    if (file === goal) {
      const chain: string[] = [];
      for (
        let step: string | null | undefined = file;
        step;
        step = parent.get(step)
      ) {
        chain.unshift(step.slice(srcDir.length + 1));
      }
      return chain;
    }
    if (!isCode(file)) continue;
    for (const specifier of staticSpecifiers(readFileSync(file, "utf8"))) {
      const next = resolveSpecifier(srcDir, file, specifier);
      if (next !== null && !parent.has(next)) {
        parent.set(next, file);
        queue.push(next);
      }
    }
  }
  return null;
}

/** The files that load with every route, or with every route of a group. */
const FIRST_LOAD_ROOTS = [
  "app/layout.tsx",
  "app/not-found.tsx",
  "app/(admin)/layout.tsx",
  "app/(full-width-pages)/layout.tsx",
] as const;

/** The redesign's two icon tables. */
const ICON_TABLES = [
  "redesign/frame/frameIcons.tsx",
  "redesign/dashboard/dashboardIcons.tsx",
] as const;

describe("the files every route loads", () => {
  it("each file the pins below name exists, so a move cannot turn them into a pass", () => {
    for (const file of [
      ...FIRST_LOAD_ROOTS,
      ...ICON_TABLES,
      "redesign/errors/NotFoundRoute.tsx",
    ]) {
      expect(existsSync(join(SRC, file)), file).toBe(true);
    }
  });

  it.each(
    FIRST_LOAD_ROOTS.flatMap((root) =>
      ICON_TABLES.map((table) => [root, table]),
    ),
  )("%s reaches %s through no chain of static imports", (root, table) => {
    expect(staticChain(SRC, root, table)?.join(" > ")).toBeUndefined();
  });

  it("the root not-found reaches the admin shell through no chain of static imports", () => {
    expect(
      staticChain(SRC, "app/not-found.tsx", "app/(admin)/layout.tsx")?.join(
        " > ",
      ),
    ).toBeUndefined();
  });

  it("NotFoundRoute loads the admin layout and the page on demand", () => {
    const route = readFileSync(
      join(SRC, "redesign/errors/NotFoundRoute.tsx"),
      "utf8",
    );
    expect(route).toMatch(
      /const AdminLayout = dynamic\(\s*\(\) => import\("@\/app\/\(admin\)\/layout"\)/,
    );
    expect(route).toMatch(
      /const NotFoundPage = dynamic\(\s*\(\) => import\("\.\/NotFoundPage"\)/,
    );
  });
});

describe("the static-import walk behind those pins", () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  /** A throwaway `src` folder holding the given files. */
  function fixture(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), "first-load-walk-"));
    dirs.push(dir);
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
    return dir;
  }

  it("finds the chain through an alias, a relative path, an index file and a re-export, root first", () => {
    const dir = fixture({
      "app/root.tsx": 'import Route from "@/redesign/route";\n',
      "redesign/route.tsx":
        'import Page from "./page";\nexport default Page;\n',
      "redesign/page.tsx": 'export * from "./icons";\n',
      "redesign/icons/index.ts": 'export const table = "paths";\n',
    });
    expect(staticChain(dir, "app/root.tsx", "redesign/icons/index.ts")).toEqual(
      [
        "app/root.tsx",
        "redesign/route.tsx",
        "redesign/page.tsx",
        "redesign/icons/index.ts",
      ],
    );
  });

  it.each([
    ['import Table from "@/table";'],
    ["import Table from '@/table';"],
    ['import "@/table";'],
    ['import {\n  a,\n  b,\n} from "@/table";'],
    ['import Table, { type Name } from "@/table";'],
    ['export { table } from "@/table";'],
    ['export * from "@/table";'],
    ['export * as paths from "@/table";'],
    ['const table = require("@/table");'],
  ])("follows %j", (line) => {
    const dir = fixture({
      "root.tsx": `${line}\n`,
      "table.ts": "export const table = 1;\n",
    });
    expect(staticChain(dir, "root.tsx", "table.ts")).toEqual([
      "root.tsx",
      "table.ts",
    ]);
  });

  it.each([
    ['const Table = dynamic(() => import("@/table"));'],
    ['void import("@/table");'],
    ['import type { Name } from "@/table";'],
    ['export type { Name } from "@/table";'],
    ['// import Table from "@/table";'],
    ['/* import Table from "@/table"; */'],
    ['import Other from "@/other";'],
    ['import { motion } from "motion/react";'],
  ])("does not follow %j", (line) => {
    const dir = fixture({
      "root.tsx": `${line}\n`,
      "table.ts": "export const table = 1;\n",
      "other.ts": "export default 1;\n",
    });
    expect(staticChain(dir, "root.tsx", "table.ts")).toBeNull();
  });

  it("throws on a root that does not exist instead of passing", () => {
    const dir = fixture({ "table.ts": "export const table = 1;\n" });
    expect(() => staticChain(dir, "gone.tsx", "table.ts")).toThrow(/ENOENT/);
  });
});
