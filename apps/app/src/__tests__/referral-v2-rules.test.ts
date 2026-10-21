import { describe, expect, it } from "vitest";

import { customerFaqGroups } from "@mobile/design/faqCatalog";
import {
  REFERRAL_V2_WHEN_PAID_QUESTION,
  referralFaqItems,
} from "@mobile/design/referralFaqVisibility";
import { webReferralPage } from "@mobile/design/webDesignParity";
import { translateCopy } from "@mobile/i18n/messages";
import { mapBackendQuestTasks } from "@mobile/quest/questTaskMapper";
import {
  buildReferralRewardCards,
  liveReferralRules,
  REFERRAL_PURCHASE_WINDOW_DAYS,
} from "@mobile/referral/referralRewardCards";

/**
 * #2586 — the referral rules the owner approved on 2026-09-29, as the app
 * describes them.
 *
 * The app is told by the server: GET /point/quest-progress puts
 * `referral_rules: "v2"` (and the per-quest cap) on the referral task only
 * while REFERRAL_V2_ENABLED is on — see the "mirror for the app" cases in
 * apps/api/src/quest-task-engine/quest-task-progress.service.spec.ts. Absent,
 * every sentence is exactly what it was, so no EXPO_PUBLIC flag (fail-open)
 * is involved.
 *
 * The copy promises quest points only. It never promises cash.
 */

