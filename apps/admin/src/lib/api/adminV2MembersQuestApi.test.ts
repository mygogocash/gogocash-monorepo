import { beforeEach, describe, expect, it, vi } from "vitest";

import client from "@/lib/axios/client";
import {
  creditQuestPrize,
  deleteMemberPersonalData,
  getGoGoPassMember,
  getGoGoPassMembers,
  getGoGoPassSummary,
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

  it("getMemberSignIns encodes the member id in the path", async () => {
    get.mockResolvedValue(reply({}) as never);
    await getMemberSignIns("a/b");
    expect(get).toHaveBeenCalledWith("/admin/members/a%2Fb/sign-ins", {
      params: {},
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

describe("admin v2 members and quest client, slice 2 (#4379)", () => {
  it("deleteMemberPersonalData posts the member id and returns the answer", async () => {
    const answer = {
      status: "scheduled",
      deletionScheduledFor: "2026-11-29T05:00:00.000Z",
      anonymizedAt: null,
    };
    post.mockResolvedValue(reply(answer) as never);
    await expect(deleteMemberPersonalData("u5")).resolves.toEqual(answer);
    expect(post).toHaveBeenCalledWith("/withdraw/delete-user-data", {
      userId: "u5",
    });
    expect(post.mock.calls[0]).toHaveLength(2);
  });

  it("creditQuestPrize posts the body with both required headers", async () => {
    const key =
      "legacy:quest:665f0c0ffee0000000000001:rank:1:user:665f0c0ffee0000000000002";
    const body = {
      quest_id: "665f0c0ffee0000000000001",
      rank: 1,
      user: "665f0c0ffee0000000000002",
      expected_amount: 1200,
      expected_currency: "THB" as const,
      reason: "Paid by hand after the board fix",
    };
    const answer = {
      _id: "665f0c0ffee0000000000003",
      conversion_id: 7001,
      offer_name: "reward_conversion_quest",
      conversion_status: "approved",
      quest_synthetic_reward: true,
      payout: 1200,
      currency: "THB",
      user_id: "665f0c0ffee0000000000002",
      adv_sub3: "665f0c0ffee0000000000001",
      adv_sub5: "1",
    };
    post.mockResolvedValue(reply(answer) as never);
    await expect(
      creditQuestPrize(body, {
        idempotencyKey: key,
        expectedAdminId: "admin-1",
      }),
    ).resolves.toEqual(answer);
    expect(post).toHaveBeenCalledWith("/withdraw/distribute-quest-rank", body, {
      headers: { "Idempotency-Key": key, "X-Expected-Admin-Id": "admin-1" },
    });
  });

  it("getGoGoPassSummary calls the summary path", async () => {
    const fixture = { entitlementId: "gogopass", pilotMembers: 0 };
    get.mockResolvedValue(reply(fixture) as never);
    await expect(getGoGoPassSummary()).resolves.toEqual(fixture);
    expect(get).toHaveBeenCalledWith("/admin/gogopass");
  });

  it("getGoGoPassMembers calls the list path with its query", async () => {
    const fixture = {
      data: [],
      meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
    };
    get.mockResolvedValue(reply(fixture) as never);
    await expect(
      getGoGoPassMembers({ q: "aria", status: "active", page: 1, limit: 20 }),
    ).resolves.toEqual(fixture);
    expect(get).toHaveBeenCalledWith("/admin/gogopass/members", {
      params: { q: "aria", status: "active", page: 1, limit: 20 },
    });
  });

  it("getGoGoPassMember encodes the member id in the path", async () => {
    get.mockResolvedValue(reply({ userId: "a/b" }) as never);
    await expect(getGoGoPassMember("a/b")).resolves.toEqual({ userId: "a/b" });
    expect(get).toHaveBeenCalledWith("/admin/gogopass/members/a%2Fb");
  });
});
