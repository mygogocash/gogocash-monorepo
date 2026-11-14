import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { createHash } from "node:crypto";

import {
  resolveBuildProfileEnv,
  validateProductionMobileOtaEnv as validateProductionMobileOtaEnvRaw,
} from "./validate-production-mobile-ota-env.mjs";
import { APPROVED_PRODUCTION_PUBLIC_VALUE_SHA256 } from "./mobile-production-public-identities.mjs";
import { validateProductionMobileOtaChannel } from "./validate-production-mobile-ota-channel.mjs";

function validEnv(overrides = {}) {
  return {
    GOGOCASH_OTA_CHANNEL: "production",
    GOGOCASH_OTA_PLATFORM: "all",
    EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
    EXPO_PUBLIC_API_URL: "https://api.gogocash.co",
    EXPO_PUBLIC_APP_ENV: "production",
    EXPO_PUBLIC_EAS_PROJECT_ID: "0039c25f-f88e-491d-8da9-85b8d6e66558",
    EXPO_PUBLIC_ENABLE_GOGOPASS: "0",
    EXPO_PUBLIC_ENABLE_COMPARE: "1",
    EXPO_PUBLIC_ENABLE_GOTOTRACK: "0",
    EXPO_PUBLIC_ENABLE_GOTOTRACK_CATALOG: "1",
    EXPO_PUBLIC_FIREBASE_API_KEY: "AIza-public-mobile-key",
    EXPO_PUBLIC_FIREBASE_APP_ID: "1:123:web:abc123",
    EXPO_PUBLIC_FACEBOOK_APP_ID: "1234567890",
    EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN: "public-client-token",
    EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: "gogocash-7518f.firebaseapp.com",
    EXPO_PUBLIC_FIREBASE_PROJECT_ID: "gogocash-7518f",
    EXPO_PUBLIC_FRONTEND_URL: "https://app.gogocash.co",
    EXPO_PUBLIC_GOLINK_COMING_SOON: "0",
    EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER: "1",
    EXPO_PUBLIC_LINE_CHANNEL_ID: "2009098578",
    EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS: "line,facebook",
    EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID:
      "production-ios.apps.googleusercontent.com",
    EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID:
      "production-web.apps.googleusercontent.com",
    EXPO_PUBLIC_POSTHOG_HOST: "https://us.i.posthog.com",
    EXPO_PUBLIC_POSTHOG_KEY: "phc_public_project_key",
    EXPO_PUBLIC_SENTRY_DSN: "",
    ...overrides,
  };
}

const reviewedEnv = validEnv();
const testPublicValueFingerprints = Object.fromEntries(
  [
    "EXPO_PUBLIC_FIREBASE_API_KEY",
    "EXPO_PUBLIC_FIREBASE_APP_ID",
    "EXPO_PUBLIC_FACEBOOK_APP_ID",
    "EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN",
    "EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID",
    "EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID",
    "EXPO_PUBLIC_POSTHOG_KEY",
  ].map((name) => [
    name,
    createHash("sha256").update(reviewedEnv[name]).digest("hex"),
  ]),
);
// Most cases test one rule in isolation, so they start from an empty eas.json
// profile. The eas.json cases below pass their own, and one reads the real file.
const validateProductionMobileOtaEnv = (options = {}) =>
  validateProductionMobileOtaEnvRaw({
    readBuildProfileEnv: () => ({}),
    ...options,
    expectedPublicValueFingerprints: testPublicValueFingerprints,
  });

function validAppConfig(env) {
  return {
    version: "0.6.0",
    runtimeVersion: { policy: "appVersion" },
    extra: {
      accountDataSource: env.EXPO_PUBLIC_ACCOUNT_DATA_SOURCE,
      apiUrl: env.EXPO_PUBLIC_API_URL,
      appEnv: env.EXPO_PUBLIC_APP_ENV,
      frontendUrl: env.EXPO_PUBLIC_FRONTEND_URL,
      googleWebClientId: env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID,
      googleIosClientId: env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID,
      posthogHost: env.EXPO_PUBLIC_POSTHOG_HOST,
      posthogKey: env.EXPO_PUBLIC_POSTHOG_KEY,
      eas: { projectId: env.EXPO_PUBLIC_EAS_PROJECT_ID },
    },
  };
}

