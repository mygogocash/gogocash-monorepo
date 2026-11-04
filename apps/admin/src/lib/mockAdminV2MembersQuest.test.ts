/**
 * #4379: the Phase 5 mock's behaviour, called through the hook directly: the
 * routes it owns, the fixture switch, the API's envelope and words, and the
 * drawn states.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN_V2_GOGOPASS_NO_MEMBERSHIP_MESSAGE,
  ADMIN_V2_GOGOPASS_PILOT_CAP,
  ADMIN_V2_GOGOPASS_QUERY_MESSAGE,
  ADMIN_V2_GOGOPASS_QUEST_BOOST_PERCENT,
  ADMIN_V2_GOGOPASS_STATUS_MESSAGE,
  ADMIN_V2_GOGOPASS_WAIVER_CAP_THB,
  ADMIN_V2_GOGOPASS_WAIVERS_PER_MONTH,
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_MESSAGE,
  ADMIN_V2_POINT_GRANT_CONTROL_MESSAGE,
  ADMIN_V2_POINT_GRANT_DISABLED_CODE,
  ADMIN_V2_POINT_GRANT_DISABLED_MESSAGE,
  ADMIN_V2_POINT_GRANT_DUPLICATE_MESSAGE,
  ADMIN_V2_POINT_GRANT_NO_MEMBER_MESSAGE,
  ADMIN_V2_POINT_GRANT_RECIPIENT_MESSAGE,
  ADMIN_V2_SCORE_HISTORY_MONTH_MESSAGE,
  ADMIN_V2_SCORE_HISTORY_ORDER_MESSAGE,
  ADMIN_V2_SCORE_HISTORY_RANGE_MESSAGE,
  ADMIN_V2_SIGN_INS_IP_MESSAGE,
  adminV2GoGoPassBenefitWindow,
  adminV2GoGoPassNetPoints,
  adminV2MemberName,
  adminV2MembershipTierInUseMessage,
  bangkokDayKey,
  ADMIN_V2_QUEST_PRIZE_ALREADY_PAID_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_CHANGED_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_HOLDER_CHANGED_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_NOT_FUNDED_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_NO_QUEST_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_NO_WINNER_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_OTHER_RANK_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_ROUND_RUNNING_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_SETTLING_MESSAGE,
  type AdminV2GoGoPassMemberResponse,
  type AdminV2GoGoPassMembersResponse,
  type AdminV2GoGoPassSummaryResponse,
  type AdminV2MemberSignInsResponse,
  type AdminV2PointGrantResponse,
  type AdminV2QuestPrizeResponse,
  type AdminV2ScoreHistoryResponse,
} from "@gogocash/contracts";
import { mockUsers } from "@/app/api/mock/data";
import { tryMockAdminFeaturesRequest } from "@/lib/mockAdminFeatures";
import {
  __resetMockAdminV2MembersQuestForTest,
  mockAdminV2MemberDeletion,
  tryMockAdminV2MembersQuestRequest,
} from "@/lib/mockAdminV2MembersQuest";

const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";
const ENVELOPE = ["message", "path", "statusCode", "timestamp"];

const call = (
  method: string,
  path: string,
  query: Record<string, string> = {},
  body?: unknown,
  role = "super_admin",
) =>
  tryMockAdminV2MembersQuestRequest({
    method,
    path: path.split("/"),
    searchParams: new URLSearchParams(query),
    body,
    role,
  });
const answer = (result: ReturnType<typeof call>) => {
  expect(result, "the mock owns this route").not.toBeNull();
  return result!;
};
const setState = (key: string, state: string) =>
  vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", `${key}:${state}`);
const classic = (
  method: string,
  path: string,
  body?: unknown,
  query: Record<string, string> = {},
) =>
  tryMockAdminFeaturesRequest({
    method,
    path: path.split("/"),
    searchParams: new URLSearchParams(query),
    body,
  });
const NOW = () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-30T05:00:00.000Z"));
};

/** A refusal's status and message, read from the API's envelope. */
function expectRefusal(
  result: ReturnType<typeof call>,
  status: number,
  message: string,
) {
  const { status: got, body } = answer(result);
  expect(got, message).toBe(status);
  expect((body as { message: string }).message).toBe(message);
}

const tuples = (body: unknown) =>
  (body as AdminV2ScoreHistoryResponse).points.map((p) => [
    p.month,
    p.score,
    p.tier,
    p.recorded,
  ]);
const signIns = (body: unknown) => (body as AdminV2MemberSignInsResponse).data;
const grant = (fields: Record<string, unknown> = {}, role = "super_admin") =>
  call(
    "POST",
    "point/admin-create-point",
    {},
    {
      point_name: "Loyalty top-up",
      point_amount: 500,
      user: "0810000000",
      ...fields,
    },
    role,
  );

