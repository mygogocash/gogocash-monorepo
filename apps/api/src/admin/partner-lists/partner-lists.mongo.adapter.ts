import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { PartnerFeedBaseline } from 'src/affiliate/schemas/partner-feed-baseline.schema';
import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  PartnerListsPort,
  type PartnerFeedBaselineRow,
  type PartnerListAcceptance,
} from './partner-lists.port';

/**
 * `PartnerListsPort` on MongoDB (#6402 Part 31): the `partner_feed_baselines`
 * collection. Each method sends the call `PartnerListsService` sent before
 * the move, call for call:
 * - the status read is `find({ _id: { $in } })`, lean, run by `.exec()`;
 * - the one-partner read is `findOne({ _id }, null, options)`, lean, run by
 *   `.exec()`, its options `{ session }` with a token and `undefined`
 *   without one;
 * - the accept is `updateOne(filter, { $set }, { session })`, run by
 *   `.exec()`: the filter is the partner, the previewed refusal (its time,
 *   its count and `'short_list'`) and a last good time that is null, missing
 *   or before the refusal; the `$set` keys are the service's, in its order,
 *   with the admin's id cut to 128 characters and the label to 320. Mongoose
 *   adds the schema's `updatedAt`, as it did.
 *
 * Rows leave as stored: the schema keeps no id but the partner's own name, so
 * a lean row is a plain row already. No call is caught: a store error reaches
 * the service as the model threw it.
 */
@Injectable()
export class MongoPartnerListsAdapter extends PartnerListsPort {
  constructor(
    @InjectModel(PartnerFeedBaseline.name)
    private readonly baselines: Model<PartnerFeedBaseline>,
  ) {
    super();
  }

  async listBaselines(
    sources: readonly string[],
  ): Promise<PartnerFeedBaselineRow[]> {
    return (await this.baselines
      .find({ _id: { $in: [...sources] } })
      .lean<PartnerFeedBaselineRow[]>()
      .exec()) as PartnerFeedBaselineRow[];
  }

  async readBaseline(
    source: string,
    tx: TransactionToken | null,
  ): Promise<PartnerFeedBaselineRow | null> {
    const session = tx ? mongoSessionOf(tx) : undefined;
    return (await this.baselines
      .findOne({ _id: source }, null, session ? { session } : undefined)
      .lean<PartnerFeedBaselineRow | null>()
      .exec()) as PartnerFeedBaselineRow | null;
  }

  async acceptRefusedList(
    source: string,
    acceptance: PartnerListAcceptance,
    tx: TransactionToken,
  ): Promise<'accepted' | 'stale'> {
    const session = mongoSessionOf(tx);
    const written = await this.baselines
      .updateOne(
        {
          _id: source,
          last_refused_at: acceptance.refusedAt,
          last_refused_count: acceptance.refusedCount,
          last_refused_why: 'short_list',
          $or: [
            { last_good_at: null },
            { last_good_at: { $lt: acceptance.refusedAt } },
          ],
        },
        {
          $set: {
            last_good_count: acceptance.refusedCount,
            // The accepted list's own read time, so the guard's history stays
            // true: this is the list that was read then.
            last_good_at: acceptance.refusedAt,
            accepted_count: acceptance.refusedCount,
            accepted_previous_count: acceptance.previousCount,
            accepted_refused_at: acceptance.refusedAt,
            accepted_at: acceptance.acceptedAt,
            accepted_by_id: acceptance.acceptedById.slice(0, 128),
            accepted_by_label: acceptance.acceptedByLabel.slice(0, 320),
            accepted_reason: acceptance.reason,
          },
        },
        { session },
      )
      .exec();
    return written.matchedCount === 1 ? 'accepted' : 'stale';
  }
}

export const PARTNER_LISTS_PORT_PROVIDER: Provider = {
  provide: PartnerListsPort,
  useClass: MongoPartnerListsAdapter,
};