test("production OTA preflight > accepts the production all-platform lane", () => {
  const env = validEnv();
  assert.deepEqual(
    validateProductionMobileOtaEnv({
      env,
      readAppConfig: () => validAppConfig(env),
    }),
    { channel: "production", platform: "all", runtime: "0.6.0" },
  );
});

test("production OTA preflight > accepts Android-only production-closed without an iOS client id", () => {
  const env = validEnv({
    GOGOCASH_OTA_CHANNEL: "production-closed",
    GOGOCASH_OTA_PLATFORM: "android",
    EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID: "",
  });
  assert.deepEqual(
    validateProductionMobileOtaEnv({
      env,
      readAppConfig: () => validAppConfig(env),
    }),
    {
      channel: "production-closed",
      platform: "android",
      runtime: "0.6.0",
    },
  );
});

test("production OTA preflight > rejects an update without the Meta values now that production builds carry Facebook", () => {
  // 1.0.12 production binaries are built with native Facebook Login (owner,
  // 2026-10-24). An update missing the App ID or client token would hide the
  // button the binary was built for, so both are required again. They were
  // optional while native Facebook was withdrawn (#1777).
  const env = validEnv({
    EXPO_PUBLIC_FACEBOOK_APP_ID: "",
    EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN: "",
  });

  assert.throws(
    () =>
      validateProductionMobileOtaEnv({
        env,
        readAppConfig: () => validAppConfig(env),
      }),
    /EXPO_PUBLIC_FACEBOOK_APP_ID is required[\s\S]*EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN is required/,
  );
});

test("production OTA preflight > still rejects a Facebook identity that is set but unpinned", () => {
  // A Meta app id that is not the approved one must never ride into an update
  // bundle unnoticed.
  const env = validEnv({ EXPO_PUBLIC_FACEBOOK_APP_ID: "9999999999" });

  assert.throws(
    () =>
      validateProductionMobileOtaEnv({
        env,
        readAppConfig: () => validAppConfig(env),
      }),
    /EXPO_PUBLIC_FACEBOOK_APP_ID must match the approved production identity/,
  );
});

test("production OTA preflight > still rejects a malformed Facebook app id", () => {
  const env = validEnv({ EXPO_PUBLIC_FACEBOOK_APP_ID: "not-digits" });

  assert.throws(
    () =>
      validateProductionMobileOtaEnv({
        env,
        readAppConfig: () => validAppConfig(env),
      }),
    /EXPO_PUBLIC_FACEBOOK_APP_ID must contain digits only/,
  );
});

test("production OTA preflight > still pins the native OAuth provider contract", () => {
  const env = validEnv({ EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS: "" });

  assert.throws(
    () =>
      validateProductionMobileOtaEnv({
        env,
        readAppConfig: () => validAppConfig(env),
      }),
    /EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS/,
  );
});

test("production OTA preflight > requires approved Meta identity fingerprints", () => {
  const env = validEnv();
  const unapprovedFingerprints = { ...testPublicValueFingerprints };
  delete unapprovedFingerprints.EXPO_PUBLIC_FACEBOOK_APP_ID;
  delete unapprovedFingerprints.EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN;

  assert.throws(
    () =>
      validateProductionMobileOtaEnvRaw({
        env,
        expectedPublicValueFingerprints: unapprovedFingerprints,
        readAppConfig: () => validAppConfig(env),
      }),
    (error) => {
      assert.match(
        error.message,
        /EXPO_PUBLIC_FACEBOOK_APP_ID approved production identity fingerprint is required/,
      );
      assert.match(
        error.message,
        /EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN approved production identity fingerprint is required/,
      );
      assert.doesNotMatch(error.message, /public-client-token|1234567890/);
      return true;
    },
  );
});

