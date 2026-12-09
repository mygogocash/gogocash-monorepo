import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { Point } from 'src/point/schemas/point.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import {
  marketScopeFilter,
  mergeMarketScope,
  type AdminCountrySet,
} from '../scope/admin-geo-scope';
import { BANGKOK_TIMEZONE } from './dashboard-range';
import {
  DashboardMembersPort,
  type ActiveMemberIds,
  type DashboardGrowthActivity,
  type DashboardTimeWindow,
  type MemberIdText,
  type MemberMix,
  type ShopperMemberIds,
} from './dashboard-members.port';
import type { GrowthTruthWindows } from './growth-truth';
import { PostgresDashboardMembersAdapter } from './dashboard-members.postgres.adapter';

/** A distinct read's ids as text: a store id as its hex, null kept as null. */
function idTexts(ids: unknown[]): MemberIdText[] {
  return ids.map((id) => (id == null ? null : String(id)));
}

/**
 * The MongoDB side of `DashboardMembersPort` (#6402 Part 10): every query
 * below is the one `DashboardService` sent before the move, call for call,
 * with its filter, pipeline and key order unchanged.
 *
 * The count and mix methods return the model's own query unawaited, as the
 * service put it in its list: nothing is sent until the list is awaited, and
 * a model that throws while building a query throws here at once.
 * `growthActivity` keeps the service's own list of the growth reads.
 */
