/**
 * Configuration, routing, and explicit environment-variable forwarding rules
 * for the Cloudflare Containers GoGoCash API harness.
 *
 * Security posture:
 * - Only explicitly allowlisted runtime keys are passed into `ctx.container.start({ env })`.
 *   Worker bindings (Durable Object namespaces) and harness control variables
 *   are never forwarded into the NestJS container.
 * - Missing core database or JWT secrets fail closed with a structured error
 *   before attempting to boot the container.
 */

export const API_CONTAINER_PORT = 8080;
export const API_HEALTH_PATH = "/health";
export const CONTAINER_STATUS_PATH = "/__container/status";
export const CONTAINER_COMMIT_HEADER = "x-gogocash-container-worker-commit";
export const LOCATION_HINT = "apac-se";

export const DEFAULT_INSTANCE_NAME = "primary";
const DEFAULT_POOL_SIZE = 1;
export const MAX_POOL_SIZE = 2;

const DEFAULT_INACTIVITY_TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes
export const MIN_INACTIVITY_TIMEOUT_MS = 60 * 1000; // 1 minute
export const MAX_INACTIVITY_TIMEOUT_MS = 60 * 60 * 1000; // 60 minutes

const DEFAULT_READY_TIMEOUT_MS = 45_000;
const MIN_READY_TIMEOUT_MS = 5_000;
const MAX_READY_TIMEOUT_MS = 120_000;

const WORKER_COMMIT_PATTERN = /^[0-9a-fA-F._-]{7,64}$/;
const FULL_GIT_REVISION_PATTERN = /^[0-9a-f]{40}$/i;

/**
 * Explicit allowlist of runtime environment variables forwarded from the Worker
 * env/secrets to the NestJS API container. Keep in sync with `apps/api` config.
 */
