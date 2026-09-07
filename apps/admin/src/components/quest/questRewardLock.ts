import type { QuestStatus } from "@/lib/questStatus";
import type { QuestReward } from "@/types/quest";

/**
 * Prize ranks the operator may no longer change or remove.
 *
 * Once a quest has started, a prize that is ALREADY SAVED is fixed: entrants
 * are competing for the amounts on their screen, and a prize table that can
 * still move is a promise that can still be broken. Adding a rank stays
 * allowed — it takes nothing from anyone already competing.
 *
 * This mirrors `savedRewardLockViolation` on the server, which is the actual
 * authority. Keeping the screen in step matters because the alternative is an
 * operator typing a new amount into a box that looks editable and meeting the
 * refusal only when they save.
 *
 * A rank absent from `saved` is a row added in this session, so it has no
 * entrant behind it and stays editable until it is saved.
 */
export function lockedRewardRanks(
  saved: readonly Partial<QuestReward>[] | null | undefined,
  status: QuestStatus,
): Set<number> {
  if (status === "scheduled") return new Set();
  const locked = new Set<number>();
  for (const reward of saved ?? []) {
    const rank = Number(reward?.rank);
    if (Number.isFinite(rank) && rank > 0) locked.add(rank);
  }
  return locked;
}