beforeEach(() => __resetMockAdminV2MembersQuestForTest());
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("Admin v2 Phase 5 mock (#4379)", () => {
  it("the error envelope keeps the query names and redacts their values", () => {
    setState("member-sign-ins", "refused");
    const result = answer(
      call("GET", "admin/members/u1/sign-ins", { ip: "203.0.113." }),
    );
    expect(result.status).toBe(403);
    expect(Object.keys(result.body as object).sort()).toEqual(ENVELOPE);
    expect((result.body as { path: string }).path).toBe(
      "/admin/members/u1/sign-ins?ip=[redacted]",
    );
  });

  describe("score history", () => {
    it("u1 answers the fixed history by Bangkok month", () => {
      const result = answer(
        call("GET", "admin/credit-scores/u1/history", {
          from: "2026-02",
          to: "2026-10",
        }),
      );
      expect(result.status).toBe(200);
      expect(result.body).toMatchObject({
        userId: "u1",
        from: "2026-02",
        to: "2026-10",
        accountOpenedMonth: "2026-02",
      });
      expect(tuples(result.body)).toEqual([
        ["2026-02", 120, "Bronze", false],
        ["2026-03", 120, "Bronze", false],
        ["2026-04", 260, "Silver", true],
        ["2026-05", 260, "Silver", false],
        ["2026-06", 240, "Silver", true],
        ["2026-07", 200, "Bronze", true],
        ["2026-08", 200, "Bronze", false],
        ["2026-09", 200, "Bronze", false],
        ["2026-10", 200, "Bronze", false],
      ]);
    });

    it("a change at 00:30 on 1 July in Bangkok is July's", () => {
      const result = answer(
        call("GET", "admin/credit-scores/u1/history", {
          from: "2026-06",
          to: "2026-07",
        }),
      );
      expect(tuples(result.body)).toEqual([
        ["2026-06", 240, "Silver", true],
        ["2026-07", 200, "Bronze", true],
      ]);
    });

    it("a range before the first change reads that change's previous score", () => {
      NOW();
      const result = answer(
        call("GET", "admin/credit-scores/u1/history", {
          from: "2026-02",
          to: "2026-03",
        }),
      );
      expect(tuples(result.body)).toEqual([
        ["2026-02", 120, "Bronze", false],
        ["2026-03", 120, "Bronze", false],
      ]);
      expect(
        (result.body as AdminV2ScoreHistoryResponse).points.map((p) => p.tier),
      ).toEqual(["Bronze", "Bronze"]);
    });

    it("an account opened this month answers one point by default", () => {
      // u3's mock account is made when the fixture loads.
      vi.useFakeTimers();
      vi.setSystemTime(new Date(mockUsers[2].createdAt));
      const result = answer(call("GET", "admin/credit-scores/u3/history"));
      expect(result.status).toBe(200);
      const body = result.body as AdminV2ScoreHistoryResponse;
      expect(body.from).toBe(body.to);
      expect(body.points).toHaveLength(1);
      expect(body.points[0]).toMatchObject({
        score: 226,
        tier: "Silver",
        recorded: false,
      });
    });

    it("defaults run from the opening month to the current month", () => {
      NOW();
      const u1 = answer(call("GET", "admin/credit-scores/u1/history"));
      expect(u1.body).toMatchObject({ from: "2026-02", to: "2026-10" });
      expect((u1.body as AdminV2ScoreHistoryResponse).points).toHaveLength(9);
      const u2 = answer(call("GET", "admin/credit-scores/u2/history"));
      expect(u2.body).toMatchObject({ from: "2026-08", to: "2026-10" });
      const points = (u2.body as AdminV2ScoreHistoryResponse).points;
      expect(points).toHaveLength(3);
      for (const point of points) {
        expect(point).toMatchObject({
          score: 213,
          tier: "Silver",
          recorded: false,
        });
      }
    });

    it("from and to move into the account's life and the current month", () => {
      NOW();
      const later = answer(
        call("GET", "admin/credit-scores/u1/history", {
          from: "2025-11",
          to: "2027-03",
        }),
      );
      expect(later.body).toMatchObject({ from: "2026-02", to: "2026-10" });
      expect((later.body as AdminV2ScoreHistoryResponse).points).toHaveLength(
        9,
      );
      const before = answer(
        call("GET", "admin/credit-scores/u1/history", {
          from: "2025-01",
          to: "2025-12",
        }),
      );
      expect(before.status).toBe(200);
      expect(before.body).toMatchObject({
        from: "2026-02",
        to: "2025-12",
        points: [],
      });
    });

    it("refuses a bad month, a reversed order and a range over 120 months", () => {
      NOW();
      expectRefusal(
        call("GET", "admin/credit-scores/u1/history", { from: "2026-13" }),
        400,
        ADMIN_V2_SCORE_HISTORY_MONTH_MESSAGE,
      );
      expectRefusal(
        call("GET", "admin/credit-scores/u1/history", { to: "2026-1" }),
        400,
        ADMIN_V2_SCORE_HISTORY_MONTH_MESSAGE,
      );
      expectRefusal(
        call("GET", "admin/credit-scores/u1/history", {
          from: "2026-05",
          to: "2026-04",
        }),
        400,
        ADMIN_V2_SCORE_HISTORY_ORDER_MESSAGE,
      );
      expectRefusal(
        call("GET", "admin/credit-scores/u1/history", {
          from: "2016-10",
          to: "2026-10",
        }),
        400,
        ADMIN_V2_SCORE_HISTORY_RANGE_MESSAGE,
      );
      expectRefusal(
        call("GET", "admin/credit-scores/u1/history", {
          from: "2010-01",
          to: "2026-10",
        }),
        400,
        ADMIN_V2_SCORE_HISTORY_RANGE_MESSAGE,
      );
    });

    it("120 months is the most one answer covers", () => {
      NOW();
      const result = answer(
        call("GET", "admin/credit-scores/u1/history", {
          from: "2016-11",
          to: "2026-10",
        }),
      );
      expect(result.status).toBe(200);
      expect((result.body as AdminV2ScoreHistoryResponse).points).toHaveLength(
        9,
      );
    });

    it("answers 404 for an unknown member and 400 for a bad id", () => {
      expectRefusal(
        call("GET", "admin/credit-scores/u9999/history"),
        404,
        "User u9999 not found",
      );
      expectRefusal(
        call("GET", "admin/credit-scores/abc/history"),
        400,
        "The user id you provided is not valid.",
      );
      expectRefusal(
        call("GET", "admin/credit-scores/665f0c0ffee0000000000001/history"),
        404,
        "User 665f0c0ffee0000000000001 not found",
      );
    });

    it("other members carry their stored score", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2030-01-15T05:00:00.000Z"));
      const u4 = answer(call("GET", "admin/credit-scores/u4/history"));
      const body4 = u4.body as AdminV2ScoreHistoryResponse;
      expect(body4.points.map((p) => [p.score, p.tier, p.recorded])).toEqual(
        body4.points.map(() => [239, "Silver", false]),
      );
      expect(body4.points[body4.points.length - 1]?.month).toBe("2030-01");
      expect(body4.accountOpenedMonth).toBe(
        bangkokDayKey(Date.parse(mockUsers[3].createdAt))!.slice(0, 7),
      );
      const u90 = answer(call("GET", "admin/credit-scores/u90/history"));
      const points90 = (u90.body as AdminV2ScoreHistoryResponse).points;
      expect(points90.map((p) => [p.score, p.tier, p.recorded])).toEqual(
        points90.map(() => [0, "none", false]),
      );
    });

    it("empty answers the success shape with no points", () => {
      setState("score-history", "empty");
      const result = answer(
        call("GET", "admin/credit-scores/u1/history", {
          from: "2026-02",
          to: "2026-10",
        }),
      );
      expect(result.status).toBe(200);
      expect(result.body).toMatchObject({ userId: "u1", points: [] });
    });

    it("error is 500 and refused is 403 with the API's words", () => {
      setState("score-history", "error");
      expect(answer(call("GET", "admin/credit-scores/u1/history")).status).toBe(
        500,
      );
      setState("score-history", "refused");
      expectRefusal(
        call("GET", "admin/credit-scores/u1/history"),
        403,
        FORBIDDEN,
      );
    });
  });

  describe("member sign-ins", () => {
    const AT_ALL = [
      "2026-10-28T02:15:00.000Z",
      "2026-10-27T17:05:00.000Z",
      "2026-10-27T16:55:00.000Z",
      "2026-10-12T08:00:00.000Z",
      "2026-09-30T10:00:00.000Z",
      "2026-09-02T04:30:00.000Z",
    ];
    const DAY_PIPE = String.raw`from must match /^\d{4}-\d{2}-\d{2}$/ regular expression`;

    it("u1 with no query: six rows in fixture order, on one page", () => {
      const result = answer(call("GET", "admin/members/u1/sign-ins"));
      expect(result.status).toBe(200);
      expect(signIns(result.body).map((row) => row.at)).toEqual(AT_ALL);
      expect((result.body as AdminV2MemberSignInsResponse).meta).toEqual({
        total: 6,
        page: 1,
        limit: 20,
        totalPages: 1,
      });
    });

    it("the day filter reads Bangkok calendar days", () => {
      const oneDay = answer(
        call("GET", "admin/members/u1/sign-ins", {
          from: "2026-10-28",
          to: "2026-10-28",
        }),
      );
      expect(signIns(oneDay.body).map((row) => row.at)).toEqual([
        "2026-10-28T02:15:00.000Z",
        "2026-10-27T17:05:00.000Z",
      ]);
      const toDay = answer(
        call("GET", "admin/members/u1/sign-ins", { to: "2026-10-27" }),
      );
      const rows = signIns(toDay.body);
      expect(rows).toHaveLength(4);
      expect(rows[0]?.at).toBe("2026-10-27T16:55:00.000Z");
    });

    it("the ip filter matches the start of the stored address, without case", () => {
      const ipRows = (ip: string) =>
        signIns(answer(call("GET", "admin/members/u1/sign-ins", { ip })).body);
      expect(ipRows("203.0.113.")).toHaveLength(4);
      expect(ipRows("198.51.100.7")).toHaveLength(1);
      const ipv6 = ipRows("2001:DB8");
      expect(ipv6).toHaveLength(1);
      expect(ipv6[0]?.authMethod).toBe("telegram_miniapp");
      expectRefusal(
        call("GET", "admin/members/u1/sign-ins", { ip: "203.0.113.x" }),
        400,
        ADMIN_V2_SIGN_INS_IP_MESSAGE,
      );
      expectRefusal(
        call("GET", "admin/members/u1/sign-ins", { ip: "" }),
        400,
        ADMIN_V2_SIGN_INS_IP_MESSAGE,
      );
    });

    it("pages with page and limit and reports the meta", () => {
      const result = answer(
        call("GET", "admin/members/u1/sign-ins", { page: "2", limit: "4" }),
      );
      expect(signIns(result.body).map((row) => row.at)).toEqual([
        "2026-09-30T10:00:00.000Z",
        "2026-09-02T04:30:00.000Z",
      ]);
      expect((result.body as AdminV2MemberSignInsResponse).meta).toEqual({
        total: 6,
        page: 2,
        limit: 4,
        totalPages: 2,
      });
    });

    it("gives the pipe's words for a bad query", () => {
      expectRefusal(
        call("GET", "admin/members/u1/sign-ins", { limit: "500" }),
        400,
        "limit must not be greater than 100",
      );
      expectRefusal(
        call("GET", "admin/members/u1/sign-ins", { limit: "0" }),
        400,
        "limit must not be less than 1",
      );
      expectRefusal(
        call("GET", "admin/members/u1/sign-ins", { limit: "1.5" }),
        400,
        "limit must be an integer number",
      );
      expectRefusal(
        call("GET", "admin/members/u1/sign-ins", { page: "abc" }),
        400,
        "page must not be greater than 1000, page must not be less than 1, page must be an integer number",
      );
      expectRefusal(
        call("GET", "admin/members/u1/sign-ins", { page: "0" }),
        400,
        "page must not be less than 1",
      );
      expectRefusal(
        call("GET", "admin/members/u1/sign-ins", { from: "2026-10" }),
        400,
        DAY_PIPE,
      );
      expectRefusal(
        call("GET", "admin/members/u1/sign-ins", {
          from: "2026-10",
          limit: "500",
        }),
        400,
        `${DAY_PIPE}, limit must not be greater than 100`,
      );
    });

    it("the ip filter refuses wildcard characters", () => {
      for (const ip of ["203.0.113.*", "%"]) {
        expectRefusal(
          call("GET", "admin/members/u1/sign-ins", { ip }),
          400,
          ADMIN_V2_SIGN_INS_IP_MESSAGE,
        );
      }
    });

    it("the ip filter allows 45 of the allowed characters and refuses 46", () => {
      const allowed = "a".repeat(45);
      const over = "a".repeat(46);
      expect(
        answer(call("GET", "admin/members/u1/sign-ins", { ip: allowed }))
          .status,
      ).toBe(200);
      expectRefusal(
        call("GET", "admin/members/u1/sign-ins", { ip: over }),
        400,
        ADMIN_V2_SIGN_INS_IP_MESSAGE,
      );
    });

    it("page 1 and limit 1 are inside the bounds", () => {
      const firstPage = answer(
        call("GET", "admin/members/u1/sign-ins", { page: "1" }),
      );
      expect(firstPage.status).toBe(200);
      expect((firstPage.body as AdminV2MemberSignInsResponse).meta.page).toBe(
        1,
      );
      const one = answer(
        call("GET", "admin/members/u1/sign-ins", { limit: "1" }),
      );
      expect(one.status).toBe(200);
      expect((one.body as AdminV2MemberSignInsResponse).meta.limit).toBe(1);
      expect(signIns(one.body)).toHaveLength(1);
    });

    it("limit 100 and page 1000 are inside the bounds", () => {
      const top = answer(
        call("GET", "admin/members/u1/sign-ins", { limit: "100" }),
      );
      expect(top.status).toBe(200);
      expect((top.body as AdminV2MemberSignInsResponse).meta.limit).toBe(100);
      const last = answer(
        call("GET", "admin/members/u1/sign-ins", { page: "1000" }),
      );
      expect(last.status).toBe(200);
      expect(signIns(last.body)).toEqual([]);
    });

    it("gives the service's words for a day that does not exist or a reversed range", () => {
      expectRefusal(
        call("GET", "admin/members/u1/sign-ins", { from: "2026-02-30" }),
        400,
        "Dates must be real calendar days written YYYY-MM-DD.",
      );
      expectRefusal(
        call("GET", "admin/members/u1/sign-ins", {
          from: "2026-10-28",
          to: "2026-10-01",
        }),
        400,
        "The start date is after the end date.",
      );
    });

    it("runs the query checks before the member lookup", () => {
      expectRefusal(
        call("GET", "admin/members/u9999/sign-ins", { limit: "500" }),
        400,
        "limit must not be greater than 100",
      );
    });

    it("an unknown member is 404, a bad id is 400, a member without sign-ins is an empty page", () => {
      expect(answer(call("GET", "admin/members/u3/sign-ins")).body).toEqual({
        data: [],
        meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
      });
      expectRefusal(
        call("GET", "admin/members/u9999/sign-ins"),
        404,
        "User not found",
      );
      expectRefusal(
        call("GET", "admin/members/abc/sign-ins"),
        400,
        "User not found",
      );
    });

    it("an exact key wins over *", () => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:error,member-sign-ins:empty");
      expect(answer(call("GET", "admin/members/u1/sign-ins")).body).toEqual({
        data: [],
        meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
      });
      expect(answer(call("GET", "admin/credit-scores/u1/history")).status).toBe(
        500,
      );
    });

    it("states: empty is the empty page, error is 500, refused is 403", () => {
      setState("member-sign-ins", "empty");
      expect(answer(call("GET", "admin/members/u1/sign-ins")).body).toEqual({
        data: [],
        meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
      });
      setState("member-sign-ins", "error");
      expect(answer(call("GET", "admin/members/u1/sign-ins")).status).toBe(500);
      setState("member-sign-ins", "refused");
      expect(answer(call("GET", "admin/members/u1/sign-ins")).status).toBe(403);
    });
  });

  describe("tier delete", () => {
    const listedIds = () =>
      (
        classic("GET", "admin/membership/tiers")!.body as {
          data: { id: string }[];
        }
      ).data.map((tier) => tier.id);
    const createdId = (name: string) =>
      (
        classic("POST", "admin/membership/tiers", { name })!.body as {
          id: string;
        }
      ).id;

    it("a tier with members is refused with the count, and no code", () => {
      const result = answer(
        call("DELETE", "admin/membership/tiers/tier_basic"),
      );
      expectRefusal(result, 409, adminV2MembershipTierInUseMessage(19));
      expect(Object.keys(result.body as object).sort()).toEqual(ENVELOPE);
      expect(listedIds()).toEqual(
        expect.arrayContaining(["tier_basic", "tier_plus"]),
      );
    });

    it("the tier RevenueCat maps is refused with the code, before the member count (#4367 OD1)", () => {
      // GoGoPass Plus stands for the API's REVENUECAT_GOGOPASS_TIER_ID. It
      // has 10 active members, and still gets this refusal, as on the API.
      expect(
        answer(
          classic("GET", "admin/membership/users", undefined, {
            tierId: "tier_plus",
            status: "active",
          }),
        ).body,
      ).toMatchObject({ total: 10 });
      expect(
        answer(call("DELETE", "admin/membership/tiers/tier_plus")),
      ).toEqual({
        status: 409,
        body: {
          statusCode: 409,
          message: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_MESSAGE,
          code: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
          timestamp: expect.any(String),
          path: "/admin/membership/tiers/tier_plus",
        },
      });
      expect(listedIds()).toContain("tier_plus");
    });

    it("the tier RevenueCat maps is refused with no member on it too (#4367 OD1)", () => {
      const moved = mockUsers.slice(0, 35).filter((_, i) => i % 3 === 0);
      for (const user of moved) {
        classic("PUT", `admin/membership/users/${user._id}/tier`, {
          tierId: "tier_basic",
        });
      }
      try {
        expect(
          answer(
            classic("GET", "admin/membership/users", undefined, {
              tierId: "tier_plus",
            }),
          ).body,
        ).toMatchObject({ total: 0 });
        expectRefusal(
          call("DELETE", "admin/membership/tiers/tier_plus"),
          409,
          ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_MESSAGE,
        );
        expect(listedIds()).toContain("tier_plus");
      } finally {
        for (const user of moved) {
          classic("PUT", `admin/membership/users/${user._id}/tier`, {
            tierId: "tier_plus",
          });
        }
      }
    });

    it("an empty tier is deleted, and then it is not found", () => {
      const id = createdId("Spare");
      expect(answer(call("DELETE", `admin/membership/tiers/${id}`))).toEqual({
        status: 200,
        body: { deleted: true },
      });
      expect(listedIds()).not.toContain(id);
      expectRefusal(
        call("DELETE", `admin/membership/tiers/${id}`),
        404,
        `Tier ${id} not found`,
      );
    });

    it("one member gives the singular words", () => {
      const id = createdId("Solo");
      classic("PUT", "admin/membership/users/u2/tier", { tierId: id });
      try {
        expectRefusal(
          call("DELETE", `admin/membership/tiers/${id}`),
          409,
          "1 member is on this tier. Move them to another tier before you delete it.",
        );
      } finally {
        classic("PUT", "admin/membership/users/u2/tier", {
          tierId: "tier_basic",
        });
      }
    });

    it("refuses a bad id and an unknown tier", () => {
      expectRefusal(
        call("DELETE", "admin/membership/tiers/abc"),
        400,
        "The tier id you provided is not valid.",
      );
      expectRefusal(
        call("DELETE", "admin/membership/tiers/665f0c0ffee0000000000001"),
        404,
        "Tier 665f0c0ffee0000000000001 not found",
      );
      expectRefusal(
        call("DELETE", "admin/membership/tiers/tier_nope"),
        404,
        "Tier tier_nope not found",
      );
    });

    it("only a superadmin may delete a tier", () => {
      for (const role of ["admin", "accountant"]) {
        expectRefusal(
          call(
            "DELETE",
            "admin/membership/tiers/tier_plus",
            {},
            undefined,
            role,
          ),
          403,
          FORBIDDEN,
        );
      }
    });

    it("states: error is 500 and keeps both tiers, refused is 403, empty is ignored", () => {
      setState("tier-delete", "error");
      expect(
        answer(call("DELETE", "admin/membership/tiers/tier_plus")).status,
      ).toBe(500);
      expect(listedIds()).toEqual(
        expect.arrayContaining(["tier_basic", "tier_plus"]),
      );
      setState("tier-delete", "refused");
      expectRefusal(
        call("DELETE", "admin/membership/tiers/tier_plus"),
        403,
        FORBIDDEN,
      );
      setState("tier-delete", "empty");
      expectRefusal(
        call("DELETE", "admin/membership/tiers/tier_basic"),
        409,
        adminV2MembershipTierInUseMessage(19),
      );
      expectRefusal(
        call("DELETE", "admin/membership/tiers/tier_plus"),
        409,
        ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_MESSAGE,
      );
    });
  });

  describe("point grant", () => {
    it("a grant answers like the API", () => {
      const result = answer(
        call(
          "POST",
          "point/admin-create-point",
          {},
          {
            point_name: "  Loyalty top-up  ",
            point_amount: 500,
            user: ` ${mockUsers[0].email.toUpperCase()} `,
          },
        ),
      );
      expect(result.status).toBe(201);
      expect(result.body).toEqual({
        point_id: "665f0c0ffee0000000000001",
        point_name: "Loyalty top-up",
        point: 500,
        user_id: "u1",
        duplicate: false,
      });
    });

    it("the same grant again is the duplicate; a new amount or name is a new grant", () => {
      expect(answer(grant()).status).toBe(201);
      expectRefusal(grant(), 409, ADMIN_V2_POINT_GRANT_DUPLICATE_MESSAGE);
      const second = answer(grant({ point_amount: 501 }));
      expect(second.status).toBe(201);
      expect((second.body as AdminV2PointGrantResponse).point_id).toBe(
        "665f0c0ffee0000000000002",
      );
      expect(answer(grant({ point_name: "Ang Pao" })).status).toBe(201);
    });

    // #4253 review round 2, L5: the Give points page names the member the
    // lookup found by ID, so a mock or static review build can show board 1D.
    it("gives to a member the member lookup finds, by its ID", () => {
      const result = answer(grant({ user: "665F0C0FFEE00000000000A1" }));
      expect(result.status).toBe(201);
      expect((result.body as AdminV2PointGrantResponse).user_id).toBe(
        "665f0c0ffee00000000000a1",
      );
      expectRefusal(
        grant({ user: "665f0c0ffee00000000000a1" }),
        409,
        ADMIN_V2_POINT_GRANT_DUPLICATE_MESSAGE,
      );
    });

    // #5325 (founder, 2 Nov 2026): the API refuses a disabled account with
    // 403 MEMBER_ACCOUNT_DISABLED and writes nothing; the lookup fixture's
    // disabled member (noname@example.com) is refused the same way.
    it("refuses the lookup's disabled member with the API's code and words, and gives nothing", () => {
      const refused = answer(grant({ user: "665f0c0ffee00000000000a3" }));
      expect(refused.status).toBe(403);
      expect(refused.body).toMatchObject({
        statusCode: 403,
        code: ADMIN_V2_POINT_GRANT_DISABLED_CODE,
        message: ADMIN_V2_POINT_GRANT_DISABLED_MESSAGE,
      });
      // Nothing was written: the next grant is the first one.
      const next = answer(grant({ user: "665f0c0ffee00000000000a1" }));
      expect((next.body as AdminV2PointGrantResponse).point_id).toBe(
        "665f0c0ffee0000000000001",
      );
    });

    it("finds the member by a Thai phone number or by a mock mobile", () => {
      const byThai = answer(grant({ user: "081-000-0000", point_amount: 7 }));
      expect((byThai.body as AdminV2PointGrantResponse).user_id).toBe("u1");
      const byMobile = answer(
        grant({ user: mockUsers[1].mobile, point_amount: 8 }),
      );
      expect((byMobile.body as AdminV2PointGrantResponse).user_id).toBe("u2");
    });

    it("refuses a recipient that is not a member id, an email or a phone", () => {
      expectRefusal(
        grant({ user: "u1" }),
        400,
        ADMIN_V2_POINT_GRANT_RECIPIENT_MESSAGE,
      );
      for (const user of [
        "665f0c0ffee0000000000001",
        "nobody@example.com",
        "0899999999",
      ]) {
        expectRefusal(
          grant({ user }),
          400,
          ADMIN_V2_POINT_GRANT_NO_MEMBER_MESSAGE,
        );
      }
    });

    it("gives the pipe's words for an invalid body", () => {
      expectRefusal(
        call("POST", "point/admin-create-point", {}, {}),
        400,
        "point_name must be shorter than or equal to 120 characters, point_name should not be empty, point_name must be a string, point_amount must not be greater than 10000000, point_amount must be a positive number, point_amount must be an integer number, user must be shorter than or equal to 320 characters, user should not be empty, user must be a string",
      );
      expectRefusal(
        grant({ point_amount: 12.5 }),
        400,
        "point_amount must be an integer number",
      );
      expectRefusal(
        grant({ point_amount: 0 }),
        400,
        "point_amount must be a positive number",
      );
      expectRefusal(
        grant({ point_amount: 10_000_001 }),
        400,
        "point_amount must not be greater than 10000000",
      );
      expectRefusal(
        grant({ point_name: "   " }),
        400,
        "point_name should not be empty",
      );
      expectRefusal(
        grant({ point_name: "x".repeat(121) }),
        400,
        "point_name must be shorter than or equal to 120 characters",
      );
      expectRefusal(
        grant({ type: "remove" }),
        400,
        "property type should not exist",
      );
      expectRefusal(
        grant({ point_name: "Ang\u0007Pao" }),
        400,
        ADMIN_V2_POINT_GRANT_CONTROL_MESSAGE,
      );
    });

    it("refuses DEL and the C1 controls in the name, as the API's scan", () => {
      for (const name of ["Ang\u0085Pao", "\u007f", "Ang\u009fPao"]) {
        expectRefusal(
          grant({ point_name: name }),
          400,
          ADMIN_V2_POINT_GRANT_CONTROL_MESSAGE,
        );
      }
    });

    it("a superadmin or the Accountant may grant, and the role check comes before the drawn state", () => {
      for (const role of ["admin", "editor", "viewer"]) {
        expectRefusal(grant({}, role), 403, FORBIDDEN);
      }
      const granted = answer(
        grant({ point_name: "Accountant top-up" }, "accountant"),
      );
      expect(granted.status).toBe(201);
      setState("point-grant", "error");
      expectRefusal(grant({}, "admin"), 403, FORBIDDEN);
    });

    it("states: error keeps nothing, refused is 403, empty is ignored", () => {
      setState("point-grant", "error");
      expectRefusal(grant(), 500, "Internal server error");
      vi.unstubAllEnvs();
      const granted = answer(grant());
      expect(granted.status).toBe(201);
      expect((granted.body as AdminV2PointGrantResponse).point_id).toBe(
        "665f0c0ffee0000000000001",
      );
      setState("point-grant", "refused");
      expectRefusal(grant(), 403, FORBIDDEN);
      setState("point-grant", "empty");
      expect(answer(grant({ point_amount: 9 })).status).toBe(201);
    });
  });

  it("returns null for routes it does not own", () => {
    const routes: [string, string][] = [
      ["GET", "admin/credit-scores/u1"],
      ["GET", "admin/credit-scores/u1/audit"],
      ["PUT", "admin/credit-scores/u1/history"],
      ["GET", "admin/members/u1/activity"],
      ["GET", "admin/members/lookup"],
      ["GET", "admin/membership/tiers"],
      ["POST", "admin/membership/tiers"],
      ["PUT", "admin/membership/tiers/tier_basic"],
      ["GET", "point/admin-create-point"],
      ["POST", "point/create-quest"],
    ];
    for (const [method, path] of routes) {
      expect(call(method, path), `${method} ${path}`).toBeNull();
    }
  });
});

