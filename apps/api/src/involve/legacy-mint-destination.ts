import {
  BadRequestException,
  UnprocessableEntityException,
} from '@nestjs/common';

import {
  belongsToAuthoritativeHost,
  reviewedMerchantAuthorities,
} from 'src/affiliate/merchant-authorities';
import {
  AFFILIATE_DESTINATION_UNVERIFIED_CODE,
  isUnverifiedProductDeeplinkRequest,
} from 'src/affiliate/product-deeplink-policy';
import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';
import type { Offer } from 'src/offer/schemas/offer.schema';

import type { CreateAffiliateDto } from './dto/create-involve.dto';
import type { InvolveReadPort } from './involve-read.port';

function isPositiveId(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

/**
 * #2835: the legacy POST /involve/create-affiliate refuses what the member
 * mint (POST /affiliate/tracking-link, resolveMintTarget) refuses, so it is
 * not a way around those checks once shop links widen. It makes the same
 * checks as resolveMintTarget, and runs them in this order: a non-positive id;
 * an offer that is not live (the same lookup, involve or no source, with
 * ACTIVE_OFFER_FILTER, read through the InvolveReadPort); a deeplink that is not a safe http(s) URL; a host
 * outside the offer's reviewed merchant domains; and the #2254 Shopee product
 * block. Two answers differ from resolveMintTarget. First, the offer lookup
 * runs before the deeplink check, so an unsafe deeplink on an offer that is not
 * live answers OFFER_NOT_AVAILABLE rather than the safe-URL 400. Second, every
 * offer miss answers OFFER_NOT_AVAILABLE, where the member mint can answer
 * OFFER_NOT_ACTIVE or OFFER_MANUAL_NO_PROVIDER. A general mint (empty deeplink)
 * and the offer's own tracking link pass, as on the member mint, so old builds'
 * Shop Now and no-code coupons keep working. Nothing is written. Keep in step
 * with resolveMintTarget.
 */
export async function assertLegacyMintDestination(
  read: Pick<InvolveReadPort, 'findLegacyMintOffer'>,
  dto: Pick<CreateAffiliateDto, 'offer_id' | 'merchant_id' | 'deeplink'>,
): Promise<void> {
  const offerId = Number(dto.offer_id);
  const merchantId = Number(dto.merchant_id);
  if (!isPositiveId(offerId) || !isPositiveId(merchantId)) {
    throw new BadRequestException({
      message: 'Affiliate mint identity is invalid',
      code: 'MINT_IDENTITY_INVALID',
    });
  }
  // #6465 Part 5a: the lookup is InvolveReadPort.findLegacyMintOffer: the
  // same Involve-or-legacy offer, with the same liveness rule (ACTIVE_OFFER_FILTER).
  const offer = await read.findLegacyMintOffer(offerId, merchantId);
  if (!offer) {
    throw new BadRequestException({
      message: 'Affiliate offer is not available',
      code: 'OFFER_NOT_AVAILABLE',
    });
  }
  const requested = typeof dto.deeplink === 'string' ? dto.deeplink.trim() : '';
  if (!requested) return;
  const targetUrl = safeTrackingUrlOrNull(dto.deeplink);
  if (!targetUrl) {
    throw new BadRequestException(
      'deeplink must be empty or a safe HTTP(S) URL',
    );
  }
  if (safeTrackingUrlOrNull(offer.tracking_link) === targetUrl) return;
  // A plain read leaves a value as the store holds it, so a field may be
  // missing or not a list. `reviewedMerchantAuthorities` reads it as `unknown`
  // for that reason: the declared type was never a promise the store kept.
  const { authorities } = reviewedMerchantAuthorities(
    'involve',
    offer as Pick<Offer, 'merchant_domains' | 'preview_url'>,
  );
  if (!belongsToAuthoritativeHost(targetUrl, authorities)) {
    throw new BadRequestException(
      'deeplink host does not match the selected merchant',
    );
  }
  if (
    isUnverifiedProductDeeplinkRequest({
      source: 'involve',
      offerId: Number(offer.offer_id),
      merchantId: Number(offer.merchant_id),
      targetUrl,
    })
  ) {
    throw new UnprocessableEntityException({
      message:
        'Cashback tracking cannot preserve this product destination yet.',
      code: AFFILIATE_DESTINATION_UNVERIFIED_CODE,
    });
  }
}
