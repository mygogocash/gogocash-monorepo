import {
  MAINTENANCE_ERROR_CODE,
  MISSING_ORDER_ALREADY_TRACKED_CODE,
  MISSING_ORDER_REPEAT_CLAIM_ERROR_CODES,
  NOTIFICATION_CAMPAIGN_ERROR_CODES,
  SOLANA_WITHDRAW_ERROR_CODES,
  SUPPORT_CHAT_ERROR_CODES,
  isMissingOrderTrackedStatus,
} from "@gogocash/contracts";
import { sanitiseLogUrl } from "@gogocash/edge-kit";

import { NestHttpException } from "./nest-exception.ts";

/**
 * The error envelope of the API's global SanitisedExceptionFilter
 * (apps/api/src/common/sanitised-exception.filter.ts:296-403):
 * `{statusCode, message, ...allowlisted extras, timestamp, path}`, with every
 * query value in `path` replaced by `[redacted]` (sanitiseLogUrl, shared with
 * edge-kit, byte for byte the API's).
 *
 * Ported: the message rules, the allowlisted `code`, `reference_counts`,
 * `retry_after_seconds`, `bucket`, `remediation` and `tracked_status`, and the
 * fixed text for an Express middleware 4xx. Not ported: the Solana rail's
 * per-code extras (`solanaWithdrawErrorExtras`). Their codes pass, their
 * extras do not, so a Worker must not serve a Solana rail op until they are.
 */

/** Codes that mean "429, try again later" and may carry `retry_after_seconds`. */
const RATE_LIMIT_ERROR_CODES = ["RATE_LIMITED", "PROVIDER_RATE_LIMITED"] as const;
const SLIP_READ_ERROR_CODES = ["SLIP_NO_QR", "SLIP_OCR_EMPTY", "NOT_A_SLIP", "TOO_LARGE", "BAD_AMOUNT"] as const;
/** apps/api/src/play-integrity/play-integrity-errors.ts. */
const PLAY_INTEGRITY_FAILED = "PLAY_INTEGRITY_FAILED";
const PLAY_INTEGRITY_ERROR_CODES = ["PLAY_INTEGRITY_REQUIRED", PLAY_INTEGRITY_FAILED, "PLAY_INTEGRITY_UNAVAILABLE"] as const;
/** apps/api/src/play-integrity/play-integrity-verdict.ts PLAY_INTEGRITY_REMEDIATIONS. */
const PLAY_INTEGRITY_REMEDIATIONS: readonly string[] = [
  "GET_LICENSED",
  "GET_INTEGRITY",
  "CLOSE_ALL_ACCESS_RISK",
  "CLOSE_UNKNOWN_ACCESS_RISK",
  "GET_STRONG_INTEGRITY",
];
const ENGAGEMENT_ERROR_CODES = [
  "DAILY_CHECKIN_DISABLED",
  "DAILY_CHECKIN_MISCONFIGURED",
  "DAILY_CHECKIN_BOOST_UNAVAILABLE",
  "DAILY_CHECKIN_SUPERSEDED",
  "REWARDED_ADS_PERMIT_BUSY",
  "HOME_FEED_CURSOR_INVALID",
] as const;

/**
 * App-authored error codes whose `code` may reach the client, in the filter's
 * order. The constants the filter imports from API modules are inlined:
 * ADD_CONVERSION_FROZEN (admin/add-conversion-frozen.ts), OFFER_DELETE_BLOCKED
 * (offer/offer-delete-guard.ts) and the two CASHBACK_ALLOWED_* codes
 * (offer/cashback-allowed.ts). test/admin/envelope.spec.ts pins this list
 * to the filter's source.
 */
export const ALLOWED_ERROR_CODES: ReadonlySet<string> = new Set<string>([
  "GOGOPASS_PERMIT_CONFLICT",
  "GOGOPASS_PILOT_FULL",
  "POLICY_CATEGORY_REFERENCED",
  "WITHDRAW_METHOD_DUPLICATE",
  "REWARDED_ADS_DAILY_CAP",
  ...RATE_LIMIT_ERROR_CODES,
  ...SLIP_READ_ERROR_CODES,
  ...PLAY_INTEGRITY_ERROR_CODES,
  ...ENGAGEMENT_ERROR_CODES,
  ...SUPPORT_CHAT_ERROR_CODES,
  ...NOTIFICATION_CAMPAIGN_ERROR_CODES,
  MAINTENANCE_ERROR_CODE,
  "ADD_CONVERSION_FROZEN",
  ...MISSING_ORDER_REPEAT_CLAIM_ERROR_CODES,
  "OFFER_DELETE_BLOCKED",
  "PAYOUT_ACCOUNT_RETURNED",
  "PAYOUT_CORRECTION_ACCOUNT_AMBIGUOUS",
  "CASHBACK_ALLOWED_UNANSWERED",
  "CASHBACK_ALLOWED_ALREADY_ANSWERED",
  ...SOLANA_WITHDRAW_ERROR_CODES,
]);

