import { afterEach, describe, expect, it, vi } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import { mapBackendQuestTasks } from "@mobile/quest/questTaskMapper";
import {
  inviteePhonePromptVisible,
  readInviteeMember,
} from "@mobile/referral/inviteePhonePromptRules";
import {
  readInviteePhonePromptSnooze,
  setInviteePhonePromptStoreForTests,
  snoozeInviteePhonePrompt,
} from "@mobile/referral/inviteePhonePromptMemory";

/*
 * #2586 D18: who the invited friend's phone prompt is for. Each rule mirrors
 * the API: parseReferredBy (24 hex), friendHasVerifiedPhone (a non-blank
 * string), referral_rules "v2" on GET /point/quest-progress, and the join
 * date inside the quest the inviter's join points answer to.
 */
const ACCOUNT = "64b7f0c2a1b2c3d4e5f60718";
const INVITER = "507f1f77bcf86cd799439011";
const JOINED = "2026-10-05T03:00:00.000Z";
const PROFILE: Record<string, unknown> = {
  _id: ACCOUNT,
  provider: "line",
  referred_by: INVITER,
  createdAt: JOINED,
};
const NOW = Date.parse("2026-10-20T00:00:00.000Z");
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const KEY = `gogocash.inviteePhonePrompt.v1:${ACCOUNT}`;

describe("readInviteeMember (#2586 D18)", () => {
  it("given an invited member with no verified phone > then the member and their join instant", () => {
    expect(readInviteeMember(PROFILE)).toEqual({
      accountId: ACCOUNT,
      joinedAtMs: Date.parse(JOINED),
    });
  });

  const NOT_A_MEMBER: Array<[string, Record<string, unknown>]> = [
    ["a verified phone", { verified_phone_e164: "+66812345678" }],
    ["no inviter", { referred_by: undefined }],
    ["an inviter id the API would not parse", { referred_by: "ABC123" }],
    ["themselves as the inviter", { referred_by: ACCOUNT }],
    ["no join date", { createdAt: undefined }],
    ["an unreadable join date", { createdAt: "not a date" }],
    ["no account id", { _id: undefined }],
  ];
  it.each(NOT_A_MEMBER)("given %s > then null", (_label, patch) => {
    expect(readInviteeMember({ ...PROFILE, ...patch })).toBeNull();
  });

  const STILL_A_MEMBER: Array<[string, unknown]> = [
    ["blank", "   "],
    ["not a string", 66812345678],
    ["null", null],
  ];
  it.each(STILL_A_MEMBER)(
    "given a verified_phone_e164 that is %s > then still a member, as friendHasVerifiedPhone reads it",
    (_label, value) => {
      expect(
        readInviteeMember({ ...PROFILE, verified_phone_e164: value }),
      ).not.toBeNull();
    },
  );

  // One-element tuples: it.each spreads an array element into arguments.
  const NOT_OBJECTS: Array<[unknown]> = [[null], [undefined], ["x"], [3], [[]]];
  it.each(NOT_OBJECTS)("given %p > then null", (value) => {
    expect(readInviteeMember(value)).toBeNull();
  });
});

