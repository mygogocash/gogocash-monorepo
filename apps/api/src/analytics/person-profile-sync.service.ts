import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  amountBand,
  ltvBand,
  pointsBand,
  purposeCodeAliases,
  type PersonProperties,
} from '@gogocash/analytics-schema';
import { Model, Types, type PipelineStage } from 'mongoose';
import { PostHog } from 'posthog-node';

import { approvedConversionStatusMongoMatch } from 'src/common/conversion-status';
import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { createPostHogClient } from './create-posthog-client';
import { ErasedMemberRegistry } from './erased-member-registry';

const ACTIVE_WINDOW_DAYS = 90;
const PRODUCT_ANALYTICS_ALIASES = purposeCodeAliases('product_analytics');

/** Keys that must never appear on a person-profile $set payload. */
const FORBIDDEN_PERSON_KEYS = [
  'email',
  'phone_e164',
  'full_name',
  'username',
  'email_sha256',
  'phone_sha256',
] as const;

export type AggregatedProfileRow = {
  _id: Types.ObjectId;
  /** Count of `conversion_status: 'approved'` conversions in the trailing 90 days. */
  approved_conversion_count_90d: number;
  /** Sum of payout for `conversion_status: 'approved'` conversions in the trailing 90 days. */
  approved_cashback_90d: number;
  last_approved_conversion_at: Date | string | null;
  lifetime_points: number;
  region?: string;
  locale?: string;
};

export function isPersonProfileSyncEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.PERSON_PROFILE_SYNC_ENABLED?.trim().toLowerCase() === 'true';
}

export function rfmRecencyScore(daysSinceLast: number): number {
  if (!Number.isFinite(daysSinceLast) || daysSinceLast < 0) return 1;
  if (daysSinceLast <= 7) return 5;
  if (daysSinceLast <= 30) return 4;
  if (daysSinceLast <= 60) return 3;
  if (daysSinceLast <= 90) return 2;
  return 1;
}

export function rfmFrequencyScore(count: number): number {
  if (!Number.isFinite(count) || count <= 0) return 1;
  if (count >= 11) return 5;
  if (count >= 7) return 4;
  if (count >= 4) return 3;
  if (count >= 2) return 2;
  return 1;
}

export function rfmMonetaryScore(amount: number): number {
  if (!Number.isFinite(amount) || amount < 0) return 1;
  if (amount >= 5000) return 5;
  if (amount >= 1000) return 4;
  if (amount >= 500) return 3;
  if (amount >= 100) return 2;
  return 1;
}

/** 0–100; higher means more likely to churn (stale last conversion). */
export function churnRiskScore(daysSinceLast: number): number {
  if (!Number.isFinite(daysSinceLast) || daysSinceLast < 0) return 100;
  return Math.min(100, Math.round((daysSinceLast / ACTIVE_WINDOW_DAYS) * 100));
}

export function buildPersonProfileProperties(
  row: AggregatedProfileRow,
  now: Date = new Date(),
): PersonProperties {
  const lastAt = row.last_approved_conversion_at
    ? new Date(row.last_approved_conversion_at)
    : null;
  const hasValidLastAt = !!lastAt && !Number.isNaN(lastAt.getTime());
  const daysSinceLast = hasValidLastAt
    ? Math.max(0, Math.floor((now.getTime() - lastAt!.getTime()) / 86_400_000))
    : ACTIVE_WINDOW_DAYS + 1;

  const r = rfmRecencyScore(daysSinceLast);
  const f = rfmFrequencyScore(row.approved_conversion_count_90d);
  const m = rfmMonetaryScore(row.approved_cashback_90d);

  const props: PersonProperties = {
    region: row.region,
    locale: row.locale === 'th' ? 'th' : row.locale === 'en' ? 'en' : undefined,
    // Band-only — never write the precise approved_cashback_90d amount itself.
    approved_cashback_90d_band: amountBand(row.approved_cashback_90d),
    lifetime_points_band: pointsBand(row.lifetime_points),
    approved_conversion_count_90d: row.approved_conversion_count_90d,
    last_approved_conversion_at: hasValidLastAt
      ? lastAt!.toISOString()
      : undefined,
    days_since_last_conversion: daysSinceLast,
    rfm_recency: r,
    rfm_frequency: f,
    rfm_monetary: m,
    rfm_segment: `${r}${f}${m}`,
    churn_risk_score: churnRiskScore(daysSinceLast),
    predicted_ltv_band: ltvBand(row.approved_cashback_90d),
  };

  for (const key of FORBIDDEN_PERSON_KEYS) {
    delete (props as Record<string, unknown>)[key];
  }

  return props;
}

@Injectable()
export class PersonProfileSyncService {
  private readonly logger = new Logger(PersonProfileSyncService.name);

