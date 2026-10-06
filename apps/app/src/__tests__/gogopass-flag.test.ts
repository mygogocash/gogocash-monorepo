import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  filterGoGoPassMenuItems,
  isGoGoPassEnabled,
  resolveGoGoPassEnabled,
} from "@mobile/config/featureFlags";
import { profileHubMenuItems } from "@mobile/design/webDesignParity";

// #2995: GoGoPass sells through Play Billing, which cannot work off Play, so
// the dApp Store channels force it off. The native channel reader is mocked so
// each case can claim a channel; the default (undefined) keeps every other
// case in this file on today's behaviour.
const channel = vi.hoisted(() => ({ current: undefined as string | undefined }));
vi.mock("@mobile/config/distributionChannel", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/config/distributionChannel")>();
  return { ...actual, readNativeUpdateChannel: () => channel.current };
});

// GoGoPass rollout flag. It started (2026-07) as a fail-open flag like
// EXPO_PUBLIC_ENABLE_GOTOTRACK: only the literal "0" hid it, so an unset env
// showed the paywall. The subscribe launch (brief section 9, 2026-09-27) makes
// it fail-CLOSED like every other new GoGoPass flag: ONLY the literal "1"
// shows GoGoPass, so an omitted EAS env, Docker ARG or `eas update` shell can
// never put a paywall that sells real subscriptions in front of members.

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string): string {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

describe("resolveGoGoPassEnabled", () => {
  it("given unset > then GoGoPass is hidden (fail-closed)", () => {
    expect(resolveGoGoPassEnabled(undefined)).toBe(false);
  });

  it('given the literal "0" > then GoGoPass is hidden', () => {
    expect(resolveGoGoPassEnabled("0")).toBe(false);
  });

  it('given "1" > then GoGoPass is enabled', () => {
    expect(resolveGoGoPassEnabled("1")).toBe(true);
  });

  it('given any other string ("", "true", "yes", " 1", "on") > then GoGoPass stays hidden', () => {
    // ONLY the literal "1" shows it, the same contract as the upsell and
    // plan-change flags.
    for (const value of ["", "true", "yes", " 1", "on", "false", "off"]) {
      expect(resolveGoGoPassEnabled(value)).toBe(false);
    }
  });
});

describe("isGoGoPassEnabled", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("given EXPO_PUBLIC_ENABLE_GOGOPASS unset > then returns false", () => {
    delete process.env.EXPO_PUBLIC_ENABLE_GOGOPASS;
    expect(isGoGoPassEnabled()).toBe(false);
  });

  it('given EXPO_PUBLIC_ENABLE_GOGOPASS="0" > then returns false', () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "0");
    expect(isGoGoPassEnabled()).toBe(false);
  });

  it('given EXPO_PUBLIC_ENABLE_GOGOPASS="1" > then returns true', () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "1");
    expect(isGoGoPassEnabled()).toBe(true);
  });

  it.each(["production-dappstore", "dappstore-devnet"])(
    'given EXPO_PUBLIC_ENABLE_GOGOPASS="1" on the %s channel > then returns false',
    (dappStoreChannel) => {
      vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "1");
      channel.current = dappStoreChannel;
      try {
        expect(isGoGoPassEnabled()).toBe(false);
      } finally {
        channel.current = undefined;
      }
    },
  );

  it.each(["production-gogopass", "staging", "production", undefined])(
    'given EXPO_PUBLIC_ENABLE_GOGOPASS="1" on the %s channel > then returns true',
    (otherChannel) => {
      vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "1");
      channel.current = otherChannel;
      try {
        expect(isGoGoPassEnabled()).toBe(true);
      } finally {
        channel.current = undefined;
      }
    },
  );

  it("reads process.env by its literal name with a fail-closed comparison", () => {
    const source = readMobileFile("src/config/featureFlags.ts");
    expect(source).toContain("process.env.EXPO_PUBLIC_ENABLE_GOGOPASS)");
    expect(source).toMatch(
      /export function resolveGoGoPassEnabled\(value: string \| undefined\): boolean \{\s*return value === "1";/,
    );
  });
});

const LIVE_PROFILE_CHROME = {
  gogopass: "live",
  gototrack: "live",
  credit_score: "live",
  missing_order: "live",
  spend: "live",
  compare: "live",
} as const;

const OPEN_PRODUCT_ACCESS = { spend: true, compare: true } as const;

describe("filterGoGoPassMenuItems", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('given the flag "1" > then the menu is returned unchanged (GoGoPass row included)', () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "1");
    delete process.env.EXPO_PUBLIC_ENABLE_SPEND;
    vi.stubEnv("EXPO_PUBLIC_ENABLE_COMPARE", "1");
    const labels = filterGoGoPassMenuItems(
      profileHubMenuItems,
      LIVE_PROFILE_CHROME,
      OPEN_PRODUCT_ACCESS,
    ).map((item) => item.label);
    expect(labels).toEqual(profileHubMenuItems.map((item) => item.label));
    expect(labels).toContain("GoGoPass");
  });

  it("given the flag unset > then the /membership (GoGoPass) row is dropped", () => {
    delete process.env.EXPO_PUBLIC_ENABLE_GOGOPASS;
    vi.stubEnv("EXPO_PUBLIC_ENABLE_COMPARE", "1");
    const labels = filterGoGoPassMenuItems(
      profileHubMenuItems,
      LIVE_PROFILE_CHROME,
      OPEN_PRODUCT_ACCESS,
    ).map((item) => item.label);
    expect(labels).not.toContain("GoGoPass");
  });

  it('given the flag "0" > then only the /membership (GoGoPass) row is dropped, order preserved', () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_COMPARE", "1");
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "0");
    const filtered = filterGoGoPassMenuItems(
      profileHubMenuItems,
      LIVE_PROFILE_CHROME,
      OPEN_PRODUCT_ACCESS,
    );
    expect(filtered.map((item) => item.label)).toEqual(
      profileHubMenuItems
        .filter((item) => item.href !== "/membership")
        .map((item) => item.label),
    );
    expect(filtered.some((item) => item.label === "GoGoPass")).toBe(false);
    // Neighbours survive — the filter must not over-match.
    expect(filtered.some((item) => item.label === "GoGoTrack")).toBe(true);
    expect(filtered.some((item) => item.label === "Missing Orders")).toBe(true);
  });
});

