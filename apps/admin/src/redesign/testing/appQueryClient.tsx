import type { QueryClient } from "@tanstack/react-query";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, type RenderResult } from "@testing-library/react";
import type { ReactElement } from "react";

import { makeQueryClient } from "@/lib/query/queryClient";

/**
 * The app's own query client for a redesign test (#5307).
 *
 * A test on `new QueryClient()` runs on the library defaults: refetch on every
 * mount, nothing cached. The browser runs on `makeQueryClient()`: a 2 minute
 * `staleTime`, no refetch on mount, a 30 minute cache. A page that reads state
 * another page or a write has changed is stale in the browser and fresh in such
 * a test, so the bug never shows (#5249: 4 of 43 tests failed once moved onto
 * the app's client). `check-redesign-guards.mjs` refuses `new QueryClient(` in
 * redesign tests.
 *
 * Only the retry budget differs from the app: a failed read or write is
 * reported at once, so an error-state test does not wait out seven seconds of
 * backoff or count the retries as extra calls. A test that pins the retry
 * policy itself should call `makeQueryClient()` directly.
 *
 * `setDefaultOptions` replaces the defaults, it does not merge them, so every
 * level is spread from the app's own. `appQueryClient.test.tsx` pins it.
 */
export function makeTestQueryClient(): QueryClient {
  const client = makeQueryClient();
  const defaults = client.getDefaultOptions();
  client.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retry: false },
    mutations: { ...defaults.mutations, retry: false },
  });
  return client;
}

/**
 * `render(ui)` inside a provider on the app's query client, returning the
 * client too. The provider is the render's wrapper, so `rerender` keeps it.
 */
export function renderWithAppQueryClient(
  ui: ReactElement,
  client: QueryClient = makeTestQueryClient(),
): RenderResult & { client: QueryClient } {
  const view = render(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  return { ...view, client };
}
