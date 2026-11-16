import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { Offer } from 'src/offer/schemas/offer.schema';

import {
  findBrandTokenOffer,
  findMerchantDomainOffer,
} from './golink-offer-match';
import { GolinkPort, type GolinkOfferRow } from './golink.port';

/**
 * Display and mint identity only. The same select GolinkResolveService
 * sent before the move.
 */
const GOLINK_OFFER_SELECT =
  '_id offer_id merchant_id source offer_name offer_name_display lookup_value ' +
  'commission_store product_type logo logo_circle logo_mobile logo_desktop banner banner_mobile';

/**
 * `GolinkPort` on MongoDB (#6397 Part 1). Both reads are the matchers the
 * resolver called before the move, with the same select. A store error is
 * rethrown.
 */
@Injectable()
export class MongoGolinkAdapter extends GolinkPort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
  ) {
    super();
  }

  findBrandTokenOffer(
    brandToken: string,
    country: string | null,
  ): Promise<GolinkOfferRow | null> {
    return findBrandTokenOffer<GolinkOfferRow>(this.offerModel, {
      brandToken,
      country,
      select: GOLINK_OFFER_SELECT,
    });
  }

  findMerchantDomainOffer(
    hostname: string,
    country: string | null,
  ): Promise<GolinkOfferRow | null> {
    return findMerchantDomainOffer<GolinkOfferRow>(this.offerModel, {
      hostname,
      country,
      select: GOLINK_OFFER_SELECT,
    });
  }
}

/** The GoGoLink port, on MongoDB, for the GoGoLink module's providers. */
export const GOLINK_PORT_PROVIDER: Provider = {
  provide: GolinkPort,
  useClass: MongoGolinkAdapter,
};
