import { describe, expect, it } from "vitest";

import { handleMockApiRequest } from "@/lib/mockApiCore";

/**
 * #5239: the classic Referral page's mock answers the programme save the way
 * the API does: the special bonus period's four fields stored and refused in
 * the API's words, and the payouts hold saved on its own. The tests share the
 * module's state, so each one sets what it reads first.
 */

type Answer = Awaited<ReturnType<typeof handleMockApiRequest>>;

const call = (method: "GET" | "PATCH", body?: Record<string, unknown>) =>
  handleMockApiRequest({
    method,
    path: ["point", "admin-referral-programme"],
    searchParams: new URLSearchParams(),
    body,
    role: "super_admin",
  });
const rewardOf = (answer: Answer) =>
  (answer?.body as { reward?: Record<string, unknown> } | undefined)?.reward;
const messageOf = (answer: Answer) =>
  (answer?.body as { message?: string } | undefined)?.message;

const PERIOD = {
  bonus_period_starts_at: "2026-11-01",
  bonus_period_ends_at: "2026-11-30T16:59:59.999Z",
  bonus_period_max_conversions: 25,
  bonus_period_max_cap: 200.5,
};
const STORED = {
  bonus_period_starts_at: "2026-11-01T00:00:00.000+07:00",
  bonus_period_ends_at: "2026-11-30T23:59:59.999+07:00",
  bonus_period_max_conversions: 25,
  bonus_period_max_cap: 200.5,
};
const CLEARED = {
  bonus_period_starts_at: null,
  bonus_period_ends_at: null,
  bonus_period_max_conversions: null,
  bonus_period_max_cap: null,
};
const HOLD_WORDS =
  "Nothing was saved. Pausing or resuming payouts must be saved on its own, without other changes. Reload the page and try again.";