describe("inviteePhonePromptVisible (#2586 D18)", () => {
  type VisibleInput = Parameters<typeof inviteePhonePromptVisible>[0];
  const member = readInviteeMember(PROFILE);
  const ROW: VisibleInput["rows"][number] = {
    taskType: "friend_referral",
    pointsValue: 200,
    referralRules: "v2",
    questStartsAt: "2026-10-01T00:00:00.000Z",
  };
  const visible = (patch: Partial<VisibleInput> = {}) =>
    inviteePhonePromptVisible({
      member,
      rows: [ROW],
      snoozedUntilMs: null,
      nowMs: NOW,
      ...patch,
    });

  it("given a live referral task on the approved rules, a quest that started before the member joined, and no dismissal > then it shows", () => {
    expect(visible()).toBe(true);
  });

  it("given the member joined the instant the quest started > then it shows", () => {
    expect(visible({ rows: [{ ...ROW, questStartsAt: JOINED }] })).toBe(true);
  });

  it("given a dismissal that has ended > then it shows again", () => {
    expect(visible({ snoozedUntilMs: NOW - 1 })).toBe(true);
  });

  it("given one qualifying quest among others > then it shows", () => {
    expect(visible({ rows: [{ ...ROW, referralRules: undefined }, ROW] })).toBe(
      true,
    );
  });

  it("given mobile set and verified_phone_e164 blank > then the card still applies, because mobile is not a verified phone", () => {
    const member = readInviteeMember({
      ...PROFILE,
      mobile: "0812345678",
      verified_phone_e164: "   ",
    });
    expect(
      inviteePhonePromptVisible({
        member,
        rows: [ROW],
        snoozedUntilMs: null,
        nowMs: NOW,
      }),
    ).toBe(true);
  });

  it("given mobile set and verified_phone_e164 absent > then the card still applies, because mobile is not a verified phone", () => {
    const member = readInviteeMember({ ...PROFILE, mobile: "0812345678" });
    expect(
      inviteePhonePromptVisible({
        member,
        rows: [ROW],
        snoozedUntilMs: null,
        nowMs: NOW,
      }),
    ).toBe(true);
  });

  const HIDDEN: Array<[string, Partial<VisibleInput>]> = [
    ["no member", { member: null }],
    ["the device memory not read yet", { snoozedUntilMs: undefined }],
    ["a dismissal still running", { snoozedUntilMs: NOW + 1 }],
    ["no quest rows", { rows: [] }],
    [
      "the referral task on the old rules",
      { rows: [{ ...ROW, referralRules: undefined }] },
    ],
    [
      "a task that is not the referral task",
      { rows: [{ ...ROW, taskType: "brand_purchase" }] },
    ],
    ["a referral task worth no points", { rows: [{ ...ROW, pointsValue: 0 }] }],
    ["no quest start", { rows: [{ ...ROW, questStartsAt: undefined }] }],
    [
      "an unreadable quest start",
      { rows: [{ ...ROW, questStartsAt: "soon" }] },
    ],
    [
      "a member who joined before the quest started",
      { rows: [{ ...ROW, questStartsAt: "2026-10-06T00:00:00.000Z" }] },
    ],
  ];
  it.each(HIDDEN)("given %s > then hidden", (_label, patch) => {
    expect(visible(patch)).toBe(false);
  });
});

describe("quest task rows > when the quest of the approved referral task started (#2586 D18)", () => {
  const payload = (
    task: Record<string, unknown>,
    questWindow: unknown,
  ): unknown => [
    {
      quest_id: "quest-1",
      window: questWindow,
      tasks: [
        {
          task_key: "task-referral",
          task_type: "friend_referral",
          points: 200,
          completion_rule: "first_earning_conversion",
          wording_en: "Invite a friend",
          wording_th: "ชวนเพื่อน",
          progress: {
            state: "not_started",
            current: 0,
            target: null,
            unit: "referral",
            cap_reached: false,
            cap_reason: null,
          },
          ...task,
        },
      ],
    },
  ];
  const WINDOW = {
    start_at: "2026-10-01T00:00:00.000Z",
    end_at: "2026-10-31T16:59:59.999Z",
    timezone: "Asia/Bangkok",
  };

  it("given the approved rules > then the row carries when its quest started", () => {
    const [row] = mapBackendQuestTasks(
      payload({ referral_rules: "v2" }, WINDOW),
      [],
      "en",
    );
    expect(row.questStartsAt).toBe("2026-10-01T00:00:00.000Z");
  });

  const NO_START: Array<[string, Record<string, unknown>, unknown]> = [
    ["the old rules", {}, WINDOW],
    ["no window", { referral_rules: "v2" }, null],
    ["an unreadable start", { referral_rules: "v2" }, { start_at: "soon" }],
  ];
  it.each(NO_START)(
    "given %s > then no quest start",
    (_label, task, questWindow) => {
      const [row] = mapBackendQuestTasks(payload(task, questWindow), [], "en");
      expect(row).not.toHaveProperty("questStartsAt");
    },
  );
});

