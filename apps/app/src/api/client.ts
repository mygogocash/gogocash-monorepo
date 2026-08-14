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

export class ApiError extends Error {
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
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "ApiError";
  }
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
type MobileApiMethod = "GET" | "PATCH" | "POST" | "PUT";

export type MobileApiClientOptions = {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  getConsentId?: () => Promise<string | null>;
  /** Full token-conditional teardown for an authenticated 401. */
  invalidateSession?: (failedToken: string) => Promise<void> | void;
  sessionStore: MobileSessionStore;
};

export type MobileApiRequestOptions = {
  /** Fail before sending if the stored account no longer owns this operation. */
  expectedSessionIdentity?: MobileSessionIdentity;
  signal?: AbortSignal;
};

function isAuthRefreshPath(path: string): boolean {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return normalized === "/auth/refresh";
}

export function createMobileApiClient(options: MobileApiClientOptions) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const baseUrl = normalizeBaseUrl(options.baseUrl);

  // Coalesce concurrent 401s for the same credential and bind both refresh and
  // invalidation to the token that actually failed.
  let refreshInFlight: {
    promise: Promise<string | null>;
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
  ): Promise<string | null> {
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
      const response = await fetchImpl(buildUrl(baseUrl, path), init);
      const responseBody = await parseResponseBody(response);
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
        throw new ApiError(
          sessionInvalidationFailed
            ? "Could not clear the expired session."
            : errorMessage,
          response.status,
          sessionInvalidationFailed
            ? "SESSION_TEARDOWN_FAILED"
            : readSafeApiErrorCode(responseBody),
          rateLimitMeta.retryAfterSeconds,
          rateLimitMeta.bucket,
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
      throw new ApiError("Network request failed", 0, "NETWORK_ERROR", undefined, undefined, {
        cause: error,
      });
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
        throw new ApiError(
          sessionInvalidationFailed
            ? "Could not clear the expired session."
            : errorMessage,
          response.status,
          sessionInvalidationFailed
            ? "SESSION_TEARDOWN_FAILED"
            : readSafeApiErrorCode(responseBody),
          rateLimitMeta.retryAfterSeconds,
          rateLimitMeta.bucket,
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
      throw new ApiError("Network request failed", 0, "NETWORK_ERROR", undefined, undefined, {
        cause: error,
      });
    }
  }

  return {
    get<TResponse = unknown>(
      path: string,
      requestOptions?: MobileApiRequestOptions,
    ) {
      return request<TResponse>(
        "GET",
        path,
        undefined,
        {},
        requestOptions,
      );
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
  const text = await response.text();

  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
