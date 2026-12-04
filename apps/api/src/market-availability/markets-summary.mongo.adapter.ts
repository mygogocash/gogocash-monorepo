import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, PipelineStage } from 'mongoose';

import {
  type AdminCountrySet,
  mergeMarketScope,
} from '../admin/scope/admin-geo-scope';
import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from '../admin/summary/admin-v2-summary';
import { mongoFilter } from '../common/mongo-query';
import { User, type UserDocument } from '../user/schemas/user.schema';
import {
  Withdraw,
  type WithdrawDocument,
} from '../withdraw/schemas/withdraw.schema';
import { type MarketCount, MarketsSummaryPort } from './markets-summary.port';

type StoredMarketCount = { _id?: unknown; count?: unknown };

/** One count per stored `market`, restricted to the admin's markets. */
function marketCountPipeline(
  filter: Record<string, any>,
  countrySet: AdminCountrySet,
): PipelineStage[] {
  return [
    { $match: mongoFilter(mergeMarketScope(filter, countrySet)) },
    { $group: { _id: '$market', count: { $sum: 1 } } },
  ];
}

/** The `$group` output, as the port names it. */
function marketCounts(groups: StoredMarketCount[]): MarketCount[] {
  return groups.map((group) => ({ market: group._id, count: group.count }));
}

/**
 * `MarketsSummaryPort` on MongoDB (#6396 Part 9): read-only counts over
 * `users` and `withdraws`, which the user and withdraw modules own. Each
 * method sends the aggregate `MarketsSummaryService` sent before the move:
 * `aggregate([{ $match }, { $group: { _id: '$market', count: { $sum: 1 } }
 * }], { maxTimeMS: ADMIN_V2_SUMMARY_MAX_TIME_MS })`, then `exec()`, where
 * `$match` is the count's filter merged with `mergeMarketScope`:
 * - members: `{ disabled: { $ne: true } }`;
 * - sign-ups: `{ createdAt: { $gte: since, $lte: until } }`;
 * - withdrawals in review: `{ status: 'pending', parent_withdraw_id: null }`.
 * Each starts when the method is called, as the service's did.
 */
@Injectable()
export class MongoMarketsSummaryAdapter extends MarketsSummaryPort {
  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(Withdraw.name)
    private readonly withdrawModel: Model<WithdrawDocument>,
  ) {
    super();
  }

  async countMembersByMarket(
    countrySet: AdminCountrySet,
  ): Promise<MarketCount[]> {
    const membersFilter = { disabled: { $ne: true } };
    return marketCounts(
      await this.userModel
        .aggregate<StoredMarketCount>(
          marketCountPipeline(membersFilter, countrySet),
          { maxTimeMS: ADMIN_V2_SUMMARY_MAX_TIME_MS },
        )
        .exec(),
    );
  }

  async countSignupsByMarket(
    since: Date,
    until: Date,
    countrySet: AdminCountrySet,
  ): Promise<MarketCount[]> {
    const signupsFilter = { createdAt: { $gte: since, $lte: until } };
    return marketCounts(
      await this.userModel
        .aggregate<StoredMarketCount>(
          marketCountPipeline(signupsFilter, countrySet),
          { maxTimeMS: ADMIN_V2_SUMMARY_MAX_TIME_MS },
        )
        .exec(),
    );
  }

  async countWithdrawalsInReviewByMarket(
    countrySet: AdminCountrySet,
  ): Promise<MarketCount[]> {
    const inReviewFilter = { status: 'pending', parent_withdraw_id: null };
    return marketCounts(
      await this.withdrawModel
        .aggregate<StoredMarketCount>(
          marketCountPipeline(inReviewFilter, countrySet),
          { maxTimeMS: ADMIN_V2_SUMMARY_MAX_TIME_MS },
        )
        .exec(),
    );
  }
}

/** The markets-summary port, on MongoDB, for a module's providers. */
export const MARKETS_SUMMARY_PORT_PROVIDER: Provider = {
  provide: MarketsSummaryPort,
  useClass: MongoMarketsSummaryAdapter,
};
