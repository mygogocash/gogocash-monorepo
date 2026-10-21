import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// #2841 — All Brands (classic and the design-mix brands page share this hook)
// read one page of 80 shops, so a market with more live shops lost some on
// every visit. The hook must read every page the API reports.

const browseMocks = vi.hoisted(() => ({
  get: vi.fn(),
}));

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({ get: browseMocks.get }),
}));
vi.mock("@mobile/auth/useMobileSessionHydrated", () => ({
  useMobileSessionHydrated: () => true,
}));
vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api-staging.gogocash.co",
  }),
}));
vi.mock("@mobile/i18n/useCatalogCountry", () => ({
  useCatalogCountry: () => "TH",
}));

import { useDirectoryOfferBrowse } from "@mobile/account/useDirectoryOfferBrowse";

function offerPage(page: number, totalPages: number, ids: readonly string[]) {
  return {
    data: ids.map((_id) => ({
      _id,
      countries: "Thailand",
      offer_name: `Shop ${_id}`,
      offer_name_display: `Shop ${_id}`,
    })),
    limit: 80,
    page,
    total: totalPages * 80,
    totalPages,
  };
}

function pageOf(path: string): number {
  return Number(new URL(path, "https://api.test").searchParams.get("page"));
}

function renderBrowse() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
  return renderHook(() => useDirectoryOfferBrowse(true), { wrapper });
}

describe("useDirectoryOfferBrowse reads every page (#2841)", () => {
  beforeEach(() => {
    browseMocks.get.mockReset();
  });

  it("given a market with three pages of shops > then the shops on later pages are listed too", async () => {
    const pages: Record<number, ReturnType<typeof offerPage>> = {
      1: offerPage(1, 3, ["a", "b"]),
      2: offerPage(2, 3, ["c"]),
      3: offerPage(3, 3, ["shopee"]),
    };
    browseMocks.get.mockImplementation(
      async (path: string) => pages[pageOf(path)],
    );

    const { result } = renderBrowse();

    await waitFor(() => {
      expect(result.current.status).toBe("ready");
    });
    expect(result.current.stores?.map((store) => store.id)).toEqual([
      "a",
      "b",
      "c",
      "shopee",
    ]);
    expect(
      browseMocks.get.mock.calls.map(([path]) => pageOf(path as string)),
    ).toEqual([1, 2, 3]);
  });

  it("given a later page fails > then the load fails rather than showing a short list", async () => {
    browseMocks.get.mockImplementation(async (path: string) => {
      if (pageOf(path) === 2) throw new Error("network");
      return offerPage(pageOf(path), 2, [`id-${pageOf(path)}`]);
    });

    const { result } = renderBrowse();

    await waitFor(() => {
      expect(result.current.status).toBe("error");
    });
  });
});
