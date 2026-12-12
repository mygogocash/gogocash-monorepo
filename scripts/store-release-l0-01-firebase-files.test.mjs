import assert from "node:assert/strict";
import test from "node:test";
import { sha256Hex } from "./lib/sha256-hex.mjs";

import {
  EXPECTED_PRODUCTION_FIREBASE_PROJECT_ID,
  FORBIDDEN_STAGING_FIREBASE_PROJECT_ID,
  buildEasUploadCommands,
  inspectAndroidGoogleServices,
  inspectIosGoogleServiceInfo,
  validateProductionFirebaseNativeFiles,
} from "./store-release-l0-01-firebase-files.mjs";

const ANDROID_API_KEY = "android-native-api-key";
const IOS_API_KEY = "ios-native-api-key";
const ANDROID_APP_SIGNING_CERT_SHA1 = "00112233445566778899AABBCCDDEEFF00112233";

function androidDoc(overrides = {}) {
  return {
    project_info: {
      project_id: EXPECTED_PRODUCTION_FIREBASE_PROJECT_ID,
      project_number: "751800000000",
      ...overrides.project_info,
    },
    client: [
      {
        client_info: {
          mobilesdk_app_id: "1:751800000000:android:abc123",
          android_client_info: { package_name: "co.gogocash.app" },
        },
        api_key: [{ current_key: ANDROID_API_KEY }],
        oauth_client: [
          {
            client_id: "347313000000-android.apps.googleusercontent.com",
            client_type: 1,
            android_info: {
              package_name: "co.gogocash.app",
              certificate_hash: ANDROID_APP_SIGNING_CERT_SHA1,
            },
          },
          {
            client_id: "347313000000-web.apps.googleusercontent.com",
            client_type: 3,
          },
        ],
        ...overrides.client0,
      },
    ],
  };
}

function iosPlist(overrides = {}) {
  const fields = {
    PROJECT_ID: EXPECTED_PRODUCTION_FIREBASE_PROJECT_ID,
    GCM_SENDER_ID: "751800000000",
    BUNDLE_ID: "co.gogocash.app",
    API_KEY: IOS_API_KEY,
    CLIENT_ID: "347313000000-ios.apps.googleusercontent.com",
    GOOGLE_APP_ID: "1:751800000000:ios:def456",
    ...overrides,
  };
  return Object.entries(fields)
    .map(
      ([key, value]) =>
        `<key>${key}</key>\n\t<string>${value}</string>`,
    )
    .join("\n");
}

test("L0-01 firebase files > given production Android JSON > then fingerprints API key without returning it", () => {
  const inspected = inspectAndroidGoogleServices(androidDoc());
  assert.equal(inspected.projectId, EXPECTED_PRODUCTION_FIREBASE_PROJECT_ID);
  assert.equal(inspected.packageName, "co.gogocash.app");
  assert.equal(
    inspected.apiKeyFingerprintSha256,
    sha256Hex(ANDROID_API_KEY),
  );
  assert.equal(inspected.webOAuthClientId, "347313000000-web.apps.googleusercontent.com");
  assert.deepEqual(inspected.androidOAuthCertificateSha1s, [
    ANDROID_APP_SIGNING_CERT_SHA1,
  ]);
  assert.equal(typeof inspected.apiKey, "undefined");
  assert.doesNotMatch(JSON.stringify(inspected), /android-native-api-key/);
});

test("L0-01 firebase files > given production iOS plist > then fingerprints API key without returning it", () => {
  const inspected = inspectIosGoogleServiceInfo(iosPlist());
  assert.equal(inspected.projectId, EXPECTED_PRODUCTION_FIREBASE_PROJECT_ID);
  assert.equal(inspected.bundleId, "co.gogocash.app");
  assert.equal(
    inspected.apiKeyFingerprintSha256,
    sha256Hex(IOS_API_KEY),
  );
  assert.equal(
    inspected.iosOAuthClientId,
    "347313000000-ios.apps.googleusercontent.com",
  );
  assert.equal(typeof inspected.apiKey, "undefined");
  assert.doesNotMatch(JSON.stringify(inspected), /ios-native-api-key/);
});

