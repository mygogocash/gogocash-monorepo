/**
 * Closing a quest is what makes it visible to the rank-payout cron, which
 * matches on the STORED `status` field (`rewardDistributionDueFilter` in
 * tasks/tasks.service.ts). Nothing ever wrote that field automatically and the
 * admin has no button for it, so July 2026 sat past its end date as `open` and
 * its prizes were never distributed — silently, because every screen shows a
 * status DERIVED from the dates and therefore read "Closed" the whole time.
 *
 * The rule below is deliberately expressed through `deriveQuestStatus`, the
 * same function the admin renders from. One source of truth: the stored field
 * can now only lag the derived one by the cron interval, never disagree with it.
 */
import { deriveQuestStatus } from './quest-status';

export type AutoCloseQuestCandidate = {
  status?: string;
  start_date?: Date | string;
  end_date?: Date | string;
  campaign_revision?: number;
};

/**
 * Kill switch, separate from CRON_ENABLED on purpose — same reasoning as
 * `isStuckReservationAutoClearEnabled`. CRON_ENABLED decides which stack owns
 * scheduled work; this decides whether automatic closing happens at all, which
 * an operator may need to answer in a hurry. Only the literal 'false' disables.
 */
export function isQuestAutoCloseEnabled(
  raw: string | undefined = process.env.QUEST_AUTO_CLOSE_ENABLED,
): boolean {
  return raw !== 'false';
}

export function shouldAutoCloseQuest(
  quest: AutoCloseQuestCandidate,
  now: Date,
): boolean {
  if (quest.status === 'close') return false;

  // Fail closed, defensively. `deriveQuestStatus` already answers 'open' for an
  // unreadable end_date, but this arms a money path: an undated quest must
  // never be treated as expired, and that must not rest on another module's
  // internals staying the way they are today.
  const endTime = new Date(quest.end_date ?? NaN).getTime();
  if (!Number.isFinite(endTime)) return false;

  return (
    deriveQuestStatus(quest.start_date ?? '', quest.end_date ?? '', now) ===
    'close'
  );
}

/**
 * `closeQuest` guards its update on campaign_revision so the two API stacks
 * sharing one database cannot both write. Legacy quests predate the field, and
 * the service's `revisionClause` reads expected 0 as "0 or absent" — so an
 * absent revision MUST resolve to 0 here or the guarded update matches nothing
 * and the quest stays stuck, which is the failure being fixed.
 */
export function questAutoCloseExpectedRevision(
  quest: AutoCloseQuestCandidate,
): number {
  return typeof quest.campaign_revision === 'number'
    ? quest.campaign_revision
    : 0;
}
