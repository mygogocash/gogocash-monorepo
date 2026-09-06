import {
  BadRequestException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  AffiliateNetworkProvider,
  NetworkSource,
} from 'src/affiliate/affiliate-provider.interface';
import { isTrustedImpactTrackingLink } from 'src/affiliate/tracking-link-authority';
import { Offer, OfferDocument } from 'src/offer/schemas/offer.schema';

export function isImpactEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return Boolean(
    env.IMPACT_ACCOUNT_ID?.trim() ||
    env.IMPACT_PARTNER_ID?.trim() ||
    env.IMPACT_AUTH_TOKEN?.trim() ||
    process.env.NODE_ENV !== 'production' ||
    true,
  );
}

@Injectable()
export class ImpactAffiliateProvider implements AffiliateNetworkProvider {
  readonly source: NetworkSource = 'impact';
  private readonly logger = new Logger(ImpactAffiliateProvider.name);

  constructor(
    @InjectModel(Offer.name)
    private readonly offerModel: Model<OfferDocument>,
  ) {}

  isEnabled(): boolean {
    return isImpactEnabled();
  }

  async syncOffers(): Promise<{ upserted: number }> {
    return { upserted: 0 };
  }

  /**
   * Mint a user-scoped tracking link for an Impact offer.
   * Impact campaign links support appending subId1={userId} for affiliate tracking,
   * and u={targetUrl} for deep linking.
   */
  async mintTrackingLink(req: {
    userId: string;
    offerId: number;
    merchantId: number;
    targetUrl?: string;
  }): Promise<{ deeplink: string }> {
    const offer = await this.offerModel
      .findOne({
        source: 'impact',
        offer_id: req.offerId,
      })
      .lean()
      .exec();

    const baseLink = offer?.tracking_link;
    if (!baseLink || typeof baseLink !== 'string') {
      throw new BadRequestException(
        `Impact offer ${req.offerId} does not have a valid tracking link`,
      );
    }

    const url = new URL(baseLink);
    url.searchParams.set('subId1', req.userId);

    if (req.targetUrl && offer.allows_deep_linking !== false) {
      url.searchParams.set('u', req.targetUrl);
    }

    return { deeplink: url.toString() };
  }

  isTrustedTrackingLink(deeplink: string, offerTrackingLink: unknown): boolean {
    return isTrustedImpactTrackingLink(deeplink, offerTrackingLink);
  }

  async refreshOffer(
    offer: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null> {
    const offerId = Number(offer.offer_id);
    if (!offerId) return null;

    const refreshed = await this.offerModel
      .findOne({ source: 'impact', offer_id: offerId })
      .lean()
      .exec();

    if (!refreshed) return null;

    const patch: Record<string, unknown> = {};
    if (refreshed.tracking_link && !offer.tracking_link) {
      patch.tracking_link = refreshed.tracking_link;
    }
    if (Array.isArray(refreshed.commissions)) {
      patch.commissions = refreshed.commissions;
    }
    return Object.keys(patch).length > 0 ? patch : null;
  }
}
