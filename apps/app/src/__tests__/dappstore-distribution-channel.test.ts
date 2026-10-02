import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  DAPP_STORE_UPDATE_CHANNELS as CHANNELS_FROM_MODULE,
  isDappStoreUpdateChannel as isDappStoreFromModule,
} from "@mobile/config/distributionChannel";
import {
  DAPP_STORE_UPDATE_CHANNELS,
  isDappStoreUpdateChannel,
  isProductionUpdateChannel,
  validateMobileEnv,
  type MobileEnv,
} from "@mobile/config/env";

/*
 * Solana dApp Store lanes (#2995). The native expo-updates channel is the
 * distribution identity: both lanes keep updates enabled so the channel is
 * reported, and everything Play-only (OTA, Play Integrity, GoGoPass billing)
 * keys off these exact channel strings.
 */

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

type EasProfile = {
  extends?: string;
  channel?: string;
  distribution?: string;
  developmentClient?: boolean;
  android?: {
    buildType?: string;
    credentialsSource?: string;
    distribution?: string;
  };
  env?: Record<string, string>;
};
const eas = JSON.parse(
  fs.readFileSync(path.join(mobileRoot, "eas.json"), "utf8"),
) as { build: Record<string, EasProfile>; submit: Record<string, unknown> };

function resolveProfile(name: string): EasProfile {
  const profile = eas.build[name];
  expect(profile, `eas.json build.${name}`).toBeTruthy();
  if (!profile.extends) return profile;
  const parent = resolveProfile(profile.extends);
  return {
    ...parent,
    ...profile,
    android: { ...parent.android, ...profile.android },
    env: { ...parent.env, ...profile.env },
    extends: undefined,
  };
}

const PRODUCTION_IDENTITY: MobileEnv = {
  accountDataSource: "backend",
  apiUrl: "https://api.gogocash.co",
  appEnv: "production",
  frontendUrl: "https://app.gogocash.co",
  posthogHost: "",
  posthogKey: "",
  gaMeasurementId: "",
};

describe("DAPP_STORE_UPDATE_CHANNELS", () => {
  it("lists exactly the two dApp Store channels, re-exported unchanged from env.ts", () => {
    expect([...DAPP_STORE_UPDATE_CHANNELS]).toEqual([
      "production-dappstore",
      "dappstore-devnet",
    ]);
    expect(DAPP_STORE_UPDATE_CHANNELS).toBe(CHANNELS_FROM_MODULE);
    expect(isDappStoreUpdateChannel).toBe(isDappStoreFromModule);
  });

  it("each channel is the eas.json channel of the same-named build profile", () => {
    for (const channel of DAPP_STORE_UPDATE_CHANNELS) {
      expect(eas.build[channel]?.channel, channel).toBe(channel);
    }
  });

  it("no other eas.json profile reports a dApp Store channel", () => {
    for (const [name, profile] of Object.entries(eas.build)) {
      if ((DAPP_STORE_UPDATE_CHANNELS as readonly string[]).includes(name))
        continue;
      expect(isDappStoreUpdateChannel(resolveProfile(name).channel), name).toBe(
        false,
      );
      expect(
        profile.channel === undefined ||
          !isDappStoreUpdateChannel(profile.channel),
      ).toBe(true);
    }
  });
});

describe("isDappStoreUpdateChannel", () => {
  it("accepts only the exact channel strings", () => {
    expect(isDappStoreUpdateChannel("production-dappstore")).toBe(true);
    expect(isDappStoreUpdateChannel("dappstore-devnet")).toBe(true);
    for (const channel of [
      undefined,
      "",
      "staging",
      "production",
      "production-gogopass",
      "development",
      " dappstore-devnet",
      "dappstore-devnet ",
      "DAPPSTORE-DEVNET",
      "production-dappstore-x",
      "dappstore-pilot",
    ]) {
      expect(isDappStoreUpdateChannel(channel), String(channel)).toBe(false);
    }
  });
});

