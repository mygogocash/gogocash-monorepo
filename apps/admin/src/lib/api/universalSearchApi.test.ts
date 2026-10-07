import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/axios/client", () => ({
  default: { get: vi.fn() },
}));

import client from "@/lib/axios/client";
import { universalSearch } from "./universalSearchApi";

describe("universalSearch (#3132)", () => {
  beforeEach(() => {
    vi.mocked(client.get).mockReset();
  });

  it("calls GET /admin/universal-search with q and maps the chain", async () => {
    vi.mocked(client.get).mockResolvedValue({
      data: {
        query: "LZD-1",
        chains: [
          {
            member: { _id: "652a3ed1d92d82000b8b5035", email: "a@b.co" },
            conversions: [
              {
                conversion_id: 1001,
                adv_sub1: "LZD-1",
                offer_name: "Lazada",
              },
            ],
            claims: [{ _id: "c1", order_id: "LZD-1", status: "pending" }],
            taps: [],
            withdraws: [],
            matched_by: ["order_number", "claim"],
          },
        ],
        members: [{ _id: "652a3ed1d92d82000b8b5035", email: "a@b.co" }],
        conversions: [{ conversion_id: 1001, adv_sub1: "LZD-1" }],
        claims: [{ _id: "c1", order_id: "LZD-1" }],
        taps: [],
        withdraws: [],
      },
    });

    const result = await universalSearch(" LZD-1 ", { limit: 5 });

    expect(client.get).toHaveBeenCalledWith(
      "/admin/universal-search?q=LZD-1&limit=5",
    );
    expect(result.chains).toHaveLength(1);
    expect(result.chains[0]?.matched_by).toEqual(["order_number", "claim"]);
    expect(result.conversions[0]?.conversion_id).toBe(1001);
  });

  it("given blank q > then does not call the API", async () => {
    const result = await universalSearch("  ");
    expect(client.get).not.toHaveBeenCalled();
    expect(result.chains).toEqual([]);
  });
});
