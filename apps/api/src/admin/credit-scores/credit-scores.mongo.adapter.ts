import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  mongoCaseInsensitiveRegex,
  mongoEq,
  mongoFilter,
} from 'src/common/mongo-query';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from '../summary/admin-v2-summary';
import { mergeMarketScope } from '../scope/admin-geo-scope';
import {
  CreditScoresPort,
  NO_CREDIT_TIER,
  type CreditScoreConfigRow,
  type CreditScoreCountQuery,
  type CreditScoreListQuery,
  type CreditScoreListRow,
  type CreditScoreListWindow,
  type CreditScoreMarketRow,
  type CreditScoreMemberRow,
  type CreditTierCount,
  type ScoreChangeBeforeRow,
  type ScoreChangeInRangeRow,
  type ScoreChangeRow,
  type ScoreHistoryMemberRow,
  type ScoredMemberRow,
} from './credit-scores.port';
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
 * #6402 Part 23a: the MongoDB side of `CreditScoresPort`. Every query is the
 * one `CreditScoresService` sent before the move: the same filters with their
 * keys in the same order, the same projections, sorts, windows, lean reads,
 * `maxTimeMS`, `.exec()` (or none, where the service awaited the query
 * itself) and pipelines, stage for stage.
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
}

export const CREDIT_SCORES_PORT_PROVIDER = {
  provide: CreditScoresPort,
  useClass: MongoCreditScoresAdapter,
};
