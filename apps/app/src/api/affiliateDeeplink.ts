import { reportMaintenancePauseFromResponse } from "@mobile/maintenance/maintenanceWrites";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import type { MobileSessionIdentity } from "@mobile/auth/session";

/**
 * Per-user affiliate tracking links.
 *
 * The offer's raw `tracking_link` carries NO user identity — a click through
 * it converts anonymously and the cashback cannot attribute to the buyer.
 * `POST /affiliate/tracking-link` dispatches to the offer's verified network and
 * mints a per-user link with `aff_sub=user_id:<mongoId>` baked in server-side;
 * Involve echoes aff_sub into conversion postbacks, which is how the API
 * credits the purchase to the user.
 *
 * Returns null on ANY problem. Shop Detail treats null as fail-closed and
 * stays on GoGoCash (Stay / retry / Review Terms) — it never opens an
 * unattributed merchant URL. GoGoLink retains its existing explicit
 * product-link fallback behavior.
 */
function credentialFreeHttpUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (
      (url.protocol !== "https:" && url.protocol !== "http:") ||
      url.username ||
      url.password
    ) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

// A backend mint (POST /affiliate/tracking-link) can chain auth + a 401 refresh
// + a retried provider call (PROVIDER_TIMEOUT_MS = 20s each on the API since #1809), so it
// may run for tens of seconds when the affiliate provider is slow or offline.
// `openMerchantUrl` awaits this promise before opening the merchant, so with no
// client cap the redirect hangs ("takes a long time to open Lazada"). Stop
// awaiting after `timeoutMs` and return null; the caller then applies its own
// disclosed fallback policy.
//
// This cap is deliberately BELOW the API's budget rather than above it. The
// abandoned mint still completes and persists server-side — the destination
// cache is read before any provider call, and in-flight mints coalesce — so the
// member's "Try again" is a cache read rather than a second provider unique.
// Giving up early and offering a cheap retry beats blocking the redirect for
// the API's multi-request worst case (tens of seconds).
//
// Tunable trade-off: higher = fewer retry prompts on a slow first mint, lower =
// snappier redirect. Retune from the `affiliate_mint_fallback:timeout` rate,
// not from intuition — and note the overlay no longer imposes a floor of its
// own (REDIRECT_MIN_DURATION_MS is gone; it stays open until the member
// chooses), so this constant alone decides when the member sees the wall.
const DEFAULT_MINT_TIMEOUT_MS = 2500;

/**
 * #1331 — how long we keep the activation overlay up, in total, waiting for a
 * mint the API told us is still running.
 *
 * The 2500ms cap above bounds ONE request, which is all the mint used to be: a
 * slow provider therefore hit the wall even though the server-side mint went on
 * to succeed a second later. `POST /affiliate/tracking-link` now answers
 * `{ pending: true }` (202) instead of making us wait, and the member's real
 * budget is this deadline — generous enough to cover an uncached Involve round
 * trip (auth + /deeplink/generate, ~20s each at worst) rather than a guess about
 * it. The overlay stays in its "Securing your cashback tracking link" state
 * throughout, so the wait is disclosed rather than silent.
 *
 * Only reached when the API says the mint is in flight; a cache hit or a warm
 * mint still returns on the first call and never polls.
 */
const DEFAULT_MINT_POLL_DEADLINE_MS = 20_000;

/** Gap between status reads. Cheap (cache-only) but not free — the API gives the poll its own rate-limit budget. */
const MINT_POLL_INTERVAL_MS = 750;

/** Per-status-request cap, so one stalled poll cannot swallow the whole deadline. */
const MINT_STATUS_TIMEOUT_MS = 5_000;

/**
 * The API's "still minting" answer. Carried in the BODY, not just as a 202,
 * because the shared client discards the status on any 2xx — so a status-only
 * signal would read as a successful mint with a missing link.
 */
type MintResponseBody = { deeplink?: string; pending?: boolean };

