import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  mongoCaseInsensitiveRegex,
  mongoEq,
  mongoFilter,
} from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { revenueCatBenefitMembershipFilter } from 'src/customer-billing/revenuecat-benefit-eligibility';
import type { RevenueCatOptions } from 'src/customer-billing/revenuecat.types';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { NOT_ERASED } from 'src/user/erased-member-refusal';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Membership } from '../membership/schemas/membership.schema';
import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from '../summary/admin-v2-summary';
import { mergeMarketScope } from '../scope/admin-geo-scope';
import {
  CreditScoresPort,
  DEFAULT_CREDIT_SCORE_TIERS,
  NO_CREDIT_TIER,
  type BoostMembershipRow,
  type CreditScoreConfigPatch,
  type CreditScoreConfigRow,
  type CreditScoreCountQuery,
  type CreditScoreListQuery,
  type CreditScoreListRow,
  type CreditScoreListWindow,
  type CreditScoreMarketRow,
  type CreditScoreMemberRow,
  type CreditTierCount,
  type CurrentScoreRow,
  type HeldScore,
  type LatestScoreChangeRow,
  type OverrideMemberRow,
  type RatedMemberRow,
  type ScoreAndTier,
  type ScoreChangeBeforeRow,
  type ScoreChangeInRangeRow,
  type ScoreChangeInput,
  type ScoreChangeRow,
  type ScoreHistoryMemberRow,
  type ScoreWrite,
  type ScoredMemberRow,
} from './credit-scores.port';
import { PostgresCreditScoresAdapter } from './credit-scores.postgres.adapter';
import { CreditScoreAudit } from './schemas/credit-score-audit.schema';
import { CreditScoreConfig } from './schemas/credit-score-config.schema';

/** The member fields the history reads: scope, opening month, fallback. */
const SCORE_HISTORY_USER_FIELDS = 'createdAt credit_score credit_tier market';
/** The last row before the range only gives the score it ends on. */
const SCORE_HISTORY_BEFORE_FIELDS = {
  _id: 0,
  new_score: 1,
  new_tier: 1,
  createdAt: 1,
} as const;
/** A row from the range on also gives the score before it (the first row). */
const SCORE_HISTORY_ROW_FIELDS = {
  _id: 0,
  previous_score: 1,
  previous_tier: 1,
  new_score: 1,
  new_tier: 1,
  createdAt: 1,
} as const;

/** The fields each caller reads from a whole stored member or config. */
const DETAIL_MEMBER_FIELDS = [
  '_id',
  'email',
  'username',
  'credit_score',
  'credit_tier',
  'createdAt',
  'market',
] as const;
const CONFIG_FIELDS = ['tiers', 'weights', 'max_score'] as const;
/** Part 23b: what the override, the rating and its re-read read of a member. */
const OVERRIDE_MEMBER_FIELDS = [
  'market',
  'anonymized_at',
  'credit_score',
  'credit_tier',
] as const;
const RATED_MEMBER_FIELDS = [
  'credit_score',
  'credit_tier',
  'email_verified',
  'mobile',
  'username',
  'birthdate',
] as const;
const CURRENT_SCORE_FIELDS = ['credit_score', 'credit_tier'] as const;
const LATEST_CHANGE_FIELDS = ['change_type', 'new_score'] as const;

type Stored = Record<string, unknown>;

/** A store id as its 24 hex characters; every other value as stored, in its key order. */
function plainValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if ((value as { _bsontype?: unknown })._bsontype === 'ObjectId') {
    return String(value);
  }
  if (Array.isArray(value)) return value.map((item) => plainValue(item));
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, plainValue(item)]),
  );
}

/** The stored row's own `fields` that it holds, each as `plainValue` gives it. */
function picked(row: unknown, fields: readonly string[]): Stored {
  return Object.fromEntries(
    fields
      .filter((field) => Object.prototype.hasOwnProperty.call(row, field))
      .map((field) => [field, plainValue((row as Stored)[field])]),
  );
}

/**
 * Part 23b: the row's `fields` read by name, each as `plainValue` gives it,
 * leaving out a field it does not hold. Main handed these rows to checks that
 * read each field by name (`assertMemberNotErased` reads `anonymized_at` so,
 * #4786), which answer the same for a lean row and for a Mongoose document;
 * so does this pick, and no document crosses the port. (`picked` copies own
 * fields only.)
 */
function pickedByName(row: unknown, fields: readonly string[]): Stored {
  return Object.fromEntries(
    fields
      .map((field) => [field, (row as Stored)[field]] as const)
      .filter(([, value]) => value !== undefined)
      .map(([field, value]) => [field, plainValue(value)]),
  );
}