describe("mock API > PATCH point/admin-referral-programme (#5239)", () => {
  it("stores the four period fields as the API does, and null clears them", async () => {
    expect((await call("PATCH", PERIOD)).status).toBe(200);
    expect(rewardOf(await call("GET"))).toMatchObject(STORED);

    expect((await call("PATCH", CLEARED)).status).toBe(200);
    expect(rewardOf(await call("GET"))).toMatchObject(CLEARED);
  });

  it.each<[string, Record<string, unknown>, string]>([
    [
      "a number for a date",
      { bonus_period_starts_at: 20261101 },
      "bonus_period_starts_at must be a date like 2026-11-01, or null to clear it",
    ],
    [
      "a day that does not exist",
      { bonus_period_starts_at: "2026-02-30" },
      "bonus_period_starts_at must be a date like 2026-11-01, or null to clear it",
    ],
    [
      "a time with no zone",
      { bonus_period_ends_at: "2026-11-30T23:59" },
      "bonus_period_ends_at must be a date like 2026-11-30, or null to clear it",
    ],
    [
      "a fractional count",
      { bonus_period_max_conversions: 2.5 },
      "bonus_period_max_conversions must be a whole number of 0 or more (0 means no limit), or null",
    ],
    [
      "a negative count",
      { bonus_period_max_conversions: -1 },
      "bonus_period_max_conversions must be a whole number of 0 or more (0 means no limit), or null",
    ],
    [
      "a count over the ceiling",
      { bonus_period_max_conversions: 1001 },
      "bonus_period_max_conversions cannot be more than 1000",
    ],
    [
      "a negative cap",
      { bonus_period_max_cap: -1 },
      "bonus_period_max_cap cannot be negative. Use 0 for no ceiling.",
    ],
    [
      "a cap with 3 decimals",
      { bonus_period_max_cap: 50.555 },
      "bonus_period_max_cap can have at most 2 decimal places",
    ],
    [
      "a cap as text",
      { bonus_period_max_cap: "200" },
      "bonus_period_max_cap must be an amount of 0 or more (0 means no ceiling), or null",
    ],
  ])(
    "refuses %s in the API's words and keeps the stored period",
    async (_case, body, words) => {
      await call("PATCH", PERIOD);

      const answer = await call("PATCH", body);

      expect(answer.status).toBe(400);
      expect(messageOf(answer)).toContain(words);
      expect(rewardOf(await call("GET"))).toMatchObject(STORED);
    },
  );

  it("refuses an end before the start and a lone date in the service's words", async () => {
    await call("PATCH", CLEARED);

    const backwards = await call("PATCH", {
      ...PERIOD,
      bonus_period_starts_at: "2026-12-01",
      bonus_period_ends_at: "2026-11-01",
    });
    expect(backwards.status).toBe(400);
    expect(messageOf(backwards)).toBe(
      "The special bonus period was not saved. The period cannot end before it starts.",
    );

    const lone = await call("PATCH", { bonus_period_starts_at: "2026-11-01" });
    expect(lone.status).toBe(400);
    expect(messageOf(lone)).toBe(
      "The special bonus period was not saved. A special bonus period needs both dates. One on its own does nothing at all.",
    );
  });

  it("saves the payouts hold only on its own, as the API does", async () => {
    expect((await call("PATCH", { referral_bonus_paused: true })).status).toBe(
      200,
    );
    expect(rewardOf(await call("GET"))?.referral_bonus_paused).toBe(true);

    const stale = await call("PATCH", {
      inviter_reward_percent: 12,
      referral_bonus_paused: false,
    });
    expect(stale.status).toBe(400);
    expect(messageOf(stale)).toBe(HOLD_WORDS);
    expect(rewardOf(await call("GET"))?.referral_bonus_paused).toBe(true);

    expect((await call("PATCH", { referral_bonus_paused: false })).status).toBe(
      200,
    );
    expect(rewardOf(await call("GET"))?.referral_bonus_paused).toBe(false);
  });

  it("takes an optional reason with Pause or Resume and keeps it out of the card wording, as the API does (#3960)", async () => {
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
      [{ referral_bonus_paused: true, hold_reason: "   " }, true],
      [
        { referral_bonus_paused: false, hold_reason: "Partner file arrived" },
        false,
      ],
    ];
    for (const [body, paused] of sends) {
      const answer = await call("PATCH", body);
      expect(answer.status).toBe(200);
      expect(rewardOf(answer)?.referral_bonus_paused).toBe(paused);
    }
    const read = await call("GET");
    expect(
      (read?.body as { copy?: Record<string, unknown> } | undefined)?.copy,
    ).not.toHaveProperty("hold_reason");
    expect(rewardOf(read)).not.toHaveProperty("hold_reason");
  });

  it("counts a blank reason without Pause or Resume as none, as the API does (review F6)", async () => {
    for (const body of [
      { hold_reason: "" },
      { hold_reason: "  " },
      { hold_reason: "\u200B\u200D" },
    ]) {
      expect((await call("PATCH", body)).status).toBe(200);
    }
    const read = await call("GET");
    expect(
      (read?.body as { copy?: Record<string, unknown> } | undefined)?.copy,
    ).not.toHaveProperty("hold_reason");
  });

  it("refuses a reason in exactly the API's words when it is too long, not text, holds a control or direction mark, or comes without Pause or Resume (#3960)", async () => {
    await call("PATCH", { referral_bonus_paused: false });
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
      [{ referral_bonus_paused: true, hold_reason: "late\r\n" }, badCharacter],
      [
        { referral_bonus_paused: true, hold_reason: "late\u007f" },
        badCharacter,
      ],
      [
        { referral_bonus_paused: true, hold_reason: "late \u202Eevil" },
        badCharacter,
      ],
      [
        { referral_bonus_paused: true, hold_reason: "late \u2069" },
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
        HOLD_WORDS,
      ],
    ];
    for (const [body, words] of cases) {
      const answer = await call("PATCH", body);
      expect(answer.status).toBe(400);
      expect(messageOf(answer)).toBe(words);
    }
    expect(rewardOf(await call("GET"))?.referral_bonus_paused).toBe(false);
  });

  it("stores a day as the whole Bangkok day and answers in Bangkok time, as the API does (#5239)", async () => {
    await call("PATCH", CLEARED);

    const answer = await call("PATCH", {
      bonus_period_starts_at: "2026-11-15",
      bonus_period_ends_at: "2026-11-15",
    });

    expect(answer.status).toBe(200);
    expect(rewardOf(await call("GET"))).toMatchObject({
      bonus_period_starts_at: "2026-11-15T00:00:00.000+07:00",
      bonus_period_ends_at: "2026-11-15T23:59:59.999+07:00",
    });
  });
});
