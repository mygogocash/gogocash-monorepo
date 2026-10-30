import { beforeEach, describe, expect, it, vi } from "vitest";

import client from "@/lib/axios/client";
import {
  getMemberSignIns,
  getScoreHistory,
  grantPoints,
  removeMembershipTier,
} from "@/lib/api/adminV2MembersQuestApi";

vi.mock("@/lib/axios/client", () => ({
  default: { get: vi.fn(), post: vi.fn(), delete: vi.fn() },
}));

const get = vi.mocked(client.get);
const post = vi.mocked(client.post);
const remove = vi.mocked(client.delete);
const reply = (data: unknown) => ({ data });

beforeEach(() => vi.clearAllMocks());

describe("admin v2 members and quest client (#4379)", () => {
  it("getScoreHistory calls the history path with the range", async () => {
    const fixture = {
      userId: "u1",
      from: "2026-04",
      to: "2026-09",
      accountOpenedMonth: "2026-02",
      points: [],
    };
    get.mockResolvedValue(reply(fixture) as never);
    await expect(
      getScoreHistory("u1", { from: "2026-04", to: "2026-09" }),
    ).resolves.toEqual(fixture);
    expect(get).toHaveBeenCalledWith("/admin/credit-scores/u1/history", {
      params: { from: "2026-04", to: "2026-09" },
    });
  });

  it("getScoreHistory encodes the member id in the path", async () => {
    get.mockResolvedValue(reply({}) as never);
    await getScoreHistory("a/b");
    expect(get).toHaveBeenCalledWith("/admin/credit-scores/a%2Fb/history", {
      params: {},
    });
  });

  it("getMemberSignIns calls the sign-ins path with its query", async () => {
    const fixture = {
      data: [],
      meta: { total: 0, page: 2, limit: 4, totalPages: 0 },
    };
    get.mockResolvedValue(reply(fixture) as never);
    await expect(
      getMemberSignIns("u1", { ip: "203.0.113.", page: 2, limit: 4 }),
    ).resolves.toEqual(fixture);
    expect(get).toHaveBeenCalledWith("/admin/members/u1/sign-ins", {
      params: { ip: "203.0.113.", page: 2, limit: 4 },
    });
  });

  it("removeMembershipTier calls the delete path with the encoded id", async () => {
    remove.mockResolvedValue(reply({ deleted: true }) as never);
    await expect(removeMembershipTier("tier basic")).resolves.toEqual({
      deleted: true,
    });
    expect(remove).toHaveBeenCalledWith("/admin/membership/tiers/tier%20basic");
  });

  it("grantPoints posts the body, and sends the Idempotency-Key only when one is given", async () => {
    const body = {
      point_name: "Loyalty top-up",
      point_amount: 500,
      user: "0810000000",
    };
    const answer = {
      point_id: "665f0c0ffee0000000000001",
      point_name: "Loyalty top-up",
      point: 500,
      user_id: "u1",
      duplicate: false,
    };
    post.mockResolvedValue(reply(answer) as never);
    await expect(grantPoints(body)).resolves.toEqual(answer);
    expect(post).toHaveBeenCalledWith("/point/admin-create-point", body);
    expect(post.mock.calls[0]).toHaveLength(2);
    await grantPoints(body, "grant-1");
    expect(post).toHaveBeenLastCalledWith("/point/admin-create-point", body, {
      headers: { "Idempotency-Key": "grant-1" },
    });
  });
});
