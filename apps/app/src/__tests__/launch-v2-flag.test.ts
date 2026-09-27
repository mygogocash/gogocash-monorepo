import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isLaunchV2Enabled,
  resolveLaunchV2Enabled,
} from "@mobile/config/featureFlags";

/*
 * Launch V2 (first-run intro + member launch overlay) is OPT-IN, owner decision
 * 4 (2026-09-27): only the literal "1" turns it on, like biometric unlock and
 * WebMCP. An omitted Docker ARG or EAS env entry must never put a new launch in
 * front of production users.
 */

const FLAG = "EXPO_PUBLIC_ENABLE_LAUNCH_V2";
const mobileRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const repoRoot = path.resolve(mobileRoot, "../..");

function read(relative: string, root = mobileRoot): string {
  return fs.readFileSync(path.join(root, relative), "utf8");
}

type EasProfile = { env?: Record<string, string>; extends?: string };

function easEnv(profile: string): Record<string, string> {
  const eas = JSON.parse(read("eas.json")) as {
    build: Record<string, EasProfile>;
  };
  const chain: EasProfile[] = [];
  let current: string | undefined = profile;
  while (current) {
    const entry: EasProfile | undefined = eas.build[current];
    if (!entry) break;
    chain.unshift(entry);
    current = entry.extends;
  }
  return Object.assign({}, ...chain.map((entry) => entry.env ?? {}));
}

describe("resolveLaunchV2Enabled", () => {
  it("given unset > then off (fail-closed)", () => {
    expect(resolveLaunchV2Enabled(undefined)).toBe(false);
  });

  it('given anything but the literal "1" > then off', () => {
    for (const value of ["", "0", "true", "yes", "on", " 1", "1 "]) {
      expect(resolveLaunchV2Enabled(value)).toBe(false);
    }
  });

  it('given "1" > then on', () => {
    expect(resolveLaunchV2Enabled("1")).toBe(true);
  });
});

describe("isLaunchV2Enabled", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("given the flag is unset > then false", () => {
    vi.stubEnv(FLAG, undefined);
    expect(isLaunchV2Enabled()).toBe(false);
  });

  it('given "1" > then true', () => {
    vi.stubEnv(FLAG, "1");
    expect(isLaunchV2Enabled()).toBe(true);
  });
});

describe("EXPO_PUBLIC_ENABLE_LAUNCH_V2 delivery pins", () => {
  it.each(["development", "preview"])("eas %s turns it on", (profile) => {
    expect(easEnv(profile)[FLAG]).toBe("1");
  });

  it.each([
    "closedtest",
    "beta",
    "production",
    "production-closed",
    "production-push-internal",
    "production-gototrack",
    "production-gogopass",
    "staging-gogopass",
  ])("eas %s pins it off", (profile) => {
    expect(easEnv(profile)[FLAG]).toBe("0");
  });

  it.each(["Dockerfile.web.railway", "Dockerfile.web.depot"])(
    "%s declares ARG=0 and forwards it to the export",
    (file) => {
      const docker = read(file);
      expect(docker).toMatch(/^ARG EXPO_PUBLIC_ENABLE_LAUNCH_V2=0$/m);
      expect(docker).toContain(
        "EXPO_PUBLIC_ENABLE_LAUNCH_V2=$EXPO_PUBLIC_ENABLE_LAUNCH_V2",
      );
    },
  );

  it("is documented in .env.example, the Railway matrix and the apply script", () => {
    expect(read(".env.example")).toContain(FLAG);
    expect(read("docs/railway-env-matrix.md", repoRoot)).toContain(FLAG);
    expect(read("scripts/railway-apply-secrets.sh", repoRoot)).toMatch(
      /^\s+EXPO_PUBLIC_ENABLE_LAUNCH_V2$/m,
    );
  });
});
