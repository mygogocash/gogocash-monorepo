import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/axios/client", () => ({
  default: { get: vi.fn() },
}));

import client from "@/lib/axios/client";
import { getMemberActivity } from "./memberActivityApi";

const event = {
  id: "withdraw:000000000000000000000001:paid",
  type: "withdrawal_paid",
  title: "Withdrawal paid",
  amount: 250,
  currency: "THB",
  status: "paid",
  related_type: "withdraw",
  related_id: "000000000000000000000001",
  detail: null,
  occurred_at: "2026-10-01T09:30:00.000Z",
};

describe("getMemberActivity (#3477)", () => {
  beforeEach(() => {
    vi.mocked(client.get).mockReset();
  });

  it("calls GET /admin/members/:userId/activity with every filter", async () => {
    vi.mocked(client.get).mockResolvedValue({
      data: {
        data: [event],
        meta: { total: 42, page: 2, limit: 20, totalPages: 3 },
      },
    });

    const page = await getMemberActivity("665f0c0ffee0000000000001", {
      types: ["withdrawal_paid", "reward"],
      from: "2026-10-01",
      to: "2026-10-31",
      search: " Lazada ",
      page: 2,
      limit: 20,
    });

    expect(client.get).toHaveBeenCalledWith(
      "/admin/members/665f0c0ffee0000000000001/activity?type=withdrawal_paid%2Creward&from=2026-10-01&to=2026-10-31&search=Lazada&page=2&limit=20",
    );
    expect(page.data).toEqual([event]);
    expect(page.meta).toEqual({ total: 42, page: 2, limit: 20, totalPages: 3 });
  });

  it("sends no query string when there are no filters, and encodes the id", async () => {
    vi.mocked(client.get).mockResolvedValue({
      data: { data: [], meta: { total: 0, page: 1, limit: 20, totalPages: 0 } },
    });

    await getMemberActivity("a/b");

    expect(client.get).toHaveBeenCalledWith("/admin/members/a%2Fb/activity");
  });

  it("drops rows of a type this client does not know, and survives a missing meta", async () => {
    vi.mocked(client.get).mockResolvedValue({
      data: { data: [event, { ...event, id: "x", type: "brand_new_type" }] },
    });

    const page = await getMemberActivity("665f0c0ffee0000000000001");

    expect(page.data.map((e) => e.id)).toEqual([event.id]);
    expect(page.meta).toEqual({ total: 0, page: 1, limit: 20, totalPages: 0 });
  });
});