export const CONTAINER_FORWARDED_ENV_KEYS = Object.freeze([
  // Core runtime & database
  "DATA_STORE",
  "POSTGRES_URL",
  "POSTGRES_PRODUCTION_ENABLED",
  "POSTGRES_POOL_SIZE",
  "POSTGRES_STATEMENT_TIMEOUT_MS",
  "MONGO_URI",
  "APP_ENV",
  "RELEASE_COMMIT_SHA",
  "CLOUDFLARE_DEPLOYMENT_ENVIRONMENT",
  "CLOUDFLARE_GIT_COMMIT_SHA",
  // Public origins & CORS
  "API_BASE_URL",
  "ADMIN_APP_URL",
  "CUSTOMER_FRONTEND_URL",
  "WEB_APP_URL",
  "CORS_EXTRA_ORIGINS",
  // Auth, JWT, Cloudflare Access & Admin MCP
  "JWT_SECRET",
  "JWT_ADMIN_SECRET",
  "ADMIN_FORWARDER_SECRET",
  "ADMIN_REFRESH_REUSE_DETECTION_ENABLED",
  "ADMIN_MCP_ACCESS_AUDIENCE",
  "ADMIN_MCP_ACCESS_ISSUER",
  "ADMIN_MCP_ACCESS_JWKS_URL",
  "ADMIN_MCP_SESSION_ENABLED",
  "ADMIN_MCP_SESSION_GENERATION",
  "CF_ACCESS_AUD",
  "CF_ACCESS_TEAM_DOMAIN",
  "CF_EDGE_HEADER",
  "CF_EDGE_SECRET",
  "FIREBASE_PROJECT_ID",
  "FIREBASE_SERVICE_ACCOUNT_JSON",
  "LINE_CHANNEL_ID",
  "LINE_CHANNEL_SECRET",
  "LINE_NATIVE_CHANNEL_ID",
  "SIWE_EXPECTED_DOMAIN",
  "MINIPAY_ENABLED",
  "PLAY_INTEGRITY_MODE",
  // Media & Cloudflare purge / R2
  "MEDIA_MAX_UPLOAD_BYTES",
  "MEDIA_UPLOAD_SIGNING_SECRET",
  "R2_ACCOUNT_ID",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
  "R2_BUCKET",
  "R2_ENDPOINT",
  "R2_PUBLIC_BASE_URL",
  "CF_PURGE_API_TOKEN",
  "CF_PURGE_ZONE_ID",
  // Affiliate networks & partners
  "INVOLVE_SECRET",
  "INVOLVE_POSTBACK_SECRET",
  "INVOLVE_TRACKING_HOSTS",
  "INVOLVE_XTRA_MARKETS",
  "ACCESSTRADE_API_BASE",
  "ACCESSTRADE_SITE_ID",
  "ACCESSTRADE_USERNAME",
  "ACCESSTRADE_PASSWORD",
  "ACCESSTRADE_POSTBACK_SECRET",
  "ENABLE_ACCESSTRADE_CONVERSION_INGESTION",
  "OPTIMISE_API_BASE",
  "OPTIMISE_AGENCY_ID",
  "OPTIMISE_CONTACT_ID",
  "OPTIMISE_API_KEY",
  "OPTIMISE_POSTBACK_SECRET",
  "ENABLE_OPTIMISE_CONVERSION_INGESTION",
  "PARTNER_REVERSAL_LINE_ENABLED",
  "PARTNER_SIGNING_KEK",
  // Payments, subscriptions, wallets, mail
  "CHAIN_ID_WITHDRAW_CELO",
  "MAIL_FROM",
  "RESEND_API_KEY",
  "REVENUECAT_ENTITLEMENT_ID",
  "REVENUECAT_GOGOPASS_PRODUCT_IDS",
  "REVENUECAT_SECRET_API_KEY",
  "REVENUECAT_WEBHOOK_SECRET",
  "STRIPE_BILLING_ENABLED",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "WITHDRAWALS_ENABLED",
  "WITHDRAWAL_SETTLEMENTS_ENABLED",
  "PRODUCTION_CLOSED_TEST_MODE",
  "WITHDRAWAL_REQUESTS_ENABLED",
  "WITHDRAWAL_REQUESTS_ENABLED_PH",
  "WITHDRAWAL_REQUESTS_ENABLED_VN",
  // Telemetry & analytics
  "ANALYTICS_ACTOR_HMAC_SECRET",
  "POSTHOG_ENABLED",
  "POSTHOG_DEBUG",
  "POSTHOG_HOST",
  "POSTHOG_API_KEY",
  "POSTHOG_PERSONAL_API_KEY",
  "POSTHOG_TRACING_ENABLED",
  "SERVER_ANALYTICS_CONSENT_GATE",
  // Schedulers & kill switches
  "CONVERSION_UPDATE_GUARD_ENABLED",
  "CRON_ENABLED",
  "MAINTENANCE_WRITES_FROZEN_ENABLED",
  "SCHEDULER_LOCK_ENABLED",
  "TELEGRAM_POLLER_ENABLED",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_LOGIN_BOT_TOKEN",
  // Product feature switches
  "CAMPAIGN_INBOX_ENABLED",
  "COMPARE_ENABLED",
  "DAILY_CHECKIN_ENABLED",
  "DAILY_CHECKIN_SCHEDULE",
  "FLASH_SALE_ENABLED",
  "FLOATING_WIDGET_ENABLED",
  "HOME_FEED_ENABLED",
  "LAUNCHED_MARKETS",
  "MYCASHBACK_CLAIM_ENABLED",
  "PROGRAM_MANUAL_FEE_ENABLED",
  "QUEST_MEDIA_QA_ENABLED",
  "QUEST_REVISION_PUBLISH_READY",
  "QUEST_REVISION_WORKFLOW_ENABLED",
  "QUEST_TASK_V2_ENABLED",
  "REFERRAL_BONUS_ENABLED",
  "REFERRAL_VIEW_TRACKING_ENABLED",
  "SUPPORT_CHAT_ENABLED",
] as const);

export interface WorkerEnv {
  [key: string]: unknown;
  API_CONTAINER_POOL_SIZE?: string;
  API_CONTAINER_KEEP_WARM?: string;
  API_CONTAINER_INACTIVITY_TIMEOUT_MS?: string;
  API_CONTAINER_READY_TIMEOUT_MS?: string;
  WORKER_COMMIT?: string;
}

export class ContainerEnvError extends Error {
  readonly missingKeys: readonly string[];

  constructor(message: string, missingKeys: readonly string[] = []) {
    super(message);
    this.name = "ContainerEnvError";
    this.missingKeys = missingKeys;
  }
}

