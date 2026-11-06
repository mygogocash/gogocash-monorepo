// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildMemberHub } from "./memberModel";
import { useMemberRecord } from "./useMemberRecord";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

const h = vi.hoisted(() => ({ fetcherPost: vi.fn(), get: vi.fn() }));

vi.mock("@/lib/axios/client", () => ({
  default: { patch: vi.fn(), get: h.get },
  fetcherPost: h.fetcherPost,
  fetcher: vi.fn(),
}));
vi.mock("@/lib/api", () => ({ apiClient: { markWithdrawPaid: vi.fn() } }));

// The API's row for a request the payout-details expiry job ended (#3473).
const expiredRow = {
  _id: "w-expired",
  address: "",
  account_number: "0123456789",
  account_name: "สมชาย ใจดี | Somchai Jaidee",
  bank_name: "Kasikorn Bank",
  amount_total: 2000,
  amount_net: 1980,
  percent_fee: 1,
  status: "rejected",
  rejection_code: "payout_details_expired",
  method: "bank_transfer",
  tx_hash: "",
  tx_hash_record: "",
  user_id: "u1",
  conversion_id: [],
  currency: "THB",
  mycashback_id: [],
  slip_file: "",
  createdAt: "2026-10-14T02:12:00.000Z",
  updatedAt: "2026-10-14T02:12:00.000Z",
  __v: 0,
};

// The API's row for a USDC payout request. A token row prints at six decimals (#3106 owner call 3).
const usdcRow = {
  _id: "w-usdc",
  address: "",
  account_number: "",
  account_name: "",
  bank_name: "",
  amount_total: 10.5555,
  amount_net: 10.2205,
  percent_fee: 0,
  status: "pending",
  method: "crypto",
  tx_hash: "",
  tx_hash_record: "",
  user_id: "u1",
  conversion_id: [],
  currency: "USDC",
  mycashback_id: [],
  slip_file: "",
  createdAt: "2026-10-01T03:00:00.000Z",
  updatedAt: "2026-10-01T03:00:00.000Z",
  __v: 0,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useMemberRecord > the API's rejection code reaches the hub (#3473, #4356)", () => {
  it("given an expiry-job rejection > then the record carries the code and the hub pill reads Expired", async () => {
    h.fetcherPost.mockImplementation(async (url: string) =>
      url.startsWith("/withdraw/list-check-admin/")
        ? {
            user: { _id: "u1", username: "somchai.p", email: "s@example.com" },
            withdrawList: [expiredRow],
          }
        : {},
    );
    const client = makeTestQueryClient();
    const { result } = renderHook(() => useMemberRecord("u1", null), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    if (result.current.phase !== "ready") throw new Error("not ready");
    expect(result.current.source.withdrawals[0]?.rejectionCode).toBe(
      "payout_details_expired",
    );
    const withdrawals = buildMemberHub(result.current.source).cards.find(
      (card) => card.kind === "withdrawals",
    );
    if (withdrawals?.kind !== "withdrawals") throw new Error("missing");
    expect(withdrawals.rows[0]?.pill).toMatchObject({ label: "Expired" });
  });
});

