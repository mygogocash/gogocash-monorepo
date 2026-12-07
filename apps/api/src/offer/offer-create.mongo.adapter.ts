import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { type Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  POSTGRES_POOL_MISSING_MESSAGE,
  duplicateIn,
  isMongoDuplicateKey,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  OfferCreatePort,
  type NewOfferFields,
  type StoredOfferRow,
} from './offer-create.port';
import { PostgresOfferCreateAdapter } from './offer-create.postgres.adapter';
import { Offer } from './schemas/offer.schema';

/**
 * `OfferCreatePort` on MongoDB (#6463 Part 16). Each method sends the Mongoose
 * call `OfferService.createAdminOffer` made before the move, and nothing else:
 *
 * - the legacy create is `create(fields)`: one document, no options argument,
 *   so no session;
 * - the fenced create is `create([fields], { session })` with the run's
 *   session: the array form, because `create(doc, options)` with one document
 *   reads the options as a second document;
 * - the owner read is a hydrated `findById(id).read('primary').exec()`.
 *
 * `create` keeps the schema's defaults and `timestamps`. Each written or read
 * document leaves through `toObject()` (the offer schema has no `Map`,
 * getter, virtual in its output or transform, so the row's JSON is the
 * document's JSON byte for byte, and `POST /offer` answers the same body). A
 * store error is not caught, except a duplicate key in the run, which ends
 * the run (`duplicateIn`, #6557).
 */
@Injectable()
export class MongoOfferCreateAdapter extends OfferCreatePort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
  ) {
    super();
  }

  async create(
    fields: NewOfferFields,
    tx: TransactionToken | null,
  ): Promise<StoredOfferRow> {
    if (!tx) {
      const created = await this.offerModel.create(fields as never);
      return created.toObject() as unknown as StoredOfferRow;
    }
    try {
      const [created] = await this.offerModel.create([fields as never], {
        session: mongoSessionOf(tx),
      });
      return created.toObject() as unknown as StoredOfferRow;
    } catch (error) {
      if (isMongoDuplicateKey(error)) throw duplicateIn(tx, error);
      throw error;
    }
  }

  async committedOffer(offerId: string): Promise<StoredOfferRow | null> {
    const document = await this.offerModel
      .findById(new Types.ObjectId(offerId))
      .read('primary')
      .exec();
    return document ? (document.toObject() as unknown as StoredOfferRow) : null;
  }
}

/** The admin offer create port for OfferModule's providers. */
export const OFFER_CREATE_PORT_PROVIDER: Provider = {
  provide: OfferCreatePort,
  useFactory: (
    pool: Pool | null | undefined,
    offerModel?: Model<Offer>,
  ): OfferCreatePort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresOfferCreateAdapter(pool);
    }
    if (!offerModel) {
      throw new Error('OfferCreatePort requires Offer model on MongoDB.');
    }
    return new MongoOfferCreateAdapter(offerModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Offer.name), optional: true },
  ],
};
