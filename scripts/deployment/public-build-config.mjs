import { createHash } from "node:crypto";
import { appendFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  failClosedMain,
  requiredEnv,
  safeScalar,
} from "./common.mjs";

const EAS_PROJECT_ID = "0039c25f-f88e-491d-8da9-85b8d6e66558";

const ENVIRONMENT_DEFAULTS = {
  preview: {
    EXPO_PUBLIC_API_URL: "https://api-preview.gogocash.co",
    EXPO_PUBLIC_APP_ENV: "staging",
    EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
    EXPO_PUBLIC_FRONTEND_URL: "https://preview.gogocash.co",
  },
  production: {
    EXPO_PUBLIC_API_URL: "https://api.gogocash.co",
    EXPO_PUBLIC_APP_ENV: "production",
    EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
    EXPO_PUBLIC_FRONTEND_URL: "https://app.gogocash.co",
  },
};

const REQUIRED_KEYS = [
  "EXPO_PUBLIC_LIFF_ID",
  "EXPO_PUBLIC_FIREBASE_API_KEY",
  "EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN",
  "EXPO_PUBLIC_FIREBASE_PROJECT_ID",
  "EXPO_PUBLIC_FIREBASE_APP_ID",
  "EXPO_PUBLIC_POSTHOG_KEY",
];

const OPTIONAL_KEYS = [
  "EXPO_PUBLIC_GA4_MEASUREMENT_ID",
  "EXPO_PUBLIC_SENTRY_DSN",
  "EXPO_PUBLIC_TELEGRAM_BOT_USERNAME",
  "EXPO_PUBLIC_TELEGRAM_BOT_ID",
  "EXPO_PUBLIC_LIFF_PROOF_ID",
];

const ALLOWED_KEYS = new Set([...REQUIRED_KEYS, ...OPTIONAL_KEYS]);

const LIFF_ID_SHAPE = /^[0-9]{6,12}-[A-Za-z0-9_-]{4,64}$/;

function scalar(value, key) {
  // `@` is required by standard Sentry DSNs. Newlines and shell metacharacters
  // remain excluded before these values are appended to GITHUB_ENV.
  return safeScalar(value, key, /^[A-Za-z0-9._:@+/-]{1,512}$/);
}

function optionalScalar(value, key) {
  if (value === undefined || value === null || value === "") return "";
  return scalar(value, key);
}

function requireHostedSentryDsn(value) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("EXPO_PUBLIC_SENTRY_DSN must be a valid hosted Sentry DSN.");
  }
  const trustedHost =
    parsed.hostname === "sentry.io" || parsed.hostname.endsWith(".sentry.io");
  if (
    parsed.protocol !== "https:" ||
    !trustedHost ||
    !parsed.username ||
    parsed.password ||
    parsed.hash
  ) {
    throw new Error("EXPO_PUBLIC_SENTRY_DSN must be a valid hosted Sentry DSN.");
  }
}

function parseObject(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("PUBLIC_BUILD_CONFIG_JSON is not valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("PUBLIC_BUILD_CONFIG_JSON must be a JSON object.");
  }
  return parsed;
}

export function validatePublicBuildConfig(environment, rawConfig) {
  const defaults = ENVIRONMENT_DEFAULTS[environment];
  if (!defaults) {
    throw new Error("release environment must be preview or production.");
  }

  const input =
    typeof rawConfig === "string" ? parseObject(rawConfig) : rawConfig;
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("public build config must be an object.");
  }

  const unknown = Object.keys(input).filter((key) => !ALLOWED_KEYS.has(key));
  if (unknown.length > 0) {
    throw new Error(
      `public build config contains unsupported keys: ${unknown.sort().join(", ")}`,
    );
  }

  const config = { ...defaults };
  for (const key of REQUIRED_KEYS) {
    config[key] = scalar(input[key], key);
  }
  for (const key of OPTIONAL_KEYS) {
    config[key] = optionalScalar(input[key], key);
  }

  if (!LIFF_ID_SHAPE.test(config.EXPO_PUBLIC_LIFF_ID)) {
    throw new Error("EXPO_PUBLIC_LIFF_ID has an invalid LIFF id shape.");
  }
  if (
    config.EXPO_PUBLIC_LIFF_PROOF_ID &&
    !LIFF_ID_SHAPE.test(config.EXPO_PUBLIC_LIFF_PROOF_ID)
  ) {
    throw new Error("EXPO_PUBLIC_LIFF_PROOF_ID has an invalid LIFF id shape.");
  }
  if (
    !/^[A-Za-z0-9.-]+\.firebaseapp\.com$/.test(
      config.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN,
    )
  ) {
    throw new Error(
      "EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN must be a firebaseapp.com hostname.",
    );
  }
  if (!/^phc_[A-Za-z0-9_-]{8,}$/.test(config.EXPO_PUBLIC_POSTHOG_KEY)) {
    throw new Error("EXPO_PUBLIC_POSTHOG_KEY has an invalid project key shape.");
  }
  if (
    Boolean(config.EXPO_PUBLIC_TELEGRAM_BOT_USERNAME) !==
    Boolean(config.EXPO_PUBLIC_TELEGRAM_BOT_ID)
  ) {
    throw new Error(
      "Telegram public bot username and id must be provided together.",
    );
  }
  if (config.EXPO_PUBLIC_SENTRY_DSN) {
    requireHostedSentryDsn(config.EXPO_PUBLIC_SENTRY_DSN);
  }

  config.EXPO_PUBLIC_POSTHOG_HOST = "https://us.i.posthog.com";
  config.EXPO_PUBLIC_EAS_PROJECT_ID = EAS_PROJECT_ID;

  const canonical = JSON.stringify(
    Object.fromEntries(
      Object.entries(config).sort(([left], [right]) =>
        left.localeCompare(right),
      ),
    ),
  );

  return {
    environment,
    config,
    fingerprint: `sha256:${createHash("sha256").update(canonical).digest("hex")}`,
  };
}

function main() {
  const receipt = validatePublicBuildConfig(
    requiredEnv("RELEASE_ENVIRONMENT"),
    requiredEnv("PUBLIC_BUILD_CONFIG_JSON", { trim: false }),
  );

  const githubEnv = requiredEnv("GITHUB_ENV");
  for (const [key, value] of Object.entries(receipt.config)) {
    appendFileSync(githubEnv, `${key}=${value}\n`, { encoding: "utf8" });
  }

  if (process.env.PUBLIC_BUILD_CONFIG_RECEIPT_PATH) {
    writeFileSync(
      requiredEnv("PUBLIC_BUILD_CONFIG_RECEIPT_PATH"),
      `${JSON.stringify(
        {
          schema_version: 1,
          environment: receipt.environment,
          fingerprint: receipt.fingerprint,
          configured_keys: Object.keys(receipt.config).sort(),
        },
        null,
        2,
      )}\n`,
      { encoding: "utf8", mode: 0o600 },
    );
  }

  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      requiredEnv("GITHUB_STEP_SUMMARY"),
      [
        `### Public web build config: ${receipt.environment}`,
        "",
        `- Validated fingerprint: \`${receipt.fingerprint}\``,
        "- Values: environment-scoped and intentionally omitted from the receipt",
        "",
      ].join("\n"),
      { encoding: "utf8" },
    );
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  failClosedMain(main);
}
