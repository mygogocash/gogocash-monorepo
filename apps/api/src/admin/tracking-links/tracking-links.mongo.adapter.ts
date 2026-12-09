import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';
import type { Pool } from 'pg';

import { mongoFilter } from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { plainRows } from 'src/offer/offer-plain-rows';
import { Offer } from 'src/offer/schemas/offer.schema';

import {
  TrackingLinksPort,
  type TrackingLinkCriteria,
  type TrackingLinkOfferNameRow,
  type TrackingLinkRow,
} from './tracking-links.port';
import { PostgresTrackingLinksAdapter } from './tracking-links.postgres.adapter';

/**
 * The filter `TrackingLinksService` built before the move, from the
 * criteria: `{ $and: [...] }` of the member, the search (`$or` of the
 * source, the member id and the email search's members, in that order) and
 * the scope's members, each part only when set; `{}` when none is. Every id
 * is cast to an ObjectId, as the service cast it.
 */
function linkFilter(criteria: TrackingLinkCriteria): Record<string, unknown> {
  const and: Record<string, unknown>[] = [];
  if (criteria.memberId !== null) {
    and.push({ user_id: new Types.ObjectId(criteria.memberId) });
  }
  if (criteria.search !== null) {
    const { search } = criteria;
    const or: Record<string, unknown>[] = [{ source: search.source }];
    if (search.memberId !== null) {
      or.push({ user_id: new Types.ObjectId(search.memberId) });
    }
    const byEmail = search.emailMemberIds.map((id) => new Types.ObjectId(id));
    if (byEmail.length) or.push({ user_id: { $in: byEmail } });
    and.push({ $or: or });
  }
  if (criteria.scopeMemberIds !== null) {
    and.push({
      user_id: {
        $in: criteria.scopeMemberIds.map((id) => new Types.ObjectId(id)),
      },
    });
  }
  return and.length ? { $and: and } : {};
}

/**
 * `TrackingLinksPort` on MongoDB (#6402 Part 31): the `deeplinks` and
 * `offers` collections. Each method sends the call `TrackingLinksService`
 * sent before the move, call for call:
 * - the page is `find(filter)` with `populate('user_id', 'email')`,
 *   `sort({ updatedAt: -1 })`, `skip((page - 1) * limit)` and
 *   `limit(limit)`, lean, run by `.exec()`; the populate reads the members
 *   through the User model the module registers;
 * - the count is `countDocuments(filter)`, run by `.exec()`;
 * - the offer names are `find({ offer_id: { $in } })` with
 *   `select('offer_id offer_name')`, lean, run by `.exec()`.
 *
 * Each method starts its call before its first `await`, so the page and the
 * count the service starts together reach the driver in the order it starts
 * them. Rows leave as plain rows, each ObjectId (a populated member's
 * included) as its text (`offer-plain-rows.ts`). No call is caught: a store
 * error reaches the service as the model threw it.
 */
@Injectable()
export class MongoTrackingLinksAdapter extends TrackingLinksPort {
  constructor(
    @InjectModel(Deeplink.name)
    private readonly deeplinkModel: Model<Deeplink>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
  ) {
    super();
  }

  async listLinks(
    criteria: TrackingLinkCriteria,
    page: number,
    limit: number,
  ): Promise<TrackingLinkRow[]> {
    const rows = (await this.deeplinkModel
      .find(mongoFilter(linkFilter(criteria)))
      .populate('user_id', 'email')
      .sort({ updatedAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean()
      .exec()) as unknown[];
    return plainRows(rows) as TrackingLinkRow[];
  }

  async countLinks(criteria: TrackingLinkCriteria): Promise<number> {
    return this.deeplinkModel
      .countDocuments(mongoFilter(linkFilter(criteria)))
      .exec();
  }

  async offerNames(
    offerIds: readonly number[],
  ): Promise<TrackingLinkOfferNameRow[]> {
    const offers = (await this.offerModel
      .find(mongoFilter({ offer_id: { $in: [...offerIds] } }))
      .select('offer_id offer_name')
      .lean()
      .exec()) as unknown[];
    return plainRows(offers) as unknown as TrackingLinkOfferNameRow[];
  }
}

export const TRACKING_LINKS_PORT_PROVIDER: Provider = {
  provide: TrackingLinksPort,
  useFactory: (
    pool?: Pool | null,
    deeplinkModel?: Model<Deeplink>,
    offerModel?: Model<Offer>,
  ): TrackingLinksPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresTrackingLinksAdapter(pool);
    }
    if (!deeplinkModel || !offerModel) {
      throw new Error(
        'Deeplink or Offer model is missing for TrackingLinksPort',
      );
    }
    return new MongoTrackingLinksAdapter(deeplinkModel, offerModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Deeplink.name), optional: true },
    { token: getModelToken(Offer.name), optional: true },
  ],
};