function isPendingMint(body: MintResponseBody | null | undefined): boolean {
  return body?.pending === true && !body?.deeplink;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Why a mint returned null instead of a user-owned tracking link. Surfaced
 * so lost attribution is measurable: "provider down" and "user not signed
 * in" are both a null return, but only one of them is a bug worth paging
 * about. Callers stay fail-closed; they do not open the raw tracking_link.
 */
export type MintFallbackReason =
  | "missing_auth"
  | "missing_ids"
  | "unauthorized"
  | "terms_required"
  | "rate_limited"
  | "destination_mismatch"
  | "server_error"
  /**
   * The program itself cannot be activated — the provider returned 422, which the
   * API raises as `PROVIDER_PROGRAM_UNAVAILABLE` for a disabled offer or one with
   * no reviewed merchant domains.
   *
   * #1817: this used to fall through to `http_error`, which classifies as
   * `provider` and IS retryable, so the member saw "did not activate in time —
   * trying again usually works" above a button that could never succeed. The
   * signal existed at the boundary the whole time; only this mapping was missing.
   */
  | "offer_unavailable"
  | "quota_rationed"
  | "http_error"
  | "timeout"
  | "network_error"
  | "invalid_url";

/**
 * Extra diagnostic detail for a mint fallback.
 *
 * `reason` already buckets the failure, but a fail-closed caller sends the raw
 * fallback to error tracking, and there "server_error" alone cannot tell a
 * provider outage (503 reservation lock) apart from a one-off upstream 500. The
 * HTTP status is the missing signal — the app-side capture never recorded it,
 * so a production 503 surfaced only as a manually-filed bug. Present only for
 * HTTP-status-derived reasons; timeout / network / auth / url reasons have no
 * status to report.
 *
 * `code` is the API's own error `code` (e.g. `RATE_LIMITED`,
 * `PROVIDER_RATE_LIMITED`). It disambiguates statuses that two different layers
 * both return: a 429 is our own per-member RateLimitGuard (`RATE_LIMITED`) OR
 * Involve's provider cap surfaced by the API (`PROVIDER_RATE_LIMITED`), and the
 * bare status cannot tell them apart — yet the fix for each is opposite (widen
 * our own budget vs page about the provider). Only the shared authenticated
 * client attaches it (validated safe on the way in); the raw-fetch test seam and
 * non-HTTP failures have no code to report.
 */
export type MintFallbackDetail = {
  /** Upstream HTTP status that produced this fallback, when the mint got one. */
  status?: number;
  /** API error `code` for this fallback, when the mint got one. */
  code?: string;
  /**
   * For a 429 from our own RateLimitGuard: which bucket rejected — `principal`
   * (per-member cap), `client` (per edge/IP ceiling), or `client-fallback` (all
   * members collapsed into one bucket because the principal went missing). This
   * is what makes a self-inflicted 429 decidable in telemetry instead of a
   * hypothesis: a per-member cap is a tuning problem, a shared bucket is a bug.
   */
  bucket?: string;
  /**
   * `retry_after_seconds` the guard returned — the window the caller must wait
   * out. Recorded so a re-tap can be told to back off on the server's clock
   * rather than re-firing straight into the same wall.
   */
  retryAfterSeconds?: number;
};

export type AffiliateNetworkSource =
  | "involve"
  | "optimise"
  | "accesstrade"
  | "impact";

export type CatalogOfferSource = AffiliateNetworkSource | "manual";

/**
 * Mint identity is network-scoped. Unknown / manual rows stay on Involve so a
 * missing `source` cannot mint against Impact/Optimise ids by accident.
 */
export function affiliateMintSource(
  source: string | undefined | null,
): AffiliateNetworkSource {
  if (
    source === "optimise" ||
    source === "accesstrade" ||
    source === "impact"
  ) {
    return source;
  }
  return "involve";
}

export function catalogOfferSource(
  source: string | undefined | null,
): CatalogOfferSource | undefined {
  if (
    source === "involve" ||
    source === "optimise" ||
    source === "manual" ||
    source === "accesstrade" ||
    source === "impact"
  ) {
    return source;
  }
  return undefined;
}

class MintTimeoutError extends Error {
  constructor() {
    super("Affiliate mint timed out");
    this.name = "MintTimeoutError";
  }
}

class XtraClickTimeoutError extends Error {
  constructor() {
    super("Xtra click registration timed out");
    this.name = "XtraClickTimeoutError";
  }
}

// #1359 — a 428 is `TERMS_REACCEPTANCE_REQUIRED`, the only 428 the API emits
// (`terms-acceptance.guard.ts`, `legal-document.service.ts`). It landed in the
// `http_error` catch-all, whose fingerprint is deliberately bare, so the issue
// reached PostHog as `affiliate_mint_fallback:http_error` with no way to tell a
// consent gate from a 400 or a 404. It gets its own reason for the same purpose
// 401 and 429 do: the remedy is the member accepting the current Terms, not an
// engineer debugging the mint.
function fallbackReasonForStatus(status: number): MintFallbackReason {
  if (status === 401) return "unauthorized";
  if (status === 428) return "terms_required";
  if (status === 429) return "rate_limited";
  // 422 is the API's PROVIDER_PROGRAM_UNAVAILABLE — a disabled offer, or one with
  // no reviewed merchant domains. Permanent for this offer, so it must not be
  // retryable (#1817). 404 (`provider_offer_not_found`) is deliberately NOT
  // included: a stale offer id can resolve on a refreshed catalogue, so treating
  // it as permanent would abandon a mint that could still succeed.
  if (status === 422) return "offer_unavailable";
  if (status >= 500) return "server_error";
  return "http_error";
}

/**
 * Product-targeted mints have one terminal provider contract failure that a
 * bare 422 cannot identify. Preserve the API code so GoGoLink can keep the
 * member in-app with an actionable, non-retryable reason instead of reporting
 * a generic HTTP failure.
 */
export function mintFallbackReasonForHttpError(
  status: number,
  code?: string,
): MintFallbackReason {
  if (status === 422 && code === "AFFILIATE_DESTINATION_UNVERIFIED") {
    return "destination_mismatch";
  }
  if (status === 422 && code === "INVOLVE_MINT_QUOTA_RATIONED") {
    return "quota_rationed";
  }
  if (
    (status === 400 || status === 422) &&
    (code === "OFFER_NOT_AVAILABLE" ||
      code === "OFFER_NOT_ACTIVE" ||
      code === "OFFER_MANUAL_NO_PROVIDER" ||
      code === "MINT_IDENTITY_INVALID" ||
      // #3054 — the offer's admin-set Shop now page is invalid or off its
      // merchant domains: a catalogue fault the member cannot retry past.
      code === "SHOP_NOW_PAGE_REFUSED")
  ) {
    return "offer_unavailable";
  }
  return fallbackReasonForStatus(status);
}

function readHttpStatus(error: unknown): number | null {
  if (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof error.status === "number" &&
    error.status > 0
  ) {
    return error.status;
  }
  return null;
}

// The API's error `code` is a screaming-snake-case constant (ApiError already
// validated it against the same shape). Re-validate defensively before it rides
// into telemetry + a $exception_fingerprint: the fingerprint groups issues, so
// an unexpected free-form string would balloon issue cardinality. Anything that
// doesn't match is dropped rather than forwarded.
const SAFE_MINT_FALLBACK_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

function readApiErrorCode(error: unknown): string | undefined {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof (error as { code?: unknown }).code === "string"
  ) {
    const code = (error as { code: string }).code;
    return SAFE_MINT_FALLBACK_CODE.test(code) ? code : undefined;
  }
  return undefined;
}

