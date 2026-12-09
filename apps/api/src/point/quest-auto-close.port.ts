import type { AutoCloseQuestCandidate } from './quest-auto-close';

/** A quest the auto-close sweep may close, with only the fields it reads. */
export type QuestAutoCloseCandidateRow = AutoCloseQuestCandidate & {
  _id: unknown;
};

export abstract class QuestAutoClosePort {
  /**
   * Every quest whose stored status is not `close`, including a quest with no
   * status or a null one. Each row is a lean row holding only `_id`, `status`,
   * `start_date`, `end_date` and `campaign_revision`, as stored: an absent
   * field stays absent and a stored value keeps its type. The order is the
   * store's (no sort). A store error rejects.
   */
  abstract questsNotClosed(): Promise<QuestAutoCloseCandidateRow[]>;
}
