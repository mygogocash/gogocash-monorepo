import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Architecture guard: `apps/admin/src` must contain no circular import
// dependencies. This is dependency-free on purpose — the standard tools
// (madge) pull `@typescript-eslint/typescript-estree`, which does not support
// this repo's TypeScript 7 toolchain and crashes on load. Regex import
// extraction over the source tree is robust to the TS version and fast enough
// (~600 files, well under a second).
//
// Guards against the class of bug where a shared type lives in a component
// file that also imports one of the type's consumers (e.g. the former
// `ModalWithdraw` ↔ `WithdrawTable` cycle, fixed by extracting the shared
// `WithdrawRequestForm` type into `components/withdraw/types.ts`).

const SRC_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx"] as const;

// `import ... from "x"` / `export ... from "x"` (multi-line specifier lists are
// fine — the negated class spans newlines but stops at the statement's quote),
// bare side-effect `import "x"`, and dynamic `import("x")`.
const IMPORT_PATTERNS: readonly RegExp[] = [
  /\b(?:import|export)\b[^;]*?\bfrom\s*["']([^"']+)["']/g,
  /\bimport\s*["']([^"']+)["']/g,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
];

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listSourceFiles(full));
    } else if (/\.(?:ts|tsx|js|jsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function extractSpecifiers(code: string): string[] {
  const specifiers = new Set<string>();
  for (const pattern of IMPORT_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(code)) !== null) {
      specifiers.add(match[1]);
    }
  }
  return [...specifiers];
}

// Resolve a specifier to a source file inside SRC_ROOT, or null when it points
// at an external package, an asset, or a path outside src (none can form a
// cycle within the module graph we're guarding).
function resolveToSourceFile(spec: string, fromFile: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) {
    base = join(SRC_ROOT, spec.slice(2)); // "@" alias maps to src/
  } else if (spec.startsWith(".")) {
    base = resolve(dirname(fromFile), spec);
  } else {
    return null;
  }

  if (existsSync(base) && statSync(base).isFile()) return base;
  for (const ext of SOURCE_EXTENSIONS) {
    if (existsSync(base + ext)) return base + ext;
  }
  for (const ext of SOURCE_EXTENSIONS) {
    const indexFile = join(base, `index${ext}`);
    if (existsSync(indexFile)) return indexFile;
  }
  return null;
}

function buildGraph(files: string[]): Map<string, Set<string>> {
  const graph = new Map<string, Set<string>>();
  for (const file of files) {
    const edges = new Set<string>();
    for (const spec of extractSpecifiers(readFileSync(file, "utf8"))) {
      const target = resolveToSourceFile(spec, file);
      if (target && target !== file) edges.add(target);
    }
    graph.set(file, edges);
  }
  return graph;
}

// Depth-first back-edge detection: the graph has a cycle iff DFS finds an edge
// into a node currently on the traversal stack.
function findCycles(graph: Map<string, Set<string>>): string[][] {
  const cycles: string[][] = [];
  const finished = new Set<string>();
  const stack: string[] = [];
  const onStack = new Set<string>();

  function visit(node: string): void {
    stack.push(node);
    onStack.add(node);
    for (const next of graph.get(node) ?? []) {
      if (onStack.has(next)) {
        cycles.push(stack.slice(stack.indexOf(next)).concat(next));
      } else if (!finished.has(next)) {
        visit(next);
      }
    }
    stack.pop();
    onStack.delete(node);
    finished.add(node);
  }

  for (const node of graph.keys()) {
    if (!finished.has(node)) visit(node);
  }
  return cycles;
}

function dedupeCycles(cycles: string[][]): string[][] {
  const seen = new Set<string>();
  const unique: string[][] = [];
  for (const cycle of cycles) {
    const key = cycle.slice(0, -1).sort().join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(cycle);
  }
  return unique;
}

describe("architecture", () => {
  it("apps/admin/src has no circular import dependencies", () => {
    const graph = buildGraph(listSourceFiles(SRC_ROOT));
    const cycles = dedupeCycles(findCycles(graph)).map((cycle) =>
      cycle.map((file) => relative(SRC_ROOT, file)).join(" → "),
    );

    expect(
      cycles,
      `Circular dependencies detected in apps/admin/src:\n${cycles.join("\n")}`,
    ).toEqual([]);
  });
});