const payload = (task: Record<string, unknown>) => [
  {
    quest_id: "quest-1",
    tasks: [
      {
        task_key: "task-referral",
        task_type: "friend_referral",
        points: 200,
        completion_rule: "first_earning_conversion",
        wording_en: "Invite a friend",
        wording_th: "ชวนเพื่อน",
        progress: {
          state: "in_progress",
          current: 1,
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

const pointsCard = (task: Record<string, unknown>) =>
  buildReferralRewardCards({
    bonusPercent: null,
    questTasks: mapBackendQuestTasks(payload(task), [], "en"),
  }).find((card) => card.kind === "points");

describe("quest task rows > the approved referral rules (#2586)", () => {
  it("carries the rules and the cap when the server states them", () => {
    const [task] = mapBackendQuestTasks(
      payload({ referral_rules: "v2", max_referrals_per_user: 10 }),
      [],
      "en",
    );
    expect(task.referralRules).toBe("v2");
    expect(task.maxReferrals).toBe(10);
  });

  it.each([
    ["absent", {}],
    ["an unknown value", { referral_rules: "v3" }],
    ["a non-string", { referral_rules: 2 }],
  ])("given %s > carries no rules", (_label, fields) => {
    const [task] = mapBackendQuestTasks(payload(fields), [], "en");
    expect(task).not.toHaveProperty("referralRules");
  });

  it.each([0, -1, 2.5, "10", null])(
    "given a cap of %p > carries no cap",
    (cap) => {
      const [task] = mapBackendQuestTasks(
        payload({ referral_rules: "v2", max_referrals_per_user: cap }),
        [],
        "en",
      );
      expect(task).not.toHaveProperty("maxReferrals");
    },
  );
});

describe("the referral points card under the approved rules (#2586)", () => {
  it("says the join half waits for a verified phone", () => {
    const card = pointsCard({
      referral_rules: "v2",
      max_referrals_per_user: 10,
    });
    expect(card?.body).toEqual({
      text: "{joined} when they join and verify their phone, {purchased} more when their first cashback is approved.",
      values: { joined: 100, purchased: 100 },
    });
  });

  it("states the cap and the friend's window", () => {
    const card = pointsCard({
      referral_rules: "v2",
      max_referrals_per_user: 10,
    });
    expect(card?.fine).toEqual({
      text: "Up to {max} friends count in this quest. They have {days} days from signing up to shop.",
      values: { max: 10, days: REFERRAL_PURCHASE_WINDOW_DAYS },
    });
  });

  it("given an account-only task > pays on a verified phone, with the cap", () => {
    const card = pointsCard({
      referral_rules: "v2",
      max_referrals_per_user: 5,
      completion_rule: "account_created",
    });
    expect(card?.body).toEqual({
      text: "Paid in full when they join and verify their phone.",
    });
    expect(card?.fine).toEqual({
      text: "Up to {max} friends count in this quest.",
      values: { max: 5 },
    });
  });

  it("given no cap from the server > keeps the window line only", () => {
    const card = pointsCard({ referral_rules: "v2" });
    expect(card?.fine).toEqual({
      text: "They have {days} days from signing up to shop.",
      values: { days: REFERRAL_PURCHASE_WINDOW_DAYS },
    });
  });

  it("given the rules are off > every line is exactly as before", () => {
    const card = pointsCard({});
    expect(card?.body).toEqual({
      text: "{joined} when they create an account, {purchased} more when their first cashback is approved.",
      values: { joined: 100, purchased: 100 },
    });
    expect(card?.fine).toEqual({
      text: "They have {days} days from signing up to shop.",
      values: { days: REFERRAL_PURCHASE_WINDOW_DAYS },
    });
  });

  it.each([
    "{joined} when they join and verify their phone, {purchased} more when their first cashback is approved.",
    "Paid in full when they join and verify their phone.",
    "Up to {max} friends count in this quest. They have {days} days from signing up to shop.",
    "Up to {max} friends count in this quest.",
  ])("ships %p in Thai and Vietnamese, with its placeholders", (english) => {
    for (const locale of ["th", "vi"] as const) {
      const translated = translateCopy(english, locale);
      expect(translated, `${locale}: ${english}`).not.toBe(english);
      for (const token of english.match(/\{\w+\}/g) ?? []) {
        expect(translated, `${locale}: ${token}`).toContain(token);
      }
    }
  });

  it("never promises cash", () => {
    const card = pointsCard({
      referral_rules: "v2",
      max_referrals_per_user: 10,
    });
    const lines = [card?.body.text, card?.fine?.text].join(" ");
    for (const locale of ["en", "th", "vi"] as const) {
      const rendered = [card?.body.text, card?.fine?.text]
        .map((text) => translateCopy(String(text), locale))
        .join(" ");
      expect(rendered).not.toMatch(/฿|THB|baht|\bcash\b|เงินสด|tiền mặt/i);
    }
    expect(lines).not.toMatch(/cash bonus/i);
  });
});

describe("the referral FAQ under the approved rules (#2586)", () => {
  const V1_ANSWER =
    "Your cash bonus arrives after your friend's cashback is approved, never before — the shop confirms the purchase with us first, which usually takes a few weeks. Quest points are different: the sign-up half lands as soon as your friend creates an account.";
  const V2_ANSWER =
    "Your cash bonus arrives after your friend's cashback is approved, never before — the shop confirms the purchase with us first, which usually takes a few weeks. Quest points are different: the sign-up half lands once your friend joins and verifies their phone.";

  const whenPaid = (items: readonly { question: string; answer: string }[]) =>
    items.find((item) => item.question === REFERRAL_V2_WHEN_PAID_QUESTION)
      ?.answer;

  // Both answers describe the cash bonus, so they show only while it is
  // promised (#3101); referral-bonus-switch.test.ts covers the off state.
  const on = { cashBonus: true } as const;

  // The rules as the screens derive them: quest rows -> the card's own gate.
  const rulesFrom = (task: Record<string, unknown>) =>
    liveReferralRules(mapBackendQuestTasks(payload(task), [], "en"));

  it("pins the v2 answer to the parity data", () => {
    expect(webReferralPage.faq.whenPaidAnswerV2).toBe(V2_ANSWER);
  });

  it("given the server sends v2 > the join half waits for a verified phone", () => {
    const rules = rulesFrom({ referral_rules: "v2" });
    expect(rules).toBe("v2");
    expect(whenPaid(referralFaqItems({ ...on, referralRules: rules }))).toBe(
      V2_ANSWER,
    );
  });

  it.each([
    ["absent", {}],
    ["an unknown value", { referral_rules: "v3" }],
  ])("given the rules are %s > keeps the v1 answer", (_label, fields) => {
    const rules = rulesFrom(fields);
    expect(rules).toBeNull();
    expect(whenPaid(referralFaqItems({ ...on, referralRules: rules }))).toBe(
      V1_ANSWER,
    );
  });

  it("given no rules > keeps the v1 answer", () => {
    expect(whenPaid(referralFaqItems(on))).toBe(V1_ANSWER);
  });

  it("given a zero-point referral task > no card, so no v2 answer either", () => {
    // Same gate as the points card: a task the card would not show cannot
    // switch the FAQ to rules it does not describe.
    expect(rulesFrom({ referral_rules: "v2", points: 0 })).toBeNull();
  });

  it("changes only the payout answer; questions and order stay put", () => {
    const v1 = referralFaqItems(on);
    const v2 = referralFaqItems({ ...on, referralRules: "v2" });
    expect(v2.map((i) => i.question)).toEqual(v1.map((i) => i.question));
    const changed = v2.filter((item, i) => item.answer !== v1[i].answer);
    expect(changed.map((i) => i.question)).toEqual([
      REFERRAL_V2_WHEN_PAID_QUESTION,
    ]);
  });

  it("carries the same gate through the FAQs page groups", () => {
    const referral = (rules?: "v2" | null) =>
      customerFaqGroups({ ...on, referralRules: rules }).find(
        (g) => g.id === "referral",
      )?.items ?? [];
    expect(whenPaid(referral("v2"))).toBe(V2_ANSWER);
    expect(whenPaid(referral(null))).toBe(V1_ANSWER);
    expect(whenPaid(referral())).toBe(V1_ANSWER);
  });

  it("ships the v2 answer in Thai and Vietnamese", () => {
    for (const locale of ["th", "vi"] as const) {
      const translated = translateCopy(V2_ANSWER, locale);
      expect(translated, locale).not.toBe(V2_ANSWER);
      expect(translated, locale).not.toBe(translateCopy(V1_ANSWER, locale));
    }
  });

  it("the v2 wording promises points on a verified phone, never cash", () => {
    // Both answers open with the same sentence about the (real) cash bonus;
    // v2 rewrites only the quest-points tail. That tail must name the phone
    // check and must not add any cash promise, in every locale.
    const phone: Record<"en" | "th" | "vi", RegExp> = {
      en: /verifies their phone/,
      th: /ยืนยันเบอร์โทรศัพท์/,
      vi: /xác minh số điện thoại/,
    };
    const cash = /฿|THB|baht|\bcash\b|เงินสด|tiền mặt/gi;
    for (const locale of ["en", "th", "vi"] as const) {
      const v1 = translateCopy(V1_ANSWER, locale);
      const v2 = translateCopy(V2_ANSWER, locale);
      let shared = 0;
      while (shared < v1.length && v1[shared] === v2[shared]) shared += 1;
      const tail = v2.slice(shared);
      expect(tail.length, locale).toBeGreaterThan(0);
      expect(v2, locale).toMatch(phone[locale]);
      expect(tail, locale).not.toMatch(cash);
      expect(v2.match(cash)?.length ?? 0, locale).toBe(
        v1.match(cash)?.length ?? 0,
      );
    }
  });
});
