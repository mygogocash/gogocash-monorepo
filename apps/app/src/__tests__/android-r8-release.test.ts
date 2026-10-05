import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const requireCjs = createRequire(import.meta.url);
const configPath = resolve(__dirname, "../../app.config.js");
const extraRulesPath = resolve(__dirname, "../../proguard-rules.extra.pro");

function loadConfig(): (ctx: { config: Record<string, unknown> }) => {
  plugins: unknown[];
} {
  delete requireCjs.cache[requireCjs.resolve(configPath)];
  return requireCjs(configPath);
}

function expoBuildPropertiesAndroid(): Record<string, unknown> {
  const config = loadConfig()({ config: {} });
  const entry = config.plugins.find(
    (plugin) =>
      Array.isArray(plugin) && plugin[0] === "expo-build-properties",
  );
  expect(entry).toBeDefined();
  const props = (entry as [string, { android?: Record<string, unknown> }])[1];
  expect(props.android).toBeDefined();
  return props.android as Record<string, unknown>;
}

/**
 * Play Console (production 1.0.5): "App optimization is below our threshold"
 * — Obfuscation 2%. Under 25% can hurt listing visibility (deadline Feb 2027).
 *
 * Expo's Gradle template maps `enableMinifyInReleaseBuilds` → `minifyEnabled`
 * and `enableShrinkResourcesInReleaseBuilds` → `shrinkResources`, with
 * `proguard-android-optimize.txt`. That is the legacy Groovy DSL in
 * https://developer.android.com/topic/performance/app-optimization/enable-app-optimization#legacy-dsl-groovy
 * The default is false, which is why Play saw 2%.
 */
describe("Android release R8 (Play obfuscation floor)", () => {
  it("enables minify and resource shrinking on release builds", () => {
    const android = expoBuildPropertiesAndroid();

    expect(android.enableMinifyInReleaseBuilds).toBe(true);
    expect(android.enableShrinkResourcesInReleaseBuilds).toBe(true);
  });

  it("does not globally disable obfuscation", () => {
    const android = expoBuildPropertiesAndroid();
    const extra = String(android.extraProguardRules ?? "").replace(
      /#.*$/gm,
      "",
    );

    expect(extra).not.toMatch(/-dontobfuscate\b/);
    expect(extra).not.toMatch(/-keep class \*\* \{ \*; \}/);
  });

  it("keeps GoGoTrack and Facebook deferred-init native packages", () => {
    const extra = readFileSync(extraRulesPath, "utf8");
    const android = expoBuildPropertiesAndroid();

    expect(android.extraProguardRules).toBe(extra);
    expect(extra).toContain("co.gogocash.gototrack");
    expect(extra).toContain("co.gogocash.facebook");
    expect(extra).toContain("com.facebook.hermes.unicode");
  });

  it("keeps the Mobile Wallet Adapter module and client, which ship no consumer rules", () => {
    const extra = readFileSync(extraRulesPath, "utf8");

    expect(extra).toContain(
      "-keep class com.solanamobile.mobilewalletadapter.reactnative.** { *; }",
    );
    expect(extra).toContain(
      "-keep class com.solana.mobilewalletadapter.** { *; }",
    );
  });
});