function clampInteger(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof raw !== "string" && typeof raw !== "number") return fallback;
  const parsed = Number.parseInt(String(raw).trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function parsePoolSize(env: WorkerEnv): number {
  return clampInteger(
    env.API_CONTAINER_POOL_SIZE,
    DEFAULT_POOL_SIZE,
    1,
    MAX_POOL_SIZE,
  );
}

export function parseInactivityTimeoutMs(env: WorkerEnv): number {
  return clampInteger(
    env.API_CONTAINER_INACTIVITY_TIMEOUT_MS,
    DEFAULT_INACTIVITY_TIMEOUT_MS,
    MIN_INACTIVITY_TIMEOUT_MS,
    MAX_INACTIVITY_TIMEOUT_MS,
  );
}

export function parseReadyTimeoutMs(env: WorkerEnv): number {
  return clampInteger(
    env.API_CONTAINER_READY_TIMEOUT_MS,
    DEFAULT_READY_TIMEOUT_MS,
    MIN_READY_TIMEOUT_MS,
    MAX_READY_TIMEOUT_MS,
  );
}

export function isKeepWarmEnabled(env: WorkerEnv): boolean {
  return env.API_CONTAINER_KEEP_WARM === "1";
}

export function normalizeWorkerCommit(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return WORKER_COMMIT_PATTERN.test(trimmed) ? trimmed : null;
}

/**
 * Build the allowlisted environment map passed to `ctx.container.start({ env })`.
 * Fails closed when core database or JWT secrets are absent or malformed.
 */
export function buildContainerEnv(env: WorkerEnv): Record<string, string> {
  const out: Record<string, string> = {
    NODE_ENV: "production",
    PORT: String(API_CONTAINER_PORT),
  };

  for (const key of CONTAINER_FORWARDED_ENV_KEYS) {
    const value = env[key];
    if (typeof value === "string" && value.length > 0) {
      out[key] = value;
    }
  }

  const commit = normalizeWorkerCommit(env.WORKER_COMMIT);
  if (commit && !out.RELEASE_COMMIT_SHA) {
    out.RELEASE_COMMIT_SHA = commit;
  }
  if (
    commit &&
    FULL_GIT_REVISION_PATTERN.test(commit) &&
    !out.CLOUDFLARE_GIT_COMMIT_SHA
  ) {
    out.CLOUDFLARE_GIT_COMMIT_SHA = commit.toLowerCase();
  }

  const missing: string[] = [];
  const dataStore = out.DATA_STORE?.trim().toLowerCase();
  if (!dataStore) {
    missing.push("DATA_STORE");
  } else if (dataStore !== "postgres" && dataStore !== "mongo") {
    throw new ContainerEnvError(
      `Unsupported DATA_STORE value: ${dataStore} (expected postgres or mongo)`,
      ["DATA_STORE"],
    );
  } else {
    // Forward the exact canonical value validated above so apps/api never
    // receives leading/trailing whitespace or uppercase variants.
    out.DATA_STORE = dataStore;
  }

  if (dataStore === "postgres" && !out.POSTGRES_URL) {
    missing.push("POSTGRES_URL");
  }
  if (dataStore === "mongo" && !out.MONGO_URI) {
    missing.push("MONGO_URI");
  }
  if (!out.JWT_SECRET) {
    missing.push("JWT_SECRET");
  }
  if (!out.JWT_ADMIN_SECRET) {
    missing.push("JWT_ADMIN_SECRET");
  }

  if (missing.length > 0) {
    throw new ContainerEnvError(
      `Missing required API container env keys: ${missing.join(", ")}`,
      missing,
    );
  }

  return out;
}

/**
 * Compute a deterministic SHA-256 fingerprint of the forwarded container env
 * (Web Crypto API — works identically in workerd and Node 26). Persisting this
 * in Durable Object storage lets the controller recycle a running container
 * whenever containment switches, kill switches, or secrets change on deploy.
 */
export async function computeContainerEnvFingerprint(
  containerEnv: Record<string, string>,
): Promise<string> {
  const canonical = Object.keys(containerEnv)
    .sort()
    .map((key) => `${key}=${containerEnv[key]}`)
    .join("\0");
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonical),
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/**
 * Return every Durable Object instance name that receives traffic for the
 * configured pool size, so `scheduled()` keep-warm warms the exact active pool.
 */
export function listInstanceNames(env: WorkerEnv): string[] {
  const poolSize = parsePoolSize(env);
  if (poolSize <= 1) {
    return [DEFAULT_INSTANCE_NAME];
  }
  return Array.from({ length: poolSize }, (_, i) => `api-${i}`);
}

/**
 * Select the Durable Object instance name for an incoming API request.
 * Single-instance mode routes all traffic to "primary". Pooled mode shards
 * deterministically by client IP so a member's burst stays warm on one replica.
 */
export function selectInstanceName(request: Request, env: WorkerEnv): string {
  const poolSize = parsePoolSize(env);
  if (poolSize <= 1) {
    return DEFAULT_INSTANCE_NAME;
  }
  const clientKey =
    request.headers.get("cf-connecting-ip")?.trim() ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    new URL(request.url).pathname;
  return `api-${fnv1a32(clientKey) % poolSize}`;
}