test("production OTA preflight > pins the Facebook client token as a SHA-256 digest", () => {
  assert.match(
    APPROVED_PRODUCTION_PUBLIC_VALUE_SHA256.EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN,
    /^[a-f0-9]{64}$/,
  );
});

test("production OTA preflight > rejects a synthetic wrong client token against the real pin", () => {
  // Uses the committed pinned map (no test override) and a synthetic token, so
  // the production pin is exercised without touching the real value.
  const env = validEnv({
    EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN: "synthetic-wrong-client-token",
  });

  assert.throws(
    () =>
      validateProductionMobileOtaEnvRaw({
        env,
        readAppConfig: () => validAppConfig(env),
      }),
    (error) => {
      assert.match(
        error.message,
        /EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN must match the approved production identity/,
      );
      assert.doesNotMatch(error.message, /synthetic-wrong-client-token/);
      return true;
    },
  );
});

test("production OTA preflight > rejects missing or staging-shaped config without exposing values", () => {
  const env = validEnv({
    EXPO_PUBLIC_API_URL: "https://api-staging.gogocash.co",
    EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID: "",
    EXPO_PUBLIC_POSTHOG_KEY: "private-value-must-not-print",
  });

  assert.throws(
    () =>
      validateProductionMobileOtaEnv({
        env,
        readAppConfig: () => validAppConfig(env),
      }),
    (error) => {
      assert.match(error.message, /EXPO_PUBLIC_API_URL/);
      assert.match(error.message, /EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID/);
      assert.match(error.message, /EXPO_PUBLIC_POSTHOG_KEY/);
      assert.doesNotMatch(error.message, /api-staging|private-value/);
      return true;
    },
  );
});

test("production OTA preflight > rejects lane/platform drift and a non-appVersion runtime", () => {
  const env = validEnv({ GOGOCASH_OTA_PLATFORM: "ios" });
  assert.throws(
    () =>
      validateProductionMobileOtaEnv({
        env,
        readAppConfig: () => ({
          ...validAppConfig(env),
          runtimeVersion: "0.3.1",
        }),
      }),
    (error) => {
      assert.match(error.message, /GOGOCASH_OTA_PLATFORM/);
      assert.match(
        error.message,
        /runtimeVersion policy must equal appVersion/,
      );
      return true;
    },
  );
});

test("production OTA preflight > rejects shaped staging identities", () => {
  const env = validEnv({
    EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID: "staging-web.apps.googleusercontent.com",
  });
  assert.throws(
    () =>
      validateProductionMobileOtaEnv({
        env,
        readAppConfig: () => validAppConfig(env),
      }),
    /EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID must match the approved production identity/,
  );
});

test("production OTA preflight > rejects an OTA that would re-hide launched GoGoLink", () => {
  // GoLink fails CLOSED: anything other than the literal "0" renders the
  // surface as coming-soon. The flag lives in eas.json build env (native
  // builds) but the OTA plane reads the EAS environment, so an omission here
  // silently un-ships a launched feature on every publish. Missing must fail.
  const env = validEnv();
  delete env.EXPO_PUBLIC_GOLINK_COMING_SOON;

  assert.throws(
    () =>
      validateProductionMobileOtaEnv({
        env,
        readAppConfig: () => validAppConfig(env),
      }),
    /EXPO_PUBLIC_GOLINK_COMING_SOON/,
  );
});

test("production OTA preflight > rejects an OTA that leaves the GoGoLink server resolver unset", () => {
  // The server resolver is launched by founder decision D32 (#2587). eas.json
  // and the web Dockerfiles pin "1", but an OTA reads only the EAS production
  // environment. A missing value would ship installed apps on the client
  // resolver with no signal, so the preflight must refuse it.
  const env = validEnv();
  delete env.EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER;

  assert.throws(
    () =>
      validateProductionMobileOtaEnv({
        env,
        readAppConfig: () => validAppConfig(env),
      }),
    /EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER must equal the production release contract/,
  );
});

