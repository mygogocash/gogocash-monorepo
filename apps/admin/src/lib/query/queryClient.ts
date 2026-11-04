"use client";

import { QueryClient, environmentManager } from "@tanstack/react-query";

/**
 * A 4xx does not fix itself, so the library default of 3 retries turns one
 * not-found or permission-denied into four requests and roughly seven seconds
 * of backoff before the operator sees anything — which is why a dead endpoint
 * reads as a page stuck on "Loading…" rather than as an error.
 *
 * 408 (timeout) and 429 (rate limited) are the exceptions: those genuinely do
 * clear on their own, and `getApiErrorMessage` already tells the operator to
 * wait and retry, so they keep the retry budget.
 *
 * Reading `status` off a bare object on purpose. The axios interceptor in
 * `lib/axios/client.ts` rejects with `error.response` (an AxiosResponse, NOT an
 * AxiosError), so there is no `error.response.status` to read here — but it
 * does carry `status` directly. Network-level failures are rethrown as plain
 * `Error`s with no status at all, and those still retry.
 */
export function retryOnlyTransient(
  failureCount: number,
  error: unknown,
): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === "number" && status >= 400 && status < 500) {
    return status === 408 || status === 429 ? failureCount < 3 : false;
  }
  return failureCount < 3;
}

/**
 * Query client factory + server/browser split.
 *
 * WHY THE SPLIT: `'use client'` does NOT mean "browser only" — client
 * components are still rendered on the server during SSR, so this module is
 * evaluated in the Node server bundle too. A module-level singleton therefore
 * lives for the whole SERVER PROCESS and is shared by every operator's render,
 * not per request.
 *
 * That is currently harmless only because nothing populates the cache
 * server-side. The moment any server-side prefetch or `HydrationBoundary`
 * lands, operator A's dashboard and withdrawal data would be written into that
 * process-wide cache and read back into operator B's initial HTML — and the
 * defaults below make it worse, because `refetchOnMount: false` plus a two
 * minute `staleTime` means the stale data is served rather than refetched.
 *
 * So: a fresh client per render on the server, a singleton in the browser.
 */
export function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        refetchOnWindowFocus: false,
        refetchOnMount: false,
        refetchOnReconnect: false,
        // List/read queries: avoid refetch churn; override per-query for live data.
        staleTime: 1000 * 60 * 2,
        gcTime: 1000 * 60 * 30,
        retry: retryOnlyTransient,
      },
    },
  });
}

let browserQueryClient: QueryClient | undefined = undefined;

export function getQueryClient() {
  // `environmentManager.isServer()` rather than the exported `isServer`
  // constant: the constant is a boolean fixed when the module is first
  // evaluated, the manager resolves at call time.
  if (environmentManager.isServer()) {
    // Server: never shared. One client per render, discarded with the request.
    return makeQueryClient();
  }

  // Browser: reuse one client. This matters if React suspends during the
  // initial render — remaking the client there would throw away the cache.
  if (!browserQueryClient) {
    browserQueryClient = makeQueryClient();

    // Optional: persist selected query keys to localStorage for faster repeat
    // visits. Only enable after auditing keys for non-sensitive data; use
    // `dehydrateOptions.shouldDehydrateQuery`. This belongs here, in the
    // browser branch, where `window` is guaranteed to exist.
  }

  return browserQueryClient;
}