describe("GoGoPass hidden surfaces (wiring)", () => {
  it("profile menu + hub + desktop rail > given the flag > then rows render through filterGoGoPassMenuItems", () => {
    // All three consumers of the merged profile menu must share the ONE filter so a
    // surface can't be missed when the flag flips.
    expect(readMobileFile("src/components/CustomerProfileMenu.tsx")).toContain(
      "filterHiddenProfileMenuItems",
    );
    expect(readMobileFile("src/screens/CustomerProfileScreen.tsx")).toContain(
      "filterHiddenProfileMenuItems",
    );
    expect(readMobileFile("src/components/AccountPageShell.tsx")).toContain(
      "filterHiddenProfileMenuItems",
    );
  });

  it("membership + subscription screens > given the flag off > then they redirect to /profile", () => {
    // CustomerSubscriptionScreen serves /subscription, /billing AND /pricing, so
    // one guard covers all three routes; MembershipV2Screen covers /membership.
    for (const screenPath of [
      "src/screens/v2/membership/MembershipV2Screen.tsx",
      "src/screens/CustomerSubscriptionScreen.tsx",
    ]) {
      const source = readMobileFile(screenPath);
      expect(source).toContain("isGoGoPassEnabled");
      expect(source).toContain('<Redirect href="/profile" />');
    }
  });

  it("tier ring / badge / mark > given the flag off > then the shared components degrade to the plain variants", () => {
    // Central gating: EVERY consumer (ProfileHeroCard, CustomerProfileBar,
    // AccountWalletHeroCard, the popover hero) inherits the plain avatar/no badge
    // without per-call-site plumbing.
    expect(readMobileFile("src/components/GoGoPassAvatar.tsx")).toContain(
      "isGoGoPassEnabled()",
    );
    expect(readMobileFile("src/components/GoGoPassBadge.tsx")).toContain(
      "isGoGoPassEnabled()",
    );
    expect(readMobileFile("src/components/GoGoPassMark.tsx")).toContain(
      "isGoGoPassEnabled()",
    );
  });

  it("account settings > given the flag off > then the Stripe subscription card is gated", () => {
    expect(
      readMobileFile("src/screens/CustomerAccountSettingsScreen.tsx"),
    ).toContain("isGoGoPassEnabled");
  });

  it('eas.json > given every build profile > then GoGoPass resolves explicitly, "1" only on the GoGoPass profiles', () => {
    const easJson = JSON.parse(readMobileFile("eas.json")) as {
      build: Record<string, { extends?: string; env?: Record<string, string> }>;
    };
    const resolveEnv = (profile: string, seen: string[] = []): Record<string, string> => {
      const entry = easJson.build[profile];
      if (!entry || seen.includes(profile)) throw new Error(`bad profile chain: ${profile}`);
      const inherited = entry.extends ? resolveEnv(entry.extends, [...seen, profile]) : {};
      return { ...inherited, ...(entry.env ?? {}) };
    };
    const resolved = Object.fromEntries(
      Object.keys(easJson.build).map((profile) => [
        profile,
        resolveEnv(profile).EXPO_PUBLIC_ENABLE_GOGOPASS,
      ]),
    );
    // Internal builds (development, preview, gototrack) point at api-preview
    // and must not sell subscriptions by accident either (brief section 9).
    for (const profile of ["development", "preview", "gototrack"]) {
      expect(easJson.build[profile].env?.EXPO_PUBLIC_ENABLE_GOGOPASS).toBe("0");
    }
    expect(easJson.build.closedtest.env?.EXPO_PUBLIC_ENABLE_GOGOPASS).toBe("0");
    expect(easJson.build.beta.env?.EXPO_PUBLIC_ENABLE_GOGOPASS).toBe("0");
    expect(easJson.build.production.env?.EXPO_PUBLIC_ENABLE_GOGOPASS).toBe("0");
    expect(easJson.build["production-closed"].extends).toBe("production");
    for (const [profile, value] of Object.entries(resolved)) {
      const expected = profile === "production-gogopass" || profile === "staging-gogopass" ? "1" : "0";
      expect({ profile, value }).toEqual({ profile, value: expected });
    }
  });

  it.each(["Dockerfile.web.railway", "Dockerfile.web.depot"])(
    "%s > hosted web builds keep GoGoPass dark unless explicitly launched",
    (dockerfile) => {
      expect(readMobileFile(dockerfile)).toMatch(
        /^ARG EXPO_PUBLIC_ENABLE_GOGOPASS=0$/m,
      );
      expect(readMobileFile(dockerfile)).toMatch(
        /^ARG EXPO_PUBLIC_REVENUECAT_WEB_API_KEY$/m,
      );
      expect(readMobileFile(dockerfile)).toContain(
        "EXPO_PUBLIC_REVENUECAT_WEB_API_KEY=$EXPO_PUBLIC_REVENUECAT_WEB_API_KEY",
      );
    },
  );

  it("env example > given the new env var > then .env.example declares it", () => {
    expect(readMobileFile(".env.example")).toContain(
      "EXPO_PUBLIC_ENABLE_GOGOPASS",
    );
  });
});
