import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { buildTaskConfigPayload, makeTaskConfigDraft } from "./QuestTable";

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
    // Grepping the file for two identifiers proved nothing: both survive in the
    // payload builder even if the hydration is deleted, and a dropped hydration
    // is exactly how a saved value gets silently written back as null. So run
    // the actual round trip.
    const payload = buildTaskConfigPayload(
      makeTaskConfigDraft({
        audience: { kind: "all", tier_ids: [] },
        reward_caps: { max_awards_per_user: null, max_referrals_per_user: 5 },
      } as never),
    );

    expect(payload.reward_caps.max_referrals_per_user).toBe(5);
  });

  it("writes null only when the quest genuinely had no cap", () => {
    const payload = buildTaskConfigPayload(
      makeTaskConfigDraft({
        audience: { kind: "all", tier_ids: [] },
        reward_caps: {
          max_awards_per_user: null,
          max_referrals_per_user: null,
        },
      } as never),
    );

    expect(payload.reward_caps.max_referrals_per_user).toBeNull();
  });

  it("leaves the other cap working, since the admin can still edit that one", () => {
    const payload = buildTaskConfigPayload(
      makeTaskConfigDraft({
        audience: { kind: "all", tier_ids: [] },
        reward_caps: { max_awards_per_user: 3, max_referrals_per_user: null },
      } as never),
    );

    expect(payload.reward_caps.max_awards_per_user).toBe(3);
  });
});
