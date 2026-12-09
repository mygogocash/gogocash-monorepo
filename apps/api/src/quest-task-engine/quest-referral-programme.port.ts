import type { Types } from 'mongoose';

/**
 * The referral programme row as stored: `_id` and every other field exactly
 * as the store holds it. Nothing is cast and no schema default is filled in,
 * so a window stored as text is still text here and the callers' fallback
 * chain (`resolveInviterRewardSettings`, `readStoredDate`) judges it.
 */
export type QuestReferralProgrammeRow = Record<string, unknown> & {
  _id: Types.ObjectId;
};

/**
 * #6403 Part 9d: the programme read behind the four provider factories of
 * `QuestTaskEngineModule` (the friend-joined message hold, the purchase
 * window, the bonus switch and the V2 start line). Read only; nothing here
 * writes.
 */
export abstract class QuestReferralProgrammePort {
  /**
   * The row the store's unsorted read returns first (no filter, no
   * projection, no sort, no explicit session), with every field as stored,
   * or null when the collection holds none. Each call reads the store again:
   * nothing is cached. A store failure rejects with the store's own error,
   * never an empty answer.
   */
  abstract readProgramme(): Promise<QuestReferralProgrammeRow | null>;
}
