import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import { Types } from 'mongoose';

import { AnalyticsService } from '../analytics/analytics.service';
import { InvolveService } from '../involve/involve.service';
import { INVOLVE_CAMPAIGN_SOURCE } from './schemas/involve-campaign.schema';
import { INVOLVE_SHOP_SOURCE } from './schemas/involve-shop.schema';
import { InvolveXtraPort } from './involve-xtra.port';
import {
  type CampaignRow,
  mapCampaignRow,
  mapShopeeXtraRow,
  type ShopeeXtraRow,
} from './involve-xtra.mappers';
import { XTRA_MARKET_COUNTRY } from './involve-xtra.markets';

const INVOLVE_ENDPOINT = 'https://api.involve.asia/api';
// REQ-CFG-2 — explicit per-request timeout (the existing sync calls have none).
const XTRA_TIMEOUT_MS = 15_000;
// Backoff steps on HTTP 429 (REQ-SYNC-6).
const RATE_LIMIT_BACKOFF_MS = [250, 500, 1000];
// Safety cap so a malformed envelope can never loop forever.
const MAX_PAGES = 100;

export interface XtraSyncSummary {
  source: string;
  pages: number;
  fetched: number;
  upserted: number;
  skipped: number;
  softDeleted: number;
}

/**
 * Markets the Xtra syncs pull (M2, SEA expansion): comma-separated ISO-2 in
 * `INVOLVE_XTRA_MARKETS`, default TH — replacing the hardcoded 'Thailand'
 * filter literals. Unknown codes are dropped with a warning rather than
 * failing the sync; an empty result falls back to Thailand so a typo'd
 * variable can never stop the existing market's catalog.
 */
export function resolveXtraMarketCountries(
  env: NodeJS.ProcessEnv = process.env,
  warn: (message: string) => void = () => undefined,
): string[] {
  const raw = String(env.INVOLVE_XTRA_MARKETS ?? 'TH');
  const countries: string[] = [];
  for (const token of raw.split(',')) {
    const iso2 = token.trim().toUpperCase();
    if (!iso2) continue;
    const country = XTRA_MARKET_COUNTRY[iso2];
    if (!country) {
      warn(`INVOLVE_XTRA_MARKETS: unknown market '${token.trim()}' ignored`);
      continue;
    }
    if (!countries.includes(country)) countries.push(country);
  }
  return countries.length > 0 ? countries : ['Thailand'];
}

/** Upsert key filter for a synced Involve shop row. */
export function buildXtraShopUpsertFilter(
  source: string,
  shopId: number,
): Record<string, unknown> {
  return { source, shopId };
}

/** Upsert key filter for a synced Involve campaign row. */
export function buildXtraCampaignUpsertFilter(
  source: string,
  campaignBannerId: number,
): Record<string, unknown> {
  return { source, campaignBannerId };
}

/** Soft-delete sweep filter for active Xtra shops absent from the feed. */
export function buildXtraShopSweepFilter(
  seenShopIds: number[],
): Record<string, unknown> {
  return {
    source: INVOLVE_SHOP_SOURCE,
    shopId: { $nin: seenShopIds },
    active: true,
  };
}

/** Soft-delete sweep filter for active Xtra campaigns absent from the feed. */
export function buildXtraCampaignSweepFilter(
  seenIds: number[],
): Record<string, unknown> {
  return {
    source: INVOLVE_CAMPAIGN_SOURCE,
    campaignBannerId: { $nin: seenIds },
    active: true,
  };
}

/** Parent Offer lookup filter by canonical or display name (+ optional country). */
export function buildXtraOfferResolveFilter(
  parentOfferName: string,
  country: string | undefined,
): Record<string, unknown> {
  const filter: Record<string, unknown> = {
    $or: [
      { offer_name: parentOfferName },
      { offer_name_display: parentOfferName },
    ],
  };
  if (country) filter.countries = new RegExp(country, 'i');
  return filter;
}

interface InvolveEnvelope<T> {
  data?: {
    page?: number;
    limit?: number;
    count?: number;
    nextPage?: number | null;
    data?: T[];
  };
}

