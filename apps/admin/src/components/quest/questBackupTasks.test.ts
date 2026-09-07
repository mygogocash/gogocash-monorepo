import { describe, expect, it } from "vitest";

import {
  adoptBackupTaskDraft,
  adoptTouchedBackupDrafts,
  backupTaskNotice,
  hiddenAfterRemoving,
  makeBackupTaskDrafts,
  ownTaskDrafts,
} from "./questBackupTasks";
import type { TaskDraft } from "./questTaskEditor";
import type { QuestEffectiveTask } from "@/types/quest";

/**
 * Backup rows are brands the customer sees because this quest stores no task
 * of its own for them. They used to live in a separate read-only panel that
 * looked nothing like the editor, and the operator's verdict was "whole
 * unclear": two lists, two shapes, nothing on screen saying how they relate.
 *
 * They are now ONE list. A backup row is a draft like any other, marked with
 * `backup` so the editor can frame it differently and so it is not saved as a
 * task the operator wrote. Touch it and the mark comes off: it becomes theirs.
 */
const brandRow: QuestEffectiveTask = {
  task_key: "legacy:offer:68e360b9d1a55e0e7f455bb9",
  task_kind: "brand_purchase",
  points: 50,
  sort_order: 0,
  wording_en: "Make an order on Lotus's",
  wording_th: "สั่งซื้อที่ Lotus's",
  target: { kind: "purchase", required_purchases: 1 },
  offer: { id: "68e360b9d1a55e0e7f455bb9", name: "Lotus's" },
  source: "legacy_offer_fallback",
  editable_fields: [],
};

const bonusRow: QuestEffectiveTask = {
  task_key: "legacy:points-threshold:300",
  task_kind: "points_threshold_bonus",
  points: 50,
  sort_order: 1,
  wording_en: "Reach 300 quest points",
  wording_th: "สะสมคะแนนเควสต์ให้ครบ 300 คะแนน",
  target: { kind: "quest_points_threshold", threshold_points: 300 },
  source: "legacy_system_rule",
  editable_fields: [],
};

const ownRow: QuestEffectiveTask = {
  ...brandRow,
  task_key: "task_brand_1",
  source: "quest_task",
};

describe("makeBackupTaskDrafts", () => {
  it("given the operator's own task in the catalogue > then it is not repeated as a backup", () => {
    // The catalogue is the merged customer view: it holds stored tasks AND
    // backup rows. Only the second kind belongs here — the first is already
    // in the editor, and drawing it twice was the original confusion.
    expect(makeBackupTaskDrafts([ownRow], 0)).toEqual([]);
  });

  it("given a backup brand > then it reads as a brand task the operator could have written", () => {
    const [draft] = makeBackupTaskDrafts([brandRow], 0);

    expect(draft).toEqual(
      expect.objectContaining({
        task_type: "brand_purchase",
        offer: "68e360b9d1a55e0e7f455bb9",
        points: 50,
        wording_en: "Make an order on Lotus's",
        wording_th: "สั่งซื้อที่ Lotus's",
        enabled: true,
      }),
    );
  });

  it("given a backup brand > then it is marked so the editor can frame it", () => {
    const [draft] = makeBackupTaskDrafts([brandRow], 0);

    expect(draft.backup).toEqual({
      task_key: "legacy:offer:68e360b9d1a55e0e7f455bb9",
      offer: "68e360b9d1a55e0e7f455bb9",
      system_rule: false,
    });
  });

  it("given the points bonus rule > then it is marked as a system rule with no brand", () => {
    // It cannot be removed: the bonus is paid by separate hard-coded code that
    // nothing on this screen reaches, so hiding the row would keep paying it.
    const [draft] = makeBackupTaskDrafts([bonusRow], 0);

    expect(draft.backup?.system_rule).toBe(true);
    expect(draft.backup?.offer).toBeUndefined();
  });

  it("given backup rows after the operator's own tasks > then numbering continues", () => {
    // A duplicate sort_order renders two rows sharing a position.
    const drafts = makeBackupTaskDrafts([brandRow, bonusRow], 3);

    expect(drafts.map((draft) => draft.sort_order)).toEqual([3, 4]);
  });

  it("given two backup rows > then their client ids differ", () => {
    const drafts = makeBackupTaskDrafts([brandRow, bonusRow], 0);

    expect(drafts[0].clientId).not.toEqual(drafts[1].clientId);
  });
});

