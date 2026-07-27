import {
  API_SLOW_THRESHOLD_MS,
  toEndpointGroup,
} from "@mobile/analytics/endpointGroup";
import {
  trackApiRequestFailed,
  trackApiSlowResponse,
} from "@mobile/analytics/events";
import type { MobileSessionStore } from "@mobile/auth/session";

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

export function createMobileApiClient(options: MobileApiClientOptions) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const baseUrl = normalizeBaseUrl(options.baseUrl);

  async function request<TResponse>(
    method: MobileApiMethod,
    path: string,
    body?: unknown,
    customHeaders: Record<string, string> = {},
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
      method,
      path,
      preferredUsed,
      sessionToken,
      token: initialToken,
    });
  }

  async function executeRequest<TResponse>({
    body,
    consentId,
    customHeaders,
    isAuthRetry,
    method,
    path,
    preferredUsed,
    sessionToken,
    token,
  }: {
    body?: unknown;
    consentId: string | null;
    customHeaders: Record<string, string>;
    isAuthRetry: boolean;
    method: MobileApiMethod;
    path: string;
    preferredUsed: boolean;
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
            method,
            path,
            preferredUsed: false,
            sessionToken,
            token: sessionToken,
          });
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
          retryCount: isAuthRetry ? 1 : 0,
          statusCode: response.status,
        });
        throw new ApiError(errorMessage, response.status);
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
        retryCount: isAuthRetry ? 1 : 0,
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
    ) {
      return request<TResponse>("POST", path, body, headers);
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
    postFormData<TResponse = unknown>(path: string, formData: FormData) {
      return requestFormData<TResponse>(path, formData, options);
    },
  };
}

async function requestFormData<TResponse>(
  path: string,
  formData: FormData,
  options: MobileApiClientOptions,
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
  const token = (preferredUsed ? preferredToken : sessionToken) ?? "";

  return executeFormDataRequest<TResponse>({
    formData,
    consentId,
    isAuthRetry: false,
    options,
    path,
    preferredUsed,
    sessionToken,
    token,
  });
}

async function executeFormDataRequest<TResponse>({
  formData,
  consentId,
  isAuthRetry,
  options,
  path,
  preferredUsed,
  sessionToken,
  token,
}: {
  formData: FormData;
  consentId: string | null;
  isAuthRetry: boolean;
  options: MobileApiClientOptions;
  path: string;
  preferredUsed: boolean;
  sessionToken: string;
  token: string;
}): Promise<TResponse> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const baseUrl = normalizeBaseUrl(options.baseUrl);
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

      // Mirror executeRequest: a preferred (e.g. Firebase) token 401 falls back
      // once to the stored backend JWT before the session is treated as bad.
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
          options,
          path,
          preferredUsed: false,
          sessionToken,
          token: sessionToken,
        });
      }

      if (response.status === 401 && token) {
        await options.sessionStore.clearSession();
        options.onUnauthorized?.();
      }

      emitApiRequestFailed({
        endpointGroup,
        latencyMs,
        retryCount: isAuthRetry ? 1 : 0,
        statusCode: response.status,
      });
      throw new ApiError(errorMessage, response.status);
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
      retryCount: isAuthRetry ? 1 : 0,
      statusCode: 0,
    });
    throw new ApiError("Network request failed", 0, "NETWORK_ERROR");
  }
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
