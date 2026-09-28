import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { isProductionMobileEnv, validateMobileEnv } from "@mobile/config/env";
import { envDefaults } from "@mobile/config/mobileAppConfig";

/**
 * Contract: a PRODUCTION build must never serve fixture/mock data.
 *
 * Two holes made that possible before:
 *  1. `envDefaults.accountDataSource` was "fixtures", so a deploy that omitted
 *     EXPO_PUBLIC_ACCOUNT_DATA_SOURCE silently served hardcoded money.
 *  2. `envDefaults.appEnv` is "staging", so omitting EXPO_PUBLIC_APP_ENV made
 *     validateMobileEnv return early — disabling every production guard on a
 *     build that was still pointed at the production API.
 *
 * A third hole (TestFlight OTA 2026-08-01): `app.config.js` still defaulted
 * `extra.accountDataSource` to "fixtures". `eas update --environment production`
 * without EAS `EXPO_PUBLIC_ACCOUNT_DATA_SOURCE` baked fixtures into the update
 * manifest → login toasts "Coming soon" (`liveAuth === false`).
 */
const prod = {
  accountDataSource: "backend" as const,
  apiUrl: "https://api.gogocash.co",
  appEnv: "production",
  frontendUrl: "https://app.gogocash.co",
  posthogHost: "",
  posthogKey: "",
  gaMeasurementId: "",
};

