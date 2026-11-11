import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model } from 'mongoose';

import { AffiliateProviderRegistry } from 'src/affiliate/affiliate-provider.registry';
import { syncEnabledAffiliateProviders } from 'src/affiliate/affiliate-sync.util';
import { Offer } from 'src/offer/schemas/offer.schema';
import { OfferPendingReviewAlertService } from 'src/ops-alert/offer-pending-review-alert.service';

const COVERAGE_SOURCES = [
  'involve',
  'optimise',
  'accesstrade',
  'impact',
  'manual',
] as const;

export type CatalogSourceCoverage = {
  source: (typeof COVERAGE_SOURCES)[number] | string;
  enabled: boolean;
  total: number;
  approved: number;
  pending_review: number;
  rejected: number;
  last_synced_at: string | null;
};

type CoverageAggRow = {
  _id: string;
  total: number;
  approved: number;
  pending_review: number;
  rejected: number;
  last_synced_at?: Date | string | null;
};

@Injectable()
export class AffiliateCatalogAdminService {
  private readonly logger = new Logger(AffiliateCatalogAdminService.name);

  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    private readonly registry: AffiliateProviderRegistry,
    private readonly pendingReviewAlerts: OfferPendingReviewAlertService,
  ) {}

  async coverage(): Promise<{ sources: CatalogSourceCoverage[] }> {
    const grouped = (await this.offerModel.aggregate<CoverageAggRow>([
      {
        $group: {
          _id: mongoose.trusted({
            $cond: [
              {
                $or: [{ $eq: ['$source', null] }, { $eq: ['$source', ''] }],
              },
              'involve',
              '$source',
            ],
          }),
          total: mongoose.trusted({ $sum: 1 }),
          approved: mongoose.trusted({
            $sum: {
              $cond: [
                {
                  $and: [
                    { $ne: ['$status', 'pending_review'] },
                    { $ne: ['$status', 'rejected'] },
                  ],
                },
                1,
                0,
              ],
            },
          }),
          pending_review: mongoose.trusted({
            $sum: {
              $cond: [{ $eq: ['$status', 'pending_review'] }, 1, 0],
            },
          }),
          rejected: mongoose.trusted({
            $sum: {
              $cond: [{ $eq: ['$status', 'rejected'] }, 1, 0],
            },
          }),
          last_synced_at: mongoose.trusted({ $max: '$partner_last_synced_at' }),
        },
      },
    ])) as CoverageAggRow[];

    const bySource = new Map(
      grouped.map((row) => [String(row._id || 'involve'), row]),
    );
    const sources: CatalogSourceCoverage[] = [];
    const seen = new Set<string>();

    for (const source of COVERAGE_SOURCES) {
      seen.add(source);
      sources.push(this.presentSource(source, bySource.get(source)));
    }
    for (const [source, row] of bySource) {
      if (seen.has(source)) continue;
      sources.push(this.presentSource(source, row));
    }
    return { sources };
  }

  async syncNow() {
    const report = await syncEnabledAffiliateProviders(
      this.registry,
      this.logger,
      this.pendingReviewAlerts,
    );
    const coverage = await this.coverage();
    return { ...report, coverage: coverage.sources };
  }

  private presentSource(
    source: string,
    row: CoverageAggRow | undefined,
  ): CatalogSourceCoverage {
    const provider = this.registry.providerFor(source);
    return {
      source,
      enabled: provider ? provider.isEnabled() : false,
      total: row?.total ?? 0,
      approved: row?.approved ?? 0,
      pending_review: row?.pending_review ?? 0,
      rejected: row?.rejected ?? 0,
      last_synced_at: toIso(row?.last_synced_at),
    };
  }
}

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