describe("isProductionUpdateChannel > dApp Store lanes", () => {
  it("production-dappstore carries the production identity; dappstore-devnet does not", () => {
    expect(isProductionUpdateChannel("production-dappstore")).toBe(true);
    expect(isProductionUpdateChannel("dappstore-devnet")).toBe(false);
  });

  it("validateMobileEnv > production-dappstore with a non-production identity > throws", () => {
    expect(() =>
      validateMobileEnv({
        ...PRODUCTION_IDENTITY,
        apiUrl: "https://api-preview.gogocash.co",
        updateChannel: "production-dappstore",
      }),
    ).toThrow(
      "Production update channel requires the exact production mobile identity.",
    );
    expect(() =>
      validateMobileEnv({
        ...PRODUCTION_IDENTITY,
        appEnv: "staging",
        updateChannel: "production-dappstore",
      }),
    ).toThrow(
      "Production update channel requires the exact production mobile identity.",
    );
  });

  it("validateMobileEnv > production-dappstore with the production identity > passes", () => {
    const env = {
      ...PRODUCTION_IDENTITY,
      updateChannel: "production-dappstore",
    };
    expect(validateMobileEnv(env)).toEqual(env);
  });

  it("validateMobileEnv > dappstore-devnet on the preview identity > passes", () => {
    const env: MobileEnv = {
      ...PRODUCTION_IDENTITY,
      apiUrl: "https://api-preview.gogocash.co",
      appEnv: "staging",
      frontendUrl: "https://app-staging.gogocash.co",
      updateChannel: "dappstore-devnet",
    };
    expect(validateMobileEnv(env)).toEqual(env);
  });
});

describe("eas.json > dApp Store build profiles", () => {
  it("production-dappstore > production API, local-keystore APK, arm64 only, Solana and GoGoPass off", () => {
    const own = eas.build["production-dappstore"];
    expect(own.extends).toBe("production");
    expect(own.channel).toBe("production-dappstore");
    expect(own.android).toEqual({
      buildType: "apk",
      credentialsSource: "local",
    });

    const resolved = resolveProfile("production-dappstore");
    expect(resolved.distribution).toBeUndefined();
    expect(resolved.developmentClient).toBeUndefined();
    expect(resolved.env).toMatchObject({
      EXPO_PUBLIC_API_URL: "https://api.gogocash.co",
      EXPO_PUBLIC_FRONTEND_URL: "https://app.gogocash.co",
      EXPO_PUBLIC_APP_ENV: "production",
      EXPO_PUBLIC_ENABLE_SOLANA_WALLET: "0",
      EXPO_PUBLIC_ENABLE_GOGOPASS: "0",
      EXPO_PUBLIC_ENABLE_GOTOTRACK: "0",
      ORG_GRADLE_PROJECT_reactNativeArchitectures: "arm64-v8a",
    });
    expect(resolved.env?.EXPO_PUBLIC_SOLANA_CLUSTER).toBeUndefined();
  });

  it("dappstore-devnet > preview API, EAS-managed (Play upload) key, internal APK, Solana devnet on", () => {
    const own = eas.build["dappstore-devnet"];
    expect(own.extends).toBe("preview");
    // preview's channel is "staging": the lane must never share it.
    expect(eas.build.preview.channel).toBe("staging");
    expect(own.channel).toBe("dappstore-devnet");
    expect(own.android).toEqual({ buildType: "apk" });

    const resolved = resolveProfile("dappstore-devnet");
    expect(resolved.distribution).toBe("internal");
    expect(resolved.android?.credentialsSource).toBeUndefined();
    expect(resolved.env).toMatchObject({
      EXPO_PUBLIC_API_URL: "https://api-preview.gogocash.co",
      EXPO_PUBLIC_APP_ENV: "staging",
      EXPO_PUBLIC_ENABLE_SOLANA_WALLET: "1",
      EXPO_PUBLIC_SOLANA_CLUSTER: "devnet",
      EXPO_PUBLIC_ENABLE_GOGOPASS: "0",
      EXPO_PUBLIC_ENABLE_GOTOTRACK: "0",
      ORG_GRADLE_PROJECT_reactNativeArchitectures: "arm64-v8a",
    });
  });

  it("neither lane has a submit entry, and there is no dappstore-pilot profile", () => {
    for (const name of [...DAPP_STORE_UPDATE_CHANNELS, "dappstore-pilot"]) {
      expect(eas.submit[name], `submit.${name}`).toBeUndefined();
    }
    expect(eas.build["dappstore-pilot"]).toBeUndefined();
  });
});
