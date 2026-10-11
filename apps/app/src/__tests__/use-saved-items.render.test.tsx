import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * รายการโปรด: one shared answer to "is this shop / product saved?" for every heart and
 * the page. A tap shows at once; if the server refuses, the heart goes back. Without a
 * signed-in member (or with test data) nothing is sent, as today's brand heart.
 */
const state = vi.hoisted(() => ({ backend: true, signedIn: true }));
const resource = vi.hoisted(() => ({ fetchSavedProducts: vi.fn(), fetchSavedShops: vi.fn(), setSavedItem: vi.fn() }));

vi.mock("@mobile/account/savedItemsResource", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/account/savedItemsResource")>()),
  ...resource,
}));
vi.mock("@mobile/auth/useMobileSessionHydrated", () => ({ useMobileSessionHydrated: () => true }));
vi.mock("@mobile/i18n/useCatalogCountry", () => ({ useCatalogCountry: () => "TH" }));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => (state.signedIn ? { _id: "user-1", access_token: "session-token" } : null),
}));
vi.mock("@mobile/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/config/env")>();
  return {
    ...actual,
    getMobileEnv: () => ({ ...actual.getMobileEnv(), accountDataSource: state.backend ? "backend" : "fixtures", apiUrl: "http://api" }),
  };
});

import { useSavedItems } from "@mobile/account/useSavedItems";

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return createElement(QueryClientProvider, { client }, children);
}

beforeEach(() => {
  state.backend = true;
  state.signedIn = true;
  resource.fetchSavedProducts.mockReset();
  resource.fetchSavedShops.mockReset();
  resource.setSavedItem.mockReset();
});

describe("useSavedItems", () => {
  it("signed in > given saved products on the server > then those hearts read saved", async () => {
    resource.fetchSavedProducts.mockResolvedValue({ refs: ["pack"] });
    const { result } = renderHook(() => useSavedItems("product"), { wrapper });

    await waitFor(() => expect(result.current.status).toBe("ready"));

    expect(result.current.isSaved("pack")).toBe(true);
    expect(result.current.isSaved("earbuds")).toBe(false);
  });

  it("signed in > given a tap > then saved at once, and the server is asked to keep it", async () => {
    resource.fetchSavedProducts.mockResolvedValue({ refs: [] });
    // The server has not answered yet: the heart must already read saved.
    resource.setSavedItem.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useSavedItems("product"), { wrapper });
    await waitFor(() => expect(result.current.status).toBe("ready"));

    act(() => result.current.toggle("earbuds"));

    await waitFor(() => expect(result.current.isSaved("earbuds")).toBe(true));
    expect(resource.setSavedItem).toHaveBeenCalledWith(expect.objectContaining({ kind: "product", ref: "earbuds", saved: true }));
  });

  it("signed in > given the server refuses > then the heart goes back", async () => {
    resource.fetchSavedShops.mockResolvedValue({ refs: ["7"], stores: [] });
    let refuse: (error: Error) => void = () => {};
    resource.setSavedItem.mockImplementation(() => new Promise((_, reject) => (refuse = reject)));
    const { result } = renderHook(() => useSavedItems("shop"), { wrapper });
    await waitFor(() => expect(result.current.isSaved("7")).toBe(true));

    act(() => result.current.toggle("7"));
    await waitFor(() => expect(result.current.isSaved("7")).toBe(false));
    await act(async () => refuse(new Error("500")));

    await waitFor(() => expect(result.current.isSaved("7")).toBe(true));
  });

  it("signed in > given a saved shop removed > then it leaves the page's shop cards too", async () => {
    const store = { brand: "BoxHero", id: "xtra-7", xtraShopId: 7 };
    resource.fetchSavedShops.mockResolvedValue({ refs: ["7"], stores: [store] });
    resource.setSavedItem.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useSavedItems("shop"), { wrapper });
    await waitFor(() => expect(result.current.stores).toHaveLength(1));

    act(() => result.current.toggle("7"));

    await waitFor(() => expect(result.current.stores).toHaveLength(0));
  });

  it("test data > given a tap > then it flips here and nothing is sent", async () => {
    state.backend = false;
    const { result } = renderHook(() => useSavedItems("product"), { wrapper });
    await waitFor(() => expect(result.current.status).toBe("ready"));

    act(() => result.current.toggle("pack"));

    await waitFor(() => expect(result.current.isSaved("pack")).toBe(true));
    expect(resource.fetchSavedProducts).not.toHaveBeenCalled();
    expect(resource.setSavedItem).not.toHaveBeenCalled();
  });

  it("signed out > given a tap > then nothing is sent", async () => {
    state.signedIn = false;
    const { result } = renderHook(() => useSavedItems("shop"), { wrapper });
    await waitFor(() => expect(result.current.status).toBe("ready"));

    act(() => result.current.toggle("7"));

    expect(resource.fetchSavedShops).not.toHaveBeenCalled();
    expect(resource.setSavedItem).not.toHaveBeenCalled();
  });
});
