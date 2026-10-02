import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import test from "node:test";

import {
  PRODUCTION_BUILD_PROFILE_CONTRACTS,
  validateDappStoreDevnetBuildEnv,
  validateProductionMobileBuildEnv as validateProductionMobileBuildEnvRaw,
} from "./validate-production-mobile-build-env.mjs";

const testPosthogKey = "phc_public_project_key";
const testNativeFirebaseApiFingerprintSha256 = createHash("sha256")
  .update("firebase-public-api-key")
  .digest("hex");
const testAndroidAppSigningCertSha1 =
  "00112233445566778899AABBCCDDEEFF00112233";
const testPublicValueFingerprints = Object.fromEntries(
  Object.entries({
    EXPO_PUBLIC_FIREBASE_API_KEY: "firebase-public-api-key",
    EXPO_PUBLIC_FIREBASE_APP_ID: "1:123:web:def456",
    EXPO_PUBLIC_FACEBOOK_APP_ID: "1234567890",
    EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN: "public-client-token",
    EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID:
      "production-web.apps.googleusercontent.com",
    EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID:
      "production-ios.apps.googleusercontent.com",
    EXPO_PUBLIC_POSTHOG_KEY: testPosthogKey,
  }).map(([name, value]) => [
    name,
    createHash("sha256").update(value).digest("hex"),
  ]),
);
const validateProductionMobileBuildEnv = (options = {}) =>
  validateProductionMobileBuildEnvRaw({
    ...options,
    expectedPublicValueFingerprints: testPublicValueFingerprints,
  });

const validGoogleServices = {
  project_info: {
    project_id: "gogocash-7518f",
    project_number: "123",
  },
  client: [
    {
      client_info: {
        mobilesdk_app_id: "1:123:android:abc123",
        android_client_info: { package_name: "co.gogocash.app" },
      },
      api_key: [{ current_key: "firebase-public-api-key" }],
      oauth_client: [
        {
          client_id: "production-android.apps.googleusercontent.com",
          client_type: 1,
          android_info: {
            package_name: "co.gogocash.app",
            certificate_hash: testAndroidAppSigningCertSha1,
          },
        },
        {
          client_id: "production-web.apps.googleusercontent.com",
          client_type: 3,
        },
      ],
    },
  ],
};

function validEnv(overrides = {}) {
  return {
    EAS_BUILD_PROFILE: "production-closed",
    EAS_BUILD_PLATFORM: "android",
    ANDROID_FIREBASE_API_FINGERPRINT_SHA256:
      testNativeFirebaseApiFingerprintSha256,
    ANDROID_APP_SIGNING_CERT_SHA1: testAndroidAppSigningCertSha1,
    EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
    EXPO_PUBLIC_API_URL: "https://api.gogocash.co",
    EXPO_PUBLIC_APP_ENV: "production",
    EXPO_PUBLIC_EAS_PROJECT_ID: "0039c25f-f88e-491d-8da9-85b8d6e66558",
    EXPO_PUBLIC_ENABLE_GOGOPASS: "0",
    EXPO_PUBLIC_ENABLE_GOTOTRACK: "0",
    EXPO_PUBLIC_ENABLE_GOTOTRACK_CATALOG: "1",
    EXPO_PUBLIC_FIREBASE_API_KEY: "firebase-public-api-key",
    EXPO_PUBLIC_FIREBASE_APP_ID: "1:123:web:def456",
    EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: "gogocash-7518f.firebaseapp.com",
    EXPO_PUBLIC_FIREBASE_PROJECT_ID: "gogocash-7518f",
    EXPO_PUBLIC_FACEBOOK_APP_ID: "1234567890",
    EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN: "public-client-token",
    EXPO_PUBLIC_FRONTEND_URL: "https://app.gogocash.co",
    EXPO_PUBLIC_LINE_CHANNEL_ID: "2009098578",
    EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS: "line",
    EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID:
      "production-web.apps.googleusercontent.com",
    EXPO_PUBLIC_POSTHOG_HOST: "https://us.i.posthog.com",
    EXPO_PUBLIC_POSTHOG_KEY: testPosthogKey,
    GOOGLE_SERVICES_JSON: "/secrets/google-services.json",
    IOS_FIREBASE_API_FINGERPRINT_SHA256: testNativeFirebaseApiFingerprintSha256,
    ...overrides,
  };
}

function validGoGoPassEnv(overrides = {}) {
  return validEnv({
    EAS_BUILD_PROFILE: "production-gogopass",
    EXPO_PUBLIC_ENABLE_GOGOPASS: "1",
    EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY: "goog_android_public",
    ...overrides,
  });
}

const readFile = () => JSON.stringify(validGoogleServices);

