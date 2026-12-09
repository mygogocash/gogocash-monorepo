import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel, getModelToken } from '@nestjs/mongoose';
import { Model, Types, type PipelineStage } from 'mongoose';
import type { Pool } from 'pg';

import {
  ADMIN_V2_GOGOPASS_BENEFIT_KEY,
  ADMIN_V2_GOGOPASS_BONUS_ACTION,
  ADMIN_V2_GOGOPASS_ENTITLEMENT_ID,
  ADMIN_V2_GOGOPASS_MEMBER_STATUSES,
  ADMIN_V2_GOGOPASS_WAIVERS_PER_MONTH,
  type AdminV2GoGoPassMemberStatus,
} from '@gogocash/contracts';

import { mongoCaseInsensitiveRegex } from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import type { GoGoPassBenefitEnvironment } from 'src/customer-billing/gogopass-benefits';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Point } from 'src/point/schemas/point.schema';
import { GoGoPassBenefitRedemption } from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';
import { Membership } from '../membership/schemas/membership.schema';
import {
  mergeMarketScope,
  type AdminCountrySet,
} from '../scope/admin-geo-scope';
import { PostgresAdminGoGoPassAdapter } from './admin-gogopass.postgres.adapter';
import {
  AdminGoGoPassPort,
  MEMBER_ID_TEXT,
  type GoGoPassBenefitPeriod,
  type GoGoPassBonusPointRow,
  type GoGoPassMemberRow,
  type GoGoPassMembersPage,
  type GoGoPassMembersPageQuery,
  type GoGoPassMembershipRow,
  type GoGoPassWaiverRow,
} from './admin-gogopass.port';

/** Each read stops after this long instead of scanning on. */
const GOGOPASS_READ_MAX_TIME_MS = 5_000;
/** The waiver slots a benefit month has (`GOGOPASS_WITHDRAW_WAIVERS_PER_MONTH`). */
const WAIVER_SLOTS = Array.from(
  { length: ADMIN_V2_GOGOPASS_WAIVERS_PER_MONTH },
  (_, index) => index + 1,
);

const MEMBER_FIELDS = {
  _id: 0,
  user_id: 1,
  provider_status: 1,
  provider_store: 1,
  start_date: 1,
  end_date: 1,
  original_purchase_at: 1,
  will_renew: 1,
  'user.username': 1,
} as const;

/** A row as MongoDB answers it: the member id is still an ObjectId. */
type Stored<Row extends { user_id: string }> = Omit<Row, 'user_id'> & {
  _id?: unknown;
  user_id: Types.ObjectId;
};

/** The row without its `_id`, the member id as text; every other field as stored. */
function plain<Row extends { user_id: string }>(stored: Stored<Row>): Row {
  const { _id: _ignored, ...fields } = stored;
  return { ...fields, user_id: String(fields.user_id) } as unknown as Row;
}

/**
 * #6402 Part 9b: the MongoDB side of `AdminGoGoPassPort`, and the only file
 * of `admin/gogopass` that injects a model. Every query is the one
 * `AdminGoGoPassService` sent before the move: the same filters and pipelines
 * with their keys in the same order, the same projections, lean reads,
 * `maxTimeMS` and `.exec()`. The join to `users` stays with the aggregation
 * that runs it, here, as the migration rules say.
 *
 * Each method is `async`, so a query that cannot even be built rejects, as it
 * did inside the service's own `async` methods; the service's two
 * `Promise.all` pairs still start their second read when the first fails.
 */
@Injectable()
export class MongoAdminGoGoPassAdapter extends AdminGoGoPassPort {
  constructor(
    @InjectModel(Membership.name)
    private readonly membershipModel: Model<Membership>,
    @InjectModel(GoGoPassBenefitRedemption.name)
    private readonly redemptionModel: Model<GoGoPassBenefitRedemption>,
    @InjectModel(Point.name) private readonly pointModel: Model<Point>,
  ) {
    super();
  }

  async listMembers(
    countrySet: AdminCountrySet,
    environment: GoGoPassBenefitEnvironment,
  ): Promise<GoGoPassMemberRow[]> {
    const rows = (await this.membershipModel
      .aggregate(
        [
          ...this.memberStages(countrySet, environment),
          { $project: MEMBER_FIELDS },
        ],
        { maxTimeMS: GOGOPASS_READ_MAX_TIME_MS },
      )
      .exec()) as Stored<GoGoPassMemberRow>[];
    return rows.map((row) => plain(row));
  }

