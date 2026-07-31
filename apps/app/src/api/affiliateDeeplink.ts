import { GUEST_AFF_SUB_ID } from "@gogocash/contracts";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";

/**
 * Per-user affiliate tracking links.
 *
 * The offer's raw `tracking_link` carries NO user identity — a click through
 * it converts anonymously and the cashback cannot attribute to the buyer.
 * `POST /involve/create-affiliate` (the same endpoint production web uses)
 * mints a per-user link with `aff_sub=user_id:<mongoId>` baked in server-side;
 * Involve echoes aff_sub into conversion postbacks, which is how the API
 * credits the purchase to the user.
 *
 * Returns null on ANY problem. Shop Detail treats null as fail-closed and asks
 * before opening an unattributed URL; GoGoLink retains its existing explicit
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

// A backend mint (POST /involve/create-affiliate) can chain auth + a 401 refresh
// + a retried provider call (PROVIDER_TIMEOUT_MS = 10s each on the API), so it
// may run for tens of seconds when the affiliate provider is slow or offline.
// The Shop Now overlay only covers ~2.5s (REDIRECT_MIN_DURATION_MS) and
// `openMerchantUrl` awaits this promise before opening the merchant — so with no
// client cap the redirect hangs ("takes a long time to open Lazada"). Stop
// awaiting after `timeoutMs` and return null; the caller then applies its own
// disclosed fallback policy. Tunable trade-off: higher = wider attribution
// window, lower = snappier redirect.
const DEFAULT_MINT_TIMEOUT_MS = 2500;

/**
 * Why a mint fell back to the anonymous tracking link. Surfaced so lost
 * attribution is measurable: "provider down" and "user not signed in" are
 * both a null return, but only one of them is a bug worth paging about.
 */
export type MintFallbackReason =
  | "missing_auth"
  | "missing_ids"
  | "unauthorized"
  | "rate_limited"
  | "server_error"
  | "http_error"
  | "timeout"
  | "network_error"
  | "invalid_url";

/**
 * Which click-out path minted (or tried to mint) the link that fell back.
 *
 * `mintUserTrackingLink` backs three different taps — the Shop Now mint, a
 * coupon redirect, and a GoGoLink resolution — so the function alone cannot say
 * which one fired; only the caller knows. `activateManualTrackingLink` is always
 * the manual-activation path. A fail-closed timeout reports no status, so before
 * this the capture could not tell a Shop Now stall from a coupon stall — the tag
 * is what makes the timeout branch triageable.
 */
export type MintCallSite =
  | "shop_mint"
  | "coupon"
  | "manual_activation"
  | "golink";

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
 *
 * `callSite` and `elapsedMs` exist for the status-less reasons the two fields
 * above cannot reach — above all `timeout`. The 2,500 ms `DEFAULT_MINT_TIMEOUT_MS`
 * cap turns any server mint slower than the cap into a `timeout`, whether or not
 * it would have succeeded, so triage first needs which tap stalled (`callSite`)
 * and how long it actually ran (`elapsedMs`) before anyone can judge the cap.
 * `elapsedMs` is wall-clock ms from the first request attempt to the fallback;
 * present only once a request was started (absent on the `missing_ids` /
 * `missing_auth` pre-flight bail-outs). Being continuous it must stay a captured
 * property, never part of a `$exception_fingerprint`.
 */
export type MintFallbackDetail = {
  /** Upstream HTTP status that produced this fallback, when the mint got one. */
  status?: number;
  /** API error `code` for this fallback, when the mint got one. */
  code?: string;
  /** Which click-out path fired this fallback, when the caller tagged it. */
  callSite?: MintCallSite;
  /** Wall-clock ms from request start to fallback, when a request was attempted. */
  elapsedMs?: number;
};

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

