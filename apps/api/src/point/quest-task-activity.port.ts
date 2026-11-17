/**
 * One task key and event type of a quest's task activity, summed over every
 * actor that had it (#6403 Part 2a). The shape is the one the insights read
 * used before the move.
 */
export type QuestTaskEngagementRow = {
  _id: { task_key: string; event_type: 'view' | 'click' };
  /**
   * The task type the activity rows carry: null when none of them has one.
   * When the rows of one task key disagree, which value comes back is not
   * promised.
   */
  task_type?: string | null;
  /** The occurrences of every row, summed. */
  totalOccurrences: number;
  /** The actors: one per actor key and actor kind. */
  people: number;
  /** The actors whose kind is `user`. */
  peopleAuthed: number;
};

/** Bounds on a row's `occurred_at`. Each end is included; null is open. */
export type QuestTaskEngagementRange = {
  from: Date | null;
  to: Date | null;
};

/**
 * The quest task activity store, as the admin insights read it (#6403 Part
 * 2a). The MongoDB adapter sends the aggregation the service sent before the
 * move; a Postgres adapter answers with a grouped count.
 */
export abstract class QuestTaskActivityPort {
  /**
   * The engagement of one quest's tasks: one row per task key and event
   * type, in no promised order. Only rows of the quest `questId` (a 24
   * character hex id) count, and only those whose `occurred_at` lies in
   * `range`.
   *
   * A store failure rejects; it never answers an empty list.
   */
  abstract engagementByTask(
    questId: string,
    range: QuestTaskEngagementRange,
  ): Promise<QuestTaskEngagementRow[]>;
}
