import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isDailyCheckinEnabled,
  isFlashSaleEnabled,
  isFloatingWidgetEnabled,
  isHomeMoreFeedEnabled,
  resolveDailyCheckinEnabled,
  resolveFlashSaleEnabled,
  resolveFloatingWidgetEnabled,
  resolveHomeMoreFeedEnabled,
} from "@mobile/config/featureFlags";

import {
  resolveGoGoPassEnabled,
  resolveGoGoPassUpsellEnabled,
  resolveSolanaWalletMode,
} from "@mobile/config/featureFlags";

/**
 * #2071 — fail-open EXPO_PUBLIC_ENABLE_* CI contract.
 *
 * Customer flags resolve enabled unless the literal string "0" is present.
 * An omitted Docker ARG is undefined → enabled. Every new fail-open flag must
 * therefore declare `ARG EXPO_PUBLIC_ENABLE_FOO=0` in both web Dockerfiles,
 * unless it is on the launched allowlist (credit-score #959 Phase 4).
 *
 * Fail-closed flags (`=== "1"`) are the opposite contract and must not be
 * forced to ARG=0.
 */

const mobileRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

const FLAG_RE = /EXPO_PUBLIC_ENABLE_[A-Z0-9_]+/g;
const ARG_RE = /^ARG (EXPO_PUBLIC_ENABLE_[A-Z0-9_]+)(?:=(\S+))?\s*$/gm;

const LAUNCHED_FAIL_OPEN = new Set([
  "EXPO_PUBLIC_ENABLE_CREDIT_SCORE",
  "EXPO_PUBLIC_ENABLE_GOTOTRACK_CATALOG",
  "EXPO_PUBLIC_ENABLE_SPEND",
  "EXPO_PUBLIC_ENABLE_COMPARE",
]);

const FAIL_CLOSED = new Set([
  "EXPO_PUBLIC_ENABLE_BIOMETRIC_UNLOCK",
  "EXPO_PUBLIC_ENABLE_WEBMCP",
  "EXPO_PUBLIC_ENABLE_SPONSOR_MVP_E",
  // Kill activation is fail-closed (`=== "1"`); unset means not killed (#2466).
  "EXPO_PUBLIC_ENABLE_SPONSOR_KILL_ALL",
  // GoGoPass sells real subscriptions: fail-closed since the subscribe launch
  // (brief section 9). Both web Dockerfiles still pin ARG=0 explicitly.
  "EXPO_PUBLIC_ENABLE_GOGOPASS",
  "EXPO_PUBLIC_ENABLE_GOGOPASS_UPSELL",
  // Launch V2 overlay (owner decision 4, 2026-09-27): opt-in `=== "1"`.
  "EXPO_PUBLIC_ENABLE_LAUNCH_V2",
  // Solana USDC withdraw ceiling (#2995): literal "1" + devnet + Android +
  // dappstore-devnet or __DEV__. Both web Dockerfiles still pin ARG=0
  // explicitly (dedicated test below).
  "EXPO_PUBLIC_ENABLE_SOLANA_WALLET",
]);

const WEB_DOCKERFILES = [
  "Dockerfile.web.railway",
  "Dockerfile.web.depot",
] as const;

function flagsFromFeatureFlags(): string[] {
  const src = fs.readFileSync(
    path.join(mobileRoot, "src/config/featureFlags.ts"),
    "utf8",
  );
  return [...new Set(src.match(FLAG_RE) ?? [])].sort();
}

function argMap(dockerSrc: string): Map<string, string | undefined> {
  const found = new Map<string, string | undefined>();
  for (const match of dockerSrc.matchAll(ARG_RE)) {
    found.set(match[1], match[2]);
  }
  return found;
}

