import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Node strip-types (API Docker runtime) resolves relative ESM imports only
 * with explicit `.ts` extensions. Extensionless `./consent` crash-loops the
 * container before `/health` can pass. Vitest hides that failure — gate the
 * source shape here, and keep a live Node load check in apps/api.
 */
describe("@gogocash/analytics-schema > Node-compatible relative imports", () => {
  it("given consent/bands re-exports > then index uses explicit .ts extensions", () => {
    const indexSource = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), "../index.ts"),
      "utf8",
    );

    expect(indexSource).toMatch(/from\s+["']\.\/consent\.ts["']/);
    expect(indexSource).toMatch(/from\s+["']\.\/bands\.ts["']/);
    expect(indexSource).toMatch(/from\s+["']\.\/activation-detail\.ts["']/);
    expect(indexSource).not.toMatch(/from\s+["']\.\/consent["']/);
    expect(indexSource).not.toMatch(/from\s+["']\.\/bands["']/);
    expect(indexSource).not.toMatch(/from\s+["']\.\/activation-detail["']/);
  });
});
