import { ApiError } from "@/types/api";
import { friendlyStatusMessage } from "@/lib/getApiErrorMessage";
import {
  runStaticMockRequest,
  sendAdminRequest,
  shouldUseStaticMock,
} from "@/lib/axios/requestCore";
import {
  resolveAdminApiBaseURL,
  resolveAdminRuntimeApiUrl,
} from "@/lib/backendProxy";
import {
  isAdminDirectApiEnabled,
  resolveAdminTransportBaseURL,
} from "@/lib/adminDirectApi";
import { AxiosRequestConfig } from "axios";
import { resolveWorkersUpstream } from "@/lib/adminWorkersUpstream";

export class ApiClientCore {
  protected getRuntimeApiUrl(): string | undefined {
    const isBrowser = typeof window !== "undefined";
    return resolveAdminRuntimeApiUrl({
      isBrowser,
      publicApiUrl: process.env.NEXT_PUBLIC_API_URL,
      serverApiUrl: process.env["API_URL"],
    });
  }

  /** Dormant prototype; adminDirectApi currently hard-disables browser use. */
  protected get directApi(): boolean {
    return isAdminDirectApiEnabled();
  }

  protected getBaseURL(): string {
    const isBrowser = typeof window !== "undefined";
    if (!isBrowser && resolveWorkersUpstream().onWorkers) {
      // Preview D2: on Workers the server reaches the API only through the
      // ADMIN_SYNTHETIC_API binding, never a URL from this client.
      throw new Error(
        "On Cloudflare Workers the admin server calls its API through the ADMIN_SYNTHETIC_API binding, not the API client.",
      );
    }
    const realApiUrl = this.getRuntimeApiUrl();
    if (this.directApi && isBrowser && realApiUrl) {
      return resolveAdminTransportBaseURL({
        realApiUrl,
        isBrowser,
        directApi: true,
        bffBaseUrl: "/api/backend",
        mockBaseUrl: "/api/mock",
      });
    }
    return resolveAdminApiBaseURL({
      realApiUrl,
      isBrowser,
      appOrigin: process.env.NEXTAUTH_URL || "http://localhost:3000",
    });
  }

  protected get isRealApi(): boolean {
    return Boolean(this.getRuntimeApiUrl());
  }

  protected async request<T>(
    endpoint: string,
    options: RequestInit = {},
  ): Promise<T> {
    const axios = await import("axios");
    const baseURL = this.getBaseURL();
    const url = `${baseURL}${endpoint}`;

    const method = (options.method || "GET").toUpperCase();
    let parsedBody: unknown = undefined;
    if (options.body) {
      try {
        parsedBody = JSON.parse(options.body as string);
      } catch {
        parsedBody = undefined;
      }
    }

    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json",
      ...options.headers,
    } as Record<string, string>;

    // Header hygiene, direct-mode auth + `withCredentials`, refresh-once-and-
    // retry, and the sign-in redirect all live in the request core shared with
    // lib/axios/client.ts, so a 401 recovers identically in both layers.
    const ctx = {
      realApi: this.isRealApi,
      apiOrigin: this.getRuntimeApiUrl(),
    };
    const config = { url, method, headers, data: parsedBody };

    if (shouldUseStaticMock(ctx.realApi)) {
      const result = await runStaticMockRequest({
        method,
        url: new URL(url, window.location.origin),
        body: parsedBody,
      });
      if (result.status >= 400) {
        const data = result.body as { message?: string; errors?: unknown };
        const apiError: ApiError = {
          message: data?.message || friendlyStatusMessage(result.status),
          status: result.status,
          errors: data?.errors as ApiError["errors"],
        };
        throw apiError;
      }
      return result.body as T;
    }

    try {
      const response = await sendAdminRequest(
        config as AxiosRequestConfig,
        (prepared) => axios.default(prepared),
        ctx,
      );
      return response.data;
    } catch (error) {
      if (axios.default.isAxiosError(error) && error.response) {
        // Prefer the backend's own message (RolesGuard etc.); otherwise use
        // plain, status-aware copy — never a raw "HTTP Error 403".
        // Preserve Nest structured `code`/`reason` so getApiErrorMessage can
        // append ops-actionable detail for POLICY_* 503s (#407).
        const data = error.response.data as
          | {
              message?: string | string[];
              errors?: Record<string, string[]>;
              code?: string;
              reason?: string;
            }
          | undefined;
        const rawMessage = data?.message;
        const message = Array.isArray(rawMessage)
          ? rawMessage.filter((part) => typeof part === "string").join(", ") ||
            friendlyStatusMessage(error.response.status)
          : rawMessage || friendlyStatusMessage(error.response.status);
        throw Object.assign(new Error(message), {
          status: error.response.status,
          errors: data?.errors,
          ...(typeof data?.code === "string" ? { code: data.code } : {}),
          ...(typeof data?.reason === "string" ? { reason: data.reason } : {}),
        } satisfies Partial<ApiError>);
      }

      // No HTTP response reached us (offline, DNS, CORS, timeout). Never surface
      // the raw transport string — show a friendly, actionable message. Still an
      // Error instance so `instanceof Error` narrowing / global handlers work.
      throw Object.assign(
        new Error(
          "Couldn't reach the server. Check your connection and try again.",
        ),
        {
          status: 0,
        } satisfies Partial<ApiError>,
      );
    }
  }

  // Generic API method for custom endpoints
  async get<T>(endpoint: string, token?: string): Promise<T> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<T>(endpoint, {
      method: "GET",
      headers,
    });
  }

  async post<T>(
    endpoint: string,
    data: Record<string, unknown>,
    token?: string,
  ): Promise<T> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<T>(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(data),
    });
  }

  async put<T>(
    endpoint: string,
    data: Record<string, unknown>,
    token?: string,
  ): Promise<T> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<T>(endpoint, {
      method: "PUT",
      headers,
      body: JSON.stringify(data),
    });
  }

  async delete<T>(endpoint: string, token?: string): Promise<T> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return this.request<T>(endpoint, {
      method: "DELETE",
      headers,
    });
  }
}
