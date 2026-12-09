import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, QueryFilter, Types } from 'mongoose';

import { mongoEq } from 'src/common/mongo-query';
import { Offer } from 'src/offer/schemas/offer.schema';

import {
  QuestRevisionPort,
  type QuestRevisionDraftInsert,
  type QuestRevisionOfferIdentityRow,
  type QuestRevisionOwners,
  type QuestRevisionPublication,
  type QuestRevisionPublishExpectation,
  type QuestRevisionQuestRow,
  type QuestRevisionWindow,
} from './quest-revision.port';
import { questWindowOverlapScope, type QuestType } from './quest-type';
import { Quest } from './schemas/quest.schema';

const ACTIVE_APPROVED_OFFER_FILTER = {
  disabled: { $ne: true },
  status: { $nin: ['pending_review', 'rejected'] },
} as const;

function revisionValueClause(
  field: string,
  expected: number,
): Record<string, unknown> {
  return expected === 0
    ? { $or: [{ [field]: 0 }, { [field]: { $exists: false } }] }
    : { [field]: expected };
}

/**
 * The duplicate-key test `QuestRevisionService` made before the move: code
 * 11000 only, so any other refusal still reaches the caller as it is.
 */
function isDuplicateKeyCode(error: unknown): boolean {
  return (error as { code?: number } | null)?.code === 11000;
}

/**
 * A read built now and sent when it is first awaited, as the raw query it
 * stands for was in the preflight's `Promise.all` list, whose answer is
 * mapped once it arrives: sent once, however often it is awaited. The form
 * of `mappedWhenAwaited` in `policy/policy-aggregate.mongo.adapter.ts`. A
 * thenable is sent through its own `then` at once, never through
 * `Promise.resolve`, whose extra turn lets the offer read go out first (the
 * wire-order probe); any other answer is mapped as it is, as `Promise.all`
 * took it before the move.
 */
function mappedWhenAwaited<T, R>(
  read: PromiseLike<T>,
  map: (row: T) => R,
): Promise<R> {
  let mapped: Promise<R> | undefined;
  const answer = () =>
    (mapped ??= Promise.resolve(
      typeof (read as { then?: unknown } | null | undefined)?.then ===
        'function'
        ? read.then(map)
        : map(read as T),
    ));
  return {
    then: (onFulfilled, onRejected) => answer().then(onFulfilled, onRejected),
    catch: (onRejected) => answer().catch(onRejected),
    finally: (onFinally) => answer().finally(onFinally),
    [Symbol.toStringTag]: 'Promise',
  } as Promise<R>;
}

/**
 * `QuestRevisionPort` on MongoDB (#6403 Part 13b): each method sends the
 * query `QuestRevisionPreflightService.evaluate` (Part 13b-1) or
 * `QuestRevisionService` (Part 13b-2) sent before the move, with the same
 * filter keys in the same order, the same update, options and projection,
 * and a lean read. An `exists` read answers whether it found a row.
 */
@Injectable()
export class MongoQuestRevisionAdapter extends QuestRevisionPort {
  constructor(
    @InjectModel(Quest.name) private readonly questModel: Model<Quest>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
  ) {
    super();
  }

  sourceAtRevisions(
    sourceId: Types.ObjectId,
    campaignRevision: number,
    configRevision: number,
  ): Promise<boolean> {
    return mappedWhenAwaited(
      this.questModel.exists({
        _id: sourceId,
        publication_status: { $ne: 'draft' },
        $and: [
          revisionValueClause('campaign_revision', campaignRevision),
          revisionValueClause('config_revision', configRevision),
        ],
      }),
      Boolean,
    );
  }

  publishedQuestOverlapping(
    questType: QuestType,
    window: QuestRevisionWindow,
    excludeId?: Types.ObjectId | null,
  ): Promise<boolean> {
    const scope = questWindowOverlapScope(questType);
    if (!scope) return Promise.resolve(false);
    return mappedWhenAwaited(
      this.questModel.exists({
        ...scope,
        ...(excludeId ? { _id: { $ne: excludeId } } : {}),
        publication_status: { $ne: 'draft' },
        start_date: { $lte: window.end },
        end_date: { $gte: window.start },
      }),
      Boolean,
    );
  }