describe("Admin v2 Phase 5 slice 2 mock (#4379)", () => {
  const at = (iso: string) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(iso));
  };

  describe("member deletion", () => {
    const deletion = (
      userId: unknown,
      role = "super_admin",
      extra: Record<string, unknown> = {},
    ) =>
      call("POST", "withdraw/delete-user-data", {}, { userId, ...extra }, role);
    const none = {
      deletionRequestedAt: null,
      deletionScheduledFor: null,
      anonymizedAt: null,
    };

    it("a member with none is scheduled 30 days out, and asking again never moves the date", () => {
      at("2026-10-30T05:00:00.000Z");
      const first = answer(deletion("u5"));
      expect(first.status).toBe(201);
      expect(first.body).toEqual({
        status: "scheduled",
        deletionScheduledFor: "2026-11-29T05:00:00.000Z",
        anonymizedAt: null,
        mergedAccountIds: [],
      });
      expect(mockAdminV2MemberDeletion("u5")).toEqual({
        deletionRequestedAt: "2026-10-30T05:00:00.000Z",
        deletionScheduledFor: "2026-11-29T05:00:00.000Z",
        anonymizedAt: null,
      });
      at("2026-10-31T05:00:00.000Z");
      const again = answer(deletion("u5"));
      expect(again.status).toBe(201);
      expect(again.body).toEqual({
        status: "already_scheduled",
        deletionScheduledFor: "2026-11-29T05:00:00.000Z",
        anonymizedAt: null,
        mergedAccountIds: [],
      });
      expect(mockAdminV2MemberDeletion("u5").deletionRequestedAt).toBe(
        "2026-10-30T05:00:00.000Z",
      );
    });

    it("the seeded members answer already_scheduled and already_deleted, and nothing is written", () => {
      expect(answer(deletion("u3")).body).toEqual({
        status: "already_scheduled",
        deletionScheduledFor: "2026-11-27T05:00:00.000Z",
        anonymizedAt: null,
        mergedAccountIds: [],
      });
      expect(answer(deletion("u82")).body).toEqual({
        status: "already_deleted",
        deletionScheduledFor: "2026-10-01T05:00:00.000Z",
        anonymizedAt: "2026-10-02T03:00:00.000Z",
        mergedAccountIds: [],
      });
      expect(mockAdminV2MemberDeletion("u82")).toEqual({
        deletionRequestedAt: "2026-09-01T05:00:00.000Z",
        deletionScheduledFor: "2026-10-01T05:00:00.000Z",
        anonymizedAt: "2026-10-02T03:00:00.000Z",
      });
      expect(mockAdminV2MemberDeletion("u5")).toEqual(none);
    });

    it("refuses like the pipe and the member lookup", () => {
      expectRefusal(deletion(undefined), 400, "userId must be a mongodb id");
      expectRefusal(deletion(5), 400, "userId must be a mongodb id");
      expectRefusal(deletion("w5"), 400, "userId must be a mongodb id");
      expectRefusal(
        deletion("u5", "super_admin", { reason: "asked" }),
        400,
        "property reason should not exist",
      );
      expectRefusal(
        deletion("665f0c0ffee0000000000001"),
        404,
        "User not found",
      );
      expectRefusal(deletion("u551"), 404, "User not found");
      expect(mockAdminV2MemberDeletion("u5")).toEqual(none);
    });

    it("only a superadmin may delete, and the role check comes before the drawn state", () => {
      for (const role of ["admin", "accountant", "editor", "viewer"]) {
        expectRefusal(deletion("u5", role), 403, FORBIDDEN);
      }
      setState("member-deletion", "error");
      expectRefusal(deletion("u5", "admin"), 403, FORBIDDEN);
      expect(mockAdminV2MemberDeletion("u5")).toEqual(none);
    });

    it("states: error writes nothing, refused is 403, empty is ignored", () => {
      setState("member-deletion", "error");
      expectRefusal(deletion("u5"), 500, "Internal server error");
      expect(mockAdminV2MemberDeletion("u5")).toEqual(none);
      setState("member-deletion", "refused");
      expectRefusal(deletion("u5"), 403, FORBIDDEN);
      setState("member-deletion", "empty");
      expect((answer(deletion("u5")).body as { status: string }).status).toBe(
        "scheduled",
      );
    });

    it("the reset puts the seeds back and forgets the rest", () => {
      answer(deletion("u5"));
      __resetMockAdminV2MembersQuestForTest();
      expect(mockAdminV2MemberDeletion("u5")).toEqual(none);
      expect(mockAdminV2MemberDeletion("u3").deletionScheduledFor).toBe(
        "2026-11-27T05:00:00.000Z",
      );
    });

    it("returns null for the withdraw routes it does not own", () => {
      const routes: [string, string][] = [
        ["GET", "withdraw/delete-user-data"],
        ["PUT", "withdraw/delete-user-data"],
        ["POST", "withdraw/delete-user-data/u5"],
        ["GET", "withdraw/distribute-quest-rank"],
        ["POST", "withdraw/create-conversion-reward"],
        ["POST", "withdraw/update-withdraw-user"],
        ["POST", "withdraw/list-check-admin/u5"],
      ];
      for (const [method, path] of routes) {
        expect(call(method, path), `${method} ${path}`).toBeNull();
      }
    });
  });

  describe("quest prize credit", () => {
    /** Ended 20 Oct 2026 in Bangkok (21 Oct 00:00 there); 7-day delay. */
    const QUEST = {
      _id: "q_test",
      end_date: "2026-10-20T17:00:00.000Z",
      reward_distribution_delay_days: 7,
      reward_distribution_scheduled_at: null as string | null,
      rewards: [
        { rank: 1, reward: 1200, currency: "THB" },
        { rank: 2, reward: 25.5, currency: "USD" },
        { rank: 3, reward: 0, currency: "THB" },
      ],
    };
    /** 09:00 Bangkok on 27 Oct: 20 Oct plus 7 days. */
    const SETTLED = "2026-10-27T02:00:00.000Z";
    const quests = (paid = new Set<string>(), quest = QUEST) => ({
      quest: (id: string) => (id === quest._id ? quest : null),
      paid,
    });
    const credit = (
      fields: Record<string, unknown> = {},
      role = "super_admin",
      source = quests(),
    ) =>
      tryMockAdminV2MembersQuestRequest(
        {
          method: "POST",
          path: ["withdraw", "distribute-quest-rank"],
          searchParams: new URLSearchParams(),
          body: {
            quest_id: "q_test",
            rank: 1,
            user: "mcb1",
            expected_amount: 1200,
            expected_currency: "THB",
            reason: "Paid by hand after the board fix",
            ...fields,
          },
          role,
        },
        source,
      );

    it("a settled rank is credited like the API: 201, its conversion row, and the leaderboard's paid key", () => {
      at(SETTLED);
      const paid = new Set<string>();
      const result = answer(credit({}, "super_admin", quests(paid)));
      expect(result.status).toBe(201);
      expect(result.body).toEqual({
        _id: "mock-payout-q_test:1:mcb1",
        conversion_id: -1001,
        offer_name: "reward_conversion_quest",
        conversion_status: "approved",
        quest_synthetic_reward: true,
        payout: 1200,
        currency: "THB",
        user_id: "mcb1",
        adv_sub3: "q_test",
        adv_sub5: "1",
      });
      expect([...paid]).toEqual(["q_test:1:mcb1"]);
    });

    it("the same credit again answers the first one and writes nothing", () => {
      at(SETTLED);
      const paid = new Set<string>(["q_test:2:mcb2"]);
      const result = answer(
        credit(
          {
            rank: 2,
            user: "mcb2",
            expected_amount: 25.5,
            expected_currency: "USD",
          },
          "super_admin",
          quests(paid),
        ),
      );
      expect(result.status).toBe(201);
      expect((result.body as AdminV2QuestPrizeResponse).conversion_id).toBe(
        -2002,
      );
      expect([...paid]).toEqual(["q_test:2:mcb2"]);
    });

    it("refuses until the round has ended and its winners have settled", () => {
      at("2026-10-20T17:00:00.000Z");
      expectRefusal(credit(), 409, ADMIN_V2_QUEST_PRIZE_ROUND_RUNNING_MESSAGE);
      at("2026-10-27T01:59:59.999Z");
      expectRefusal(credit(), 409, ADMIN_V2_QUEST_PRIZE_SETTLING_MESSAGE);
      at(SETTLED);
      expect(answer(credit()).status).toBe(201);
    });

    it("a stored payout date wins, and a delay of 0 settles at the end", () => {
      at("2026-10-30T05:00:00.000Z");
      const stored = {
        ...QUEST,
        reward_distribution_scheduled_at: "2026-11-01T00:00:00.000Z",
      };
      expectRefusal(
        credit({}, "super_admin", quests(new Set(), stored)),
        409,
        ADMIN_V2_QUEST_PRIZE_SETTLING_MESSAGE,
      );
      at("2026-10-20T17:00:00.001Z");
      const atOnce = { ...QUEST, reward_distribution_delay_days: 0 };
      expect(
        answer(credit({}, "super_admin", quests(new Set(), atOnce))).status,
      ).toBe(201);
    });

    it("the board's refusals, in the API's order", () => {
      at(SETTLED);
      expectRefusal(
        credit({ quest_id: "q_none" }),
        404,
        ADMIN_V2_QUEST_PRIZE_NO_QUEST_MESSAGE,
      );
      expectRefusal(
        credit({ rank: 6, user: "mcb6" }),
        409,
        ADMIN_V2_QUEST_PRIZE_NO_WINNER_MESSAGE,
      );
      // The holder check comes before the prize checks.
      expectRefusal(
        credit({ rank: 2, expected_amount: 1 }),
        409,
        ADMIN_V2_QUEST_PRIZE_HOLDER_CHANGED_MESSAGE,
      );
      expectRefusal(
        credit({ rank: 3, user: "mcb3", expected_amount: 1 }),
        400,
        ADMIN_V2_QUEST_PRIZE_NOT_FUNDED_MESSAGE,
      );
      expectRefusal(
        credit({ expected_amount: 1000 }),
        409,
        ADMIN_V2_QUEST_PRIZE_CHANGED_MESSAGE,
      );
      expectRefusal(
        credit({ rank: 2, user: "mcb2", expected_amount: 25.5 }),
        409,
        ADMIN_V2_QUEST_PRIZE_CHANGED_MESSAGE,
      );
    });

    it("an earlier credit of the rank to someone else, or of the member at another rank, is refused", () => {
      at(SETTLED);
      expectRefusal(
        credit({}, "super_admin", quests(new Set(["q_test:1:mcb9"]))),
        409,
        ADMIN_V2_QUEST_PRIZE_ALREADY_PAID_MESSAGE,
      );
      expectRefusal(
        credit({}, "super_admin", quests(new Set(["q_test:2:mcb1"]))),
        409,
        ADMIN_V2_QUEST_PRIZE_OTHER_RANK_MESSAGE,
      );
      const others = new Set(["q_other:1:mcb9", "q_other:2:mcb1"]);
      expect(answer(credit({}, "super_admin", quests(others))).status).toBe(
        201,
      );
    });

    it("gives the pipe's words, unknown keys first", () => {
      at(SETTLED);
      expectRefusal(
        tryMockAdminV2MembersQuestRequest(
          {
            method: "POST",
            path: ["withdraw", "distribute-quest-rank"],
            searchParams: new URLSearchParams(),
            body: { extra: 1 },
            role: "super_admin",
          },
          quests(),
        ),
        400,
        "property extra should not exist, quest_id must be a mongodb id, quest_id should not be empty, quest_id must be a string, rank must not be greater than 100, rank must not be less than 1, rank must be an integer number, user must be a mongodb id, user should not be empty, user must be a string, amount must have at most 6 decimal places, expected_amount must not be greater than 100000000, expected_amount must be a positive number, expected_amount must be a number conforming to the specified constraints, expected_currency must be one of the following values: THB, USD, expected_currency should not be empty, expected_currency must be a string, reason must be shorter than or equal to 500 characters, reason should not be empty, reason must be a string",
      );
      expectRefusal(
        credit({ rank: 101 }),
        400,
        "rank must not be greater than 100",
      );
      expectRefusal(credit({ rank: 0 }), 400, "rank must not be less than 1");
      expectRefusal(
        credit({ rank: 1.5 }),
        400,
        "rank must be an integer number",
      );
      expectRefusal(
        credit({ expected_amount: 0.0000001 }),
        400,
        "amount must have at most 6 decimal places",
      );
      expectRefusal(
        credit({ expected_amount: 100_000_001 }),
        400,
        "expected_amount must not be greater than 100000000",
      );
      expectRefusal(
        credit({ expected_amount: -5 }),
        400,
        "expected_amount must be a positive number",
      );
      expectRefusal(
        credit({ expected_currency: "thb" }),
        400,
        "expected_currency must be one of the following values: THB, USD",
      );
      expectRefusal(
        credit({ quest_id: "nope" }),
        400,
        "quest_id must be a mongodb id",
      );
      expectRefusal(
        credit({ user: "" }),
        400,
        "user must be a mongodb id, user should not be empty",
      );
      // Six places pass the pipe; the prize check answers instead.
      expectRefusal(
        credit({ expected_amount: 0.000001 }),
        409,
        ADMIN_V2_QUEST_PRIZE_CHANGED_MESSAGE,
      );
      expectRefusal(
        credit({ quest_id: "665f0c0ffee0000000000001" }),
        404,
        ADMIN_V2_QUEST_PRIZE_NO_QUEST_MESSAGE,
      );
    });

    it("requires a reason, as the API does since #4368, within its limits", () => {
      at(SETTLED);
      const missing =
        "reason must be shorter than or equal to 500 characters, reason should not be empty, reason must be a string";
      for (const reason of [undefined, null]) {
        expectRefusal(credit({ reason }), 400, missing);
      }
      // The pipe runs before the replay: a retry without one is refused too.
      expectRefusal(
        credit(
          { reason: null },
          "super_admin",
          quests(new Set(["q_test:1:mcb1"])),
        ),
        400,
        missing,
      );
      expectRefusal(
        credit({ reason: "   " }),
        400,
        "reason should not be empty",
      );
      expectRefusal(
        credit({ reason: "x".repeat(501) }),
        400,
        "reason must be shorter than or equal to 500 characters",
      );
      expectRefusal(
        credit({ reason: 5 }),
        400,
        "reason must be shorter than or equal to 500 characters, reason must be a string",
      );
      expect(answer(credit({ reason: "x".repeat(500) })).status).toBe(201);
      // UTF-16 code units, as the API counts them: an emoji is 2.
      expect(answer(credit({ reason: "\u{1F600}".repeat(250) })).status).toBe(
        201,
      );
      expectRefusal(
        credit({ reason: "\u{1F600}".repeat(251) }),
        400,
        "reason must be shorter than or equal to 500 characters",
      );
    });

    it("a superadmin or the Accountant may credit, and the role check comes before the drawn state", () => {
      at(SETTLED);
      for (const role of ["admin", "editor", "viewer"]) {
        expectRefusal(credit({}, role), 403, FORBIDDEN);
      }
      expect(answer(credit({}, "accountant")).status).toBe(201);
      setState("quest-prize", "error");
      expectRefusal(credit({}, "admin"), 403, FORBIDDEN);
    });

    it("states: error writes nothing, refused is 403, empty is ignored", () => {
      at(SETTLED);
      const paid = new Set<string>();
      setState("quest-prize", "error");
      expectRefusal(
        credit({}, "super_admin", quests(paid)),
        500,
        "Internal server error",
      );
      expect(paid.size).toBe(0);
      setState("quest-prize", "refused");
      expectRefusal(credit({}, "super_admin", quests(paid)), 403, FORBIDDEN);
      setState("quest-prize", "empty");
      expect(answer(credit({}, "super_admin", quests(paid))).status).toBe(201);
      expect(paid.size).toBe(1);
    });

    it("without a quest source every quest is unknown", () => {
      at(SETTLED);
      expectRefusal(
        call(
          "POST",
          "withdraw/distribute-quest-rank",
          {},
          {
            quest_id: "q_test",
            rank: 1,
            user: "mcb1",
            expected_amount: 1200,
            expected_currency: "THB",
            reason: "Paid by hand after the board fix",
          },
        ),
        404,
        ADMIN_V2_QUEST_PRIZE_NO_QUEST_MESSAGE,
      );
    });
  });
});