// #586 REQ-SYNC-1 — deliberately NOT on the AffiliateNetworkProvider port (that
// port is offers/mint/refresh only). Standalone service; reuses InvolveService's
// token cache for auth (REQ-CFG-1).
@Injectable()
export class CommissionsXtraSyncService {
  private readonly logger = new Logger(CommissionsXtraSyncService.name);

  constructor(
    private readonly store: InvolveXtraPort,
    private readonly involve: InvolveService,
    private readonly analytics: AnalyticsService,
  ) {}

  /** REQ-SYNC-1 — Shopee Commission Xtra shops (configured markets, M2). */
  async syncShopeeXtra(): Promise<XtraSyncSummary> {
    const now = new Date();
    const markets = resolveXtraMarketCountries(process.env, (message) =>
      this.logger.warn(message),
    );

    // Aggregate seen ids ACROSS markets before the soft-delete sweep — the
    // sweep is source-wide ($nin over every active shop), so sweeping after
    // a single market's pull would deactivate every other market's catalog.
    const seenShopIds: number[] = [];
    let pages = 0;
    let fetched = 0;
    let upserted = 0;
    let skipped = 0;
    for (const country of markets) {
      const page = await this.fetchAllPages<ShopeeXtraRow>('/shopeextra/all', {
        filters: { country, sort_type: 'default' },
        limit: 200,
      });
      pages += page.pages;
      fetched += page.rows.length;
      for (const raw of page.rows) {
        const mapped = mapShopeeXtraRow(raw);
        if (!mapped) {
          skipped += 1;
          continue;
        }
        const offerId = await this.resolveOfferId(
          mapped.parentOfferName,
          mapped.country,
        );
        await this.store.upsertShop(
          buildXtraShopUpsertFilter(mapped.source, mapped.shopId),
          { $set: { ...mapped, offerId, active: true, syncedAt: now } },
          true,
        );
        seenShopIds.push(mapped.shopId);
        upserted += 1;
      }
    }

    const softDeleted = await this.softDeleteMissingShops(seenShopIds, now);
    const summary: XtraSyncSummary = {
      source: INVOLVE_SHOP_SOURCE,
      pages,
      fetched,
      upserted,
      skipped,
      softDeleted,
    };
    await this.emitSummary(summary);
    return summary;
  }

  /** REQ-SYNC-2 — voucher campaigns (coupons only, configured markets M2). */
  async syncCampaigns(): Promise<XtraSyncSummary> {
    const now = new Date();
    const markets = resolveXtraMarketCountries(process.env, (message) =>
      this.logger.warn(message),
    );

    // Same cross-market aggregation as syncShopeeXtra: the soft-delete sweep
    // is source-wide, so it may only run once with every market's ids.
    const seenIds: number[] = [];
    let pages = 0;
    let fetched = 0;
    let upserted = 0;
    let skipped = 0;
    for (const country of markets) {
      const page = await this.fetchAllPages<CampaignRow>('/campaigns/all', {
        filters: { coupons_only: true, country },
        limit: 100,
      });
      pages += page.pages;
      fetched += page.rows.length;
      for (const raw of page.rows) {
        // #1912 — stamp the market this page was pulled for. The provider row
        // carries no country, so this request filter is the only place the
        // market is known; without it every market's vouchers become one
        // undifferentiated pool and VN/PH rows serve on the TH deal surface.
        const mapped = mapCampaignRow(raw, country);
        if (!mapped) {
          skipped += 1;
          continue;
        }
        const offerId = await this.resolveOfferId(mapped.offerName, undefined);
        await this.store.upsertCampaign(
          buildXtraCampaignUpsertFilter(mapped.source, mapped.campaignBannerId),
          { $set: { ...mapped, offerId, active: true, syncedAt: now } },
          true,
        );
        seenIds.push(mapped.campaignBannerId);
        upserted += 1;
      }
    }

    const softDeleted = await this.softDeleteMissingCampaigns(seenIds, now);
    const summary: XtraSyncSummary = {
      source: INVOLVE_CAMPAIGN_SOURCE,
      pages,
      fetched,
      upserted,
      skipped,
      softDeleted,
    };
    await this.emitSummary(summary);
    return summary;
  }

