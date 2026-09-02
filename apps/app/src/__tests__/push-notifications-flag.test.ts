import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isPushNotificationsEnabled,
  resolvePushNotificationsEnabled,
} from "@mobile/config/featureFlags";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const readMobileFile = (p: string) =>
  fs.readFileSync(path.join(mobileRoot, p), "utf8");

describe("resolvePushNotificationsEnabled", () => {
  it("given unset > then push is off, because the OS prompt can only be spent once", () => {
    expect(resolvePushNotificationsEnabled(undefined)).toBe(false);
  });

  it("given any value other than the literal 1 > then it stays off", () => {
    for (const value of ["", "0", "true", "yes", "on", " 1", "1 "]) {
      expect(resolvePushNotificationsEnabled(value)).toBe(false);
    }
  });

  it('given the literal "1" > then push is on', () => {
    expect(resolvePushNotificationsEnabled("1")).toBe(true);
  });
});

describe("isPushNotificationsEnabled", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("given the flag is unset > then returns false", () => {
    delete process.env.EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS;
    expect(isPushNotificationsEnabled()).toBe(false);
  });

  it('given the literal "1" > then returns true', () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS", "1");
    expect(isPushNotificationsEnabled()).toBe(true);
  });
});

describe("push flag wiring (source-pinned, fail-closed)", () => {
  it.each(["Dockerfile.web.railway", "Dockerfile.web.depot"])(
    "%s declares ARG=0 and forwards the flag to the bundle",
    (dockerfile) => {
      const src = readMobileFile(dockerfile);
      expect(src).toMatch(/^ARG EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS=0$/m);
      expect(src).toContain(
        "EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS=$EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS",
      );
      expect(src).toContain(
        "EXPO_PUBLIC_VAPID_PUBLIC_KEY=$EXPO_PUBLIC_VAPID_PUBLIC_KEY",
      );
    },
  );

  it('eas.json store profiles pin the flag to "0"', () => {
    const eas = JSON.parse(readMobileFile("eas.json")) as {
      build: Record<string, { env?: Record<string, string> }>;
    };
    for (const profile of ["closedtest", "beta", "production"]) {
      expect(
        eas.build[profile].env?.EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS,
      ).toBe("0");
    }
  });

  it('eas.json production-push-internal is the only store-api profile that pins the flag to "1"', () => {
    const eas = JSON.parse(readMobileFile("eas.json")) as {
      build: Record<
        string,
        {
          extends?: string;
          channel?: string;
          distribution?: string;
          android?: { distribution?: string };
          ios?: { distribution?: string };
          env?: Record<string, string>;
        }
      >;
      submit?: Record<
        string,
        { ios?: { ascAppId?: string }; android?: unknown }
      >;
    };
    const profile = eas.build["production-push-internal"];
    expect(profile?.extends).toBe("production");
    expect(profile?.channel).toBe("production-push-internal");
    expect(profile?.channel).not.toBe("production");
    expect(profile?.distribution).toBeUndefined();
    expect(profile?.android?.distribution).toBe("internal");
    expect(profile?.ios?.distribution).toBe("store");
    expect(profile?.env?.EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS).toBe("1");
    expect(
      eas.build.production.env?.EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS,
    ).toBe("0");
    expect(eas.submit?.["production-push-internal"]).toEqual({
      ios: { ascAppId: "6795988412" },
    });
    expect(eas.submit?.["production-push-internal"]?.android).toBeUndefined();
  });

  it("env example documents the flag as fail-closed", () => {
    const example = readMobileFile(".env.example");
    expect(example).toContain("EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS");
    expect(example).toMatch(/ONLY the literal "1" enables it/);
  });

  it("the flag helper never reuses the fail-open resolveFeatureEnabled helper", () => {
    const src = readMobileFile("src/config/featureFlags.ts");
    const body = src.slice(
      src.indexOf("export function resolvePushNotificationsEnabled"),
    );
    const helper = body.slice(0, body.indexOf("\n}"));
    expect(helper).toContain('value === "1"');
    expect(helper).not.toContain("resolveFeatureEnabled");
    expect(helper).not.toContain('!== "0"');
  });

  it("nothing requests the notification permission at app launch", () => {
    // A prompt on launch spends the one-shot OS permission before the member
    // has any reason to say yes, and a denial can never be re-asked in-app.
    const layout = readMobileFile("app/_layout.tsx");
    expect(layout).not.toContain("enableNativePushNotifications");
    expect(layout).not.toContain("enableWebPushNotifications");
    expect(layout).not.toContain("requestPermission");
  });
});