// Server-controlled bucket labels only, re-validated for the same reason the
// code is: it rides into a telemetry property, so an unexpected free-form string
// must be dropped rather than forwarded. ApiError already validated it, and the
// raw-fetch test seam can inject one directly.
const SAFE_MINT_FALLBACK_BUCKET = /^[a-z][a-z-]{0,31}(:[a-z][a-z-]{0,31})?$/;

/**
 * Read the rate-limit metadata a 429 carries (`ApiError.bucket` /
 * `ApiError.retryAfterSeconds`, or the same fields assigned onto the raw-fetch
 * seam's error). Both optional — a 429 from an edge/WAF that never reached our
 * guard carries neither, which is itself the signal that it wasn't our limiter.
 */
function readMintRateLimitMeta(error: unknown): {
  bucket?: string;
  retryAfterSeconds?: number;
} {
  if (typeof error !== "object" || error === null) return {};
  const source = error as { bucket?: unknown; retryAfterSeconds?: unknown };
  const bucket =
    typeof source.bucket === "string" &&
    SAFE_MINT_FALLBACK_BUCKET.test(source.bucket)
      ? source.bucket
      : undefined;
  const retryAfterSeconds =
    typeof source.retryAfterSeconds === "number" &&
    Number.isFinite(source.retryAfterSeconds) &&
    source.retryAfterSeconds > 0
      ? source.retryAfterSeconds
      : undefined;
  return {
    ...(bucket !== undefined ? { bucket } : {}),
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
  };
}

/**
 * Which layer rate-limited a mint, derived from the API's error `code`.
 *
 * A 429 is the one status the bare number cannot triage: it is our own per-member
 * RateLimitGuard (`RATE_LIMITED`) OR Involve's provider cap that the API forwards
 * (`PROVIDER_RATE_LIMITED`), and collapsing both into one error-tracking issue
 * made it untriageable — self-inflicted throttling of a legit member and a real
 * provider outage looked identical. Folding this origin into the fingerprint
 * splits them into issues that resolve independently, so the next occurrence says
 * whether to widen our own budget ("self") or page about the provider ("provider").
 *
 * Deliberately narrow to the two 429 codes. Other reasons (e.g. `server_error`)
 * already carry the disambiguating HTTP status (#1215), so widening this to every
 * `PROVIDER_*` code would silently re-group those existing issues. Returns null
 * for anything else, leaving the fingerprint unchanged.
 */
export function mintFallbackOrigin(
  code: string | undefined,
): "self" | "provider" | null {
  if (code === "RATE_LIMITED") return "self";
  if (code === "PROVIDER_RATE_LIMITED") return "provider";
  return null;
}

