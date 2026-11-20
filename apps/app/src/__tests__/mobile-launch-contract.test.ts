import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import mobileExpoConfig from "../../app.config";
import {
  appIdentity,
  deepLinkRoutes,
  envDefaults,
  mobileSessionFields,
} from "@mobile/config/mobileAppConfig";
import { validateMobileEnv } from "@mobile/config/env";
import {
  findRouteByNativePath,
  getProtectedRouteIds,
  mobileParityRoutes,
} from "@mobile/navigation/routes";

const expectedRouteIds = [
  "home",
  "discover",
  "brand",
  "category",
  "categoryDetail",
  "coupons",
  "shops",
  "shopDetail",
  "quest",
  "golink",
  "sponsorGo",
  "legalIndex",
  "legalDocument",
  "privacyNotice",
  "termsOfService",
  "login",
  "register",
  "authCallback",
  "accountSetup",
  "linkMycashback",
  "linkMycashbackSignIn",
  "profile",
  "profileInfo",
  "profileMycashback",
  "profileConfirmPhone",
  "profileVerifyPhone",
  "profileLinkEmail",
  "profileRating",
  "profileOffers",
  "wallet",
  "walletCoupons",
  "walletUpdates",
  "walletSupport",
  "activity",
  "notifications",
  "withdraw",
  "withdrawMycashback",
  "method",
  "methodCreate",
  "favorite",
  "referral",
  "billing",
  "subscription",
  "pricing",
  "membership",
  "creditScore",
  "missingOrders",
  "ageVerification",
  "faqs",
  "language",
  "privacyCenter",
  "questHistory",
  "gototrack",
  "onboarding",
  "welcome",
  "howItWorks",
  "gototrackOnboarding",
  "gototrackPermissions",
  "gototrackSettings",
  "gototrackMerchant",
] as const;

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const requireFromTest = createRequire(import.meta.url);

type EasBuildProfile = {
  extends?: string;
  environment?: string;
  env?: Record<string, string>;
};

function resolveBuildProfile(
  profiles: Record<string, EasBuildProfile>,
  name: string,
): EasBuildProfile {
  const profile = profiles[name];
  if (!profile) throw new Error(`Unknown EAS build profile: ${name}`);
  if (!profile.extends) return profile;
  const parent = resolveBuildProfile(profiles, profile.extends);
  return {
    ...parent,
    ...profile,
    env: { ...parent.env, ...profile.env },
  };
}

