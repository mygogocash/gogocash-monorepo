import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Pins client brand aliases ↔ API preview allowlist so the two lists cannot
 * silently drift. Lists live in different apps (API cannot runtime-load
 * `@gogocash/contracts`), so this source-parity test is the lock.
 */

const appRoot = resolve(__dirname, "../..");
const apiRoot = resolve(appRoot, "../api");

function readAliases(): ReadonlyArray<readonly [string, string]> {
  const source = readFileSync(resolve(appRoot, "src/features/golinkResolve.ts"), "utf8");
  const block = source.match(
    /const HOST_BRAND_ALIASES:[\s\S]*?= \[([\s\S]*?)\];/,
  )?.[1];
  expect(block, "HOST_BRAND_ALIASES block missing").toBeTruthy();
  return [...block!.matchAll(/\["([^"]+)",\s*"([^"]+)"\]/g)].map((m) => [
    m[1],
    m[2],
  ]);
}

function readAllowedSuffixes(): string[] {
  const source = readFileSync(
    resolve(apiRoot, "src/golink/golink-preview.util.ts"),
    "utf8",
  );
  const block = source.match(
    /const ALLOWED_HOST_SUFFIXES = \[([\s\S]*?)\] as const;/,
  )?.[1];
  expect(block, "ALLOWED_HOST_SUFFIXES block missing").toBeTruthy();
  return [...block!.matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

describe("GoLink host alias ↔ preview allowlist parity", () => {
  it("every client alias needle is covered by at least one API allowlist suffix", () => {
    const aliases = readAliases();
    const suffixes = readAllowedSuffixes();
    expect(aliases.length).toBeGreaterThan(0);
    expect(suffixes.length).toBeGreaterThan(0);

    const uncovered = aliases.filter(([needle]) => {
      if (needle.includes(".")) {
        return !suffixes.some(
          (suffix) => suffix === needle || suffix.endsWith(`.${needle}`),
        );
      }
      // Single-label brand token: some allowlisted suffix must carry that label.
      return !suffixes.some((suffix) =>
        suffix.split(".").some((label) => label === needle),
      );
    });

    expect(uncovered).toEqual([]);
  });

  it("konvy.com stays allowlisted without a client alias (registrable-label fallback)", () => {
    const aliases = readAliases();
    const suffixes = readAllowedSuffixes();
    expect(suffixes).toContain("konvy.com");
    expect(aliases.some(([needle]) => needle === "konvy" || needle === "konvy.com")).toBe(
      false,
    );
  });

  it("API allowlist brands (except konvy) each have a client alias token", () => {
    const aliases = readAliases();
    const tokens = new Set(aliases.map(([, token]) => token));
    const suffixes = readAllowedSuffixes();

    // Derive brand roots from allowlist: first label of each suffix, minus
    // short-link hosts that map via alias (shp.ee → shopee).
    const shortLinkNeedles = new Set(
      aliases.filter(([needle]) => needle.includes(".")).map(([needle]) => needle),
    );
    const brandRoots = new Set<string>();
    for (const suffix of suffixes) {
      if (shortLinkNeedles.has(suffix) || suffix === "konvy.com") {
        continue;
      }
      const root = suffix.split(".")[0];
      if (root && root.length >= 3) {
        brandRoots.add(root);
      }
    }

    const missing = [...brandRoots].filter((root) => !tokens.has(root) && !aliases.some(([n]) => n === root));
    // Alias tokens use "trip" for trip.com; root "trip" must be covered.
    expect(missing).toEqual([]);
  });
});
