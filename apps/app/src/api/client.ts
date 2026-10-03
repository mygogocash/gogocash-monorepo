import {
  API_SLOW_THRESHOLD_MS,
  toEndpointGroup,
} from "@mobile/analytics/endpointGroup";
import {
  trackApiRequestFailed,
  trackApiSlowResponse,
} from "@mobile/analytics/events";
import {
  mobileSessionMatchesIdentity,
  type MobileSessionIdentity,
  type MobileSessionStore,
} from "@mobile/auth/session";
import { analyticsIdentityHeaders } from "@mobile/analytics/identityHeaders";
import {
  PDPA_CONSENT_ID_HEADER,
  readValidatedConsentId,
} from "@mobile/pdpa/consentIdRead";
import { requestLegalAcceptanceRecheck } from "@mobile/legal/legalAcceptanceRecheck";
import { isMaintenanceError } from "@mobile/api/maintenanceError";
import { CLIENT_BUILD_HEADER } from "@mobile/api/clientBuildHeader";
import {
  MISSING_ORDER_ALREADY_TRACKED_CODE,
  isMissingOrderTrackedStatus,
} from "@gogocash/contracts";

export class ApiError extends Error {
  /**
   * The remediation dialog a Play Integrity refusal asks for, from a 403
   * body's `remediation` (e.g. `GET_INTEGRITY`). Same pattern gate as `code`;
   * the Play Integrity helper allowlists the dialog names it acts on.
   */
  public readonly remediation?: string;

  /**
   * The validated coded extras of a Solana rail refusal (contract v0 §7):
   * the active withdrawal to jump to, the amount bounds, the unavailable
   * reason. Set only for `SOLANA_*` codes and only with allowlisted fields.
   */
  public readonly details?: ApiErrorDetails;

  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
    /**
     * Seconds the caller should wait before retrying, from a rate-limited
     * response's `retry_after_seconds`. Lets a 429'd caller back off on the
     * server's window instead of re-tapping into the same wall.
     */
    public readonly retryAfterSeconds?: number,
    /**
     * Which limiter bucket rejected, from a 429 body's `bucket` (e.g.
     * `principal`, `client`, `client-fallback`). Makes a self-inflicted rate
     * limit decidable in telemetry: a per-member cap vs a shared-budget defect.
     */
    public readonly bucket?: string,
    /**
     * The error that actually caused this one, for transport failures. Without
     * it a NETWORK_ERROR reaches error tracking as a bare "Network request
     * failed" with nothing saying whether the device was offline, DNS failed,
     * or the request was malformed (GH #1374).
     */
    options?: {
      cause?: unknown;
      remediation?: string;
      details?: ApiErrorDetails;
    },
  ) {
    super(message, options);
    this.name = "ApiError";
    if (options?.remediation !== undefined) {
      this.remediation = options.remediation;
    }
    if (options?.details !== undefined) {
      this.details = options.details;
    }
  }
}

export type ApiErrorDetailName =
  | "reason"
  | "min_payout_atomic"
  | "max_payout_atomic"
  | "active_withdrawal_id"
  | "withdrawal_id"
  | "unavailable_reason";

/**
 * #3094 — the one extra a repeat missing-order claim carries: the closed-set
 * status of the order we already tracked. Kept apart from the Solana names so
 * neither rail's reader can copy the other's fields.
 */
export type MissingOrderErrorDetailName = "tracked_status";

export type ApiErrorDetails = Readonly<
  Partial<Record<ApiErrorDetailName | MissingOrderErrorDetailName, string>>
>;

const SOLANA_ERROR_REASONS = new Set([
  "invalid_amount",
  "fee_exceeds_amount",
  "exceeds_u64",
  "below_minimum",
  "above_maximum",
  "consent_address_mismatch",
  "consent_message_mismatch",
  "consent_signature_invalid",
  "consent_already_used",
  "consent_expired",
]);
const SOLANA_ATOMIC_PATTERN = /^(0|[1-9][0-9]{0,19})$/;
const SOLANA_ID_PATTERN = /^[0-9a-f]{24}$/;
const SOLANA_ERROR_DETAIL_RULES: Readonly<
  Record<ApiErrorDetailName, (value: string) => boolean>
> = {
  reason: (value) => SOLANA_ERROR_REASONS.has(value),
  min_payout_atomic: (value) => SOLANA_ATOMIC_PATTERN.test(value),
  max_payout_atomic: (value) => SOLANA_ATOMIC_PATTERN.test(value),
  active_withdrawal_id: (value) => SOLANA_ID_PATTERN.test(value),
  withdrawal_id: (value) => SOLANA_ID_PATTERN.test(value),
  unavailable_reason: (value) =>
    value === "disabled" || value === "paused" || value === "maintenance",
};

/**
 * Contract v0 §7: re-validate the server's per-code extras, as its filter
 * does, and copy only the allowlisted names. Anything else is dropped.
 */
function readSolanaErrorDetails(
  code: string | undefined,
  responseBody: unknown,
): ApiErrorDetails | undefined {
  if (!code?.startsWith("SOLANA_")) return undefined;
  const body = readObjectBody(responseBody);
  if (!body) return undefined;
  const details: Partial<Record<ApiErrorDetailName, string>> = {};
  for (const [name, isValid] of Object.entries(SOLANA_ERROR_DETAIL_RULES) as [
    ApiErrorDetailName,
    (value: string) => boolean,
  ][]) {
    const value = body[name];
    if (typeof value === "string" && isValid(value)) details[name] = value;
  }
  return Object.keys(details).length > 0 ? details : undefined;
}