test("L0-01 firebase files > given staging project id > then fails closed", () => {
  const result = validateProductionFirebaseNativeFiles({
    androidJson: androidDoc({
      project_info: { project_id: FORBIDDEN_STAGING_FIREBASE_PROJECT_ID },
    }),
    iosPlistText: iosPlist({
      PROJECT_ID: FORBIDDEN_STAGING_FIREBASE_PROJECT_ID,
    }),
  });
  assert.equal(result.ok, false);
  assert.match(result.errors.join("\n"), /staging|gogocash-staging|must equal/i);
});

test("L0-01 firebase files > given production pair > then ok and prints eas upload commands", () => {
  const result = validateProductionFirebaseNativeFiles({
    androidJson: androidDoc(),
    androidAppSigningSha1: ANDROID_APP_SIGNING_CERT_SHA1,
    iosPlistText: iosPlist(),
    androidPath: "./google-services.prod.json",
    iosPath: "./GoogleService-Info.prod.plist",
  });
  assert.equal(result.ok, true);
  assert.equal(result.errors.length, 0);
  assert.equal(
    result.android.apiKeyFingerprintSha256,
    sha256Hex(ANDROID_API_KEY),
  );
  assert.equal(
    result.ios.apiKeyFingerprintSha256,
    sha256Hex(IOS_API_KEY),
  );
  const commands = buildEasUploadCommands({
    androidPath: "./google-services.prod.json",
    iosPath: "./GoogleService-Info.prod.plist",
    androidFingerprint: result.android.apiKeyFingerprintSha256,
    androidAppSigningSha1: ANDROID_APP_SIGNING_CERT_SHA1,
    iosFingerprint: result.ios.apiKeyFingerprintSha256,
    iosGoogleClientId: result.ios.iosOAuthClientId,
  });
  assert.match(commands, /GOOGLE_SERVICES_JSON/);
  assert.match(commands, /GOOGLE_SERVICE_INFO_PLIST/);
  assert.match(commands, /ANDROID_FIREBASE_API_FINGERPRINT_SHA256/);
  assert.match(commands, /ANDROID_APP_SIGNING_CERT_SHA1/);
  assert.match(commands, /IOS_FIREBASE_API_FINGERPRINT_SHA256/);
  assert.match(commands, /EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID/);
  assert.ok(
    commands.includes(
      `--name EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID --value ${result.ios.iosOAuthClientId} `,
    ),
    "the iOS client id command carries the supplied client id",
  );
  assert.doesNotMatch(commands, /android-native-api-key|ios-native-api-key/);
});

test("L0-01 firebase files > given no Android OAuth client for the reviewed signing SHA-1 > then fails", () => {
  const result = validateProductionFirebaseNativeFiles({
    androidJson: androidDoc({
      client0: {
        oauth_client: androidDoc().client[0].oauth_client.filter(
          (entry) => entry.client_type !== 1,
        ),
      },
    }),
    androidAppSigningSha1: ANDROID_APP_SIGNING_CERT_SHA1,
    iosPlistText: iosPlist(),
  });

  assert.equal(result.ok, false);
  assert.match(result.errors.join("\n"), /Android OAuth client.*app-signing SHA-1/i);
});

test("L0-01 firebase files > given wrong Android package > then fails", () => {
  const result = validateProductionFirebaseNativeFiles({
    androidJson: androidDoc({
      client0: {
        client_info: {
          mobilesdk_app_id: "1:751800000000:android:abc123",
          android_client_info: { package_name: "co.gogocash.wrong" },
        },
      },
    }),
    iosPlistText: iosPlist(),
  });
  assert.equal(result.ok, false);
  assert.match(result.errors.join("\n"), /co\.gogocash\.app/);
});
