import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * #1774 — Hermes exposes no `crypto` global. A bare `crypto.randomUUID()` in the
 * payout-method save path therefore threw
 *
 *   ReferenceError: Property 'crypto' doesn't exist
 *
 * and killed the save on native. It was a one-word mistake that no type check,
 * lint rule or web render test could see: `crypto` is a valid global in the DOM
 * lib, so every web test passed while the native path crashed.
 *
 * The rule this pins is narrow and mechanical: reach the platform through
 * `expo-crypto`, or probe the global defensively as `globalThis.crypto?.…`.
 * A bare `crypto.` member access is the exact shape that fails on Hermes.
 *
 * Scoped to apps/app/src as a whole rather than to native-only files, because a
 * module here is bundled for BOTH targets — payoutMethodModel was reached from a
 * screen shared with web, which is why the defect shipped in the first place.
 */

const SRC_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

/**
 * Bare `crypto` followed by a member access. The lookbehind is what makes the
 * approved forms pass without an allowlist: `globalThis.crypto?.` is preceded by
 * `.`, `expo-crypto`/`node:crypto` specifiers sit inside quotes, and identifiers
 * such as `cryptoAddress` fail the trailing member-access requirement.
 */
const BARE_CRYPTO_ACCESS = /(?<![\w.'"`-])crypto\s*[.?[]/;

/*
 * Test and harness code is excluded because it never runs on Hermes — it runs in
 * Node under vitest, where `crypto` is a real global. Excluding it is also what
 * lets the self-check below hold the offending strings as fixtures. Everything
 * that Metro can bundle into the app stays in scope.
 */
const OUT_OF_HERMES_SCOPE = /(^|\/)(__tests__|__typetests__|test-support)\//;

function sourceFiles(): string[] {
  return fs
    .readdirSync(SRC_ROOT, { recursive: true })
    .filter((entry): entry is string => typeof entry === "string")
    .filter((entry) => /\.tsx?$/.test(entry))
    .filter((entry) => !OUT_OF_HERMES_SCOPE.test(entry.replaceAll("\\", "/")))
    .filter((entry) => !/\.test\.tsx?$/.test(entry))
    .map((entry) => path.join(SRC_ROOT, entry))
    .filter((file) => fs.statSync(file).isFile());
}

describe("Hermes has no crypto global (#1774)", () => {
  // Guards the guard: a regex that matched nothing would let this whole file
  // pass vacuously while the defect walked back in.
  it("detects the exact form that crashed, and clears the approved ones", () => {
    expect(BARE_CRYPTO_ACCESS.test("id = crypto.randomUUID();")).toBe(true);
    expect(BARE_CRYPTO_ACCESS.test("crypto.getRandomValues(bytes)")).toBe(true);
    expect(BARE_CRYPTO_ACCESS.test("const c = crypto?.subtle")).toBe(true);

    expect(
      BARE_CRYPTO_ACCESS.test("globalThis.crypto?.randomUUID?.() ?? fallback"),
    ).toBe(false);
    expect(
      BARE_CRYPTO_ACCESS.test('import { randomUUID } from "expo-crypto";'),
    ).toBe(false);
    expect(BARE_CRYPTO_ACCESS.test("if (cryptoAddress.trim()) return;")).toBe(
      false,
    );
    expect(BARE_CRYPTO_ACCESS.test('createTab === "crypto" ? a : b')).toBe(
      false,
    );
  });

  it("never reaches the crypto global without guarding it", () => {
    const offenders: string[] = [];

    for (const file of sourceFiles()) {
      const lines = fs.readFileSync(file, "utf8").split("\n");
      lines.forEach((line, index) => {
        if (BARE_CRYPTO_ACCESS.test(line)) {
          offenders.push(
            `${path.relative(SRC_ROOT, file)}:${index + 1}: ${line.trim()}`,
          );
        }
      });
    }

    // Listed, not counted: the failure message has to name the file and line, or
    // the next person gets a red suite and no lead.
    expect(offenders).toEqual([]);
  });

  it("scans a real tree, so an empty glob cannot fake a pass", () => {
    expect(sourceFiles().length).toBeGreaterThan(200);
  });
});
