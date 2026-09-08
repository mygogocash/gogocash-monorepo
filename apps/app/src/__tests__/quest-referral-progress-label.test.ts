import { describe, expect, it } from "vitest";

import { mapBackendQuestTasks } from "@mobile/quest/questTaskMapper";

const payload = (current: number, target: number | null) => [
  {
    quest_id: "quest-1",
    reward_model: "task_v2",
    config_revision: 1,
    window: {
      start_at: "2026-07-01T00:00:00.000Z",
      end_at: "2026-07-31T00:00:00.000Z",
      timezone: "Asia/Bangkok",
    },
    tasks: [
      {
        task_key: "task-referral",
        task_type: "friend_referral",
        points: 10,
        wording_en: "Invite a friend",
        wording_th: "ชวนเพื่อน",
        progress: {
          state: current > 0 ? "in_progress" : "not_started",
          current,
          target,
          unit: "referral",
          cap_reached: false,
          cap_reason: null,
          completion_count: current,
          completed_at: null,
          award_epoch: 0,
          active_awarded_points: current * 5,
        },
      },
    ],
  },
];

describe("uncapped referral progress label (#2349)", () => {
  it("given no ceiling > names the friends instead of a fraction", () => {
    const [task] = mapBackendQuestTasks(payload(2, null), [], "en");
    expect(task.progressLabel).toBe("2 friends invited");
  });

  it("given one friend > uses the singular", () => {
    const [task] = mapBackendQuestTasks(payload(1, null), [], "en");
    expect(task.progressLabel).toBe("1 friend invited");
  });

  it("given no friends yet > still reads as a count", () => {
    const [task] = mapBackendQuestTasks(payload(0, null), [], "en");
    expect(task.progressLabel).toBe("0 friends invited");
  });

  it("given Thai > names the friends in Thai", () => {
    const [task] = mapBackendQuestTasks(payload(2, null), [], "th");
    expect(task.progressLabel).toBe("ชวนเพื่อนแล้ว 2 คน");
  });

  it("given a quest that still carries a ceiling > keeps the fraction", () => {
    const [task] = mapBackendQuestTasks(payload(2, 5), [], "en");
    expect(task.progressLabel).toBe("2 / 5 referrals");
  });
});
