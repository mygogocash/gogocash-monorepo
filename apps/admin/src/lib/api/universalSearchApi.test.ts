import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/axios/client", () => ({
  default: { get: vi.fn(), post: vi.fn() },
}));

import client from "@/lib/axios/client";
import {
  hasUniversalResults,
  isLinkedSearchQuery,
  universalSearch,
} from "./universalSearchApi";

describe("universalSearch (#3132)", () => {
  beforeEach(() => {
    vi.mocked(client.get).mockReset();
    vi.mocked(client.post).mockReset();
  });

  it("calls POST /admin/universal-search with q in the body and maps the linked chain (#5862 P-L4)", async () => {
    vi.mocked(client.post).mockResolvedValue({
      data: {
        query: "LZD-1",
        searched_as: ["order_number", "not_a_kind"],
        chains: [
          {
            member: {
              _id: "652a3ed1d92d82000b8b5035",
              email: "a***@b.co",
              mobile: "***5678",
            },
            member_missing: false,
            matched_by: ["order_number", "claim"],
            conversions: [
              {
                conversion_id: "1001",
                order_number: "LZD-1",
                offer_name: "Lazada",
                status: "approved",
              },
            ],
            claims: [{ _id: "c1", order_id: "LZD-1", status: "pending" }],
            taps: [{ _id: "t1", partner: "involve", offer_id: 520 }],
            payouts: [{ _id: "w1", amount_net: 80, currency: "THB" }],
          },
        ],
        truncated: true,
      },
    });

    const result = await universalSearch(" LZD-1 ", { limit: 5 });

    expect(client.post).toHaveBeenCalledWith("/admin/universal-search", {
      q: "LZD-1",
      limit: 5,
    });
    expect(client.get).not.toHaveBeenCalled();
    expect(result.searched_as).toEqual(["order_number"]);
    expect(result.truncated).toBe(true);
    expect(result.taps_unavailable).toBe(false);
    const chain = result.chains[0];
    expect(chain.member?.email).toBe("a***@b.co");
    expect(chain.matched_by).toEqual(["order_number", "claim"]);
    expect(chain.conversions[0]?.conversion_id).toBe("1001");
    expect(chain.taps[0]?.offer_id).toBe(520);
    expect(chain.payouts[0]?.amount_net).toBe(80);
    expect(hasUniversalResults(result)).toBe(true);
  });

  it("keeps the rejection code of an ended payout, and drops a code it does not know (#3473)", async () => {
    vi.mocked(client.post).mockResolvedValue({
      data: {
        query: "LZD-1",
        searched_as: ["order_number"],
        chains: [
          {
            member: null,
            member_missing: true,
            matched_by: ["order_number"],
            conversions: [],
            claims: [],
            taps: [],
            payouts: [
              {
                _id: "w1",
                status: "rejected",
                rejection_code: "payout_details_expired",
                amount_net: 80,
                currency: "THB",
              },
              {
                _id: "w2",
                status: "rejected",
                rejection_code: "not_a_code",
                amount_net: 3,
                currency: "THB",
              },
            ],
          },
        ],
        truncated: false,
      },
    });

    const result = await universalSearch("LZD-1");

    const [ended, unknown] = result.chains[0].payouts;
    expect(ended?.rejection_code).toBe("payout_details_expired");
    expect(unknown?.rejection_code).toBeUndefined();
  });

  it("keeps a typed email or phone out of the request address: it travels in the body (#5862 P-L4)", async () => {
    vi.mocked(client.post).mockResolvedValue({ data: {} });

    await universalSearch("a+b@c.co&limit=999");
    await universalSearch("0812345678");

    expect(client.post).toHaveBeenNthCalledWith(1, "/admin/universal-search", {
      q: "a+b@c.co&limit=999",
    });
    expect(client.post).toHaveBeenNthCalledWith(2, "/admin/universal-search", {
      q: "0812345678",
    });
    for (const [url] of vi.mocked(client.post).mock.calls) {
      expect(url).toBe("/admin/universal-search");
    }
    expect(client.get).not.toHaveBeenCalled();
  });

  it("given blank q > then does not call the API", async () => {
    const result = await universalSearch("  ");
    expect(client.post).not.toHaveBeenCalled();
    expect(client.get).not.toHaveBeenCalled();
    expect(result.chains).toEqual([]);
    expect(hasUniversalResults(result)).toBe(false);
  });

  it("maps the claims-unavailable flag", async () => {
    vi.mocked(client.post).mockResolvedValue({
      data: { chains: [], claims_unavailable: true },
    });

    const result = await universalSearch("LZD-1");

    expect(result.claims_unavailable).toBe(true);
    expect(result.taps_unavailable).toBe(false);
  });

  it("maps each compensation to its eight fields and drops the rest (#3132)", async () => {
    vi.mocked(client.post).mockResolvedValue({
      data: {
        chains: [
          {
            member: null,
            member_missing: false,
            matched_by: [],
            conversions: [],
            claims: [],
            taps: [],
            payouts: [],
            compensations: [
              {
                _id: "652a3ed1d92d82000b8b5039",
                amount: 50,
                currency: "THB",
                created_at: "2026-10-20T00:00:00.000Z",
                order_partner: "involve",
                shop_offer_id: 520,
                shop_name: "Lazada TH",
                order_number: "LZD-999",
                reason: "secret",
              },
              { amount: 3, currency: "USD" },
            ],
          },
        ],
      },
    });

    const result = await universalSearch("LZD-999");

    const rows = result.chains[0].compensations;
    expect(rows).toEqual([
      {
        _id: "652a3ed1d92d82000b8b5039",
        amount: 50,
        currency: "THB",
        created_at: "2026-10-20T00:00:00.000Z",
        order_partner: "involve",
        shop_offer_id: 520,
        shop_name: "Lazada TH",
        order_number: "LZD-999",
      },
    ]);
    expect(rows[0]).not.toHaveProperty("reason");
  });

  it("maps the compensation flags, and reads a body without them as false", async () => {
    vi.mocked(client.post).mockResolvedValueOnce({
      data: {
        chains: [],
        compensations_unavailable: true,
        compensations_hidden: true,
      },
    });
    const flagged = await universalSearch("LZD-1");
    expect(flagged.compensations_unavailable).toBe(true);
    expect(flagged.compensations_hidden).toBe(true);

    vi.mocked(client.post).mockResolvedValueOnce({ data: { chains: [] } });
    const plain = await universalSearch("LZD-1");
    expect(plain.compensations_unavailable).toBe(false);
    expect(plain.compensations_hidden).toBe(false);
  });

  it("reads a chain with no compensations key as none, for an API that predates them", async () => {
    vi.mocked(client.post).mockResolvedValue({
      data: {
        chains: [
          {
            member: null,
            member_missing: false,
            matched_by: [],
            conversions: [],
            claims: [],
            taps: [],
            payouts: [],
          },
        ],
      },
    });

    const result = await universalSearch("LZD-1");

    expect(result.chains[0].compensations).toEqual([]);
  });

  it("maps the order-key flag, and leaves it out when the API does not send it", async () => {
    vi.mocked(client.post).mockResolvedValueOnce({
      data: {
        query: "LZD-1",
        searched_as: ["order_number"],
        chains: [],
        order_key_unavailable: true,
      },
    });
    const flagged = await universalSearch("LZD-1");
    expect(flagged.order_key_unavailable).toBe(true);

    vi.mocked(client.post).mockResolvedValueOnce({
      data: { query: "LZD-1", searched_as: ["order_number"], chains: [] },
    });
    const plain = await universalSearch("LZD-1");
    expect(plain).not.toHaveProperty("order_key_unavailable");
  });

  it("keeps a chain matched by an order key on a partner record", async () => {
    vi.mocked(client.post).mockResolvedValueOnce({
      data: {
        query: "LZD-1",
        searched_as: ["order_number"],
        chains: [
          {
            member_missing: true,
            matched_by: ["order_key", "not_a_kind"],
            conversions: [],
          },
        ],
      },
    });
    const result = await universalSearch("LZD-1");
    expect(result.chains[0].matched_by).toEqual(["order_key"]);
  });
});

describe("isLinkedSearchQuery (#3132)", () => {
  it.each([
    "652a3ed1d92d82000b8b5035",
    "t_652a3ed1d92d82000b8b5035",
    "a@b.co",
    "+66 81 234 5678",
    "763322654",
    "8987341635016171",
    "LZD-555",
  ])("accepts %s", (q) => {
    expect(isLinkedSearchQuery(q)).toBe(true);
  });

  it.each(["", "shopee", "Jane Doe", "a@b", "a1", "x".repeat(121)])(
    "skips %s",
    (q) => {
      expect(isLinkedSearchQuery(q)).toBe(false);
    },
  );
});