describe("production must not serve mock data", () => {
  it("the DEFAULT data source is not fixtures (a missing env var cannot mock)", () => {
    expect(envDefaults.accountDataSource).not.toBe("fixtures");
    expect(envDefaults.accountDataSource).toBe("backend");
  });

  it("app.config.js envDefaults > given missing ACCOUNT_DATA_SOURCE > then OTA extra cannot bake fixtures", () => {
    const source = readFileSync(
      resolve(__dirname, "../../app.config.js"),
      "utf8",
    );
    const block = source.match(/const envDefaults = \{[\s\S]*?\n\};/);
    expect(block?.[0]).toBeTruthy();
    expect(block?.[0]).toContain('accountDataSource: "backend"');
    expect(block?.[0]).not.toContain('accountDataSource: "fixtures"');
  });

  it("staging OTA helper > always loads the preview EAS environment", () => {
    const source = readFileSync(
      resolve(__dirname, "../../../../scripts/ota-update-staging.sh"),
      "utf8",
    );
    expect(source).toContain("--environment preview");
  });

  it("rejects fixtures when appEnv is production", () => {
    expect(() =>
      validateMobileEnv({ ...prod, accountDataSource: "fixtures" }),
    ).toThrow("Production Expo account data source cannot use fixtures.");
  });

  it.each([
    "production",
    "production-closed",
    "production-gogopass",
    "production-push-internal",
  ])(
    "%s OTA channel rejects staging defaults even when every public env var was omitted",
    (updateChannel) => {
      const missingEnvFallback = {
        ...prod,
        accountDataSource: envDefaults.accountDataSource,
        apiUrl: envDefaults.apiUrl,
        appEnv: envDefaults.appEnv,
        frontendUrl: envDefaults.frontendUrl,
        updateChannel,
      };

      expect(isProductionMobileEnv(missingEnvFallback)).toBe(true);
      expect(() => validateMobileEnv(missingEnvFallback)).toThrow(
        "Production update channel requires the exact production mobile identity.",
      );
    },
  );

  it.each([
    "production",
    "production-closed",
    "production-gogopass",
    "production-push-internal",
  ])(
    "%s OTA channel accepts only the exact production identity",
    (updateChannel) => {
      expect(() => validateMobileEnv({ ...prod, updateChannel })).not.toThrow();
      expect(() =>
        validateMobileEnv({
          ...prod,
          apiUrl: "https://api-staging.gogocash.co",
          updateChannel,
        }),
      ).toThrow(
        "Production update channel requires the exact production mobile identity.",
      );
    },
  );

  // The hole: appEnv omitted => defaults to "staging" => guards skipped.
  it("rejects fixtures when appEnv is unset but the API host is production", () => {
    expect(() =>
      validateMobileEnv({
        ...prod,
        appEnv: envDefaults.appEnv, // "staging" — the silent default
        accountDataSource: "fixtures",
      }),
    ).toThrow("Production Expo account data source cannot use fixtures.");
  });

  it("rejects fixtures when only the FRONTEND host is production", () => {
    expect(() =>
      validateMobileEnv({
        ...prod,
        appEnv: "staging",
        apiUrl: "https://api-staging.gogocash.co",
        accountDataSource: "fixtures",
      }),
    ).toThrow("Production Expo account data source cannot use fixtures.");
  });

  it("still enforces HTTPS on a production host even without appEnv", () => {
    expect(() =>
      validateMobileEnv({
        ...prod,
        appEnv: "staging",
        frontendUrl: "http://app.gogocash.co",
      }),
    ).toThrow("Production Expo frontend URL must use HTTPS.");
  });

  it("leaves genuine staging alone — fixtures stay allowed there", () => {
    const staging = {
      ...prod,
      appEnv: "staging",
      accountDataSource: "fixtures" as const,
      apiUrl: "https://api-staging.gogocash.co",
      frontendUrl: "https://app-staging.gogocash.co",
    };
    expect(isProductionMobileEnv(staging)).toBe(false);
    expect(() => validateMobileEnv(staging)).not.toThrow();
  });

  it("does not treat a GoGoPass production-channel look-alike as production", () => {
    const staging = {
      ...prod,
      appEnv: "staging",
      apiUrl: "https://api-staging.gogocash.co",
      frontendUrl: "https://app-staging.gogocash.co",
      updateChannel: "production-gogopass-preview",
    };

    expect(isProductionMobileEnv(staging)).toBe(false);
  });

  it("does not treat dev hosts as production", () => {
    expect(
      isProductionMobileEnv({
        ...prod,
        appEnv: "dev",
        apiUrl: "https://api-staging.gogocash.co",
        frontendUrl: "https://app-dev.gogocash.co",
      }),
    ).toBe(false);
  });

  it("tolerates an unparseable url without crashing the guard", () => {
    expect(
      isProductionMobileEnv({
        ...prod,
        appEnv: "staging",
        apiUrl: "not-a-url",
        frontendUrl: "also-bad",
      }),
    ).toBe(false);
  });

  // The exact live production configuration on 2026-07-25: the service runs on
  // the beta hosts with EXPO_PUBLIC_APP_ENV still "staging". Those hosts were
  // missing from the production-host list, so isProductionMobileEnv() returned
  // false and every guard keyed off it — including the fixture-data block — was
  // inert on real production. The URL fallback only works if it names the hosts
  // production actually serves.
  it("treats the beta production hosts as production even when appEnv says staging", () => {
    const liveProduction = {
      ...prod,
      appEnv: "staging",
      apiUrl: "https://api-beta.gogocash.co",
      frontendUrl: "https://beta.gogocash.co",
    };
    expect(isProductionMobileEnv(liveProduction)).toBe(true);
  });

  it("blocks fixture data on the beta production hosts regardless of appEnv", () => {
    expect(
      isProductionMobileEnv({
        ...prod,
        appEnv: "staging",
        accountDataSource: "fixtures" as const,
        apiUrl: "https://api-beta.gogocash.co",
        frontendUrl: "https://beta.gogocash.co",
      }),
    ).toBe(true);
  });

  // An explicit port is part of `URL.host` but not of `URL.hostname`. Matching
  // on `host` meant a URL that named a production host with a port slipped past
  // the list and disabled every guard — the exact failure mode the URL fallback
  // exists to prevent. The port does not change which service is being talked to.
  it("treats a production host as production even when the URL carries an explicit port", () => {
    expect(
      isProductionMobileEnv({
        ...prod,
        appEnv: "staging",
        apiUrl: "https://api.gogocash.co:8443",
        frontendUrl: "https://app.gogocash.co:8443",
      }),
    ).toBe(true);
  });

  it("matches the production hosts exactly, not as substrings", () => {
    // A look-alike host must not inherit production treatment.
    expect(
      isProductionMobileEnv({
        ...prod,
        appEnv: "staging",
        apiUrl: "https://api-beta.gogocash.co.evil.test",
        frontendUrl: "https://beta.gogocash.co.evil.test",
      }),
    ).toBe(false);
  });
});
