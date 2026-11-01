// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildMemberHub } from "./memberModel";
import { useMemberRecord } from "./useMemberRecord";

const h = vi.hoisted(() => ({ fetcherPost: vi.fn() }));

vi.mock("@/lib/axios/client", () => ({
  default: { patch: vi.fn() },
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
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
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
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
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