describe("adoptBackupTaskDraft", () => {
  it("given a backup row the operator edits > then it becomes their own task", () => {
    const [draft] = makeBackupTaskDrafts([brandRow], 0);

    const adopted = adoptBackupTaskDraft(draft);

    expect(adopted.backup).toBeUndefined();
    expect(adopted.offer).toBe("68e360b9d1a55e0e7f455bb9");
    expect(adopted.points).toBe(50);
  });

  it("given a backup row > then the catalogue key is not carried into the save", () => {
    // `legacy:offer:…` is the catalogue's own identifier. Sending it as a
    // task_key would ask the server to store a key it mints itself.
    const [draft] = makeBackupTaskDrafts([brandRow], 0);

    expect(adoptBackupTaskDraft(draft).task_key).toBeUndefined();
  });

  it("given a task the operator already owns > then it is returned untouched", () => {
    const own: TaskDraft = {
      clientId: "own",
      task_key: "task_brand_1",
      task_type: "brand_purchase",
      points: 70,
      enabled: true,
    };

    expect(adoptBackupTaskDraft(own)).toBe(own);
  });
});

describe("ownTaskDrafts", () => {
  it("given a mixed list > then only the operator's own tasks are saved", () => {
    // A backup row is not stored on the quest. Saving one would turn every
    // brand in the shop catalogue into a task the operator never wrote.
    const own: TaskDraft = {
      clientId: "own",
      task_type: "brand_purchase",
      points: 70,
      enabled: true,
    };
    const drafts = [own, ...makeBackupTaskDrafts([brandRow, bonusRow], 1)];

    expect(ownTaskDrafts(drafts)).toEqual([own]);
  });
});

describe("hiddenAfterRemoving", () => {
  it("given a backup brand removed > then its offer joins the hidden list", () => {
    const [draft] = makeBackupTaskDrafts([brandRow], 0);

    expect(hiddenAfterRemoving([], draft)).toEqual([
      "68e360b9d1a55e0e7f455bb9",
    ]);
  });

  it("given the same brand removed twice > then the list does not grow", () => {
    const [draft] = makeBackupTaskDrafts([brandRow], 0);

    expect(hiddenAfterRemoving(["68e360b9d1a55e0e7f455bb9"], draft)).toEqual([
      "68e360b9d1a55e0e7f455bb9",
    ]);
  });

  it("given the system bonus rule > then nothing is hidden", () => {
    const [draft] = makeBackupTaskDrafts([bonusRow], 0);

    expect(hiddenAfterRemoving([], draft)).toEqual([]);
  });

  it("given a task the operator owns > then nothing is hidden", () => {
    // Removing one of their own tasks is a plain list edit, not a suppression.
    expect(
      hiddenAfterRemoving([], {
        clientId: "own",
        task_type: "brand_purchase",
        points: 70,
        enabled: true,
        offer: "68e360b9d1a55e0e7f455bb9",
      }),
    ).toEqual([]);
  });
});

describe("adoptTouchedBackupDrafts", () => {
  const [backup] = makeBackupTaskDrafts([brandRow], 0);

  it("given a backup row whose points the operator changed > then it becomes theirs", () => {
    const after = adoptTouchedBackupDrafts(
      [backup],
      [{ ...backup, points: 80 }],
    );

    expect(after[0].backup).toBeUndefined();
    expect(after[0].points).toBe(80);
  });

  it("given the backup set reloading unchanged > then nothing is adopted", () => {
    expect(adoptTouchedBackupDrafts([backup], [backup])[0].backup).toBeTruthy();
  });

  it("given the backup set loading for the first time > then nothing is adopted", () => {
    // No previous row to compare against is a load, not an edit.
    expect(adoptTouchedBackupDrafts([], [backup])[0].backup).toBeTruthy();
  });

  it("given rows renumbered by a drag or a reload > then nothing is adopted", () => {
    // sort_order moves for reasons that are not the operator claiming a task.
    const after = adoptTouchedBackupDrafts(
      [backup],
      [{ ...backup, sort_order: 7 }],
    );

    expect(after[0].backup).toBeTruthy();
  });

  it("given the operator's own tasks > then they pass through untouched", () => {
    const own: TaskDraft = {
      clientId: "own",
      task_type: "brand_purchase",
      points: 70,
      enabled: true,
    };

    expect(adoptTouchedBackupDrafts([own], [{ ...own, points: 90 }])).toEqual([
      { ...own, points: 90 },
    ]);
  });
});

describe("backupTaskNotice", () => {
  it("given a backup brand > then it says both ways out: edit it or remove it", () => {
    const [draft] = makeBackupTaskDrafts([brandRow], 0);

    const notice = backupTaskNotice(draft, "Lotus's");

    expect(notice).toMatch(/Lotus's/);
    expect(notice).toMatch(/own task/i);
    expect(notice).toMatch(/remove/i);
  });

  it("given a brand whose name has not loaded > then it still reads as a sentence", () => {
    const [draft] = makeBackupTaskDrafts([brandRow], 0);

    expect(backupTaskNotice(draft, "   ")).not.toMatch(/undefined|\s{2,}/);
  });

  it("given the points bonus rule > then it says it cannot be removed and names no brand", () => {
    const [draft] = makeBackupTaskDrafts([bonusRow], 0);

    const notice = backupTaskNotice(draft);

    expect(notice).toMatch(/cannot be removed/i);
    expect(notice).not.toMatch(/Edit anything here/i);
  });
});