  async pageMembers({
    countrySet,
    environment,
    status,
    search,
    page,
    limit,
  }: GoGoPassMembersPageQuery): Promise<GoGoPassMembersPage> {
    const stages = this.memberStages(countrySet, environment, status);
    if (search) {
      const matchers: Record<string, unknown>[] = [
        { 'user.username': mongoCaseInsensitiveRegex(search) },
      ];
      if (MEMBER_ID_TEXT.test(search)) {
        matchers.push({ user_id: new Types.ObjectId(search.toLowerCase()) });
      }
      stages.push({ $match: { $or: matchers } });
    }
    stages.push(
      { $sort: { start_date: -1, user_id: 1 } },
      {
        $facet: {
          data: [
            { $skip: (page - 1) * limit },
            { $limit: limit },
            { $project: MEMBER_FIELDS },
          ],
          total: [{ $count: 'count' }],
        },
      },
    );
    const [result] = (await this.membershipModel
      .aggregate(stages, { maxTimeMS: GOGOPASS_READ_MAX_TIME_MS })
      .exec()) as Array<{
      data?: Stored<GoGoPassMemberRow>[];
      total?: { count?: number }[];
    }>;
    return {
      rows: (result?.data ?? []).map((row) => plain(row)),
      total: result?.total?.[0]?.count ?? 0,
    };
  }

  async findMembership(
    userId: string,
    environment: GoGoPassBenefitEnvironment,
  ): Promise<GoGoPassMembershipRow | null> {
    const membership = (await this.membershipModel
      .findOne({
        user_id: new Types.ObjectId(userId),
        ...this.memberSetFilter(environment),
      })
      .select(
        'user_id provider_status provider_store start_date end_date original_purchase_at will_renew',
      )
      .lean()
      .maxTimeMS(GOGOPASS_READ_MAX_TIME_MS)
      .exec()) as Stored<GoGoPassMembershipRow> | null;
    return membership ? plain(membership) : null;
  }

  async waiverRedemptions(
    periods: readonly GoGoPassBenefitPeriod[],
  ): Promise<GoGoPassWaiverRow[]> {
    // Nothing is read when no member has a month.
    if (periods.length === 0) return [];
    const clauses: Record<string, unknown>[] = periods.map((period) => ({
      user_id: new Types.ObjectId(period.user_id),
      benefit_key: ADMIN_V2_GOGOPASS_BENEFIT_KEY,
      period_start: period.period_start,
    }));
    const rows = (await this.redemptionModel
      .find({ $or: clauses, slot: { $in: WAIVER_SLOTS } })
      .select('user_id discount_amount')
      .lean()
      .maxTimeMS(GOGOPASS_READ_MAX_TIME_MS)
      .exec()) as Stored<GoGoPassWaiverRow>[];
    return rows.map((row) => plain(row));
  }

  async bonusPoints(
    userIds: readonly string[],
  ): Promise<GoGoPassBonusPointRow[]> {
    // Nothing is read for no members.
    if (userIds.length === 0) return [];
    const rows = (await this.pointModel
      .find({
        user_id: { $in: userIds.map((id) => new Types.ObjectId(id)) },
        type: { $in: ['add', 'remove'] },
        action: ADMIN_V2_GOGOPASS_BONUS_ACTION,
      })
      .select('user_id type point')
      .lean()
      .maxTimeMS(GOGOPASS_READ_MAX_TIME_MS)
      .exec()) as Stored<GoGoPassBonusPointRow>[];
    return rows.map((row) => plain(row));
  }

  /** The membership filter that defines who is a GoGoPass member here. */
  private memberSetFilter(
    environment: GoGoPassBenefitEnvironment,
  ): Record<string, unknown> {
    return {
      source: 'revenuecat',
      provider_entitlement_id: ADMIN_V2_GOGOPASS_ENTITLEMENT_ID,
      provider_environment: environment,
      provider_status: { $in: [...ADMIN_V2_GOGOPASS_MEMBER_STATUSES] },
    };
  }

  /**
   * The member set joined to its users: erased accounts and members outside
   * the admin's markets drop out at the join (the `$unwind` removes a
   * membership whose user did not match).
   */
  private memberStages(
    countrySet: AdminCountrySet,
    environment: GoGoPassBenefitEnvironment,
    status?: AdminV2GoGoPassMemberStatus,
  ): PipelineStage[] {
    return [
      {
        $match: {
          ...this.memberSetFilter(environment),
          ...(status ? { provider_status: status } : {}),
        },
      },
      {
        $lookup: {
          from: 'users',
          localField: 'user_id',
          foreignField: '_id',
          pipeline: [
            {
              $match: mergeMarketScope({ anonymized_at: null }, countrySet),
            },
            { $project: { username: 1 } },
          ],
          as: 'user',
        },
      },
      { $unwind: '$user' },
    ];
  }
}

export const ADMIN_GOGOPASS_PORT_PROVIDER: Provider = {
  provide: AdminGoGoPassPort,
  useFactory: (
    pool: Pool | null | undefined,
    membershipModel: Model<Membership>,
    redemptionModel: Model<GoGoPassBenefitRedemption>,
    pointModel: Model<Point>,
  ): AdminGoGoPassPort => {
    if (resolveDataStoreConfig(process.env).store !== 'postgres') {
      return new MongoAdminGoGoPassAdapter(
        membershipModel,
        redemptionModel,
        pointModel,
      );
    }
    if (!pool) {
      throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
    }
    return new PostgresAdminGoGoPassAdapter(pool);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    getModelToken(Membership.name),
    getModelToken(GoGoPassBenefitRedemption.name),
    getModelToken(Point.name),
  ],
};