@Injectable()
export class MongoDashboardMembersAdapter extends DashboardMembersPort {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(UserMyCashback.name)
    private readonly myCashbackModel: Model<UserMyCashback>,
    @InjectModel(Deeplink.name)
    private readonly deeplinkModel: Model<Deeplink>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(Point.name) private readonly pointModel: Model<Point>,
    @InjectModel(Withdraw.name)
    private readonly withdrawModel: Model<Withdraw>,
  ) {
    super();
  }

  countMembers(countrySet: AdminCountrySet): Promise<number> {
    const userFilter = marketScopeFilter(countrySet) ?? {};
    return this.userModel.countDocuments(userFilter);
  }

  countMyCashbackAccounts(): Promise<number> {
    return this.myCashbackModel.countDocuments();
  }

  countMembersForInsights(countrySet: AdminCountrySet): Promise<number> {
    return this.userModel.countDocuments(mergeMarketScope({}, countrySet));
  }

  countMyCashbackAccountsForInsights(): Promise<number> {
    return this.myCashbackModel.countDocuments({});
  }

  countMembersJoinedBy(at: Date, countrySet: AdminCountrySet): Promise<number> {
    const priorUserFilter = mergeMarketScope(
      { createdAt: { $lte: at } },
      countrySet,
    );
    return this.userModel.countDocuments(priorUserFilter);
  }

  countMyCashbackAccountsJoinedBy(at: Date): Promise<number> {
    return this.myCashbackModel.countDocuments({
      createdAt: { $lte: at },
    });
  }

  countMembersJoinedIn(
    window: DashboardTimeWindow,
    countrySet: AdminCountrySet,
  ): Promise<number> {
    const periodUserFilter = mergeMarketScope(
      {
        createdAt: { $gte: window.from, $lte: window.to },
      },
      countrySet,
    );
    return this.userModel.countDocuments(periodUserFilter);
  }

  countMyCashbackAccountsJoinedIn(
    window: DashboardTimeWindow,
  ): Promise<number> {
    return this.myCashbackModel.countDocuments({
      createdAt: { $gte: window.from, $lte: window.to },
    });
  }

  countMembersWithNoJoinDate(countrySet: AdminCountrySet): Promise<number> {
    const missingCreatedAtFilter = mergeMarketScope(
      {
        $or: [{ createdAt: { $exists: false } }, { createdAt: null }],
      },
      countrySet,
    );
    return this.userModel.countDocuments(missingCreatedAtFilter);
  }

  countMembersJoinedAfter(
    at: Date,
    countrySet: AdminCountrySet,
  ): Promise<number> {
    return this.userModel.countDocuments(
      mergeMarketScope({ createdAt: { $gt: at } }, countrySet),
    );
  }

  memberMix(
    window: DashboardTimeWindow,
    countrySet: AdminCountrySet,
  ): Promise<MemberMix[]> {
    const userMarket = marketScopeFilter(countrySet);
    return this.userModel.aggregate<MemberMix>([
      ...(userMarket ? [{ $match: userMarket }] : []),
      {
        $project: {
          createdAt: 1,
          provider: 1,
          country: 1,
        },
      },
      {
        $facet: {
          timeSeries: [
            {
              $match: {
                createdAt: {
                  $gte: window.from,
                  $lte: window.to,
                },
              },
            },
            {
              $group: {
                _id: {
                  $dateToString: {
                    format: '%Y-%m-%d',
                    date: '$createdAt',
                    timezone: BANGKOK_TIMEZONE,
                  },
                },
                users: { $sum: 1 },
              },
            },
            { $sort: { _id: 1 } },
          ],
          providers: [
            {
              $group: {
                _id: {
                  $toLower: {
                    $convert: {
                      input: '$provider',
                      to: 'string',
                      onError: '',
                      onNull: '',
                    },
                  },
                },
                users: { $sum: 1 },
              },
            },
            { $sort: { users: -1, _id: 1 } },
            { $limit: 8 },
          ],
          countries: [
            {
              $group: {
                _id: {
                  $convert: {
                    input: '$country',
                    to: 'string',
                    onError: '',
                    onNull: '',
                  },
                },
                users: { $sum: 1 },
              },
            },
            { $sort: { users: -1, _id: 1 } },
            { $limit: 8 },
          ],
        },
      },
    ]);
  }

  countMembersJoinedInPeriodBefore(
    window: DashboardTimeWindow,
    countrySet: AdminCountrySet,
  ): Promise<number> {
    // #3680: members who joined in the period before, for the New members
    // Up/Down line. Same length and market scope as `countMembersJoinedIn`.
    const priorPeriodUserFilter = mergeMarketScope(
      {
        createdAt: { $gte: window.from, $lte: window.to },
      },
      countrySet,
    );
    return this.userModel.countDocuments(priorPeriodUserFilter);
  }

  async growthActivity(
    windows: GrowthTruthWindows,
  ): Promise<DashboardGrowthActivity> {
    const [
      registeredUsers,
      cohortUserIds,
      activeGroups30d,
      shopperGroups30d,
      activeGroups7d,
    ] = await Promise.all([
      // registered_users: the schema's only disable/delete flag is `disabled`.
      this.userModel.countDocuments({ disabled: { $ne: true } }),
      // D30 cohort: users created 30-37 days ago (7-day cohort), by _id.
      this.userModel.distinct('_id', {
        createdAt: { $gte: windows.d30Cohort.from, $lt: windows.d30Cohort.to },
      }),
      this.distinctActiveUserIdGroups(windows.trailing30d),
      this.distinctMonthlyShopperIdGroups(windows.trailing30d),
      this.distinctActiveUserIdGroups(windows.last7d),
    ]);
    return {
      registeredMembers: registeredUsers,
      cohortMemberIds: cohortUserIds.map(String),
      activeMemberIds30d: activeGroups30d,
      shopperMemberIds30d: shopperGroups30d,
      activeMemberIds7d: activeGroups7d,
    };
  }

  /**
   * MAU / retention activity basis: one distinct-user list per consulted
   * collection (deeplinks, conversions, points, withdraws: exactly the
   * `activity_basis.collections` the block reports). Conversions filter on
   * the indexed `datetime_conversion_1`; the other collections are small and
   * already scanned wholesale by the existing insights aggregations.
   */
  private distinctActiveUserIdGroups(
    window: DashboardTimeWindow,
  ): Promise<ActiveMemberIds> {
    const createdInWindow = {
      createdAt: { $gte: window.from, $lte: window.to },
    };
    return Promise.all([
      // Proposed text said `createdAt` only; a click on a previously minted
      // link also counts so MAU is a structural superset of monthly_shoppers.
      // Flagged for founder sign-off in ./growth-truth.ts.
      this.deeplinkModel.distinct('user_id', {
        $or: [
          createdInWindow,
          {
            click_date: { $elemMatch: { $gte: window.from, $lte: window.to } },
          },
        ],
      }),
      // Any attributed conversion is activity, quest payouts included.
      this.conversionModel.distinct('user_id', {
        datetime_conversion: { $gte: window.from, $lte: window.to },
        user_id: { $type: 'objectId' },
      }),
      this.pointModel.distinct('user_id', createdInWindow),
      this.withdrawModel.distinct('user_id', createdInWindow),
    ]).then((groups) => groups.map(idTexts) as ActiveMemberIds);
  }

  /**
   * monthly_shoppers basis: a deeplink click OR an attributed conversion in
   * the window (the growth plan's own definition). Conversions use the
   * dashboard's commercial scope: a quest synthetic reward is activity for
   * MAU but is not shopping.
   */
  private distinctMonthlyShopperIdGroups(
    window: DashboardTimeWindow,
  ): Promise<ShopperMemberIds> {
    return Promise.all([
      this.deeplinkModel.distinct('user_id', {
        click_date: { $elemMatch: { $gte: window.from, $lte: window.to } },
      }),
      this.conversionModel.distinct('user_id', {
        datetime_conversion: { $gte: window.from, $lte: window.to },
        user_id: { $type: 'objectId' },
        quest_synthetic_reward: { $ne: true },
        offer_name: { $ne: 'reward_conversion_quest' },
      }),
    ]).then((groups) => groups.map(idTexts) as ShopperMemberIds);
  }
}

/** The provider for `DashboardMembersPort`, listed by `AdminModule`. */
export const DASHBOARD_MEMBERS_PORT_PROVIDER: Provider = {
  provide: DashboardMembersPort,
  useFactory: (
    pool?: Pool | null,
    userModel?: Model<User>,
    myCashbackModel?: Model<UserMyCashback>,
    deeplinkModel?: Model<Deeplink>,
    conversionModel?: Model<Conversion>,
    pointModel?: Model<Point>,
    withdrawModel?: Model<Withdraw>,
  ): DashboardMembersPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresDashboardMembersAdapter(pool);
    }
    if (
      !userModel ||
      !myCashbackModel ||
      !deeplinkModel ||
      !conversionModel ||
      !pointModel ||
      !withdrawModel
    ) {
      throw new Error(
        'User, UserMyCashback, Deeplink, Conversion, Point, and Withdraw Mongoose models are required when DATA_STORE is not postgres',
      );
    }
    return new MongoDashboardMembersAdapter(
      userModel,
      myCashbackModel,
      deeplinkModel,
      conversionModel,
      pointModel,
      withdrawModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(UserMyCashback.name), optional: true },
    { token: getModelToken(Deeplink.name), optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(Point.name), optional: true },
    { token: getModelToken(Withdraw.name), optional: true },
  ],
};
