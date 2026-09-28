import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isGoLinkServerResolverEnabled,
  resolveGoLinkServerResolverEnabled,
} from "@mobile/config/featureFlags";

/*
 * #2587 slice 1 — EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER is fail-CLOSED and
 * pinned off on every build surface, so no build can move GoGoLink's money
 * decision to the server by omission.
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

describe(`${FLAG} (#2587 slice 1)`, () => {
  it("is on only for the literal '1'", () => {
    expect(resolveGoLinkServerResolverEnabled("1")).toBe(true);
    for (const value of [undefined, "", "0", "true", " 1 ", "yes"]) {
      expect(resolveGoLinkServerResolverEnabled(value)).toBe(false);
    }
  });

  it("reads the env at call time", () => {
    expect(isGoLinkServerResolverEnabled()).toBe(false);
    vi.stubEnv(FLAG, "1");
    expect(isGoLinkServerResolverEnabled()).toBe(true);
  });

  it.each(["Dockerfile.web.railway", "Dockerfile.web.depot"])(
    "%s declares ARG=0 and passes it to the export",
    (file) => {
      const docker = read(file);
      expect(docker).toMatch(new RegExp(`^ARG ${FLAG}=0$`, "m"));
      expect(docker).toMatch(new RegExp(`^\\s+${FLAG}=\\$${FLAG} \\\\$`, "m"));
    },
  );

  it("is pinned off on every EAS build profile", () => {
    const profiles = JSON.parse(read("eas.json")).build as Record<string, EasProfile>;
    for (const name of Object.keys(profiles)) {
      expect(effectiveEnv(profiles, name)[FLAG], `eas.json profile ${name}`).toBe("0");
    }
  });

  it("is pinned off on every docker-bake app-web target", () => {
    const bake = read("../../docker-bake.hcl");
    const matches = bake.match(new RegExp(`${FLAG}\\s+=\\s+"(\\d)"`, "g")) ?? [];
    expect(matches).toHaveLength(3);
    for (const line of matches) expect(line).toMatch(/"0"$/);
  });
});
