import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const questTableSource = readFileSync(resolve(here, "QuestTable.tsx"), "utf8");
const engineSource = readFileSync(
  resolve(
    here,
    "..",
    "..",
    "..",
    "..",
    "api",
    "src",
    "quest-task-engine",
    "quest-task-progress.service.ts",
  ),
  "utf8",
);

/**
 * Referral points carry no ceiling any more — the engine returns before it ever
 * reads `max_referrals_per_user`, because a quest prize is a fixed amount
 * awarded by rank, so extra referral points move someone up the board rather
 * than minting money. The input stayed behind, which is worse than useless: an
 * admin types a number into it, believes a cap is in force, and none is.
 *
 * The stored value is left alone. Removing the control is a UI change; clearing
 * data an admin once saved is not, and nothing here should silently do it.
 */

describe("quest task config — the dead referral cap", () => {
  it("the engine really does ignore the cap (the reason to remove the input)", () => {
    expect(engineSource).toMatch(
      /if \(task\.task_type === 'friend_referral'\) return null;/,
    );
  });

  it("offers no Max referrals per user field", () => {
    expect(questTableSource).not.toContain("Max referrals per user");
    expect(questTableSource).not.toContain("quest-task-max-referrals");
  });

  it("keeps the Max awards per user field, which still applies elsewhere", () => {
    expect(questTableSource).toContain("Max awards per user");
  });

  it("says out loud that Max awards per user skips referral tasks", () => {
    // It stopped applying to referral awards at the same time, silently.
    expect(questTableSource).toMatch(/does not apply to (friend )?referral/i);
  });

  it("still round-trips a saved cap rather than clearing it", () => {
    // Hydrated from the quest and written back untouched, so an existing value
    // survives an edit made through this form.
    expect(questTableSource).toContain("max_referrals_per_user");
    expect(questTableSource).toContain("maxReferralsPerUser");
  });
});
