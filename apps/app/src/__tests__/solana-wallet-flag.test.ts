import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  resolveSolanaWalletMode,
  type SolanaWalletMode,
} from "@mobile/config/featureFlags";

/*
 * EXPO_PUBLIC_ENABLE_SOLANA_WALLET (#2995) is a fail-CLOSED build-time ceiling
 * for the Solana USDC withdraw surface (B3). It is enabled only on Android,
 * with the literal flag "1", the literal cluster "devnet", and either the
 * dappstore-devnet channel or a __DEV__ client. The dev row is keyed on
 * __DEV__, never on the channel: a dev client reports a null channel (FEAS-10).
 * production-dappstore is always hidden in v1.
 */

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

const FLAGS = [undefined, "", "0", "1", "true", " 1", "1 "] as const;
const CLUSTERS = [
  undefined,
  "",
  "devnet",
  "Devnet",
  "mainnet",
  "mainnet-beta",
  "testnet",
] as const;
const CHANNELS = [
  undefined,
  "",
  "staging",
  "production",
  "production-dappstore",
  "dappstore-devnet",
  " dappstore-devnet",
  "development",
] as const;
const IS_DEV = [true, false] as const;
const PLATFORMS = ["android", "ios", "web", ""] as const;

/** Independent oracle, written as the rule reads, not as the code is shaped. */
function oracle(row: {
  flag: string | undefined;
  cluster: string | undefined;
  updateChannel: string | undefined;
  isDev: boolean;
  platformOS: string;
}): SolanaWalletMode {
  const androidOnly = row.platformOS === "android";
  const literallyOn = row.flag === "1";
  const devnetOnly = row.cluster === "devnet";
  const allowedBuild = row.updateChannel === "dappstore-devnet" || row.isDev;
  return androidOnly && literallyOn && devnetOnly && allowedBuild
    ? "enabled"
    : "hidden";
}

describe("resolveSolanaWalletMode > exhaustive truth table", () => {
  it("matches the oracle on every combination", () => {
    let rows = 0;
    let enabled = 0;
    for (const flag of FLAGS) {
      for (const cluster of CLUSTERS) {
        for (const updateChannel of CHANNELS) {
          for (const isDev of IS_DEV) {
            for (const platformOS of PLATFORMS) {
              const row = { flag, cluster, updateChannel, isDev, platformOS };
              const actual = resolveSolanaWalletMode(row);
              expect(actual, JSON.stringify(row)).toBe(oracle(row));
              rows += 1;
              if (actual === "enabled") enabled += 1;
            }
          }
        }
      }
    }
    // An empty or truncated loop cannot pass.
    expect(rows).toBe(7 * 7 * 8 * 2 * 4);
    // android x "1" x "devnet" x (8 channels with __DEV__ + dappstore-devnet without).
    expect(enabled).toBe(8 + 1);
  });

  it("production-dappstore is hidden in every combination", () => {
    for (const flag of FLAGS) {
      for (const cluster of CLUSTERS) {
        for (const platformOS of PLATFORMS) {
          expect(
            resolveSolanaWalletMode({
              flag,
              cluster,
              updateChannel: "production-dappstore",
              isDev: false,
              platformOS,
            }),
          ).toBe("hidden");
        }
      }
    }
  });

  it("dev client (null channel, __DEV__) > enabled only with flag 1 and cluster devnet", () => {
    const dev = {
      updateChannel: undefined,
      isDev: true,
      platformOS: "android",
    };
    expect(
      resolveSolanaWalletMode({ ...dev, flag: "1", cluster: "devnet" }),
    ).toBe("enabled");
    expect(
      resolveSolanaWalletMode({ ...dev, flag: "1", cluster: "mainnet-beta" }),
    ).toBe("hidden");
    expect(
      resolveSolanaWalletMode({ ...dev, flag: "1", cluster: undefined }),
    ).toBe("hidden");
    expect(
      resolveSolanaWalletMode({ ...dev, flag: undefined, cluster: "devnet" }),
    ).toBe("hidden");
  });

  it("a release build that only claims the development channel stays hidden", () => {
    expect(
      resolveSolanaWalletMode({
        flag: "1",
        cluster: "devnet",
        updateChannel: "development",
        isDev: false,
        platformOS: "android",
      }),
    ).toBe("hidden");
  });

  it("dappstore-devnet on iOS or web stays hidden", () => {
    for (const platformOS of ["ios", "web"]) {
      expect(
        resolveSolanaWalletMode({
          flag: "1",
          cluster: "devnet",
          updateChannel: "dappstore-devnet",
          isDev: false,
          platformOS,
        }),
      ).toBe("hidden");
    }
  });
});

describe("getSolanaWalletMode > source contract", () => {
  const source = fs.readFileSync(
    path.join(mobileRoot, "src/config/featureFlags.ts"),
    "utf8",
  );

  it("reads both variables by their literal names so Metro inlines them", () => {
    expect(source).toContain("process.env.EXPO_PUBLIC_ENABLE_SOLANA_WALLET");
    expect(source).toContain("process.env.EXPO_PUBLIC_SOLANA_CLUSTER");
  });

  it("is fail-closed: literal '1' and literal 'devnet', never the default-on helper", () => {
    const body =
      /export function resolveSolanaWalletMode\([\s\S]*?\n\}\n/.exec(
        source,
      )?.[0] ?? "";
    expect(body).toContain('flag === "1"');
    expect(body).toContain('cluster === "devnet"');
    expect(body).not.toContain("resolveFeatureEnabled");
  });

  it("keys the dev row on __DEV__ and the channel on the native reader", () => {
    const reader =
      /export function getSolanaWalletMode\([\s\S]*?\n\}\n/.exec(source)?.[0] ??
      "";
    expect(reader).toContain("readNativeUpdateChannel()");
    expect(reader).toContain("__DEV__");
    expect(reader).toContain("Platform.OS");
  });
});

describe("eas.json > Solana flag pins", () => {
  type Profile = { extends?: string; env?: Record<string, string> };
  const eas = JSON.parse(
    fs.readFileSync(path.join(mobileRoot, "eas.json"), "utf8"),
  ) as {
    build: Record<string, Profile>;
  };
  const resolveEnv = (name: string): Record<string, string> => {
    const profile = eas.build[name];
    return {
      ...(profile.extends ? resolveEnv(profile.extends) : {}),
      ...profile.env,
    };
  };

  it("every profile resolves the flag to '0' except dappstore-devnet ('1')", () => {
    for (const name of Object.keys(eas.build)) {
      expect(resolveEnv(name).EXPO_PUBLIC_ENABLE_SOLANA_WALLET, name).toBe(
        name === "dappstore-devnet" ? "1" : "0",
      );
    }
  });

  it("every base profile (no extends) pins the flag itself", () => {
    for (const [name, profile] of Object.entries(eas.build)) {
      if (profile.extends) continue;
      expect(profile.env?.EXPO_PUBLIC_ENABLE_SOLANA_WALLET, name).toBe("0");
    }
  });

  it("only dappstore-devnet sets a cluster, and it is devnet", () => {
    for (const name of Object.keys(eas.build)) {
      expect(resolveEnv(name).EXPO_PUBLIC_SOLANA_CLUSTER, name).toBe(
        name === "dappstore-devnet" ? "devnet" : undefined,
      );
    }
  });
});
