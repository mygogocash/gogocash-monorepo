import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const repoRoot = path.resolve(mobileRoot, "../..");

function readMobile(rel: string) {
  return fs.readFileSync(path.join(mobileRoot, rel), "utf8");
}

function readRepo(rel: string) {
  return fs.readFileSync(path.join(repoRoot, rel), "utf8");
}

type EasProfile = {
  extends?: string;
  resourceClass?: string;
  node?: string;
  env?: Record<string, string>;
};

describe("EAS Android perf contract (#1131)", () => {
  const eas = JSON.parse(readMobile("eas.json")) as {
    build: Record<string, EasProfile>;
  };
  const resolveProfile = (name: string): EasProfile => {
    const profile = eas.build[name];
    if (!profile) throw new Error(`Unknown EAS profile: ${name}`);
    if (!profile.extends) return profile;
    const parent = resolveProfile(profile.extends);
    return {
      ...parent,
      ...profile,
      env: { ...parent.env, ...profile.env },
    };
  };
  const profiles = Object.keys(eas.build);
  const storeProfiles = [
    "closedtest",
    "beta",
    "production",
    "production-closed",
  ] as const;
  const largeProfiles = ["beta"] as const;

  it("every profile enables EAS ccache + Gradle remote cache", () => {
    for (const name of profiles) {
      const env = resolveProfile(name).env ?? {};
      expect(env.EAS_USE_CACHE, name).toBe("1");
      expect(env.EAS_GRADLE_CACHE, name).toBe("1");
      expect(
        env["ORG_GRADLE_PROJECT_org.gradle.configuration-cache"],
        name,
      ).toBe("true");
      expect(env["ORG_GRADLE_PROJECT_org.gradle.jvmargs"], name).toMatch(
        /-Xmx8g/,
      );
    }
  });

  it("store profiles drop emulator ABIs; development/preview keep default 4-ABI", () => {
    for (const name of storeProfiles) {
      expect(
        resolveProfile(name).env?.ORG_GRADLE_PROJECT_reactNativeArchitectures,
      ).toBe("arm64-v8a,armeabi-v7a");
    }
    expect(
      eas.build.development?.env?.ORG_GRADLE_PROJECT_reactNativeArchitectures,
    ).toBeUndefined();
    expect(
      eas.build.preview?.env?.ORG_GRADLE_PROJECT_reactNativeArchitectures,
    ).toBeUndefined();
  });

  it("beta uses EAS large resource class", () => {
    for (const name of largeProfiles) {
      expect(resolveProfile(name).resourceClass).toBe("large");
    }
    expect(eas.build.development?.resourceClass).toBeUndefined();
    expect(eas.build.preview?.resourceClass).toBeUndefined();
  });

  it("production uses medium so store builds run on Expo Free (large needs a paid plan)", () => {
    expect(eas.build.production?.resourceClass).toBe("medium");
    for (const name of ["production-gogopass", "production-gototrack"]) {
      expect(resolveProfile(name).resourceClass, name).toBe("medium");
    }
  });

  it("production-push-internal overrides large → medium so dogfood builds without a paid large-worker plan (#2254)", () => {
    expect(eas.build["production-push-internal"]?.resourceClass).toBe("medium");
    expect(resolveProfile("production-push-internal").resourceClass).toBe(
      "medium",
    );
  });

  it("production-closed overrides large → medium so Closed Alpha can build on Expo Free", () => {
    expect(eas.build["production-closed"]?.resourceClass).toBe("medium");
    expect(resolveProfile("production-closed").resourceClass).toBe("medium");
  });

  it("EAS pins Node 26 and upgrades npm before ci (devEngines)", () => {
    for (const name of profiles) {
      expect(resolveProfile(name).node, name).toBe("26.5.1");
    }
    const rootPkg = JSON.parse(readRepo("package.json")) as {
      scripts?: Record<string, string>;
      packageManager?: string;
    };
    expect(rootPkg.packageManager).toBe("npm@12.0.1");
    expect(rootPkg.scripts?.["eas-build-pre-install"]).toContain(
      "eas-build-pre-install.mjs",
    );
    expect(readRepo("scripts/eas-build-pre-install.mjs")).toContain("12.0.1");
  });

  it("dead expo-firebase-core postinstall is gone", () => {
    const pkg = JSON.parse(readMobile("package.json")) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.postinstall).toBeUndefined();
    expect(
      fs.existsSync(
        path.join(mobileRoot, "scripts/patch-expo-firebase-core-gradle.mjs"),
      ),
    ).toBe(false);
    expect(readRepo("package-lock.json")).not.toContain("expo-firebase-core@");
  });

  it("withReactNativeArchitectures persists store ABI trim into gradle.properties", () => {
    const appConfig = readMobile("app.config.js");
    const plugin = readMobile("plugins/withReactNativeArchitectures.js");
    expect(appConfig).toContain("./plugins/withReactNativeArchitectures");
    expect(plugin).toContain("reactNativeArchitectures");
    expect(plugin).toContain("ORG_GRADLE_PROJECT_reactNativeArchitectures");
  });

  it("withGradleDaemonHeap persists the EAS heap into gradle.properties", () => {
    const appConfig = readMobile("app.config.js");
    const plugin = readMobile("plugins/withGradleDaemonHeap.js");
    expect(appConfig).toContain("./plugins/withGradleDaemonHeap");
    expect(plugin).toContain("org.gradle.jvmargs");
    expect(plugin).toContain("ORG_GRADLE_PROJECT_org.gradle.jvmargs");
  });

  it("withDepotBuildCache is registered and token-gated", () => {
    const appConfig = readMobile("app.config.js");
    const plugin = readMobile("plugins/withDepotBuildCache.js");
    expect(appConfig).toContain("./plugins/withDepotBuildCache");
    expect(plugin).toContain("cache.depot.dev");
    expect(plugin).toContain('System.getenv("DEPOT_TOKEN")');
    expect(plugin).toContain("enabled = !gogocashDepotToken.empty");
    expect(plugin).not.toMatch(/EXPO_PUBLIC_.*DEPOT/);
  });

  it("baseline artifact records the pre-Phase-1 numbers Gate 1 diffs against", () => {
    const baseline = JSON.parse(
      readMobile("docs/native-build/eas-android-baseline-41ea3807.json"),
    ) as {
      phasesMinutes: { RUN_GRADLEW: number; totalWall: number };
      gradle: { executedTasks: number };
      abis: string[];
      gate1Target: { warmRunGradlewMinutesMax: number };
    };
    expect(baseline.phasesMinutes.RUN_GRADLEW).toBe(15.49);
    expect(baseline.phasesMinutes.totalWall).toBe(17.17);
    expect(baseline.gradle.executedTasks).toBe(1064);
    expect(baseline.abis).toEqual([
      "arm64-v8a",
      "armeabi-v7a",
      "x86",
      "x86_64",
    ]);
    expect(baseline.gate1Target.warmRunGradlewMinutesMax).toBe(8);
  });
});