describe("EXPO_PUBLIC_ENABLE_* Docker ARG contract (#2071)", () => {
  const flags = flagsFromFeatureFlags();

  it("finds the fail-open flags so a broken scan cannot pass vacuously", () => {
    expect(flags).toContain("EXPO_PUBLIC_ENABLE_GOGOPASS");
    expect(flags).toContain("EXPO_PUBLIC_ENABLE_CREDIT_SCORE");
    expect(flags).toContain("EXPO_PUBLIC_ENABLE_REWARDED_ADS");
    expect(flags.length).toBeGreaterThan(3);
  });

  it.each(WEB_DOCKERFILES)(
    "%s declares ARG=0 for every unlaunched fail-open flag",
    (file) => {
      const docker = fs.readFileSync(path.join(mobileRoot, file), "utf8");
      const args = argMap(docker);
      const missingDefault: string[] = [];
      const missingArg: string[] = [];

      for (const flag of flags) {
        if (FAIL_CLOSED.has(flag)) continue;
        if (!args.has(flag)) {
          if (LAUNCHED_FAIL_OPEN.has(flag)) continue;
          missingArg.push(flag);
          continue;
        }
        if (LAUNCHED_FAIL_OPEN.has(flag)) continue;
        if (args.get(flag) !== "0") missingDefault.push(flag);
      }

      expect({ missingArg, missingDefault }).toEqual({
        missingArg: [],
        missingDefault: [],
      });
    },
  );

  it("lists only flags whose resolver really is fail-closed", () => {
    // A flag in FAIL_CLOSED escapes the ARG=0 check above, so its resolver must
    // treat unset (an omitted ARG) as off.
    const resolveSolanaWalletEnabled = (flag: string | undefined) =>
      resolveSolanaWalletMode({
        flag,
        cluster: "devnet",
        updateChannel: "dappstore-devnet",
        isDev: false,
        platformOS: "android",
      }) === "enabled";
    for (const resolve of [
      resolveGoGoPassEnabled,
      resolveGoGoPassUpsellEnabled,
      resolveSolanaWalletEnabled,
    ]) {
      expect(resolve(undefined)).toBe(false);
      expect(resolve("")).toBe(false);
      expect(resolve("1")).toBe(true);
    }
  });

  it("does not fail-close launched credit-score with ARG default 0", () => {
    for (const file of WEB_DOCKERFILES) {
      const docker = fs.readFileSync(path.join(mobileRoot, file), "utf8");
      expect(docker).toMatch(/^ARG EXPO_PUBLIC_ENABLE_CREDIT_SCORE$/m);
      expect(docker).not.toMatch(/^ARG EXPO_PUBLIC_ENABLE_CREDIT_SCORE=0$/m);
    }
  });
});

/**
 * v2 Home engagement flags (docs/superpowers/plans/2026-09-27-v2-engagement.md,
 * slice S02): Daily Rewards, More from GoGoCash, Flash Sale, Floating widget.
 *
 * All four are fail-CLOSED (`=== "1"`), inverting featureFlags.ts's fail-open
 * default: an omitted EAS env entry or Docker ARG must never ship an unlaunched
 * points/coupon surface. They are deliberately NOT in the FAIL_CLOSED exemption
 * above, so the generic scan still demands `ARG …=0` in both web Dockerfiles —
 * without the declaration Metro cannot see the flag at all. They are the
 * build-time ceiling only; the per-request server kill switches are the brakes.
 */
const V2_ENGAGEMENT_FLAGS = [
  {
    env: "EXPO_PUBLIC_ENABLE_DAILY_CHECKIN",
    resolverName: "resolveDailyCheckinEnabled",
    resolve: resolveDailyCheckinEnabled,
    read: isDailyCheckinEnabled,
  },
  {
    env: "EXPO_PUBLIC_ENABLE_HOME_V2_MORE_FEED",
    resolverName: "resolveHomeMoreFeedEnabled",
    resolve: resolveHomeMoreFeedEnabled,
    read: isHomeMoreFeedEnabled,
  },
  {
    env: "EXPO_PUBLIC_ENABLE_FLASH_SALE",
    resolverName: "resolveFlashSaleEnabled",
    resolve: resolveFlashSaleEnabled,
    read: isFlashSaleEnabled,
  },
  {
    env: "EXPO_PUBLIC_ENABLE_FLOATING_WIDGET",
    resolverName: "resolveFloatingWidgetEnabled",
    resolve: resolveFloatingWidgetEnabled,
    read: isFloatingWidgetEnabled,
  },
] as const;

type EasBuildProfile = {
  extends?: string;
  env?: Record<string, string>;
};

