import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// #3125: the Mobile Wallet Adapter native module links into the dappstore-devnet
// and development Android builds only, never into a Play build. This runs the
// same react-native-config resolution Gradle runs, once per eas.json profile.

const appRoot = resolve(__dirname, "../..");
const MOBILE_WALLET_ADAPTER = "@solana-mobile/mobile-wallet-adapter-protocol";
const LINKED_PROFILES = ["development", "dappstore-devnet"];

// expo-modules-autolinking comes with expo, so walk node_modules the way
// Node resolves it rather than importing an unlisted dependency.
function findAutolinkingBin(): string {
  for (let dir = appRoot; dir !== dirname(dir); dir = dirname(dir)) {
    const candidate = join(
      dir,
      "node_modules",
      "expo-modules-autolinking",
      "bin",
      "expo-modules-autolinking.js",
    );
    if (existsSync(candidate)) return candidate;
  }
  throw new Error("expo-modules-autolinking is not installed");
}

const autolinkingBin = findAutolinkingBin();

function androidLinkedModules(buildProfile: string | undefined): string[] {
  const env = { ...process.env };
  delete env.EAS_BUILD_PROFILE;
  if (buildProfile !== undefined) env.EAS_BUILD_PROFILE = buildProfile;
  const output = execFileSync(
    process.execPath,
    [autolinkingBin, "react-native-config", "--platform", "android", "--json"],
    {
      cwd: appRoot,
      encoding: "utf8",
      env,
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  return Object.keys(
    (JSON.parse(output) as { dependencies?: Record<string, unknown> })
      .dependencies ?? {},
  );
}

const easBuildProfiles = Object.keys(
  (
    JSON.parse(readFileSync(join(appRoot, "eas.json"), "utf8")) as {
      build: Record<string, unknown>;
    }
  ).build,
);
const playAndOtherProfiles = easBuildProfiles.filter(
  (profile) => !LINKED_PROFILES.includes(profile),
);

describe("Mobile Wallet Adapter Android autolinking", () => {
  it("resolves with the same command Gradle runs", () => {
    expect(existsSync(autolinkingBin)).toBe(true);
    expect(
      LINKED_PROFILES.every((profile) => easBuildProfiles.includes(profile)),
    ).toBe(true);
    expect(playAndOtherProfiles).toContain("production");
    // v1 lists with Solana off, and the flow is devnet-only.
    expect(playAndOtherProfiles).toContain("production-dappstore");
  });

  it.each(playAndOtherProfiles)(
    "leaves the module out of the %s build",
    (profile) => {
      const linked = androidLinkedModules(profile);

      expect(linked).not.toContain(MOBILE_WALLET_ADAPTER);
      // Only this module is dropped: the rest of the app still links.
      expect(linked).toContain("@xmartlabs/react-native-line");
    },
    30_000,
  );

  it.each(LINKED_PROFILES)(
    "links the module into the %s build",
    (profile) => {
      expect(androidLinkedModules(profile)).toContain(MOBILE_WALLET_ADAPTER);
    },
    30_000,
  );

  it("links the module into a local build with no EAS profile", () => {
    expect(androidLinkedModules(undefined)).toContain(MOBILE_WALLET_ADAPTER);
  }, 30_000);

  it("leaves the module out of a profile it does not know", () => {
    expect(androidLinkedModules("production-next")).not.toContain(
      MOBILE_WALLET_ADAPTER,
    );
  }, 30_000);
});