/** A found row as `pickedByName` gives it, or null for no row. */
function pickedByNameOrNull<Row>(
  row: unknown,
  fields: readonly string[],
): Row | null {
  return row ? (pickedByName(row, fields) as Row) : null;
}

/** A write's matched count as the port names it. */
function scoreWrite(result: { matchedCount: number }): ScoreWrite {
  return result.matchedCount === 1 ? 'written' : 'stale';
}

/** A found row as `pick` gives it, or null for no row. */
function pickedOrNull<Row>(
  row: unknown,
  fields: readonly string[],
): Row | null {
  return row ? (picked(row, fields) as Row) : null;
}

/**
 * The list's filter and market scope, built in one place for the rows, the
 * count, the tier counts and the matched ids (#4361), exactly as
 * `CreditScoresService.listFilter` built it before the move.
 */
function listFilter(query: CreditScoreListQuery): Record<string, any> {
  const filter: Record<string, any> = {};

  if (query.search) {
    const searchRegex = mongoCaseInsensitiveRegex(query.search);
    filter.$or = [{ email: searchRegex }, { username: searchRegex }];
  }

  if (query.tier) {
    const tier = query.tier.trim();
    filter.credit_tier =
      tier === NO_CREDIT_TIER ? { $in: [NO_CREDIT_TIER, null] } : mongoEq(tier);
  }

  const { minScore, maxScore } = query;
  if (minScore !== undefined && maxScore !== undefined) {
    filter.credit_score = { $gte: minScore, $lte: maxScore };
  } else if (minScore !== undefined) {
    filter.credit_score = { $gte: minScore };
  } else if (maxScore !== undefined) {
    filter.credit_score = { $lte: maxScore };
  }

  return mergeMarketScope(filter, query.countrySet);
}

/**
 * #6402 Parts 23a and 23b: the MongoDB side of `CreditScoresPort`. Every
 * query and write is the one `CreditScoresService` sent before the move: the
 * same filters and updates with their keys in the same order, the same
 * options (`returnDocument`, `upsert`), projections, sorts, windows, lean
 * reads, `maxTimeMS`, `.exec()` (or none, where the service awaited the
 * query itself) and pipelines, stage for stage.
 *
 * No method is `async`: each builds its query and sends it at once, as the
 * service's inline query did, so a query that cannot even be built throws at
 * once and the service's `Promise.all` lists stop where they stopped before.
 */