test("production OTA preflight > rejects an OTA that pins the GoGoLink server resolver off", () => {
  // "0" is the rollback. The preflight refuses an EAS-only "0" while the pin
  // says "1", so the rollback sets the pin and the EAS production value to "0"
  // in the same change.
  const env = validEnv({ EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER: "0" });

  assert.throws(
    () =>
      validateProductionMobileOtaEnv({
        env,
        readAppConfig: () => validAppConfig(env),
      }),
    /EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER must equal the production release contract/,
  );
});

test("production OTA preflight > rejects a pinned flag with surrounding whitespace, because the update bundles the raw value", () => {
  // #2587: the app turns the GoGoLink server resolver on only for the literal
  // "1" (featureFlags.ts). A trimmed comparison let "1 " pass this check while
  // every installed app read the flag as off.
  const env = validEnv({ EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER: "1 " });

  assert.throws(
    () =>
      validateProductionMobileOtaEnv({
        env,
        readAppConfig: () => validAppConfig(env),
      }),
    /EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER must not start or end with whitespace/,
  );
});

test("production OTA preflight > rejects a padded public identity without printing it", () => {
  // The fingerprint check hashed the trimmed value, so a client token with a
  // trailing newline matched its approved fingerprint and shipped padded.
  const env = validEnv({
    EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN: "public-client-token\n",
  });

  assert.throws(
    () =>
      validateProductionMobileOtaEnv({
        env,
        readAppConfig: () => validAppConfig(env),
      }),
    (error) => {
      assert.match(
        error.message,
        /EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN must not start or end with whitespace/,
      );
      assert.doesNotMatch(error.message, /public-client-token/);
      return true;
    },
  );
});

test("production OTA preflight > rejects any padded EXPO_PUBLIC_ value, pinned or not", () => {
  // Every EXPO_PUBLIC_ value is inlined into the bundle as it is, so the rule
  // also covers values this check does not pin, such as the design mix.
  const env = validEnv({ EXPO_PUBLIC_DESIGN_MIX: " all" });

  assert.throws(
    () =>
      validateProductionMobileOtaEnv({
        env,
        readAppConfig: () => validAppConfig(env),
      }),
    /EXPO_PUBLIC_DESIGN_MIX must not start or end with whitespace/,
  );
});

test("production OTA preflight > rejects an OTA that would re-hide the GoGoTrack catalog", () => {
  const env = validEnv();
  delete env.EXPO_PUBLIC_ENABLE_GOTOTRACK_CATALOG;

  assert.throws(
    () =>
      validateProductionMobileOtaEnv({
        env,
        readAppConfig: () => validAppConfig(env),
      }),
    /EXPO_PUBLIC_ENABLE_GOTOTRACK_CATALOG/,
  );
});

test("production OTA preflight > rejects an update missing a public value the store build pins in eas.json", () => {
  // 2026-11-13: the first 1.0.13 update read only the EAS environment, so it
  // shipped without EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS="0" (Xtra shops
  // showed) and without the iOS rewarded unit (iOS rewarded ads turned off),
  // while the binary it ran on had both.
  const env = validEnv();
  const buildEnv = {
    EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS: "0",
    EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID: "ca-app-pub-test/ios-rewarded",
  };

  assert.throws(
    () =>
      validateProductionMobileOtaEnv({
        env,
        readAppConfig: () => validAppConfig(env),
        readBuildProfileEnv: () => buildEnv,
      }),
    (error) => {
      assert.match(
        error.message,
        /EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS must equal the eas\.json production build value/,
      );
      assert.match(
        error.message,
        /EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID must equal the eas\.json production build value/,
      );
      assert.doesNotMatch(error.message, /ca-app-pub-test/);
      return true;
    },
  );
});

