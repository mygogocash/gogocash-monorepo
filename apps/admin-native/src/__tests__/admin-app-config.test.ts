import { transformSync } from "@babel/core";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  resolveApiBaseUrl,
  resolveAdminWebBaseUrl,
  resolveAdminWebRouteUrl,
} from "@admin/config/adminAppConfig";

describe("web admin fallback config", () => {
  it("keeps Expo public environment reads statically inlineable", () => {
    const filename = path.resolve(__dirname, "../config/adminAppConfig.ts");
    const source = readFileSync(filename, "utf8");
    const previous = {
      appEnv: process.env.EXPO_PUBLIC_APP_ENV,
      apiUrl: process.env.EXPO_PUBLIC_API_URL,
      adminUrl: process.env.EXPO_PUBLIC_ADMIN_WEB_URL,
      babelEnv: process.env.BABEL_ENV,
      nodeEnv: process.env.NODE_ENV,
    };

    process.env.BABEL_ENV = "production";
    process.env.NODE_ENV = "production";
    process.env.EXPO_PUBLIC_APP_ENV = "staging";
    process.env.EXPO_PUBLIC_API_URL = "https://api-staging.gogocash.co";
    process.env.EXPO_PUBLIC_ADMIN_WEB_URL =
      "https://admin-staging.gogocash.co";
    try {
      const transformed = transformSync(source, {
        babelrc: false,
        configFile: false,
        envName: "production",
        filename,
        presets: ["babel-preset-expo"],
      })?.code;

      expect(transformed).toBeTruthy();
      expect(transformed).not.toContain("process.env.EXPO_PUBLIC");
      expect(transformed).not.toContain("expo/virtual/env");
      expect(transformed).toMatch(/EXPO_PUBLIC_APP_ENV:\s*["']staging["']/);
      expect(transformed).toMatch(
        /EXPO_PUBLIC_API_URL:\s*["']https:\/\/api-staging\.gogocash\.co["']/,
      );
      expect(transformed).toMatch(
        /EXPO_PUBLIC_ADMIN_WEB_URL:\s*["']https:\/\/admin-staging\.gogocash\.co["']/,
      );
    } finally {
      restoreEnv("BABEL_ENV", previous.babelEnv);
      restoreEnv("NODE_ENV", previous.nodeEnv);
      restoreEnv("EXPO_PUBLIC_APP_ENV", previous.appEnv);
      restoreEnv("EXPO_PUBLIC_API_URL", previous.apiUrl);
      restoreEnv("EXPO_PUBLIC_ADMIN_WEB_URL", previous.adminUrl);
    }
  });

  it("defaults dark builds to staging and removes trailing slashes", () => {
    expect(resolveAdminWebBaseUrl({})).toBe(
      "https://admin-staging.gogocash.co",
    );
    expect(
      resolveAdminWebBaseUrl({
        EXPO_PUBLIC_APP_ENV: "preview",
        EXPO_PUBLIC_ADMIN_WEB_URL: "https://admin-preview.gogocash.co///",
      }),
    ).toBe("https://admin-preview.gogocash.co");
  });

  it("requires the API and web admin to match the declared environment", () => {
    expect(
      resolveApiBaseUrl({
        EXPO_PUBLIC_APP_ENV: "staging",
        EXPO_PUBLIC_API_URL: "https://api-staging.gogocash.co",
      }),
    ).toBe("https://api-staging.gogocash.co");

    expect(() =>
      resolveAdminWebBaseUrl({
        EXPO_PUBLIC_APP_ENV: "staging",
        EXPO_PUBLIC_ADMIN_WEB_URL: "https://admin.gogocash.co",
      }),
    ).toThrow(/must match EXPO_PUBLIC_APP_ENV=staging/);
    expect(() =>
      resolveApiBaseUrl({
        EXPO_PUBLIC_APP_ENV: "staging",
        EXPO_PUBLIC_API_URL: "https://api.gogocash.co",
      }),
    ).toThrow(/must match EXPO_PUBLIC_APP_ENV=staging/);
  });

  it("supports the preview lane the promote chain actually deploys to", () => {
    // `promote.sh` walks main -> preview -> production, and the hosted preview
    // services answer on api-preview / admin-preview. Without a `preview` entry
    // the origins table admits no value for that lane: `preview` throws as an
    // unsupported environment, and `staging` throws because the configured
    // origin does not match api-staging. A deployed preview build renders the
    // route directory and then fails on the first API call.
    expect(
      resolveApiBaseUrl({
        EXPO_PUBLIC_APP_ENV: "preview",
        EXPO_PUBLIC_API_URL: "https://api-preview.gogocash.co",
      }),
    ).toBe("https://api-preview.gogocash.co");

    expect(
      resolveAdminWebBaseUrl({
        EXPO_PUBLIC_APP_ENV: "preview",
        EXPO_PUBLIC_ADMIN_WEB_URL: "https://admin-preview.gogocash.co",
      }),
    ).toBe("https://admin-preview.gogocash.co");

    // The cross-environment guard must still hold for the new lane.
    expect(() =>
      resolveApiBaseUrl({
        EXPO_PUBLIC_APP_ENV: "preview",
        EXPO_PUBLIC_API_URL: "https://api.gogocash.co",
      }),
    ).toThrow(/must match EXPO_PUBLIC_APP_ENV=preview/);
  });

  it("refuses the retired dev lane instead of resolving it", () => {
    // `dev` used to map api -> api-beta.gogocash.co, which packages/contracts
    // lists in LEGACY_PRODUCTION_ORIGINS. A build that declared itself non-prod
    // therefore talked to production. The lane is gone; assert it cannot come
    // back silently through a stale EXPO_PUBLIC_APP_ENV on an old build config.
    expect(() =>
      resolveApiBaseUrl({ EXPO_PUBLIC_APP_ENV: "dev" }),
    ).toThrow(/Unsupported EXPO_PUBLIC_APP_ENV/);
    expect(() =>
      resolveAdminWebBaseUrl({ EXPO_PUBLIC_APP_ENV: "dev" }),
    ).toThrow(/Unsupported EXPO_PUBLIC_APP_ENV/);

    // And the production alias itself is not an admissible origin for any lane.
    expect(() =>
      resolveApiBaseUrl({
        EXPO_PUBLIC_APP_ENV: "staging",
        EXPO_PUBLIC_API_URL: "https://api-beta.gogocash.co",
      }),
    ).toThrow(/must match EXPO_PUBLIC_APP_ENV=staging/);
    expect(() =>
      resolveAdminWebRouteUrl("/withdraw/1", "https://admin-beta.gogocash.co"),
    ).toThrow(/not an approved GoGoCash origin/);
  });

  it("rejects unsupported environments and non-origin configuration", () => {
    // `qa` is the stand-in for "not a lane we deploy". This used to be
    // `preview`, which was a poor example even then and is now a real
    // environment — the assertion is unchanged, only the unknown value is.
    expect(() =>
      resolveAdminWebBaseUrl({
        EXPO_PUBLIC_APP_ENV: "qa",
      }),
    ).toThrow(/Unsupported EXPO_PUBLIC_APP_ENV/);
    expect(() =>
      resolveAdminWebBaseUrl({
        EXPO_PUBLIC_APP_ENV: "staging",
        EXPO_PUBLIC_ADMIN_WEB_URL:
          "https://user:pass@admin-staging.gogocash.co/path?x=1#fragment",
      }),
    ).toThrow(/exact HTTPS origin/);
    expect(() =>
      resolveAdminWebBaseUrl({
        EXPO_PUBLIC_APP_ENV: "staging",
        EXPO_PUBLIC_ADMIN_WEB_URL: "http://admin-staging.gogocash.co",
      }),
    ).toThrow(/exact HTTPS origin/);
  });

  it("keeps a concrete dynamic route on the configured environment", () => {
    expect(
      resolveAdminWebRouteUrl(
        "/withdraw/withdrawal-123",
        "https://admin-preview.gogocash.co",
      ),
    ).toBe("https://admin-preview.gogocash.co/withdraw/withdrawal-123");
  });

  it("cannot turn an internal path into a protocol-relative external URL", () => {
    expect(
      resolveAdminWebRouteUrl(
        "//evil.example/withdraw/1",
        "https://admin-staging.gogocash.co",
      ),
    ).toBe("https://admin-staging.gogocash.co/evil.example/withdraw/1");

    expect(() =>
      resolveAdminWebRouteUrl("/withdraw/1", "//evil.example"),
    ).toThrow(/absolute HTTPS origin/);
    expect(() =>
      resolveAdminWebRouteUrl("/withdraw/1", "https://attacker.example"),
    ).toThrow(/not an approved GoGoCash origin/);
  });
});

function restoreEnv(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