/**
 * The stable `$exception_fingerprint` for a mint fallback.
 *
 * PostHog groups issues by this string, so it has to separate causes whose
 * remedies differ — otherwise one resolved issue is reopened by an unrelated
 * failure and nothing is actionable. Two reasons need splitting:
 *
 * `rate_limited` splits by which layer throttled (#1243): our own
 * RateLimitGuard (`self`) vs Involve's cap (`provider`), whose fixes are
 * opposite. A 429 with no recognizable code becomes `unknown` rather than
 * falling back to bare — bare is byte-identical to what pre-#1244 builds
 * emitted, so a new "the 429 never reached Nest" incident would masquerade as
 * a stale build.
 *
 * `server_error` splits by HTTP status (#1262), because it spans three
 * unrelated causes: 500 is a genuine internal fault or an upstream failure
 * leaking through unmapped, 502 is a provider rejection, and 503 is the
 * `provider_started` reservation fence that needs
 * scripts/reconcile-affiliate-mint-reservations.cjs. The status was already
 * carried as context and the intent was recorded in #1215, but the grouping
 * key ignored it, so all three shared one issue.
 *
 * Every other reason keeps its bare fingerprint. Widening this further would
 * silently re-group existing issues, which is the failure it exists to prevent.
 */
export function mintFallbackFingerprint(
  reason: MintFallbackReason,
  detail?: MintFallbackDetail,
): string {
  const base = `affiliate_mint_fallback:${reason}`;
  if (reason === "rate_limited") {
    return `${base}:${mintFallbackOrigin(detail?.code) ?? "unknown"}`;
  }
  if (reason === "server_error" && Number.isInteger(detail?.status)) {
    return `${base}:${detail?.status}`;
  }
  return base;
}

/**
 * Whether a mint fallback should open / reopen a PostHog Error Tracking issue.
 *
 * Fail-closed click-out still always records `affiliate_link_failed` analytics.
 * Error Tracking is reserved for causes that need ops or a code fix:
 * provider/server faults, offer misconfig, URL defects. Member/device outcomes
 * (offline, timeout, unsigned-in, Terms gate, our own rate limit) were flooding
 * Error Tracking with issues that have no stack to fix.
 */
export function shouldReportMintFallbackException(
  reason: MintFallbackReason,
  detail?: MintFallbackDetail,
): boolean {
  switch (reason) {
    case "network_error":
    case "timeout":
    case "terms_required":
    case "missing_auth":
    case "unauthorized":
      return false;
    case "quota_rationed":
      // #2258 — expected once the rolling generate cap is rationing. Ops
      // already get the 70% warning email; Error Tracking would just flood.
      return false;
    case "rate_limited":
      // Self = member hit our RateLimitGuard (expected UX). Provider = Involve
      // cap (ops). Unknown still pages so a missing code does not go dark.
      return mintFallbackOrigin(detail?.code) !== "self";
    case "missing_ids":
    case "destination_mismatch":
    case "server_error":
    case "offer_unavailable":
    case "http_error":
    case "invalid_url":
      return true;
    default: {
      const _exhaustive: never = reason;
      return _exhaustive;
    }
  }
}

/**
 * Bound on the click registration.
 *
 * This gates the Xtra redirect because the server receipt is what makes the
 * later conversion payable. The timeout keeps a stalled auth/network request
 * from holding the activation overlay forever; null keeps the exit closed.
 */
const DEFAULT_XTRA_CLICK_TIMEOUT_MS = 10_000;

/**
 * Tell the API we sent this user out to an Involve Xtra shop.
 *
 * The Xtra flow deliberately never mints (#711 REQ-ATTR-1 — the
 * /deeplink/generate cap), so the API has no record that the click happened. Its
 * postback attribution gate reads a missing record as an unattributable claim
 * and quarantines the conversion, which costs the member their cashback. This
 * call supplies the missing evidence and must complete before navigation.
 *
 * Sends only `offer_id`. The owner is derived server-side from the bearer token —
 * a client-named user would let a caller pre-authorise attribution for someone
 * else, which is the forgery the quarantine exists to stop.
 *
 * Runtime uses the shared authenticated client (fresh backend-session read,
 * one refresh retry, session cleanup on a real authenticated 401).
 * A frozen `accessToken` snapshot + raw fetch is the unit-test/legacy seam only —
 * that path 401s after the backend JWT expires while the UI still looks signed
 * in, which silently quarantines the member's cashback.
 *
 * Returns the server-decorated per-user link. The server derives both the
 * receipt owner and `aff_sub` from the same verified bearer token, preventing
 * legacy sessions without a local account id from opening a guest-attributed
 * link beside a member-owned receipt. Returns null on failure.
 */
