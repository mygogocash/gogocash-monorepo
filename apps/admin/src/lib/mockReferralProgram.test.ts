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

  it("board: a Super Admin's save keeps the switches and the window, the hold goes on its own, and the next read shows them", () => {
    mockState("board");
    const saved = tryMockReferralProgramRequest(
      request("PATCH", PROGRAMME, "super_admin", {
        referral_bonus_enabled: true,
        friend_purchase_window_days: 60,
        inviter_max_cap: 12.5,
      }),
    );
    expect(saved?.status).toBe(200);
    expect((saved?.body as ProgrammeBody | undefined)?.reward).toMatchObject({
      referral_bonus_paused: false,
      referral_bonus_enabled: true,
      friend_purchase_window_days: 60,
      inviter_max_cap: 12.5,
      inviter_reward_percent: 10,
    });
    const held = tryMockReferralProgramRequest(
      request("PATCH", PROGRAMME, "super_admin", {
        referral_bonus_paused: true,
      }),
    );
    expect(held?.status).toBe(200);
    const read = tryMockReferralProgramRequest(
      request("GET", PROGRAMME, "super_admin"),
    );
    expect((read?.body as ProgrammeBody | undefined)?.reward).toMatchObject({
      referral_bonus_paused: true,
      referral_bonus_enabled: true,
    });
  });

  it("board: a Super Admin saves a bonus period as the API does since #5239: whole Bangkok days answered in +07:00, and the next read shows them", () => {
    mockState("board");
    const saved = tryMockReferralProgramRequest(
      request("PATCH", PROGRAMME, "super_admin", {
        bonus_period_starts_at: "2026-11-01",
        bonus_period_ends_at: "2026-11-30",
        bonus_period_max_conversions: 25,
        bonus_period_max_cap: 200.5,
      }),
    );
    expect(saved?.status).toBe(200);
    const reward = (saved?.body as ProgrammeBody | undefined)?.reward;
    expect(reward?.bonus_period_starts_at).toBe(
      "2026-11-01T00:00:00.000+07:00",
    );
    expect(reward?.bonus_period_ends_at).toBe("2026-11-30T23:59:59.999+07:00");
    expect(reward?.bonus_period_max_conversions).toBe(25);
    expect(reward?.bonus_period_max_cap).toBe(200.5);
    expect(reward?.referral_bonus_paused).toBe(false);
    const read = tryMockReferralProgramRequest(
      request("GET", PROGRAMME, "super_admin"),
    );
    expect((read?.body as ProgrammeBody | undefined)?.reward).toEqual(reward);
    const timed = tryMockReferralProgramRequest(
      request("PATCH", PROGRAMME, "super_admin", {
        bonus_period_starts_at: "2026-11-01T09:30:00+07:00",
      }),
    );
    expect(
      (timed?.body as ProgrammeBody | undefined)?.reward.bonus_period_starts_at,
    ).toBe("2026-11-01T09:30:00.000+07:00");
  });

  it("board: a null clears each period field, and four nulls clear the period", () => {
    mockState("board");
    tryMockReferralProgramRequest(
      request("PATCH", PROGRAMME, "super_admin", {
        bonus_period_starts_at: "2026-11-01",
        bonus_period_ends_at: "2026-11-30",
        bonus_period_max_conversions: 0,
        bonus_period_max_cap: 500,
      }),
    );
    const cleared = tryMockReferralProgramRequest(
      request("PATCH", PROGRAMME, "super_admin", {
        bonus_period_starts_at: null,
        bonus_period_ends_at: null,
        bonus_period_max_conversions: null,
        bonus_period_max_cap: null,
      }),
    );
    expect(cleared?.status).toBe(200);
    expect((cleared?.body as ProgrammeBody | undefined)?.reward).toEqual(
      liveReferralReward(),
    );
  });

  it("board: the DTO refuses a bad period field in its own words, and nothing is saved", () => {
    mockState("board");
    const cases: Array<[Record<string, unknown>, string]> = [
      [
        { bonus_period_starts_at: "" },
        "bonus_period_starts_at must be a date like 2026-11-01, or null to clear it",
      ],
      [
        { bonus_period_starts_at: "2026-11-01T09:30" },
        "bonus_period_starts_at must be a date like 2026-11-01, or null to clear it",
      ],
      [
        { bonus_period_ends_at: "2026-02-30" },
        "bonus_period_ends_at must be a date like 2026-11-30, or null to clear it",
      ],
      [
        { bonus_period_max_conversions: 2.5 },
        "bonus_period_max_conversions must be a whole number of 0 or more (0 means no limit), or null",
      ],
      [
        { bonus_period_max_conversions: -1 },
        "bonus_period_max_conversions must be a whole number of 0 or more (0 means no limit), or null",
      ],
      [
        { bonus_period_max_conversions: 1001 },
        "bonus_period_max_conversions cannot be more than 1000",
      ],
      [
        { bonus_period_max_cap: 12.345 },
        "bonus_period_max_cap can have at most 2 decimal places",
      ],
      [
        { bonus_period_max_cap: 100000000.01 },
        "bonus_period_max_cap cannot be more than 100000000",
      ],
      [
        { bonus_period_max_cap: -1 },
        "bonus_period_max_cap cannot be negative. Use 0 for no ceiling.",
      ],
      [
        { bonus_period_max_cap: "12.50" },
        "bonus_period_max_cap must be an amount of 0 or more (0 means no ceiling), or null",
      ],
    ];
    for (const [body, words] of cases) {
      const result = tryMockReferralProgramRequest(
        request("PATCH", PROGRAMME, "super_admin", body),
      );
      expect(result?.status).toBe(400);
      expect((result?.body as Envelope | undefined)?.message).toBe(words);
    }
    const read = tryMockReferralProgramRequest(
      request("GET", PROGRAMME, "super_admin"),
    );
    expect((read?.body as ProgrammeBody | undefined)?.reward).toEqual(
      liveReferralReward(),
    );
  });

  it("board: the payouts hold is saved on its own, in the service's words", () => {
    mockState("board");
    for (const body of [
      { referral_bonus_paused: true, bonus_period_max_cap: 5 },
      { referral_bonus_paused: false, bonus_period_starts_at: null },
      { referral_bonus_paused: true, inviter_reward_percent: 12 },
    ]) {
      const result = tryMockReferralProgramRequest(
        request("PATCH", PROGRAMME, "super_admin", body),
      );
      expect(result?.status).toBe(400);
      expect((result?.body as Envelope | undefined)?.message).toBe(
        "Nothing was saved. Pausing or resuming payouts must be saved on its own, without other changes. Reload the page and try again.",
      );
    }
    const read = tryMockReferralProgramRequest(
      request("GET", PROGRAMME, "super_admin"),
    );
    expect((read?.body as ProgrammeBody | undefined)?.reward).toEqual(
      liveReferralReward(),
    );
  });

  it("board: the period is judged on the record the save would leave, equal days are one whole day, and a Pause is never judged by it", () => {
    mockState("board");
    const half = tryMockReferralProgramRequest(
      request("PATCH", PROGRAMME, "super_admin", {
        bonus_period_starts_at: "2026-11-01",
      }),
    );
    expect(half?.status).toBe(400);
    expect((half?.body as Envelope | undefined)?.message).toBe(
      "The special bonus period was not saved. A special bonus period needs both dates. One on its own does nothing at all.",
    );
    expect(
      tryMockReferralProgramRequest(
        request("PATCH", PROGRAMME, "super_admin", {
          bonus_period_starts_at: "2026-11-01",
          bonus_period_ends_at: "2026-11-30",
        }),
      )?.status,
    ).toBe(200);
    const inverted = tryMockReferralProgramRequest(
      request("PATCH", PROGRAMME, "super_admin", {
        bonus_period_ends_at: "2026-10-15",
      }),
    );
    expect(inverted?.status).toBe(400);
    expect((inverted?.body as Envelope | undefined)?.message).toBe(
      "The special bonus period was not saved. The period cannot end before it starts.",
    );
    const oneDay = tryMockReferralProgramRequest(
      request("PATCH", PROGRAMME, "super_admin", {
        bonus_period_starts_at: "2026-11-05",
        bonus_period_ends_at: "2026-11-05",
      }),
    );
    expect(oneDay?.status).toBe(200);
    expect((oneDay?.body as ProgrammeBody | undefined)?.reward).toMatchObject({
      bonus_period_starts_at: "2026-11-05T00:00:00.000+07:00",
      bonus_period_ends_at: "2026-11-05T23:59:59.999+07:00",
    });
    const paused = tryMockReferralProgramRequest(
      request("PATCH", PROGRAMME, "super_admin", {
        referral_bonus_paused: true,
      }),
    );
    expect(paused?.status).toBe(200);
    expect(
      (paused?.body as ProgrammeBody | undefined)?.reward.referral_bonus_paused,
    ).toBe(true);
  });

  it("refused: every save is refused in RolesGuard's words while the reads still answer", () => {
    mockState("refused");
    expect(
      tryMockReferralProgramRequest(request("GET", PROGRAMME, "super_admin"))
        ?.status,
    ).toBe(200);
    for (const body of [
      { referral_bonus_paused: true },
      { bonus_period_max_cap: 5 },
      { inviter_reward_percent: 12 },
    ]) {
      const result = tryMockReferralProgramRequest(
        request("PATCH", PROGRAMME, "super_admin", body),
      );
      expect(result?.status).toBe(403);
      expect((result?.body as Envelope | undefined)?.message).toBe(FORBIDDEN);
    }
    expect(
      tryMockReferralProgramRequest(request("GET", LIST, "viewer")),
    ).toBeNull();
  });

  it("board: a hold saved alone is not judged on stored numbers that break today's rules, as the API does since #5255, while any other save still is", () => {
    mockState("board");
    resetMockReferralProgram({ inviter_max_conversions: 0 });
    const paused = tryMockReferralProgramRequest(
      request("PATCH", PROGRAMME, "super_admin", {
        referral_bonus_paused: true,
      }),
    );
    expect(paused?.status).toBe(200);
    expect(
      (paused?.body as ProgrammeBody | undefined)?.reward.referral_bonus_paused,
    ).toBe(true);
    for (const body of [
      { friend_purchase_window_days: 60 },
      {
        bonus_period_starts_at: "2026-11-01",
        bonus_period_ends_at: "2026-11-30",
      },
    ]) {
      const result = tryMockReferralProgramRequest(
        request("PATCH", PROGRAMME, "super_admin", body),
      );
      expect(result?.status).toBe(400);
      expect((result?.body as Envelope | undefined)?.message).toBe(
        "The inviter reward was not saved.",
      );
    }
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

  it("board: Pause and Resume take an optional reason, as the API does since #3960, and the reason is not part of the programme", () => {
    mockState("board");
    const sends: [Record<string, unknown>, boolean][] = [
      [
        {
          referral_bonus_paused: true,
          hold_reason: "Partner payout file late",
        },
        true,
      ],
      // A null reason beside the hold is no reason (review F7).
      [{ referral_bonus_paused: false, hold_reason: null }, false],
      // Characters are code points: 500 emoji are 500 (review F4).
      [
        { referral_bonus_paused: true, hold_reason: "\u{1F600}".repeat(500) },
        true,
      ],
      [
        { referral_bonus_paused: false, hold_reason: "a\uFE0F".repeat(250) },
        false,
      ],
      [{ referral_bonus_paused: true, hold_reason: "r".repeat(500) }, true],
      // Round 2 delta N5: text a note can hold is never refused.
      [
        {
          referral_bonus_paused: true,
          hold_reason: "late \u{1F468}\u200D\u{1F469}\u200D\u{1F467}",
        },
        true,
      ],
      [
        {
          referral_bonus_paused: false,
          hold_reason: "ok \u{1F44D}\u{1F3FD} TH \u{1F1F9}\u{1F1ED}",
        },
        false,
      ],
      [
        {
          referral_bonus_paused: true,
          hold_reason: "Tạm dừng chi trả".normalize("NFC"),
        },
        true,
      ],
      [
        {
          referral_bonus_paused: false,
          hold_reason: "Tạm dừng chi trả".normalize("NFD"),
        },
        false,
      ],
      [
        { referral_bonus_paused: true, hold_reason: "พาร์ทเนอร์ส่งไฟล์ช้า" },
        true,
      ],
      // Only zero-width and invisible characters: no reason (N1).
      [
        { referral_bonus_paused: false, hold_reason: "\u200B\u2060\uFEFF" },
        false,
      ],
      // Blank is no reason.
      [{ referral_bonus_paused: false, hold_reason: "   " }, false],
    ];
    for (const [body, paused] of sends) {
      const result = tryMockReferralProgramRequest(
        request("PATCH", PROGRAMME, "super_admin", body),
      );
      expect(result?.status).toBe(200);
      const reward = (result?.body as ProgrammeBody | undefined)?.reward;
      expect(reward?.referral_bonus_paused).toBe(paused);
      expect(reward).not.toHaveProperty("hold_reason");
    }
  });

  it("board: a blank reason without Pause or Resume counts as none and is not refused (review F6)", () => {
    mockState("board");
    for (const body of [
      { hold_reason: "" },
      { hold_reason: "  " },
      { hold_reason: "\u200B\u200D" },
      { hold_reason: " ", inviter_max_conversions: 12 },
    ]) {
      const result = tryMockReferralProgramRequest(
        request("PATCH", PROGRAMME, "super_admin", body),
      );
      expect(result?.status).toBe(200);
    }
    const read = tryMockReferralProgramRequest(
      request("GET", PROGRAMME, "super_admin"),
    );
    expect(
      (read?.body as ProgrammeBody | undefined)?.reward.inviter_max_conversions,
    ).toBe(12);
  });

  it("board: a reason is refused in exactly the API's words when it is too long, not text, holds a control or direction mark, comes without Pause or Resume, or comes with another setting", () => {
    mockState("board");
    const tooLong =
      "hold_reason must be shorter than or equal to 500 characters";
    const notText = "hold_reason must be a string";
    const badCharacter =
      "hold_reason cannot contain control characters, line or paragraph separators, text direction characters or tag characters";
    const cases: [Record<string, unknown>, string][] = [
      [{ referral_bonus_paused: true, hold_reason: "r".repeat(501) }, tooLong],
      [
        { referral_bonus_paused: true, hold_reason: "\u{1F600}".repeat(501) },
        tooLong,
      ],
      [
        { referral_bonus_paused: true, hold_reason: "a\uFE0F".repeat(251) },
        tooLong,
      ],
      [{ referral_bonus_paused: true, hold_reason: 7 }, notText],
      [{ referral_bonus_paused: true, hold_reason: { text: "late" } }, notText],
      [{ referral_bonus_paused: true, hold_reason: ["late"] }, notText],
      [
        { referral_bonus_paused: true, hold_reason: "late\u0000" },
        badCharacter,
      ],
      [
        { referral_bonus_paused: true, hold_reason: "late\nnext" },
        badCharacter,
      ],
      [
        { referral_bonus_paused: true, hold_reason: "late\u0085" },
        badCharacter,
      ],
      [
        { referral_bonus_paused: true, hold_reason: "late \u202Eevil" },
        badCharacter,
      ],
      [
        { referral_bonus_paused: true, hold_reason: "late \u2066x" },
        badCharacter,
      ],
      [
        { referral_bonus_paused: true, hold_reason: "late\u2028next" },
        badCharacter,
      ],
      [
        { referral_bonus_paused: true, hold_reason: "late\u2029next" },
        badCharacter,
      ],
      [
        { referral_bonus_paused: true, hold_reason: "late\u200E" },
        badCharacter,
      ],
      [
        { referral_bonus_paused: true, hold_reason: "late\u200F" },
        badCharacter,
      ],
      [
        { referral_bonus_paused: true, hold_reason: "late\u061C" },
        badCharacter,
      ],
      [
        { referral_bonus_paused: true, hold_reason: "late\u{E0049}" },
        badCharacter,
      ],
      [
        { hold_reason: "Partner payout file late" },
        "Nothing was saved. A reason is saved only with Pause payouts or Resume payouts.",
      ],
      [
        {
          referral_bonus_paused: true,
          hold_reason: "Partner payout file late",
          inviter_reward_percent: 12,
        },
        "Nothing was saved. Pausing or resuming payouts must be saved on its own, without other changes. Reload the page and try again.",
      ],
    ];
    for (const [body, words] of cases) {
      const result = tryMockReferralProgramRequest(
        request("PATCH", PROGRAMME, "super_admin", body),
      );
      expect(result?.status).toBe(400);
      expect((result?.body as Envelope | undefined)?.message).toBe(words);
    }
    const read = tryMockReferralProgramRequest(
      request("GET", PROGRAMME, "super_admin"),
    );
    expect((read?.body as ProgrammeBody | undefined)?.reward).toEqual(
      liveReferralReward(),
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
