import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, QueryFilter, Types } from 'mongoose';

import { Offer } from 'src/offer/schemas/offer.schema';

import {
  QuestRevisionPort,
  type QuestRevisionOfferIdentityRow,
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
 * `QuestRevisionPort` on MongoDB (#6403 Part 13b-1): each method sends the
 * query `QuestRevisionPreflightService.evaluate` sent before the move, with
 * the same filter keys in the same order, the same projection and a lean
 * read. An `exists` read answers whether it found a row.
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
}

export const QUEST_REVISION_PORT_PROVIDER: Provider = {
  provide: QuestRevisionPort,
  useClass: MongoQuestRevisionAdapter,
};