/**
 * #3094 — `tracked_status` from a 409 MISSING_ORDER_ALREADY_TRACKED, only when
 * it is in the closed set the server filter also enforces. The claim submit is
 * multipart, so both multipart transports read it; nothing else is copied.
 */
function readMissingOrderErrorDetails(
  code: string | undefined,
  responseBody: unknown,
): ApiErrorDetails | undefined {
  if (code !== MISSING_ORDER_ALREADY_TRACKED_CODE) return undefined;
  const trackedStatus = readObjectBody(responseBody)?.tracked_status;
  return isMissingOrderTrackedStatus(trackedStatus)
    ? { tracked_status: trackedStatus }
    : undefined;
}

const SAFE_API_ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
// Server-controlled bucket labels only (e.g. `client-fallback:edge-unverified`).
// Re-validated before it can ride into a telemetry property, same discipline as
// the error code, so a malformed value never balloons issue cardinality.
const SAFE_RATE_LIMIT_BUCKET_PATTERN =
  /^[a-z][a-z-]{0,31}(:[a-z][a-z-]{0,31})?$/;

function readObjectBody(responseBody: unknown): Record<string, unknown> | null {
  if (
    !responseBody ||
    typeof responseBody !== "object" ||
    Array.isArray(responseBody)
  ) {
    return null;
  }
  return responseBody as Record<string, unknown>;
}

function readSafeApiErrorCode(responseBody: unknown): string | undefined {
  const body = readObjectBody(responseBody);
  if (!body) return undefined;
  const code = body.code;
  return typeof code === "string" && SAFE_API_ERROR_CODE_PATTERN.test(code)
    ? code
    : undefined;
}

function readSafeRemediation(responseBody: unknown): string | undefined {
  const body = readObjectBody(responseBody);
  if (!body) return undefined;
  const remediation = body.remediation;
  return typeof remediation === "string" &&
    SAFE_API_ERROR_CODE_PATTERN.test(remediation)
    ? remediation
    : undefined;
}

/** Parse the rate-limit metadata a 429 body carries, both fields optional. */
function readRateLimitMeta(responseBody: unknown): {
  retryAfterSeconds?: number;
  bucket?: string;
} {
  const body = readObjectBody(responseBody);
  if (!body) return {};
  const rawRetry = body.retry_after_seconds;
  const retryAfterSeconds =
    typeof rawRetry === "number" && Number.isFinite(rawRetry) && rawRetry > 0
      ? Math.min(Math.ceil(rawRetry), 3600)
      : undefined;
  const rawBucket = body.bucket;
  const bucket =
    typeof rawBucket === "string" &&
    SAFE_RATE_LIMIT_BUCKET_PATTERN.test(rawBucket)
      ? rawBucket
      : undefined;
  return {
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
    ...(bucket !== undefined ? { bucket } : {}),
  };
}

/** Verbs the mobile client speaks. PUT is the API's self-service profile-update verb. */
type MobileApiMethod = "DELETE" | "GET" | "PATCH" | "POST" | "PUT";

// #1861 slice 2 — the structural slice of XMLHttpRequest the upload path uses.
// Typed structurally (not against lib.dom's XMLHttpRequest) so the client stays
// portable across the RN/web type surfaces and unit tests can hand in a plain
// mock class.
type UploadProgressEventLike = { loaded: number; total: number };

export type XhrLike = {
  abort(): void;
  onabort: (() => void) | null;
  onerror: (() => void) | null;
  onload: (() => void) | null;
  open(method: string, url: string): void;
  responseText: string;
  send(body: unknown): void;
  setRequestHeader(name: string, value: string): void;
  status: number;
  upload?: { onprogress: ((event: UploadProgressEventLike) => void) | null };
};

export type XhrConstructor = new () => XhrLike;

export type MobileApiClientOptions = {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  /**
   * #3096 — the `X-GoGoCash-Client` value for this build (see
   * clientBuildHeader.ts), read per request. Null or a throw sends no header;
   * it can never block a request.
   */
  getClientBuildHeader?: () => string | null;
  getConsentId?: () => Promise<string | null>;
  /** Full token-conditional teardown for an authenticated 401. */
  invalidateSession?: (failedToken: string) => Promise<void> | void;
  /**
   * How long a GET may take (response and body) before it fails as a
   * NETWORK_ERROR. Defaults to DEFAULT_READ_TIMEOUT_MS; tests pass a short one.
   */
  requestTimeoutMs?: number;
  sessionStore: MobileSessionStore;
  /** Upload transport override for tests; defaults to the global XMLHttpRequest. */
  xhrImpl?: XhrConstructor;
};

export type MobileApiRequestOptions = {
  /** Fail before sending if the stored account no longer owns this operation. */
  expectedSessionIdentity?: MobileSessionIdentity;
  signal?: AbortSignal;
};

export type MobileApiUploadRequestOptions = MobileApiRequestOptions & {
  /**
   * Fires as the request BODY leaves the device — the reason this path exists
   * at all: fetch has no upload progress events, so evidence uploads ride
   * XMLHttpRequest instead. `total` can be 0 when the transport cannot compute
   * a length; callers must guard the division.
   */
  onUploadProgress?: (loaded: number, total: number) => void;
};