test("production OTA preflight > rejects a public value that differs from the eas.json build value", () => {
  // A value that appears nowhere in the fixed message text, so a message that
  // echoes the publish environment is caught.
  const sentinel = "env-sentinel-7d3f9c2e";
  const env = validEnv({ EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS: sentinel });

  assert.throws(
    () =>
      validateProductionMobileOtaEnv({
        env,
        readAppConfig: () => validAppConfig(env),
        readBuildProfileEnv: () => ({
          EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS: "0",
        }),
      }),
    (error) => {
      assert.match(
        error.message,
        /EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS must equal the eas\.json production build value/,
      );
      assert.doesNotMatch(error.message, new RegExp(sentinel));
      return true;
    },
  );
});

test("production OTA preflight > accepts matching eas.json values and ignores build-only settings", () => {
  const env = validEnv({ EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS: "0" });

  assert.deepEqual(
    validateProductionMobileOtaEnv({
      env,
      readAppConfig: () => validAppConfig(env),
      readBuildProfileEnv: () => ({
        EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS: "0",
        EAS_USE_CACHE: "1",
        SENTRY_DISABLE_AUTO_UPLOAD: "true",
      }),
    }),
    { channel: "production", platform: "all", runtime: "0.6.0" },
  );
});

test("production OTA preflight > checks the production-closed lane against its own build profile", () => {
  const env = validEnv({
    GOGOCASH_OTA_CHANNEL: "production-closed",
    GOGOCASH_OTA_PLATFORM: "android",
    EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID: "",
  });
  const lanes = [];

  assert.throws(
    () =>
      validateProductionMobileOtaEnv({
        env,
        readAppConfig: () => validAppConfig(env),
        readBuildProfileEnv: (lane) => {
          lanes.push(lane);
          return { EXPO_PUBLIC_ENABLE_FLASH_SALE: "0" };
        },
      }),
    /EXPO_PUBLIC_ENABLE_FLASH_SALE must equal the eas\.json production-closed build value/,
  );
  assert.deepEqual(lanes, ["production-closed"]);
});

test("production OTA preflight > rejects a lane with no eas.json build profile", () => {
  const env = validEnv();

  assert.throws(
    () =>
      validateProductionMobileOtaEnv({
        env,
        readAppConfig: () => validAppConfig(env),
        readBuildProfileEnv: () => null,
      }),
    /apps\/app\/eas\.json must define the production build profile/,
  );
});

test("production OTA build profile > resolves extends with the child's env on top", () => {
  const easJson = {
    build: {
      production: { env: { A: "1", B: "1" } },
      "production-closed": { extends: "production", env: { B: "2" } },
      looped: { extends: "loop" },
      loop: { extends: "looped" },
      orphan: { extends: "missing" },
    },
  };

  assert.deepEqual(resolveBuildProfileEnv(easJson, "production"), {
    A: "1",
    B: "1",
  });
  assert.deepEqual(resolveBuildProfileEnv(easJson, "production-closed"), {
    A: "1",
    B: "2",
  });
  assert.equal(resolveBuildProfileEnv(easJson, "missing"), null);
  assert.equal(resolveBuildProfileEnv(easJson, "looped"), null);
  assert.equal(resolveBuildProfileEnv(easJson, "orphan"), null);
});