function fallbackReasonForStatus(status: number): MintFallbackReason {
  if (status === 401) return "unauthorized";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "server_error";
  return "http_error";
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
 * #711 REQ-ATTR-2 — append the per-user attribution sub-ID to a pre-minted
 * Involve `trackingLink` at click time.
 *
 * Involve Xtra shops ship a shared, already-minted `trackingLink`; reusing it
 * (instead of `POST /involve/create-affiliate` per user per shop) is what keeps
 * the 1,000-unique/30-day `/deeplink/generate` cap untouched (REQ-ATTR-1). The
 * shared link attributes to GoGoCash as publisher but carries no buyer identity,
 * so we append `aff_sub=user_id:<mongoId>` — the exact convention the server bakes
 * in on mint (involve.service `aff_sub: user_id:${user_id}`) and matches back from
 * the conversion postback's `aff_sub1`. The colon is percent-encoded (`%3A`) to
 * mirror the minted links; Involve URL-decodes it before matching.
 *
 * A logged-out user has no account to credit, so a missing/blank `userId` buckets
 * as `aff_sub=user_id:guest` (REQ-OPEN-3 decision, 2026-07-25): no real user has
 * the mongo `_id` "guest", so it can never mis-credit, while still distinguishing
 * guest-driven Xtra volume from truly-unattributed clicks in reporting. A blank
 * `trackingLink` yields "" (nothing to attribute).
 *
 * The sentinel comes from @gogocash/contracts because the API parses it back off
 * the conversion postback to pick a quarantine reason. Nothing in the app ->
 * Involve -> API round trip validates the string, so a rename here would not
 * fail anything — it would silently mis-file guest conversions.
 */
export function appendUserAffSub(
  trackingLink: string,
  userId: string | null | undefined,
): string {
  const link = trackingLink.trim();
  if (!link) return link;
  const id = typeof userId === "string" ? userId.trim() : "";
  const sub = id || GUEST_AFF_SUB_ID;
  const separator = link.includes("?") ? "&" : "?";
  return `${link}${separator}aff_sub=${encodeURIComponent(`user_id:${sub}`)}`;
}

/**
 * Bound on the click registration.
 *
 * Unlike DEFAULT_MINT_TIMEOUT_MS this does NOT gate the redirect — nothing awaits
 * this call — so it can be generous enough for a slow mobile network to succeed.
 * It exists so a request that never settles cannot stay pending forever: while it
 * hangs the caller's `.then` never runs, so a LOST attribution is never reported.
 * Aborting converts that silence into a `false` the caller can log.
 */
const DEFAULT_XTRA_CLICK_TIMEOUT_MS = 10_000;

/**
 * Tell the API we sent this user out to an Involve Xtra shop.
 *
 * The Xtra flow deliberately never mints (#711 REQ-ATTR-1 — the
 * /deeplink/generate cap), so the API has no record that the click happened. Its
 * postback attribution gate reads a missing record as an unattributable claim
 * and quarantines the conversion, which costs the member their cashback. This
 * call supplies the missing evidence. It is NOT part of the redirect: callers
 * fire it alongside the navigation and never await it, because a member must
 * never wait on bookkeeping to reach the merchant.
 *
 * Sends only `offer_id`. The owner is derived server-side from the bearer token —
 * a client-named user would let a caller pre-authorise attribution for someone
 * else, which is the forgery the quarantine exists to stop.
 *
 * Runtime uses the shared authenticated client (fresh session read, Firebase ID
 * token preference on Expo web, one auth retry, session cleanup on a real 401).
 * A frozen `accessToken` snapshot + raw fetch is the unit-test/legacy seam only —
 * that path 401s after the backend JWT expires while the UI still looks signed
 * in, which silently quarantines the member's cashback.
 *
 * Resolves `false` rather than throwing on any failure: this runs unawaited
 * during a navigation, so a rejection would surface as an unhandled crash on a
 * screen already going away. `false` means attribution may be lost, which is
 * worth reporting but never worth losing the sale over.
 */
export async function registerXtraClick({
  accessToken,
  apiUrl,
  fetchImpl,
  offerId,
  timeoutMs = DEFAULT_XTRA_CLICK_TIMEOUT_MS,
}: {
  /** Required only with the injected raw-fetch test seam. Runtime uses shared auth. */
  accessToken?: string;
  apiUrl: string;
  /**
   * Unit-test/legacy seam. Production callers omit this so requests flow through
   * the shared authenticated client (fresh session read, one auth retry, and
   * session cleanup on a real 401).
   */
  fetchImpl?: typeof fetch;
  offerId: number | undefined;
  /** Abort and resolve false after this many ms so the request cannot hang forever. */
  timeoutMs?: number;
}): Promise<boolean> {
  // A logged-out click has no account to credit, so there is nothing to record —
  // the API buckets it as aff_sub=user_id:guest either way.
  if (!offerId) return false;
  // Explicit fetch injection retains deterministic unit coverage. Runtime
  // click-outs use getSharedMobileApiClient instead of a session snapshot, so
  // expired tokens receive the same retry/logout behavior as every other API.
  if (fetchImpl && !accessToken) return false;

  const controller = new AbortController();
  let abortTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const registration = fetchImpl
      ? fetchImpl(`${apiUrl}/involve/xtra-click`, {
          body: JSON.stringify({ offer_id: offerId }),
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          method: "POST",
          signal: controller.signal,
        }).then((response) => Boolean(response?.ok))
      : (async () => {
          const client = await getSharedMobileApiClient(apiUrl);
          if (!client) return false;
          await client.post(
            "/involve/xtra-click",
            { offer_id: offerId },
            undefined,
            { signal: controller.signal },
          );
          // The shared client throws ApiError on any non-2xx, so reaching here
          // means the API accepted the evidence.
          return true;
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
  } catch {
    // Includes XtraClickTimeoutError and AbortError on timeout. Never rethrows:
    // this runs unawaited during a navigation, where an unhandled rejection
    // would crash a screen already going away.
    return false;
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
  callSite = "manual_activation",
  fetchImpl,
  offerId,
  onFallback,
  timeoutMs = DEFAULT_MINT_TIMEOUT_MS,
}: {
  accessToken?: string;
  apiUrl: string;
  /** Tags fallbacks with the originating tap; manual activation has one call site. */
  callSite?: MintCallSite;
  fetchImpl?: typeof fetch;
  offerId: number | undefined;
  onFallback?: (reason: MintFallbackReason, detail?: MintFallbackDetail) => void;
  timeoutMs?: number;
}): Promise<string | null> {
  if (!offerId) {
    onFallback?.("missing_ids", { callSite });
    return null;
  }
  if (fetchImpl && !accessToken) {
    onFallback?.("missing_auth", { callSite });
    return null;
  }

  const startedAt = Date.now();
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
            { signal: controller.signal },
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
      onFallback?.("invalid_url", {
        callSite,
        elapsedMs: Date.now() - startedAt,
      });
      return null;
    }
    return safe;
  } catch (error) {
    // Every catch-branch fallback carries the call site and how long the request
    // actually ran, so a status-less `timeout` still says which tap stalled and
    // whether it hit the cap rather than a genuinely slow provider.
    const base: MintFallbackDetail = {
      callSite,
      elapsedMs: Date.now() - startedAt,
    };
    const status = readHttpStatus(error);
    if (status !== null) {
      onFallback?.(fallbackReasonForStatus(status), { ...base, status });
    } else if (
      error instanceof MintTimeoutError ||
      (error as { name?: string })?.name === "AbortError"
    ) {
      onFallback?.("timeout", base);
    } else if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "MISSING_AUTH"
    ) {
      onFallback?.("missing_auth", base);
    } else {
      onFallback?.("network_error", base);
    }
    return null;
  } finally {
    if (timeoutTimer) clearTimeout(timeoutTimer);
  }
}

