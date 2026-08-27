import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { validateProductionMobileBuildEnv as validateProductionMobileBuildEnvRaw } from "./validate-production-mobile-build-env.mjs";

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
    SENTRY_DISABLE_AUTO_UPLOAD: "true",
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

test("enforces the founder no-Sentry policy", () => {
  assert.throws(
    () =>
      validateProductionMobileBuildEnv({
        env: validEnv({
          EXPO_PUBLIC_SENTRY_DSN: "https://public-key@o1.ingest.sentry.io/123",
          SENTRY_DISABLE_AUTO_UPLOAD: "false",
        }),
        readFile,
      }),
    (error) => {
      assert.match(error.message, /EXPO_PUBLIC_SENTRY_DSN must remain unset/);
      assert.match(error.message, /SENTRY_DISABLE_AUTO_UPLOAD must equal true/);
      assert.doesNotMatch(error.message, /public-key/);
      return true;
    },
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
