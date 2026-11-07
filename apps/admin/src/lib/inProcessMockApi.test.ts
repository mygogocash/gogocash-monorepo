import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { answerMockApiInProcess } from "./inProcessMockApi";
import { handleMockApiRequest } from "./mockApiCore";

/**
 * The static review build answers the mock API inside the browser, from the
 * fetch shim, `ApiClient` and the axios adapter. Every one of those goes
 * through `answerMockApiInProcess`, so a test that stands in for the signed-in
 * admin (the agent-contract sweep, #5708) reaches every read through one
 * statically imported module. A second door that loads `mockApiCore` itself
 * answers as a viewer there: Vitest hands concurrent `import()` calls from one
 * module the unmocked file, which is how page 17's reads went out with no
 * role (#5728 review round 1, M1).
 */

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The modules allowed to load `mockApiCore` at run time. */
const DOORS = new Set([
  // The in-browser door.
  "lib/inProcessMockApi.ts",
  // `/api/mock` over HTTP, which takes the role from the session's JWT.
  "app/api/mock/[...path]/route.ts",
]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(?:ts|tsx)$/.test(entry.name) &&
      !/\.test\.(?:ts|tsx)$/.test(entry.name)
      ? [full]
      : [];
  });
}

/** `src/lib/mockApiCore` with no extension: what each specifier is compared with. */
const MOCK_CORE = join(SRC, "lib", "mockApiCore");

/**
 * Whether `specifier`, written in `file` (a path under `src`), names
 * `lib/mockApiCore`: `@/` is `src`, and a relative path of any depth is read
 * from the file's folder, so `../../lib/mockApiCore` in `lib/axios/client.ts`
 * counts (#5728 review round 2, L2). A package name never does.
 */
function namesMockCore(specifier: string, file: string): boolean {
  const bare = specifier.replace(/\.(?:ts|tsx|js|mjs)$/, "");
  if (bare.startsWith("@/")) return join(SRC, bare.slice(2)) === MOCK_CORE;
  if (bare.startsWith(".")) {
    return resolve(SRC, dirname(file), bare) === MOCK_CORE;
  }
  return false;
}

/**
 * Run-time loads of `mockApiCore` in `code` from `file` (a path under `src`):
 * a static import or export that is not type-only, a bare side-effect import,
 * and a dynamic `import()` that is not a `typeof import()`.
 */
function runtimeLoadsOfMockCore(code: string, file: string): string[] {
  const loads: string[] = [];
  const specifier = String.raw`["']([^"'\n]+)["']`;
  const staticForm = new RegExp(
    String.raw`\b(import|export)\s+(type\s+)?[^;]*?\bfrom\s*${specifier}`,
    "g",
  );
  for (const match of code.matchAll(staticForm)) {
    if (!match[2] && namesMockCore(match[3], file)) {
      loads.push(match[0].replace(/\s+/g, " "));
    }
  }
  const sideEffectForm = new RegExp(String.raw`\bimport\s*${specifier}`, "g");
  for (const match of code.matchAll(sideEffectForm)) {
    if (namesMockCore(match[1], file)) loads.push(match[0]);
  }
  const dynamicForm = new RegExp(
    String.raw`(\btypeof\s+)?\bimport\s*\(\s*${specifier}\s*\)`,
    "g",
  );
  for (const match of code.matchAll(dynamicForm)) {
    if (!match[1] && namesMockCore(match[2], file)) loads.push(match[0]);
  }
  return loads;
}

describe("the in-process mock API has one door", () => {
  it("no module but the door and the /api/mock route loads mockApiCore", () => {
    const extra = sourceFiles(SRC)
      .map((file) => relative(SRC, file).split("\\").join("/"))
      .filter((file) => !DOORS.has(file) && file !== "lib/mockApiCore.ts")
      .flatMap((file) =>
        runtimeLoadsOfMockCore(readFileSync(join(SRC, file), "utf8"), file).map(
          (load) => `${file}: ${load}`,
        ),
      );
    expect(extra).toEqual([]);
  });

  it("the scan finds each way of loading it and skips type-only ones", () => {
    expect(
      runtimeLoadsOfMockCore(
        [
          'const { handleMockApiRequest } = await import("@/lib/mockApiCore");',
          'import { handleMockApiRequest } from "@/lib/mockApiCore";',
          'export { handleMockApiRequest } from "./mockApiCore";',
          'import type { MockApiInput } from "@/lib/mockApiCore";',
          'type Core = typeof import("@/lib/mockApiCore");',
          'import "./mockApiCore";',
        ].join("\n"),
        "lib/api.ts",
      ),
    ).toEqual([
      'import { handleMockApiRequest } from "@/lib/mockApiCore"',
      'export { handleMockApiRequest } from "./mockApiCore"',
      'import "./mockApiCore"',
      'import("@/lib/mockApiCore")',
    ]);
  });

  // #5728 review round 2, L2: a relative path of any depth reaches it too.
  it("the scan resolves relative paths of any depth from the importing file", () => {
    expect(
      runtimeLoadsOfMockCore(
        [
          'const { handleMockApiRequest } = await import("../../lib/mockApiCore");',
          'import { handleMockApiRequest } from "../mockApiCore.ts";',
          'export * from "../../lib/mockApiCore.js";',
          // Same name, another module: not a door.
          'import { x } from "../api/mockApiCore";',
          'import { y } from "@/lib/mockApiCoreHelpers";',
        ].join("\n"),
        "lib/axios/client.ts",
      ),
    ).toEqual([
      'import { handleMockApiRequest } from "../mockApiCore.ts"',
      'export * from "../../lib/mockApiCore.js"',
      'import("../../lib/mockApiCore")',
    ]);
  });

  it("answers what mockApiCore answers for the same request", async () => {
    const request = () => ({
      method: "GET",
      path: ["admin", "membership", "tiers"],
      searchParams: new URLSearchParams(),
      body: undefined,
      role: "super_admin",
    });
    const viaDoor = await answerMockApiInProcess(request());
    expect(viaDoor).toEqual(await handleMockApiRequest(request()));
    expect(viaDoor.status).toBe(200);
  });
});
