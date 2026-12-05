import type { Types } from 'mongoose';
import type {
  QuestCatalogRow,
  QuestTaskOfferCountries,
} from './quest-task-catalog.port';
import type { QuestTaskActivity } from './schemas/quest-task-activity.schema';

export type QuestTaskEventRow = Pick<
  QuestTaskActivity,
  | 'quest_id'
  | 'task_key'
  | 'event_type'
  | 'actor_key'
  | 'actor_kind'
  | 'day_bucket'
  | 'dedupe_key'
  | 'occurred_at'
  | 'task_type'
>;

export abstract class QuestTaskInsightsPort {
  /** A quest in any state, optionally with its task offers' country fields. */
  abstract questById(
    id: Types.ObjectId,
    options: QuestTaskOfferCountries,
  ): Promise<QuestCatalogRow | null>;

  /**
   * Count an event in its dedupe bucket, retaining the first event's identity
   * and the latest occurrence time. A duplicate-key refusal is a named result.
   * Other store errors reject.
   */
  abstract recordEvent(
    row: QuestTaskEventRow,
  ): Promise<'counted' | 'duplicate'>;
}