describe("invitee phone prompt memory (#2586 D18)", () => {
  function memoryStore() {
    const values = new Map<string, string>();
    const store = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
    };
    return { store, values };
  }

  afterEach(() => {
    setInviteePhonePromptStoreForTests(null);
  });

  it("snooze > given Not now > then the card may show again 7 days later, stored under this account's key", async () => {
    const { store, values } = memoryStore();
    setInviteePhonePromptStoreForTests(store);
    expect(snoozeInviteePhonePrompt(ACCOUNT, NOW)).toBe(NOW + SEVEN_DAYS_MS);
    await vi.waitFor(() => {
      expect(values.get(KEY)).toBe(
        JSON.stringify({ until: NOW + SEVEN_DAYS_MS }),
      );
    });
  });

  it("read > given this account's stored dismissal after a cold start > then when it ends", async () => {
    const { store, values } = memoryStore();
    values.set(KEY, JSON.stringify({ until: NOW + 5 }));
    setInviteePhonePromptStoreForTests(store);
    expect(await readInviteePhonePromptSnooze(ACCOUNT)).toBe(NOW + 5);
  });

  it("read > given only another account's dismissal > then null", async () => {
    const { store, values } = memoryStore();
    values.set(
      "gogocash.inviteePhonePrompt.v1:5f0000000000000000000001",
      JSON.stringify({ until: NOW + SEVEN_DAYS_MS }),
    );
    setInviteePhonePromptStoreForTests(store);
    expect(await readInviteePhonePromptSnooze(ACCOUNT)).toBeNull();
  });

  it("read > given a garbled value > then null", async () => {
    const { store, values } = memoryStore();
    values.set(KEY, "{not json");
    setInviteePhonePromptStoreForTests(store);
    expect(await readInviteePhonePromptSnooze(ACCOUNT)).toBeNull();
    values.set(KEY, JSON.stringify({ until: "soon" }));
    expect(await readInviteePhonePromptSnooze(ACCOUNT)).toBeNull();
  });

  it("read > given a stored time 365 days ahead > then it reads as no snooze (the card can show)", async () => {
    const { store, values } = memoryStore();
    values.set(
      KEY,
      JSON.stringify({ until: Date.now() + 365 * 24 * 60 * 60 * 1000 }),
    );
    setInviteePhonePromptStoreForTests(store);
    expect(await readInviteePhonePromptSnooze(ACCOUNT)).toBeNull();
  });

  it("read > given a stored time 3 days ahead > then it still snoozes", async () => {
    const { store, values } = memoryStore();
    const until = Date.now() + 3 * 24 * 60 * 60 * 1000;
    values.set(KEY, JSON.stringify({ until }));
    setInviteePhonePromptStoreForTests(store);
    expect(await readInviteePhonePromptSnooze(ACCOUNT)).toBe(until);
  });

  it("given a store that throws > then the read answers null and a snooze still holds for this session", async () => {
    setInviteePhonePromptStoreForTests({
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    expect(await readInviteePhonePromptSnooze(ACCOUNT)).toBeNull();
    snoozeInviteePhonePrompt(ACCOUNT, NOW);
    expect(await readInviteePhonePromptSnooze(ACCOUNT)).toBe(
      NOW + SEVEN_DAYS_MS,
    );
  });
});

describe("invitee phone prompt copy (#2586 D18)", () => {
  const COPY_ROWS: Array<[string, string, string]> = [
    [
      "Help your friend earn their reward",
      "ช่วยให้เพื่อนได้รับรางวัล",
      "Giúp bạn bè nhận phần thưởng",
    ],
    [
      "The friend who invited you can earn quest points when you verify your phone number.",
      "เพื่อนที่ชวนคุณอาจได้รับคะแนนเควสต์เมื่อคุณยืนยันเบอร์โทรศัพท์",
      "Người bạn đã mời bạn có thể nhận điểm nhiệm vụ khi bạn xác minh số điện thoại.",
    ],
    // PIN: the two buttons reuse entries that already exist.
    ["Verify phone", "ยืนยันเบอร์โทร", "Xác minh số điện thoại"],
    ["Not now", "ไว้ภายหลัง", "Để sau"],
  ];
  it.each(COPY_ROWS)("%s > reads in Thai and Vietnamese", (english, th, vi) => {
    expect(translateCopy(english, "th")).toBe(th);
    expect(translateCopy(english, "vi")).toBe(vi);
  });
});
