import {
  ADMIN_V2_TRANSACTION_SYSTEM_HOLD_CODE,
  DAILY_CHECKIN_ERROR_CODES,
  MISSING_ORDER_ALREADY_TRACKED_CODE,
  MISSING_ORDER_REPEAT_CLAIM_ERROR_CODES,
  NOTIFICATION_CAMPAIGN_ERROR_CODES,
  SUPPORT_CHAT_ERROR_CODES,
  isMissingOrderTrackedStatus,
} from '@gogocash/contracts';
import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { OFFER_DELETE_BLOCKED } from '../offer/offer-delete-guard';
import {
  CASHBACK_ALLOWED_ALREADY_ANSWERED,
  CASHBACK_ALLOWED_UNANSWERED,
} from '../offer/cashback-allowed';
import { MEMBER_RATE_MISSING } from '../offer/member-rate-rule';
import {
  PROGRAMME_RULES_MISSING,
  PROGRAMME_RULES_PROHIBIT_CASHBACK,
} from '../programme-rules/programme-rules.policy';
import { ADD_CONVERSION_FROZEN } from '../admin/add-conversion-frozen';
import {
  CATALOG_PRODUCT_CHANGED,
  safeCatalogProductCurrentStock,
} from '../catalog/catalog-product-conflict';
import { AUTH_FLOW_ERROR_CODES } from '../auth/auth-flow-error-codes';
import { FEATURE_ERROR_CODES } from './feature-error-codes';
import { sanitiseLogUrl } from './sanitise-log-url';
import { requestIdOf } from './request-id';
import {
  PLAY_INTEGRITY_FAILED,
  PLAY_INTEGRITY_REQUIRED,
  PLAY_INTEGRITY_UNAVAILABLE,
} from '../play-integrity/play-integrity-errors';
import { isPlayIntegrityRemediation } from '../play-integrity/play-integrity-verdict';

/**
 * Global exception filter that returns a stable, sanitised error envelope
 * to clients while preserving full stack + context in server logs.
 *
 * Why: previously every controller wrapped errors with the upstream SDK
 * message (e.g. raw Mongoose / Firebase / Stripe errors), which leaks
 * library versions, query shapes, and sometimes internal IDs to attackers
 * probing endpoints. Clients now see a curated `{ statusCode, message }`
 * with a request id for support correlation.
 *
 * Structured passthrough: a small allowlist of APP-AUTHORED error codes may
 * additionally surface a curated `code` plus a numbers-only `reference_counts`
 * object, so deliberate domain errors (e.g. "category is referenced by N
 * offers") can drive UI without reopening the generic leak surface. Every
 * new code must be added here explicitly, and only numeric detail values pass.
 */

/**
 * Codes that mean "429, try again later" and may carry `retry_after_seconds`.
 *
 * Both reach the client as a bare 429, and the bare status cannot tell them
 * apart — yet the remedy is opposite: `RATE_LIMITED` is our own per-member
 * RateLimitGuard budget (widen it), `PROVIDER_RATE_LIMITED` is Involve's cap
 * surfaced by the mint (page about the provider). The customer app splits its
 * error-tracking fingerprint on exactly this code (#1243), so both must
 * survive the sanitiser or the two causes collapse into one untriageable issue.
 */
const RATE_LIMIT_ERROR_CODES = new Set<string>([
  'RATE_LIMITED',
  'PROVIDER_RATE_LIMITED',
]);

/**
 * Why the slip-read codes are here: `POST /spend/slips/read` is the only spend
 * path that reports a parse failure through an exception rather than a job
 * document, and the add panel picks different copy per code — "no QR on that
 * photo" versus "that is not a slip" versus "over 12 MB". Without the
 * passthrough all five collapse into the generic import failure line.
 *
 * None of them carries anything but the code itself: they describe the file
 * the member just chose, not our internals.
 */
const SLIP_READ_ERROR_CODES = new Set<string>([
  'SLIP_NO_QR',
  'SLIP_OCR_EMPTY',
  'NOT_A_SLIP',
  'TOO_LARGE',
  'BAD_AMOUNT',
]);

/**
 * Play Integrity refusals on the withdraw money routes. The app words its
 * error from the code, and for PLAY_INTEGRITY_FAILED may open the Google Play
 * dialog named in `remediation` — so both must survive this filter. Nothing
 * else about the verdict (reasons, signals) ever reaches the client.
 */
const PLAY_INTEGRITY_ERROR_CODES = new Set<string>([
  PLAY_INTEGRITY_REQUIRED,
  PLAY_INTEGRITY_FAILED,
  PLAY_INTEGRITY_UNAVAILABLE,
]);