  async activeApprovedOfferIdentities(
    ids: Types.ObjectId[],
  ): Promise<QuestRevisionOfferIdentityRow[]> {
    const filter: QueryFilter<Offer> = {
      _id: { $in: ids },
      ...ACTIVE_APPROVED_OFFER_FILTER,
    };
    return (await this.offerModel
      .find(filter)
      .select('_id offer_id merchant_id')
      .lean()) as QuestRevisionOfferIdentityRow[];
  }

  async questById(id: Types.ObjectId): Promise<QuestRevisionQuestRow | null> {
    return (await this.questModel
      .findById(id)
      .lean()) as QuestRevisionQuestRow | null;
  }

  async revisionOwners(
    draftId: Types.ObjectId,
    requestKey: string,
  ): Promise<QuestRevisionOwners> {
    const [idOwner, requestOwner] = await Promise.all([
      this.questModel.findById(draftId).lean(),
      this.questModel.findOne({ revision_request_key: requestKey }).lean(),
    ]);
    return {
      idOwner: idOwner as QuestRevisionQuestRow | null,
      requestOwner: requestOwner as QuestRevisionQuestRow | null,
    };
  }

  async insertRevisionDraft(
    draft: QuestRevisionQuestRow & {
      _id: Types.ObjectId;
      revision_request_key: string;
    },
  ): Promise<QuestRevisionDraftInsert> {
    let row: QuestRevisionQuestRow | null;
    try {
      row = (await this.questModel
        .findOneAndUpdate(
          { _id: draft._id, revision_request_key: draft.revision_request_key },
          { $setOnInsert: draft },
          {
            upsert: true,
            returnDocument: 'after',
            setDefaultsOnInsert: true,
          },
        )
        .lean()) as QuestRevisionQuestRow | null;
    } catch (error) {
      if (isDuplicateKeyCode(error)) return { outcome: 'duplicate' };
      throw error;
    }
    return row ? { outcome: 'upserted', row } : { outcome: 'stale' };
  }

  async publishDraft(
    questId: Types.ObjectId,
    expected: QuestRevisionPublishExpectation,
    publication: QuestRevisionPublication,
  ): Promise<QuestRevisionQuestRow | 'stale' | 'duplicate'> {
    let row: QuestRevisionQuestRow | null;
    try {
      row = (await this.questModel
        .findOneAndUpdate(
          {
            _id: mongoEq(questId),
            publication_status: 'draft',
            campaign_revision: mongoEq(expected.campaignRevision),
            config_revision: mongoEq(expected.configRevision),
            revision_source_campaign_revision: mongoEq(
              expected.sourceCampaignRevision,
            ),
            revision_source_config_revision: mongoEq(
              expected.sourceConfigRevision,
            ),
            start_date: { $gt: expected.startsAfter },
          },
          {
            $set: {
              publication_status: 'published',
              published_at: publication.publishedAt,
              published_by: publication.publishedBy,
              publish_request_key: publication.requestKey,
              publish_payload_hash: publication.payloadHash,
              status: 'scheduled',
            },
          },
          { returnDocument: 'after' },
        )
        .lean()) as QuestRevisionQuestRow | null;
    } catch (error) {
      if (isDuplicateKeyCode(error)) return 'duplicate';
      throw error;
    }
    return row ?? 'stale';
  }

  async latestRevisionOf(
    sourceId: Types.ObjectId,
  ): Promise<{ _id?: unknown; revision_number?: unknown } | null> {
    return (await this.questModel
      .findOne({ revision_of: sourceId })
      .sort({ revision_number: -1, _id: -1 })
      .select('revision_number')
      .lean()) as { _id?: unknown; revision_number?: unknown } | null;
  }
}

export const QUEST_REVISION_PORT_PROVIDER: Provider = {
  provide: QuestRevisionPort,
  useClass: MongoQuestRevisionAdapter,
};