export async function mintUserTrackingLink({
  accessToken,
  apiUrl,
  callSite,
  deeplink,
  fetchImpl,
  merchantId,
  offerId,
  onFallback,
  timeoutMs = DEFAULT_MINT_TIMEOUT_MS,
}: {
  /** Required only with the injected raw-fetch test seam. Runtime uses shared auth. */
  accessToken?: string;
  apiUrl: string;
  /**
   * Which tap fired this mint (`shop_mint`, `coupon`, `golink`). This function
   * backs all three, so it cannot infer the call site — the caller tags it, and
   * it rides onto every fallback so a status-less timeout is still triageable.
   */
  callSite?: MintCallSite;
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
   * click-out instead of just the coarse reason bucket. `detail.callSite` and
   * `detail.elapsedMs` carry which tap fired and how long the request ran, so the
   * status-less `timeout` branch is triageable too.
   */
  onFallback?: (
    reason: MintFallbackReason,
    detail?: MintFallbackDetail,
  ) => void;
  /** Abort the mint + return null after this many ms so the redirect never hangs. */
  timeoutMs?: number;
}): Promise<string | null> {
  if (!offerId || !merchantId) {
    onFallback?.("missing_ids", { callSite });
    return null;
  }

  // Explicit fetch injection retains deterministic unit coverage. Runtime
  // click-outs use getSharedMobileApiClient instead of a session snapshot, so
  // expired tokens receive the same retry/logout behavior as every other API.
  if (fetchImpl && !accessToken) {
    onFallback?.("missing_auth", { callSite });
    return null;
  }

  const startedAt = Date.now();
  const controller = new AbortController();
  let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const body = {
      deeplink,
      merchant_id: merchantId,
      offer_id: offerId,
    };
    const mintRequest = fetchImpl
      ? fetchImpl(`${apiUrl}/involve/create-affiliate`, {
          body: JSON.stringify(body),
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          method: "POST",
          signal: controller.signal,
        }).then(async (response) => {
          if (!response.ok) {
            throw Object.assign(
              new Error(`Affiliate mint failed with status ${response.status}`),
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
            "/involve/create-affiliate",
            body,
            undefined,
            { signal: controller.signal },
          );
        })();

    const timeout = new Promise<never>((_resolve, reject) => {
      timeoutTimer = setTimeout(() => {
        controller.abort();
        reject(new MintTimeoutError());
      }, timeoutMs);
    });
    const doc = await Promise.race([mintRequest, timeout]);
    const safe = credentialFreeHttpUrl(doc?.deeplink);
    if (!safe) {
      onFallback?.("invalid_url", {
        callSite,
        elapsedMs: Date.now() - startedAt,
      });
      return null;
    }
    return safe;
  } catch (error) {
    // Stamp the call site and elapsed ms onto every fallback. A status-carrying
    // reason keeps its status/code (#1215/#1236); a status-less `timeout` now
    // still names the tap that stalled and how long it ran before the cap fired.
    const base: MintFallbackDetail = {
      callSite,
      elapsedMs: Date.now() - startedAt,
    };
    const status = readHttpStatus(error);
    if (status !== null) {
      const code = readApiErrorCode(error);
      // Carry the API error `code` alongside the status so a 429 is triageable:
      // our own RateLimitGuard (RATE_LIMITED) and Involve's provider cap
      // (PROVIDER_RATE_LIMITED) both surface as 429 and must not share an issue.
      onFallback?.(fallbackReasonForStatus(status), {
        ...base,
        status,
        ...(code ? { code } : {}),
      });
    } else if (
      error instanceof MintTimeoutError ||
      (error as { name?: string })?.name === "AbortError"
    ) {
      onFallback?.("timeout", base);
    } else if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "MISSING_AUTH"
    ) {
      onFallback?.("missing_auth", base);
    } else {
      onFallback?.("network_error", base);
    }
    return null;
  } finally {
    if (timeoutTimer) {
      clearTimeout(timeoutTimer);
    }
  }
}
