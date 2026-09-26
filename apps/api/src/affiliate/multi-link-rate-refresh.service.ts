import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  Offer,
  OfferDocument,
  type OfferSource,
} from 'src/offer/schemas/offer.schema';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import { buildManagedAffiliateRefreshPatch } from './affiliate-commercial-sync';
import { AffiliateProviderRegistry } from './affiliate-provider.registry';
import { multiLinkBrands, type MultiLinkCandidate } from './multi-link-brands';

export interface MultiLinkRefreshReport {
  /** Shop-and-country pairs with more than one live partner link. */
  brands: number;
  /** Distinct links refreshed (a link can serve several countries). */
  links: number;
  succeeded: number;
  failed: Array<{
    offerId: string;
    source: string;
    name: string;
    code: string;
  }>;
}

type RefreshFailure =
  | 'provider_not_configured'
  | 'provider_no_confirmed_commercial_data'
  | 'provider_request_failed'
  | 'save_failed';

const PARTNER_SOURCES: OfferSource[] = ['involve', 'optimise', 'accesstrade'];

/**
 * Daily rate refresh for shops with more than one live partner link — the
 * inputs a partner auto-pick compares. Each link is refreshed through its own
 * partner's single-link lookup and the outcome is saved on the link
 * (`partner_last_synced_at` / `_state` / `_error`), so a report can say which
 * links are fresh and which failed, and why. The full monthly catalogue sync
 * is unchanged.
 */
@Injectable()
export class MultiLinkRateRefreshService {
  private readonly logger = new Logger(MultiLinkRateRefreshService.name);

  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<OfferDocument>,
    private readonly providers: AffiliateProviderRegistry,
  ) {}

  async refreshAll(now = new Date()): Promise<MultiLinkRefreshReport> {
    const candidates = (await this.offerModel
      .find({ ...ACTIVE_OFFER_FILTER, source: { $in: PARTNER_SOURCES } })
      .lean()
      .exec()) as unknown as MultiLinkCandidate[];
    const brands = multiLinkBrands(candidates);
    const links = [
      ...new Map(
        brands.flatMap((brand) => brand.offers).map((o) => [String(o._id), o]),
      ).values(),
    ];

    const failed: MultiLinkRefreshReport['failed'] = [];
    for (const link of links) {
      const code = await this.refreshLink(link, now);
      if (code) {
        failed.push({
          offerId: String(link._id),
          source: String(link.source),
          name: String(link.offer_name_display || link.offer_name || ''),
          code,
        });
      }
    }

    const report = {
      brands: brands.length,
      links: links.length,
      succeeded: links.length - failed.length,
      failed,
    };
    this.logger.log(
      `Multi-link rate refresh: brands=${report.brands} links=${report.links} ` +
        `succeeded=${report.succeeded} failed=${failed.length}` +
        failed.map((f) => ` ${f.source}:${f.offerId}=${f.code}`).join(''),
    );
    return report;
  }

  /** Refreshes and saves one link; returns the failure code, or null. */
  private async refreshLink(
    link: MultiLinkCandidate,
    now: Date,
  ): Promise<RefreshFailure | null> {
    const outcome = await this.fetchRates(link, now);
    const patch =
      'patch' in outcome
        ? outcome.patch
        : {
            partner_last_synced_at: now,
            partner_last_sync_state: 'failed',
            partner_last_sync_error: outcome.failure,
          };
    try {
      await this.offerModel
        .updateOne({ _id: link._id }, { $set: patch })
        .exec();
    } catch (error) {
      this.logger.error(
        `Rate refresh ${String(link.source)}:${String(link._id)} not saved: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return 'save_failed';
    }
    return 'failure' in outcome ? outcome.failure : null;
  }

  /** Asks the link's own partner for its current rates. */
  private async fetchRates(
    link: MultiLinkCandidate,
    now: Date,
  ): Promise<{ patch: Record<string, unknown> } | { failure: RefreshFailure }> {
    const provider = this.providers.providerFor(String(link.source));
    if (!provider || !provider.isEnabled()) {
      return { failure: 'provider_not_configured' };
    }
    try {
      const refreshed = await provider.refreshOffer(
        link as unknown as Record<string, unknown>,
      );
      if (!refreshed)
        return { failure: 'provider_no_confirmed_commercial_data' };
      // Rates only. Whether a link is shown is owned by the catalogue sync,
      // tracking liveness and the mint circuit; like the monthly sync, a rate
      // refresh never revives a link they hid.
      const { partner_availability: _shown, ...patch } =
        buildManagedAffiliateRefreshPatch(refreshed, now);
      return { patch };
    } catch (error) {
      // Provider adapters keep credentials out of their errors; keep only the
      // message in the log, and only the code on the link.
      this.logger.warn(
        `Rate refresh ${String(link.source)}:${String(link._id)} failed: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return { failure: 'provider_request_failed' };
    }
  }
}
