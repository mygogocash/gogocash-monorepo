import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  resolveGoGoPassEnabled,
  resolveGoGoPassUpsellEnabled,
} from "@mobile/config/featureFlags";

/**
 * #2071 — fail-open EXPO_PUBLIC_ENABLE_* CI contract.
 *
 * Customer flags resolve enabled unless the literal string "0" is present.
 * An omitted Docker ARG is undefined → enabled. Every new fail-open flag must
 * therefore declare `ARG EXPO_PUBLIC_ENABLE_FOO=0` in both web Dockerfiles,
 * unless it is on the launched allowlist (credit-score #959 Phase 4).
 *
 * Fail-closed flags (`=== "1"`) are the opposite contract and must not be
 * forced to ARG=0.
 */

const mobileRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

const FLAG_RE = /EXPO_PUBLIC_ENABLE_[A-Z0-9_]+/g;
const ARG_RE = /^ARG (EXPO_PUBLIC_ENABLE_[A-Z0-9_]+)(?:=(\S+))?\s*$/gm;

const LAUNCHED_FAIL_OPEN = new Set([
  "EXPO_PUBLIC_ENABLE_CREDIT_SCORE",
  "EXPO_PUBLIC_ENABLE_GOTOTRACK_CATALOG",
  "EXPO_PUBLIC_ENABLE_SPEND",
  "EXPO_PUBLIC_ENABLE_COMPARE",
]);

const FAIL_CLOSED = new Set([
  "EXPO_PUBLIC_ENABLE_BIOMETRIC_UNLOCK",
  "EXPO_PUBLIC_ENABLE_WEBMCP",
  "EXPO_PUBLIC_ENABLE_SPONSOR_MVP_E",
  // Kill activation is fail-closed (`=== "1"`); unset means not killed (#2466).
  "EXPO_PUBLIC_ENABLE_SPONSOR_KILL_ALL",
  // GoGoPass sells real subscriptions: fail-closed since the subscribe launch
  // (brief section 9). Both web Dockerfiles still pin ARG=0 explicitly.
  "EXPO_PUBLIC_ENABLE_GOGOPASS",
  "EXPO_PUBLIC_ENABLE_GOGOPASS_UPSELL",
]);

const WEB_DOCKERFILES = [
  "Dockerfile.web.railway",
  "Dockerfile.web.depot",
] as const;

function flagsFromFeatureFlags(): string[] {
  const src = fs.readFileSync(
    path.join(mobileRoot, "src/config/featureFlags.ts"),
    "utf8",
  );
  return [...new Set(src.match(FLAG_RE) ?? [])].sort();
}

function argMap(dockerSrc: string): Map<string, string | undefined> {
  const found = new Map<string, string | undefined>();
  for (const match of dockerSrc.matchAll(ARG_RE)) {
    found.set(match[1], match[2]);
  }
  return found;
}

describe("EXPO_PUBLIC_ENABLE_* Docker ARG contract (#2071)", () => {
  const flags = flagsFromFeatureFlags();

  it("finds the fail-open flags so a broken scan cannot pass vacuously", () => {
    expect(flags).toContain("EXPO_PUBLIC_ENABLE_GOGOPASS");
    expect(flags).toContain("EXPO_PUBLIC_ENABLE_CREDIT_SCORE");
    expect(flags).toContain("EXPO_PUBLIC_ENABLE_REWARDED_ADS");
    expect(flags.length).toBeGreaterThan(3);
  });

  it.each(WEB_DOCKERFILES)(
    "%s declares ARG=0 for every unlaunched fail-open flag",
    (file) => {
      const docker = fs.readFileSync(path.join(mobileRoot, file), "utf8");
      const args = argMap(docker);
      const missingDefault: string[] = [];
      const missingArg: string[] = [];

      for (const flag of flags) {
        if (FAIL_CLOSED.has(flag)) continue;
        if (!args.has(flag)) {
          if (LAUNCHED_FAIL_OPEN.has(flag)) continue;
          missingArg.push(flag);
          continue;
        }
        if (LAUNCHED_FAIL_OPEN.has(flag)) continue;
        if (args.get(flag) !== "0") missingDefault.push(flag);
      }

      expect({ missingArg, missingDefault }).toEqual({
        missingArg: [],
        missingDefault: [],
      });
    },
  );

  it("lists only flags whose resolver really is fail-closed", () => {
    // A flag in FAIL_CLOSED escapes the ARG=0 check above, so its resolver must
    // treat unset (an omitted ARG) as off.
    for (const resolve of [resolveGoGoPassEnabled, resolveGoGoPassUpsellEnabled]) {
      expect(resolve(undefined)).toBe(false);
      expect(resolve("")).toBe(false);
      expect(resolve("1")).toBe(true);
    }
  });

  it("does not fail-close launched credit-score with ARG default 0", () => {
    for (const file of WEB_DOCKERFILES) {
      const docker = fs.readFileSync(path.join(mobileRoot, file), "utf8");
      expect(docker).toMatch(/^ARG EXPO_PUBLIC_ENABLE_CREDIT_SCORE$/m);
      expect(docker).not.toMatch(/^ARG EXPO_PUBLIC_ENABLE_CREDIT_SCORE=0$/m);
    }
  });
});