describe("GoGoCash mobile launch contract", () => {
  it("mobile route catalog > given web customer routes > then maps every route to a native screen", () => {
    expect(mobileParityRoutes.map((route) => route.id)).toEqual(
      expectedRouteIds,
    );
    // 58 since #2611 added /coupons, the customer half of the coupon catalogue;
    // 59 with /welcome, the design mix's new-member page (guideNewMember);
    // 61 with the "GoGoCash updates" feed and the support thread (design mix
    // updatesHub / supportChat); 63 with /how-it-works (design C1); 60 once
    // GoGoSpend's /spend, /spend/import and /spend/all left the catalogue
    // (#6834; the three files now redirect to /profile).
    expect(mobileParityRoutes).toHaveLength(60);
    expect(
      mobileParityRoutes.every((route) => route.nativePath.length > 0),
    ).toBe(true);
    expect(mobileParityRoutes.every((route) => route.title.length > 0)).toBe(
      true,
    );
  });

  it("mobile route catalog > given account routes > then marks protected screens explicitly", () => {
    expect(getProtectedRouteIds()).toEqual([
      "profile",
      "profileInfo",
      "profileMycashback",
      "profileConfirmPhone",
      "profileVerifyPhone",
      "profileLinkEmail",
      "profileRating",
      "profileOffers",
      "wallet",
      "walletCoupons",
      "walletUpdates",
      "walletSupport",
      "activity",
      "notifications",
      "withdraw",
      "withdrawMycashback",
      "method",
      "methodCreate",
      "favorite",
      "referral",
      "billing",
      "subscription",
      "pricing",
      "membership",
      "creditScore",
      "missingOrders",
      "ageVerification",
      "faqs",
      "language",
      "questHistory",
      "gototrack",
      "gototrackOnboarding",
      "gototrackPermissions",
      "gototrackSettings",
      "gototrackMerchant",
    ]);
  });

  it("deep link contract > given store launch defaults > then exposes stable GoGoCash links", () => {
    expect(appIdentity).toEqual({
      displayName: "GoGoCash",
      scheme: "gogocash",
      iosBundleIdentifier: "co.gogocash.app",
      androidPackage: "co.gogocash.app",
    });
    expect(deepLinkRoutes).toEqual({
      login: "gogocash://login",
      authCallback: "gogocash://auth/callback",
      shopDetail: "gogocash://shop/:id",
      quest: "gogocash://quest",
      profile: "gogocash://profile",
      wallet: "gogocash://wallet",
      withdraw: "gogocash://withdraw",
      gototrack: "gogocash://gototrack",
      gototrackActivation: "gogocash://gototrack/activate",
    });
  });

  it("mobile env contract > given staging launch > then defaults to staging public endpoints", () => {
    expect(envDefaults).toEqual({
      // Fail safe: the default used to be "fixtures", so a deploy that omitted
      // EXPO_PUBLIC_ACCOUNT_DATA_SOURCE silently served hardcoded money — and
      // because appEnv also defaults to "staging", the production guard never
      // armed to catch it. A missing variable must degrade to REAL data.
      accountDataSource: "backend",
      // api-preview since 2026-09-12: api-staging.gogocash.co has no bound
      // Railway service and returns an edge 404, so every build on it was
      // talking to nothing. Preview is the live non-production lane.
      apiUrl: "https://api-preview.gogocash.co",
      appEnv: "staging",
      frontendUrl: "https://app-staging.gogocash.co",
    });
  });

  it("expo config > given SDK 58 native config plugins > then includes the status bar plugin", () => {
    const config = mobileExpoConfig({ config: {} } as Parameters<
      typeof mobileExpoConfig
    >[0]);

    expect(config.plugins).toContain("expo-status-bar");
  });

  it("expo config > given push on native > then includes the expo-notifications plugin", () => {
    const config = mobileExpoConfig({ config: {} } as Parameters<
      typeof mobileExpoConfig
    >[0]);

    expect(config.plugins).toContain("expo-notifications");
  });

  // The plugin must stay UNCONDITIONAL, and this is the expensive lesson behind
  // that. It writes `aps-environment` into the entitlements of every IPA from
  // 1.0.5 onward, and unlike Sign in with Apple there is no strip-plugin to take
  // the key back out. So the App ID capability is a prerequisite for SIGNING any
  // iOS build, entirely separate from whether push ships — iOS 1.0.5 (30)
  // (a133e2f4-17e1-4a37-a444-3c43aec3d885) errored exactly here when the
  // capability was off, and was misread as a build-profile problem.
  //
  // Moving this behind EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS looks like a
  // tidy-up and is the same bug from the other side: store profiles set the flag
  // to "0", so the entitlement would vanish from the store IPA while the
  // provisioning profile still granted it. What keeps push dark is the flag pair
  // (client `EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS` + server `PUSH_ENABLED`) and
  // the separate production-push-internal channel — never the plugin list.
  it("expo config > given the push feature flag is off > then the APNs plugin still ships", () => {
    for (const flag of ["0", "1", undefined]) {
      vi.stubEnv("EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS", flag as string);

      const config = mobileExpoConfig({ config: {} } as Parameters<
        typeof mobileExpoConfig
      >[0]);

      expect(
        config.plugins,
        `expo-notifications must not depend on the push flag (was ${String(flag)})`,
      ).toContain("expo-notifications");

      vi.unstubAllEnvs();
    }
  });

  it("production launch contract > given EAS production profile > then it explicitly targets production public endpoints", () => {
    const easConfig = JSON.parse(
      fs.readFileSync(path.join(mobileRoot, "eas.json"), "utf8"),
    ) as {
      build: Record<string, { env?: Record<string, string> }>;
    };

    expect(easConfig.build.production.env).toMatchObject({
      // Play launch 2026-07-11: production ships live backend account data.
      EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
      EXPO_PUBLIC_API_URL: "https://api.gogocash.co",
      EXPO_PUBLIC_APP_ENV: "production",
      EXPO_PUBLIC_FRONTEND_URL: "https://app.gogocash.co",
    });
    expect(JSON.stringify(easConfig.build.production.env)).not.toContain(
      "staging",
    );
  });

  it("dev launch contract > given EAS development profile > then it targets dev API for Android device QA", () => {
    const easConfig = JSON.parse(
      fs.readFileSync(path.join(mobileRoot, "eas.json"), "utf8"),
    ) as {
      build: Record<string, { env?: Record<string, string> }>;
    };

    expect(easConfig.build.development.env).toMatchObject({
      EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
      EXPO_PUBLIC_API_URL: "https://api-preview.gogocash.co",
      EXPO_PUBLIC_APP_ENV: "dev",
      EXPO_PUBLIC_FRONTEND_URL: "http://localhost:8081",
    });
  });

  it("staging launch contract > given EAS preview profile > then it uses backend account data against staging API", () => {
    const easConfig = JSON.parse(
      fs.readFileSync(path.join(mobileRoot, "eas.json"), "utf8"),
    ) as {
      build: Record<string, { env?: Record<string, string> }>;
    };

    expect(easConfig.build.preview.env).toMatchObject({
      EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
      EXPO_PUBLIC_API_URL: "https://api-preview.gogocash.co",
      EXPO_PUBLIC_APP_ENV: "staging",
      EXPO_PUBLIC_FRONTEND_URL: "https://app-staging.gogocash.co",
    });
    expect(easConfig.build.preview.env?.SENTRY_DISABLE_AUTO_UPLOAD).toBe(
      "true",
    );
  });

  it("EAS launch contract > given every build profile > then it inlines EXPO_PUBLIC_EAS_PROJECT_ID for OTA", () => {
    const easConfig = JSON.parse(
      fs.readFileSync(path.join(mobileRoot, "eas.json"), "utf8"),
    ) as {
      build: Record<string, EasBuildProfile>;
    };
    const easProjectId = "0039c25f-f88e-491d-8da9-85b8d6e66558";

    for (const name of Object.keys(easConfig.build)) {
      const profile = resolveBuildProfile(easConfig.build, name);
      expect(profile.env?.EXPO_PUBLIC_EAS_PROJECT_ID).toBe(easProjectId);
    }
  });

  it("EAS launch contract > given eas.json env blocks > then Firebase keys are not literal $ placeholders", () => {
    const easJson = fs.readFileSync(path.join(mobileRoot, "eas.json"), "utf8");

    expect(easJson).not.toMatch(/\$EXPO_PUBLIC_FIREBASE_/);
  });

  it("EAS launch contract > given eas.json env blocks > then observability keys are not literal $ placeholders", () => {
    const easJson = fs.readFileSync(path.join(mobileRoot, "eas.json"), "utf8");

    expect(easJson).not.toMatch(/\$EXPO_PUBLIC_SENTRY_/);
    expect(easJson).not.toMatch(/\$EXPO_PUBLIC_POSTHOG_/);
  });

  it("EAS launch contract > given eas.json > then observability secrets never live in source", () => {
    const easJson = fs.readFileSync(path.join(mobileRoot, "eas.json"), "utf8");
    const eas = JSON.parse(easJson) as {
      build: Record<
        string,
        { environment?: string; env?: Record<string, string> }
      >;
    };

    expect(easJson).not.toMatch(/REPLACE_WITH_YOUR_SENTRY_DSN/);
    expect(easJson).not.toMatch(/o0\.ingest\.sentry\.io/);
    for (const [name, profile] of Object.entries(eas.build)) {
      expect(profile.env?.EXPO_PUBLIC_SENTRY_DSN, name).toBeUndefined();
    }
  });

  // #1289 item 2. The `$`-sigil checks above only reject an UNEXPANDED
  // placeholder. A real inlined value — "EXPO_PUBLIC_POSTHOG_KEY": "phc_live…"
  // — sailed straight through, which is the one shape that actually does
  // damage: eas.json's inline `env` wins over the EAS environment, so a
  // committed key silently SHADOWS the expo.dev value that
  // docs/posthog-native-verification.md makes the single sanctioned carrier.
  // Same placeholder-that-validates class as the fake Sentry DSN, just
  // inverted — here the well-formed value is the problem.
  const posthogKeyViolations = (eas: {
    build: Record<string, { env?: Record<string, string> }>;
  }): string[] =>
    Object.entries(eas.build)
      .filter(
        ([, profile]) => profile.env?.EXPO_PUBLIC_POSTHOG_KEY !== undefined,
      )
      .map(([name]) => `build.${name}.env.EXPO_PUBLIC_POSTHOG_KEY`);

  it("EAS launch contract > given eas.json > then no profile inlines the PostHog key at all", () => {
    const eas = JSON.parse(
      fs.readFileSync(path.join(mobileRoot, "eas.json"), "utf8"),
    ) as { build: Record<string, { env?: Record<string, string> }> };

    expect(posthogKeyViolations(eas)).toEqual([]);
  });

  // The load-bearing failing case: a guard that only rejects the sigil is not a
  // guard against the value. Both forms must bite.
  it.each([
    ["a real project key", "phc_UM5i50kvCKW8wTXrInMjQrFWzTplgEpTbAm44WxDuBW"],
    ["an unexpanded sigil", "$EXPO_PUBLIC_POSTHOG_KEY"],
    ["an empty string", ""],
  ])(
    "EAS launch contract > given %s inlined > then the guard rejects it",
    (_label, value) => {
      const eas = JSON.parse(
        fs.readFileSync(path.join(mobileRoot, "eas.json"), "utf8"),
      ) as { build: Record<string, { env?: Record<string, string> }> };
      eas.build.production.env = {
        ...eas.build.production.env,
        EXPO_PUBLIC_POSTHOG_KEY: value,
      };

      expect(posthogKeyViolations(eas)).toEqual([
        "build.production.env.EXPO_PUBLIC_POSTHOG_KEY",
      ]);
    },
  );

  it("EAS launch contract > given store profiles > then EAS environments are bound for PostHog/Firebase secrets — #1124 L1-02", () => {
    const eas = JSON.parse(
      fs.readFileSync(path.join(mobileRoot, "eas.json"), "utf8"),
    ) as {
      build: Record<string, { environment?: string; extends?: string }>;
    };

    expect(eas.build.preview?.environment).toBe("preview");
    expect(eas.build.closedtest?.environment).toBe("preview");
    expect(eas.build.beta?.environment).toBe("preview");
    expect(eas.build.production?.environment).toBe("production");
    expect(eas.build["production-closed"]?.extends).toBe("production");
  });

  it("production env guard > given cleartext production URLs > then startup rejects the config", () => {
    expect(() =>
      validateMobileEnv({
        accountDataSource: "disabled",
        apiUrl: "http://api.gogocash.co",
        appEnv: "production",
        frontendUrl: "https://app.gogocash.co",
        posthogHost: "",
        posthogKey: "",
        gaMeasurementId: "",
        sentryDsn: "",
      }),
    ).toThrow("Production Expo API URL must use HTTPS.");

    expect(() =>
      validateMobileEnv({
        accountDataSource: "fixtures",
        apiUrl: "https://api.gogocash.co",
        appEnv: "production",
        frontendUrl: "https://app.gogocash.co",
        posthogHost: "",
        posthogKey: "",
        gaMeasurementId: "",
        sentryDsn: "",
      }),
    ).toThrow("Production Expo account data source cannot use fixtures.");
  });

  it("production launch contract > given Expo app links > then production app domain is configured", () => {
    const config = mobileExpoConfig({ config: {} } as Parameters<
      typeof mobileExpoConfig
    >[0]);

    expect(config.ios?.associatedDomains).toContain("applinks:app.gogocash.co");
  });

  // #1870. The plugin writes NSFaceIDUsageDescription into every IPA whether or
  // not we pass options, so the only question is WHICH string ships. Dropping
  // back to the bare "expo-secure-store" entry silently restores the vendor
  // default — a permission prompt that explains nothing — and nothing else in
  // CI would notice, because the key is still present and the build still
  // succeeds.
  it("production launch contract > given the secure store plugin > then Face ID is explained in our own words", () => {
    const config = mobileExpoConfig({ config: {} } as Parameters<
      typeof mobileExpoConfig
    >[0]);

    const entry = (config.plugins ?? []).find(
      (plugin: unknown) =>
        Array.isArray(plugin) && plugin[0] === "expo-secure-store",
    );

    expect(
      entry,
      "expo-secure-store must be listed with options, not bare",
    ).toBeDefined();
    const faceIDPermission = (
      entry as [string, { faceIDPermission?: string }]
    )?.[1]?.faceIDPermission;
    expect(faceIDPermission).toBeTruthy();
    expect(faceIDPermission).not.toBe(
      "Allow $(PRODUCT_NAME) to access your Face ID biometric data.",
    );
    // Apple wants the reason, not the mechanism.
    expect(faceIDPermission).toContain("sign in");
  });

  it("mobile session contract > given web session fields > then preserves the same native keys", () => {
    expect(mobileSessionFields).toEqual([
      "_id",
      "email",
      "username",
      "access_token",
      "refresh_token",
      "wallet",
      "region",
      "market",
      "mobile",
      "birthdate",
      "gender",
      "id_telegram",
      "provider",
      "is_new_user",
      "auth_flow",
      "avatar_url",
      "membership_tier",
      "has_email_password",
    ]);
  });

  it("gototrack config > given Android UsageStats MVP > then declares Usage Access and FGS monitor permissions", () => {
    const appConfigSource = fs.readFileSync(
      path.join(mobileRoot, "app.config.js"),
      "utf8",
    );
    const pluginSource = fs.readFileSync(
      path.join(mobileRoot, "plugins/withGototrackUsageAccess.js"),
      "utf8",
    );
    const {
      applyGototrackUsageAccessManifest,
      GOGOSENSE_USAGE_STATS_PERMISSION,
    } = requireFromTest("../../plugins/withGototrackUsageAccess.js") as {
      applyGototrackUsageAccessManifest: (
        manifest: Record<string, any>,
      ) => Record<string, any>;
      GOGOSENSE_USAGE_STATS_PERMISSION: string;
    };
    const manifest = applyGototrackUsageAccessManifest(
      { manifest: { $: {} } }.manifest,
    );
    const duplicateSafeManifest = applyGototrackUsageAccessManifest(manifest);
    const usagePermissions = duplicateSafeManifest["uses-permission"] as Array<{
      $?: Record<string, string>;
    }>;

    expect(appConfigSource).toContain("./plugins/withGototrackUsageAccess");
    expect(pluginSource).toContain("android.permission.PACKAGE_USAGE_STATS");
    expect(pluginSource).not.toContain("android.permission.QUERY_ALL_PACKAGES");
    expect(pluginSource).not.toContain("BIND_NOTIFICATION_LISTENER_SERVICE");
    expect(pluginSource).not.toContain("<service");
    expect(duplicateSafeManifest.$["xmlns:tools"]).toBe(
      "http://schemas.android.com/tools",
    );
    expect(usagePermissions).toHaveLength(4);
    const usageStatsPermission = usagePermissions.find(
      (entry) =>
        entry?.$?.["android:name"] === GOGOSENSE_USAGE_STATS_PERMISSION,
    );
    expect(usageStatsPermission?.$).toMatchObject({
      "android:name": GOGOSENSE_USAGE_STATS_PERMISSION,
      "tools:ignore": "ProtectedPermissions",
    });
    expect(
      usagePermissions.filter(
        (entry) =>
          entry?.$?.["android:name"] === GOGOSENSE_USAGE_STATS_PERMISSION,
      ),
    ).toHaveLength(1);
  });

  it("mobile route lookup > given a native path > then returns the matching route contract", () => {
    expect(findRouteByNativePath("/shop/[id]")).toMatchObject({
      id: "shopDetail",
      webPath: "/shop/[id]",
      nativePath: "/shop/[id]",
      featureGroup: "shops",
    });
  });
});