  constructor(
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @Optional() private readonly erased?: ErasedMemberRegistry,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_5AM)
  async nightlyPersonProfileSync(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    if (!isPersonProfileSyncEnabled()) return;

    try {
      await this.runSync();
    } catch (error) {
      this.logger.error(
        `nightly person-profile sync failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /**
   * Aggregate RFM/LTV/churn for users with conversion activity in the last
   * 90 days who have granted product_analytics, then identify into PostHog.
   */
  async runSync(now: Date = new Date()): Promise<{ synced: number }> {
    const client = createPostHogClient({
      flushAt: 100,
      onError: (error) => {
        this.logger.warn(
          `PostHog person-profile client error: ${
            error instanceof Error ? error.message : 'Unknown error'
          }`,
        );
      },
    });

    if (!client) {
      this.logger.warn(
        'person-profile sync skipped: PostHog client unavailable',
      );
      return { synced: 0 };
    }

    try {
      const rows = await this.aggregateActiveProfiles(now);
      let synced = 0;
      let skippedErased = 0;

      for (const row of rows) {
        const distinctId = row._id?.toString?.();
        if (!distinctId) continue;

        // #6645: identify would re-create the person of a member who asked to
        // be erased. A registry failure throws and fails this run (it is tried
        // again tomorrow): it never identifies on a guess.
        if (this.erased && (await this.erased.has(distinctId))) {
          skippedErased += 1;
          continue;
        }

        const properties = buildPersonProfileProperties(row, now);
        this.assertNoForbiddenKeys(properties);
        this.identifyPerson(client, distinctId, properties);
        synced += 1;
      }

      await client.flush();
      this.logger.log(
        `person-profile sync completed synced=${synced} skipped_erased=${skippedErased}`,
      );
      return { synced };
    } finally {
      try {
        await client.shutdown(3_000);
      } catch {
        // shutdown rejection must not fail the cron
      }
    }
  }

  /** Exposed for tests — one $group pipeline with allowDiskUse. */
  async aggregateActiveProfiles(
    now: Date = new Date(),
  ): Promise<AggregatedProfileRow[]> {
    const since = new Date(now.getTime() - ACTIVE_WINDOW_DAYS * 86_400_000);

    const pipeline: PipelineStage[] = [
      {
        $match: {
          user_id: { $type: 'objectId' },
          datetime_conversion: { $gte: since },
          // Only approved conversions count as earned cashback — pending and
          // rejected rows must never inflate the "approved" aggregates below.
          // Matches every stored spelling: rows written before the ingest fold
          // still carry `paid`, which means the same thing as `approved`.
          conversion_status: approvedConversionStatusMongoMatch(),
        },
      },
      {
        $group: {
          _id: '$user_id',
          approved_conversion_count_90d: { $sum: 1 },
          approved_cashback_90d: { $sum: { $ifNull: ['$payout', 0] } },
          last_approved_conversion_at: { $max: '$datetime_conversion' },
        },
      },
      {
        $lookup: {
          from: 'points',
          let: { uid: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ['$user_id', '$$uid'] },
                    { $eq: ['$type', 'add'] },
                  ],
                },
              },
            },
            { $group: { _id: null, total: { $sum: '$point' } } },
          ],
          as: 'point_rows',
        },
      },
      {
        $lookup: {
          from: 'users',
          localField: '_id',
          foreignField: '_id',
          as: 'user_rows',
        },
      },
      {
        $lookup: {
          from: 'pdpa-consent',
          let: { uid: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ['$userId', '$$uid'] },
                method: { $ne: 'ACCOUNT_LINK' },
              },
            },
            { $sort: { createdAt: -1, _id: -1 } },
            { $limit: 1 },
          ],
          as: 'consent_rows',
        },
      },
      {
        $addFields: {
          lifetime_points: {
            $ifNull: [{ $arrayElemAt: ['$point_rows.total', 0] }, 0],
          },
          region: { $arrayElemAt: ['$user_rows.country', 0] },
          locale: { $arrayElemAt: ['$user_rows.locale', 0] },
          consent: { $arrayElemAt: ['$consent_rows', 0] },
          user_disabled: { $arrayElemAt: ['$user_rows.disabled', 0] },
          user_anonymized_at: {
            $arrayElemAt: ['$user_rows.anonymized_at', 0],
          },
        },
      },
      // PH-1.3: a disabled or already-anonymized account has no PII left to
      // profile and — for the anonymized case — a PostHog person-deletion job
      // may already be in flight for it, so re-identifying here would race
      // that deletion and resurrect the exact profile it is meant to remove.
      {
        $match: {
          user_disabled: { $ne: true },
          user_anonymized_at: null,
          'consent.purposes': {
            $elemMatch: {
              purposeCode: { $in: PRODUCT_ANALYTICS_ALIASES },
              granted: true,
            },
          },
        },
      },
      {
        $project: {
          _id: 1,
          approved_conversion_count_90d: 1,
          approved_cashback_90d: 1,
          last_approved_conversion_at: 1,
          lifetime_points: 1,
          region: 1,
          locale: 1,
        },
      },
    ];

    return this.conversionModel
      .aggregate<AggregatedProfileRow>(pipeline)
      .allowDiskUse(true)
      .exec();
  }

  private identifyPerson(
    client: PostHog,
    distinctId: string,
    properties: PersonProperties,
  ): void {
    client.identify({
      distinctId,
      properties: {
        $set: properties,
      },
    });
  }

  private assertNoForbiddenKeys(properties: PersonProperties): void {
    for (const key of FORBIDDEN_PERSON_KEYS) {
      if (Object.prototype.hasOwnProperty.call(properties, key)) {
        throw new Error(
          `person-profile sync refused forbidden person key: ${key}`,
        );
      }
    }
  }
}
