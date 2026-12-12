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

export const CONTAINER_IMAGE_KEY = "api";
export const DEFAULT_INSTANCE_TYPE = "standard-1";
export const ALLOWED_INSTANCE_TYPES = Object.freeze([
  "lite",
  "basic",
  "standard-1",
  "standard-2",
  "standard-3",
  "standard-4",
] as const);
export type ContainerInstanceType = (typeof ALLOWED_INSTANCE_TYPES)[number];

const WORKER_COMMIT_PATTERN = /^[0-9a-fA-F._-]{7,64}$/;
const FULL_GIT_REVISION_PATTERN = /^[0-9a-f]{40}$/i;
const IMAGE_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/i;

export type ContainerRole = "api" | "worker";

export const WORKER_CONTAINER_ENTRYPOINT = Object.freeze([
  "node",
  "-r",
  "/app/apps/api/dist/analytics/tracing.bootstrap.js",
  "/app/apps/api/dist/worker",
] as const);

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
  "POSTGRES_IDLE_IN_TRANSACTION_TIMEOUT_MS",
  "POSTGRES_STORAGE_LIMIT_GIB",
  "BRAND_AFFILIATE_INDEXES_READY",
  "REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY",
  "MONGO_URI",
  "APP_ENV",
  "RELEASE_COMMIT_SHA",
  "CLOUDFLARE_DEPLOYMENT_ENVIRONMENT",
  "CLOUDFLARE_GIT_COMMIT_SHA",
  "CLOUDFLARE_SERVICE_NAME",
  // Public origins & CORS
  "API_BASE_URL",
  "ADMIN_APP_URL",
  "CUSTOMER_APP_URL",
  "CUSTOMER_FRONTEND_URL",
  "WEB_APP_URL",
  "CORS_EXTRA_ORIGINS",
  "EMAIL_LOGO_URL",
  "OPS_ALERT_EMAIL",
  "OPS_HEARTBEAT_PING_URL",
  "PUSH_INTERNAL_USER_IDS",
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
  "FIREBASE_API_KEY",
  "FIREBASE_PROJECT_ID",
  "FIREBASE_SECONDARY_PROJECT_ID",
  "FIREBASE_SERVICE_ACCOUNT_JSON",
  "FIREBASE_SECONDARY_SERVICE_ACCOUNT_JSON",
  "LINE_CHANNEL_ID",
  "LINE_CHANNEL_SECRET",
  "LINE_NATIVE_CHANNEL_ID",
  "SIWE_EXPECTED_DOMAIN",
  "MINIPAY_ENABLED",
  "PLAY_INTEGRITY_MODE",
  // Media & Cloudflare purge / R2 / GCS
  "MEDIA_MAX_UPLOAD_BYTES",
  "MEDIA_UPLOAD_SIGNING_SECRET",
  "GCS_CATALOG_BUCKET",
  "GCS_MAX_UPLOAD_BYTES",
  "R2_ACCOUNT_ID",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
  "R2_BUCKET",
  "R2_ENDPOINT",
  "R2_PUBLIC_BASE_URL",
  "CF_PURGE_API_TOKEN",
  "CF_PURGE_ZONE_ID",
  // Affiliate networks & partners
  "INVOLVE_AI_API_KEY",
  "INVOLVE_MARKET",
  "INVOLVE_SECRET",
  "INVOLVE_POSTBACK_SECRET",
  "INVOLVE_RECONCILIATION_ENABLED",
  "INVOLVE_REREAD_UNTIL_PAID_ENABLED",
  "PULL_ACCEPTS_NO_CLICK_ORDERS_ENABLED",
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
  // Payments, subscriptions, wallets, chains, mail
  "ADMOB_REWARDED_AD_UNIT_IDS",
  "REWARDED_ADS_ENABLED",
  "REWARDED_ADS_POINTS",
  "REWARDED_ADS_DAILY_CAP",
  "REWARDED_ADS_DOUBLE_ENABLED",
  "REWARDED_ADS_DOUBLE_MAX_POINTS",
  "CASHBACK_LOCK_ENABLED",
  "DAILY_POINTS_FENCE_ENABLED",
  "PAID_ONLY_WITHDRAW_FROM",
  "UPSIZE_MAX_CAP_ENFORCE_FROM",
  "WITHDRAW_PAYOUT_VALIDATION",
  "PURCHASE_PAYOUT_REPAIR",
  "CHAIN_ID_WITHDRAW_BNB",
  "CHAIN_ID_WITHDRAW_CELO",
  "CHAIN_ID_WITHDRAW_POLYGON",
  "CHAIN_ID_WITHDRAW_SONIC",
  "CONTRACT_WITHDRAW_ADDRESS_BNB",
  "CONTRACT_WITHDRAW_ADDRESS_CELO",
  "CONTRACT_WITHDRAW_ADDRESS_POLYGON",
  "CONTRACT_WITHDRAW_ADDRESS_SONIC",
  "RPC_URL_BNB",
  "RPC_URL_CELO",
  "RPC_URL_POLYGON",
  "RPC_URL_SONIC",
  "MAIL_FROM",
  "RESEND_API_KEY",
  "REVENUECAT_ACCEPTED_ENVIRONMENT",
  "REVENUECAT_ENTITLEMENTS_ENABLED",
  "REVENUECAT_ENTITLEMENT_ID",
  "REVENUECAT_GOGOPASS_PILOT_USER_IDS",
  "REVENUECAT_GOGOPASS_PRODUCT_IDS",
  "REVENUECAT_GOGOPASS_TIER_ID",
  "REVENUECAT_RESTORE_BEHAVIOR",
  "REVENUECAT_SECRET_API_KEY",
  "REVENUECAT_WEBHOOK_AUTHORIZATION",
  "REVENUECAT_WEBHOOK_HMAC_SECRET",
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
  "GA4_MEASUREMENT_ID",
  "OTEL_SERVICE_NAME",
  "ANALYTICS_ACTOR_HMAC_SECRET",
  "POSTHOG_ENABLED",
  "POSTHOG_DEBUG",
  "POSTHOG_HOST",
  "GA4_API_SECRET",
  "POSTHOG_KEY",
  "POSTHOG_API_KEY",
  "POSTHOG_PERSONAL_API_KEY",
  "POSTHOG_PROJECT_ID",
  "POSTHOG_LOGS_ENABLED",
  "POSTHOG_LOGS_INCLUDE_DEBUG",
  "POSTHOG_TRACING_ENABLED",
  "POSTHOG_TRACING_SAMPLE_RATE",
  "SERVER_ANALYTICS_CONSENT_GATE",
  // Schedulers, worker jobs & kill switches
  "CATALOGUE_AUTO_RETURN_ENABLED",
  "CATALOGUE_DAILY_RUN_ENABLED",
  "CATALOGUE_VISIBILITY_EMAILS_ENABLED",
  "CONVERSION_UPDATE_GUARD_ENABLED",
  "CRON_ENABLED",
  "DATABASE_STATUS_CHECK_ENABLED",
  "MAINTENANCE_WRITES_FROZEN_ENABLED",
  "MINT_LEDGER_RETENTION_ENABLED",
  "MISSING_ORDER_PARTNER_RECORD_SYNC_ENABLED",
  "MULTI_LINK_RATE_REFRESH_ENABLED",
  "OPS_DAILY_REPORT_ENABLED",
  "SCHEDULER_LOCK_ENABLED",
  "SHOP_ORDERS_WATCH_ENABLED",
  "TAPS_VS_CONVERSIONS_WEEKLY_ENABLED",
  "TELEGRAM_POLLER_ENABLED",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_BOT_USERNAME",
  "TELEGRAM_LOGIN_BOT_TOKEN",
  "TELEGRAM_WEBHOOK_SECRET",
  // Ops alerts: each *_ALERT_ENABLED sends only when it is the literal 1
  "CONVERSION_SAVE_FAILURE_ALERT_ENABLED",
  "INVOLVE_NOTICE_SILENCE_ALERT_ENABLED",
  "OVERDUE_CONFIRMATION_ALERT_ENABLED",
  "PROGRAMME_RULES_ALERT_ENABLED",
  "UNTAGGED_ORDER_ALERT_ENABLED",
  "UNTAGGED_ORDER_WEEKLY_THRESHOLD",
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
  "QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED",
  "QUEST_PROVISIONAL_SCORE_MODE",
  "QUEST_PROVISIONAL_SCORE_QUEST_IDS",
  "QUEST_REVISION_PUBLISH_READY",
  "QUEST_REVISION_WORKFLOW_ENABLED",
  "QUEST_TASK_V2_ENABLED",
  "REFERRAL_BONUS_CLAWBACK_ENABLED",
  "REFERRAL_BONUS_ENABLED",
  "REFERRAL_BONUS_SETTLE_ENABLED",
  "REFERRAL_RECONCILE_APPLY",
  "REFERRAL_V2_ENABLED",
  "REFERRAL_VIEW_TRACKING_ENABLED",
  "SUPPORT_CHAT_ENABLED",
] as const);