  // REQ-SYNC-4 — only run the soft-delete sweep when the sync returned rows;
  // an empty feed (transient upstream hiccup) must NOT disable the whole set.
  private async softDeleteMissingShops(
    seenShopIds: number[],
    now: Date,
  ): Promise<number> {
    if (seenShopIds.length === 0) {
      this.logger.warn(
        'shopeextra sync returned 0 shops; skipping soft-delete sweep (empty-guard)',
      );
      return 0;
    }
    return this.store.softDeleteShops(
      buildXtraShopSweepFilter(seenShopIds),
      { $set: { active: false, syncedAt: now } },
    );
  }

  private async softDeleteMissingCampaigns(
    seenIds: number[],
    now: Date,
  ): Promise<number> {
    if (seenIds.length === 0) {
      this.logger.warn(
        'campaigns sync returned 0 rows; skipping soft-delete sweep (empty-guard)',
      );
      return 0;
    }
    return this.store.softDeleteCampaigns(
      buildXtraCampaignSweepFilter(seenIds),
      { $set: { active: false, syncedAt: now } },
    );
  }

  // REQ-DM-3 — resolve the parent Offer's ObjectId by name (+ country when known).
  // Returns null when no Offer matches; the row is still stored.
  private async resolveOfferId(
    parentOfferName: string | undefined,
    country: string | undefined,
  ): Promise<Types.ObjectId | null> {
    if (!parentOfferName) return null;
    const hex = await this.store.resolveOfferObjectId(
      buildXtraOfferResolveFilter(parentOfferName, country),
    );
    return hex ? new Types.ObjectId(hex) : null;
  }

  private async fetchAllPages<T>(
    path: string,
    body: Record<string, unknown>,
  ): Promise<{ rows: T[]; pages: number }> {
    const rows: T[] = [];
    let page = 1;
    let pages = 0;
    while (pages < MAX_PAGES) {
      const envelope = await this.postWithAuth<InvolveEnvelope<T>>(path, {
        ...body,
        page,
      });
      pages += 1;
      const batch = envelope?.data?.data ?? [];
      rows.push(...batch);
      const nextPage = envelope?.data?.nextPage;
      if (!nextPage || batch.length === 0) break;
      page = nextPage;
    }
    return { rows, pages };
  }

  // POST with Bearer auth; one 401 re-auth retry + 429 backoff (REQ-SYNC-6).
  private async postWithAuth<T>(
    path: string,
    body: Record<string, unknown>,
  ): Promise<T> {
    let token = await this.involve.getAccessToken();
    let reauthed = false;
    for (let attempt = 0; ; attempt += 1) {
      try {
        const res = await axios.post(`${INVOLVE_ENDPOINT}${path}`, body, {
          headers: { Authorization: `Bearer ${token}` },
          timeout: XTRA_TIMEOUT_MS,
        });
        return res.data as T;
      } catch (error) {
        const status = (error as { response?: { status?: number } }).response
          ?.status;
        if (status === 401 && !reauthed) {
          reauthed = true;
          token = (await this.involve.signIn()).data.token;
          continue;
        }
        if (status === 429 && attempt < RATE_LIMIT_BACKOFF_MS.length) {
          await this.sleep(RATE_LIMIT_BACKOFF_MS[attempt]);
          continue;
        }
        throw error;
      }
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // REQ-OBS-2 — structured completion summary; a zero-row run is flagged.
  private async emitSummary(summary: XtraSyncSummary): Promise<void> {
    if (summary.fetched === 0) {
      this.logger.warn(
        `involve-xtra sync ${summary.source}: 0 rows fetched over ${summary.pages} page(s)`,
      );
    } else {
      this.logger.log(
        `involve-xtra sync ${summary.source}: fetched=${summary.fetched} upserted=${summary.upserted} skipped=${summary.skipped} softDeleted=${summary.softDeleted} pages=${summary.pages}`,
      );
    }
    try {
      await this.analytics.capture(
        'involve_xtra_sync',
        { platform: 'api', anonymousId: 'system:involve-xtra' },
        {
          source: summary.source,
          pages: summary.pages,
          fetched: summary.fetched,
          upserted: summary.upserted,
          skipped: summary.skipped,
          soft_deleted: summary.softDeleted,
        },
      );
    } catch (error) {
      this.logger.warn(
        `involve-xtra sync analytics capture failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
