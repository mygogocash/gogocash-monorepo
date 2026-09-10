import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isIosLiveActivityEnabled,
  resolveIosLiveActivityEnabled,
} from "@mobile/config/featureFlags";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const readMobileFile = (p: string) =>
  fs.readFileSync(path.join(mobileRoot, p), "utf8");

const FLAG = "EXPO_PUBLIC_ENABLE_IOS_LIVE_ACTIVITY";

describe("resolveIosLiveActivityEnabled", () => {
  it("given unset on ios > then it stays off, because the extension cannot be walked back over the air", () => {
    expect(resolveIosLiveActivityEnabled(undefined, "ios")).toBe(false);
  });

  it("given any value other than the literal 1 > then it stays off", () => {
    for (const value of ["", "0", "true", "yes", "on", " 1", "1 "]) {
      expect(resolveIosLiveActivityEnabled(value, "ios")).toBe(false);
    }
  });

  it('given the literal "1" on ios > then it is on', () => {
    expect(resolveIosLiveActivityEnabled("1", "ios")).toBe(true);
  });

  it('given the literal "1" off ios > then it is still off', () => {
    // ActivityKit is iOS-only. Android and web must never reach the start call
    // even when the env var is switched on for an iOS build of the same commit.
    for (const platformOS of ["android", "web", "windows", "macos", ""]) {
      expect(resolveIosLiveActivityEnabled("1", platformOS)).toBe(false);
    }
  });
});

describe("isIosLiveActivityEnabled", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("given the flag is unset > then returns false", () => {
    delete process.env[FLAG];
    expect(isIosLiveActivityEnabled()).toBe(false);
  });

  it('given the literal "1" under the vitest platform > then it stays false because the suite runs as web', () => {
    // react-native is aliased to react-native-web in both vitest configs, so
    // Platform.OS is "web" here. Asserting the platform gate holds in-process
    // is the point: a regression that dropped the platformOS argument would
    // turn this green-by-accident case red.
    vi.stubEnv(FLAG, "1");
    expect(isIosLiveActivityEnabled()).toBe(false);
  });
});

describe("ios live activity flag wiring (source-pinned, fail-closed)", () => {
  it.each(["Dockerfile.web.railway", "Dockerfile.web.depot"])(
    "%s declares ARG=0 and forwards the flag to the bundle",
    (dockerfile) => {
      // The surface is iOS-only, but the web build must still DECLARE it: an
      // EXPO_PUBLIC_* with no ARG is invisible to Metro, which is the exact
      // shape of the beta GoGoPass leak.
      const src = readMobileFile(dockerfile);
      expect(src).toMatch(new RegExp(`^ARG ${FLAG}=0$`, "m"));
      expect(src).toContain(`${FLAG}=$${FLAG}`);
    },
  );

  it('eas.json pins the flag to "0" on every profile that carries an env block, except development', () => {
    const eas = JSON.parse(readMobileFile("eas.json")) as {
      build: Record<string, { extends?: string; env?: Record<string, string> }>;
    };

    for (const [name, profile] of Object.entries(eas.build)) {
      if (!profile.env) {
        // A profile with no env block inherits one that has been pinned.
        expect(profile.extends).toBeDefined();
        expect(eas.build[profile.extends!]?.env?.[FLAG]).toBe("0");
        continue;
      }
      expect(profile.env[FLAG]).toBe(name === "development" ? "1" : "0");
    }
  });

  it("eas.json never leaves a store profile unpinned", () => {
    const eas = JSON.parse(readMobileFile("eas.json")) as {
      build: Record<string, { extends?: string; env?: Record<string, string> }>;
    };
    for (const name of ["closedtest", "beta", "production"]) {
      expect(eas.build[name]?.env?.[FLAG]).toBe("0");
    }
  });

  it("env example documents the flag as fail-closed", () => {
    const example = readMobileFile(".env.example");
    expect(example).toContain(FLAG);
    expect(example).toMatch(/ONLY the literal "1" enables it/);
  });

  it("the flag helper never reuses the fail-open resolveFeatureEnabled helper", () => {
    const src = readMobileFile("src/config/featureFlags.ts");
    const body = src.slice(
      src.indexOf("export function resolveIosLiveActivityEnabled"),
    );
    const helper = body.slice(0, body.indexOf("\n}\n"));
    expect(helper).toContain('value === "1"');
    expect(helper).not.toContain("resolveFeatureEnabled");
  });

  it("the platformOS parameter is required, so a new call site cannot silently re-expose the surface", () => {
    const src = readMobileFile("src/config/featureFlags.ts");
    const signature = src.slice(
      src.indexOf("export function resolveIosLiveActivityEnabled"),
      src.indexOf("export function isIosLiveActivityEnabled"),
    );
    expect(signature).toContain("platformOS: string");
    expect(signature).not.toContain("platformOS?:");
  });
});
