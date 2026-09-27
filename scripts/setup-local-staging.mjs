#!/usr/bin/env node
/**
 * Configure admin, api, and customer app for local dev against staging data.
 *
 * Modes (auto-selected):
 *   remote-api  — admin + app call https://api-preview.gogocash.co (default; no GCP needed)
 *   full-local  — all three use http://localhost:8080; api/.env filled from GCP Secret Manager
 *
 * Usage:
 *   node scripts/setup-local-staging.mjs
 *   node scripts/setup-local-staging.mjs --mode=remote-api
 *   node scripts/setup-local-staging.mjs --mode=full-local   # requires gcloud + gogocash-staging access
 */
import { execSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");

// api-staging.gogocash.co has no bound Railway service (edge 404 since
// 2026-09-07); the staging lane's API is the preview service.
const STAGING_API = "https://api-preview.gogocash.co";
const LOCAL_API = "http://localhost:8080";
const STAGING_PROJECT = "gogocash-staging";

/** Required for full-local API boot + auth against staging DB. */
const REQUIRED_SECRETS = {
  MONGO_URI: "gogocash-staging-mongo-uri",
  JWT_SECRET: "gogocash-staging-jwt-secret",
  JWT_ADMIN_SECRET: "gogocash-staging-jwt-admin-secret",
  FIREBASE_PROJECT_ID: "gogocash-staging-firebase-project-id",
  INVOLVE_SECRET: "gogocash-staging-involve-secret",
};

/** Optional — fetched when present; API degrades gracefully when absent. */
const OPTIONAL_SECRETS = {
  POSTHOG_KEY: "gogocash-staging-posthog-key",
  TELEGRAM_BOT_TOKEN: "gogocash-staging-telegram-bot-token",
  CROSSMINT_AUTH_BASE: "gogocash-staging-crossmint-auth-base",
  CROSSMINT_PROJECT_ID: "gogocash-staging-crossmint-project-id",
  CROSSMINT_SECRET: "gogocash-staging-crossmint-secret",
  RESEND_API_KEY: "gogocash-staging-resend-api-key",
};

function gcloudBin() {
  const candidates = [
    process.env.GCLOUD_BIN,
    "gcloud",
    "/opt/homebrew/bin/gcloud",
    "/opt/homebrew/share/google-cloud-sdk/bin/gcloud",
  ].filter(Boolean);
  for (const bin of candidates) {
    if (spawnSync(bin, ["--version"], { stdio: "ignore" }).status === 0) {
      return bin;
    }
  }
  return null;
}

function parseModeArg() {
  const arg = process.argv.find((a) => a.startsWith("--mode="));
  return arg?.split("=")[1];
}

function hasGcloud() {
  return gcloudBin() != null;
}

function fetchSecret(name) {
  const bin = gcloudBin();
  if (!bin) return null;
  try {
    return execSync(
      `"${bin}" secrets versions access latest --secret=${name} --project=${STAGING_PROJECT}`,
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], shell: true },
    ).trim();
  } catch {
    return null;
  }
}

function loadSecretsFile() {
  const file = join(root, "apps/api/.env.staging-secrets");
  if (!existsSync(file)) return null;
  const out = {};
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (value) out[key] = value;
  }
  return out;
}

function fetchRequiredSecrets() {
  const fromFile = loadSecretsFile();
  const updates = {};
  const missing = [];

  for (const [envKey, secretName] of Object.entries(REQUIRED_SECRETS)) {
    const fromGcp = fetchSecret(secretName);
    const fromLocal = fromFile?.[envKey];
    const value = fromGcp || fromLocal;
    if (!value) {
      missing.push(secretName);
      continue;
    }
    updates[envKey] = value;
    if (envKey === "INVOLVE_SECRET") {
      updates.INVOVLE_SECRET = value;
    }
  }

  for (const [envKey, secretName] of Object.entries(OPTIONAL_SECRETS)) {
    const value = fetchSecret(secretName) || fromFile?.[envKey];
    if (value) updates[envKey] = value;
  }

  return { updates, missing };
}

function upsertEnvLines(content, updates) {
  let out = content;
  for (const [key, value] of Object.entries(updates)) {
    const re = new RegExp(`^${key}=.*$`, "m");
    const line = `${key}=${value}`;
    if (re.test(out)) {
      out = out.replace(re, line);
    } else {
      out += `\n${line}`;
    }
  }
  return out;
}

