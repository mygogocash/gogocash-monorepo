import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import { Offer } from 'src/offer/schemas/offer.schema';

import {
  SpendMissedCashbackOfferPort,
  type SpendMissedCashbackOfferRow,
} from './spend-missed-cashback-offer.port';

/**
 * `SpendMissedCashbackOfferPort` on MongoDB (#6404 Part 3).
 */
@Injectable()
export class MongoSpendMissedCashbackOfferAdapter extends SpendMissedCashbackOfferPort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
  ) {
    super();
  }

  async listActiveOffersForMatch(): Promise<SpendMissedCashbackOfferRow[]> {
    const rows = await this.offerModel
      .find({ ...ACTIVE_OFFER_FILTER })
      .select({ offer_name: 1, merchant_id: 1 })
      .sort({ _id: 1 })
      .limit(2000)
      .lean();
    return rows as SpendMissedCashbackOfferRow[];
  }
}

export const SPEND_MISSED_CASHBACK_OFFER_PORT_PROVIDER: Provider = {
  provide: SpendMissedCashbackOfferPort,
  useClass: MongoSpendMissedCashbackOfferAdapter,
};