/**
 * v2 Home engagement (Daily Rewards, More feed). The app branches on each
 * code, and each carries nothing but the code and a fixed message:
 * - `DAILY_CHECKIN_DISABLED` (404) unmounts the card; `_MISCONFIGURED` (503)
 *   shows the unavailable state; `_BOOST_UNAVAILABLE` (403) hides the boost;
 *   `_SUPERSEDED` (409) re-reads the status like a replay. These are
 *   `DAILY_CHECKIN_ERROR_CODES` in `@gogocash/contracts`.
 * - `HOME_FEED_CURSOR_INVALID` (400): the app resets the feed to page 1.
 * Flash Sale and the floating widget answer flag-off with a 200 body and use
 * no codes. (`REWARDED_ADS_PERMIT_BUSY`, which v2 listed for the ad boost, is
 * allowlisted with the rewarded-ad double below.)
 */
const ENGAGEMENT_ERROR_CODES = new Set<string>([
  ...DAILY_CHECKIN_ERROR_CODES,
  'HOME_FEED_CURSOR_INVALID',
]);

/** App-authored error codes whose `code` may reach the client. */
const ALLOWED_ERROR_CODES = new Set<string>([
  'GOGOPASS_PERMIT_CONFLICT',
  'GOGOPASS_PILOT_FULL',
  'POLICY_CATEGORY_REFERENCED',
  'WITHDRAW_METHOD_DUPLICATE',
  'REWARDED_ADS_DAILY_CAP',
  // Rewarded-ad double: 403 when the named reward cannot be doubled (the app
  // hides the offer), 409 when another rewarded ad is starting (retry).
  'REWARDED_ADS_DOUBLE_UNAVAILABLE',
  'REWARDED_ADS_PERMIT_BUSY',
  // Admin pre-auth routes (login, invites, password resets) refuse a caller
  // that is not the admin server (security decision 05). Only the code passes.
  'ADMIN_FORWARDER_REQUIRED',
  ...RATE_LIMIT_ERROR_CODES,
  ...SLIP_READ_ERROR_CODES,
  ...PLAY_INTEGRITY_ERROR_CODES,
  // Support chat + admin Customer Inbox, and the campaign admin + "GoGoCash
  // updates" routes: the shared contract lists are the codes those clients
  // map to copy. Without them a coded 404 (CONTEXT_NOT_FOUND,
  // ATTACHMENTS_DISABLED) reached the app as a bare 404, which it reads as
  // "support chat is switched off". Only the code passes, never extra fields.
  ...SUPPORT_CHAT_ERROR_CODES,
  ...NOTIFICATION_CAMPAIGN_ERROR_CODES,
  ...ENGAGEMENT_ERROR_CODES,
  // Repeat missing-order claims (#3094): the app words the refusal from the
  // code, and for MISSING_ORDER_ALREADY_TRACKED from the closed-set
  // `tracked_status` that alone rides with it. Nothing else passes.
  ...MISSING_ORDER_REPEAT_CLAIM_ERROR_CODES,
  // #4542: the auth flow codes the app branches on.
  ...AUTH_FLOW_ERROR_CODES,
  // #4558: app-authored feature codes a client branches on (feature-error-codes.ts).
  ...FEATURE_ERROR_CODES,
  // Programme delete refused because it has orders, taps or claims (#3112):
  // the admin offers "Switch off" on this code. Only the code passes; the
  // message names what the programme has.
  OFFER_DELETE_BLOCKED,
  // Brand delete refused while the brand has links or an active grouping
  // (#2875): the admin's Delete brand card opens its blocked step, with
  // "Delete anyway" for a superadmin, only on this code. Only the code
  // passes; the counts in the body stay server-side.
  'BRAND_DELETE_BLOCKED',
  // "Partner allows cashback" unanswered (#3112): the admin approve and
  // switch-on writes answer 409 with this code until it is answered Yes or
  // No. Only the code passes. Approve and managed attach answer 409
  // CASHBACK_ALLOWED_ALREADY_ANSWERED when they send a different answer than
  // the stored one (changing it is a brand page edit).
  CASHBACK_ALLOWED_UNANSWERED,
  CASHBACK_ALLOWED_ALREADY_ANSWERED,
  // No member rate (#3112 S4): the same go-live writes answer 409 with this
  // code until the programme has a member rate (Cashback). Only the code
  // passes.
  MEMBER_RATE_MISSING,
  // Programme rules (#3130 slice D): the same go-live writes answer 409 with
  // these codes until an operator records the programme's rules, or while
  // its rules prohibit cashback. Only the code passes.
  PROGRAMME_RULES_MISSING,
  PROGRAMME_RULES_PROHIBIT_CASHBACK,
  // Returned bank transfer (#3113): the app words "fix the bank details
  // first" and the ambiguous-correction way out from these codes. Only the
  // code passes; no account details ride with it.
  'PAYOUT_ACCOUNT_RETURNED',
  'PAYOUT_CORRECTION_ACCOUNT_AMBIGUOUS',
  // Admin write refused for an open partner take-back (#3107 D3-B follow-up 2):
  // an admin or break-glass write that would move the order off approved answers
  // 409. Only the code and the message pass (`PARTNER_REVERSAL_OPEN_CODE`).
  'PARTNER_REVERSAL_OPEN',
  // Admin "Add conversion" frozen (#3114): POST /admin/add-conversion answers
  // 410 with this code for every body. Only the code passes.
  ADD_CONVERSION_FROZEN,
  // Shop now page refused (#3054): the admin field shows the refusal beside the
  // page, so it needs the code. Only the code and the message pass.
  'SHOP_NOW_PAGE_REFUSED',
  // Remove flag refused on a flag the system set (#5305, behind
  // SYSTEM_FLAG_REMOVAL_REFUSE_ENABLED): the Transactions page tells the
  // admin to use Held conversions on this code. Only the code and the message
  // pass; the system's reason stays server-side.
  ADMIN_V2_TRANSACTION_SYSTEM_HOLD_CODE,
  // Sign-in refuses a staging-project Firebase token it cannot bind to an account (security decision 15). Only the code passes.
  'APP_UPDATE_REQUIRED',
]);