/**
 * A member-initiated cancel, distinct from every failure: callers detect it by
 * `error.name === "AbortError"` — the same convention the fetch path already
 * rethrows untouched — and must never surface it as an error state.
 */
function createUploadAbortError(): Error {
  const error = new Error("Upload aborted.");
  error.name = "AbortError";
  return error;
}

/**
 * #2760 — the upper bound on a read. An API that accepts the connection but
 * never answers (restarting, overloaded, a stalled proxy) otherwise leaves a
 * screen on its loading state forever with no way to retry. Past this the read
 * fails as a NETWORK_ERROR, so resources resolve to their offline state with a
 * retry, and the failure lands in the api_request_failed friction event.
 *
 * Reads only: a timeout cannot tell whether a write landed, and cutting one off
 * would invite a duplicate submit, so writes still wait for the server.
 */
export const DEFAULT_READ_TIMEOUT_MS = 20_000;

function createRequestTimeoutError(timeoutMs: number): Error {
  const error = new Error(`Request timed out after ${timeoutMs}ms.`);
  error.name = "TimeoutError";
  return error;
}

/**
 * Race a read against the timeout without touching the request's init, so a
 * caller's own AbortSignal keeps its identity and meaning. The timer is always
 * cleared, so a fast answer leaves nothing scheduled behind it.
 */