@Injectable()
export class MongoCreditScoresAdapter extends CreditScoresPort {
  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @InjectModel(CreditScoreConfig.name)
    private readonly creditScoreConfigModel: Model<CreditScoreConfig>,
    @InjectModel(CreditScoreAudit.name)
    private readonly creditScoreAuditModel: Model<CreditScoreAudit>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(Membership.name)
    private readonly membershipModel: Model<Membership>,
  ) {
    super();
  }

  listMembers(
    query: CreditScoreListQuery,
    { skip, limit }: CreditScoreListWindow,
  ): Promise<CreditScoreListRow[]> {
    return this.userModel
      .find(mongoFilter(listFilter(query)))
      .select('email username credit_score credit_tier createdAt')
      .sort({ credit_score: -1 })
      .skip(skip)
      .limit(limit)
      .lean()
      .exec()
      .then((rows) => rows.map((row) => plainValue(row) as CreditScoreListRow));
  }

  countMembers(query: CreditScoreListQuery): Promise<number> {
    return this.userModel.countDocuments(mongoFilter(listFilter(query))).exec();
  }

  countMembersPerTier(
    query: CreditScoreCountQuery,
  ): Promise<CreditTierCount[]> {
    return this.userModel
      .aggregate(
        [
          { $match: mongoFilter(listFilter(query)) },
          { $group: { _id: '$credit_tier', count: { $sum: 1 } } },
        ],
        { maxTimeMS: ADMIN_V2_SUMMARY_MAX_TIME_MS },
      )
      .exec()
      .then((groups: Array<{ _id?: unknown; count?: unknown }>) =>
        groups.map((group) => ({
          tier: group._id == null ? null : String(group._id),
          count: Math.trunc(Number(group.count) || 0),
        })),
      );
  }

  listMatchedMemberIds(query: CreditScoreCountQuery): Promise<string[]> {
    return this.userModel
      .find(mongoFilter(listFilter(query)))
      .select('_id')
      .sort({ _id: -1 })
      .limit(100)
      .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
      .lean()
      .then((rows) => rows.map((row) => String(row._id)));
  }

  findConfig(): Promise<CreditScoreConfigRow | null> {
    return this.creditScoreConfigModel
      .findOne()
      .lean()
      .exec()
      .then((row) => pickedOrNull<CreditScoreConfigRow>(row, CONFIG_FIELDS));
  }

  findDetailMember(memberId: string): Promise<CreditScoreMemberRow | null> {
    return this.userModel
      .findById(new Types.ObjectId(memberId))
      .lean()
      .exec()
      .then((row) =>
        pickedOrNull<CreditScoreMemberRow>(row, DETAIL_MEMBER_FIELDS),
      );
  }

  findAuditMember(memberId: string): Promise<CreditScoreMarketRow | null> {
    return this.userModel
      .findById(new Types.ObjectId(memberId))
      .lean()
      .exec()
      .then((row) => pickedOrNull<CreditScoreMarketRow>(row, ['market']));
  }

  listScoreChanges(memberId: string): Promise<ScoreChangeRow[]> {
    return this.creditScoreAuditModel
      .find({ user_id: new Types.ObjectId(memberId) })
      .sort({ createdAt: -1 })
      .lean()
      .exec()
      .then((rows) => rows.map((row) => plainValue(row) as ScoreChangeRow));
  }

  findHistoryMember(memberId: string): Promise<ScoreHistoryMemberRow | null> {
    return this.userModel
      .findById(new Types.ObjectId(memberId))
      .select(SCORE_HISTORY_USER_FIELDS)
      .lean()
      .exec()
      .then((row) =>
        pickedOrNull<ScoreHistoryMemberRow>(
          row,
          SCORE_HISTORY_USER_FIELDS.split(' '),
        ),
      );
  }

  findScoreChangeBefore(
    memberId: string,
    start: Date,
  ): Promise<ScoreChangeBeforeRow | null> {
    return this.creditScoreAuditModel
      .findOne({
        user_id: new Types.ObjectId(memberId),
        createdAt: { $lt: start },
      })
      .sort({ createdAt: -1, _id: -1 })
      .select(SCORE_HISTORY_BEFORE_FIELDS)
      .lean()
      .exec()
      .then((row) => (row ? (plainValue(row) as ScoreChangeBeforeRow) : null));
  }

  listScoreChangesFrom(
    memberId: string,
    start: Date,
  ): Promise<ScoreChangeInRangeRow[]> {
    return this.creditScoreAuditModel
      .find({
        user_id: new Types.ObjectId(memberId),
        createdAt: { $gte: start },
      })
      .sort({ createdAt: 1, _id: 1 })
      .select(SCORE_HISTORY_ROW_FIELDS)
      .lean()
      .exec()
      .then((rows) =>
        rows.map((row) => plainValue(row) as ScoreChangeInRangeRow),
      );
  }

  findScoredMember(memberId: string): Promise<ScoredMemberRow | null> {
    return this.userModel
      .findById(memberId)
      .lean()
      .exec()
      .then((row) => pickedOrNull<ScoredMemberRow>(row, ['createdAt']));
  }

  countConversions(memberId: string): Promise<number> {
    return this.conversionModel
      .countDocuments({ user_id: new Types.ObjectId(memberId) })
      .exec();
  }

  sumConversionSpend(memberId: string): Promise<number> {
    return this.conversionModel
      .aggregate([
        { $match: { user_id: new Types.ObjectId(memberId) } },
        { $group: { _id: null, total: { $sum: '$sale_amount' } } },
      ])
      .exec()
      .then((spendResult: Array<{ total?: number }>) =>
        spendResult.length > 0 ? (spendResult[0].total ?? 0) : 0,
      );
  }

  countReferredMembers(memberId: string): Promise<number> {
    return this.userModel.countDocuments({ referred_by: memberId }).exec();
  }

  /* ---- #6402 Part 23b: the config save, the override and the rating ---- */

  saveConfig(
    patch: CreditScoreConfigPatch,
  ): Promise<CreditScoreConfigRow | null> {
    const update: Record<string, unknown> = { $set: patch };
    if (patch.tiers === undefined) {
      update.$setOnInsert = { tiers: DEFAULT_CREDIT_SCORE_TIERS };
    }
    return this.creditScoreConfigModel
      .findOneAndUpdate({}, update, { returnDocument: 'after', upsert: true })
      .lean()
      .exec()
      .then((row) => pickedOrNull<CreditScoreConfigRow>(row, CONFIG_FIELDS));
  }

  findOverrideMember(memberId: string): Promise<OverrideMemberRow | null> {
    return this.userModel
      .findById(new Types.ObjectId(memberId))
      .lean()
      .exec()
      .then((row) =>
        pickedByNameOrNull<OverrideMemberRow>(row, OVERRIDE_MEMBER_FIELDS),
      );
  }

  setOverrideScore(memberId: string, next: ScoreAndTier): Promise<ScoreWrite> {
    // NOT_ERASED: a purge that commits after the read leaves this unmatched.
    return this.userModel
      .updateOne(
        { _id: new Types.ObjectId(memberId), ...NOT_ERASED },
        {
          $set: {
            credit_score: next.credit_score,
            credit_tier: next.credit_tier,
          },
        },
      )
      .exec()
      .then(scoreWrite);
  }

  addScoreChange(
    memberId: string,
    change: ScoreChangeInput,
  ): Promise<ScoreChangeRow> {
    return this.creditScoreAuditModel
      .create({ user_id: new Types.ObjectId(memberId), ...change })
      .then((audit) => plainValue(audit.toObject()) as ScoreChangeRow);
  }

  findRatedMember(memberId: string): Promise<RatedMemberRow | null> {
    return this.userModel
      .findById(new Types.ObjectId(memberId))
      .lean()
      .exec()
      .then((row) =>
        pickedByNameOrNull<RatedMemberRow>(row, RATED_MEMBER_FIELDS),
      );
  }

  findBoostMembership(
    memberId: string,
    options: RevenueCatOptions,
    at: Date,
  ): Promise<BoostMembershipRow | null> {
    return this.membershipModel
      .findOne({
        user_id: new Types.ObjectId(memberId),
        ...revenueCatBenefitMembershipFilter(options, at),
      })
      .lean()
      .exec()
      .then((row) => (row ? (plainValue(row) as BoostMembershipRow) : null));
  }

  findLatestScoreChange(
    memberId: string,
  ): Promise<LatestScoreChangeRow | null> {
    return this.creditScoreAuditModel
      .findOne({ user_id: new Types.ObjectId(memberId) })
      .sort({ createdAt: -1, _id: -1 })
      .lean()
      .exec()
      .then((row) =>
        pickedByNameOrNull<LatestScoreChangeRow>(row, LATEST_CHANGE_FIELDS),
      );
  }

  setCalculatedScore(
    memberId: string,
    held: HeldScore,
    next: ScoreAndTier,
  ): Promise<ScoreWrite> {
    // A compare-and-set on the score and tier the read loaded: a null also
    // matches a member that never stored the field.
    return this.userModel
      .updateOne(
        {
          _id: new Types.ObjectId(memberId),
          credit_score: held.credit_score,
          credit_tier: held.credit_tier,
        },
        {
          $set: {
            credit_score: next.credit_score,
            credit_tier: next.credit_tier,
          },
        },
      )
      .exec()
      .then(scoreWrite);
  }

  findCurrentScore(memberId: string): Promise<CurrentScoreRow | null> {
    return this.userModel
      .findById(new Types.ObjectId(memberId))
      .lean()
      .exec()
      .then((row) =>
        pickedByNameOrNull<CurrentScoreRow>(row, CURRENT_SCORE_FIELDS),
      );
  }

  countConversionsSince(memberId: string, start: Date): Promise<number> {
    return this.conversionModel
      .countDocuments({
        user_id: new Types.ObjectId(memberId),
        createdAt: { $gte: start },
      })
      .exec();
  }

  sumConversionSpendSince(memberId: string, start: Date): Promise<number> {
    return this.conversionModel
      .aggregate([
        {
          $match: {
            user_id: new Types.ObjectId(memberId),
            createdAt: { $gte: start },
          },
        },
        { $group: { _id: null, total: { $sum: '$sale_amount' } } },
      ])
      .exec()
      .then((monthlySpendAgg: Array<{ total?: number }>) =>
        monthlySpendAgg.length > 0 ? (monthlySpendAgg[0].total ?? 0) : 0,
      );
  }
}

export const CREDIT_SCORES_PORT_PROVIDER: Provider = {
  provide: CreditScoresPort,
  useFactory: (
    pool: Pool | null | undefined,
    userModel: Model<User> | undefined,
    creditScoreConfigModel: Model<CreditScoreConfig> | undefined,
    creditScoreAuditModel: Model<CreditScoreAudit> | undefined,
    conversionModel: Model<Conversion> | undefined,
    membershipModel: Model<Membership> | undefined,
  ): CreditScoresPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresCreditScoresAdapter(pool);
    }
    if (
      !userModel ||
      !creditScoreConfigModel ||
      !creditScoreAuditModel ||
      !conversionModel ||
      !membershipModel
    ) {
      throw new Error(
        'User, CreditScoreConfig, CreditScoreAudit, Conversion, and Membership Mongoose models are required when DATA_STORE is mongo',
      );
    }
    return new MongoCreditScoresAdapter(
      userModel,
      creditScoreConfigModel,
      creditScoreAuditModel,
      conversionModel,
      membershipModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(CreditScoreConfig.name), optional: true },
    { token: getModelToken(CreditScoreAudit.name), optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(Membership.name), optional: true },
  ],
};
