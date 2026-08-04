import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { getDomain } from 'tldts';
import { Offer } from 'src/offer/schemas/offer.schema';
import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';

import { AffiliateProviderRegistry } from './affiliate-provider.registry';
import { CreateTrackingLinkDto } from './dto/create-tracking-link.dto';

function normalizedHostname(value: string): string {
  return new URL(value).hostname.toLowerCase().replace(/^www\./, '');
}

/**
 * Short domains a merchant owns alongside its storefront, keyed by the
 * storefront's registrable domain.
 *
 * A share sheet hands the member a link on one of these rather than on the
 * storefront host, and a short domain is by construction not a suffix of the
 * storefront it points at — so the host test below can never accept one no
 * matter what the catalog stores in `preview_url`.
 *
 * This is a lookup, not a relaxation. An entry only adds hosts to an authority
 * the catalog already named for this offer, so it cannot make a merchant
 * reachable that the offer did not select, and it leaves the subdomain rules
 * below untouched. Extend it only for a domain confirmed to be merchant-owned.
 */
const MERCHANT_OWNED_ALIASES: ReadonlyMap<string, readonly string[]> = new Map([
  ['shopee.co.th', ['shp.ee']],
]);

function isMerchantOwnedAlias(
  candidateHost: string,
  authorityHost: string,
): boolean {
  const registrable = getDomain(authorityHost, { allowPrivateDomains: true });
  if (!registrable) return false;
  return MERCHANT_OWNED_ALIASES.get(registrable)?.includes(candidateHost)
    ? true
    : false;
}

/** A product host may equal or be a subdomain of the catalog-owned host. */
function belongsToAuthoritativeHost(
  candidate: string,
  authorities: readonly unknown[],
): boolean {
  const candidateHost = normalizedHostname(candidate);
  return authorities.some((authoritative) => {
    const safeAuthority = safeTrackingUrlOrNull(authoritative);
    if (!safeAuthority) return false;
    const authorityHost = normalizedHostname(safeAuthority);
    return (
      candidateHost === authorityHost ||
      candidateHost.endsWith(`.${authorityHost}`) ||
      isMerchantOwnedAlias(candidateHost, authorityHost)
    );
  });
}

function reviewedMerchantAuthorities(
  source: CreateTrackingLinkDto['source'],
  offer: Pick<Offer, 'merchant_domains' | 'preview_url'>,
): string[] {
  const configured = Array.isArray(offer.merchant_domains)
    ? offer.merchant_domains.flatMap((value) => {
        if (typeof value !== 'string') return [];
        const domain = value
          .trim()
          .toLowerCase()
          .replace(/^www\./, '');
        if (!/^[a-z0-9.-]+$/.test(domain) || domain.includes('..')) return [];
        const authority = safeTrackingUrlOrNull(`https://${domain}`);
        return authority ? [authority] : [];
      })
    : [];
  if (configured.length > 0) return configured;
  // Accesstrade preview_url historically held its run_tracking endpoint, not
  // the advertiser. Never trust that provider host as a merchant authority.
  return source === 'accesstrade' ? [] : [offer.preview_url];
}

@Injectable()
export class AffiliateTrackingService {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    private readonly providers: AffiliateProviderRegistry,
  ) {}

  async mintForUser(
    request: CreateTrackingLinkDto,
    userId: string,
  ): Promise<{ deeplink: string }> {
    const targetUrl = request.deeplink.trim()
      ? safeTrackingUrlOrNull(request.deeplink)
      : undefined;
    if (request.deeplink.trim() && !targetUrl) {
      throw new BadRequestException(
        'deeplink must be empty or a safe HTTP(S) URL',
      );
    }
    const sourceFilter: Record<string, unknown> =
      request.source === 'involve'
        ? {
            $or: [{ source: 'involve' }, { source: { $exists: false } }],
          }
        : { source: request.source };
    const offer = await this.offerModel
      .findOne({
        ...sourceFilter,
        offer_id: request.offer_id,
        merchant_id: request.merchant_id,
        disabled: { $ne: true },
        status: { $nin: ['pending_review', 'rejected'] },
        partner_availability: { $ne: 'unavailable' },
      })
      .select(
        'source offer_id merchant_id preview_url tracking_link merchant_domains',
      )
      .lean();
    if (!offer) {
      throw new BadRequestException('Affiliate offer is not available');
    }
    const storedTrackingLink = safeTrackingUrlOrNull(offer.tracking_link);
    // Current no-code coupons expose the catalog tracking link as their public
    // destination. Treat that exact server-owned value as a general mint, not
    // as a caller-selected merchant product URL (and never feed a provider
    // redirect back into the provider as its own target).
    const providerTargetUrl =
      targetUrl && storedTrackingLink === targetUrl ? undefined : targetUrl;
    if (
      providerTargetUrl &&
      !belongsToAuthoritativeHost(
        providerTargetUrl,
        reviewedMerchantAuthorities(request.source, offer),
      )
    ) {
      throw new BadRequestException(
        'deeplink host does not match the selected merchant',
      );
    }

    const provider = this.providers.providerFor(request.source);
    if (!provider || !provider.isEnabled()) {
      throw new ServiceUnavailableException(
        'Affiliate tracking is temporarily unavailable',
      );
    }

    const minted = await provider.mintTrackingLink({
      userId,
      offerId: Number(offer.offer_id),
      merchantId: Number(offer.merchant_id),
      targetUrl: providerTargetUrl,
    });
    const safe = safeTrackingUrlOrNull(minted.deeplink);
    if (!safe || !provider.isTrustedTrackingLink(safe, offer.tracking_link)) {
      throw new ServiceUnavailableException(
        'Affiliate provider returned an invalid tracking link',
      );
    }
    return { deeplink: safe };
  }
}