export async function registerXtraClick({
  accessToken,
  apiUrl,
  fetchImpl,
  offerId,
  onFallback,
  xtraShopId,
  requestIdentity,
  timeoutMs = DEFAULT_XTRA_CLICK_TIMEOUT_MS,
}: {
  /** Required only with the injected raw-fetch test seam. Runtime uses shared auth. */
  accessToken?: string;
  apiUrl: string;
  /**
   * #1390 — why this exists, given the function already returns null.
   *
   * "Null" is not a cause. Without it the only thing Shop Detail could report
   * for an Xtra click-out was its hardcoded `network_error`, which
   * `mintFailureKind` classes `transient` — retryable. A member behind a 428
   * Terms gate therefore got "Trying again usually works" over a Try again
   * button that re-fired the same refusal forever, on the same screen #1402
   * gave a consent wall. The two sibling mint paths have carried this since
   * #1215; this branch was simply never given one.
   */
  onFallback?: (
    reason: MintFallbackReason,
    detail?: MintFallbackDetail,
  ) => void;
  /**
   * Unit-test/legacy seam. Production callers omit this so requests flow through
   * the shared authenticated client (fresh session read, one auth retry, and
   * session cleanup on a real 401).
   */
  fetchImpl?: typeof fetch;
  offerId: number | undefined;
  /** Exact Involve Xtra shop row whose pre-minted link must be opened. */
  xtraShopId: number | undefined;
  requestIdentity?: MobileSessionIdentity;
  /** Abort and resolve false after this many ms so the request cannot hang forever. */
  timeoutMs?: number;
}): Promise<string | null> {
  // A logged-out click has no account to credit, so there is nothing to record —
  // the API buckets it as aff_sub=user_id:guest either way.
  if (!offerId || !xtraShopId) return null;
  // Explicit fetch injection retains deterministic unit coverage. Runtime
  // click-outs use getSharedMobileApiClient instead of a session snapshot, so
  // expired tokens receive the same retry/logout behavior as every other API.
  if (fetchImpl && !accessToken) return null;
  if (!fetchImpl && !requestIdentity) return null;

  const controller = new AbortController();
  let abortTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const registration = fetchImpl
      ? fetchImpl(`${apiUrl}/involve/xtra-click`, {
          body: JSON.stringify({ offer_id: offerId, shop_id: xtraShopId }),
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          method: "POST",
          signal: controller.signal,
        }).then(async (response) => {
          reportMaintenancePauseFromResponse(response);
          if (!response?.ok) return null;
          const body = (await response.json()) as { deeplink?: unknown };
          return credentialFreeHttpUrl(body?.deeplink);
        })
      : (async () => {
          const client = await getSharedMobileApiClient(apiUrl);
          if (!client) return null;
          const body = await client.post<{ deeplink?: unknown }>(
            "/involve/xtra-click",
            { offer_id: offerId, shop_id: xtraShopId },
            undefined,
            {
              expectedSessionIdentity: requestIdentity,
              signal: controller.signal,
            },
          );
          return credentialFreeHttpUrl(body?.deeplink);
        })();

    // Aborting the controller alone cannot bound this. On the shared-client path
    // the session-store read, the consent id and the Firebase token refresh all
    // resolve *before* a fetch exists to abort, so a stall there would leave this
    // promise pending forever and the caller's `.then` would never run — the
    // silently-unreported lost attribution the timeout exists to prevent. Race a
    // settling timeout instead, as mintUserTrackingLink does.
    const timeout = new Promise<never>((_resolve, reject) => {
      abortTimer = setTimeout(() => {
        controller.abort();
        reject(new XtraClickTimeoutError());
      }, timeoutMs);
    });

    return await Promise.race([registration, timeout]);
  } catch (error) {
    // #1390 — classify before discarding. Deliberately the same ladder as
    // `activateManualTrackingLink`: all three mint paths feed one
    // `reportMintFallback`, so a status that classified differently here would
    // make the member's wall depend on which branch the shop happened to take.
    const status = readHttpStatus(error);
    if (status !== null) {
      const code = readApiErrorCode(error);
      const { bucket, retryAfterSeconds } = readMintRateLimitMeta(error);
      onFallback?.(fallbackReasonForStatus(status), {
        status,
        ...(code ? { code } : {}),
        ...(bucket ? { bucket } : {}),
        ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
      });
    } else if (
      error instanceof XtraClickTimeoutError ||
      (error as { name?: string })?.name === "AbortError"
    ) {
      onFallback?.("timeout");
    } else {
      onFallback?.("network_error");
    }
    // Still never rethrows: this runs unawaited during a navigation, where an
    // unhandled rejection would crash a screen already going away.
    return null;
  } finally {
    if (abortTimer) {
      clearTimeout(abortTimer);
    }
  }
}

/**
 * Activate an admin-curated offer that already owns a publisher tracking link.
 *
 * Manual catalogue ids are synthetic and must never be sent to Involve's
 * `/deeplink/generate`. The API resolves the stored link, decorates it with the
 * authenticated member + a durable activation receipt, and returns only the
 * safe tracked URL.
 */
