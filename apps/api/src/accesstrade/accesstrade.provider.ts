import { Injectable } from '@nestjs/common';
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
import {
  ACCESSTRADE_TRUSTED_TRACKING_HOSTS,
  belongsToTrustedTrackingAuthority,
  configuredTrackingAuthorities,
} from 'src/affiliate/tracking-link-authority';
import { AccesstradeService } from './accesstrade.service';

/**
 * Adapts {@link AccesstradeService} to the {@link AffiliateNetworkProvider}
 * port. Gated by isEnabled(): username, password, AND site id must all be set.
 */
/** Publisher identity required to mint AND to sync. Site id empty → `/sites//campaigns`. */
export function isAccesstradeEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return Boolean(
    env.ACCESSTRADE_USERNAME?.trim() &&
    env.ACCESSTRADE_PASSWORD?.trim() &&
    env.ACCESSTRADE_SITE_ID?.trim(),
  );
}

@Injectable()
export class AccesstradeAffiliateProvider implements AffiliateNetworkProvider {
  readonly source: NetworkSource = 'accesstrade';

  /** #3111 — only a custom creative (which needs a landing page) carries the member's uid. */
  readonly memberTagNeedsLandingUrl = true;

  constructor(private readonly accesstradeService: AccesstradeService) {}

  isEnabled(): boolean {
    return isAccesstradeEnabled();
  }

  async syncOffers(
    options?: CatalogueSyncOptions,
  ): Promise<{ upserted: number }> {
    return this.accesstradeService.syncOffers(options);
  }

  async mintTrackingLink(req: {
    userId: string;
    offerId: number;
    merchantId: number;
    targetUrl?: string;
  }): Promise<{ deeplink: string }> {
    const doc = await this.accesstradeService.createTrackingLink({
      userId: req.userId,
      offerId: req.offerId,
      merchantId: req.merchantId,
      targetUrl: req.targetUrl ?? '',
    });
    return { deeplink: (doc as { deeplink?: string } | null)?.deeplink ?? '' };
  }

  /**
   * #3054: the observe-only read the Shop now page fallback uses. It is not the
   * poll contract, so AccessTrade's mint keeps its blocking contract.
   */
  async readCachedDestinationLink(req: {
    userId: string;
    offerId: number;
    merchantId: number;
    targetUrl?: string;
  }): Promise<{ deeplink: string; recordTap?: () => void } | null> {
    return this.accesstradeService.readCachedDestinationLink(req);
  }

  isTrustedTrackingLink(deeplink: string, offerTrackingLink: unknown): boolean {
    return belongsToTrustedTrackingAuthority(deeplink, [
      offerTrackingLink,
      // Regional and shortened redirect authorities documented by AccessTrade.
      ...ACCESSTRADE_TRUSTED_TRACKING_HOSTS,
      ...configuredTrackingAuthorities(process.env.ACCESSTRADE_TRACKING_HOSTS),
    ]);
  }

  async refreshOffer(
    offer: Record<string, unknown>,
    options?: RefreshOfferOptions,
  ): Promise<Record<string, unknown> | null> {
    const refreshed = await this.accesstradeService.findOfferByOfferId(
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