describe("GoGoPass admin reads (#4379 slice 3)", () => {
  const AT = new Date("2026-11-01T04:00:00.000Z");
  const summary = (role = "viewer") =>
    answer(call("GET", "admin/gogopass", {}, undefined, role));
  const members = (query: Record<string, string> = {}, role = "viewer") =>
    answer(call("GET", "admin/gogopass/members", query, undefined, role));
  const member = (id: string, role = "viewer") =>
    answer(call("GET", `admin/gogopass/members/${id}`, {}, undefined, role));
  const bodyOf = <T>(result: ReturnType<typeof answer>): T => result.body as T;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(AT);
  });

  it("the benefit window matches the API's published anniversary example", () => {
    expect(
      adminV2GoGoPassBenefitWindow(
        new Date("2026-01-31T10:30:00.000Z"),
        new Date("2026-02-28T12:00:00.000Z"),
      ),
    ).toEqual({
      start: new Date("2026-02-28T10:30:00.000Z"),
      end: new Date("2026-03-31T10:30:00.000Z"),
    });
    expect(
      adminV2GoGoPassBenefitWindow(
        new Date("2026-03-01T00:00:00.000Z"),
        new Date("2026-02-01T00:00:00.000Z"),
      ),
    ).toBeNull();
    expect(adminV2GoGoPassNetPoints([{ type: "add", point: Number.NaN }])).toBe(
      0,
    );
  });

  it("the summary counts the pilot, this benefit month, and net bonus points", () => {
    const { status, body } = summary();
    expect(status).toBe(200);
    const page = bodyOf<AdminV2GoGoPassSummaryResponse>({ status, body });
    expect(page).toMatchObject({
      entitlementId: "gogopass",
      pilotMembers: 4,
      pilotCap: ADMIN_V2_GOGOPASS_PILOT_CAP,
      freeWithdrawalsUsed: 3,
      feesWaived: { amount: 47.9, currency: "THB" },
      extraQuestPoints: 38,
      renewalsRecorded: false,
      benefits: {
        questBoostPercent: ADMIN_V2_GOGOPASS_QUEST_BOOST_PERCENT,
        freeWithdrawalsPerMonth: ADMIN_V2_GOGOPASS_WAIVERS_PER_MONTH,
        waiverCap: {
          amount: ADMIN_V2_GOGOPASS_WAIVER_CAP_THB,
          currency: "THB",
        },
      },
    });
    expect(answer(summary("accountant")).status).toBe(200);
  });

  it("lists newest first, including an expired member, and opens one", () => {
    const listed = bodyOf<AdminV2GoGoPassMembersResponse>(members());
    expect(listed.data.map((row) => row.userId)).toEqual([
      "u7",
      "u4",
      "u2",
      "u1",
      "u8",
    ]);
    expect(listed.meta).toEqual({
      total: 5,
      page: 1,
      limit: 20,
      totalPages: 1,
    });
    const u7 = mockUsers.find((user) => user._id === "u7");
    expect(listed.data[0]?.memberName).toEqual(adminV2MemberName(u7?.username));
    expect(listed.data[0]).toMatchObject({
      store: "play_store",
      status: "grace_period",
      freeWithdrawalsUsed: 0,
    });
    const opened = bodyOf<AdminV2GoGoPassMemberResponse>(member("u1"));
    expect(opened).toMatchObject({
      userId: "u1",
      store: "app_store",
      status: "active",
      joinedAt: "2026-01-15T00:00:00.000Z",
      freeWithdrawalsUsed: 1,
      feesWaived: { amount: 15.5, currency: "THB" },
      extraQuestPoints: 30,
      renewalsRecorded: false,
      renewsAt: null,
    });
    expect(
      bodyOf<AdminV2GoGoPassMemberResponse>(member("u4")).extraQuestPoints,
    ).toBe(0);
    expect(bodyOf<AdminV2GoGoPassMemberResponse>(member("u8"))).toMatchObject({
      status: "expired",
      freeWithdrawalsUsed: 0,
      feesWaived: { amount: 0, currency: "THB" },
      extraQuestPoints: 0,
    });
  });

  it("filters by status and by username or member id, and pages", () => {
    expect(
      bodyOf<AdminV2GoGoPassMembersResponse>(
        members({ status: "cancelled" }),
      ).data.map((row) => row.userId),
    ).toEqual(["u2"]);
    const name = mockUsers.find((user) => user._id === "u7")?.username ?? "";
    expect(
      bodyOf<AdminV2GoGoPassMembersResponse>(
        members({ q: name.toUpperCase() }),
      ).data.map((row) => row.userId),
    ).toEqual(["u7"]);
    expect(
      bodyOf<AdminV2GoGoPassMembersResponse>(members({ q: "U1" })).data.map(
        (row) => row.userId,
      ),
    ).toEqual(["u1"]);
    expect(
      bodyOf<AdminV2GoGoPassMembersResponse>(members({ q: "*" })).data,
    ).toEqual([]);
    const page = bodyOf<AdminV2GoGoPassMembersResponse>(
      members({ page: "2", limit: "1" }),
    );
    expect(page.data.map((row) => row.userId)).toEqual(["u4"]);
    expect(page.meta).toEqual({ total: 5, page: 2, limit: 1, totalPages: 5 });
  });

  it("refuses a bad query before the read, and redacts the search text", () => {
    expectRefusal(
      call("GET", "admin/gogopass/members", { page: "0" }),
      400,
      "page must not be less than 1",
    );
    expectRefusal(
      call("GET", "admin/gogopass/members", { limit: "101" }),
      400,
      "limit must not be greater than 100",
    );
    expectRefusal(
      call("GET", "admin/gogopass/members", { status: "paused" }),
      400,
      ADMIN_V2_GOGOPASS_STATUS_MESSAGE,
    );
    expectRefusal(
      call("GET", "admin/gogopass/members", { q: "a".repeat(81) }),
      400,
      ADMIN_V2_GOGOPASS_QUERY_MESSAGE,
    );
    expectRefusal(
      call("GET", "admin/gogopass/members", { q: "Ang\u009f" }),
      400,
      ADMIN_V2_GOGOPASS_QUERY_MESSAGE,
    );
    const refused = answer(
      call("GET", "admin/gogopass/members", { q: "secret-name", page: "0" }),
    );
    expect((refused.body as { path: string }).path).toBe(
      "/admin/gogopass/members?q=[redacted]&page=[redacted]",
    );
    expect(JSON.stringify(refused.body)).not.toContain("secret-name");
  });

  it("answers the member lookup words, and hides an anonymized member", () => {
    expectRefusal(member("nope"), 400, "User not found");
    expectRefusal(member("u99999"), 404, "User not found");
    expectRefusal(member("u82"), 404, "User not found");
    expectRefusal(member("u5"), 404, ADMIN_V2_GOGOPASS_NO_MEMBERSHIP_MESSAGE);
    expect(mockAdminV2MemberDeletion("u82").anonymizedAt).toBeTruthy();
  });

  it("records a renewal date only when the billing ledger switch is exactly 1", () => {
    vi.stubEnv("GOGOPASS_BILLING_LEDGER_ENABLED", "true");
    expect(
      bodyOf<AdminV2GoGoPassMemberResponse>(member("u1")).renewalsRecorded,
    ).toBe(false);
    vi.stubEnv("GOGOPASS_BILLING_LEDGER_ENABLED", "1");
    expect(
      bodyOf<AdminV2GoGoPassSummaryResponse>(summary()).renewalsRecorded,
    ).toBe(true);
    expect(bodyOf<AdminV2GoGoPassMemberResponse>(member("u1")).renewsAt).toBe(
      "2027-01-15T00:00:00.000Z",
    );
    expect(bodyOf<AdminV2GoGoPassMemberResponse>(member("u2"))).toMatchObject({
      renewalsRecorded: true,
      renewsAt: null,
    });
  });

  it("reaches empty, could not load, and refused through the fixture switch", () => {
    setState("gogopass-summary", "empty");
    expect(bodyOf<AdminV2GoGoPassSummaryResponse>(summary())).toMatchObject({
      pilotMembers: 0,
      pilotCap: 100,
      freeWithdrawalsUsed: 0,
      feesWaived: { amount: 0, currency: "THB" },
      extraQuestPoints: 0,
      benefits: { questBoostPercent: 20 },
    });
    setState("gogopass-members", "empty");
    expect(bodyOf<AdminV2GoGoPassMembersResponse>(members()).data).toEqual([]);
    setState("gogopass-member", "empty");
    expectRefusal(member("u1"), 404, ADMIN_V2_GOGOPASS_NO_MEMBERSHIP_MESSAGE);
    setState("gogopass-summary", "error");
    expectRefusal(summary(), 500, "Internal server error");
    setState("gogopass-members", "refused");
    expectRefusal(members(), 403, FORBIDDEN);
    expect(call("POST", "admin/gogopass")).toBeNull();
    expect(call("GET", "admin/feature-status")).toBeNull();
  });
});
