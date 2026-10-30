/**
 * #4379: the Phase 5 mock's behaviour, called through the hook directly: the
 * routes it owns, the fixture switch, the API's envelope and words, and the
 * drawn states.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN_V2_POINT_GRANT_CONTROL_MESSAGE,
  ADMIN_V2_POINT_GRANT_DUPLICATE_MESSAGE,
  ADMIN_V2_POINT_GRANT_NO_MEMBER_MESSAGE,
  ADMIN_V2_POINT_GRANT_RECIPIENT_MESSAGE,
  ADMIN_V2_SCORE_HISTORY_MONTH_MESSAGE,
  ADMIN_V2_SCORE_HISTORY_ORDER_MESSAGE,
  ADMIN_V2_SCORE_HISTORY_RANGE_MESSAGE,
  ADMIN_V2_SIGN_INS_IP_MESSAGE,
  adminV2MembershipTierInUseMessage,
  bangkokDayKey,
  type AdminV2MemberSignInsResponse,
  type AdminV2PointGrantResponse,
  type AdminV2ScoreHistoryResponse,
} from "@gogocash/contracts";
import { mockUsers } from "@/app/api/mock/data";
import { tryMockAdminFeaturesRequest } from "@/lib/mockAdminFeatures";
import {
  __resetMockAdminV2MembersQuestForTest,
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

    it("a tier with members is refused with the count", () => {
      expectRefusal(
        call("DELETE", "admin/membership/tiers/tier_plus"),
        409,
        adminV2MembershipTierInUseMessage(10),
      );
      expectRefusal(
        call("DELETE", "admin/membership/tiers/tier_basic"),
        409,
        adminV2MembershipTierInUseMessage(19),
      );
      expect(listedIds()).toEqual(
        expect.arrayContaining(["tier_basic", "tier_plus"]),
      );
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
        call("DELETE", "admin/membership/tiers/tier_plus"),
        409,
        adminV2MembershipTierInUseMessage(10),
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
