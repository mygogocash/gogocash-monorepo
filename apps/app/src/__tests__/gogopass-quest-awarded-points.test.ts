import { describe, expect, it } from "vitest";

import { mapBackendQuestTasks, type QuestTaskRow } from "@mobile/quest/questTaskMapper";
import { mergeQuestTaskCatalogProgress } from "@mobile/quest/questTaskResource";

/*
 * Slice B4: the Quest-award GoGoPass moment needs the points the server
 * actually has on the ledger for a task (`progress.active_awarded_points`,
 * base award plus any GoGoPass bonus), not the task's advertised points. The
 * mapper keeps it only when it is a non-negative integer, and the catalog
 * merge carries it onto the rendered row.
 */

function progressPayload(activeAwardedPoints: unknown) {
  return [
    {
      quest_id: "quest-1",
      tasks: [
        {
          task_key: "task-spend",
          task_type: "spend_target",
          points: 150,
          wording_en: "Spend THB 1,500",
          wording_th: "ใช้จ่าย 1,500 บาท",
          progress: {
            state: "completed",
            current: 150000,
            target: 150000,
            unit: "thb_minor",
            ...(activeAwardedPoints === undefined
              ? {}
              : { active_awarded_points: activeAwardedPoints }),
          },
        },
      ],
    },
  ];
}

describe("quest task active awarded points", () => {
  it("maps the server's awarded points onto the row", () => {
    const [row] = mapBackendQuestTasks(progressPayload(180));
    expect(row.activeAwardedPoints).toBe(180);
    expect(row.pointsValue).toBe(150);
  });

  it("keeps a zero (award no longer active)", () => {
    expect(mapBackendQuestTasks(progressPayload(0))[0].activeAwardedPoints).toBe(0);
  });

  it.each([undefined, null, -1, 12.5, "180", Number.NaN])(
    "omits %j instead of guessing",
    (value) => {
      const [row] = mapBackendQuestTasks(progressPayload(value));
      expect(row).toBeDefined();
      expect("activeAwardedPoints" in row).toBe(false);
    },
  );

  it("carries the awarded points through the catalog merge", () => {
    const [progress] = mapBackendQuestTasks(progressPayload(180));
    const definition: QuestTaskRow = {
      ...progress,
      activeAwardedPoints: undefined,
      current: 0,
      progressLabel: "",
      state: "not_started",
      stateLabel: "",
    };
    delete (definition as { activeAwardedPoints?: number }).activeAwardedPoints;
    const [merged] = mergeQuestTaskCatalogProgress([definition], [progress]);
    expect(merged.activeAwardedPoints).toBe(180);
    expect(merged.state).toBe("completed");

    const [unmerged] = mergeQuestTaskCatalogProgress([definition], []);
    expect("activeAwardedPoints" in unmerged).toBe(false);
  });
});
