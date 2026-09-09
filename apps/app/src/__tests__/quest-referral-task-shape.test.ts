import { describe, expect, it } from "vitest";

import { mapBackendQuestTasks } from "@mobile/quest/questTaskMapper";

/**
 * The referral screen needs two things the mapper was throwing away: the raw
 * point value (`points` is a display string, "+200 Points", which no arithmetic
 * can use) and the completion rule that decides whether those points arrive in
 * one piece or two halves.
 *
 * `completion_rule` did NOT travel on this endpoint until 2026-09-09. It exists
 * on the admin write path (point.service.ts) and, nested under `target`, on the
 * task catalogue — neither of which the referral screen reads. The customer
 * endpoint is GET /point/quest-progress, and its response was extended to carry
 * the rule for friend_referral tasks; see the two `completion rule` cases in
 * apps/api/src/quest-task-engine/quest-task-progress.service.spec.ts, which fail
 * if the server stops sending it.
 *
 * That distinction is the whole point: these app-side tests inject the field
 * into their own fixture, so they cannot on their own prove the server sends it.
 */

const payload = (task: Record<string, unknown>) => [
  {
    quest_id: "quest-1",
    reward_model: "task_v2",
    config_revision: 1,
    window: {
      start_at: "2026-09-01T00:00:00.000Z",
      end_at: "2026-09-30T00:00:00.000Z",
      timezone: "Asia/Bangkok",
    },
    tasks: [
      {
        task_key: "task-referral",
        task_type: "friend_referral",
        points: 200,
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

describe("quest task rows > what the referral screen needs", () => {
  it("carries the points as a number, not only as display text", () => {
    const [task] = mapBackendQuestTasks(payload({}), [], "en");
    expect(task.pointsValue).toBe(200);
    // The display string stays exactly as it was.
    expect(task.points).toContain("200");
  });

  it("carries the split completion rule through", () => {
    const [task] = mapBackendQuestTasks(
      payload({ completion_rule: "first_earning_conversion" }),
      [],
      "en",
    );
    expect(task.completionRule).toBe("first_earning_conversion");
  });

  it("carries the account-only completion rule through", () => {
    const [task] = mapBackendQuestTasks(
      payload({ completion_rule: "account_created" }),
      [],
      "en",
    );
    expect(task.completionRule).toBe("account_created");
  });

  it("leaves the rule absent when the payload does not send one", () => {
    const [task] = mapBackendQuestTasks(payload({}), [], "en");
    expect(task.completionRule).toBeUndefined();
  });

  it("refuses a rule it does not recognise rather than passing it on", () => {
    // A server string reaching the UI unchecked is how a bad value becomes a
    // rendered promise. Anything unknown is treated as "no rule stated".
    const [task] = mapBackendQuestTasks(
      payload({ completion_rule: "whatever_the_server_said" }),
      [],
      "en",
    );
    expect(task.completionRule).toBeUndefined();
  });

  it("drops a task with no points rather than inventing a number for it", () => {
    // Long-standing behaviour, and the right one: a task the server could not
    // price is not a task we can advertise. `pointsValue` therefore never has
    // to represent "unknown".
    expect(mapBackendQuestTasks(payload({ points: null }), [], "en")).toEqual([]);
  });
});

describe("quest task rows > a split task says so on the progress line", () => {
  const splitPayload = (current: number) =>
    payload({
      completion_rule: "first_earning_conversion",
      progress: {
        state: "in_progress",
        current,
        target: null,
        unit: "referral",
        cap_reached: false,
        cap_reason: null,
      },
    });

  it("tells the member the points arrive in halves", () => {
    // The pill says "+200 Points" — the task's worth. Inviting two friends does
    // not bank 400 of it, and nothing on the row said so.
    const [task] = mapBackendQuestTasks(splitPayload(2), [], "en");
    expect(task.progressLabel).toBe(
      "2 friends invited · half on sign-up, half when they buy",
    );
  });

  it("says it in Thai too", () => {
    const [task] = mapBackendQuestTasks(splitPayload(2), [], "th");
    expect(task.progressLabel).toContain("ชวนเพื่อนแล้ว 2 คน");
    expect(task.progressLabel).toContain("ครึ่ง");
  });

  it("leaves an account-only task's line exactly as it was", () => {
    const [task] = mapBackendQuestTasks(
      payload({ completion_rule: "account_created" }),
      [],
      "en",
    );
    expect(task.progressLabel).toBe("1 friend invited");
  });

  it("leaves a task with no stated rule alone", () => {
    const [task] = mapBackendQuestTasks(payload({}), [], "en");
    expect(task.progressLabel).toBe("1 friend invited");
  });
});
