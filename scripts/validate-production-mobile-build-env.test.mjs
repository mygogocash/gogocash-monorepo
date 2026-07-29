import assert from "node:assert/strict";
import test from "node:test";

import { validateProductionMobileBuildEnv } from "./validate-production-mobile-build-env.mjs";

const validGoogleServices = {
  project_info: { project_id: "gogocash-production" },
  client: [
    {
      client_info: {
        mobilesdk_app_id: "1:123:android:production",
        android_client_info: { package_name: "co.gogocash.app" },
      },
      api_key: [{ current_key: "firebase-public-api-key" }],
      oauth_client: [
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
    EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
    EXPO_PUBLIC_API_URL: "https://api.gogocash.co",
    EXPO_PUBLIC_APP_ENV: "production",
    EXPO_PUBLIC_EAS_PROJECT_ID: "0039c25f-f88e-491d-8da9-85b8d6e66558",
    EXPO_PUBLIC_ENABLE_GOGOPASS: "0",
    EXPO_PUBLIC_ENABLE_GOTOTRACK: "0",
    EXPO_PUBLIC_FIREBASE_API_KEY: "firebase-public-api-key",
    EXPO_PUBLIC_FIREBASE_APP_ID: "1:123:android:production",
    EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: "gogocash-production.firebaseapp.com",
    EXPO_PUBLIC_FIREBASE_PROJECT_ID: "gogocash-production",
    EXPO_PUBLIC_FRONTEND_URL: "https://app.gogocash.co",
    EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID:
      "production-web.apps.googleusercontent.com",
    EXPO_PUBLIC_POSTHOG_HOST: "https://us.i.posthog.com",
    EXPO_PUBLIC_POSTHOG_KEY: "phc_public_project_key",
    EXPO_PUBLIC_SENTRY_DSN: "https://public-key@o1.ingest.sentry.io/123",
    GOOGLE_SERVICES_JSON: "/secrets/google-services.json",
    SENTRY_AUTH_TOKEN: "test-auth-token",
    SENTRY_DISABLE_AUTO_UPLOAD: "false",
    SENTRY_ORG: "gogocash-test",
    SENTRY_PROJECT: "mobile-test",
    ...overrides,
  };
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

test("accepts a complete production-closed environment without exposing values", () => {
  const result = validateProductionMobileBuildEnv({
    env: validEnv(),
    readFile,
  });

  assert.deepEqual(result, {
    checked: true,
    profile: "production-closed",
  });
});

test("fails closed when production secrets or pins are missing", () => {
  assert.throws(
    () =>
      validateProductionMobileBuildEnv({
        env: validEnv({
          EXPO_PUBLIC_ENABLE_GOGOPASS: "1",
          EXPO_PUBLIC_SENTRY_DSN: "",
        }),
        readFile,
      }),
    (error) => {
      assert.match(error.message, /EXPO_PUBLIC_SENTRY_DSN is required/);
      assert.match(
        error.message,
        /EXPO_PUBLIC_ENABLE_GOGOPASS must equal the production release contract/,
      );
      assert.doesNotMatch(error.message, /firebase-public-api-key/);
      return true;
    },
  );
});

test("requires source-map credentials when automatic Sentry upload is enabled", () => {
  assert.throws(
    () =>
      validateProductionMobileBuildEnv({
        env: validEnv({
          SENTRY_AUTH_TOKEN: "",
          SENTRY_ORG: "",
          SENTRY_PROJECT: "",
        }),
        readFile,
      }),
    (error) => {
      assert.match(error.message, /SENTRY_AUTH_TOKEN is required/);
      assert.match(error.message, /SENTRY_ORG is required/);
      assert.match(error.message, /SENTRY_PROJECT is required/);
      assert.doesNotMatch(error.message, /test-auth-token/);
      return true;
    },
  );
});

test("fails closed when native and public Firebase identities drift", () => {
  assert.throws(
    () =>
      validateProductionMobileBuildEnv({
        env: validEnv({
          EXPO_PUBLIC_FIREBASE_PROJECT_ID: "wrong-project",
          EXPO_PUBLIC_FIREBASE_APP_ID: "wrong-app",
          EXPO_PUBLIC_FIREBASE_API_KEY: "wrong-key",
          EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID:
            "wrong-web.apps.googleusercontent.com",
        }),
        readFile,
      }),
    (error) => {
      assert.match(error.message, /project_id must match/);
      assert.match(error.message, /mobilesdk_app_id must match/);
      assert.match(error.message, /API key must match/);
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