export async function activateManualTrackingLink({
  accessToken,
  apiUrl,
  fetchImpl,
  offerId,
  onFallback,
  requestIdentity,
  timeoutMs = DEFAULT_MINT_TIMEOUT_MS,
}: {
  accessToken?: string;
  apiUrl: string;
  fetchImpl?: typeof fetch;
  offerId: number | undefined;
  onFallback?: (
    reason: MintFallbackReason,
    detail?: MintFallbackDetail,
  ) => void;
  requestIdentity?: MobileSessionIdentity;
  timeoutMs?: number;
}): Promise<string | null> {
  if (!offerId) {
    onFallback?.("missing_ids");
    return null;
  }
  if (fetchImpl && !accessToken) {
    onFallback?.("missing_auth");
    return null;
  }
  if (!fetchImpl && !requestIdentity) {
    onFallback?.("missing_auth");
    return null;
  }

  const controller = new AbortController();
  let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const body = { offer_id: offerId };
    const activationRequest = fetchImpl
      ? fetchImpl(`${apiUrl}/involve/manual-click`, {
          body: JSON.stringify(body),
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          method: "POST",
          signal: controller.signal,
        }).then(async (response) => {
          reportMaintenancePauseFromResponse(response);
          if (!response.ok) {
            throw Object.assign(
              new Error(
                `Manual offer activation failed with status ${response.status}`,
              ),
              { status: response.status },
            );
          }
          return (await response.json()) as { deeplink?: string };
        })
      : (async () => {
          const client = await getSharedMobileApiClient(apiUrl);
          if (!client) {
            throw Object.assign(new Error("No session store is available"), {
              code: "MISSING_AUTH",
            });
          }
          return client.post<{ deeplink?: string }>(
            "/involve/manual-click",
            body,
            undefined,
            {
              expectedSessionIdentity: requestIdentity,
              signal: controller.signal,
            },
          );
        })();

    const timeout = new Promise<never>((_resolve, reject) => {
      timeoutTimer = setTimeout(() => {
        controller.abort();
        reject(new MintTimeoutError());
      }, timeoutMs);
    });
    const response = await Promise.race([activationRequest, timeout]);
    const safe = credentialFreeHttpUrl(response?.deeplink);
    if (!safe) {
      onFallback?.("invalid_url");
      return null;
    }
    return safe;
  } catch (error) {
    const status = readHttpStatus(error);
    if (status !== null) {
      // Carry the API error `code` for the same reason mintUserTrackingLink
      // does (#1243): this path shares Shop Detail's fingerprint emitter, and
      // without the code a 429 from /involve/manual-click's RateLimitGuard is
      // indistinguishable from an Involve provider cap in error tracking.
      const code = readApiErrorCode(error);
      const { bucket, retryAfterSeconds } = readMintRateLimitMeta(error);
      onFallback?.(mintFallbackReasonForHttpError(status, code), {
        status,
        ...(code ? { code } : {}),
        ...(bucket ? { bucket } : {}),
        ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
      });
    } else if (
      error instanceof MintTimeoutError ||
      (error as { name?: string })?.name === "AbortError"
    ) {
      onFallback?.("timeout");
    } else if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "MISSING_AUTH"
    ) {
      onFallback?.("missing_auth");
    } else {
      onFallback?.("network_error");
    }
    return null;
  } finally {
    if (timeoutTimer) clearTimeout(timeoutTimer);
  }
}

/**
 * #1331 — read the mint's status until the link lands or the deadline passes.
 *
 * `POST /affiliate/tracking-link/status` is a cache-only observation: it never
 * calls the provider, advances a reservation, or records a click, so it is safe
 * to call repeatedly. Identity comes from the bearer token server-side, so this
 * can only ever surface the member's own link.
 *
 * Returns the deeplink once ready, or null when the deadline passes with the
 * mint still pending — the caller reports that as the retryable `timeout`, and
 * by then the abandoned server-side mint has usually populated the cache, so the
 * member's "Try again" is a cache read.
 *
 * Errors are NOT swallowed: a 428 consent gate or a 503 fence must reach the
 * caller's classification ladder rather than look like a slow mint.
 */
