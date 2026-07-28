import {
  API_SLOW_THRESHOLD_MS,
  toEndpointGroup,
} from "@mobile/analytics/endpointGroup";
import {
  trackApiRequestFailed,
  trackApiSlowResponse,
} from "@mobile/analytics/events";
import type { MobileSession, MobileSessionStore } from "@mobile/auth/session";

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

const SAFE_API_ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;

function readSafeApiErrorCode(responseBody: unknown): string | undefined {
  if (
    !responseBody ||
    typeof responseBody !== "object" ||
    Array.isArray(responseBody)
  ) {
    return undefined;
  }

  const code = (responseBody as Record<string, unknown>).code;
  return typeof code === "string" && SAFE_API_ERROR_CODE_PATTERN.test(code)
    ? code
    : undefined;
}

/** Verbs the mobile client speaks. PUT is the API's self-service profile-update verb. */
type MobileApiMethod = "GET" | "PATCH" | "POST" | "PUT";

export type MobileApiClientOptions = {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  getConsentId?: () => Promise<string | null>;
  getPreferredAuthToken?: () => Promise<string | null>;
  onUnauthorized?: () => void;
  sessionStore: MobileSessionStore;
};

export type MobileApiRequestOptions = {
  signal?: AbortSignal;
};

function isAuthRefreshPath(path: string): boolean {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return normalized === "/auth/refresh";
}

