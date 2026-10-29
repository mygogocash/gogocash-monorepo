import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isGoLinkServerResolverEnabled,
  resolveGoLinkServerResolverEnabled,
} from "@mobile/config/featureFlags";

/*
 * #2587: EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER stays fail-CLOSED (only the
 * literal "1" turns it on). Founder decision D32 (29 Oct 2026) turns it on in
 * every build surface: every EAS build profile, both web Dockerfiles and every
 * docker-bake app-web target. "0" is the rollback, and the client resolver
 * stays the fallback for any server error. An OTA reads the EAS environment,
 * not eas.json. scripts/validate-production-mobile-ota-env.mjs pins the EAS
 * production value to "1" (EXPECTED_VALUES), so a production OTA is refused
 * until it is set. A rollback sets that pin and the EAS production value to
 * "0" together. This file cannot read the EAS environment, so it does not check
 * that value.
 */

const FLAG = "EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER";
const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (relative: string) => fs.readFileSync(path.join(mobileRoot, relative), "utf8");

type EasProfile = { extends?: string; env?: Record<string, string> };

function effectiveEnv(profiles: Record<string, EasProfile>, name: string): Record<string, string> {
  const profile = profiles[name];
  const parent = profile.extends ? effectiveEnv(profiles, profile.extends) : {};
  return { ...parent, ...(profile.env ?? {}) };
}

afterEach(() => vi.unstubAllEnvs());

describe(`${FLAG} (#2587 D32)`, () => {
  it("is on only for the literal '1'", () => {
    expect(resolveGoLinkServerResolverEnabled("1")).toBe(true);
    for (const value of [undefined, "", "0", "true", " 1 ", "yes"]) {
      expect(resolveGoLinkServerResolverEnabled(value)).toBe(false);
    }
  });

  it("reads the env at call time, so '0' rolls it back", () => {
    expect(isGoLinkServerResolverEnabled()).toBe(false);
    vi.stubEnv(FLAG, "1");
    expect(isGoLinkServerResolverEnabled()).toBe(true);
    vi.stubEnv(FLAG, "0");
    expect(isGoLinkServerResolverEnabled()).toBe(false);
  });

  it.each(["Dockerfile.web.railway", "Dockerfile.web.depot"])(
    "%s declares ARG=1 and passes it to the export",
    (file) => {
      const docker = read(file);
      expect(docker).toMatch(new RegExp(`^ARG ${FLAG}=1$`, "m"));
      expect(docker).not.toMatch(new RegExp(`^ARG ${FLAG}=0$`, "m"));
      expect(docker).toMatch(new RegExp(`^\\s+${FLAG}=\\$${FLAG} \\\\$`, "m"));
    },
  );

  it("is on in every EAS build profile", () => {
    const profiles = JSON.parse(read("eas.json")).build as Record<string, EasProfile>;
    expect(Object.keys(profiles)).toEqual(
      expect.arrayContaining([
        "development",
        "preview",
        "closedtest",
        "beta",
        "gototrack",
        "production",
      ]),
    );
    const notOn = Object.keys(profiles).filter(
      (name) => effectiveEnv(profiles, name)[FLAG] !== "1",
    );
    expect(notOn).toEqual([]);
  });

  it("is on in every docker-bake app-web target", () => {
    const bake = read("../../docker-bake.hcl");
    const matches = bake.match(new RegExp(`${FLAG}\\s+=\\s+"(\\d)"`, "g")) ?? [];
    expect(matches).toHaveLength(3);
    for (const line of matches) expect(line).toMatch(/"1"$/);
  });
});