function readMobileFile(relativePath: string): string {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

/** EAS merges `env` down an `extends` chain; the child's keys win. */
function effectiveEasEnv(
  profiles: Record<string, EasBuildProfile>,
  name: string,
  seen: ReadonlySet<string> = new Set(),
): Record<string, string> {
  const profile = profiles[name];
  expect(profile, `eas.json build profile "${name}"`).toBeDefined();
  expect(seen.has(name), `eas.json extends cycle at "${name}"`).toBe(false);
  const parent = profile.extends
    ? effectiveEasEnv(profiles, profile.extends, new Set([...seen, name]))
    : {};
  return { ...parent, ...(profile.env ?? {}) };
}

describe.each(V2_ENGAGEMENT_FLAGS)(
  "v2 engagement flag $env (fail-closed resolver)",
  ({ env, resolve, read }) => {
    afterEach(() => vi.unstubAllEnvs());

    it("given unset > then it is off", () => {
      expect(resolve(undefined)).toBe(false);
    });

    it('given any value other than the literal "1" > then it stays off', () => {
      for (const value of [
        "",
        "0",
        "true",
        "TRUE",
        "yes",
        "on",
        "01",
        "2",
        " 1",
        "1 ",
      ]) {
        expect(resolve(value), JSON.stringify(value)).toBe(false);
      }
    });

    it('given the literal "1" > then it is on', () => {
      expect(resolve("1")).toBe(true);
    });

    it("given the env is unset at runtime > then the reader returns false", () => {
      vi.stubEnv(env, undefined);
      expect(read()).toBe(false);
    });

    it('given the env is "0" or "true" at runtime > then the reader returns false', () => {
      vi.stubEnv(env, "0");
      expect(read()).toBe(false);
      vi.stubEnv(env, "true");
      expect(read()).toBe(false);
    });

    it('given the env is "1" at runtime > then the reader returns true', () => {
      vi.stubEnv(env, "1");
      expect(read()).toBe(true);
    });
  },
);

describe.each(V2_ENGAGEMENT_FLAGS)(
  "v2 engagement flag $env (source-pinned wiring)",
  ({ env, resolverName }) => {
    it('the resolver compares to the literal "1" and never reuses the fail-open helper', () => {
      const src = readMobileFile("src/config/featureFlags.ts");
      const start = src.indexOf(`export function ${resolverName}(`);
      expect(start, `${resolverName} is exported`).toBeGreaterThan(-1);
      const body = src.slice(start, src.indexOf("\n}", start));
      expect(body).toContain('value === "1"');
      expect(body).not.toContain("resolveFeatureEnabled");
    });

    it("the reader uses a direct process.env member access so Metro inlines it", () => {
      const src = readMobileFile("src/config/featureFlags.ts");
      expect(src).toContain(`process.env.${env}`);
    });

    it.each(WEB_DOCKERFILES)(
      "%s declares ARG=0 and forwards the flag to the bundle",
      (file) => {
        const docker = readMobileFile(file);
        expect(docker).toMatch(new RegExp(`^ARG ${env}=0$`, "m"));
        expect(docker).toContain(`${env}=$${env}`);
      },
    );

    it('every eas.json build profile resolves the flag to "0"', () => {
      const eas = JSON.parse(readMobileFile("eas.json")) as {
        build: Record<string, EasBuildProfile>;
      };
      const names = Object.keys(eas.build);
      expect(names.length).toBeGreaterThan(5);
      const leaked = names.filter(
        (name) => effectiveEasEnv(eas.build, name)[env] !== "0",
      );
      expect(leaked).toEqual([]);
    });

    it(".env.example documents the flag as fail-closed", () => {
      const example = readMobileFile(".env.example");
      expect(example).toContain(`# ${env}=1`);
      expect(example).not.toMatch(new RegExp(`^${env}=`, "m"));
    });

    it("docs/railway-env-matrix.md lists the flag", () => {
      const matrix = fs.readFileSync(
        path.join(mobileRoot, "../../docs/railway-env-matrix.md"),
        "utf8",
      );
      expect(matrix).toContain(env);
    });
  },
);

/**
 * Solana USDC withdraw ceiling (#2995). In FAIL_CLOSED, so the generic scan
 * above skips it; this block still pins the explicit ARG=0 and the forward in
 * both web Dockerfiles (the GoGoPass precedent). Web is hidden by platform
 * anyway, so EXPO_PUBLIC_SOLANA_CLUSTER gets no ARG.
 */
describe("EXPO_PUBLIC_ENABLE_SOLANA_WALLET (fail-closed, #2995)", () => {
  const env = "EXPO_PUBLIC_ENABLE_SOLANA_WALLET";

  it.each(WEB_DOCKERFILES)("%s declares ARG=0 and forwards the flag to the bundle", (file) => {
    const docker = readMobileFile(file);
    expect(docker).toMatch(new RegExp(`^ARG ${env}=0$`, "m"));
    expect(docker).toContain(`${env}=$${env}`);
    expect(docker).not.toMatch(/^ARG EXPO_PUBLIC_SOLANA_CLUSTER/m);
  });

  it(".env.example documents the flag and cluster as commented opt-ins only", () => {
    const example = readMobileFile(".env.example");
    expect(example).toContain(`# ${env}=1`);
    expect(example).toContain("# EXPO_PUBLIC_SOLANA_CLUSTER=devnet");
    expect(example).not.toMatch(new RegExp(`^${env}=`, "m"));
    expect(example).not.toMatch(/^EXPO_PUBLIC_SOLANA_CLUSTER=/m);
  });
});
