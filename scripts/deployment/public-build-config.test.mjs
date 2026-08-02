import assert from "node:assert/strict";
import test from "node:test";

import { validatePublicBuildConfig } from "./public-build-config.mjs";

const BASE = {
  EXPO_PUBLIC_LIFF_ID: "2008237916-KY5oR5mW",
  EXPO_PUBLIC_FIREBASE_API_KEY: "public-web-api-key",
  EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: "gogocash-preview.firebaseapp.com",
  EXPO_PUBLIC_FIREBASE_PROJECT_ID: "gogocash-preview",
  EXPO_PUBLIC_FIREBASE_APP_ID: "1:123456:web:abcdef",
  EXPO_PUBLIC_POSTHOG_KEY: "phc_publicprojectkey",
  EXPO_PUBLIC_GA4_MEASUREMENT_ID: "",
  EXPO_PUBLIC_SENTRY_DSN: "",
  EXPO_PUBLIC_TELEGRAM_BOT_USERNAME: "",
  EXPO_PUBLIC_TELEGRAM_BOT_ID: "",
};

test("preview config derives the guarded host pair and emits only a fingerprint receipt", () => {
  const result = validatePublicBuildConfig("preview", BASE);

  assert.equal(
    result.config.EXPO_PUBLIC_API_URL,
    "https://api-preview.gogocash.co",
  );
  assert.equal(result.config.EXPO_PUBLIC_APP_ENV, "staging");
  assert.equal(result.config.EXPO_PUBLIC_ACCOUNT_DATA_SOURCE, "backend");
  assert.equal(
    result.config.EXPO_PUBLIC_FRONTEND_URL,
    "https://preview.gogocash.co",
  );
  assert.equal(
    result.config.EXPO_PUBLIC_EAS_PROJECT_ID,
    "0039c25f-f88e-491d-8da9-85b8d6e66558",
  );
  assert.match(result.fingerprint, /^sha256:[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(result.fingerprint), /public-web-api-key/);
});

test("production config cannot inherit a preview public host", () => {
  const result = validatePublicBuildConfig("production", {
    ...BASE,
    EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: "gogocash.firebaseapp.com",
  });

  assert.equal(result.config.EXPO_PUBLIC_API_URL, "https://api.gogocash.co");
  assert.equal(result.config.EXPO_PUBLIC_APP_ENV, "production");
  assert.equal(
    result.config.EXPO_PUBLIC_FRONTEND_URL,
    "https://app.gogocash.co",
  );
});

test("fails closed on missing auth/analytics config and unsupported secret-shaped input", () => {
  assert.throws(
    () =>
      validatePublicBuildConfig("production", {
        ...BASE,
        EXPO_PUBLIC_POSTHOG_KEY: "",
      }),
    /EXPO_PUBLIC_POSTHOG_KEY/,
  );
  assert.throws(
    () =>
      validatePublicBuildConfig("preview", {
        ...BASE,
        FIREBASE_PRIVATE_KEY: "must-never-enter-a-public-build",
      }),
    /unsupported keys: FIREBASE_PRIVATE_KEY/,
  );
});

test("Telegram public config is all-or-nothing and newline-safe", () => {
  assert.throws(
    () =>
      validatePublicBuildConfig("preview", {
        ...BASE,
        EXPO_PUBLIC_TELEGRAM_BOT_USERNAME: "gogocash_bot",
      }),
    /must be provided together/,
  );
  assert.throws(
    () =>
      validatePublicBuildConfig("preview", {
        ...BASE,
        EXPO_PUBLIC_FIREBASE_API_KEY: "value\nGITHUB_TOKEN=oops",
      }),
    /missing or unsafe/,
  );
});

test("accepts a standard HTTPS Sentry DSN without exposing it in the receipt", () => {
  const result = validatePublicBuildConfig("production", {
    ...BASE,
    EXPO_PUBLIC_SENTRY_DSN:
      "https://0123456789abcdef@o123456.ingest.us.sentry.io/7654321",
  });

  assert.match(result.config.EXPO_PUBLIC_SENTRY_DSN, /^https:\/\//);
  assert.doesNotMatch(result.fingerprint, /sentry|0123456789abcdef/i);

  assert.throws(
    () =>
      validatePublicBuildConfig("production", {
        ...BASE,
        EXPO_PUBLIC_SENTRY_DSN:
          "https://0123456789abcdef@attacker.example/7654321",
      }),
    /hosted Sentry DSN/,
  );
});
