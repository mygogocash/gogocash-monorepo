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

/** A quest as stored, read lean. */
export type QuestRevisionQuestRow = Record<string, any>;

/**
 * The rows that hold a revision draft's id and its request key, each read
 * lean, or null.
 */
export type QuestRevisionOwners = {
  idOwner: QuestRevisionQuestRow | null;
  requestOwner: QuestRevisionQuestRow | null;
};

/**
 * The answer to inserting a revision draft:
 * - `upserted`: the row stored under the draft's id and request key after the
 *   write, either the new draft or the one already there;
 * - `stale`: the store answered no row;
 * - `duplicate`: a unique index refused the insert (the id, the request key,
 *   or the lineage's revision number is taken by another row).
 */
export type QuestRevisionDraftInsert =
  | { outcome: 'upserted'; row: QuestRevisionQuestRow }
  | { outcome: 'stale' }
  | { outcome: 'duplicate' };

/** What a draft must still hold for its publication to go ahead. */
export type QuestRevisionPublishExpectation = {
  campaignRevision: number;
  configRevision: number;
  /** The source revisions the draft was created from, as the draft stores them. */
  sourceCampaignRevision: number;
  sourceConfigRevision: number;
  /** The draft's window must start after this instant. */
  startsAfter: Date;
};

/** The publication a draft receives. */
export type QuestRevisionPublication = {
  publishedAt: Date;
  publishedBy: string;
  requestKey: string;
  payloadHash: string;
};

/**
 * The quest and offer calls of the quest revision workflow (#6403 Part 13b).
 * Part 13b-1 holds the three reads of the publish preflight; Part 13b-2 adds
 * the revision service's own reads and its two writes, the draft insert and
 * the publication.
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

  /** The quest with this id, read lean, or null. */
  abstract questById(id: Types.ObjectId): Promise<QuestRevisionQuestRow | null>;

  /**
   * The quest with `draftId` and the quest holding `requestKey` as its
   * revision request key, each read lean, or null. Both reads are sent
   * together, the id read first.
   */
  abstract revisionOwners(
    draftId: Types.ObjectId,
    requestKey: string,
  ): Promise<QuestRevisionOwners>;

  /**
   * Inserts `draft` unless a quest with its `_id` and its
   * `revision_request_key` is already stored; a stored one is answered as it
   * is. A unique index's refusal answers `duplicate`; any other failure
   * rejects with the store's error.
   */
  abstract insertRevisionDraft(
    draft: QuestRevisionQuestRow & {
      _id: Types.ObjectId;
      revision_request_key: string;
    },
  ): Promise<QuestRevisionDraftInsert>;

  /**
   * Publishes the draft with this id when it is still a draft, holds every
   * revision in `expected` and starts after `expected.startsAfter`. Answers
   * the published row, read lean; `stale` when no draft matched, with
   * nothing written; or `duplicate` when another quest already holds the
   * publication's request key. Any other failure rejects with the store's
   * error.
   */
  abstract publishDraft(
    questId: Types.ObjectId,
    expected: QuestRevisionPublishExpectation,
    publication: QuestRevisionPublication,
  ): Promise<QuestRevisionQuestRow | 'stale' | 'duplicate'>;

  /**
   * The direct revision of `sourceId` with the highest revision number (the
   * highest id among equal numbers), read lean with only its id and
   * `revision_number`, or null.
   */
  abstract latestRevisionOf(
    sourceId: Types.ObjectId,
  ): Promise<{ _id?: unknown; revision_number?: unknown } | null>;
}
