import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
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
import { UpdateCreditScoreConfigDto } from './dto/credit-score.dto';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminActor } from '../activity/admin-activity.actor';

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
  ) {}

  async findAll(query: {
    page?: string;
    limit?: string;
    search?: string;
    tier?: string;
    minScore?: string;
    maxScore?: string;
  }) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    const filter: Record<string, any> = {};

    if (query.search) {
      const searchRegex = mongoCaseInsensitiveRegex(query.search);
      filter.$or = [{ email: searchRegex }, { username: searchRegex }];
    }

    if (query.tier) {
      filter.credit_tier = mongoEq(query.tier.trim());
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
      filter.credit_score = { $gte: minScore, $lte: maxScore };
    } else if (minScore !== undefined) {
      filter.credit_score = { $gte: minScore };
    } else if (maxScore !== undefined) {
      filter.credit_score = { $lte: maxScore };
    }

    const [users, total] = await Promise.all([
      this.userModel
        .find(mongoFilter(filter))
        .select('email username credit_score credit_tier createdAt')
        .sort({ credit_score: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.userModel.countDocuments(mongoFilter(filter)).exec(),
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

    // Create default config (singleton)
    const created = await this.creditScoreConfigModel.create({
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

    return this.toPublicConfig(created.toObject());
  }

  async updateConfig(data: UpdateCreditScoreConfigDto, actor: AdminActor) {
    const patch: Partial<UpdateCreditScoreConfigDto> = {};
    if (data.tiers !== undefined) patch.tiers = data.tiers;
    if (data.weights !== undefined) patch.weights = data.weights;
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

  async getUserDetail(userId: string) {
    const userObjectId = requireObjectId(userId, 'user id');

    const user = await this.userModel.findById(userObjectId).lean().exec();
    if (!user) {
      throw new NotFoundException(`User ${userId} not found`);
    }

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

  async getAudit(userId: string) {
    const userObjectId = requireObjectId(userId, 'user id');

    return this.creditScoreAuditModel
      .find({ user_id: userObjectId })
      .sort({ createdAt: -1 })
      .lean()
      .exec();
  }

  async override(
    userId: string,
    newScore: number,
    reason: string,
    actor: AdminActor,
  ) {
    const userObjectId = requireObjectId(userId, 'user id');

    const user = await this.userModel.findById(userObjectId).lean().exec();
    if (!user) {
      throw new NotFoundException(`User ${userId} not found`);
    }

    const config = await this.getConfig();
    const previousScore = user.credit_score ?? 0;
    const previousTier = user.credit_tier ?? 'none';
    const newTier = this.determineTier(newScore, config.tiers);

    await this.userModel
      .findByIdAndUpdate(userObjectId, {
        $set: {
          credit_score: newScore,
          credit_tier: newTier,
        },
      })
      .exec();

    const audit = await this.creditScoreAuditModel.create({
      user_id: userObjectId,
      previous_score: previousScore,
      new_score: newScore,
      previous_tier: previousTier,
      new_tier: newTier,
      change_type: 'manual_override',
      reason,
      admin_id: actor.id,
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
        reason,
      },
    });

    return audit.toObject();
  }

  /**
   * Customer-facing rating: recompute from first-party engagement signals,
   * persist credit_score / credit_tier when they change, return UI payload.
   * Lazy refresh avoids a second in-process cron (scale-baseline constraint).
   */
  async getOrRefreshCustomerRating(userId: string) {
    const userObjectId = requireObjectId(userId, 'user id');
    const user = await this.userModel.findById(userObjectId).lean().exec();
    if (!user) {
      throw new NotFoundException(`User ${userId} not found`);
    }

    const config = await this.getConfig();
    const breakdown = await this.calculateScore(userObjectId.toHexString());
    const score = breakdown.final_score;
    const tier = this.determineTier(score, config.tiers);
    const previousScore = user.credit_score ?? 0;
    const previousTier = user.credit_tier ?? 'none';

    if (score !== previousScore || tier !== previousTier) {
      await this.userModel
        .findByIdAndUpdate(userObjectId, {
          $set: { credit_score: score, credit_tier: tier },
        })
        .exec();

      await this.creditScoreAuditModel.create({
        user_id: userObjectId,
        previous_score: previousScore,
        new_score: score,
        previous_tier: previousTier,
        new_tier: tier,
        change_type: 'calculated',
        reason: 'auto_recompute_on_read',
        admin_id: null,
        score_breakdown: breakdown as unknown as Record<string, unknown>,
      });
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
          createdAt: { $gte: monthStart },
        })
        .exec(),
      this.conversionModel
        .aggregate([
          {
            $match: {
              user_id: userObjectId,
              createdAt: { $gte: monthStart },
            },
          },
          { $group: { _id: null, total: { $sum: '$sale_amount' } } },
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
      breakdown,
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
            { $group: { _id: null, total: { $sum: '$sale_amount' } } },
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