/** Only a flat object whose values are all finite numbers is surfaced. */
function safeReferenceCounts(
  value: unknown,
): Record<string, number> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return undefined;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return undefined;
  const out: Record<string, number> = {};
  for (const [key, raw] of entries) {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
    out[key] = raw;
  }
  return out;
}

/** A rate-limit retry hint is integer seconds, bounded by the guard's 1h max. */
function safeRetryAfterSeconds(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return Math.min(Math.ceil(value), 60 * 60);
}

/**
 * Which limiter dimension refused a 429 (#1284), e.g. `principal`,
 * `client`, `client-fallback:edge-unverified`.
 *
 * RateLimitGuard emits this and `ApiError`/`SAFE_RATE_LIMIT_BUCKET_PATTERN` in
 * the customer app already parse it, but this filter rebuilds the envelope from
 * an allowlist — so until it passed through here the value was destroyed in
 * transit and `ApiError.bucket` was unreachable in production. That made
 * `affiliate_mint_fallback:rate_limited:self` undecidable: a per-member cap and
 * a shared-budget defect have opposite remedies and looked identical.
 *
 * Kept to the same closed shape the client re-validates: lowercase label, one
 * optional `:suffix`, bounded length. The guard's labels are server-authored, so
 * this is a shape gate against a future caller putting something unbounded or
 * identifying (a key, a hash, an IP) behind the same field name.
 */
const SAFE_RATE_LIMIT_BUCKET = /^[a-z][a-z-]{0,31}(:[a-z][a-z-]{0,31})?$/;

function safeRateLimitBucket(value: unknown): string | undefined {
  return typeof value === 'string' && SAFE_RATE_LIMIT_BUCKET.test(value)
    ? value
    : undefined;
}

/**
 * A client refusal that body-parser raises before any controller runs: an
 * `http-errors` object that asserts `expose: true` with a 4xx status. A 413 is
 * an over-limit body; a 415 is a compressed body or a charset body-parser does
 * not take. Nest's global exception layer hands these to the filters unchanged,
 * and without a branch for them they fall through to the generic 500.
 *
 * Only the status and body-parser's short `type` token are kept. The message is
 * never used, because body-parser copies the raw charset name into it.
 */
interface ClientRefusal {
  status: number;
  type: string | undefined;
}

const BODY_PARSER_TYPE = /^[a-z.]{1,40}$/;

function clientStatus(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value)) return undefined;
  return value >= 400 && value <= 499 ? value : undefined;
}

function clientRefusalOf(exception: unknown): ClientRefusal | undefined {
  if (typeof exception !== 'object' || exception === null) return undefined;
  const error = exception as {
    expose?: unknown;
    status?: unknown;
    statusCode?: unknown;
    type?: unknown;
  };
  if (error.expose !== true) return undefined;
  const status = clientStatus(error.status) ?? clientStatus(error.statusCode);
  if (status === undefined) return undefined;
  const type =
    typeof error.type === 'string' && BODY_PARSER_TYPE.test(error.type)
      ? error.type
      : undefined;
  return { status, type };
}

/**
 * Nest 12.3's Express adapter wraps an http-errors body-parser refusal as
 * HttpException and keeps the original error on `cause` (mapException). The
 * raw message must not reach the client. A refusal that still arrives
 * unwrapped (unit tests, an older adapter) is recognised directly.
 */
function bodyParserRefusal(exception: unknown): ClientRefusal | undefined {
  const direct = clientRefusalOf(exception);
  if (direct) return direct;
  if (exception instanceof HttpException) {
    return clientRefusalOf(exception.cause);
  }
  return undefined;
}

