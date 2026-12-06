import type { Types } from 'mongoose';
import type { QuestType } from './quest-type';

/** An active, approved offer's identity, as stored. */
export type QuestRevisionOfferIdentityRow = {
  _id?: unknown;
  offer_id?: unknown;
  merchant_id?: unknown;
};

/** The campaign window a revision would occupy. */
export type QuestRevisionWindow = { start: Date; end: Date };

/**
 * The quest and offer reads of the quest revision workflow (#6403 Part 13b).
 * Part 13b-1 holds the three reads of the publish preflight; the revision
 * service's own calls join in Part 13b-2.
 *
 * `sourceAtRevisions` and `publishedQuestOverlapping` build their query when
 * called and send it only when first awaited, as the raw queries they replace
 * did inside the preflight's `Promise.all`; `activeApprovedOfferIdentities`
 * sends as soon as it is called, as the `async` helper it replaces did. Each
 * read rejects with the store's error.
 */
export abstract class QuestRevisionPort {
  /**
   * Whether the quest with this id is not a draft and still holds both
   * expected revisions. An expected revision of 0 also matches a quest with
   * no such field.
   */
  abstract sourceAtRevisions(
    sourceId: Types.ObjectId,
    campaignRevision: number,
    configRevision: number,
  ): Promise<boolean>;

  /**
   * Whether a quest that is not a draft, of the kind that may block a quest
   * of `questType`, has a window touching `window` (either bound included). A
   * quest with no publication status counts; `excludeId`, when given, is
   * never matched. A sponsor quest blocks nothing: the answer is false and
   * nothing is sent.
   */
  abstract publishedQuestOverlapping(
    questType: QuestType,
    window: QuestRevisionWindow,
    excludeId?: Types.ObjectId | null,
  ): Promise<boolean>;

  /**
   * The offers among `ids` that are not disabled and neither pending review
   * nor rejected, as lean rows holding only `_id`, `offer_id` and
   * `merchant_id`, in the store's order. An empty list is still sent.
   */
  abstract activeApprovedOfferIdentities(
    ids: Types.ObjectId[],
  ): Promise<QuestRevisionOfferIdentityRow[]>;
}