export function createMobileApiClient(options: MobileApiClientOptions) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const baseUrl = normalizeBaseUrl(options.baseUrl);

  // Coalesce concurrent 401s into one /auth/refresh round-trip.
  let refreshInFlight: Promise<string | null> | null = null;

  async function rotateAccessToken(): Promise<string | null> {
    if (refreshInFlight) {
      return refreshInFlight;
    }

    refreshInFlight = (async () => {
      try {
        const session = await options.sessionStore.getSession();
        const refreshToken =
          typeof session?.refresh_token === "string"
            ? session.refresh_token.trim()
            : "";
        if (!refreshToken) {
          return null;
        }

        const response = await fetchImpl(buildUrl(baseUrl, "/auth/refresh"), {
          body: JSON.stringify({ refresh_token: refreshToken }),
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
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

        const nextSession: MobileSession = {
          ...(session ?? {}),
          access_token: nextAccess,
          refresh_token: nextRefresh,
        };
        await options.sessionStore.setSession(nextSession);
        return nextAccess;
      } catch {
        return null;
      } finally {
        refreshInFlight = null;
      }
    })();

    return refreshInFlight;
  }

  async function request<TResponse>(
    method: MobileApiMethod,
    path: string,
    body?: unknown,
    customHeaders: Record<string, string> = {},
    requestOptions: MobileApiRequestOptions = {},
  ): Promise<TResponse> {
    const [session, preferredToken, consentId] = await Promise.all([
      options.sessionStore.getSession(),
      options.getPreferredAuthToken?.() ?? null,
      options.getConsentId?.() ?? null,
    ]);
    const preferredUsed =
      typeof preferredToken === "string" && preferredToken.length > 0;
    const sessionToken =
      typeof session?.access_token === "string" ? session.access_token : "";
    const initialToken = preferredUsed ? preferredToken : sessionToken;

    return executeRequest<TResponse>({
      body,
      consentId,
      customHeaders,
      isAuthRetry: false,
      isRefreshRetry: false,
      method,
      path,
      preferredUsed,
      signal: requestOptions.signal,
      sessionToken,
      token: initialToken,
    });
  }

  async function executeRequest<TResponse>({
    body,
    consentId,
    customHeaders,
    isAuthRetry,
    isRefreshRetry,
    method,
    path,
    preferredUsed,
    signal,
    sessionToken,
    token,
  }: {
    body?: unknown;
    consentId: string | null;
    customHeaders: Record<string, string>;
    isAuthRetry: boolean;
    isRefreshRetry: boolean;
    method: MobileApiMethod;
    path: string;
    preferredUsed: boolean;
    signal?: AbortSignal;
    sessionToken: string;
    token: string;
  }): Promise<TResponse> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/json",
      ...customHeaders,
    };

    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    if (consentId) {
      headers["X-PDPA-Consent-ID"] = consentId;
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

        if (
          response.status === 401 &&
          !isAuthRetry &&
          preferredUsed &&
          sessionToken &&
          sessionToken !== token
        ) {
          return executeRequest<TResponse>({
            body,
            consentId,
            customHeaders,
            isAuthRetry: true,
            isRefreshRetry,
            method,
            path,
            preferredUsed: false,
            signal,
            sessionToken,
            token: sessionToken,
          });
        }

        // Native path (#1104): expired backend JWT → rotate once via refresh.
        if (
          response.status === 401 &&
          !isRefreshRetry &&
          !isAuthRefreshPath(path) &&
          token
        ) {
          const rotated = await rotateAccessToken();
          if (rotated) {
            return executeRequest<TResponse>({
              body,
              consentId,
              customHeaders,
              isAuthRetry: true,
              isRefreshRetry: true,
              method,
              path,
              preferredUsed: false,
              signal,
              sessionToken: rotated,
              token: rotated,
            });
          }
        }

        // Only an authenticated request 401-ing means the stored session is
        // bad; a public endpoint's 401 must never force-logout the user.
        if (response.status === 401 && token) {
          await options.sessionStore.clearSession();
          options.onUnauthorized?.();
        }

        emitApiRequestFailed({
          endpointGroup,
          latencyMs,
          retryCount: isAuthRetry || isRefreshRetry ? 1 : 0,
          statusCode: response.status,
        });
        throw new ApiError(
          errorMessage,
          response.status,
          readSafeApiErrorCode(responseBody),
        );
      }

      emitApiSlowResponseIfNeeded(endpointGroup, latencyMs);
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
        retryCount: isAuthRetry || isRefreshRetry ? 1 : 0,
        statusCode: 0,
      });
      throw new ApiError("Network request failed", 0, "NETWORK_ERROR");
    }
  }

  async function executeFormDataRequest<TResponse>({
    formData,
    consentId,
    isAuthRetry,
    isRefreshRetry,
    path,
    preferredUsed,
    sessionToken,
    token,
  }: {
    formData: FormData;
    consentId: string | null;
    isAuthRetry: boolean;
    isRefreshRetry: boolean;
    path: string;
    preferredUsed: boolean;
    sessionToken: string;
    token: string;
  }): Promise<TResponse> {
    const headers: Record<string, string> = {
      Accept: "application/json",
    };

    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    if (consentId) {
      headers["X-PDPA-Consent-ID"] = consentId;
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
          !isAuthRetry &&
          preferredUsed &&
          sessionToken &&
          sessionToken !== token
        ) {
          return executeFormDataRequest<TResponse>({
            formData,
            consentId,
            isAuthRetry: true,
            isRefreshRetry,
            path,
            preferredUsed: false,
            sessionToken,
            token: sessionToken,
          });
        }

        if (
          response.status === 401 &&
          !isRefreshRetry &&
          !isAuthRefreshPath(path) &&
          token
        ) {
          const rotated = await rotateAccessToken();
          if (rotated) {
            return executeFormDataRequest<TResponse>({
              formData,
              consentId,
              isAuthRetry: true,
              isRefreshRetry: true,
              path,
              preferredUsed: false,
              sessionToken: rotated,
              token: rotated,
            });
          }
        }

        if (response.status === 401 && token) {
          await options.sessionStore.clearSession();
          options.onUnauthorized?.();
        }

        emitApiRequestFailed({
          endpointGroup,
          latencyMs,
          retryCount: isAuthRetry || isRefreshRetry ? 1 : 0,
          statusCode: response.status,
        });
        throw new ApiError(
          errorMessage,
          response.status,
          readSafeApiErrorCode(responseBody),
        );
      }

      emitApiSlowResponseIfNeeded(endpointGroup, latencyMs);
      return responseBody as TResponse;
    } catch (error) {
      if (error instanceof ApiError) {
        throw error;
      }

      emitApiRequestFailed({
        endpointGroup,
        latencyMs: Date.now() - startedAt,
        retryCount: isAuthRetry || isRefreshRetry ? 1 : 0,
        statusCode: 0,
      });
      throw new ApiError("Network request failed", 0, "NETWORK_ERROR");
    }
  }

  return {
    get<TResponse = unknown>(path: string) {
      return request<TResponse>("GET", path);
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
    ) {
      return request<TResponse>("PATCH", path, body, headers);
    },
    put<TResponse = unknown>(
      path: string,
      body?: unknown,
      headers?: Record<string, string>,
    ) {
      return request<TResponse>("PUT", path, body, headers);
    },
    async postFormData<TResponse = unknown>(path: string, formData: FormData) {
      const [session, preferredToken, consentId] = await Promise.all([
        options.sessionStore.getSession(),
        options.getPreferredAuthToken?.() ?? null,
        options.getConsentId?.() ?? null,
      ]);
      const preferredUsed =
        typeof preferredToken === "string" && preferredToken.length > 0;
      const sessionToken =
        typeof session?.access_token === "string" ? session.access_token : "";
      const token = (preferredUsed ? preferredToken : sessionToken) ?? "";

      return executeFormDataRequest<TResponse>({
        formData,
        consentId,
        isAuthRetry: false,
        isRefreshRetry: false,
        path,
        preferredUsed,
        sessionToken,
        token,
      });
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
