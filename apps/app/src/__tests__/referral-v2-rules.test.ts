import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import { mapBackendQuestTasks } from "@mobile/quest/questTaskMapper";
import {
  buildReferralRewardCards,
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
