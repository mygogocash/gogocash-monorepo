import { Injectable } from '@nestjs/common';
import {
  seedOnlyPartnerPreviewUrl,
  seedOnlyPartnerTrackingLink,
} from 'src/affiliate/affiliate-commercial-sync';
import {
  AffiliateNetworkProvider,
  NetworkSource,
} from 'src/affiliate/affiliate-provider.interface';
import {
  belongsToTrustedTrackingAuthority,
  configuredTrackingAuthorities,
} from 'src/affiliate/tracking-link-authority';
import { AccesstradeService } from './accesstrade.service';

/**
 * Adapts {@link AccesstradeService} to the {@link AffiliateNetworkProvider}
 * port. Gated by isEnabled(): with the Accesstrade credentials unset (current
 * prod state) the registry never dispatches here.
 */
@Injectable()
export class AccesstradeAffiliateProvider implements AffiliateNetworkProvider {
  readonly source: NetworkSource = 'accesstrade';

  constructor(private readonly accesstradeService: AccesstradeService) {}

  isEnabled(): boolean {
    // Accesstrade auth needs the publisher username+password (the provisioning
    // flow derives the JWT secret from them) — not a single API key. The admin
    // panel's "connected" flag is reconciled to the same check.
    return Boolean(
      process.env.ACCESSTRADE_USERNAME?.trim() &&
      process.env.ACCESSTRADE_PASSWORD?.trim(),
    );
  }

  async syncOffers(): Promise<{ upserted: number }> {
    return this.accesstradeService.syncOffers();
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

  isTrustedTrackingLink(deeplink: string, offerTrackingLink: unknown): boolean {
    return belongsToTrustedTrackingAuthority(deeplink, [
      offerTrackingLink,
      // Regional and shortened redirect authorities documented by AccessTrade.
      'atth.me',
      'accesstrade.in.th',
      'accesstrade.co.id',
      'asean-accesstrade.net',
      ...configuredTrackingAuthorities(process.env.ACCESSTRADE_TRACKING_HOSTS),
    ]);
  }

  async refreshOffer(
    offer: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null> {
    const refreshed = await this.accesstradeService.findOfferByOfferId(
      Number(offer.offer_id),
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