test("production OTA preflight > the real eas.json production pins agree with the reviewed contract", () => {
  // CI cannot see the live EAS environment, but it can see both pin lists. A
  // key pinned in the contract above and in eas.json with different values
  // could never pass the preflight, so the drift fails here first. The calls
  // below also use the real eas.json reader, the one the wrapper runs.
  const easJson = JSON.parse(
    fs.readFileSync(new URL("../apps/app/eas.json", import.meta.url), "utf8"),
  );
  for (const lane of ["production", "production-closed"]) {
    const buildEnv = resolveBuildProfileEnv(easJson, lane);
    const env = validEnv({
      GOGOCASH_OTA_CHANNEL: lane,
      GOGOCASH_OTA_PLATFORM: lane === "production" ? "all" : "android",
      ...Object.fromEntries(
        Object.entries(buildEnv).filter(([name]) =>
          name.startsWith("EXPO_PUBLIC_"),
        ),
      ),
    });

    assert.equal(
      validateProductionMobileOtaEnvRaw({
        env,
        readAppConfig: () => validAppConfig(env),
        expectedPublicValueFingerprints: testPublicValueFingerprints,
      }).channel,
      lane,
    );

    // The call above passes whatever the reader returns, because env already
    // holds every value: a reader that returned nothing would pass it too. So
    // remove the key behind the 13 Nov 2026 incident and call again with no
    // reader override: only a reader that feeds the real eas.json into the check
    // refuses. The first assertion names the cause if the key ever leaves the
    // file or changes value.
    assert.equal(
      buildEnv.EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS,
      "0",
      `eas.json ${lane} must pin EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS to "0"`,
    );
    const withoutKey = { ...env };
    delete withoutKey.EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS;
    assert.throws(
      () =>
        validateProductionMobileOtaEnvRaw({
          env: withoutKey,
          readAppConfig: () => validAppConfig(withoutKey),
          expectedPublicValueFingerprints: testPublicValueFingerprints,
        }),
      new RegExp(
        `EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS must equal the eas\\.json ${lane} build value`,
      ),
    );
  }
});

test("production OTA channel proof > accepts active same-name isolated mappings", () => {
  for (const channel of ["production", "production-closed"]) {
    assert.deepEqual(
      validateProductionMobileOtaChannel(
        {
          currentPage: {
            isPaused: false,
            name: channel,
            updateBranches: [{ name: channel }],
          },
        },
        channel,
      ),
      { branch: channel, channel },
    );
  }
});

test("production OTA channel proof > rejects paused, shared, or swapped mappings", () => {
  assert.throws(
    () =>
      validateProductionMobileOtaChannel(
        {
          currentPage: {
            isPaused: true,
            name: "production",
            updateBranches: [{ name: "production" }],
          },
        },
        "production",
      ),
    /must exist and be active/,
  );
  assert.throws(
    () =>
      validateProductionMobileOtaChannel(
        {
          currentPage: {
            isPaused: false,
            name: "production-closed",
            updateBranches: [
              { name: "production-closed" },
              { name: "production" },
            ],
          },
        },
        "production-closed",
      ),
    /must map only to branch production-closed/,
  );
  assert.throws(
    () =>
      validateProductionMobileOtaChannel(
        {
          currentPage: {
            isPaused: false,
            name: "production",
            updateBranches: [{ name: "production-closed" }],
          },
        },
        "production",
      ),
    /must map only to branch production/,
  );
});

test("production OTA wrapper > pins environment, lane matrix, clean promoted source, and no runtime override", () => {
  const source = fs.readFileSync(
    new URL("./ota-update-production.sh", import.meta.url),
    "utf8",
  );
  assert.match(source, /production-closed\).*PLATFORM="android"/s);
  assert.match(source, /production\).*PLATFORM="all"/s);
  assert.match(source, /git status --porcelain/);
  assert.match(source, /origin\/main.*origin\/preview.*origin\/production/s);
  assert.match(source, /eas env:exec production/);
  assert.match(source, /validate-production-mobile-ota-env\.mjs/);
  assert.match(
    source,
    /for CHANNEL_TO_PROVE in production production-closed; do[\s\S]*eas channel:view[\s\S]*validate-production-mobile-ota-channel\.mjs/,
  );
  assert.ok(
    source.indexOf("eas channel:view") < source.indexOf("eas update"),
    "channel mapping proof must run before publication",
  );
  assert.match(source, /eas update/);
  assert.match(source, /--environment production/);
  assert.doesNotMatch(source, /--runtime-version/);
});
