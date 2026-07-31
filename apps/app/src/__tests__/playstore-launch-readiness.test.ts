import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const repoRoot = path.resolve(mobileRoot, "../..");

function read(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

// Google Play launch prep 2026-07-11 — pins from the 4-dimension readiness
// audit so the store-build contract can't silently regress.
describe("Play Store launch readiness", () => {
  const easJson = JSON.parse(read("eas.json"));
  const appConfig = read("app.config.js");

  it("production profile > given a store build > then live backend data and pre-launch products disabled", () => {
    const prod = easJson.build.production.env;
    // Launch decision: production users see live account data (staging parity).
    expect(prod.EXPO_PUBLIC_ACCOUNT_DATA_SOURCE).toBe("backend");
    // No Sentry upload creds exist yet — a production build must not fail on
    // source-map upload. Remove once SENTRY_AUTH_TOKEN lives in EAS secrets.
    expect(prod.SENTRY_DISABLE_AUTO_UPLOAD).toBe("true");
    expect(prod.EXPO_PUBLIC_API_URL).toBe("https://api.gogocash.co");
    // GoGoTrack must be pinned OFF explicitly, not left unset. The two readers
    // disagree on what "unset" means: src/config/featureFlags.ts:12-14 treats it
    // as ENABLED (only the literal "0" hides), while app.config.js:129-133 treats
    // it as DISABLED for APP_ENV=production and so strips PACKAGE_USAGE_STATS,
    // FOREGROUND_SERVICE(_SPECIAL_USE), POST_NOTIFICATIONS and the monitor
    // service/receiver via tools:node="remove". An unpinned production profile
    // therefore ships a half-wired feature: /gototrack renders and the profile
    // menu row shows, but the app can never appear in the OS Usage Access list,
    // so detection silently never works. closedtest and beta already pin "0";
    // production was the only store profile left incoherent.
    expect(prod.EXPO_PUBLIC_ENABLE_GOTOTRACK).toBe("0");
    expect(prod.EXPO_PUBLIC_ENABLE_GOGOPASS).toBe("0");
    expect(appConfig).toContain('version: "0.3.2"');
  });

  it("production-closed profile > given production dogfood > then it inherits production but isolates OTA and submit track", () => {
    const productionClosed = easJson.build["production-closed"];
    expect(productionClosed.extends).toBe("production");
    expect(productionClosed.channel).toBe("production-closed");
    expect(productionClosed.distribution).toBeUndefined();
    expect(productionClosed.env).toBeUndefined();
    expect(easJson.build.production.env.SENTRY_DISABLE_AUTO_UPLOAD).toBe(
      "true",
    );
    // Closed testing lives on the custom Play track "GoGoCash Alpha"
    // (Thailand). The system track named "alpha" has no countries and
    // rejects supply with "Release in track targeting no countries".
    expect(easJson.submit["production-closed"].android).toMatchObject({
      track: "GoGoCash Alpha",
      releaseStatus: "completed",
    });
  });

  it("closedtest profile > given the 14-day closed-test clock > then it builds a store AAB on staging config", () => {
    // Personal Play accounts must run a 12-tester/14-day closed test before
    // production. This profile lets the clock start before the production
    // Firebase project exists: store-uploadable AAB, coherent staging config.
    const ct = easJson.build.closedtest;
    expect(ct.channel).toBe("staging");
    expect(ct.distribution).toBeUndefined(); // AAB, not internal APK
    expect(ct.env.EXPO_PUBLIC_API_URL).toBe("https://api-staging.gogocash.co");
    expect(ct.env.EXPO_PUBLIC_APP_ENV).toBe("staging");
    expect(ct.env.EXPO_PUBLIC_ACCOUNT_DATA_SOURCE).toBe("backend");
    expect(ct.env.SENTRY_DISABLE_AUTO_UPLOAD).toBe("true");
    // The closed-test build is store-distributed, so it must ship the SAME
    // permission surface as production — GoGoTrack (PACKAGE_USAGE_STATS +
    // foreground-service) gated OFF. Otherwise the closed-test review hits
    // the usage-access rejection risk and testers exercise a flow production
    // won't have. GoGoTrack dogfooding → a separate internal-testing build.
    expect(ct.env.EXPO_PUBLIC_ENABLE_GOTOTRACK).toBe("0");
    expect(ct.env.EXPO_PUBLIC_ENABLE_GOGOPASS).toBe("0");
    expect(easJson.submit.closedtest.ios).toEqual({});
  });

  it("production submit > given store approval > then routes only to final store tracks without fake identifiers", () => {
    expect(easJson.submit.production.android.track).toBe("production");
    expect(easJson.submit.production.ios).toEqual({
      ascAppId: "6795988412",
    });
  });

  it("beta profile > given the Railway beta rollout > then it builds a store AAB on the beta channel against api-beta", () => {
    // Railway beta (2026-07): store-distributed build so existing users can
    // exercise the new stack at beta.gogocash.co before the canonical
    // app/api.gogocash.co cutover. Same store-safe surface as closedtest
    // (GoGoTrack OFF, no Sentry upload); its own OTA channel so beta JS
    // updates never reach staging-channel testers. APP_ENV stays "staging"
    // while the beta stack runs staging-grade creds — flips to "production"
    // together with the real-credential swap.
    const beta = easJson.build.beta;
    expect(beta.channel).toBe("beta");
    expect(beta.distribution).toBeUndefined(); // AAB, store-uploadable
    expect(beta.autoIncrement).toBe(true);
    expect(beta.env.EXPO_PUBLIC_API_URL).toBe("https://api-beta.gogocash.co");
    expect(beta.env.EXPO_PUBLIC_FRONTEND_URL).toBe("https://beta.gogocash.co");
    expect(beta.env.EXPO_PUBLIC_APP_ENV).toBe("staging");
    expect(beta.env.EXPO_PUBLIC_ACCOUNT_DATA_SOURCE).toBe("backend");
    expect(beta.env.SENTRY_DISABLE_AUTO_UPLOAD).toBe("true");
    expect(beta.env.EXPO_PUBLIC_ENABLE_GOTOTRACK).toBe("0");
    // GoGoPass (membership/subscription) is hidden for the beta rollout. The
    // flag is default-ON and ONLY the literal "0" hides (see
    // src/config/featureFlags.ts).
    expect(beta.env.EXPO_PUBLIC_ENABLE_GOGOPASS).toBe("0");
    // Distribution rides the existing closed-testing track until cutover.
    expect(easJson.submit.beta.android.track).toBe("GoGoCash Alpha");
  });

  it("android app links > given app.gogocash.co URLs > then autoVerify intent filters exist", () => {
    expect(appConfig).toContain("intentFilters");
    expect(appConfig).toContain("autoVerify: true");
    expect(appConfig).toMatch(/host: "app\.gogocash\.co"/);
  });

  it("assetlinks > given signing is not configured > then the web export fails closed without a fake association", () => {
    const assetlinks = JSON.parse(
      read("public/.well-known/assetlinks.json"),
    ) as unknown[];
    expect(assetlinks).toEqual([]);
  });

  it("gototrack profile > given Route C device-proof lane > then internal APK is ON against api.dev and never submittable", () => {
    // Route C (#953): prove GoGoTrack on a sideload APK without arming
    // PACKAGE_USAGE_STATS on GoGoCash Alpha. Prefer api.dev (founder lane).
    const gt = easJson.build.gototrack;
    expect(gt).toBeDefined();
    expect(gt.distribution).toBe("internal");
    expect(gt.channel).toBe("gototrack");
    expect(gt.env.EXPO_PUBLIC_ENABLE_GOTOTRACK).toBe("1");
    expect(gt.env.EXPO_PUBLIC_API_URL).toBe("https://api.dev.gogocash.co");
    expect(gt.env.EXPO_PUBLIC_EAS_PROJECT_ID).toBe(
      "0039c25f-f88e-491d-8da9-85b8d6e66558",
    );
    expect(easJson.submit.gototrack).toBeUndefined();
    // Store profiles must stay pinned OFF — never reuse this for Alpha/beta.
    expect(easJson.build.production.env.EXPO_PUBLIC_ENABLE_GOTOTRACK).toBe("0");
    expect(easJson.build.closedtest.env.EXPO_PUBLIC_ENABLE_GOTOTRACK).toBe("0");
    expect(easJson.build.beta.env.EXPO_PUBLIC_ENABLE_GOTOTRACK).toBe("0");
  });

  it("gototrack usage-access > given a store build > then the plugin actively strips the module-manifest permissions", () => {
    // PACKAGE_USAGE_STATS is a Play review landmine, and (field bug
    // 2026-07-11) the gototrack-detector LOCAL MODULE's library manifest
    // merges FOREGROUND_SERVICE(_SPECIAL_USE) at Gradle time even when the
    // plugin is skipped — vc42's compiled manifest proved it. The plugin now
    // ALWAYS runs: additive when enabled, tools:node="remove" when disabled.
    expect(appConfig).toContain("EXPO_PUBLIC_ENABLE_GOTOTRACK");
    expect(appConfig).toMatch(
      /\["\.\/plugins\/withGototrackUsageAccess", \{ enabled: enableGototrack \}\]/,
    );
    const plugin = read("plugins/withGototrackUsageAccess.js");
    expect(plugin).toContain("applyGototrackStripManifest");
    expect(plugin).toContain('"tools:node": "remove"');
    expect(plugin).toContain("GototrackMonitorService");
  });

  it("target sdk > given Play's 35+ requirement > then the target is pinned explicitly", () => {
    expect(appConfig).toMatch(/targetSdkVersion: 36/);
    expect(appConfig).toMatch(/compileSdkVersion: 36/);
  });

  it("launch runbook > given the console checklist > then docs/PLAYSTORE_LAUNCH.md exists", () => {
    const doc = fs.readFileSync(
      path.join(repoRoot, "docs/PLAYSTORE_LAUNCH.md"),
      "utf8",
    );
    expect(doc).toContain("Data safety");
    expect(doc.toLowerCase()).toContain("account deletion");
    expect(doc).toContain("google-services");
  });

  it("launch runbook > given specialUse FGS > then PLAYSTORE_LAUNCH does not claim the service is missing", () => {
    // #953 Phase 6 — the module library manifest already declares
    // GototrackMonitorService + PROPERTY_SPECIAL_USE_FGS_SUBTYPE; the old
    // "plugin doesn't add yet" line was a stale rejection risk.
    const doc = fs.readFileSync(
      path.join(repoRoot, "docs/PLAYSTORE_LAUNCH.md"),
      "utf8",
    );
    expect(doc).not.toMatch(/plugin doesn't add yet/i);
    expect(doc).toMatch(/GototrackMonitorService|module library manifest/i);
  });
});
