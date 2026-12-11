import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { Offer, type OfferSource } from './schemas/offer.schema';
import { OfferCashbackAllowedPort } from './offer-cashback-allowed.port';
import { PostgresOfferCashbackAllowedAdapter } from './offer-cashback-allowed.postgres.adapter';

/**
 * `OfferCashbackAllowedPort` on MongoDB (#6463 Part 5). Each method is the
 * `exists` or `distinct` the cashback-allowed helper sent before the move,
 * with the same filter and no `.exec()`. A store error is rethrown. The
 * helper still decides the 422, which ids count, and that a failed read
 * rejects.
 *
 * Callers outside the offer module keep passing an offer model until #6398
 * and #6403. `new MongoOfferCashbackAllowedAdapter(model)` is that shim.
 * OfferModule also registers the provider for Nest.
 */
@Injectable()
export class MongoOfferCashbackAllowedAdapter extends OfferCashbackAllowedPort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
  ) {
    super();
  }

  async existsFlaggedInvolveProgramme(offerId: number): Promise<boolean> {
    const flagged = await this.offerModel.exists({
      offer_id: offerId,
      source: { $in: ['involve', null] },
      cashback_allowed: false,
    });
    return flagged !== null;
  }

  async distinctInvolveProviderOfferIds(
    offerId: number,
  ): Promise<readonly unknown[]> {
    const values = await this.offerModel.distinct('provider_offer_id', {
      offer_id: offerId,
      source: { $in: ['involve', null] },
    });
    return values;
  }

  async existsInvolveProgrammeForbidden(programmeId: number): Promise<boolean> {
    const flagged = await this.offerModel.exists({
      source: { $in: ['involve', null] },
      cashback_allowed: false,
      $or: [{ offer_id: programmeId }, { provider_offer_id: programmeId }],
    });
    return flagged !== null;
  }

  async existsProgrammeForbiddenForSource(
    source: OfferSource,
    offerId: number,
  ): Promise<boolean> {
    const flagged = await this.offerModel.exists({
      offer_id: offerId,
      source: { $in: source === 'involve' ? ['involve', null] : [source] },
      cashback_allowed: false,
    });
    return flagged !== null;
  }
}

/** The cashback-allowed port for OfferModule's providers. */
export const OFFER_CASHBACK_ALLOWED_PORT_PROVIDER: Provider = {
  provide: OfferCashbackAllowedPort,
  useFactory: (
    pool: Pool | null | undefined,
    offerModel?: Model<Offer>,
  ): OfferCashbackAllowedPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresOfferCashbackAllowedAdapter(pool);
    }
    if (!offerModel) {
      throw new Error(
        'OfferCashbackAllowedPort requires Offer model on MongoDB.',
      );
    }
    return new MongoOfferCashbackAllowedAdapter(offerModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Offer.name), optional: true },
  ],
};
