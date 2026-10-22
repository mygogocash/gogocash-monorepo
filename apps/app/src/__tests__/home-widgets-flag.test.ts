import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isHomeWidgetsEnabled,
  resolveHomeWidgetsEnabled,
} from "@mobile/config/featureFlags";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const readMobileFile = (p: string) =>
  fs.readFileSync(path.join(mobileRoot, p), "utf8");

const FLAG = "EXPO_PUBLIC_ENABLE_HOME_WIDGETS";

describe("resolveHomeWidgetsEnabled", () => {
  it("given unset on a phone > then it stays off, so no member pays the wallet requests by default", () => {
    expect(resolveHomeWidgetsEnabled(undefined, "ios")).toBe(false);
    expect(resolveHomeWidgetsEnabled(undefined, "android")).toBe(false);
  });

  it("given any value other than the literal 1 > then it stays off", () => {
    for (const value of ["", "0", "true", "yes", "on", " 1", "1 "]) {
      expect(resolveHomeWidgetsEnabled(value, "ios")).toBe(false);
      expect(resolveHomeWidgetsEnabled(value, "android")).toBe(false);
    }
  });

  it('given the literal "1" on iOS or Android > then it is on', () => {
    expect(resolveHomeWidgetsEnabled("1", "ios")).toBe(true);
    expect(resolveHomeWidgetsEnabled("1", "android")).toBe(true);
  });

  it('given the literal "1" anywhere else > then it is still off', () => {
    for (const platformOS of ["web", "windows", "macos", ""]) {
      expect(resolveHomeWidgetsEnabled("1", platformOS)).toBe(false);
    }
  });
});

describe("isHomeWidgetsEnabled", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("given the flag is unset > then returns false", () => {
    delete process.env[FLAG];
    expect(isHomeWidgetsEnabled()).toBe(false);
  });

  it('given the literal "1" under the vitest platform > then it stays false because the suite runs as web', () => {
    vi.stubEnv(FLAG, "1");
    expect(isHomeWidgetsEnabled()).toBe(false);
  });
});

describe("home widgets flag wiring (source-pinned, fail-closed)", () => {
  it("given the bridge > then the flag is checked before the writer mounts", () => {
    const bridge = readMobileFile("src/widgets/HomeWidgetBridge.tsx");
    expect(bridge).toContain("if (!isHomeWidgetsEnabled()) return null;");
  });

  it("given every EAS profile > then the flag is pinned, on only for the development client", () => {
    const eas = JSON.parse(readMobileFile("eas.json")) as {
      build: Record<string, { env?: Record<string, string> }>;
    };
    for (const [name, profile] of Object.entries(eas.build)) {
      const value = profile.env?.[FLAG];
      if (value === undefined) continue;
      expect(value, name).toBe(name === "development" ? "1" : "0");
    }
    for (const name of ["preview", "closedtest", "beta", "production", "production-push-internal"]) {
      expect(eas.build[name]?.env?.[FLAG], name).toBe("0");
    }
  });

  it("given both web Dockerfiles > then the ARG defaults to 0 and is passed through", () => {
    for (const file of ["Dockerfile.web.railway", "Dockerfile.web.depot"]) {
      const docker = readMobileFile(file);
      expect(docker, file).toContain(`ARG ${FLAG}=0`);
      expect(docker, file).toContain(`${FLAG}=$${FLAG}`);
    }
  });
});
