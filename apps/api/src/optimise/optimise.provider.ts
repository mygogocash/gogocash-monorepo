import { Injectable, Optional } from '@nestjs/common';
import {
  seedOnlyPartnerPreviewUrl,
  seedOnlyPartnerTrackingLink,
} from 'src/affiliate/affiliate-commercial-sync';
import {
  AffiliateNetworkProvider,
  NetworkSource,
  offerLookupOptions,
  type CatalogueSyncOptions,
  type RefreshOfferOptions,
} from 'src/affiliate/affiliate-provider.interface';
import { CatalogueAutoReturnService } from 'src/affiliate/catalogue-auto-return.service';
import { isTrustedOptimiseTrackingLink } from 'src/affiliate/tracking-link-authority';
import { OptimiseService } from './optimise.service';

/**
 * Adapts {@link OptimiseService} to the {@link AffiliateNetworkProvider} port,
 * mirroring {@link InvolveAffiliateProvider}. The provider owns the port shape
 * (patch-building, deeplink normalization); the service owns HTTP + Mongo.
 *
 * `isEnabled()` gates dispatch: API key AND contact id must both be set.
 * An API key without a contact id used to look enabled and then throw
 * mid-sync on the worker.
 */
/** API key alone is not enough — sync/mint both need the publisher contact id. */
export function isOptimiseEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return Boolean(
    env.OPTIMISE_API_KEY?.trim() && env.OPTIMISE_CONTACT_ID?.trim(),
  );
}

@Injectable()
export class OptimiseAffiliateProvider implements AffiliateNetworkProvider {
  readonly source: NetworkSource = 'optimise';

  constructor(
    private readonly optimiseService: OptimiseService,
    // #3112: Optimise link probe + auto-return after sync. Optional for
    // hand-built specs; affiliate.module.spec asserts the service is registered.
    @Optional() private readonly autoReturn?: CatalogueAutoReturnService,
  ) {}

  isEnabled(): boolean {
    return isOptimiseEnabled();
  }

  async syncOffers(
    options?: CatalogueSyncOptions,
  ): Promise<{ upserted: number }> {
    const result = await this.optimiseService.syncOffers(options);
    // #3112: bring back hidden Optimise programmes this list has again whose
    // link opens the shop (report-only until CATALOGUE_AUTO_RETURN_ENABLED=1).
    // Never throws.
    if (this.autoReturn) {
      await this.autoReturn.returnRelistedOptimise(result.feedRows);
    }
    return { upserted: result.upserted };
  }

  async mintTrackingLink(req: {
    userId: string;
    offerId: number;
    merchantId: number;
    targetUrl?: string;
  }): Promise<{ deeplink: string }> {
    const doc = await this.optimiseService.createTrackingLink({
      userId: req.userId,
      offerId: req.offerId,
      merchantId: req.merchantId,
      targetUrl: req.targetUrl ?? '',
    });
    return { deeplink: (doc as { deeplink?: string } | null)?.deeplink ?? '' };
  }

  /**
   * #3054: the observe-only read the Shop now page fallback uses. It is not the
   * poll contract, so Optimise's mint keeps its blocking contract.
   */
  async readCachedDestinationLink(req: {
    userId: string;
    offerId: number;
    merchantId: number;
    targetUrl?: string;
  }): Promise<{ deeplink: string; recordTap?: () => void } | null> {
    return this.optimiseService.readCachedDestinationLink({
      userId: req.userId,
      offerId: req.offerId,
      merchantId: req.merchantId,
      targetUrl: req.targetUrl ?? '',
    });
  }

  isTrustedTrackingLink(deeplink: string, offerTrackingLink: unknown): boolean {
    return isTrustedOptimiseTrackingLink(deeplink, offerTrackingLink);
  }

  async refreshOffer(
    offer: Record<string, unknown>,
    options?: RefreshOfferOptions,
  ): Promise<Record<string, unknown> | null> {
    const refreshed = await this.optimiseService.findOfferByOfferId(
      Number(offer.offer_id),
      ...offerLookupOptions(options),
    );
    if (!refreshed) {
      return null;
    }

    const patch: Record<string, unknown> = {};
    if (Array.isArray(refreshed.commissions)) {
      patch.commissions = refreshed.commissions;
    }
    // #1331 — seed-once: admin-authored tracking_link is not overwritten on a
    // refresh; the partner value only fills an offer that has none.
    Object.assign(
      patch,
      seedOnlyPartnerTrackingLink(offer, refreshed.tracking_link),
    );
    // #1516 — preview_url is a routing authority and is seeded on the same
    // terms: it fills a row that has none and never overwrites one.
    Object.assign(
      patch,
      seedOnlyPartnerPreviewUrl(offer, refreshed.preview_url),
    );
    if (typeof refreshed.commission_tracking === 'string') {
      patch.commission_tracking = refreshed.commission_tracking;
    }
    return Object.keys(patch).length === 0 ? null : patch;
  }
}