function writeAdminEnv(apiUrl) {
  const target = join(root, "apps/admin/.env.local");
  const example = join(root, "apps/admin/.env.example");
  let content = existsSync(target)
    ? readFileSync(target, "utf8")
    : readFileSync(example, "utf8");

  if (!/^NEXTAUTH_SECRET=.{20,}/m.test(content)) {
    content = content.replace(
      /^NEXTAUTH_SECRET=.*$/m,
      `NEXTAUTH_SECRET=${randomBytes(32).toString("base64url")}`,
    );
  }

  content = upsertEnvLines(content, {
    NEXT_PUBLIC_API_URL: apiUrl,
    NEXTAUTH_URL: "http://localhost:3000",
    NEXT_PUBLIC_APP_URL: "http://localhost:8081",
    NODE_ENV: "development",
  });

  writeFileSync(target, content.endsWith("\n") ? content : `${content}\n`, "utf8");
  console.log(`  admin  → apps/admin/.env.local (NEXT_PUBLIC_API_URL=${apiUrl})`);
}

function writeAppEnv(apiUrl) {
  const target = join(root, "apps/app/.env");
  const example = join(root, "apps/app/.env.example");
  let content = existsSync(target)
    ? readFileSync(target, "utf8")
    : readFileSync(example, "utf8");

  content = upsertEnvLines(content, {
    EXPO_PUBLIC_API_URL: apiUrl,
    EXPO_PUBLIC_APP_ENV: "staging",
    EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
    EXPO_PUBLIC_FRONTEND_URL: "http://localhost:8081",
  });

  writeFileSync(target, content.endsWith("\n") ? content : `${content}\n`, "utf8");
  console.log(`  app    → apps/app/.env (EXPO_PUBLIC_ACCOUNT_DATA_SOURCE=backend)`);
  console.log(
    "         ⚠ Add EXPO_PUBLIC_FIREBASE_* from Firebase console (project: gogocash-staging) for phone login.",
  );
}

function writeApiEnv(mode) {
  const target = join(root, "apps/api/.env");
  const example = join(root, "apps/api/.env.example");
  if (!existsSync(target)) {
    copyFileSync(example, target);
  }
  let content = readFileSync(target, "utf8");

  const updates = {
    PORT: "8080",
    WEB_APP_URL: "http://localhost:8081",
    API_BASE_URL: LOCAL_API,
    ADMIN_APP_URL: "http://localhost:3000",
    POSTHOG_ENABLED: "false",
  };

  if (mode === "full-local") {
    const { updates: secretUpdates, missing } = fetchRequiredSecrets();
    Object.assign(updates, secretUpdates);
    if (missing.length > 0) {
      console.error(
        `\nCould not fetch required secrets: ${missing.join(", ")}\n\n` +
          `Your Google account needs Secret Manager access on project \`${STAGING_PROJECT}\`\n` +
          `(role: roles/secretmanager.secretAccessor), OR paste values into:\n` +
          `  apps/api/.env.staging-secrets  (copy from .env.staging-secrets.example)\n\n` +
          `Then re-run: node scripts/setup-local-staging.mjs --mode=full-local\n`,
      );
      process.exit(1);
    }
    const source = loadSecretsFile() ? "GCP + .env.staging-secrets" : "GCP Secret Manager";
    console.log(`  api    → apps/api/.env (staging secrets via ${source})`);
  } else {
    console.log(
      `  api    → apps/api/.env unchanged (local Mongo). Frontends use ${STAGING_API} for staging data.`,
    );
    return;
  }

  content = upsertEnvLines(content, updates);
  writeFileSync(target, content.endsWith("\n") ? content : `${content}\n`, "utf8");
}

function resolveMode(requested) {
  if (requested === "remote-api" || requested === "full-local") return requested;
  if (loadSecretsFile()) return "full-local";
  if (hasGcloud()) {
    const probe = fetchSecret(REQUIRED_SECRETS.MONGO_URI);
    if (probe) return "full-local";
  }
  return "remote-api";
}

const requested = parseModeArg();
const mode = resolveMode(requested);
const apiUrl = mode === "full-local" ? LOCAL_API : STAGING_API;

console.log(`\nGoGoCash local staging setup — mode: ${mode}`);
console.log(`API target for admin + customer app: ${apiUrl}\n`);

writeApiEnv(mode);
writeAdminEnv(apiUrl);
writeAppEnv(apiUrl);

console.log(`
Next steps:
  1. npm install                          # repo root (once)
  2. node scripts/dev-local-staging.mjs   # starts api :8080, admin :3000, app :8081
  3. Open http://localhost:3000         # admin (real staging login — not mock 1234)
  4. Open http://localhost:8081           # customer app (live offers/search)

For full-local mode (local API + staging DB):
  brew install --cask google-cloud-sdk
  gcloud auth login && gcloud config set project ${STAGING_PROJECT}
  node scripts/setup-local-staging.mjs --mode=full-local
`);
