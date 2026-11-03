// @vitest-environment happy-dom
/**
 * The test helper's whole contract (#5307, #5318 round 3 M1): a redesign test
 * runs on the app's own query defaults, with only the retry budget turned off.
 * `setDefaultOptions` replaces the defaults rather than merging them, so the
 * helper carries the app's defaults over by spreading them. Drop a spread and
 * every migrated test is back on the library defaults with nothing failing,
 * which is what these tests are here to catch.
 */
import { useQuery } from "@tanstack/react-query";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const real = vi.hoisted(() => ({
  makeQueryClient: undefined as
    undefined | (() => import("@tanstack/react-query").QueryClient),
}));

vi.mock("@/lib/query/queryClient", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/query/queryClient")>();
  real.makeQueryClient = mod.makeQueryClient;
  return { ...mod, makeQueryClient: vi.fn(mod.makeQueryClient) };
});

import { makeQueryClient } from "@/lib/query/queryClient";

import {
  makeTestQueryClient,
  renderWithAppQueryClient,
} from "./appQueryClient";

afterEach(() => {
  cleanup();
  vi.mocked(makeQueryClient).mockClear();
});

const TWO_MINUTES = 1000 * 60 * 2;
const THIRTY_MINUTES = 1000 * 60 * 30;

describe("makeTestQueryClient", () => {
  it("given the app's query defaults > then the test client has every one of them but retry", () => {
    const app = makeQueryClient().getDefaultOptions().queries ?? {};
    const test = makeTestQueryClient().getDefaultOptions().queries ?? {};

    // The keys the browser runs on, read off the app's own client, so a default
    // added there is checked here without editing this test.
    const carried = Object.keys(app).filter((key) => key !== "retry");
    expect(carried.length).toBeGreaterThan(0);
    for (const key of carried) {
      expect(test[key as keyof typeof test], key).toBe(
        app[key as keyof typeof app],
      );
    }
    expect(Object.keys(test).sort()).toEqual(Object.keys(app).sort());
  });

  it("given the app's client today > then two minutes stale, thirty cached, no refetch, no retry", () => {
    const { queries, mutations } = makeTestQueryClient().getDefaultOptions();

    expect(queries).toMatchObject({
      staleTime: TWO_MINUTES,
      gcTime: THIRTY_MINUTES,
      refetchOnMount: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      retry: false,
    });
    expect(mutations).toMatchObject({ retry: false });
  });

  it("given app defaults beyond queries and mutations > then the test client keeps them too", () => {
    const hydrate = { queries: { gcTime: 5 } };
    vi.mocked(makeQueryClient).mockImplementationOnce(() => {
      const client = real.makeQueryClient!();
      client.setDefaultOptions({ ...client.getDefaultOptions(), hydrate });
      return client;
    });

    expect(makeTestQueryClient().getDefaultOptions().hydrate).toBe(hydrate);
  });
});

describe("renderWithAppQueryClient", () => {
  function Reader({ queryFn }: { queryFn: () => Promise<string> }) {
    const { data } = useQuery({ queryKey: ["contract", "read"], queryFn });
    return <p>{data ?? "loading"}</p>;
  }

  it("given a second mount within the stale time > then the read is served from the cache, one fetch in all", async () => {
    const queryFn = vi.fn(async () => "fetched");
    const first = renderWithAppQueryClient(<Reader queryFn={queryFn} />);
    await screen.findByText("fetched");
    first.unmount();

    // The same client, as one browser session: the library defaults would
    // refetch here (stale at once, refetch on mount).
    renderWithAppQueryClient(<Reader queryFn={queryFn} />, first.client);
    expect(screen.getByText("fetched")).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it("given a failed read > then it reports at once, with no retry", async () => {
    const queryFn = vi.fn(async (): Promise<string> => {
      throw new Error("down");
    });
    const { client } = renderWithAppQueryClient(<Reader queryFn={queryFn} />);

    await waitFor(() =>
      expect(client.getQueryState(["contract", "read"])?.status).toBe("error"),
    );
    expect(queryFn).toHaveBeenCalledTimes(1);
  });
});