describe("useMemberRecord > a refused member read (#5363)", () => {
  it("given a 403 on list-check > then the error phase carries the answer, so the page can tell a refusal from a failure", async () => {
    const refusal = {
      status: 403,
      data: {
        statusCode: 403,
        message: "This record is outside your assigned markets.",
      },
    };
    h.fetcherPost.mockImplementation(async (url: string) => {
      if (url.startsWith("/withdraw/list-check-admin/")) throw refusal;
      return {};
    });
    const client = makeTestQueryClient();
    const { result } = renderHook(() => useMemberRecord("u1", null), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    await waitFor(() => expect(result.current.phase).toBe("error"));
    expect(result.current).toMatchObject({
      phase: "error",
      message: "This record is outside your assigned markets.",
      error: refusal,
    });
  });
});

describe("useMemberRecord > a token request reaches the hub in its own currency (#3106 owner call 3)", () => {
  it("given a USDC payout request > then the record carries USDC and the withdrawals card prints six decimals", async () => {
    h.fetcherPost.mockImplementation(async (url: string) =>
      url.startsWith("/withdraw/list-check-admin/")
        ? {
            user: { _id: "u1", username: "somchai.p", email: "s@example.com" },
            withdrawList: [expiredRow, usdcRow],
          }
        : {},
    );
    const client = makeTestQueryClient();
    const { result } = renderHook(() => useMemberRecord("u1", null), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    if (result.current.phase !== "ready") throw new Error("not ready");
    expect(
      result.current.source.withdrawals.map((row) => row.currency),
    ).toEqual(["THB", "USDC"]);
    const withdrawals = buildMemberHub(result.current.source).cards.find(
      (card) => card.kind === "withdrawals",
    );
    if (withdrawals?.kind !== "withdrawals") throw new Error("missing");
    expect(withdrawals.rows.map((row) => row.value)).toEqual([
      "1,980.00 THB",
      "10.2205 USDC",
    ]);
  });
});

describe("useMemberRecord > the hub finds the member's subscription on the API (#5514)", () => {
  const MEMBER = "64f2a1c9e3b07d5a1c2e9f40";

  /** One list row exactly as the Nest API serves it, user and plan populated. */
  const apiRow = (over: Record<string, unknown> = {}) => ({
    _id: "6720f0c2a1b2c3d4e5f60799",
    user_id: { _id: MEMBER, username: "somchai.p" },
    plan_id: {
      _id: "6720f0c2a1b2c3d4e5f60720",
      name: "Pro",
      price: 79,
      currency: "THB",
      billing_cycle: "monthly",
    },
    status: "active",
    current_period_start: "2026-10-01T00:00:00.000Z",
    current_period_end: "2026-11-01T00:00:00.000Z",
    paused_at: null,
    cancelled_at: null,
    ...over,
  });

  /**
   * The list-check read names the member, and the subscriptions list answers
   * as the API does: `userId` finds the member's rows, and `search` matches
   * only email and username, never an ID. Every other read fails, as with no
   * API: the hub still loads.
   */
  function serve(rows: readonly Record<string, unknown>[]) {
    h.fetcherPost.mockImplementation(async (url: string) =>
      url.startsWith("/withdraw/list-check-admin/")
        ? {
            user: {
              _id: MEMBER,
              username: "somchai.p",
              email: "s@example.com",
            },
            withdrawList: [],
          }
        : {},
    );
    h.get.mockImplementation(
      async (url: string, config?: { params?: URLSearchParams }) => {
        if (url !== "/admin/subscription/subscriptions") {
          throw new Error(`No API route for GET ${url}`);
        }
        const found = config?.params?.get("userId") === MEMBER ? rows : [];
        return { data: { data: found, meta: { total: found.length } } };
      },
    );
  }

  function renderRecord(routeId: string, from: string | null) {
    const client = makeTestQueryClient();
    return renderHook(() => useMemberRecord(routeId, from), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
  }

  it("given an active subscription > then the record carries it, read by the member's ID through the real client", async () => {
    serve([apiRow()]);
    const { result } = renderRecord(MEMBER, null);
    await waitFor(() => {
      if (result.current.phase !== "ready") throw new Error("not ready");
      expect(result.current.source.subscription).toMatchObject({
        id: "6720f0c2a1b2c3d4e5f60799",
        userId: MEMBER,
        planName: "Pro",
        status: "active",
      });
    });
  });

  it("given an older active and a newer cancelled subscription > then the record carries the active one", async () => {
    serve([
      apiRow({ _id: "6720f0c2a1b2c3d4e5f6079b", status: "cancelled" }),
      apiRow({ _id: "6720f0c2a1b2c3d4e5f6079c", status: "active" }),
    ]);
    const { result } = renderRecord(MEMBER, null);
    await waitFor(() => {
      if (result.current.phase !== "ready") throw new Error("not ready");
      expect(result.current.source.subscription).toMatchObject({
        id: "6720f0c2a1b2c3d4e5f6079c",
        status: "active",
      });
    });
  });

  it("given the MyCashback list's entry > then the subscriptions are read by the member's own ID, not the MyCashback ID", async () => {
    serve([apiRow()]);
    const { result } = renderRecord("mcb-7781", "mycashback");
    await waitFor(() => {
      if (result.current.phase !== "ready") throw new Error("not ready");
      expect(result.current.source.subscription).toMatchObject({
        userId: MEMBER,
        status: "active",
      });
    });
    const asked = h.get.mock.calls
      .filter(([url]) => url === "/admin/subscription/subscriptions")
      .map(([, config]) => (config as { params: URLSearchParams }).params);
    expect(asked.map((params) => params.get("userId"))).toEqual([MEMBER]);
  });

  /** The subscriptions reads made so far, by the userId each one asked for. */
  const subscriptionReads = () =>
    h.get.mock.calls
      .filter(([url]) => url === "/admin/subscription/subscriptions")
      .map(([, config]) =>
        (config as { params: URLSearchParams }).params.get("userId"),
      );

  /** The list-check read never answers: the record is still loading. */
  function holdRecord() {
    h.fetcherPost.mockImplementation((url: string) =>
      url.startsWith("/withdraw/list-check-admin/")
        ? new Promise(() => {})
        : Promise.resolve({}),
    );
  }

  it.each([null, "withdraw", "users"])(
    "given an open from %s > then the subscriptions are read by the route ID at once, without waiting for the record",
    async (from) => {
      serve([apiRow()]);
      holdRecord();
      const { result } = renderRecord(MEMBER, from);
      await waitFor(() => expect(subscriptionReads()).toEqual([MEMBER]));
      expect(result.current.phase).toBe("loading");
    },
  );

  it("given the MyCashback list's entry > then no subscription read is made until the record names the member", async () => {
    serve([apiRow()]);
    holdRecord();
    const { result } = renderRecord("mcb-7781", "mycashback");
    await waitFor(() => expect(result.current.phase).toBe("loading"));
    // Give any read that would start a chance to.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(subscriptionReads()).toEqual([]);
  });
});
