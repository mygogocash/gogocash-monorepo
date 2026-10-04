import {
  MAINTENANCE_ERROR_CODE,
  MISSING_ORDER_ALREADY_TRACKED_CODE,
  MISSING_ORDER_REPEAT_CLAIM_ERROR_CODES,
  NOTIFICATION_CAMPAIGN_ERROR_CODES,
  SOLANA_WITHDRAW_ERROR_CODES,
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
import { ADD_CONVERSION_FROZEN } from '../admin/add-conversion-frozen';
import { OFFER_DELETE_BLOCKED } from '../offer/offer-delete-guard';
import {
  CASHBACK_ALLOWED_ALREADY_ANSWERED,
  CASHBACK_ALLOWED_UNANSWERED,
} from '../offer/cashback-allowed';
import { sanitiseLogUrl } from './sanitise-log-url';
import { solanaWithdrawErrorExtras } from './solana-withdraw-error-extras';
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
 * The one exception is the Solana rail, whose contract (v0 §7) lists a few
 * closed-set or fixed-grammar extras per code; `solanaWithdrawErrorExtras`
 * validates each before it passes.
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
 * v2 Home engagement (Daily Rewards, ad boost, More feed). The app branches on
 * each code, and each carries nothing but the code and a fixed message:
 * - `DAILY_CHECKIN_DISABLED` (404) unmounts the card; `_MISCONFIGURED` (503)
 *   shows the unavailable state; `_BOOST_UNAVAILABLE` (403) hides the boost;
 *   `_SUPERSEDED` (409) re-reads the status like a replay. These are
 *   `DAILY_CHECKIN_ERROR_CODES` in `@gogocash/contracts`.
 * - `REWARDED_ADS_PERMIT_BUSY` (409): another rewarded-ad permit is still
 *   outstanding, so the app retries later instead of showing a failure.
 * - `HOME_FEED_CURSOR_INVALID` (400): the app resets the feed to page 1.
 * Flash Sale and the floating widget answer flag-off with a 200 body and use
 * no codes.
 */
const ENGAGEMENT_ERROR_CODES = new Set<string>([
  'DAILY_CHECKIN_DISABLED',
  'DAILY_CHECKIN_MISCONFIGURED',
  'DAILY_CHECKIN_BOOST_UNAVAILABLE',
  'DAILY_CHECKIN_SUPERSEDED',
  'REWARDED_ADS_PERMIT_BUSY',
  'HOME_FEED_CURSOR_INVALID',
]);

/** App-authored error codes whose `code` may reach the client. */
const ALLOWED_ERROR_CODES = new Set<string>([
  'GOGOPASS_PERMIT_CONFLICT',
  'GOGOPASS_PILOT_FULL',
  'POLICY_CATEGORY_REFERENCED',
  'WITHDRAW_METHOD_DUPLICATE',
  'REWARDED_ADS_DAILY_CAP',
  ...RATE_LIMIT_ERROR_CODES,
  ...SLIP_READ_ERROR_CODES,
  ...PLAY_INTEGRITY_ERROR_CODES,
  ...ENGAGEMENT_ERROR_CODES,
  // Support chat + admin Customer Inbox, and the campaign admin + "GoGoCash
  // updates" routes: the shared contract lists are the codes those clients
  // map to copy. Without them a coded 404 (CONTEXT_NOT_FOUND,
  // ATTACHMENTS_DISABLED) reached the app as a bare 404, which it reads as
  // "support chat is switched off". Only the code passes, never extra fields.
  ...SUPPORT_CHAT_ERROR_CODES,
  ...NOTIFICATION_CAMPAIGN_ERROR_CODES,
  // Maintenance window (#3040): installed apps read MAINTENANCE as "retry in
  // a few minutes" (#3041); without the code a 503 is a frozen shop.
  MAINTENANCE_ERROR_CODE,
  // Admin "Add conversion" frozen (#3114): POST /admin/add-conversion answers
  // 410 with this code for every body. Only the code passes.
  ADD_CONVERSION_FROZEN,
  // Repeat missing-order claims (#3094): the app words the refusal from the
  // code, and for MISSING_ORDER_ALREADY_TRACKED from the closed-set
  // `tracked_status` that alone rides with it. Nothing else passes.
  ...MISSING_ORDER_REPEAT_CLAIM_ERROR_CODES,
  // Programme delete refused because it has orders, taps or claims (#3112):
  // the admin offers "Switch off" on this code. Only the code passes; the
  // message names what the programme has.
  OFFER_DELETE_BLOCKED,
  // Returned bank transfer (#3113): the app words "fix the bank details
  // first" and the ambiguous-correction way out from these codes. Only the
  // code passes; no account details ride with it.
  'PAYOUT_ACCOUNT_RETURNED',
  'PAYOUT_CORRECTION_ACCOUNT_AMBIGUOUS',
  // "Partner allows cashback" unanswered (#3112): the admin approve and
  // switch-on writes answer 409 with this code until it is answered Yes or
  // No. Only the code passes. Approve and managed attach answer 409
  // CASHBACK_ALLOWED_ALREADY_ANSWERED when they send a different answer than
  // the stored one (changing it is a brand page edit).
  CASHBACK_ALLOWED_UNANSWERED,
  CASHBACK_ALLOWED_ALREADY_ANSWERED,
  // Solana USDC rail (contract v0 §7.2, §7.3): the app and the admin console
  // branch on these codes. Each code also carries the validated extras its
  // row lists (`unavailable_reason`, `active_withdrawal_id`, ...), and only
  // those: see `solanaWithdrawErrorExtras`.
  ...SOLANA_WITHDRAW_ERROR_CODES,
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
 * Client text for a middleware 4xx, fixed per status. body-parser's own
 * message quotes the start of the request body (`Unexpected token 's',
 * "secret-tok"... is not valid JSON`), so it is never sent back, and never
 * logged either (see `clientErrorLogLine`).
 */
function clientErrorText(status: number): string {
  switch (status) {
    case 400:
      return 'Malformed request body.';
    case 413:
      return 'Request body too large.';
    case 415:
      return 'Unsupported request body encoding.';
    default:
      return 'Request rejected.';
  }
}

/**
 * body-parser's `type` labels (`entity.parse.failed`, `entity.too.large`,
 * `charset.unsupported`, ...): dotted lowercase words. Anything else is not
 * logged, so the field cannot carry request text into the log.
 */
const HTTP_ERRORS_TYPE = /^[a-z]{1,32}(\.[a-z]{1,32}){0,4}$/;

/**
 * A 4xx that Express middleware raised with `http-errors` before any route
 * ran — body-parser's oversized (413), malformed (400) or wrong-charset (415)
 * body. `expose: true` is http-errors' own marker of a client error. Without
 * this a bad request body answered 500 and paged as a server fault. Anything
 * else (5xx, unexposed, non-numeric) stays a 500.
 */
function exposedClientError(
  exception: unknown,
): { status: number; message: string; type: string } | null {
  if (exception instanceof HttpException) return null;
  if (typeof exception !== 'object' || exception === null) return null;
  const { status, expose, type } = exception as {
    status?: unknown;
    expose?: unknown;
    type?: unknown;
  };
  if (
    typeof status !== 'number' ||
    !Number.isInteger(status) ||
    status < 400 ||
    status > 499 ||
    expose !== true
  ) {
    return null;
  }
  return {
    status,
    message: clientErrorText(status),
    type:
      typeof type === 'string' && HTTP_ERRORS_TYPE.test(type)
        ? type
        : 'untyped',
  };
}

/**
 * The log line for a middleware 4xx: method, safe URL, status and the
 * http-errors `type` only. Its message and stack are left out because both
 * quote the request body (`"secret-token" is not valid JSON`).
 */
function clientErrorLogLine(
  method: string,
  safeUrl: string,
  clientError: { status: number; type: string },
): string {
  return `${method} ${safeUrl} → ${clientError.status} (${clientError.type})`;
}

@Catch()
export class SanitisedExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(SanitisedExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();
    const safeUrl = sanitiseLogUrl(request.url);

    const clientError = exposedClientError(exception);
    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : (clientError?.status ?? HttpStatus.INTERNAL_SERVER_ERROR);

    // Preserve HttpException messages (these are intentional, e.g. "Invalid
    // OTP", "Missing token") but never leak generic Error.message — those
    // come from upstream SDKs and may include internals.
    const safeMessage = (() => {
      if (clientError) return clientError.message;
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
      const retryAfterSeconds =
        RATE_LIMIT_ERROR_CODES.has(code) || code === MAINTENANCE_ERROR_CODE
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
      // Solana rail: only the extras the code's contract row lists, each
      // validated; empty for every other code.
      const solanaExtras = solanaWithdrawErrorExtras(code, body);
      return {
        code,
        ...(referenceCounts ? { reference_counts: referenceCounts } : {}),
        ...(retryAfterSeconds
          ? { retry_after_seconds: retryAfterSeconds }
          : {}),
        ...(bucket ? { bucket } : {}),
        ...(remediation ? { remediation } : {}),
        ...(trackedStatus ? { tracked_status: trackedStatus } : {}),
        ...solanaExtras,
      };
    })();

    if (clientError) {
      this.logger.error(
        clientErrorLogLine(request.method, safeUrl, clientError),
      );
    } else {
      this.logger.error(
        `${request.method} ${safeUrl} → ${status}: ${
          exception instanceof Error ? exception.message : String(exception)
        }`,
        exception instanceof Error ? exception.stack : undefined,
      );
    }

    response.status(status).json({
      statusCode: status,
      message: safeMessage,
      ...structured,
      timestamp: new Date().toISOString(),
      path: safeUrl,
    });
  }
}