/** Fixed client copy for a body-parser refusal, chosen by status only. */
function clientRefusalMessage(status: number): string {
  if (status === 400) return 'Bad request';
  if (status === 413) return 'Request body is too large';
  if (status === 415) return 'Unsupported request body encoding';
  return 'Request failed';
}

@Catch()
export class SanitisedExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(SanitisedExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();
    const safeUrl = sanitiseLogUrl(request.url);
    // #5710 E2: the id the answer carries in x-request-id, so a reported
    // "Ref: <id>" finds this line. Only a UUID ever gets here (request-id.ts).
    const requestId = requestIdOf(request);
    const idSuffix = requestId ? ` request_id=${requestId}` : '';

    // body-parser refusals are client errors: keep the status, drop the raw
    // message, and log at warn so they do not raise error-level alerts.
    const refusal = bodyParserRefusal(exception);
    if (refusal) {
      const typeSuffix = refusal.type ? ` ${refusal.type}` : '';
      this.logger.warn(
        `${request.method} ${safeUrl} → ${refusal.status}${typeSuffix}${idSuffix}`,
      );
      response.status(refusal.status).json({
        statusCode: refusal.status,
        message: clientRefusalMessage(refusal.status),
        timestamp: new Date().toISOString(),
        path: safeUrl,
      });
      return;
    }

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    // Preserve HttpException messages (these are intentional, e.g. "Invalid
    // OTP", "Missing token") but never leak generic Error.message — those
    // come from upstream SDKs and may include internals.
    const safeMessage = (() => {
      if (exception instanceof HttpException) {
        const body = exception.getResponse();
        if (typeof body === 'string') return body;
        if (typeof body === 'object' && body !== null) {
          const m = (body as { message?: unknown }).message;
          if (typeof m === 'string') return m;
          if (Array.isArray(m)) return m.join(', ');
        }
        return exception.message || 'Request failed';
      }
      return 'Internal server error';
    })();

    // Curated structured passthrough for app-authored domain errors only.
    const structured = (() => {
      if (!(exception instanceof HttpException)) return {};
      const body = exception.getResponse();
      if (typeof body !== 'object' || body === null) return {};
      const code = (body as { code?: unknown }).code;
      if (typeof code !== 'string' || !ALLOWED_ERROR_CODES.has(code)) return {};
      const referenceCounts =
        code === 'POLICY_CATEGORY_REFERENCED'
          ? safeReferenceCounts(
              (body as { reference_counts?: unknown }).reference_counts,
            )
          : undefined;
      const retryAfterSeconds = RATE_LIMIT_ERROR_CODES.has(code)
        ? safeRetryAfterSeconds(
            (body as { retry_after_seconds?: unknown }).retry_after_seconds,
          )
        : undefined;
      const bucket = RATE_LIMIT_ERROR_CODES.has(code)
        ? safeRateLimitBucket((body as { bucket?: unknown }).bucket)
        : undefined;
      // Closed set of five dialog names, and only on the one code that uses it.
      const remediation =
        code === PLAY_INTEGRITY_FAILED &&
        isPlayIntegrityRemediation(
          (body as { remediation?: unknown }).remediation,
        )
          ? (body as { remediation: string }).remediation
          : undefined;
      // #3094: pending | approved | rejected, and only on the one code.
      const rawTrackedStatus = (body as { tracked_status?: unknown })
        .tracked_status;
      const trackedStatus =
        code === MISSING_ORDER_ALREADY_TRACKED_CODE &&
        isMissingOrderTrackedStatus(rawTrackedStatus)
          ? rawTrackedStatus
          : undefined;
      // #4369: the product's stock now, and only on the one code.
      const currentStock =
        code === CATALOG_PRODUCT_CHANGED
          ? safeCatalogProductCurrentStock(
              (body as { current_stock?: unknown }).current_stock,
            )
          : undefined;
      return {
        code,
        ...(referenceCounts ? { reference_counts: referenceCounts } : {}),
        ...(retryAfterSeconds
          ? { retry_after_seconds: retryAfterSeconds }
          : {}),
        ...(bucket ? { bucket } : {}),
        ...(remediation ? { remediation } : {}),
        ...(trackedStatus ? { tracked_status: trackedStatus } : {}),
        ...(currentStock ? { current_stock: currentStock } : {}),
      };
    })();

    this.logger.error(
      `${request.method} ${safeUrl} → ${status}${idSuffix}: ${
        exception instanceof Error ? exception.message : String(exception)
      }`,
      exception instanceof Error ? exception.stack : undefined,
    );

    response.status(status).json({
      statusCode: status,
      message: safeMessage,
      ...structured,
      timestamp: new Date().toISOString(),
      path: safeUrl,
    });
  }
}
