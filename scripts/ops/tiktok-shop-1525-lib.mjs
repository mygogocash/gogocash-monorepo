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
  if (env.ADMIN_EMAIL?.trim() && env.ADMIN_PASSWORD?.trim()) {
    return "password";
  }
  return "none";
}

export function requireAdminCredentialsForApply(env) {
  if (adminCredentialState(env) === "none") {
    throw new TiktokShop1525Error(
      "ADMIN_CREDENTIALS_REQUIRED",
      "--apply requires GOGOCASH_ADMIN_ACCESS_TOKEN or ADMIN_JWT, or ADMIN_EMAIL + ADMIN_PASSWORD.",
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

export async function resolveAdminToken({ env, apiUrl, fetchImpl }) {
  const direct =
    env.GOGOCASH_ADMIN_ACCESS_TOKEN?.trim() || env.ADMIN_JWT?.trim();
  if (direct) return { token: direct, source: "env" };

  const email = env.ADMIN_EMAIL?.trim();
  const password = env.ADMIN_PASSWORD?.trim();
  if (!email || !password) return { token: null, source: "missing" };

  // The web admin login returns a typed web access token in the body. Its
  // refresh cookie is ignored here; the token lives only in this process.
  // redirect: "error" so a 307/308 cannot re-send the password elsewhere.
  const res = await fetchImpl(`${apiUrl}/admin/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
    redirect: "error",
  });
  if (!res.ok) {
    throw new TiktokShop1525Error(
      "ADMIN_LOGIN_FAILED",
      `admin login failed (${res.status}).`,
    );
  }
  const body = await res.json();
  if (typeof body?.token !== "string" || !body.token.trim()) {
    throw new TiktokShop1525Error(
      "ADMIN_LOGIN_NO_TOKEN",
      "admin login returned no token.",
    );
  }
  return { token: body.token, source: "login" };
}
