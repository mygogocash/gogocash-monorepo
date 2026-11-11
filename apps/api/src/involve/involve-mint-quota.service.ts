import {
  Injectable,
  Logger,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';

import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { Deeplink, XTRA_CLICK_SOURCE } from './schemas/deeplink.schema';
import {
  INVOLVE_MINT_QUOTA_RATIONED_CODE,
  INVOLVE_MINT_QUOTA_RATIONED_MESSAGE,
  classifyInvolveMintTier,
  involveMintQuotaWarns,
  involveMintQuotaWindowStart,
  readInvolveMintQuotaPolicy,
  shouldRationInvolveMint,
  type InvolveMintQuotaPolicy,
  type InvolveMintQuotaTier,
} from './involve-mint-quota.policy';

export type InvolveMintQuotaSnapshot = {
  readonly cap: number;
  readonly used: number;
  readonly used_pct: number;
  readonly warn_pct: number;
  readonly high_water_pct: number;
  readonly rationing: boolean;
  readonly window_days: number;
  readonly floors: Readonly<Record<InvolveMintQuotaTier, number>>;
  readonly used_by_tier: Readonly<Record<InvolveMintQuotaTier, number>>;
};

/** Rows that spend Involve mint quota. Xtra clicks are not mints. */
export const INVOLVE_MINT_QUOTA_MATCH = {
  source: mongoose.trusted({ $ne: XTRA_CLICK_SOURCE }),
} as const;

@Injectable()
export class InvolveMintQuotaService {
  private readonly logger = new Logger(InvolveMintQuotaService.name);

  constructor(
    @InjectModel(Deeplink.name) private readonly deeplinkModel: Model<Deeplink>,
    private readonly opsAlerts: OpsAlertService,
  ) {}

  policy(): InvolveMintQuotaPolicy {
    return readInvolveMintQuotaPolicy();
  }

  async snapshot(): Promise<InvolveMintQuotaSnapshot> {
    const policy = this.policy();
    const { usedTotal, usedByTier } = await this.rollingUsage(policy);
    const usedPct =
      policy.cap > 0 ? Math.round((usedTotal / policy.cap) * 1000) / 10 : 0;
    return {
      cap: policy.cap,
      used: usedTotal,
      used_pct: usedPct,
      warn_pct: policy.warnPct,
      high_water_pct: policy.highWaterPct,
      rationing:
        policy.cap > 0 && usedTotal >= (policy.cap * policy.highWaterPct) / 100,
      window_days: policy.windowDays,
      floors: policy.floorPct,
      used_by_tier: usedByTier,
    };
  }

  /**
   * Call only on an Involve cache MISS — a hit does not spend quota.
   * Does not fence a reservation; a refusal is not a provider rejection.
   */
  async assertAllows(userId: string, merchantId: number): Promise<void> {
    const policy = this.policy();
    if (policy.cap <= 0) return;

    const { usedTotal, usedByTier } = await this.rollingUsage(policy);
    await this.warnIfNeeded(policy, usedTotal);

    const merchants = await this.deeplinkModel.distinct('merchant_id', {
      user_id: new Types.ObjectId(userId),
      ...INVOLVE_MINT_QUOTA_MATCH,
    });
    const alreadyHasBrand = merchants.some(
      (id) => Number(id) === Number(merchantId),
    );
    const including = alreadyHasBrand ? merchants.length : merchants.length + 1;
    const thisTier = classifyInvolveMintTier(Math.max(including, 1));

    if (
      shouldRationInvolveMint({
        policy,
        usedTotal,
        usedByTier,
        thisTier,
      })
    ) {
      this.logger.warn(
        `Involve mint quota rationed (used=${usedTotal}/${policy.cap} tier=${thisTier})`,
      );
      throw new UnprocessableEntityException({
        message: INVOLVE_MINT_QUOTA_RATIONED_MESSAGE,
        code: INVOLVE_MINT_QUOTA_RATIONED_CODE,
      });
    }
  }

  private windowStart(policy: InvolveMintQuotaPolicy): Date {
    return involveMintQuotaWindowStart(policy);
  }

  private async rollingUsage(policy: InvolveMintQuotaPolicy): Promise<{
    usedTotal: number;
    usedByTier: Record<InvolveMintQuotaTier, number>;
  }> {
    const since = this.windowStart(policy);
    const [windowRows, allTimeBrands] = await Promise.all([
      this.deeplinkModel
        .find({
          ...INVOLVE_MINT_QUOTA_MATCH,
          createdAt: mongoose.trusted({ $gte: since }),
        })
        .select('user_id')
        .lean(),
      this.deeplinkModel.aggregate<{ _id: Types.ObjectId; n: number }>([
        { $match: INVOLVE_MINT_QUOTA_MATCH },
        {
          $group: {
            _id: '$user_id',
            merchants: mongoose.trusted({ $addToSet: '$merchant_id' }),
          },
        },
        { $project: { n: mongoose.trusted({ $size: '$merchants' }) } },
      ]),
    ]);

    const brandCountByUser = new Map<string, number>();
    for (const row of allTimeBrands) {
      brandCountByUser.set(String(row._id), row.n);
    }

    const usedByTier: Record<InvolveMintQuotaTier, number> = {
      new: 0,
      regular: 0,
      top: 0,
    };
    for (const row of windowRows) {
      const brands = brandCountByUser.get(String(row.user_id)) ?? 1;
      usedByTier[classifyInvolveMintTier(brands)] += 1;
    }

    return {
      usedTotal: windowRows.length,
      usedByTier,
    };
  }

  private async warnIfNeeded(
    policy: InvolveMintQuotaPolicy,
    usedTotal: number,
  ): Promise<void> {
    if (!involveMintQuotaWarns({ policy, usedTotal })) return;
    const day = new Date().toISOString().slice(0, 10);
    await this.opsAlerts.dispatch({
      event: 'ops.affiliate.involve_mint_quota_warn',
      occurrenceId: `involve-mint-quota-warn:${day}`,
      vars: {
        count: String(usedTotal),
        reference: String(policy.cap),
        occurredAt: new Date().toISOString(),
      },
    });
  }
}
