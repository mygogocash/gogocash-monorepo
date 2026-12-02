/**
 * The inbox AI's store (stage 3): the drafts it wrote for staff, and its
 * spend per Bangkok month for the monthly cap. Written behind the
 * data-access layer from the start, so it moves to Neon with nothing to
 * re-plumb: `MongoSupportAiStoreAdapter` and `PostgresSupportAiStoreAdapter`
 * run the same contract (`support-ai-store.port.contract.ts`).
 *
 * Spend is kept in integer micro-dollars (1 USD = 1,000,000), never a float.
 */

export type SupportAiDraftDecision =
  'reply' | 'clarify' | 'handoff' | 'no_reply';

/** A draft (or a handoff) for one customer message, as the engine wrote it. */
export type NewSupportAiDraft = {
  thread_id: string;
  /** The customer message the draft answers. One draft per message. */
  message_id: string;
  kind: 'draft' | 'handoff';
  /** The model's decision; null when the engine handed over itself. */
  decision: SupportAiDraftDecision | null;
  bubbles: string[];
  sticker: boolean;
  /** Why it went to a person: the engine's reason or the model's. */
  handoff_reason: string | null;
  handoff_priority: 'normal' | 'high' | null;
  summary_for_staff: string | null;
  recheck: string[];
  confidence: 'high' | 'medium' | 'low' | null;
  lookups_used: string[];
  cost_micros: number;
  created_at: Date;
  /** After this instant the draft is deleted (customer text inside). */
  expire_at: Date;
};

export type StoredSupportAiDraft = NewSupportAiDraft;

export abstract class SupportAiStorePort {
  /**
   * Stores the draft. A second draft for the same thread and message is
   * refused and answers `'duplicate'`; the first one stays as it is.
   */
  abstract recordDraft(
    draft: NewSupportAiDraft,
  ): Promise<'stored' | 'duplicate'>;

  /**
   * The thread's newest draft by `created_at` (on a tie, the one stored
   * last), not yet expired at `now`, or null.
   */
  abstract latestDraft(
    threadId: string,
    now: Date,
  ): Promise<StoredSupportAiDraft | null>;

  /** Deletes drafts whose `expire_at` is at or before `now`; the count. */
  abstract deleteExpiredDrafts(now: Date): Promise<number>;

  /** Micro-dollars spent in this Bangkok month (`YYYY-MM`); 0 if none. */
  abstract monthSpendMicros(month: string): Promise<number>;

  /** Adds to the month's spend in one atomic write, creating the month. */
  abstract addSpendMicros(month: string, micros: number): Promise<void>;
}