async function withReadTimeout<T>(
  timeoutMs: number,
  operation: Promise<T>,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(createRequestTimeoutError(timeoutMs)),
      timeoutMs,
    );
  });
  try {
    return await Promise.race([operation, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function isAuthRefreshPath(path: string): boolean {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return normalized === "/auth/refresh";
}

/**
 * What one refresh attempt produced: the rotated access token; `null` when the
 * refresh failed and the pending 401 stands; or, #3041, the maintenance
 * ApiError when the API refused the refresh for a maintenance window. That
 * last answer says nothing about the session, so callers keep it and throw
 * the refusal instead of treating the 401 as final.
 */
type RefreshResult = string | ApiError | null;

export function createMobileApiClient(options: MobileApiClientOptions) {
  const fetchImpl = options.fetchImpl ?? fetch;
  // #3096 — telemetry only: a failing reader sends no header, never an error.
  const readClientBuild = (): string | null => {
    try {
      return options.getClientBuildHeader?.() ?? null;
    } catch {
      return null;
    }
  };
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const readTimeoutMs =
    typeof options.requestTimeoutMs === "number" && options.requestTimeoutMs > 0
      ? options.requestTimeoutMs
      : DEFAULT_READ_TIMEOUT_MS;

  // Coalesce concurrent 401s for the same credential and bind both refresh and
  // invalidation to the token that actually failed.
  let refreshInFlight: {
    promise: Promise<RefreshResult>;
    token: string;
  } | null = null;
  let lastSuccessfulRotation: {
    fromToken: string;
    toToken: string;
  } | null = null;
  let invalidationInFlight: {
    promise: Promise<boolean>;
    token: string;
  } | null = null;

  async function invalidateAuthenticatedSession(
    failedToken: string,
  ): Promise<boolean> {
    if (invalidationInFlight) {
      if (invalidationInFlight.token === failedToken) {
        return invalidationInFlight.promise;
      }
      await invalidationInFlight.promise;
      return invalidateAuthenticatedSession(failedToken);
    }

    const operation = (async () => {
      try {
        const currentSession = await options.sessionStore.getSession();
        const currentToken =
          typeof currentSession?.access_token === "string"
            ? currentSession.access_token
            : "";

        // A late 401 from session A must never clear a newly established
        // session B. Only invalidate the credential that actually failed.
        if (!currentToken || currentToken !== failedToken) {
          return true;
        }

        if (options.invalidateSession) {
          await options.invalidateSession(failedToken);
        } else {
          const clearIfMatching =
            options.sessionStore.clearSessionIfAccessTokenMatches;
          if (!clearIfMatching) {
            return false;
          }
          await clearIfMatching(failedToken);
        }
        return true;
      } catch {
        return false;
      }
    })();
    const entry = { promise: operation, token: failedToken };
    invalidationInFlight = entry;
    try {
      return await operation;
    } finally {
      if (invalidationInFlight === entry) {
        invalidationInFlight = null;
      }
    }
  }

  async function rotateAccessToken(
    failedToken: string,
  ): Promise<RefreshResult> {
    if (refreshInFlight) {
      if (refreshInFlight.token === failedToken) {
        return refreshInFlight.promise;
      }
      await refreshInFlight.promise;
      return rotateAccessToken(failedToken);
    }

    // A slower parallel request can receive its old-token 401 just after the
    // shared refresh finishes. Reuse only successful rotations, and only while
    // the store still proves that the same account owns the rotated token.
    if (lastSuccessfulRotation?.fromToken === failedToken) {
      try {
        const currentSession = await options.sessionStore.getSession();
        if (currentSession?.access_token === lastSuccessfulRotation.toToken) {
          return lastSuccessfulRotation.toToken;
        }
      } catch {
        return null;
      }
      lastSuccessfulRotation = null;
    }

    const operation = (async () => {
      try {
        const session = await options.sessionStore.getSession();
        const currentToken =
          typeof session?.access_token === "string" ? session.access_token : "";
        if (!currentToken || currentToken !== failedToken) {
          return null;
        }
        const refreshToken =
          typeof session?.refresh_token === "string"
            ? session.refresh_token.trim()
            : "";
        if (!refreshToken) {
          return null;
        }

        // #1496 — the consent-heal pair's client half. The API links
        // X-PDPA-Consent-ID to the token's owner on refresh, which is the
        // self-healing path for members whose sessions predate consent
        // linking. Fail-open: a broken consent store must never break refresh,
        // and `readValidatedConsentId` is bounded so it cannot stall one either.
        const refreshConsentId = await readValidatedConsentId(
          options.getConsentId,
        );
        const refreshHeaders: Record<string, string> = {
          Accept: "application/json",
          "Content-Type": "application/json",
        };
        if (refreshConsentId) {
          refreshHeaders[PDPA_CONSENT_ID_HEADER] = refreshConsentId;
        }
        const response = await fetchImpl(buildUrl(baseUrl, "/auth/refresh"), {
          body: JSON.stringify({ refresh_token: refreshToken }),
          headers: refreshHeaders,
          method: "POST",
        });
        const responseBody = await parseResponseBody(response);
        // #3041 — access tokens live a day, so members' tokens expire inside
        // any maintenance window. Answering null here let the pending 401
        // clear the session and sign every one of them out, for a refusal
        // that ends in minutes. Hand the refusal back instead.
        const refreshCode = readSafeApiErrorCode(responseBody);
        if (
          !response.ok &&
          isMaintenanceError({ code: refreshCode, status: response.status })
        ) {
          const body = readObjectBody(responseBody);
          return new ApiError(
            typeof body?.message === "string"
              ? body.message
              : `Request failed with status ${response.status}`,
            response.status,
            refreshCode,
            readRateLimitMeta(responseBody).retryAfterSeconds,
          );
        }
        if (!response.ok || !responseBody || typeof responseBody !== "object") {
          return null;
        }

        const body = responseBody as Record<string, unknown>;
        const nextAccess =
          typeof body.token === "string" ? body.token.trim() : "";
        if (!nextAccess) {
          return null;
        }
        const nextRefresh =
          typeof body.refresh_token === "string" && body.refresh_token.trim()
            ? body.refresh_token.trim()
            : refreshToken;

        const updateIfMatching =
          options.sessionStore.updateSessionIfAccessTokenMatches;
        if (!updateIfMatching) {
          return null;
        }
        const committed = await updateIfMatching(failedToken, {
          access_token: nextAccess,
          refresh_token: nextRefresh,
        });
        if (!committed) {
          return null;
        }
        lastSuccessfulRotation = {
          fromToken: failedToken,
          toToken: nextAccess,
        };
        return nextAccess;
      } catch {
        return null;
      }
    })();
    const entry = { promise: operation, token: failedToken };
    refreshInFlight = entry;
    try {
      return await operation;
    } finally {
      if (refreshInFlight === entry) {
        refreshInFlight = null;
      }
    }
  }

  async function readRequestContext(
    expectedSessionIdentity?: MobileSessionIdentity,
  ) {
    if (expectedSessionIdentity) {
      // First-run consent may touch SecureStore. Resolve it before the
      // authoritative identity read so an A snapshot cannot sit stale while B
      // signs in and then be sent after the consent wait finishes.
      //
      // That ordering is exactly why the read must be bounded: it sits directly
      // in front of the session read, so an unbounded one blocked the request
      // rather than merely arriving late.
      const consentId = await readValidatedConsentId(options.getConsentId);
      const session = await options.sessionStore.getSession();
      return { consentId, session };
    }

    const [session, consentId] = await Promise.all([
      options.sessionStore.getSession(),
      readValidatedConsentId(options.getConsentId),
    ]);
    return { consentId, session };
  }

  async function request<TResponse>(
    method: MobileApiMethod,
    path: string,
    body?: unknown,
    customHeaders: Record<string, string> = {},
    requestOptions: MobileApiRequestOptions = {},
  ): Promise<TResponse> {
    const { consentId, session } = await readRequestContext(
      requestOptions.expectedSessionIdentity,
    );
    const sessionToken =
      typeof session?.access_token === "string" ? session.access_token : "";

    if (
      requestOptions.expectedSessionIdentity &&
      !mobileSessionMatchesIdentity(
        session,
        requestOptions.expectedSessionIdentity,
      )
    ) {
      throw new ApiError(
        "Authenticated session changed before request.",
        0,
        "SESSION_CHANGED",
      );
    }

    let successfulToken = sessionToken;
    const responseBody = await executeRequest<TResponse>({
      body,
      consentId,
      customHeaders,
      isRefreshRetry: false,
      method,
      path,
      signal: requestOptions.signal,
      token: sessionToken,
      onSuccess: (token) => {
        successfulToken = token;
      },
    });

    await assertResponseOwner(
      requestOptions.expectedSessionIdentity,
      successfulToken,
    );
    return responseBody;
  }

  async function assertResponseOwner(
    expectedIdentity: MobileSessionIdentity | undefined,
    successfulToken: string,
  ): Promise<void> {
    if (!expectedIdentity) {
      return;
    }

    const currentSession = await options.sessionStore.getSession();
    const responseOwner = expectedIdentity.accountId
      ? expectedIdentity
      : { ...expectedIdentity, accessToken: successfulToken };
    if (!mobileSessionMatchesIdentity(currentSession, responseOwner)) {
      throw new ApiError(
        "Authenticated session changed before response handling.",
        0,
        "SESSION_CHANGED",
      );
    }
  }

  async function executeRequest<TResponse>({
    body,
    consentId,
    customHeaders,
    isRefreshRetry,
    method,
    path,
    signal,
    token,
    onSuccess,
  }: {
    body?: unknown;
    consentId: string | null;
    customHeaders: Record<string, string>;
    isRefreshRetry: boolean;
    method: MobileApiMethod;
    path: string;
    signal?: AbortSignal;
    token: string;
    onSuccess: (token: string) => void;
  }): Promise<TResponse> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/json",
      ...customHeaders,
      // Consent-gated and fails closed to `{}` — lets server-emitted events
      // land on the same PostHog person as this device's client-side events.
      ...analyticsIdentityHeaders(),
    };

    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    if (consentId) {
      headers[PDPA_CONSENT_ID_HEADER] = consentId;
    }
    const clientBuild = readClientBuild();
    if (clientBuild) {
      headers[CLIENT_BUILD_HEADER] = clientBuild;
    }

    const init: RequestInit = {
      headers,
      method,
    };

    if (signal) {
      init.signal = signal;
    }

    if (body !== undefined) {
      init.body = JSON.stringify(body);
    }

    const endpointGroup = toEndpointGroup(path);
    const startedAt = Date.now();

    try {
      const send = async () => {
        const sent = await fetchImpl(buildUrl(baseUrl, path), init);
        return { response: sent, responseBody: await parseResponseBody(sent) };
      };
      const { response, responseBody } =
        method === "GET"
          ? await withReadTimeout(readTimeoutMs, send())
          : await send();
      const latencyMs = Date.now() - startedAt;

      if (!response.ok) {
        const errorMessage =
          responseBody &&
          typeof responseBody === "object" &&
          "message" in responseBody
            ? String(responseBody.message)
            : `Request failed with status ${response.status}`;

        // Backend JWTs are authoritative on every platform. Firebase ID tokens
        // are used only by explicit login/link exchanges; refresh rotates the
        // app session without risking cross-account provider-token precedence.
        if (
          response.status === 401 &&
          !isRefreshRetry &&
          !isAuthRefreshPath(path) &&
          token
        ) {
          const rotated = await rotateAccessToken(token);
          if (rotated instanceof ApiError) {
            // #3041 — refused for maintenance: keep the session (see
            // rotateAccessToken) and let the screen say "try again shortly".
            emitApiRequestFailed({
              endpointGroup,
              latencyMs,
              retryCount: 0,
              statusCode: response.status,
            });
            throw rotated;
          }
          if (rotated) {
            return executeRequest<TResponse>({
              body,
              consentId,
              customHeaders,
              isRefreshRetry: true,
              method,
              path,
              signal,
              token: rotated,
              onSuccess,
            });
          }
        }

        // Only an authenticated request 401-ing means the stored session is
        // bad; a public endpoint's 401 must never force-logout the user.
        const sessionInvalidationFailed =
          response.status === 401 && token
            ? !(await invalidateAuthenticatedSession(token))
            : false;

        // #1359 — TermsAcceptanceGuard answers 428 TERMS_REACCEPTANCE_REQUIRED
        // on every guarded endpoint, but LegalReacceptanceGate only learns of a
        // new Terms version from a 60s poll (and an AppState hook that does not
        // fire on Expo web). Inside that window the API refuses a member the
        // gate still believes is current, and each caller invented its own dead
        // end: Shop Detail showed a wall no retry clears, GoGoLink silently
        // dropped to an untracked link and cost the member their cashback.
        //
        // Handled here for the same reason the 401 above is: it is a fact about
        // the session, not about one endpoint, so one place covers every caller.
        // Requires a token — an unauthenticated 428 has no member to gate.
        if (response.status === 428 && token) {
          requestLegalAcceptanceRecheck();
        }

        emitApiRequestFailed({
          endpointGroup,
          latencyMs,
          retryCount: isRefreshRetry ? 1 : 0,
          statusCode: response.status,
        });
        const rateLimitMeta = readRateLimitMeta(responseBody);
        const remediation = sessionInvalidationFailed
          ? undefined
          : readSafeRemediation(responseBody);
        const errorCode = sessionInvalidationFailed
          ? "SESSION_TEARDOWN_FAILED"
          : readSafeApiErrorCode(responseBody);
        const details = readSolanaErrorDetails(errorCode, responseBody);
        throw new ApiError(
          sessionInvalidationFailed
            ? "Could not clear the expired session."
            : errorMessage,
          response.status,
          errorCode,
          rateLimitMeta.retryAfterSeconds,
          rateLimitMeta.bucket,
          remediation !== undefined || details !== undefined
            ? {
                ...(remediation !== undefined ? { remediation } : {}),
                ...(details !== undefined ? { details } : {}),
              }
            : undefined,
        );
      }

      emitApiSlowResponseIfNeeded(endpointGroup, latencyMs);
      onSuccess(token);
      return responseBody as TResponse;
    } catch (error) {
      if (error instanceof ApiError) {
        throw error;
      }
      if (
        signal?.aborted ||
        (error instanceof Error && error.name === "AbortError")
      ) {
        throw error;
      }

      emitApiRequestFailed({
        endpointGroup,
        latencyMs: Date.now() - startedAt,
        retryCount: isRefreshRetry ? 1 : 0,
        statusCode: 0,
      });
      throw new ApiError(
        "Network request failed",
        0,
        "NETWORK_ERROR",
        undefined,
        undefined,
        {
          cause: error,
        },
      );
    }
  }

  async function executeFormDataRequest<TResponse>({
    formData,
    consentId,
    isRefreshRetry,
    path,
    token,
    onSuccess,
  }: {
    formData: FormData;
    consentId: string | null;
    isRefreshRetry: boolean;
    path: string;
    token: string;
    onSuccess: (token: string) => void;
  }): Promise<TResponse> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      // Consent-gated and fails closed to `{}` — see the sibling request path.
      ...analyticsIdentityHeaders(),
    };

    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    if (consentId) {
      headers[PDPA_CONSENT_ID_HEADER] = consentId;
    }

    const endpointGroup = toEndpointGroup(path);
    const startedAt = Date.now();

    try {
      const response = await fetchImpl(buildUrl(baseUrl, path), {
        body: formData,
        headers,
        method: "POST",
      });
      const responseBody = await parseResponseBody(response);
      const latencyMs = Date.now() - startedAt;

      if (!response.ok) {
        const errorMessage =
          responseBody &&
          typeof responseBody === "object" &&
          "message" in responseBody
            ? String(responseBody.message)
            : `Request failed with status ${response.status}`;

        if (
          response.status === 401 &&
          !isRefreshRetry &&
          !isAuthRefreshPath(path) &&
          token
        ) {
          const rotated = await rotateAccessToken(token);
          if (rotated instanceof ApiError) {
            // #3041 — same as executeRequest: keep the session.
            emitApiRequestFailed({
              endpointGroup,
              latencyMs,
              retryCount: 0,
              statusCode: response.status,
            });
            throw rotated;
          }
          if (rotated) {
            return executeFormDataRequest<TResponse>({
              formData,
              consentId,
              isRefreshRetry: true,
              path,
              token: rotated,
              onSuccess,
            });
          }
        }

        const sessionInvalidationFailed =
          response.status === 401 && token
            ? !(await invalidateAuthenticatedSession(token))
            : false;

        // #1359 — TermsAcceptanceGuard answers 428 TERMS_REACCEPTANCE_REQUIRED
        // on every guarded endpoint, but LegalReacceptanceGate only learns of a
        // new Terms version from a 60s poll (and an AppState hook that does not
        // fire on Expo web). Inside that window the API refuses a member the
        // gate still believes is current, and each caller invented its own dead
        // end: Shop Detail showed a wall no retry clears, GoGoLink silently
        // dropped to an untracked link and cost the member their cashback.
        //
        // Handled here for the same reason the 401 above is: it is a fact about
        // the session, not about one endpoint, so one place covers every caller.
        // Requires a token — an unauthenticated 428 has no member to gate.
        if (response.status === 428 && token) {
          requestLegalAcceptanceRecheck();
        }

        emitApiRequestFailed({
          endpointGroup,
          latencyMs,
          retryCount: isRefreshRetry ? 1 : 0,
          statusCode: response.status,
        });
        const rateLimitMeta = readRateLimitMeta(responseBody);
        const remediation = sessionInvalidationFailed
          ? undefined
          : readSafeRemediation(responseBody);
        const errorCode = sessionInvalidationFailed
          ? "SESSION_TEARDOWN_FAILED"
          : readSafeApiErrorCode(responseBody);
        const details = readMissingOrderErrorDetails(errorCode, responseBody);
        throw new ApiError(
          sessionInvalidationFailed
            ? "Could not clear the expired session."
            : errorMessage,
          response.status,
          errorCode,
          rateLimitMeta.retryAfterSeconds,
          rateLimitMeta.bucket,
          remediation !== undefined || details !== undefined
            ? {
                ...(remediation !== undefined ? { remediation } : {}),
                ...(details !== undefined ? { details } : {}),
              }
            : undefined,
        );
      }

      emitApiSlowResponseIfNeeded(endpointGroup, latencyMs);
      onSuccess(token);
      return responseBody as TResponse;
    } catch (error) {
      if (error instanceof ApiError) {
        throw error;
      }

      emitApiRequestFailed({
        endpointGroup,
        latencyMs: Date.now() - startedAt,
        retryCount: isRefreshRetry ? 1 : 0,
        statusCode: 0,
      });
      throw new ApiError(
        "Network request failed",
        0,
        "NETWORK_ERROR",
        undefined,
        undefined,
        {
          cause: error,
        },
      );
    }
  }

  // #1861 slice 2 — executeFormDataRequest's progress-capable XHR sibling.
  // fetch cannot report upload progress, so evidence uploads ride
  // XMLHttpRequest; every check the fetch path applies to a multipart response
  // (401 rotate-and-retry, token-conditional invalidation, the 428 legal
  // recheck, telemetry, ApiError shape) is mirrored here so callers cannot
  // tell the transports apart on anything but progress events.
  async function executeXhrFormDataRequest<TResponse>({
    formData,
    consentId,
    isRefreshRetry,
    path,
    token,
    onSuccess,
    onUploadProgress,
    signal,
  }: {
    formData: FormData;
    consentId: string | null;
    isRefreshRetry: boolean;
    path: string;
    token: string;
    onSuccess: (token: string) => void;
    onUploadProgress?: (loaded: number, total: number) => void;
    signal?: AbortSignal;
  }): Promise<TResponse> {
    const XhrCtor =
      options.xhrImpl ??
      (globalThis as { XMLHttpRequest?: XhrConstructor }).XMLHttpRequest;
    if (!XhrCtor) {
      throw new ApiError(
        "Upload transport is unavailable on this platform.",
        0,
        "UPLOAD_TRANSPORT_UNAVAILABLE",
      );
    }

    const headers: Record<string, string> = {
      Accept: "application/json",
      // Consent-gated and fails closed to `{}` — see the sibling request path.
      ...analyticsIdentityHeaders(),
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    if (consentId) {
      headers[PDPA_CONSENT_ID_HEADER] = consentId;
    }

    const endpointGroup = toEndpointGroup(path);
    const startedAt = Date.now();

    let raw: { bodyText: string; status: number };
    try {
      if (signal?.aborted) {
        throw createUploadAbortError();
      }
      raw = await new Promise<{ bodyText: string; status: number }>(
        (resolvePromise, rejectPromise) => {
          const xhr = new XhrCtor();
          const abortFromSignal = () => xhr.abort();
          const detach = () =>
            signal?.removeEventListener("abort", abortFromSignal);
          xhr.open("POST", buildUrl(baseUrl, path));
          // Content-Type is deliberately NOT set: XHR writes the multipart
          // boundary itself, exactly as fetch does on the sibling path.
          for (const [name, value] of Object.entries(headers)) {
            xhr.setRequestHeader(name, value);
          }
          if (xhr.upload) {
            xhr.upload.onprogress = (event) =>
              onUploadProgress?.(event.loaded, event.total);
          }
          xhr.onload = () => {
            detach();
            resolvePromise({
              bodyText: xhr.responseText ?? "",
              status: xhr.status,
            });
          };
          xhr.onerror = () => {
            detach();
            rejectPromise(new Error("Network request failed"));
          };
          xhr.onabort = () => {
            detach();
            rejectPromise(createUploadAbortError());
          };
          signal?.addEventListener("abort", abortFromSignal);
          xhr.send(formData);
        },
      );
    } catch (error) {
      // A member-initiated cancel is a DISTINCT outcome, never remapped to
      // NETWORK_ERROR — mirrors the fetch path's AbortError passthrough.
      if (error instanceof Error && error.name === "AbortError") {
        throw error;
      }
      emitApiRequestFailed({
        endpointGroup,
        latencyMs: Date.now() - startedAt,
        retryCount: isRefreshRetry ? 1 : 0,
        statusCode: 0,
      });
      throw new ApiError(
        "Network request failed",
        0,
        "NETWORK_ERROR",
        undefined,
        undefined,
        {
          cause: error,
        },
      );
    }

    const responseBody = parseBodyText(raw.bodyText);
    const latencyMs = Date.now() - startedAt;

    if (raw.status < 200 || raw.status >= 300) {
      const errorMessage =
        responseBody &&
        typeof responseBody === "object" &&
        "message" in responseBody
          ? String(responseBody.message)
          : `Request failed with status ${raw.status}`;

      if (
        raw.status === 401 &&
        !isRefreshRetry &&
        !isAuthRefreshPath(path) &&
        token
      ) {
        const rotated = await rotateAccessToken(token);
        if (rotated instanceof ApiError) {
          // #3041 — same as executeRequest: keep the session.
          emitApiRequestFailed({
            endpointGroup,
            latencyMs,
            retryCount: 0,
            statusCode: raw.status,
          });
          throw rotated;
        }
        if (rotated) {
          return executeXhrFormDataRequest<TResponse>({
            formData,
            consentId,
            isRefreshRetry: true,
            path,
            token: rotated,
            onSuccess,
            onUploadProgress,
            signal,
          });
        }
      }

      const sessionInvalidationFailed =
        raw.status === 401 && token
          ? !(await invalidateAuthenticatedSession(token))
          : false;

      // #1359 — same one-place 428 handling as both sibling paths; see the
      // executeRequest comment for the full story.
      if (raw.status === 428 && token) {
        requestLegalAcceptanceRecheck();
      }

      emitApiRequestFailed({
        endpointGroup,
        latencyMs,
        retryCount: isRefreshRetry ? 1 : 0,
        statusCode: raw.status,
      });
      const rateLimitMeta = readRateLimitMeta(responseBody);
      const remediation = sessionInvalidationFailed
        ? undefined
        : readSafeRemediation(responseBody);
      const errorCode = sessionInvalidationFailed
        ? "SESSION_TEARDOWN_FAILED"
        : readSafeApiErrorCode(responseBody);
      const details = readMissingOrderErrorDetails(errorCode, responseBody);
      throw new ApiError(
        sessionInvalidationFailed
          ? "Could not clear the expired session."
          : errorMessage,
        raw.status,
        errorCode,
        rateLimitMeta.retryAfterSeconds,
        rateLimitMeta.bucket,
        remediation !== undefined || details !== undefined
          ? {
              ...(remediation !== undefined ? { remediation } : {}),
              ...(details !== undefined ? { details } : {}),
            }
          : undefined,
      );
    }

    emitApiSlowResponseIfNeeded(endpointGroup, latencyMs);
    onSuccess(token);
    return responseBody as TResponse;
  }

  return {
    get<TResponse = unknown>(
      path: string,
      requestOptions?: MobileApiRequestOptions,
    ) {
      return request<TResponse>("GET", path, undefined, {}, requestOptions);
    },
    post<TResponse = unknown>(
      path: string,
      body?: unknown,
      headers?: Record<string, string>,
      requestOptions?: MobileApiRequestOptions,
    ) {
      return request<TResponse>("POST", path, body, headers, requestOptions);
    },
    patch<TResponse = unknown>(
      path: string,
      body?: unknown,
      headers?: Record<string, string>,
      requestOptions?: MobileApiRequestOptions,
    ) {
      return request<TResponse>("PATCH", path, body, headers, requestOptions);
    },
    put<TResponse = unknown>(
      path: string,
      body?: unknown,
      headers?: Record<string, string>,
      requestOptions?: MobileApiRequestOptions,
    ) {
      return request<TResponse>("PUT", path, body, headers, requestOptions);
    },
    /*
     * Added 2026-08-30 for removing a GoGoSpend row. Carries no body: the only
     * caller identifies what to remove by path, and a DELETE body is ignored by
     * enough of the stack that accepting one would invite a silent no-op.
     */
    delete<TResponse = unknown>(
      path: string,
      headers?: Record<string, string>,
      requestOptions?: MobileApiRequestOptions,
    ) {
      return request<TResponse>(
        "DELETE",
        path,
        undefined,
        headers,
        requestOptions,
      );
    },
    async postFormData<TResponse = unknown>(
      path: string,
      formData: FormData,
      requestOptions: MobileApiRequestOptions = {},
    ) {
      const { consentId, session } = await readRequestContext(
        requestOptions.expectedSessionIdentity,
      );
      const sessionToken =
        typeof session?.access_token === "string" ? session.access_token : "";

      if (
        requestOptions.expectedSessionIdentity &&
        !mobileSessionMatchesIdentity(
          session,
          requestOptions.expectedSessionIdentity,
        )
      ) {
        throw new ApiError(
          "Authenticated session changed before request.",
          0,
          "SESSION_CHANGED",
        );
      }

      let successfulToken = sessionToken;
      const responseBody = await executeFormDataRequest<TResponse>({
        formData,
        consentId,
        isRefreshRetry: false,
        path,
        token: sessionToken,
        onSuccess: (token) => {
          successfulToken = token;
        },
      });
      await assertResponseOwner(
        requestOptions.expectedSessionIdentity,
        successfulToken,
      );
      return responseBody;
    },
    /**
     * #1861 slice 2 — postFormData's progress-capable sibling. Same
     * session-identity fencing on both sides of the wire (that fencing is why
     * uploads go through this client at all), same ApiError shape on HTTP
     * errors, plus upload progress events and a caller-owned AbortSignal whose
     * cancel rejects with a distinct AbortError.
     */
    async postFormDataWithProgress<TResponse = unknown>(
      path: string,
      formData: FormData,
      requestOptions: MobileApiUploadRequestOptions = {},
    ) {
      const { consentId, session } = await readRequestContext(
        requestOptions.expectedSessionIdentity,
      );
      const sessionToken =
        typeof session?.access_token === "string" ? session.access_token : "";

      if (
        requestOptions.expectedSessionIdentity &&
        !mobileSessionMatchesIdentity(
          session,
          requestOptions.expectedSessionIdentity,
        )
      ) {
        throw new ApiError(
          "Authenticated session changed before request.",
          0,
          "SESSION_CHANGED",
        );
      }

      let successfulToken = sessionToken;
      const responseBody = await executeXhrFormDataRequest<TResponse>({
        formData,
        consentId,
        isRefreshRetry: false,
        path,
        token: sessionToken,
        onSuccess: (token) => {
          successfulToken = token;
        },
        onUploadProgress: requestOptions.onUploadProgress,
        signal: requestOptions.signal,
      });
      await assertResponseOwner(
        requestOptions.expectedSessionIdentity,
        successfulToken,
      );
      return responseBody;
    },
  };
}

function emitApiRequestFailed(args: {
  endpointGroup: string;
  statusCode: number;
  latencyMs: number;
  retryCount: number;
}): void {
  try {
    trackApiRequestFailed({
      endpointGroup: args.endpointGroup,
      statusCode: args.statusCode,
      latencyMs: args.latencyMs,
      retryCount: args.retryCount,
    });
  } catch {
    // Telemetry must never break API calls.
  }
}

function emitApiSlowResponseIfNeeded(
  endpointGroup: string,
  latencyMs: number,
): void {
  if (latencyMs < API_SLOW_THRESHOLD_MS) {
    return;
  }
  try {
    trackApiSlowResponse({
      endpointGroup,
      latencyMs,
      thresholdMs: API_SLOW_THRESHOLD_MS,
    });
  } catch {
    // Telemetry must never break API calls.
  }
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "");
}

function buildUrl(baseUrl: string, path: string): string {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;

  return `${baseUrl}${normalizedPath}`;
}

async function parseResponseBody(response: Response): Promise<unknown> {
  return parseBodyText(await response.text());
}

/** Shared by the fetch and XHR transports so both parse bodies identically. */
function parseBodyText(text: string): unknown {
  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
