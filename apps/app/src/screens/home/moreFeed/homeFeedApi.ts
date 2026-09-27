import { clampHomeFeedLimit, type HomeFeedResponse } from "@gogocash/contracts";

import { ApiError, type MobileApiRequestOptions } from "@mobile/api/client";
import type { AccountDataSource } from "@mobile/auth/routeGuard";

import { HOME_FEED_PAGE_SIZE, parseHomeFeedResponse } from "./homeFeedModel";

/*
 * Client for the PUBLIC `GET /offer/home-feed?country=&cursor=&limit=` (S13).
 *
 * It rides the shared mobile API client like every other public catalog read
 * (top brands, public coupons), so it inherits the client's network-error
 * classification, telemetry and abort handling. The route is public: the
 * server never reads a member from it, and the response is the same for
 * guests and members.
 *
 * Nothing here logs. A failure surfaces as a typed error the feed renders as
 * its error or offline state; no URL, cursor or payload is ever printed.
 */

export const HOME_FEED_PATH = "/offer/home-feed";

/** The one slice of the API client this module needs (a fake in tests). */
export type HomeFeedApiClient = {
  get: <TResponse = unknown>(
    path: string,
    requestOptions?: MobileApiRequestOptions,
  ) => Promise<TResponse>;
};

export type HomeFeedRequestFailure = "malformed";

/** The body came back but is not a feed page (a proxy HTML page, an error envelope). */
export class HomeFeedRequestError extends Error {
  constructor(readonly failure: HomeFeedRequestFailure) {
    super(`Home feed request failed: ${failure}`);
    this.name = "HomeFeedRequestError";
  }
}

/**
 * Whether this build may call the feed at all: the client flag is on, the app
 * reads the real backend (fixtures and disabled modes render no feed), and an
 * API URL is configured.
 */
export function isHomeFeedLive({
  accountDataSource,
  apiUrl,
  flagEnabled,
}: {
  readonly accountDataSource: AccountDataSource;
  readonly apiUrl: string;
  readonly flagEnabled: boolean;
}): boolean {
  return flagEnabled && accountDataSource === "backend" && apiUrl.trim().length > 0;
}

export function buildHomeFeedPath({
  country,
  cursor,
  limit = HOME_FEED_PAGE_SIZE,
}: {
  /** ISO market from `resolveApiCountryParam`; null omits it (server default market). */
  readonly country: string | null;
  /** Opaque server cursor; null asks for page 1. */
  readonly cursor: string | null;
  readonly limit?: number;
}): string {
  const params: string[] = [];
  if (country) params.push(`country=${encodeURIComponent(country)}`);
  if (cursor) params.push(`cursor=${encodeURIComponent(cursor)}`);
  params.push(`limit=${clampHomeFeedLimit(limit)}`);
  return `${HOME_FEED_PATH}?${params.join("&")}`;
}

export async function fetchHomeFeedPage(
  client: HomeFeedApiClient,
  {
    country,
    cursor,
    signal,
  }: {
    readonly country: string | null;
    readonly cursor: string | null;
    readonly signal?: AbortSignal;
  },
): Promise<HomeFeedResponse> {
  const body = await client.get<unknown>(buildHomeFeedPath({ country, cursor }), { signal });
  const page = parseHomeFeedResponse(body);
  if (!page) throw new HomeFeedRequestError("malformed");
  return page;
}

/**
 * Offline only for the client's explicit network failure (or a browser that
 * reports itself offline). Status 0 also carries local guards such as
 * SESSION_STORE_UNAVAILABLE, which are real errors, not connectivity.
 */
export function isHomeFeedOfflineError(error: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  return error instanceof ApiError && error.code === "NETWORK_ERROR";
}
