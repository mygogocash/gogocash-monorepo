/**
 * Shared #1525 TikTok Shop ops guards.
 *
 * Production mutations go through Admin stuck-reservation clear, never a
 * direct Mongo write. Output uses opaque user ids; --apply is fail-closed.
 */
"use strict";

import { createHash } from "node:crypto";

export const WRONG_B2B_OFFER_ID = 4896;
export const CPS_OFFER_ID = 5005;
export const TIKTOK_OFFER_IDS = [WRONG_B2B_OFFER_ID, CPS_OFFER_ID];
export const TIKTOK_MERCHANT_IDS = [103742, 103851];
export const STUCK_GRACE_MS = 15 * 60 * 1000;
export const CONFIRM_APPLY_VALUE = "tiktok-shop-1525-clear";
const PINNED_API_ORIGIN = "https://api.gogocash.co";
export const MAX_CLEAR_BATCH = 200;
const DEFAULT_API_URL = PINNED_API_ORIGIN;
export const REVIEWED_TIKTOK_SHOP_DOMAINS = [
  "shop.tiktok.com",
  "tiktok.com",
  "www.tiktok.com",
];

const WEAK_PG_SSLMODES = new Set(["disable", "allow", "prefer"]);

export function resolveDataStore(env = process.env) {
  const raw = String(env.DATA_STORE ?? "")
    .trim()
    .toLowerCase();
  if (!raw || raw === "mongo") return "mongo";
  if (raw === "postgres") return "postgres";
  throw new TiktokShop1525Error(
    "DATA_STORE_INVALID",
    'DATA_STORE must be "mongo" or "postgres".',
  );
}

export function validatePostgresUrl(raw) {
  const value = String(raw ?? "").trim();
  if (!value) {
    throw new TiktokShop1525Error(
      "POSTGRES_URL_REQUIRED",
      "POSTGRES_URL is required.",
    );
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new TiktokShop1525Error(
      "POSTGRES_URL_INVALID",
      "POSTGRES_URL is not a valid postgres:// connection string.",
    );
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    throw new TiktokShop1525Error(
      "POSTGRES_URL_INVALID",
      "POSTGRES_URL must use postgres:// or postgresql://.",
    );
  }
  const database = url.pathname.replace(/^\/+/, "");
  if (!url.hostname || !database) {
    throw new TiktokShop1525Error(
      "POSTGRES_URL_INVALID",
      "POSTGRES_URL must include both a host and a database name.",
    );
  }
  const sslmode = url.searchParams.get("sslmode")?.trim().toLowerCase();
  if (sslmode && WEAK_PG_SSLMODES.has(sslmode)) {
    throw new TiktokShop1525Error(
      "POSTGRES_URL_WEAK_TLS",
      "POSTGRES_URL must not disable or weaken TLS.",
    );
  }
  const rejectUnauthorized = url.searchParams
    .get("sslrejectunauthorized")
    ?.trim()
    .toLowerCase();
  if (rejectUnauthorized === "false" || rejectUnauthorized === "0") {
    throw new TiktokShop1525Error(
      "POSTGRES_URL_WEAK_TLS",
      "POSTGRES_URL must not disable TLS verification.",
    );
  }
  return value;
}

function toFiniteNumberOrValue(value) {
  if (value === null || value === undefined) return value;
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed !== "") {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return value;
}

export function mapPgReservationRow(row) {
  const mapped = {
    _id: row.id,
    user_id: row.user_id,
    offer_id: toFiniteNumberOrValue(row.offer_id),
    merchant_id: toFiniteNumberOrValue(row.merchant_id),
    status: row.status,
    lease_expires_at: row.lease_expires_at,
  };
  if (row.provider_status_code !== null && row.provider_status_code !== undefined) {
    mapped.provider_status_code = toFiniteNumberOrValue(row.provider_status_code);
  }
  if (
    (row.tracked_deeplink !== null && row.tracked_deeplink !== undefined) ||
    row.tracked_deeplink_kind === "null"
  ) {
    mapped.tracked_deeplink = row.tracked_deeplink;
  }
  return mapped;
}

export function mapPgOfferRow(row) {
  return {
    _id: row.id,
    offer_id: toFiniteNumberOrValue(row.offer_id),
    merchant_id: toFiniteNumberOrValue(row.merchant_id),
    offer_name: row.offer_name,
    offer_name_display: row.offer_name_display,
    disabled: row.disabled,
    status: row.status,
    partner_availability: row.partner_availability,
    source: row.source,
    commission_store: toFiniteNumberOrValue(row.commission_store),
    is_platform: row.is_platform,
    preview_url: row.preview_url,
    merchant_domains: row.merchant_domains,
    updatedAt:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : row.updated_at ?? undefined,
  };
}

export class TiktokShop1525Error extends Error {
  constructor(code, message) {
    super(message);
    this.name = "TiktokShop1525Error";
    this.code = code;
  }
}

function opaqueId(value) {
  return createHash("sha256")
    .update(String(value), "utf8")
    .digest("hex")
    .slice(0, 16);
}

function normalizeOfferId(value) {
  const n = Number(value);
  return Number.isInteger(n) ? n : null;
}

export function parseRemediateArgs(argv) {
  const includeCps = argv.includes("--include-cps-5005");
  return {
    apply: argv.includes("--apply"),
    json: argv.includes("--json"),
    includeCps,
    clearOfferIds: includeCps
      ? [WRONG_B2B_OFFER_ID, CPS_OFFER_ID]
      : [WRONG_B2B_OFFER_ID],
  };
}

