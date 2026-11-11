import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';
import {
  ADMIN_V2_SCORE_HISTORY_MAX_MONTHS,
  ADMIN_V2_SCORE_HISTORY_MONTH_MESSAGE,
  ADMIN_V2_SCORE_HISTORY_ORDER_MESSAGE,
  ADMIN_V2_SCORE_HISTORY_RANGE_MESSAGE,
  BANGKOK_UTC_OFFSET_MS,
  type AdminV2CreditScoresSummary,
  type AdminV2ScoreHistoryPoint,
  type AdminV2ScoreHistoryResponse,
  type AdminV2SummaryResponse,
} from '@gogocash/contracts';
import {
  mongoCaseInsensitiveRegex,
  mongoEq,
  mongoFilter,
  requireFiniteNumber,
  requireObjectId,
} from 'src/common/mongo-query';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import {
  CreditScoreConfig,
  CreditScoreTier,
  CreditScoreWeights,
} from './schemas/credit-score-config.schema';
import { CreditScoreAudit } from './schemas/credit-score-audit.schema';
import {
  UpdateCreditScoreConfigDto,
  scoreHistoryMonthIndex,
} from './dto/credit-score.dto';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminActor } from '../activity/admin-activity.actor';
import { Membership } from '../membership/schemas/membership.schema';
import { applyGoGoPassRatingBoost } from 'src/customer-billing/gogopass-benefits';
import {
  revenueCatBenefitMembershipFilter,
  revenueCatMembershipQualifiesForBenefitAt,
} from 'src/customer-billing/revenuecat-benefit-eligibility';
import {
  REVENUECAT_OPTIONS,
  type RevenueCatOptions,
} from 'src/customer-billing/revenuecat.types';
import {
  NOT_ERASED,
  assertMemberNotErased,
  erasedMemberRefusal,
} from 'src/user/erased-member-refusal';
import {
  HQ_ACCESS,
  assertInScope,
  isEmptyCountryAssignment,
  marketCodesOf,
  mergeMarketScope,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import {
  ADMIN_V2_SUMMARY_MAX_TIME_MS,
  adminV2SummaryBlock,
  noSummaryPart,
} from '../summary/admin-v2-summary';

export interface ScoreBreakdown {
  conversion_count: number;
  total_spend: number;
  referral_count: number;
  account_age_days: number;
  weighted_conversion: number;
  weighted_spend: number;
  weighted_referral: number;
  weighted_age: number;
  raw_total: number;
  final_score: number;
}

/**
 * #4070 slice 2: true when the newest audit row is an admin's manual override
 * that set the score the account still holds. The member's own rating read
 * then keeps that score and tier instead of writing a recompute over them.
 * OD1: the kept tier is the stored name, not a recompute against current bands.
 */
function manualOverrideHolds(latest: unknown, storedScore: number): boolean {
  if (!latest || typeof latest !== 'object') return false;
  const row = latest as { change_type?: unknown; new_score?: unknown };
  return row.change_type === 'manual_override' && row.new_score === storedScore;
}

/** The list's filters: `CreditScoreQueryDto` without paging. */
export type CreditScoreListFilters = {
  search?: string;
  tier?: string;
  minScore?: string;
  maxScore?: string;
};

/** The tier a member with no stored tier shows as (`findAll` rows). */
const NO_CREDIT_TIER = 'none';

/*
 * #3480 (BE-25): score history by Asia/Bangkok month. A month is held as its
 * count of months since year 0, so ranges are plain integer arithmetic.
 * Bangkok is a fixed UTC+7 with no DST, so a constant offset is exact.
 */

/** The member fields the history reads: scope, opening month, fallback. */
const SCORE_HISTORY_USER_FIELDS = 'createdAt credit_score credit_tier market';
type ScoreHistoryUser = {
  createdAt?: unknown;
  credit_score?: number;
  credit_tier?: string;
  market?: unknown;
};
/** `createdAt` comes from `timestamps: true`; the range filter needs a Date. */
type ScoreHistoryRow = {
  previous_score: number;
  previous_tier: string;
  new_score: number;
  new_tier: string;
  createdAt: Date;
};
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

/** The Bangkok calendar month `at` falls in. */
function bangkokMonthIndex(at: Date): number {
  const shifted = new Date(at.getTime() + BANGKOK_UTC_OFFSET_MS);
  return shifted.getUTCFullYear() * 12 + shifted.getUTCMonth();
}

/** The instant Bangkok month `index` starts: 17:00Z on the UTC day before. */
function bangkokMonthStart(index: number): Date {
  return new Date(
    Date.UTC(Math.floor(index / 12), index % 12, 1) - BANGKOK_UTC_OFFSET_MS,
  );
}

/** `2026-04` for the month index of April 2026. */
function monthLabel(index: number): string {
  const year = String(Math.floor(index / 12)).padStart(4, '0');
  return `${year}-${String((index % 12) + 1).padStart(2, '0')}`;
}

/**
 * When the account opened: its `createdAt`, or the time in its id for an
 * account stored without one.
 */
function accountOpenedAt(
  user: { createdAt?: unknown },
  id: Types.ObjectId,
): Date {
  const raw = user.createdAt;
  const at =
    raw instanceof Date || typeof raw === 'string' || typeof raw === 'number'
      ? new Date(raw)
      : null;
  return at && Number.isFinite(at.getTime()) ? at : id.getTimestamp();
}

/** A sent month's index, or 400 MONTH; `fallback` when it was not sent. */
function sentMonthOr(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  const index = scoreHistoryMonthIndex(value);
  if (index === null) {
    throw new BadRequestException(ADMIN_V2_SCORE_HISTORY_MONTH_MESSAGE);
  }
  return index;
}

@Injectable()
export class CreditScoresService {
  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @InjectModel(CreditScoreConfig.name)
    private readonly creditScoreConfigModel: Model<CreditScoreConfig>,
    @InjectModel(CreditScoreAudit.name)
    private readonly creditScoreAuditModel: Model<CreditScoreAudit>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    private readonly adminActivity: AdminActivityService,
    @InjectModel(Membership.name)
    private readonly membershipModel: Model<Membership>,
    @Inject(REVENUECAT_OPTIONS)
    private readonly revenueCatOptions: RevenueCatOptions,
  ) {}

  async findAll(
    query: {
      page?: string;
      limit?: string;
      search?: string;
      tier?: string;
      minScore?: string;
      maxScore?: string;
    },
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;
    if (isEmptyCountryAssignment(access.countrySet)) {
      return {
        data: [],
        meta: { total: 0, page, limit, totalPages: 0 },
      };
    }

    const scopedFilter = this.listFilter(query, access);

    const [users, total] = await Promise.all([
      this.userModel
        .find(mongoFilter(scopedFilter))
        .select('email username credit_score credit_tier createdAt')
        .sort({ credit_score: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.userModel.countDocuments(mongoFilter(scopedFilter)).exec(),
    ]);

    const data = users.map((u) => ({
      _id: u._id?.toString(),
      email: u.email ?? '',
      username: u.username ?? '',
      credit_score: u.credit_score ?? 0,
      credit_tier: u.credit_tier ?? 'none',
      createdAt: (u as any).createdAt,
    }));

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * #4361: the list's filter and market scope, built in one place for the
   * rows (`findAll`) and the tier counts (`summary`), so the two cannot
   * drift. A member with no stored tier shows as `none`, so `tier=none` also
   * matches a missing or null tier. An unreadable score bound is a 400
   * before any read.
   */
  private listFilter(
    query: CreditScoreListFilters,
    access: AdminGeoAccess,
  ): Record<string, any> {
    const filter: Record<string, any> = {};

    if (query.search) {
      const searchRegex = mongoCaseInsensitiveRegex(query.search);
      filter.$or = [{ email: searchRegex }, { username: searchRegex }];
    }

    if (query.tier) {
      const tier = query.tier.trim();
      filter.credit_tier =
        tier === NO_CREDIT_TIER
          ? mongoose.trusted({ $in: [NO_CREDIT_TIER, null] })
          : mongoEq(tier);
    }

    const minScore =
      query.minScore !== undefined && query.minScore !== ''
        ? requireFiniteNumber(query.minScore, 'min score')
        : undefined;
    const maxScore =
      query.maxScore !== undefined && query.maxScore !== ''
        ? requireFiniteNumber(query.maxScore, 'max score')
        : undefined;

    if (minScore !== undefined && maxScore !== undefined) {
      filter.credit_score = mongoose.trusted({
        $gte: minScore,
        $lte: maxScore,
      });
    } else if (minScore !== undefined) {
      filter.credit_score = mongoose.trusted({ $gte: minScore });
    } else if (maxScore !== undefined) {
      filter.credit_score = mongoose.trusted({ $lte: maxScore });
    }

    return mergeMarketScope(filter, access.countrySet);
  }

  /**
   * #4361 (BE-02, page 25): `GET /admin/credit-scores/summary`, members per
   * credit tier for the list's filters except `tier` (each tier frame sets
   * it), in the same market scope. Keys are the stored tier, case as
   * stored; a member with no stored tier counts under `none`, as the list
   * shows them. One bounded aggregate; an empty country assignment counts
   * nothing without reading.
   */
  async summary(
    query: CreditScoreListFilters,
    access: AdminGeoAccess = HQ_ACCESS,
    now: Date = new Date(),
  ): Promise<AdminV2SummaryResponse<AdminV2CreditScoresSummary>> {
    // Superadmin-editable tier names: `constructor` must count as an own key.
    const counted = new Map<string, number>();
    if (!isEmptyCountryAssignment(access.countrySet)) {
      const filter = this.listFilter({ ...query, tier: undefined }, access);
      const groups = (await this.userModel
        .aggregate(
          [
            { $match: mongoFilter(filter) },
            {
              $group: {
                _id: '$credit_tier',
                count: mongoose.trusted({ $sum: 1 }),
              },
            },
          ],
          { maxTimeMS: ADMIN_V2_SUMMARY_MAX_TIME_MS },
        )
        .exec()) as Array<{ _id?: unknown; count?: unknown }>;
      for (const group of groups) {
        const tier = group._id == null ? NO_CREDIT_TIER : String(group._id);
        counted.set(
          tier,
          (counted.get(tier) ?? 0) + Math.trunc(Number(group.count) || 0),
        );
      }
    }
    return adminV2SummaryBlock(
      {
        counts: Object.fromEntries(counted),
        totals: noSummaryPart(),
        items: noSummaryPart(),
      },
      now,
    );
  }

  /**
   * #5041: the members a search matched, in the scope the tier counts use:
   * the list's filter, newest first, at most 100 (well under the 200 ids an
   * access-log entry keeps). The counts are an existence check when a search
   * is given, so the access-log entry names these members. No search after
   * the trim, or an empty country assignment, reads nothing. A read that times
   * out fails the view.
   */
  async summaryMatchedIds(
    query: CreditScoreListFilters,
    access: AdminGeoAccess,
  ): Promise<string[]> {
    if (!query.search?.trim() || isEmptyCountryAssignment(access.countrySet)) {
      return [];
    }
    const rows = await this.userModel
      .find(mongoFilter(this.listFilter({ ...query, tier: undefined }, access)))
      .select('_id')
      .sort({ _id: -1 })
      .limit(100)
      .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
      .lean();
    return rows.map((row) => String(row._id));
  }

  /**
   * The singleton scoring config, as a CLEAN DOMAIN OBJECT.
   *
   * #1426 — this used to return the raw Mongoose document. Because the schema
   * carries `timestamps: true`, `.lean()`/`.toObject()` include `_id`, `__v`,
   * `createdAt` and `updatedAt`; the admin UI reads this straight from
   * `GET /admin/credit-scores/config` and PUTs the same object back
   * (apps/admin/src/lib/api/adminModulesApi.ts putCreditScoreConfig). Those four
   * keys are not on `UpdateCreditScoreConfigDto`, and the global pipe sets
   * `forbidNonWhitelisted: true` (src/common/validation-pipe.options.ts), so
   * every save 400'd. "Admin-editable" was aspirational, not real.
   *
   * Projecting here makes the GET → PUT round-trip valid BY CONSTRUCTION rather
   * than relying on the client to strip metadata it never added. Internal
   * callers only read `tiers`, `weights` and `max_score`, so the projection
   * serves the scoring path unchanged.
   */
  private toPublicConfig(raw: {
    tiers?: CreditScoreTier[];
    weights?: CreditScoreWeights;
    max_score?: number;
  }) {
    return {
      // Backfill for singletons written before `benefit_keys` existed: an older
      // document has tiers with no keys, and the app would show an empty ladder.
      tiers: (raw.tiers ?? []).map((tier) => ({
        name: tier.name,
        min_score: tier.min_score,
        max_score: tier.max_score,
        color: tier.color,
        benefits: tier.benefits ?? [],
        benefit_keys: tier.benefit_keys ?? [],
      })),
      weights: raw.weights,
      max_score: raw.max_score ?? 1000,
    };
  }

  async getConfig() {
    const existing = await this.creditScoreConfigModel.findOne().lean().exec();

    if (existing) {
      return this.toPublicConfig(existing);
    }

    // A viewer GET must not initialize durable configuration. The first
    // superadmin PUT remains the explicit creation path; until then every
    // reader gets the same non-persisted domain default.
    return this.toPublicConfig({
      tiers: [
        // #1426 — `benefit_keys` is what the customer app consumes; `benefits`
        // stays admin-facing prose. Keys are CUMULATIVE up the ladder so a tier
        // lists everything it grants, not only what it adds. The key vocabulary
        // is chosen to match copy the app already ships translated — see
        // RATING_BENEFIT_COPY in apps/app/src/rating/ratingBenefits.ts.
        {
          name: 'Bronze',
          min_score: 0,
          max_score: 200,
          color: '#CD7F32',
          benefits: ['Basic cashback'],
          benefit_keys: [
            'cashback_every_purchase',
            'standard_payout',
            'all_quests',
          ],
        },
        {
          name: 'Silver',
          min_score: 201,
          max_score: 500,
          color: '#C0C0C0',
          benefits: ['Basic cashback', 'Priority support'],
          benefit_keys: [
            'cashback_every_purchase',
            'standard_payout',
            'all_quests',
            'priority_support',
            'exclusive_quests',
          ],
        },
        {
          name: 'Gold',
          min_score: 501,
          max_score: 800,
          color: '#FFD700',
          benefits: [
            'Enhanced cashback',
            'Priority support',
            'Exclusive offers',
          ],
          benefit_keys: [
            'cashback_every_purchase',
            'standard_payout',
            'all_quests',
            'priority_support',
            'exclusive_quests',
            'exclusive_offers',
          ],
        },
        {
          name: 'Platinum',
          min_score: 801,
          max_score: 1000,
          color: '#E5E4E2',
          benefits: [
            'Maximum cashback',
            'VIP support',
            'Exclusive offers',
            'Early access',
          ],
          benefit_keys: [
            'cashback_every_purchase',
            'standard_payout',
            'all_quests',
            'priority_support',
            'exclusive_quests',
            'exclusive_offers',
            'vip_support',
            'early_access',
          ],
        },
      ],
      weights: {
        conversion_count: 0.25,
        total_spend: 0.25,
        referral_count: 0.25,
        account_age_days: 0.25,
      },
      max_score: 1000,
    });
  }

  /**
   * Reject a tier set that `determineTier` cannot resolve correctly.
   *
   * #1426 — `determineTier` is inclusive on BOTH bounds, first-match-wins in
   * STORED ARRAY ORDER, and falls through to the sentinel `'none'`. So overlapping
   * bands do not error: they silently resolve to whichever tier happens to sit
   * earlier in the array, and a gap silently returns `'none'`, which no member-
   * facing surface knows how to render. Until this change nothing could be saved
   * at all, so these gaps were dormant rather than absent — validating here is the
   * prerequisite for ever letting a save through.
   *
   * Requiring full contiguous coverage of [0, max_score] is what guarantees
   * `determineTier` can never return `'none'` for a real score.
   */
  private assertValidTiers(
    tiers: Array<{ name: string; min_score: number; max_score: number }>,
    maxScore: number,
  ): void {
    if (tiers.length === 0) {
      throw new BadRequestException('tiers must not be empty');
    }

    const names = tiers.map((t) => t.name?.trim());
    if (names.some((n) => !n)) {
      throw new BadRequestException('every tier needs a name');
    }
    if (new Set(names).size !== names.length) {
      throw new BadRequestException('tier names must be unique');
    }

    for (const tier of tiers) {
      if (
        !Number.isFinite(tier.min_score) ||
        !Number.isFinite(tier.max_score)
      ) {
        throw new BadRequestException(
          `tier "${tier.name}" needs finite min_score and max_score`,
        );
      }
      if (tier.min_score < 0) {
        throw new BadRequestException(
          `tier "${tier.name}" has a negative min_score`,
        );
      }
      if (tier.max_score < tier.min_score) {
        throw new BadRequestException(
          `tier "${tier.name}" has max_score below min_score`,
        );
      }
    }

    // Validate the band structure in ASCENDING order, but do not reorder what
    // gets stored — determineTier reads stored order, so a caller that saves a
    // shuffled-but-contiguous array still resolves correctly once contiguity holds.
    const ordered = [...tiers].sort((a, b) => a.min_score - b.min_score);

    if (ordered[0].min_score !== 0) {
      throw new BadRequestException(
        `the lowest tier must start at 0, got ${ordered[0].min_score}`,
      );
    }
    const highest = ordered[ordered.length - 1];
    if (highest.max_score !== maxScore) {
      throw new BadRequestException(
        `the highest tier must end at max_score (${maxScore}), got ${highest.max_score}`,
      );
    }

    for (let i = 1; i < ordered.length; i += 1) {
      const prev = ordered[i - 1];
      const current = ordered[i];
      if (current.min_score <= prev.max_score) {
        throw new BadRequestException(
          `tiers "${prev.name}" and "${current.name}" overlap: ${prev.min_score}-${prev.max_score} and ${current.min_score}-${current.max_score}`,
        );
      }
      if (current.min_score !== prev.max_score + 1) {
        throw new BadRequestException(
          `scores ${prev.max_score + 1}-${current.min_score - 1} fall between "${prev.name}" and "${current.name}" and would resolve to no tier`,
        );
      }
    }
  }

  /**
   * Reject weights that are not 0-1 fractions summing to 1.
   *
   * #1426 — `calculateScore` computes `rawTotal` as the sum of each normalized
   * 0-1 factor times its weight, then `finalScore = round(rawTotal * max_score)`.
   * So the weights must sum to 1 for `max_score` to be the actual ceiling. Values
   * on a PERCENTAGE scale (40/35/25, summing to 100) are the dangerous case: they
   * pass `@IsNumber()`, look entirely reasonable in a form, and inflate every
   * score by ~100x. The admin panel's inputs read as percentages today, so this
   * guard is load-bearing rather than theoretical.
   */
  private assertValidWeights(weights: Record<string, number>): void {
    const keys = [
      'conversion_count',
      'total_spend',
      'referral_count',
      'account_age_days',
    ] as const;

    let sum = 0;
    for (const key of keys) {
      const value = weights[key];
      if (!Number.isFinite(value)) {
        throw new BadRequestException(`weights.${key} must be a finite number`);
      }
      if (value < 0 || value > 1) {
        throw new BadRequestException(
          `weights.${key} must be a 0-1 fraction, got ${value} — percentages inflate every score by ~100x`,
        );
      }
      sum += value;
    }

    if (Math.abs(sum - 1) > 0.001) {
      throw new BadRequestException(
        `weights must sum to 1 so max_score is the real ceiling, got ${sum}`,
      );
    }
  }

  async updateConfig(data: UpdateCreditScoreConfigDto, actor: AdminActor) {
    // The stored config is needed to validate a PARTIAL update and to carry
    // forward fields the caller omitted (see the merge below).
    const existing = await this.getConfig();

    const patch: Partial<UpdateCreditScoreConfigDto> = {};
    const effectiveMaxScore = data.max_score ?? existing.max_score ?? 1000;

    if (data.tiers !== undefined) {
      /**
       * MERGE per tier, do not replace the array wholesale.
       *
       * #1426 — `$set: { tiers }` is a whole-array replace, so a PUT that omits
       * the optional `benefits` / `benefit_keys` on a row silently WIPED them.
       * `benefit_keys` drives the customer app's tier ladder, so losing it empties
       * the members' benefits list. Carry both forward from the stored tier of the
       * same name unless the caller explicitly sent them.
       */
      const storedByName = new Map(
        (existing.tiers ?? []).map((tier) => [tier.name, tier]),
      );
      patch.tiers = data.tiers.map((incoming) => {
        const stored = storedByName.get(incoming.name);
        return {
          ...incoming,
          benefits: incoming.benefits ?? stored?.benefits ?? [],
          benefit_keys: incoming.benefit_keys ?? stored?.benefit_keys ?? [],
        };
      });
      this.assertValidTiers(patch.tiers, effectiveMaxScore);
    } else if (data.max_score !== undefined) {
      // max_score moved without new tiers: the stored bands must still cover it,
      // otherwise the top scores would resolve to no tier.
      this.assertValidTiers(existing.tiers ?? [], effectiveMaxScore);
    }

    if (data.weights !== undefined) {
      // Merge before validating: every weight field is optional on the DTO, so a
      // partial patch must be judged against the resulting whole.
      //
      // `data.weights` is the transformed DTO (#5247): swc gives it an own
      // `undefined` for every weight the body left out, so spreading it would
      // blank the stored weight. Only a weight the body sent counts; a `null`
      // is sent, and `assertValidWeights` refuses it.
      const sent = Object.fromEntries(
        Object.entries(data.weights).filter(
          ([, weight]) => weight !== undefined,
        ),
      );
      const merged = {
        ...(existing.weights ?? {}),
        ...sent,
      } as Record<string, number>;
      this.assertValidWeights(merged);
      patch.weights = merged;
    }

    if (data.max_score !== undefined) patch.max_score = data.max_score;

    const config = await this.creditScoreConfigModel
      .findOneAndUpdate(
        {},
        { $set: patch },
        { returnDocument: 'after', upsert: true },
      )
      .lean()
      .exec();

    await this.adminActivity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'credit_score.config_updated',
      entity_type: 'credit_score_config',
      summary: 'Updated credit score configuration',
      metadata: {
        changed_fields: Object.keys(patch),
      },
    });

    // Same projection as getConfig: the admin UI feeds this response straight
    // back into the next PUT, so returning Mongo metadata here would re-break the
    // round-trip that this change fixes (#1426).
    return config ? this.toPublicConfig(config) : null;
  }

  async getUserDetail(userId: string, access: AdminGeoAccess = HQ_ACCESS) {
    const userObjectId = requireObjectId(userId, 'user id');

    const user = await this.userModel.findById(userObjectId).lean().exec();
    if (!user) {
      throw new NotFoundException(`User ${userId} not found`);
    }
    assertInScope(marketCodesOf(user), access.countrySet);

    const breakdown = await this.calculateScore(userObjectId.toHexString());

    return {
      user: {
        _id: user._id?.toString(),
        email: user.email,
        username: user.username,
        credit_score: user.credit_score ?? 0,
        credit_tier: user.credit_tier ?? 'none',
        createdAt: (user as any).createdAt,
      },
      breakdown,
    };
  }

  async getAudit(userId: string, access: AdminGeoAccess = HQ_ACCESS) {
    const userObjectId = requireObjectId(userId, 'user id');
    const user = await this.userModel.findById(userObjectId).lean().exec();
    if (!user) {
      throw new NotFoundException(`User ${userId} not found`);
    }
    assertInScope(marketCodesOf(user), access.countrySet);

    return this.creditScoreAuditModel
      .find({ user_id: userObjectId })
      .sort({ createdAt: -1 })
      .lean()
      .exec();
  }

  /**
   * #3480 (BE-25, board 3A): the member's score at the end of each Bangkok
   * month (`AdminV2ScoreHistoryResponse`). Checks run in the contract's order:
   * the user id (400), the member (404) and its market (403), as getAudit
   * does; then a month that is not real (400 MONTH, once); then, with the
   * defaults filled in, `from` after `to` (400 ORDER) and more than 120 months
   * (400 RANGE). Only then is `from` moved up to the opening month and `to`
   * back to the current month.
   *
   * Two projected reads on `creditscoreaudits`, both by the `user_id` index:
   * the last row before the range, and the rows from the range start on. The
   * second has no upper bound so that a range ending before the member's first
   * row still finds that row's previous score; for a range that ends this
   * month (the default, and every preset) it is exactly the rows inside it.
   * Writes nothing.
   */
  async getScoreHistory(
    userId: string,
    query: { from?: unknown; to?: unknown },
    access: AdminGeoAccess = HQ_ACCESS,
    now: Date = new Date(),
  ): Promise<AdminV2ScoreHistoryResponse> {
    const userObjectId = requireObjectId(userId, 'user id');
    const user = await this.userModel
      .findById(userObjectId)
      .select(SCORE_HISTORY_USER_FIELDS)
      .lean<ScoreHistoryUser | null>()
      .exec();
    if (!user) {
      throw new NotFoundException(`User ${userId} not found`);
    }
    assertInScope(marketCodesOf(user), access.countrySet);

    const openedMonth = bangkokMonthIndex(accountOpenedAt(user, userObjectId));
    const currentMonth = bangkokMonthIndex(now);
    const from = sentMonthOr(query.from, openedMonth);
    const to = sentMonthOr(query.to, currentMonth);
    if (from > to) {
      throw new BadRequestException(ADMIN_V2_SCORE_HISTORY_ORDER_MESSAGE);
    }
    if (to - from + 1 > ADMIN_V2_SCORE_HISTORY_MAX_MONTHS) {
      throw new BadRequestException(ADMIN_V2_SCORE_HISTORY_RANGE_MESSAGE);
    }

    const shownFrom = Math.max(from, openedMonth);
    const shownTo = Math.min(to, currentMonth);
    const answer: AdminV2ScoreHistoryResponse = {
      userId: userObjectId.toHexString(),
      from: monthLabel(shownFrom),
      to: monthLabel(shownTo),
      accountOpenedMonth: monthLabel(openedMonth),
      points: [],
    };
    if (shownFrom > shownTo) return answer;

    const rangeStart = bangkokMonthStart(shownFrom);
    const [before, rows] = await Promise.all([
      this.creditScoreAuditModel
        .findOne({
          user_id: userObjectId,
          createdAt: mongoose.trusted({ $lt: rangeStart }),
        })
        .sort({ createdAt: -1, _id: -1 })
        .select(SCORE_HISTORY_BEFORE_FIELDS)
        .lean<Pick<ScoreHistoryRow, 'new_score' | 'new_tier'> | null>()
        .exec(),
      this.creditScoreAuditModel
        .find({
          user_id: userObjectId,
          createdAt: mongoose.trusted({ $gte: rangeStart }),
        })
        .sort({ createdAt: 1, _id: 1 })
        .select(SCORE_HISTORY_ROW_FIELDS)
        .lean<ScoreHistoryRow[]>()
        .exec(),
    ]);

    // The score the range opens on: the last row before it; else, before the
    // member's first row, that row's previous score; else, with no rows at
    // all, the score stored on the account.
    const first = rows[0];
    let score = before
      ? before.new_score
      : first
        ? first.previous_score
        : (user.credit_score ?? 0);
    let tier = before
      ? before.new_tier
      : first
        ? first.previous_tier
        : (user.credit_tier ?? NO_CREDIT_TIER);

    const rowMonths = rows.map((row) => bangkokMonthIndex(row.createdAt));
    let next = 0;
    for (let month = shownFrom; month <= shownTo; month += 1) {
      let recorded = false;
      while (next < rows.length && rowMonths[next] <= month) {
        score = rows[next].new_score;
        tier = rows[next].new_tier;
        recorded = true;
        next += 1;
      }
      const point: AdminV2ScoreHistoryPoint = {
        month: monthLabel(month),
        score,
        tier,
        recorded,
      };
      answer.points.push(point);
    }
    return answer;
  }

  async override(
    userId: string,
    newScore: number,
    reason: string,
    actor: AdminActor,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const userObjectId = requireObjectId(userId, 'user id');
    // #4070: refuse a blank reason before anything is read or written. The
    // score used to be written first, so an empty reason changed it and then
    // failed on the audit row's required reason, leaving no row.
    const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
    if (!trimmedReason) {
      throw new BadRequestException('reason should not be empty');
    }

    const user = await this.userModel.findById(userObjectId).lean().exec();
    if (!user) {
      throw new NotFoundException(`User ${userId} not found`);
    }
    assertInScope(marketCodesOf(user), access.countrySet);
    // #4786: the purge resets the score and tier, so none goes back on an
    // erased member, and neither log row is written.
    assertMemberNotErased(user);

    const config = await this.getConfig();
    const previousScore = user.credit_score ?? 0;
    const previousTier = user.credit_tier ?? 'none';
    const newTier = this.determineTier(newScore, config.tiers);

    // NOT_ERASED: a purge that commits after the read leaves this unmatched.
    const write = await this.userModel
      .updateOne(
        { _id: userObjectId, ...NOT_ERASED },
        {
          $set: {
            credit_score: newScore,
            credit_tier: newTier,
          },
        },
      )
      .exec();
    if (write.matchedCount !== 1) {
      throw erasedMemberRefusal();
    }

    const audit = await this.creditScoreAuditModel.create({
      user_id: userObjectId,
      previous_score: previousScore,
      new_score: newScore,
      previous_tier: previousTier,
      new_tier: newTier,
      change_type: 'manual_override',
      reason: trimmedReason,
      admin_id: actor.id,
      // #4070: AuthAdminGuard reads both from the admin's own record on every
      // request, so neither comes from the request body.
      admin_label: actor.label,
      admin_role: actor.role ?? null,
      score_breakdown: {},
    });

    await this.adminActivity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'credit_score.overridden',
      entity_type: 'user',
      entity_id: userId,
      summary: `Credit score ${previousScore} → ${newScore} (${previousTier} → ${newTier})`,
      metadata: {
        previous_score: previousScore,
        new_score: newScore,
        previous_tier: previousTier,
        new_tier: newTier,
        reason: trimmedReason,
      },
    });

    return audit.toObject();
  }

  /**
   * Customer-facing rating: recompute from first-party engagement signals,
   * persist credit_score / credit_tier when they change, return UI payload.
   * Lazy refresh avoids a second in-process cron (scale-baseline constraint).
   * While an admin's manual override of the stored score stands, the stored
   * score and tier are returned and nothing is written (#4070). OD1: that tier
   * is the stored name even when current bands would rename the score. Any
   * write is a compare-and-set on the score and tier this read loaded. OD2:
   * remaining narrow race windows are accepted (display-only score).
   */
  async getOrRefreshCustomerRating(userId: string) {
    const userObjectId = requireObjectId(userId, 'user id');
    const user = await this.userModel.findById(userObjectId).lean().exec();
    if (!user) {
      throw new NotFoundException(`User ${userId} not found`);
    }

    const config = await this.getConfig();
    const breakdown = await this.calculateScore(userObjectId.toHexString());
    const queriedAt = new Date();
    const activeGoGoPass = await this.membershipModel
      .findOne({
        user_id: userObjectId,
        ...revenueCatBenefitMembershipFilter(this.revenueCatOptions, queriedAt),
      })
      .lean()
      .exec();
    // Qualify against the clock *after* the read. A last_verified_at stamped
    // during the query (or 1ms of CI load) is still "now", not in the future.
    const now = new Date();
    const rating = applyGoGoPassRatingBoost(
      breakdown.final_score,
      config.max_score ?? 1000,
      revenueCatMembershipQualifiesForBenefitAt(
        activeGoGoPass as unknown as Record<string, unknown> | null,
        this.revenueCatOptions,
        now,
        now,
      ),
    );
    const effectiveBreakdown = {
      ...breakdown,
      base_score: rating.baseScore,
      gogopass_bonus_score: rating.bonusScore,
      final_score: rating.effectiveScore,
    };
    const previousScore = user.credit_score ?? 0;
    const previousTier = user.credit_tier ?? 'none';
    // #4070 slice 2: an admin's manual override stands until an admin changes
    // it. While the newest audit row is that override of the stored score,
    // this read returns the stored score and tier, so the write below is
    // skipped and no automatic row is added.
    const latestAudit = await this.creditScoreAuditModel
      .findOne({ user_id: userObjectId })
      .sort({ createdAt: -1, _id: -1 })
      .lean()
      .exec();
    const overrideHolds = manualOverrideHolds(latestAudit, previousScore);
    let score = overrideHolds ? previousScore : rating.effectiveScore;
    // #4070 OD1 (founder, 31 Oct 2026): while the override holds, keep the
    // stored tier name even when the config bands would map the score to a
    // different name. Do not recompute from the current ladder.
    let tier = overrideHolds
      ? previousTier
      : this.determineTier(score, config.tiers);

    if (score !== previousScore || tier !== previousTier) {
      // #4070: compare-and-set. Write only while the account still holds the
      // score and tier this read loaded, so an admin override that lands after
      // the read makes the filter miss and stands. `?? null` also matches an
      // account that never stored the fields.
      const written = await this.userModel
        .updateOne(
          {
            _id: userObjectId,
            credit_score: user.credit_score ?? null,
            credit_tier: user.credit_tier ?? null,
          },
          { $set: { credit_score: score, credit_tier: tier } },
        )
        .exec();

      if (written.matchedCount === 1) {
        await this.creditScoreAuditModel.create({
          user_id: userObjectId,
          previous_score: previousScore,
          new_score: score,
          previous_tier: previousTier,
          new_tier: tier,
          change_type: 'calculated',
          reason: 'auto_recompute_on_read',
          admin_id: null,
          score_breakdown: effectiveBreakdown as unknown as Record<
            string,
            unknown
          >,
        });
      } else {
        // The score changed after this read loaded it (an admin override, or
        // a concurrent read that wrote first). Keep what is stored, add no
        // automatic row, and answer with the stored score and tier.
        const current = await this.userModel
          .findById(userObjectId)
          .lean()
          .exec();
        score = current?.credit_score ?? 0;
        tier = current?.credit_tier ?? 'none';
      }
    }

    const sortedTiers = [...config.tiers].sort(
      (a, b) => a.min_score - b.min_score,
    );
    const currentIdx = sortedTiers.findIndex((t) => t.name === tier);
    const nextTier =
      currentIdx >= 0 && currentIdx < sortedTiers.length - 1
        ? sortedTiers[currentIdx + 1]
        : null;
    const pointsToNext = nextTier ? Math.max(0, nextTier.min_score - score) : 0;

    const emailVerified = Boolean(user.email_verified);
    const phoneVerified = Boolean(
      typeof user.mobile === 'string' && user.mobile.trim().length > 0,
    );
    const profileComplete = Boolean(
      typeof user.username === 'string' &&
      user.username.trim().length > 0 &&
      typeof (user as { birthdate?: string }).birthdate === 'string' &&
      String((user as { birthdate?: string }).birthdate).trim().length > 0,
    );

    // Month-to-date engagement for the customer todo rows (display only).
    const monthStart = new Date();
    monthStart.setUTCDate(1);
    monthStart.setUTCHours(0, 0, 0, 0);
    const [monthlyTxn, monthlySpendAgg] = await Promise.all([
      this.conversionModel
        .countDocuments({
          user_id: userObjectId,
          createdAt: mongoose.trusted({ $gte: monthStart }),
        })
        .exec(),
      this.conversionModel
        .aggregate([
          {
            $match: {
              user_id: userObjectId,
              createdAt: mongoose.trusted({ $gte: monthStart }),
            },
          },
          {
            $group: {
              _id: null,
              total: mongoose.trusted({ $sum: '$sale_amount' }),
            },
          },
        ])
        .exec(),
    ]);
    const monthlySpend =
      monthlySpendAgg.length > 0 ? (monthlySpendAgg[0].total ?? 0) : 0;

    return {
      score,
      tier,
      max_score: config.max_score ?? 1000,
      points_to_next: pointsToNext,
      next_tier: nextTier?.name ?? null,
      /**
       * #1426 — the tier ladder. Previously the app knew only its own tier and
       * the next tier's NAME, so it could not render the ladder at all and
       * hardcoded a benefits list that had drifted from this config.
       *
       * `benefits` prose is deliberately EXCLUDED: it is admin-authored in Mongo
       * and therefore outside the app's build-time translation catalog, so
       * sending it would render English to Thai members. Only `benefit_keys`
       * crosses the boundary; the app owns the wording.
       */
      tiers: config.tiers.map((t) => ({
        name: t.name,
        min_score: t.min_score,
        max_score: t.max_score,
        color: t.color,
        benefit_keys: t.benefit_keys ?? [],
      })),
      breakdown: effectiveBreakdown,
      verification: {
        email_verified: emailVerified,
        phone_verified: phoneVerified,
        profile_complete: profileComplete,
      },
      monthly: {
        spend: monthlySpend,
        transactions: monthlyTxn,
      },
    };
  }

  async calculateScore(userId: string): Promise<ScoreBreakdown> {
    const objectId = new Types.ObjectId(userId);

    const config = await this.getConfig();
    const { weights, max_score } = config;

    const [user, conversionCount, spendResult, referralCount] =
      await Promise.all([
        this.userModel.findById(userId).lean().exec(),
        this.conversionModel.countDocuments({ user_id: objectId }).exec(),
        this.conversionModel
          .aggregate([
            { $match: { user_id: objectId } },
            {
              $group: {
                _id: null,
                total: mongoose.trusted({ $sum: '$sale_amount' }),
              },
            },
          ])
          .exec(),
        this.userModel.countDocuments({ referred_by: userId }).exec(),
      ]);

    const totalSpend = spendResult.length > 0 ? (spendResult[0].total ?? 0) : 0;

    const accountCreated = (user as any)?.createdAt
      ? new Date((user as any).createdAt)
      : new Date();
    const accountAgeDays = Math.max(
      0,
      Math.floor(
        (Date.now() - accountCreated.getTime()) / (1000 * 60 * 60 * 24),
      ),
    );

    // Normalize each factor to 0-1 range using sensible caps
    const normalizedConversion = Math.min(conversionCount / 100, 1);
    const normalizedSpend = Math.min(totalSpend / 100000, 1);
    const normalizedReferral = Math.min(referralCount / 50, 1);
    const normalizedAge = Math.min(accountAgeDays / 365, 1);

    const weightedConversion =
      normalizedConversion * (weights.conversion_count ?? 0.25);
    const weightedSpend = normalizedSpend * (weights.total_spend ?? 0.25);
    const weightedReferral =
      normalizedReferral * (weights.referral_count ?? 0.25);
    const weightedAge = normalizedAge * (weights.account_age_days ?? 0.25);

    const rawTotal =
      weightedConversion + weightedSpend + weightedReferral + weightedAge;

    const finalScore = Math.round(rawTotal * max_score);

    return {
      conversion_count: conversionCount,
      total_spend: totalSpend,
      referral_count: referralCount,
      account_age_days: accountAgeDays,
      weighted_conversion: weightedConversion,
      weighted_spend: weightedSpend,
      weighted_referral: weightedReferral,
      weighted_age: weightedAge,
      raw_total: rawTotal,
      final_score: finalScore,
    };
  }

  determineTier(
    score: number,
    tiers: Array<{ name: string; min_score: number; max_score: number }>,
  ): string {
    for (const tier of tiers) {
      if (score >= tier.min_score && score <= tier.max_score) {
        return tier.name;
      }
    }
    return 'none';
  }
}