const RATE_LIMIT_CODES: ReadonlySet<string> = new Set(RATE_LIMIT_ERROR_CODES);

/** Only a flat object whose values are all finite numbers is surfaced. */
function safeReferenceCounts(value: unknown): Record<string, number> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return undefined;
  const out: Record<string, number> = {};
  for (const [key, raw] of entries) {
    if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
    out[key] = raw;
  }
  return out;
}

/** A retry hint is integer seconds, bounded by the guard's 1h max. */
function safeRetryAfterSeconds(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return Math.min(Math.ceil(value), 60 * 60);
}

const SAFE_RATE_LIMIT_BUCKET = /^[a-z][a-z-]{0,31}(:[a-z][a-z-]{0,31})?$/;

function safeRateLimitBucket(value: unknown): string | undefined {
  return typeof value === "string" && SAFE_RATE_LIMIT_BUCKET.test(value) ? value : undefined;
}

/** Client text for a middleware 4xx, fixed per status. */
function clientErrorText(status: number): string {
  switch (status) {
    case 400:
      return "Malformed request body.";
    case 413:
      return "Request body too large.";
    case 415:
      return "Unsupported request body encoding.";
    default:
      return "Request rejected.";
  }
}

/** An http-errors 4xx raised by Express middleware (body-parser) before any route ran. */
function exposedClientError(exception: unknown): { status: number; message: string } | null {
  if (exception instanceof NestHttpException) return null;
  if (typeof exception !== "object" || exception === null) return null;
  const { status, expose } = exception as { status?: unknown; expose?: unknown };
  if (typeof status !== "number" || !Number.isInteger(status) || status < 400 || status > 499 || expose !== true) return null;
  return { status, message: clientErrorText(status) };
}

/**
 * Whether SanitisedExceptionFilter answers `exception` with its own status and
 * message rather than a 500: a Nest HttpException (a guard's or a handler's),
 * or an http-errors 4xx that body-parser raised.
 */
export function isFilterAnswered(exception: unknown): boolean {
  return exception instanceof NestHttpException || exposedClientError(exception) !== null;
}

/**
 * Whether body-parser raised `exception` (an http-errors 4xx with `expose`).
 * It is raised before Nest's cors middleware runs (apps/api/src/main.ts
 * registers the parsers first), so its answer carries helmet's headers only.
 */
export function isBodyParserRefusal(exception: unknown): boolean {
  return exposedClientError(exception) !== null;
}

/**
 * The filter's response body for `exception` thrown while serving `url`.
 * `timestamp` (an ISO string) is placed where the filter puts it; leave it out
 * for a body to compare against a recorded one.
 */
export function sanitisedErrorBody(exception: unknown, url: string, timestamp?: string): Record<string, unknown> {
  const safeUrl = sanitiseLogUrl(url);
  const clientError = exposedClientError(exception);
  const status = exception instanceof NestHttpException ? exception.getStatus() : (clientError?.status ?? 500);

  const safeMessage = (() => {
    if (clientError) return clientError.message;
    if (exception instanceof NestHttpException) {
      const body = exception.getResponse();
      if (typeof body === "string") return body;
      if (typeof body === "object" && body !== null) {
        const m = body.message;
        if (typeof m === "string") return m;
        if (Array.isArray(m)) return m.join(", ");
      }
      return exception.message || "Request failed";
    }
    return "Internal server error";
  })();

  const structured = (() => {
    if (!(exception instanceof NestHttpException)) return {};
    const body = exception.getResponse();
    if (typeof body !== "object" || body === null) return {};
    const code = body.code;
    if (typeof code !== "string" || !ALLOWED_ERROR_CODES.has(code)) return {};
    const referenceCounts = code === "POLICY_CATEGORY_REFERENCED" ? safeReferenceCounts(body.reference_counts) : undefined;
    const retryAfterSeconds =
      RATE_LIMIT_CODES.has(code) || code === MAINTENANCE_ERROR_CODE ? safeRetryAfterSeconds(body.retry_after_seconds) : undefined;
    const bucket = RATE_LIMIT_CODES.has(code) ? safeRateLimitBucket(body.bucket) : undefined;
    const remediation =
      code === PLAY_INTEGRITY_FAILED && typeof body.remediation === "string" && PLAY_INTEGRITY_REMEDIATIONS.includes(body.remediation)
        ? body.remediation
        : undefined;
    const trackedStatus =
      code === MISSING_ORDER_ALREADY_TRACKED_CODE && isMissingOrderTrackedStatus(body.tracked_status) ? body.tracked_status : undefined;
    return {
      code,
      ...(referenceCounts ? { reference_counts: referenceCounts } : {}),
      ...(retryAfterSeconds ? { retry_after_seconds: retryAfterSeconds } : {}),
      ...(bucket ? { bucket } : {}),
      ...(remediation ? { remediation } : {}),
      ...(trackedStatus ? { tracked_status: trackedStatus } : {}),
    };
  })();

  return {
    statusCode: status,
    message: safeMessage,
    ...structured,
    ...(timestamp === undefined ? {} : { timestamp }),
    path: safeUrl,
  };
}
