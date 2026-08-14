import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  listMissingOrders,
  resolveMissingOrderHistoryQueryKey,
} from "@mobile/account/missingOrderResource";

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: vi.fn(),
}));

const { getSharedMobileApiClient } = await import("@mobile/api/sharedClient");

const requestIdentity = { accessToken: "token-a", accountId: "user-a" };
const API_URL = "https://api.example.com";

const emptyPage = { data: [], limit: 10, page: 1, total: 0, totalPages: 0 };

function mockClient() {
  const post = vi.fn().mockResolvedValue(emptyPage);
  vi.mocked(getSharedMobileApiClient).mockResolvedValue({ post } as never);
  return post;
}

/**
 * Search / Status / Date Range on the claim list (founder call 2026-08-14), matching the
 * controls My Wallet already carries.
 *
 * The wallet filters the rows it already holds. This list cannot: it is paginated by the
 * SERVER, so filtering the page in the app would search ten rows out of fifty-two and
 * report "no rejected claims" to a member who has twelve. Every filter therefore travels
 * to the API, and these are the tests that hold it there.
 */
describe("listMissingOrders > server-side filters", () => {
  beforeEach(() => {
    vi.mocked(getSharedMobileApiClient).mockReset();
  });

  it("given no filters > then the request body is unchanged", async () => {
    const post = mockClient();

    await listMissingOrders({ apiUrl: API_URL, page: 1, requestIdentity });

    // Every existing caller passes no filters, and must keep posting exactly what it
    // posts today — an absent filter is not the same as a filter set to "".
    expect(post.mock.calls[0][1]).toEqual({ limit: 10, page: 1, search: "" });
  });

  it("given a status filter > then the status travels to the API", async () => {
    const post = mockClient();

    await listMissingOrders({
      apiUrl: API_URL,
      requestIdentity,
      status: "rejected",
    });

    expect(post.mock.calls[0][1]).toMatchObject({ status: "rejected" });
  });

  it("given a date range > then both bounds travel to the API", async () => {
    const post = mockClient();

    await listMissingOrders({
      apiUrl: API_URL,
      dateFrom: "2026-07-01",
      dateTo: "2026-08-14",
      requestIdentity,
    });

    expect(post.mock.calls[0][1]).toMatchObject({
      dateFrom: "2026-07-01",
      dateTo: "2026-08-14",
    });
  });

  it('given a status of "all" > then no status is sent rather than the word "all"', async () => {
    const post = mockClient();

    // "all" is the UI's word for "no filter". Posting it verbatim would have the API
    // compare it against the four real statuses, match nothing, and hand the member an
    // empty list — the failure this whole layer exists to prevent.
    await listMissingOrders({
      apiUrl: API_URL,
      requestIdentity,
      status: "all",
    });

    expect(post.mock.calls[0][1]).not.toHaveProperty("status");
  });

  it("given a page > then it asks the API for that page rather than slicing locally", async () => {
    const post = mockClient();

    await listMissingOrders({ apiUrl: API_URL, page: 3, requestIdentity });

    expect(post.mock.calls[0][1]).toMatchObject({ page: 3 });
  });
});

/**
 * The cache key is the other half of server-side filtering, and the easier half to forget.
 *
 * React Query serves a cached result whenever the key matches. A key that ignores the
 * filters means picking "Rejected" re-renders the SAME cached page — the member taps a
 * filter, the list does not change, and nothing anywhere reports an error.
 */
describe("resolveMissingOrderHistoryQueryKey > filters are part of the key", () => {
  it("given two different statuses > then the cache keys differ", () => {
    expect(
      resolveMissingOrderHistoryQueryKey(API_URL, requestIdentity, {
        status: "rejected",
      }),
    ).not.toEqual(
      resolveMissingOrderHistoryQueryKey(API_URL, requestIdentity, {
        status: "approved",
      }),
    );
  });

  it("given two different pages > then the cache keys differ", () => {
    expect(
      resolveMissingOrderHistoryQueryKey(API_URL, requestIdentity, { page: 1 }),
    ).not.toEqual(
      resolveMissingOrderHistoryQueryKey(API_URL, requestIdentity, { page: 2 }),
    );
  });

  it("given two different searches > then the cache keys differ", () => {
    expect(
      resolveMissingOrderHistoryQueryKey(API_URL, requestIdentity, {
        search: "GC-1",
      }),
    ).not.toEqual(
      resolveMissingOrderHistoryQueryKey(API_URL, requestIdentity, {
        search: "GC-2",
      }),
    );
  });

  it("given two different date ranges > then the cache keys differ", () => {
    expect(
      resolveMissingOrderHistoryQueryKey(API_URL, requestIdentity, {
        dateFrom: "2026-07-01",
      }),
    ).not.toEqual(
      resolveMissingOrderHistoryQueryKey(API_URL, requestIdentity, {
        dateFrom: "2026-08-01",
      }),
    );
  });

  it("given two accounts on the same filters > then the keys still differ", () => {
    // The account scope is what keeps one member's claims out of another's cache. Adding
    // filters must not dilute it.
    const filters = { status: "rejected" };

    expect(
      resolveMissingOrderHistoryQueryKey(API_URL, requestIdentity, filters),
    ).not.toEqual(
      resolveMissingOrderHistoryQueryKey(
        API_URL,
        { accessToken: "token-b", accountId: "user-b" },
        filters,
      ),
    );
  });
});