test("skips non-production EAS profiles", () => {
  assert.deepEqual(
    validateProductionMobileBuildEnv({
      env: { EAS_BUILD_PROFILE: "preview" },
      readFile,
    }),
    { checked: false, profile: "preview" },
  );
});

test("fails closed when EAS does not identify the production build platform", () => {
  assert.throws(
    () =>
      validateProductionMobileBuildEnv({
        env: validEnv({ EAS_BUILD_PLATFORM: "toString" }),
        readFile,
      }),
    /EAS_BUILD_PLATFORM must equal android or ios/,
  );
});

test("accepts a complete production-closed environment without exposing values", () => {
  const result = validateProductionMobileBuildEnv({
    env: validEnv(),
    readFile,
  });

  assert.deepEqual(result, {
    checked: true,
    platform: "android",
    profile: "production-closed",
  });
});

test("accepts complete public Facebook SDK config when native Facebook is enabled", () => {
  const result = validateProductionMobileBuildEnv({
    env: validEnv(),
    readFile,
  });

  assert.deepEqual(result, {
    checked: true,
    platform: "android",
    profile: "production-closed",
  });
});

test("fails closed until both public Meta identities have approved fingerprints", () => {
  const unapprovedFingerprints = { ...testPublicValueFingerprints };
  delete unapprovedFingerprints.EXPO_PUBLIC_FACEBOOK_APP_ID;
  delete unapprovedFingerprints.EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN;

  assert.throws(
    () =>
      validateProductionMobileBuildEnvRaw({
        env: validEnv(),
        expectedPublicValueFingerprints: unapprovedFingerprints,
        readFile,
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

test("fails closed without complete public Facebook SDK config when native Facebook is enabled", () => {
  assert.throws(
    () =>
      validateProductionMobileBuildEnv({
        env: validEnv({
          EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS: "facebook",
          EXPO_PUBLIC_FACEBOOK_APP_ID: "",
          EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN: "",
        }),
        readFile,
      }),
    (error) => {
      assert.match(error.message, /EXPO_PUBLIC_FACEBOOK_APP_ID is required/);
      assert.match(
        error.message,
        /EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN is required/,
      );
      assert.doesNotMatch(error.message, /public-client-token/);
      return true;
    },
  );
});

test("rejects a malformed Facebook app id without exposing it", () => {
  const malformedAppId = "facebook-app-not-numeric";
  assert.throws(
    () =>
      validateProductionMobileBuildEnv({
        env: validEnv({
          EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS: "facebook",
          EXPO_PUBLIC_FACEBOOK_APP_ID: malformedAppId,
          EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN: "public-client-token",
        }),
        readFile,
      }),
    (error) => {
      assert.match(
        error.message,
        /EXPO_PUBLIC_FACEBOOK_APP_ID must contain digits only/,
      );
      assert.doesNotMatch(error.message, new RegExp(malformedAppId));
      return true;
    },
  );
});

test("accepts the explicit GoGoPass production profile with an Android public SDK key", () => {
  const result = validateProductionMobileBuildEnv({
    env: validGoGoPassEnv(),
    readFile,
  });

  assert.deepEqual(result, {
    checked: true,
    platform: "android",
    profile: "production-gogopass",
  });
});

test("rejects a present secret-looking RevenueCat key even when GoGoPass is disabled", () => {
  assert.throws(
    () =>
      validateProductionMobileBuildEnv({
        env: validEnv({
          EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY: "sk_backend_secret",
        }),
        readFile,
      }),
    (error) => {
      assert.match(
        error.message,
        /EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY must use the goog_ public SDK key prefix/,
      );
      assert.doesNotMatch(error.message, /sk_backend_secret/);
      return true;
    },
  );
});

test("rejects an invalid non-current RevenueCat key from an iOS GoGoPass bundle", () => {
  assert.throws(
    () =>
      validateProductionMobileBuildEnv({
        env: validGoGoPassEnv({
          EAS_BUILD_PLATFORM: "ios",
          EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID:
            "production-ios.apps.googleusercontent.com",
          EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY: "test_shared_public",
          EXPO_PUBLIC_REVENUECAT_IOS_API_KEY: "appl_ios_public",
          GOOGLE_SERVICES_JSON: "",
          GOOGLE_SERVICE_INFO_PLIST: "/secrets/GoogleService-Info.plist",
        }),
        readFile: () => validGoogleServiceInfoPlist,
      }),
    /EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY must not use a RevenueCat Test Store key/,
  );
});

test("rejects a present test-store web key from a native production bundle", () => {
  assert.throws(
    () =>
      validateProductionMobileBuildEnv({
        env: validEnv({
          EXPO_PUBLIC_REVENUECAT_WEB_API_KEY: "test_web_public",
        }),
        readFile,
      }),
    /EXPO_PUBLIC_REVENUECAT_WEB_API_KEY must not use a RevenueCat Test Store key/,
  );
});

test("rejects the explicit GoGoPass production profile when its launch flag is disabled", () => {
  assert.throws(
    () =>
      validateProductionMobileBuildEnv({
        env: validGoGoPassEnv({ EXPO_PUBLIC_ENABLE_GOGOPASS: "0" }),
        readFile,
      }),
    /EXPO_PUBLIC_ENABLE_GOGOPASS must equal the production release contract/,
  );
});

for (const [label, apiKey, expectedError] of [
  ["missing", "", /EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY is required/],
  [
    "scoped to iOS",
    "appl_ios_public",
    /EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY must use the goog_ public SDK key prefix/,
  ],
  [
    "a RevenueCat Test Store key",
    "test_shared_public",
    /EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY must not use a RevenueCat Test Store key/,
  ],
  [
    "secret-looking",
    "sk_backend_secret",
    /EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY must use the goog_ public SDK key prefix/,
  ],
]) {
  test(`rejects ${label} Android RevenueCat configuration without exposing its value`, () => {
    assert.throws(
      () =>
        validateProductionMobileBuildEnv({
          env: validGoGoPassEnv({
            EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY: apiKey,
          }),
          readFile,
        }),
      (error) => {
        assert.match(error.message, expectedError);
        if (apiKey) assert.doesNotMatch(error.message, new RegExp(apiKey));
        return true;
      },
    );
  });
}

test("fails closed when production secrets or pins are missing", () => {
  assert.throws(
    () =>
      validateProductionMobileBuildEnv({
        env: validEnv({
          EXPO_PUBLIC_ENABLE_GOGOPASS: "1",
          GOOGLE_SERVICES_JSON: "",
        }),
        readFile,
      }),
    (error) => {
      assert.match(error.message, /GOOGLE_SERVICES_JSON is required/);
      assert.match(
        error.message,
        /EXPO_PUBLIC_ENABLE_GOGOPASS must equal the production release contract/,
      );
      assert.doesNotMatch(error.message, /firebase-public-api-key/);
      return true;
    },
  );
});

test("rejects a missing or malformed native Firebase API fingerprint", () => {
  assert.throws(
    () =>
      validateProductionMobileBuildEnv({
        env: validEnv({
          ANDROID_FIREBASE_API_FINGERPRINT_SHA256: "not-a-sha256",
        }),
        readFile,
      }),
    /ANDROID_FIREBASE_API_FINGERPRINT_SHA256 must be a SHA-256 fingerprint/,
  );
});

test("rejects shaped placeholders injected through the EAS environment", () => {
  assert.throws(
    () =>
      validateProductionMobileBuildEnv({
        env: validEnv({
          EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID: "YOUR_GOOGLE_CLIENT_ID_HERE",
        }),
        readFile,
      }),
    /EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID must not contain a release placeholder/,
  );
});

test("rejects a PostHog key from another project", () => {
  assert.throws(
    () =>
      validateProductionMobileBuildEnv({
        env: validEnv({ EXPO_PUBLIC_POSTHOG_KEY: "phc_staging_project_key" }),
        readFile,
      }),
    /must match the approved production identity/,
  );
});

test("rejects a shaped but unapproved Google web client on iOS", () => {
  assert.throws(
    () =>
      validateProductionMobileBuildEnv({
        env: validEnv({
          EAS_BUILD_PLATFORM: "ios",
          EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID:
            "production-ios.apps.googleusercontent.com",
          EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID:
            "staging-web.apps.googleusercontent.com",
          GOOGLE_SERVICES_JSON: "",
          GOOGLE_SERVICE_INFO_PLIST: "/secrets/GoogleService-Info.plist",
        }),
        readFile: () => validGoogleServiceInfoPlist,
      }),
    /EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID must match the approved production identity/,
  );
});

test("fails closed when native and public Firebase identities drift", () => {
  assert.throws(
    () =>
      validateProductionMobileBuildEnv({
        env: validEnv({
          EXPO_PUBLIC_FIREBASE_PROJECT_ID: "wrong-project",
          EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID:
            "wrong-web.apps.googleusercontent.com",
        }),
        readFile,
      }),
    (error) => {
      assert.match(error.message, /project_id must match/);
      assert.match(error.message, /web OAuth client must match/);
      return true;
    },
  );
});

test("fails closed when the Android package is absent", () => {
  assert.throws(
    () =>
      validateProductionMobileBuildEnv({
        env: validEnv(),
        readFile: () =>
          JSON.stringify({
            ...validGoogleServices,
            client: [
              {
                ...validGoogleServices.client[0],
                client_info: {
                  ...validGoogleServices.client[0].client_info,
                  android_client_info: {
                    package_name: "co.gogocash.app.staging",
                  },
                },
              },
            ],
          }),
      }),
    /must contain Android package co\.gogocash\.app/,
  );
});

test("fails closed when the Android native API key is absent", () => {
  assert.throws(
    () =>
      validateProductionMobileBuildEnv({
        env: validEnv(),
        readFile: () =>
          JSON.stringify({
            ...validGoogleServices,
            client: [{ ...validGoogleServices.client[0], api_key: [] }],
          }),
      }),
    /must contain a native API key/,
  );
});

test("fails closed when the Android native API key does not match the approved fingerprint", () => {
  assert.throws(
    () =>
      validateProductionMobileBuildEnv({
        env: validEnv(),
        readFile: () =>
          JSON.stringify({
            ...validGoogleServices,
            client: [
              {
                ...validGoogleServices.client[0],
                api_key: [{ current_key: "other-project-public-api-key" }],
              },
            ],
          }),
      }),
    /native API key must match the approved fingerprint/,
  );
});

test("fails closed when the Android OAuth client for the reviewed app-signing SHA-1 is absent", () => {
  assert.throws(
    () =>
      validateProductionMobileBuildEnv({
        env: validEnv(),
        readFile: () =>
          JSON.stringify({
            ...validGoogleServices,
            client: [
              {
                ...validGoogleServices.client[0],
                oauth_client: validGoogleServices.client[0].oauth_client.filter(
                  (entry) => entry.client_type !== 1,
                ),
              },
            ],
          }),
      }),
    /Android OAuth client.*app-signing SHA-1/,
  );
});

test("fails closed when the reviewed Android app-signing SHA-1 is not in google-services.json", () => {
  assert.throws(
    () =>
      validateProductionMobileBuildEnv({
        env: validEnv({
          ANDROID_APP_SIGNING_CERT_SHA1:
            "FFEEDDCCBBAA99887766554433221100FFEEDDCC",
        }),
        readFile,
      }),
    /Android OAuth client.*app-signing SHA-1/,
  );
});

test("fails closed when Firebase app ids belong to another project number", () => {
  assert.throws(
    () =>
      validateProductionMobileBuildEnv({
        env: validEnv({
          EXPO_PUBLIC_FIREBASE_APP_ID: "1:999:web:def456",
        }),
        readFile,
      }),
    /EXPO_PUBLIC_FIREBASE_APP_ID must belong to the native Firebase project/,
  );
});

const validGoogleServiceInfoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>API_KEY</key><string>firebase-public-api-key</string>
<key>CLIENT_ID</key><string>production-ios.apps.googleusercontent.com</string>
<key>GOOGLE_APP_ID</key><string>1:123:ios:abc123</string>
<key>BUNDLE_ID</key><string>co.gogocash.app</string>
<key>GCM_SENDER_ID</key><string>123</string>
<key>PROJECT_ID</key><string>gogocash-7518f</string>
</dict></plist>`;

test("accepts the explicit GoGoPass production profile with an iOS public SDK key", () => {
  const result = validateProductionMobileBuildEnv({
    env: validGoGoPassEnv({
      EAS_BUILD_PLATFORM: "ios",
      EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID:
        "production-ios.apps.googleusercontent.com",
      EXPO_PUBLIC_REVENUECAT_IOS_API_KEY: "appl_ios_public",
      GOOGLE_SERVICES_JSON: "",
      GOOGLE_SERVICE_INFO_PLIST: "/secrets/GoogleService-Info.plist",
    }),
    readFile: () => validGoogleServiceInfoPlist,
  });

  assert.deepEqual(result, {
    checked: true,
    platform: "ios",
    profile: "production-gogopass",
  });
});

for (const [label, apiKey, expectedError] of [
  ["missing", "", /EXPO_PUBLIC_REVENUECAT_IOS_API_KEY is required/],
  [
    "scoped to Android",
    "goog_android_public",
    /EXPO_PUBLIC_REVENUECAT_IOS_API_KEY must use the appl_ public SDK key prefix/,
  ],
  [
    "a RevenueCat Test Store key",
    "test_shared_public",
    /EXPO_PUBLIC_REVENUECAT_IOS_API_KEY must not use a RevenueCat Test Store key/,
  ],
]) {
  test(`rejects ${label} iOS RevenueCat configuration without exposing its value`, () => {
    assert.throws(
      () =>
        validateProductionMobileBuildEnv({
          env: validGoGoPassEnv({
            EAS_BUILD_PLATFORM: "ios",
            EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID:
              "production-ios.apps.googleusercontent.com",
            EXPO_PUBLIC_REVENUECAT_IOS_API_KEY: apiKey,
            GOOGLE_SERVICES_JSON: "",
            GOOGLE_SERVICE_INFO_PLIST: "/secrets/GoogleService-Info.plist",
          }),
          readFile: () => validGoogleServiceInfoPlist,
        }),
      (error) => {
        assert.match(error.message, expectedError);
        if (apiKey) assert.doesNotMatch(error.message, new RegExp(apiKey));
        return true;
      },
    );
  });
}

test("accepts a complete production iOS environment", () => {
  const result = validateProductionMobileBuildEnv({
    env: validEnv({
      EAS_BUILD_PLATFORM: "ios",
      EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID:
        "production-ios.apps.googleusercontent.com",
      GOOGLE_SERVICES_JSON: "",
      GOOGLE_SERVICE_INFO_PLIST: "/secrets/GoogleService-Info.plist",
    }),
    readFile: () => validGoogleServiceInfoPlist,
  });

  assert.deepEqual(result, {
    checked: true,
    platform: "ios",
    profile: "production-closed",
  });
});

test("fails closed when production iOS native identity drifts", () => {
  assert.throws(
    () =>
      validateProductionMobileBuildEnv({
        env: validEnv({
          EAS_BUILD_PLATFORM: "ios",
          EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID:
            "wrong-ios.apps.googleusercontent.com",
          GOOGLE_SERVICES_JSON: "",
          GOOGLE_SERVICE_INFO_PLIST: "/secrets/GoogleService-Info.plist",
        }),
        readFile: () =>
          validGoogleServiceInfoPlist.replace(
            "co.gogocash.app",
            "co.gogocash.app.staging",
          ),
      }),
    (error) => {
      assert.match(error.message, /BUNDLE_ID must equal co\.gogocash\.app/);
      assert.match(error.message, /CLIENT_ID must match/);
      return true;
    },
  );
});

test("fails closed when the iOS native API key does not match the approved fingerprint", () => {
  assert.throws(
    () =>
      validateProductionMobileBuildEnv({
        env: validEnv({
          EAS_BUILD_PLATFORM: "ios",
          EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID:
            "production-ios.apps.googleusercontent.com",
          GOOGLE_SERVICES_JSON: "",
          GOOGLE_SERVICE_INFO_PLIST: "/secrets/GoogleService-Info.plist",
        }),
        readFile: () =>
          validGoogleServiceInfoPlist.replace(
            "firebase-public-api-key",
            "other-project-public-api-key",
          ),
      }),
    /API_KEY must match the approved fingerprint/,
  );
});

test("fails closed when a production build would hide the GoGoTrack catalog", () => {
  assert.throws(
    () =>
      validateProductionMobileBuildEnv({
        env: validEnv({ EXPO_PUBLIC_ENABLE_GOTOTRACK_CATALOG: "0" }),
        readFile,
      }),
    /EXPO_PUBLIC_ENABLE_GOTOTRACK_CATALOG must equal the production release contract/,
  );
});

// #2995 — Solana dApp Store lanes. Before this, both profiles fell through the
// unknown-profile branch and built with no preflight at all (FEAS-7).
const testDappStoreSha1 = "AABBCCDDEEFF00112233445566778899AABBCCDD";
const testDappStoreSha256 =
  "aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899";

function validDappStoreEnv(overrides = {}) {
  return validEnv({
    EAS_BUILD_PROFILE: "production-dappstore",
    EAS_BUILD_RUNNER: "local-build-plugin",
    EXPO_PUBLIC_ENABLE_SOLANA_WALLET: "0",
    ANDROID_DAPPSTORE_SIGNING_CERT_SHA1: testDappStoreSha1,
    ANDROID_DAPPSTORE_SIGNING_CERT_SHA256: testDappStoreSha256,
    ...overrides,
  });
}

test("exposes one contract per validated production-extending profile", () => {
  assert.deepEqual(Object.keys(PRODUCTION_BUILD_PROFILE_CONTRACTS).sort(), [
    "production",
    "production-closed",
    "production-dappstore",
    "production-gogopass",
  ]);
  assert.deepEqual(PRODUCTION_BUILD_PROFILE_CONTRACTS["production-dappstore"], {
    gogopass: "0",
    solana: "0",
    platforms: ["android"],
    runner: "local-build-plugin",
    extraRequired: [
      "ANDROID_DAPPSTORE_SIGNING_CERT_SHA1",
      "ANDROID_DAPPSTORE_SIGNING_CERT_SHA256",
    ],
  });
});

test("accepts a complete production-dappstore Android environment without exposing values", () => {
  const logs = [];
  const originalLog = console.log;
  console.log = (...args) => logs.push(args.join(" "));
  let result;
  try {
    result = validateProductionMobileBuildEnv({
      env: validDappStoreEnv(),
      readFile,
    });
  } finally {
    console.log = originalLog;
  }
  assert.deepEqual(result, {
    checked: true,
    platform: "android",
    profile: "production-dappstore",
  });
  const output = logs.join("\n");
  assert.doesNotMatch(output, new RegExp(testDappStoreSha1));
  assert.doesNotMatch(output, new RegExp(testDappStoreSha256));
});

for (const name of [
  "ANDROID_DAPPSTORE_SIGNING_CERT_SHA1",
  "ANDROID_DAPPSTORE_SIGNING_CERT_SHA256",
]) {
  test(`production-dappstore fails closed without ${name}, naming only the variable`, () => {
    assert.throws(
      () =>
        validateProductionMobileBuildEnv({
          env: validDappStoreEnv({ [name]: "" }),
          readFile,
        }),
      (error) => {
        assert.match(error.message, new RegExp(`${name} is required`));
        return true;
      },
    );
  });

  test(`production-dappstore rejects a placeholder ${name} without echoing it`, () => {
    const sentinel = "REPLACE_WITH_SENTINEL_0123456789";
    assert.throws(
      () =>
        validateProductionMobileBuildEnv({
          env: validDappStoreEnv({ [name]: sentinel }),
          readFile,
        }),
      (error) => {
        assert.match(
          error.message,
          new RegExp(`${name} must not contain a release placeholder`),
        );
        assert.doesNotMatch(error.message, new RegExp(sentinel));
        return true;
      },
    );
  });
}

test("production-dappstore never echoes the dApp Store fingerprints on failure", () => {
  assert.throws(
    () =>
      validateProductionMobileBuildEnv({
        env: validDappStoreEnv({ EXPO_PUBLIC_ENABLE_SOLANA_WALLET: "1" }),
        readFile,
      }),
    (error) => {
      assert.doesNotMatch(error.message, new RegExp(testDappStoreSha1));
      assert.doesNotMatch(error.message, new RegExp(testDappStoreSha256));
      return true;
    },
  );
});

for (const [label, overrides, expectedError] of [
  [
    "the Solana UI on",
    { EXPO_PUBLIC_ENABLE_SOLANA_WALLET: "1" },
    /EXPO_PUBLIC_ENABLE_SOLANA_WALLET must equal the production release contract/,
  ],
  [
    "the Solana flag unset",
    { EXPO_PUBLIC_ENABLE_SOLANA_WALLET: "" },
    /EXPO_PUBLIC_ENABLE_SOLANA_WALLET must equal the production release contract/,
  ],
  [
    "GoGoPass on",
    { EXPO_PUBLIC_ENABLE_GOGOPASS: "1" },
    /EXPO_PUBLIC_ENABLE_GOGOPASS must equal the production release contract/,
  ],
  [
    "an iOS build",
    {
      EAS_BUILD_PLATFORM: "ios",
      EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID:
        "production-ios.apps.googleusercontent.com",
      GOOGLE_SERVICES_JSON: "",
      GOOGLE_SERVICE_INFO_PLIST: "/secrets/GoogleService-Info.plist",
    },
    /production-dappstore builds android only/,
  ],
  [
    "the production API contract broken",
    { EXPO_PUBLIC_API_URL: "https://api-preview.gogocash.co" },
    /EXPO_PUBLIC_API_URL must equal the production release contract/,
  ],
]) {
  test(`production-dappstore rejects ${label}`, () => {
    assert.throws(
      () =>
        validateProductionMobileBuildEnv({
          env: validDappStoreEnv(overrides),
          readFile: overrides.GOOGLE_SERVICE_INFO_PLIST
            ? () => validGoogleServiceInfoPlist
            : readFile,
        }),
      expectedError,
    );
  });
}

// The dApp Store fingerprints feed verify-android-signing-fingerprint.mjs, so a
// garbled value, or the Play key pasted into the dApp Store slot, must fail here
// rather than at the artifact check. Sentinels prove no value is echoed.
for (const [label, overrides, expectedError, sentinel] of [
  [
    "a malformed dApp Store SHA-1",
    { ANDROID_DAPPSTORE_SIGNING_CERT_SHA1: "ZZ11SENTINEL1111111111111111111111111111" },
    /ANDROID_DAPPSTORE_SIGNING_CERT_SHA1 must be a SHA-1 fingerprint/,
    "ZZ11SENTINEL",
  ],
  [
    "a SHA-256 in the dApp Store SHA-1 slot",
    { ANDROID_DAPPSTORE_SIGNING_CERT_SHA1: testDappStoreSha256 },
    /ANDROID_DAPPSTORE_SIGNING_CERT_SHA1 must be a SHA-1 fingerprint/,
    testDappStoreSha256,
  ],
  [
    "a malformed dApp Store SHA-256",
    { ANDROID_DAPPSTORE_SIGNING_CERT_SHA256: "SENTINEL256-not-a-fingerprint" },
    /ANDROID_DAPPSTORE_SIGNING_CERT_SHA256 must be a SHA-256 fingerprint/,
    "SENTINEL256",
  ],
  [
    "a SHA-1 in the dApp Store SHA-256 slot",
    { ANDROID_DAPPSTORE_SIGNING_CERT_SHA256: testDappStoreSha1 },
    /ANDROID_DAPPSTORE_SIGNING_CERT_SHA256 must be a SHA-256 fingerprint/,
    testDappStoreSha1,
  ],
  [
    "the Play app-signing SHA-1 reused as the dApp Store SHA-1",
    {
      ANDROID_DAPPSTORE_SIGNING_CERT_SHA1: testAndroidAppSigningCertSha1
        .toLowerCase()
        .match(/../g)
        .join(":"),
    },
    /ANDROID_DAPPSTORE_SIGNING_CERT_SHA1 must differ from the Play app-signing certificate/,
    testAndroidAppSigningCertSha1,
  ],
]) {
  test(`production-dappstore rejects ${label} without echoing it`, () => {
    assert.throws(
      () =>
        validateProductionMobileBuildEnv({
          env: validDappStoreEnv(overrides),
          readFile,
        }),
      (error) => {
        assert.match(error.message, expectedError);
        assert.doesNotMatch(error.message, new RegExp(sentinel, "i"));
        assert.match(error.message, /No secret values were printed/);
        return true;
      },
    );
  });
}

test("production-dappstore accepts colon-formatted dApp Store fingerprints", () => {
  const colons = (value) => value.match(/../g).join(":");
  assert.equal(
    validateProductionMobileBuildEnv({
      env: validDappStoreEnv({
        ANDROID_DAPPSTORE_SIGNING_CERT_SHA1: colons(testDappStoreSha1),
        ANDROID_DAPPSTORE_SIGNING_CERT_SHA256: colons(testDappStoreSha256),
      }),
      readFile,
    }).checked,
    true,
  );
});

// credentialsSource "local" means a cloud run of production-dappstore uploads
// the dApp Store keystore. Preflight cannot undo that upload, but it stops a
// cloud-signed APK from being produced. EAS sets EAS_BUILD_RUNNER to
// local-build-plugin for `eas build --local` and eas-build on its cloud.
for (const [label, runner] of [
  ["no EAS_BUILD_RUNNER", ""],
  ["the EAS cloud runner", "eas-build"],
  ["an unknown runner", "Local-Build-Plugin "],
]) {
  test(`production-dappstore rejects ${label}`, () => {
    assert.throws(
      () =>
        validateProductionMobileBuildEnv({
          env: validDappStoreEnv({ EAS_BUILD_RUNNER: runner }),
          readFile,
        }),
      /production-dappstore must be built with eas build --local/,
    );
  });
}

test("only production-dappstore pins the build runner", () => {
  for (const [name, contract] of Object.entries(
    PRODUCTION_BUILD_PROFILE_CONTRACTS,
  )) {
    assert.equal(
      contract.runner,
      name === "production-dappstore" ? "local-build-plugin" : undefined,
      name,
    );
  }
  assert.equal(
    validateDappStoreDevnetBuildEnv({
      env: validDappStoreDevnetEnv({ EAS_BUILD_RUNNER: "eas-build" }),
    }).checked,
    true,
  );
});

test("existing production profiles keep their contract: no dApp Store names or Solana pin required", () => {
  for (const env of [
    validEnv(),
    validEnv({ EAS_BUILD_PROFILE: "production" }),
    validGoGoPassEnv(),
  ]) {
    assert.equal(
      validateProductionMobileBuildEnv({ env, readFile }).checked,
      true,
    );
  }
});

function validDappStoreDevnetEnv(overrides = {}) {
  return {
    EAS_BUILD_PROFILE: "dappstore-devnet",
    EAS_BUILD_PLATFORM: "android",
    EXPO_PUBLIC_APP_ENV: "staging",
    EXPO_PUBLIC_API_URL: "https://api-preview.gogocash.co",
    EXPO_PUBLIC_FRONTEND_URL: "https://app-staging.gogocash.co",
    EXPO_PUBLIC_ENABLE_SOLANA_WALLET: "1",
    EXPO_PUBLIC_SOLANA_CLUSTER: "devnet",
    EXPO_PUBLIC_ENABLE_GOGOPASS: "0",
    ...overrides,
  };
}

test("accepts the dappstore-devnet lane on api-preview with Solana on devnet", () => {
  assert.deepEqual(
    validateProductionMobileBuildEnv({ env: validDappStoreDevnetEnv() }),
    { checked: true, platform: "android", profile: "dappstore-devnet" },
  );
  assert.deepEqual(
    validateDappStoreDevnetBuildEnv({ env: validDappStoreDevnetEnv() }),
    { checked: true, platform: "android", profile: "dappstore-devnet" },
  );
});

for (const [label, overrides, expectedError] of [
  [
    "Solana off",
    { EXPO_PUBLIC_ENABLE_SOLANA_WALLET: "0" },
    /EXPO_PUBLIC_ENABLE_SOLANA_WALLET must equal "1"/,
  ],
  [
    "a mainnet cluster",
    { EXPO_PUBLIC_SOLANA_CLUSTER: "mainnet-beta" },
    /EXPO_PUBLIC_SOLANA_CLUSTER must equal "devnet"/,
  ],
  [
    "GoGoPass on",
    { EXPO_PUBLIC_ENABLE_GOGOPASS: "1" },
    /EXPO_PUBLIC_ENABLE_GOGOPASS must equal "0"/,
  ],
  [
    "the production API",
    { EXPO_PUBLIC_API_URL: "https://api.gogocash.co" },
    /EXPO_PUBLIC_API_URL must be an HTTPS URL off the production host/,
  ],
  [
    "a production API path",
    { EXPO_PUBLIC_API_URL: "https://API.gogocash.co/v1" },
    /EXPO_PUBLIC_API_URL must be an HTTPS URL off the production host/,
  ],
  [
    "a cleartext API URL",
    { EXPO_PUBLIC_API_URL: "http://api-preview.gogocash.co" },
    /EXPO_PUBLIC_API_URL must be an HTTPS URL off the production host/,
  ],
  [
    "a cleartext frontend URL",
    { EXPO_PUBLIC_FRONTEND_URL: "http://app-staging.gogocash.co" },
    /EXPO_PUBLIC_FRONTEND_URL must be an HTTPS URL off the production host/,
  ],
  [
    "a missing API URL",
    { EXPO_PUBLIC_API_URL: "" },
    /EXPO_PUBLIC_API_URL must be an HTTPS URL off the production host/,
  ],
  [
    "the production frontend",
    { EXPO_PUBLIC_FRONTEND_URL: "https://app.gogocash.co" },
    /EXPO_PUBLIC_FRONTEND_URL must be an HTTPS URL off the production host/,
  ],
  [
    "the production app env",
    { EXPO_PUBLIC_APP_ENV: "production" },
    /EXPO_PUBLIC_APP_ENV must not be production/,
  ],
  [
    "an iOS build",
    { EAS_BUILD_PLATFORM: "ios" },
    /dappstore-devnet builds android only/,
  ],
]) {
  test(`dappstore-devnet rejects ${label}`, () => {
    assert.throws(
      () =>
        validateProductionMobileBuildEnv({
          env: validDappStoreDevnetEnv(overrides),
        }),
      (error) => {
        assert.match(error.message, expectedError);
        assert.match(error.message, /No secret values were printed/);
        return true;
      },
    );
  });
}

// Every eas.json profile whose extends chain reaches `production` inherits the
// production API and identity, so it is either validated or exempt for a
// stated reason. A new production lane can no longer skip preflight silently.
const PREFLIGHT_EXEMPT = {
  "production-push-internal":
    "Android internal-distribution dogfood APK; the iOS store lane is parked (knowledge/delivery/eas-profiles.md), and adding preflight would change an existing build",
  "production-gototrack":
    "internal detector APK that sets EXPO_PUBLIC_ENABLE_GOTOTRACK=1, which the production contract forbids; it has no submit entry",
};

test("every eas.json profile extending production is validated or exempt with a reason", () => {
  const eas = JSON.parse(
    fs.readFileSync(new URL("../apps/app/eas.json", import.meta.url), "utf8"),
  );
  const chainReachesProduction = (name) => {
    const seen = new Set();
    let current = name;
    while (current && !seen.has(current)) {
      if (current === "production") return true;
      seen.add(current);
      current = eas.build[current]?.extends;
    }
    return false;
  };
  const productionExtending = Object.keys(eas.build).filter(
    chainReachesProduction,
  );
  assert.ok(productionExtending.includes("production-dappstore"));
  for (const name of productionExtending) {
    const validated = Object.hasOwn(PRODUCTION_BUILD_PROFILE_CONTRACTS, name);
    const exempt = Object.hasOwn(PREFLIGHT_EXEMPT, name);
    assert.ok(
      validated !== exempt,
      `${name} must be validated or exempt (exactly one)`,
    );
    if (exempt) assert.ok(PREFLIGHT_EXEMPT[name].length > 40);
  }
  for (const name of [
    ...Object.keys(PRODUCTION_BUILD_PROFILE_CONTRACTS),
    ...Object.keys(PREFLIGHT_EXEMPT),
  ]) {
    assert.ok(
      productionExtending.includes(name),
      `${name} is listed but no longer extends production`,
    );
  }
});