export function requireApplyConfirmation(env) {
  const got = env.CONFIRM_TIKTOK_SHOP_1525_CLEAR?.trim();
  if (got !== CONFIRM_APPLY_VALUE) {
    throw new TiktokShop1525Error(
      "CONFIRMATION_REQUIRED",
      `--apply requires CONFIRM_TIKTOK_SHOP_1525_CLEAR=${CONFIRM_APPLY_VALUE}.`,
    );
  }
}

export function resolveApiUrl(env, { apply }) {
  const raw = env.API_URL?.trim();
  if (apply && !raw) {
    throw new TiktokShop1525Error(
      "API_URL_REQUIRED",
      "API_URL is required with --apply (refusing to default to production).",
    );
  }
  const candidate = raw || DEFAULT_API_URL;
  if (/[\r\n]/.test(candidate)) {
    throw new TiktokShop1525Error(
      "API_URL_UNTRUSTED",
      "API_URL must be HTTPS with no userinfo.",
    );
  }
  let url;
  try {
    url = new URL(candidate);
  } catch {
    throw new TiktokShop1525Error(
      "API_URL_INVALID",
      "API_URL is not a valid URL.",
    );
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new TiktokShop1525Error(
      "API_URL_UNTRUSTED",
      "API_URL must be HTTPS with no userinfo.",
    );
  }
  if (apply && url.origin !== PINNED_API_ORIGIN) {
    throw new TiktokShop1525Error(
      "API_URL_UNTRUSTED",
      `API_URL origin must be ${PINNED_API_ORIGIN}.`,
    );
  }
  return url.origin;
}

export function requireStuckRows(body) {
  if (!Array.isArray(body?.rows)) {
    throw new TiktokShop1525Error(
      "STUCK_LIST_SHAPE",
      "GET stuck-reservations returned a malformed payload.",
    );
  }
  return body.rows;
}

export function requireClearBatchSize(reservationIds) {
  if (reservationIds.length > MAX_CLEAR_BATCH) {
    throw new TiktokShop1525Error(
      "CLEAR_BATCH_TOO_LARGE",
      `Clear batch exceeds MAX_CLEAR_BATCH=${MAX_CLEAR_BATCH}.`,
    );
  }
  return reservationIds;
}

function adminCredentialState(env) {
  if (env.GOGOCASH_ADMIN_ACCESS_TOKEN?.trim() || env.ADMIN_JWT?.trim()) {
    return "token";
  }
  return "none";
}

export function requireAdminCredentialsForApply(env) {
  if (adminCredentialState(env) === "none") {
    throw new TiktokShop1525Error(
      "ADMIN_CREDENTIALS_REQUIRED",
      "--apply requires GOGOCASH_ADMIN_ACCESS_TOKEN or ADMIN_JWT.",
    );
  }
}

export function filterClearableRows(rows, clearOfferIds) {
  const allowed = new Set(clearOfferIds.map(normalizeOfferId));
  return rows.filter(
    (row) =>
      row.clearable === true && allowed.has(normalizeOfferId(row.offer_id)),
  );
}

function redactPreviewUrl(value) {
  if (typeof value !== "string" || !value.trim()) return value ?? null;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return `${url.origin}${url.pathname}`;
  } catch {
    return "(unparseable)";
  }
}

export function classifyStuckRow(row, now = Date.now()) {
  const lease = new Date(row.lease_expires_at);
  const stuckForHours =
    Math.round(((now - lease.getTime()) / 3_600_000) * 10) / 10;
  const hasProviderCode = typeof row.provider_status_code === "number";
  const hasTrackedOnReservation = Object.prototype.hasOwnProperty.call(
    row,
    "tracked_deeplink",
  );
  const clearable =
    !hasProviderCode &&
    !hasTrackedOnReservation &&
    row.status === "provider_started";
  return {
    reservation_id: String(row._id),
    user_id_opaque: opaqueId(row.user_id),
    offer_id: row.offer_id,
    merchant_id: row.merchant_id,
    status: row.status,
    lease_expires_at: lease.toISOString(),
    stuck_for_hours: stuckForHours,
    provider_status_code: hasProviderCode ? row.provider_status_code : null,
    clearable_hint: clearable,
    admin_action: clearable
      ? "Admin → Stuck Reservations → clear (if clearable=true in admin UI)"
      : "Review in Admin → Stuck Reservations (may need adopt, not clear)",
  };
}

export function summarizeOffer(offer) {
  if (!offer) return null;
  return {
    _id: String(offer._id),
    offer_id: offer.offer_id,
    merchant_id: offer.merchant_id,
    offer_name: offer.offer_name,
    offer_name_display: offer.offer_name_display,
    disabled: offer.disabled === true,
    status: offer.status,
    partner_availability: offer.partner_availability,
    source: offer.source ?? "involve",
    commission_store: offer.commission_store,
    is_platform: offer.is_platform === true,
    preview_url: redactPreviewUrl(offer.preview_url),
    merchant_domains: offer.merchant_domains,
    updatedAt: offer.updatedAt,
  };
}

const REDACT_ENV_KEYS = [
  "MONGO_URI",
  "POSTGRES_URL",
  "GOGOCASH_ADMIN_ACCESS_TOKEN",
  "ADMIN_JWT",
  "ADMIN_PASSWORD",
];

export function redactSecrets(text, env) {
  let out = String(text ?? "");
  for (const key of REDACT_ENV_KEYS) {
    const value = env[key]?.trim();
    if (!value || value.length < 8) continue;
    out = out.split(value).join(`[${key}]`);
  }
  return out;
}

export async function resolveAdminToken({ env }) {
  const direct =
    env.GOGOCASH_ADMIN_ACCESS_TOKEN?.trim() || env.ADMIN_JWT?.trim();
  if (direct) return { token: direct, source: "env" };
  // The API refuses direct password sign-in since #4065 (AdminForwarderGuard),
  // so an email and password cannot produce a token here. Never call the API.
  return { token: null, source: "missing" };
}
