import { Injectable, Logger } from '@nestjs/common';

import { AffiliateProviderRegistry } from 'src/affiliate/affiliate-provider.registry';
import { syncEnabledAffiliateProviders } from 'src/affiliate/affiliate-sync.util';
import { OfferPendingReviewAlertService } from 'src/ops-alert/offer-pending-review-alert.service';

import {
  AffiliateCatalogPort,
  type CatalogueCoverageRow,
} from './affiliate-catalog.port';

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

type CoverageAggRow = CatalogueCoverageRow;

/** #6402 Part 41: the coverage read goes through `AffiliateCatalogPort`. */
@Injectable()
export class AffiliateCatalogAdminService {
  private readonly logger = new Logger(AffiliateCatalogAdminService.name);

  constructor(
    private readonly port: AffiliateCatalogPort,
    private readonly registry: AffiliateProviderRegistry,
    private readonly pendingReviewAlerts: OfferPendingReviewAlertService,
  ) {}

  async coverage(): Promise<{ sources: CatalogSourceCoverage[] }> {
    const grouped = await this.port.coverageBySource();

    const bySource = new Map(
      grouped.map((row) => [String(row.source || 'involve'), row]),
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