async function pollMintedTrackingLink({
  accessToken,
  apiUrl,
  body,
  deadlineMs,
  fetchImpl,
  requestIdentity,
}: {
  accessToken?: string;
  apiUrl: string;
  body: {
    deeplink: string;
    merchant_id: number;
    offer_id: number;
    source: AffiliateNetworkSource;
  };
  deadlineMs: number;
  fetchImpl?: typeof fetch;
  requestIdentity?: MobileSessionIdentity;
}): Promise<string | null> {
  const giveUpAt = Date.now() + deadlineMs;

  while (Date.now() < giveUpAt) {
    // Wait first: the mint was started microseconds ago by the request that
    // answered `pending`, so an immediate read would always miss.
    await delay(Math.min(MINT_POLL_INTERVAL_MS, giveUpAt - Date.now()));
    if (Date.now() >= giveUpAt) break;

    const controller = new AbortController();
    let abortTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      const request = fetchImpl
        ? fetchImpl(`${apiUrl}/affiliate/tracking-link/status`, {
            body: JSON.stringify(body),
            headers: {
              Accept: "application/json",
              Authorization: `Bearer ${accessToken}`,
              "Content-Type": "application/json",
            },
            method: "POST",
            signal: controller.signal,
          }).then(async (response) => {
            reportMaintenancePauseFromResponse(response);
            if (!response.ok) {
              throw Object.assign(
                new Error(
                  `Affiliate mint status failed with status ${response.status}`,
                ),
                { status: response.status },
              );
            }
            return (await response.json()) as MintResponseBody;
          })
        : (async () => {
            const client = await getSharedMobileApiClient(apiUrl);
            if (!client) {
              throw Object.assign(new Error("No session store is available"), {
                code: "MISSING_AUTH",
              });
            }
            return client.post<MintResponseBody>(
              "/affiliate/tracking-link/status",
              body,
              undefined,
              {
                expectedSessionIdentity: requestIdentity,
                signal: controller.signal,
              },
            );
          })();

      // Same settling-timeout shape the mint uses: on the shared-client path the
      // session read and token refresh resolve before a fetch exists to abort,
      // so aborting alone cannot bound this.
      const timeout = new Promise<never>((_resolve, reject) => {
        abortTimer = setTimeout(
          () => {
            controller.abort();
            reject(new MintTimeoutError());
          },
          Math.min(MINT_STATUS_TIMEOUT_MS, Math.max(1, giveUpAt - Date.now())),
        );
      });

      const status = await Promise.race([request, timeout]);
      if (typeof status?.deeplink === "string" && status.deeplink.trim()) {
        return status.deeplink;
      }
    } catch (error) {
      // One slow or aborted status read is not a failed mint — keep polling
      // until the member's deadline. Anything with a real HTTP status IS
      // terminal (consent gate, provider fence) and belongs to the caller.
      if (
        !(error instanceof MintTimeoutError) &&
        (error as { name?: string })?.name !== "AbortError"
      ) {
        throw error;
      }
    } finally {
      if (abortTimer) clearTimeout(abortTimer);
    }
  }

  return null;
}

