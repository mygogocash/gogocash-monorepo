import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { STORE_GOTOTRACK_FLAG } from "../test-support/gototrackStorePosture";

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
    expect(prod.EXPO_PUBLIC_ENABLE_GOTOTRACK).toBe(STORE_GOTOTRACK_FLAG);
    expect(prod.EXPO_PUBLIC_ENABLE_GOGOPASS).toBe("0");
    // A floor, not a pin: the store-readiness invariant is that production ships a
    // coherent runtime, not one specific number. 0.4.0 adds expo-glass-effect and
    // needs its own native build — see the native-runtime roster.
    const version = /version: "([\d.]+)"/.exec(appConfig)?.[1] ?? "0.0.0";
    const [major, minor, patch] = version.split(".").map(Number);
    expect(major > 0 || minor > 3 || (minor === 3 && patch >= 2)).toBe(true);
  });

  it("production GoGoPass profile > remains in the native production safety classification", () => {
    expect(appConfig).toMatch(
      /const isProductionBuildProfile = \[[\s\S]*?"production-gogopass"[\s\S]*?\]\.includes/,
    );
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
    // Closed testing lives on Play's default closed track, whose ID is
    // `alpha`. Console shows it renamed to "GoGoCash Alpha" — that label is
    // NOT addressable: submitting it returns
    // `Google Api Error: Invalid request - Track not found: GoGoCash Alpha.`
    // Verified empirically — `alpha` submitted build 65 successfully.
    // (Thailand). The system track named "alpha" has no countries and
    // rejects supply with "Release in track targeting no countries".
    expect(easJson.submit["production-closed"].android).toMatchObject({
      track: "alpha",
      releaseStatus: "completed",
    });
  });

  it("production-open submit > given Play open testing > then it stages the production-closed AAB as a beta draft", () => {
    // Play Console "Open testing" is the system track `beta`. The console
    // label is not addressable. `releaseStatus: draft` is required: open
    // testing is user-facing (anyone can join), and there is no rollback for
    // a binary already rolled out. Founder still Preview/confirm + send to
    // Google review in the console. Do not reuse submit.beta — that profile
    // still targets closed `alpha` for the legacy staging-API lane.
    expect(easJson.build["production-open"]).toBeUndefined();
    expect(easJson.submit["production-open"].android).toEqual({
      track: "beta",
      releaseStatus: "draft",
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
    expect(ct.env.EXPO_PUBLIC_ENABLE_GOTOTRACK).toBe(STORE_GOTOTRACK_FLAG);
    expect(ct.env.EXPO_PUBLIC_ENABLE_GOGOPASS).toBe("0");
    expect(easJson.submit.closedtest.ios).toEqual({});
  });

  it("production submit > given store approval > then routes only to final store tracks without fake identifiers", () => {
    expect(easJson.submit.production.android.track).toBe("production");
    expect(easJson.submit.production.ios).toEqual({
      ascAppId: "6795988412",
    });
  });

  // #1289 item 1. `track: "production"` and `releaseStatus` are two halves of
  // one decision and must never drift apart. With the track live and no status,
  // `eas submit --profile production` resolves to an IMMEDIATE 100% rollout —
  // and there is no rollback for a rolled-out store binary, only a new upload.
  // "draft" stages the release in Play so a human presses go.
  //
  // Asserted as a whole-object equality on purpose: a `toMatchObject` here
  // would keep passing if `releaseStatus` were deleted again, which is exactly
  // the regression this pins.
  it("production submit > given no rollback exists for a store binary > then the release stages as a draft", () => {
    expect(easJson.submit.production.android).toEqual({
      track: "production",
      releaseStatus: "draft",
    });
  });

  // Pinning the invariant catches a NEW submit entry added without a status.
  //
  // `preview` is the one deliberate exception: it targets Play's `internal`
  // track, which is never visible to real users, so staging every dev upload as
  // a draft would add a manual promotion step for no safety gain. The risk this
  // guard exists for — "no rollback for a binary already rolled out" — only
  // applies to tracks that reach people. Naming the exception here means a new
  // PUBLIC track still fails closed instead of inheriting a silent skip.
  const INTERNAL_ONLY_SUBMIT_ENTRIES = new Set(["preview"]);

  it("submit entries > given any user-facing android track > then each declares an explicit releaseStatus", () => {
    const submit = easJson.submit as Record<
      string,
      { android?: { track?: string; releaseStatus?: string } }
    >;
    const missing = Object.entries(submit)
      .filter(([name]) => !INTERNAL_ONLY_SUBMIT_ENTRIES.has(name))
      .filter(([, entry]) => entry.android && !entry.android.releaseStatus)
      .map(([name]) => name);
    expect(missing).toEqual([]);
  });

  it("submit entries > given the internal-track exception > then it really is internal-only", () => {
    for (const name of INTERNAL_ONLY_SUBMIT_ENTRIES) {
      expect(easJson.submit[name]?.android?.track, name).toBe("internal");
    }
  });

  // #1289 items 3 + 4. `featureFlags.ts` resolves `value !== "0"`, so an
  // ABSENT key means ENABLED — a missing pin is an opt-in, never neutrality.
  // The three store-distributed profiles must therefore agree on the KEY SET,
  // not merely on the values they happen to set: closedtest was shipping
  // GoLink and Involve Xtra Shops that production deliberately hides, so
  // testers rehearsed against a build that was not the release.
  //
  // #1290 item 1 supersedes the #1289 version of this guard, which enumerated
  // the five flags known to have diverged. A fixed list only re-catches the
  // bugs already found: add a brand-new EXPO_PUBLIC_ENABLE_FOO to one store
  // profile and a hardcoded guard stays green, which is the exact class this
  // exists to close. The key set is now DISCOVERED by pattern from the union
  // across the profiles, so a new flag is in scope the moment it appears.
  const SURFACE_FLAG_PATTERN =
    /^EXPO_PUBLIC_(?:ENABLE_.+|.+_COMING_SOON|.+_CLAIM_ENABLED)$/;
  const STORE_PROFILES = ["closedtest", "beta", "production"] as const;

  /**
   * Values that may legitimately differ across store profiles. Empty today, and
   * that is the point: an entry here is a deliberate, reviewed exception with a
   * stated reason, never a silent skip. Key-set parity is NOT waivable — an
   * absent key means enabled, so omission can never be intentional neutrality.
   */
  const DECLARED_VALUE_EXCEPTIONS: Record<string, string> = {};

  it("store-distributed profiles > given unset means enabled > then every surface flag is pinned on all of them", () => {
    const discovered = [
      ...new Set(
        STORE_PROFILES.flatMap((profile) =>
          Object.keys(easJson.build[profile].env ?? {}),
        ).filter((key) => SURFACE_FLAG_PATTERN.test(key)),
      ),
    ].sort();

    // Guards the guard: if the pattern ever matches nothing (a rename, a typo),
    // every assertion below would vacuously pass.
    expect(discovered.length).toBeGreaterThanOrEqual(4);

    const missing = STORE_PROFILES.flatMap((profile) =>
      discovered
        .filter((flag) => easJson.build[profile].env?.[flag] === undefined)
        .map((flag) => `${profile}.${flag}`),
    );
    expect(missing).toEqual([]);

    // Same key set is necessary but not sufficient — the values must agree too,
    // or "parity" passes while the surfaces still differ.
    for (const flag of discovered) {
      if (flag in DECLARED_VALUE_EXCEPTIONS) continue;
      const values = STORE_PROFILES.map(
        (profile) => `${profile}=${easJson.build[profile].env?.[flag]}`,
      );
      const distinct = new Set(
        STORE_PROFILES.map((profile) => easJson.build[profile].env?.[flag]),
      );
      expect(distinct.size, `${flag} diverges: ${values.join(" ")}`).toBe(1);
    }
  });

  // The discovery half proven directly: a flag present on only one store
  // profile must fail, which is what a hardcoded list could never catch.
  it("store-distributed profiles > given a new flag on only one profile > then parity fails", () => {
    const discovered = (profileEnv: Record<string, string>) =>
      Object.keys(profileEnv).filter((key) => SURFACE_FLAG_PATTERN.test(key));

    const withNewFlag = {
      ...easJson.build.closedtest.env,
      EXPO_PUBLIC_ENABLE_BRAND_NEW_SURFACE: "1",
    };
    const union = new Set([
      ...discovered(withNewFlag),
      ...discovered(easJson.build.production.env),
    ]);

    expect(union.has("EXPO_PUBLIC_ENABLE_BRAND_NEW_SURFACE")).toBe(true);
    expect(
      easJson.build.production.env.EXPO_PUBLIC_ENABLE_BRAND_NEW_SURFACE,
    ).toBeUndefined();
  });

  it("beta profile > given the Railway beta rollout > then it builds a store AAB on the beta channel against api-beta", () => {
    // Railway beta (2026-07): store-distributed build so existing users can
    // exercise the new stack at beta.gogocash.co before the canonical
    // app/api.gogocash.co cutover. Same store-safe surface as closedtest
    // (GoGoTrack OFF, no Sentry upload); its own OTA channel so beta JS
    // updates never reach staging-channel testers. APP_ENV is "production":
    // the *-beta hosts are the Railway production services, so the declared
    // env now matches where the build actually points instead of relying on
    // the URL-based fallback in config/env.ts to trip the production guards.
    const beta = easJson.build.beta;
    expect(beta.channel).toBe("beta");
    expect(beta.distribution).toBeUndefined(); // AAB, store-uploadable
    expect(beta.autoIncrement).toBe(true);
    expect(beta.env.EXPO_PUBLIC_API_URL).toBe("https://api-beta.gogocash.co");
    expect(beta.env.EXPO_PUBLIC_FRONTEND_URL).toBe("https://beta.gogocash.co");
    expect(beta.env.EXPO_PUBLIC_APP_ENV).toBe("production");
    expect(beta.env.EXPO_PUBLIC_ACCOUNT_DATA_SOURCE).toBe("backend");
    expect(beta.env.SENTRY_DISABLE_AUTO_UPLOAD).toBe("true");
    expect(beta.env.EXPO_PUBLIC_ENABLE_GOTOTRACK).toBe(STORE_GOTOTRACK_FLAG);
    // GoGoPass (membership/subscription) is hidden for the beta rollout. The
    // flag is default-ON and ONLY the literal "0" hides (see
    // src/config/featureFlags.ts).
    expect(beta.env.EXPO_PUBLIC_ENABLE_GOGOPASS).toBe("0");
    // Distribution rides the existing closed-testing track until cutover.
    expect(easJson.submit.beta.android.track).toBe("alpha");
  });

  it("android app links > given app.gogocash.co URLs > then autoVerify intent filters exist", () => {
    expect(appConfig).toContain("intentFilters");
    expect(appConfig).toContain("autoVerify: true");
    expect(appConfig).toMatch(/host: "app\.gogocash\.co"/);
  });

  it("assetlinks > given Play App Signing is registered > then the web export publishes the production statement", () => {
    const assetlinks = JSON.parse(
      read("public/.well-known/assetlinks.json"),
    ) as Array<{
      relation?: string[];
      target?: {
        namespace?: string;
        package_name?: string;
        sha256_cert_fingerprints?: string[];
      };
    }>;
    // SHA-256 of the Play App Signing cert for co.gogocash.app, as registered
    // on Firebase gogocash-7518f (the production Android app has exactly this
    // one SHA-256). Not the upload-key fingerprint — Play re-signs the APK.
    const playAppSigningSha256 =
      "50:ED:E1:75:7A:7A:2E:3B:AF:A2:D4:5F:8D:31:2E:12:47:42:84:E5:8D:3D:69:10:9C:E6:6E:26:2B:09:43:C9";
    expect(assetlinks).toEqual([
      {
        relation: ["delegate_permission/common.handle_all_urls"],
        target: {
          namespace: "android_app",
          package_name: "co.gogocash.app",
          sha256_cert_fingerprints: [playAppSigningSha256],
        },
      },
    ]);
  });

  it("gototrack profile > given Route C device-proof lane > then internal APK is ON against api.dev and never submittable", () => {
    // Route C (#953): prove GoGoTrack on a sideload APK without arming
    // PACKAGE_USAGE_STATS on GoGoCash Alpha. Prefer api.dev (founder lane).
    const gt = easJson.build.gototrack;
    expect(gt).toBeDefined();
    expect(gt.distribution).toBe("internal");
    expect(gt.channel).toBe("gototrack");
    expect(gt.env.EXPO_PUBLIC_ENABLE_GOTOTRACK).toBe("1");
    expect(gt.env.EXPO_PUBLIC_API_URL).toBe("https://api-staging.gogocash.co");
    expect(gt.env.EXPO_PUBLIC_EAS_PROJECT_ID).toBe(
      "0039c25f-f88e-491d-8da9-85b8d6e66558",
    );
    expect(easJson.submit.gototrack).toBeUndefined();
    // Store profiles must stay pinned OFF — never reuse this for Alpha/beta.
    expect(easJson.build.production.env.EXPO_PUBLIC_ENABLE_GOTOTRACK).toBe(
      STORE_GOTOTRACK_FLAG,
    );
    expect(easJson.build.closedtest.env.EXPO_PUBLIC_ENABLE_GOTOTRACK).toBe(
      STORE_GOTOTRACK_FLAG,
    );
    expect(easJson.build.beta.env.EXPO_PUBLIC_ENABLE_GOTOTRACK).toBe(
      STORE_GOTOTRACK_FLAG,
    );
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
