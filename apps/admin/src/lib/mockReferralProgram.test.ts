import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { handleMockApiRequest } from "@/lib/mockApiCore";
import {
  liveReferralReward,
  resetMockReferralProgram,
  tryMockReferralProgramRequest,
} from "@/lib/mockReferralProgram";

const PROGRAMME = ["point", "admin-referral-programme"];
const INSIGHTS = ["admin", "referral-insights"];
const LIST = ["admin", "referrals"];
const RECEIPT = ["admin", "referrals", "u2", "receipt"];
/** RolesGuard's words (apps/api/src/admin/roles.guard.ts). */
const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";
/** assertInScope's words (apps/api/src/admin/scope/admin-geo-scope.ts). */
const OUT_OF_SCOPE = "This record is outside your assigned markets.";

type Envelope = { statusCode: number; message: string; path: string };
type ProgrammeBody = {
  referral_bonus_percent: number;
  reward: Record<string, unknown>;
};

function request(
  method: string,
  path: string[],
  role?: string,
  body?: unknown,
  params: Record<string, string> = {},
) {
  return {
    method,
    path,
    searchParams: new URLSearchParams(params),
    body,
    role,
  };
}

function mockState(state: string) {
  vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", `referral-program:${state}`);
}

beforeEach(() => {
  resetMockReferralProgram();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("mockReferralProgram (#4233)", () => {
  it("stays out of the way unless the switch names it, so the classic page keeps its mock", () => {
    expect(
      tryMockReferralProgramRequest(request("GET", PROGRAMME, "viewer")),
    ).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "invite-claims:board");
    expect(
      tryMockReferralProgramRequest(request("GET", PROGRAMME, "viewer")),
    ).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:board");
    expect(
      tryMockReferralProgramRequest(request("GET", PROGRAMME, "viewer")),
    ).toBeNull();
    mockState("board");
    expect(
      tryMockReferralProgramRequest(
        request("GET", ["admin", "referral-claims"], "viewer"),
      ),
    ).toBeNull();
  });

  it("board: a Super Admin reads the whole reward, every field the API sends", () => {
    mockState("board");
    const result = tryMockReferralProgramRequest(
      request("GET", PROGRAMME, "super_admin"),
    );
    expect(result?.status).toBe(200);
    const body = result?.body as ProgrammeBody;
    expect(Object.keys(body.reward).sort()).toEqual([
      "bonus_period_ends_at",
      "bonus_period_max_cap",
      "bonus_period_max_conversions",
      "bonus_period_starts_at",
      "friend_purchase_window_days",
      "inviter_bonus_started_at",
      "inviter_max_cap",
      "inviter_max_conversions",
      "inviter_reward_percent",
      "referral_bonus_enabled",
      "referral_bonus_paused",
    ]);
    expect(body.reward).toEqual(liveReferralReward());
    expect(body.reward.inviter_reward_percent).toBe(10);
    expect(body.reward.inviter_bonus_started_at).toBe(
      "2026-09-22T14:27:00.000Z",
    );
    expect(body.referral_bonus_percent).toBe(10);
  });

  it("board: every other role is refused with RolesGuard's words, on the read and the save", () => {
    mockState("board");
    for (const role of ["admin", "editor", "viewer", undefined]) {
      for (const method of ["GET", "PATCH"]) {
        const result = tryMockReferralProgramRequest(
          request(method, PROGRAMME, role, { referral_bonus_paused: true }),
        );
        expect(result?.status).toBe(403);
        expect((result?.body as Envelope | undefined)?.message).toBe(FORBIDDEN);
      }
    }
    const read = tryMockReferralProgramRequest(
      request("GET", PROGRAMME, "super_admin"),
    );
    expect(
      (read?.body as ProgrammeBody | undefined)?.reward.referral_bonus_paused,
    ).toBe(false);
  });

  it("board: a Super Admin's save keeps the switches and the window, and the next read shows them", () => {
    mockState("board");
    const saved = tryMockReferralProgramRequest(
      request("PATCH", PROGRAMME, "super_admin", {
        referral_bonus_paused: true,
        referral_bonus_enabled: true,
        friend_purchase_window_days: 60,
        inviter_max_cap: 12.5,
      }),
    );
    expect(saved?.status).toBe(200);
    expect((saved?.body as ProgrammeBody | undefined)?.reward).toMatchObject({
      referral_bonus_paused: true,
      referral_bonus_enabled: true,
      friend_purchase_window_days: 60,
      inviter_max_cap: 12.5,
      inviter_reward_percent: 10,
    });
    const read = tryMockReferralProgramRequest(
      request("GET", PROGRAMME, "super_admin"),
    );
    expect(
      (read?.body as ProgrammeBody | undefined)?.reward.referral_bonus_paused,
    ).toBe(true);
  });

  it("board: the global pipe refuses every bonus period field, so nothing is saved", () => {
    mockState("board");
    const result = tryMockReferralProgramRequest(
      request("PATCH", PROGRAMME, "super_admin", {
        bonus_period_starts_at: "2026-11-10T00:00:00.000Z",
        bonus_period_max_cap: 50,
      }),
    );
    expect(result?.status).toBe(400);
    expect((result?.body as Envelope | undefined)?.message).toBe(
      "property bonus_period_starts_at should not exist, property bonus_period_max_cap should not exist",
    );
    const read = tryMockReferralProgramRequest(
      request("GET", PROGRAMME, "super_admin"),
    );
    expect(
      (read?.body as ProgrammeBody | undefined)?.reward.bonus_period_starts_at,
    ).toBeNull();
  });

  it("board: a rule out of range is refused in the service's words and changes nothing", () => {
    mockState("board");
    const result = tryMockReferralProgramRequest(
      request("PATCH", PROGRAMME, "super_admin", { inviter_reward_percent: 0 }),
    );
    expect(result?.status).toBe(400);
    expect((result?.body as Envelope | undefined)?.message).toBe(
      "The inviter reward was not saved.",
    );
    const read = tryMockReferralProgramRequest(
      request("GET", PROGRAMME, "super_admin"),
    );
    expect(
      (read?.body as ProgrammeBody | undefined)?.reward.inviter_reward_percent,
    ).toBe(10);
  });

  it("board: the frames, the table and one referral fall through to the classic mock", () => {
    mockState("board");
    for (const path of [INSIGHTS, LIST, RECEIPT]) {
      expect(
        tryMockReferralProgramRequest(request("GET", path, "viewer")),
      ).toBeNull();
    }
  });

  it("empty: no referrals and zero figures", () => {
    mockState("empty");
    expect(
      tryMockReferralProgramRequest(
        request("GET", LIST, "viewer", undefined, { page: "1", limit: "10" }),
      ),
    ).toEqual({
      status: 200,
      body: {
        data: [],
        meta: {
          total: 0,
          page: 1,
          limit: 10,
          totalPages: 0,
          max_conversions: 10,
        },
      },
    });
    expect(
      tryMockReferralProgramRequest(
        request("GET", INSIGHTS, "viewer", undefined, { range: "7d" }),
      )?.body,
    ).toEqual({
      range: "7d",
      currency: "THB",
      inviters: 0,
      friends_joined: 0,
      friends_shopped: 0,
      join_to_shop_percent: null,
      bonus_paid: 0,
    });
    expect(
      tryMockReferralProgramRequest(request("GET", RECEIPT, "viewer")),
    ).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:empty");
    expect(
      tryMockReferralProgramRequest(request("GET", LIST, "viewer"))?.status,
    ).toBe(200);
  });

  it("error: every read the page makes answers 500", () => {
    mockState("error");
    for (const path of [INSIGHTS, LIST, RECEIPT, PROGRAMME]) {
      const result = tryMockReferralProgramRequest(
        request("GET", path, "super_admin"),
      );
      expect(result?.status).toBe(500);
      expect((result?.body as Envelope | undefined)?.message).toBe(
        "Internal server error",
      );
    }
  });

  it("no-thailand: the frames and one referral are refused in the market words, and the table is empty", () => {
    mockState("no-thailand");
    for (const path of [INSIGHTS, RECEIPT]) {
      const result = tryMockReferralProgramRequest(
        request("GET", path, "viewer"),
      );
      expect(result?.status).toBe(403);
      expect((result?.body as Envelope | undefined)?.message).toBe(
        OUT_OF_SCOPE,
      );
    }
    const list = tryMockReferralProgramRequest(request("GET", LIST, "viewer"));
    expect((list?.body as { data: unknown[] } | undefined)?.data).toEqual([]);
    expect(
      tryMockReferralProgramRequest(request("GET", PROGRAMME, "super_admin"))
        ?.status,
    ).toBe(200);
  });

  it("is wired into handleMockApiRequest ahead of the classic programme mock", async () => {
    mockState("board");
    const refused = await handleMockApiRequest(
      request("GET", PROGRAMME, "viewer"),
    );
    expect(refused.status).toBe(403);
    const saved = await handleMockApiRequest(
      request("PATCH", PROGRAMME, "super_admin", {
        referral_bonus_paused: true,
      }),
    );
    expect(saved.status).toBe(200);
    expect((saved.body as ProgrammeBody).reward.referral_bonus_paused).toBe(
      true,
    );
  });

  it("answers 400 in the pipe's words when a DTO key arrives with the wrong type, and changes nothing", () => {
    mockState("board");
    const number = tryMockReferralProgramRequest(
      request("PATCH", PROGRAMME, "super_admin", {
        inviter_reward_percent: "15",
      }),
    );
    expect(number?.status).toBe(400);
    expect((number?.body as Envelope | undefined)?.message).toBe(
      "inviter_reward_percent must be a number conforming to the specified constraints",
    );
    const flag = tryMockReferralProgramRequest(
      request("PATCH", PROGRAMME, "super_admin", {
        referral_bonus_paused: "true",
      }),
    );
    expect(flag?.status).toBe(400);
    expect((flag?.body as Envelope | undefined)?.message).toBe(
      "referral_bonus_paused must be a boolean value",
    );
    const read = tryMockReferralProgramRequest(
      request("GET", PROGRAMME, "super_admin"),
    );
    expect(
      (read?.body as ProgrammeBody | undefined)?.reward.inviter_reward_percent,
    ).toBe(10);
    expect(
      (read?.body as ProgrammeBody | undefined)?.reward.referral_bonus_paused,
    ).toBe(false);
  });
});
