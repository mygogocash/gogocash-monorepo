import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Search fed every keystroke straight into the query key, so typing "adidas"
// sent six searches (20 results each; 80 in the Brands and Shops directories).
const get = vi.hoisted(() => vi.fn(async (_path: string) => ({ data: [], total: 0 })));
vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({ get }),
}));
vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ accountDataSource: "backend", apiUrl: "http://api.test" }),
}));
vi.mock("@mobile/auth/useMobileSessionHydrated", () => ({
  useMobileSessionHydrated: () => true,
}));
vi.mock("@mobile/i18n/useCatalogCountry", () => ({
  useCatalogCountry: () => "TH",
}));

const { SEARCH_DEBOUNCE_MS } = await import("@mobile/hooks/useDebouncedValue");
const { useOfferSearch } = await import("@mobile/account/useOfferSearch");
const { useDirectoryOfferSearch } = await import("@mobile/account/useDirectoryOfferSearch");

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return createElement(QueryClientProvider, { client }, children);
}

async function typeLetters(rerender: (props: { query: string }) => void, word: string) {
  for (let i = 1; i <= word.length; i += 1) {
    rerender({ query: word.slice(0, i) });
    await act(async () => {
      vi.advanceTimersByTime(80);
    });
  }
  await act(async () => {
    vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS + 10);
  });
}

describe("search > debounced", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    get.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("given someone types a word > then the shop search sends one request, for the whole word", async () => {
    const { rerender } = renderHook(({ query }) => useOfferSearch(query), {
      initialProps: { query: "" },
      wrapper,
    });

    await typeLetters(rerender, "adidas");

    expect(get).toHaveBeenCalledTimes(1);
    expect(String(get.mock.calls[0]?.[0])).toContain("adidas");
  });

  it("given someone types a word > then the directory search sends one request, for the whole word", async () => {
    const { rerender } = renderHook(({ query }) => useDirectoryOfferSearch(query, true), {
      initialProps: { query: "" },
      wrapper,
    });

    await typeLetters(rerender, "nike");

    expect(get).toHaveBeenCalledTimes(1);
    expect(String(get.mock.calls[0]?.[0])).toContain("nike");
  });

  it("given the field is cleared > then search goes idle at once, without waiting", async () => {
    const { rerender, result } = renderHook(({ query }) => useDirectoryOfferSearch(query, true), {
      initialProps: { query: "" },
      wrapper,
    });
    await typeLetters(rerender, "nike");

    rerender({ query: "" });

    expect(result.current.status).toBe("idle");
  });
});