export interface WorkerEnv {
  [key: string]: unknown;
  API_CONTAINER_ROLE?: string;
  API_CONTAINER_INSTANCE_TYPE?: string;
  API_CONTAINER_IMAGE_DIGEST?: string;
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

export function parseContainerRole(env: WorkerEnv): ContainerRole {
  const raw =
    typeof env.API_CONTAINER_ROLE === "string"
      ? env.API_CONTAINER_ROLE.trim().toLowerCase()
      : "";
  if (!raw || raw === "api") return "api";
  if (raw === "worker") return "worker";
  throw new ContainerEnvError(
    `Unsupported API_CONTAINER_ROLE value: ${raw} (expected api or worker)`,
    ["API_CONTAINER_ROLE"],
  );
}

export function parseInstanceType(env: WorkerEnv): ContainerInstanceType {
  const raw =
    typeof env.API_CONTAINER_INSTANCE_TYPE === "string"
      ? env.API_CONTAINER_INSTANCE_TYPE.trim().toLowerCase()
      : "";
  if (!raw) return DEFAULT_INSTANCE_TYPE;
  if ((ALLOWED_INSTANCE_TYPES as readonly string[]).includes(raw)) {
    return raw as ContainerInstanceType;
  }
  throw new ContainerEnvError(
    `Unsupported API_CONTAINER_INSTANCE_TYPE value: ${raw} (expected ${ALLOWED_INSTANCE_TYPES.join(", ")})`,
    ["API_CONTAINER_INSTANCE_TYPE"],
  );
}

export function normalizeImageDigest(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase();
  return IMAGE_DIGEST_PATTERN.test(trimmed) ? trimmed : null;
}

export function parsePoolSize(env: WorkerEnv): number {
  // Single-owner scheduler invariant: worker containers never shard beyond 1 replica.
  if (parseContainerRole(env) === "worker") {
    return 1;
  }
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
/**
 * Sensitive signing keys forwarded strictly to the `api` role when payout
 * signing is enabled — never forwarded to `worker` containers or when
 * withdrawals/settlements are explicitly disabled.
 */
const API_ONLY_PAYOUT_SIGNING_KEYS = Object.freeze([
  "PRIVATE_KEY_WITHDRAW",
] as const);

export function buildContainerEnv(env: WorkerEnv): Record<string, string> {
  const role = parseContainerRole(env);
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

  const withdrawalsOff =
    out.WITHDRAWALS_ENABLED?.trim().toLowerCase() === "false" ||
    out.WITHDRAWAL_SETTLEMENTS_ENABLED?.trim().toLowerCase() === "false";
  if (role === "api" && !withdrawalsOff) {
    for (const key of API_ONLY_PAYOUT_SIGNING_KEYS) {
      const value = env[key];
      if (typeof value === "string" && value.length > 0) {
        out[key] = value;
      }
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
  role: ContainerRole = "api",
  instanceType: ContainerInstanceType = DEFAULT_INSTANCE_TYPE,
  imageDigest: string | null = null,
): Promise<string> {
  const canonical = [
    `__role=${role}`,
    `__instance=${instanceType}`,
    `__image=${imageDigest ?? ""}`,
    ...Object.keys(containerEnv)
      .sort()
      .map((key) => `${key}=${containerEnv[key]}`),
  ].join("\0");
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
