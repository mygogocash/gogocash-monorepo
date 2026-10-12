import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The shop page's data (owner, 2026-10-11: shops only, every shop, a page at a
 * time). While a new page or search loads, the old page's shops must not stay
 * on screen as if they were the answer; refresh reloads what is in view; when
 * switched off, nothing is asked of the server.
 */
const api = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock("@mobile/api/sharedClient", () => ({ getSharedMobileApiClient: async () => ({ get: api.get }) }));
vi.mock("@mobile/auth/useMobileSessionHydrated", () => ({ useMobileSessionHydrated: () => true }));
vi.mock("@mobile/i18n/useCatalogCountry", () => ({ useCatalogCountry: () => "TH" }));
vi.mock("@mobile/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/config/env")>();
  return { ...actual, getMobileEnv: () => ({ ...actual.getMobileEnv(), apiUrl: "http://api" }) };
});

import { useXtraShopsPage } from "@mobile/account/useXtraShopsPage";

function row(shopId: number, shopName: string) {
  return { cashbackRate: 0.5, offerId: "offer-1", shopId, shopLink: "https://shopee.co.th/shop/1", shopName };
}

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return createElement(QueryClientProvider, { client }, children);
}

beforeEach(() => {
  api.get.mockReset();
});

describe("useXtraShopsPage", () => {
  it("page change > loading with none of the old page's shops, until the new page arrives", async () => {
    let releasePage2: (value: unknown) => void = () => {};
    api.get.mockImplementation((path: string) =>
      path.includes("page=2")
        ? new Promise((resolve) => {
            releasePage2 = resolve;
          })
        : Promise.resolve({ data: [row(1, "B&W.th")], total: 30, totalPages: 2 }),
    );
    const { rerender, result } = renderHook((page: number) => useXtraShopsPage({ enabled: true, page, query: "", sort: "highest_cashback" }), {
      initialProps: 1,
      wrapper,
    });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.stores.map((store) => store.brand)).toEqual(["B&W.th"]);

    rerender(2);

    expect(result.current.status).toBe("loading");
    expect(result.current.stores).toEqual([]);
    await waitFor(() => expect(api.get).toHaveBeenCalledWith(expect.stringContaining("page=2")));
    await act(async () => releasePage2({ data: [row(25, "BoxHero")], total: 30, totalPages: 2 }));
    await waitFor(() => expect(result.current.stores.map((store) => store.brand)).toEqual(["BoxHero"]));
  });

  it("refresh > asks the server again for the page in view", async () => {
    api.get.mockResolvedValue({ data: [row(1, "B&W.th")], total: 1, totalPages: 1 });
    const { result } = renderHook(() => useXtraShopsPage({ enabled: true, page: 1, query: "", sort: "highest_cashback" }), { wrapper });
    await waitFor(() => expect(result.current.status).toBe("ready"));

    await act(async () => result.current.retry());

    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
  });

  it("switched off > idle, and refresh asks nothing", async () => {
    const { result } = renderHook(() => useXtraShopsPage({ enabled: false, page: 1, query: "", sort: "highest_cashback" }), { wrapper });

    await act(async () => result.current.retry());

    expect(result.current.status).toBe("idle");
    expect(api.get).not.toHaveBeenCalled();
  });
});