export async function mintUserTrackingLink({
  accessToken,
  apiUrl,
  deeplink,
  fetchImpl,
  merchantId,
  offerId,
  onFallback,
  requestIdentity,
  source = "involve",
  timeoutMs = DEFAULT_MINT_TIMEOUT_MS,
  pollDeadlineMs = DEFAULT_MINT_POLL_DEADLINE_MS,
}: {
  /** Required only with the injected raw-fetch test seam. Runtime uses shared auth. */
  accessToken?: string;
  apiUrl: string;
  /** Optional target page (GoGoLink's pasted product URL); "" for shop-level. */
  deeplink: string;
  /**
   * Unit-test/legacy seam. Production callers omit this so requests flow through
   * the shared authenticated client (fresh session read, one auth retry, and
   * session cleanup on a real 401).
   */
  fetchImpl?: typeof fetch;
  merchantId: number | undefined;
  offerId: number | undefined;
  /**
   * Reports why a mint fell back to null, for observability. Optional and
   * additive. `detail.status` carries the upstream HTTP status when the failure
   * was an HTTP error, so a fail-closed caller can record which 5xx blocked the
   * click-out instead of just the coarse reason bucket.
   */
  onFallback?: (
    reason: MintFallbackReason,
    detail?: MintFallbackDetail,
  ) => void;
  requestIdentity?: MobileSessionIdentity;
  /** Affiliate network owning the catalog row; numeric ids are network-scoped. */
  source?: AffiliateNetworkSource;
  /** Abort the mint + return null after this many ms so the redirect never hangs. */
  timeoutMs?: number;
  /**
   * Total budget for a mint the API reported as still running (#1331). Bounds the
   * status poll, NOT the initial request — `timeoutMs` still does that.
   */
  pollDeadlineMs?: number;
}): Promise<string | null> {
  if (!offerId || !merchantId) {
    onFallback?.("missing_ids");
    return null;
  }

  // Explicit fetch injection retains deterministic unit coverage. Runtime
  // click-outs use getSharedMobileApiClient instead of a session snapshot, so
  // expired tokens receive the same retry/logout behavior as every other API.
  if (fetchImpl && !accessToken) {
    onFallback?.("missing_auth");
    return null;
  }
  if (!fetchImpl && !requestIdentity) {
    onFallback?.("missing_auth");
    return null;
  }

  const controller = new AbortController();
  let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const body = {
      deeplink,
      merchant_id: merchantId,
      offer_id: offerId,
      source,
    };
    const mintRequest = fetchImpl
      ? fetchImpl(`${apiUrl}/affiliate/tracking-link`, {
          body: JSON.stringify(body),
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          method: "POST",
          signal: controller.signal,
        }).then(async (response) => {
          reportMaintenancePauseFromResponse(response);
          if (!response.ok) {
            throw Object.assign(
              new Error(`Affiliate mint failed with status ${response.status}`),
              { status: response.status },
            );
          }
          return (await response.json()) as MintResponseBody;
        })
      : (async () => {
          const client = await getSharedMobileApiClient(apiUrl);
          if (!client) {
            throw Object.assign(new Error("No session store is available"), {
              code: "MISSING_AUTH",
            });
          }
          const runPost = () =>
            client.post<MintResponseBody>(
              "/affiliate/tracking-link",
              body,
              undefined,
              {
                expectedSessionIdentity: requestIdentity,
                signal: controller.signal,
              },
            );
          try {
            return await runPost();
          } catch (firstError) {
            // #3406 — Android LINE LIFF WebView can drop the POST right after
            // a 204 preflight before the request ever reaches the API. Retry
            // once automatically when no HTTP status arrived and the request
            // has not been aborted.
            if (
              readHttpStatus(firstError) === null &&
              !controller.signal.aborted &&
              (firstError as { name?: string })?.name !== "AbortError" &&
              (firstError as { code?: string })?.code !== "MISSING_AUTH"
            ) {
              return await runPost();
            }
            throw firstError;
          }
        })();

    const timeout = new Promise<never>((_resolve, reject) => {
      timeoutTimer = setTimeout(() => {
        controller.abort();
        reject(new MintTimeoutError());
      }, timeoutMs);
    });
    const doc = await Promise.race([mintRequest, timeout]);

    // #1331 — the mint request has settled, so disarm its abort timer. Left
    // armed it would fire mid-poll and abort the controller (and the shared
    // client's session) out from under the status reads below.
    if (timeoutTimer) {
      clearTimeout(timeoutTimer);
      timeoutTimer = undefined;
    }

    // The API is still minting: hold the activation overlay and poll the
    // cache-only status read instead of walling the member at `timeoutMs`.
    if (isPendingMint(doc)) {
      const polled = await pollMintedTrackingLink({
        accessToken,
        apiUrl,
        body,
        deadlineMs: pollDeadlineMs,
        fetchImpl,
        requestIdentity,
      });
      if (polled === null) {
        // Deadline reached with the mint still in flight. Retryable on purpose:
        // the server-side mint usually lands moments later, making "Try again" a
        // cache read rather than a second provider unique.
        onFallback?.("timeout");
        return null;
      }
      const safePolled = credentialFreeHttpUrl(polled);
      if (!safePolled) {
        onFallback?.("invalid_url");
        return null;
      }
      return safePolled;
    }

    const safe = credentialFreeHttpUrl(doc?.deeplink);
    if (!safe) {
      onFallback?.("invalid_url");
      return null;
    }
    return safe;
  } catch (error) {
    const status = readHttpStatus(error);
    if (status !== null) {
      const code = readApiErrorCode(error);
      // Carry the API error `code` alongside the status so a 429 is triageable:
      // our own RateLimitGuard (RATE_LIMITED) and Involve's provider cap
      // (PROVIDER_RATE_LIMITED) both surface as 429 and must not share an issue.
      // The bucket + retry-after further pin WHICH of our buckets rejected, so a
      // per-member cap is distinguishable from a shared-budget defect (#1243).
      const { bucket, retryAfterSeconds } = readMintRateLimitMeta(error);
      // #2254 — classify WITH the code, as `activateManualTrackingLink` has
      // since #1410. This is the path that calls the endpoint raising
      // AFFILIATE_DESTINATION_UNVERIFIED, so classifying on status alone filed
      // an unverified product destination as a plain `offer_unavailable` and
      // made it uncountable against the disabled offers already in that bucket.
      onFallback?.(mintFallbackReasonForHttpError(status, code), {
        status,
        ...(code ? { code } : {}),
        ...(bucket ? { bucket } : {}),
        ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
      });
    } else if (
      error instanceof MintTimeoutError ||
      (error as { name?: string })?.name === "AbortError"
    ) {
      onFallback?.("timeout");
    } else if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "MISSING_AUTH"
    ) {
      onFallback?.("missing_auth");
    } else {
      onFallback?.("network_error");
    }
    return null;
  } finally {
    if (timeoutTimer) {
      clearTimeout(timeoutTimer);
    }
  }
}
