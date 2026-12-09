import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel, getModelToken } from '@nestjs/mongoose';
import {
  type ClientSession,
  type Model,
  type QueryFilter,
  Types,
} from 'mongoose';
import type { Pool } from 'pg';

import { SearchBoostRule } from 'src/admin/search/schemas/boost-rule.schema';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  POSTGRES_POOL_MISSING_MESSAGE,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { TrackingTap } from 'src/tracking-tap/schemas/tracking-tap.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { offerHistoryFilters } from './offer-delete-guard';
import {
  OfferDeletePort,
  type OfferHistoryKey,
  type StoredOfferRow,
} from './offer-delete.port';
import { PostgresOfferDeleteAdapter } from './offer-delete.postgres.adapter';
import { FavoriteOffer } from './schemas/favorite-offer.schema';
import { MissionOrder } from './schemas/missing-order.schema';
import { Offer } from './schemas/offer.schema';
import { TopBrandConfig } from './schemas/top-brand-config.schema';

/**
 * The filter both offer deletes send: the offer, unless it is a provider-bound
 * manual programme (#3112), so a delete never frees a provider identity.
 */
function unlessProviderBound(offerId: string): QueryFilter<Offer> {
  return {
    _id: new Types.ObjectId(offerId),
    $nor: [
      {
        source: 'manual',
        provider_offer_id: { $type: 'number' },
        provider_merchant_id: { $type: 'number' },
      },
    ],
  } as unknown as QueryFilter<Offer>;
}

/**
 * A write's options as the service sent them: `{ session }` in the run, and
 * no options argument at all outside it.
 */
function inRunOptions(
  tx: TransactionToken | null,
): [] | [{ session: ClientSession }] {
  return tx ? [{ session: mongoSessionOf(tx) }] : [];
}

/** What a guard read's `.session()` took: the run's session, or null. */
function sessionOrNull(tx: TransactionToken | null): ClientSession | null {
  return tx ? mongoSessionOf(tx) : null;
}

/**
 * `OfferDeletePort` on MongoDB (#6463 Part 17). Each method sends the Mongoose
 * call `OfferService.removeOffer`, `removeOfferWithIntegrity` and
 * `assertOfferMayBeDeleted` made before the move, and nothing else:
 *
 * - the offer reads are lean `findById(id)` reads, with `.session()` only in
 *   the run and `.read('primary')` for the authoritative read after a failed
 *   run; whether an offer is stored is a hydrated `findById(id)`;
 * - the deletes are `findOneAndDelete` outside a run and `deleteOne` in it,
 *   both with the provider-bound guard in the filter;
 * - the cascade writes take `{ session }` in the run and no options outside
 *   it, so a legacy write sends what it sent;
 * - each guard read is `exists(filter).session(session or null).exec()`, with
 *   the filter `offerHistoryFilters` builds; a kind of history the programme
 *   cannot have (a null filter) is not read.
 *
 * The id goes to each call as the service sent it: `findById` takes the text
 * and Mongoose casts it; a filter on a stored id takes the ObjectId; a filter
 * on stored text (a top-brand card's `offerId`, a search boost's `offer_id`)
 * takes the text. A store error is not caught. No write here meets a unique
 * key (they are deletes and a `$pull`).
 */
@Injectable()
export class MongoOfferDeleteAdapter extends OfferDeletePort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(FavoriteOffer.name)
    private readonly favoriteOfferModel: Model<FavoriteOffer>,
    @InjectModel(TopBrandConfig.name)
    private readonly topBrandConfigModel: Model<TopBrandConfig>,
    @InjectModel(SearchBoostRule.name)
    private readonly searchBoostModel: Model<SearchBoostRule>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(TrackingTap.name)
    private readonly trackingTapModel: Model<TrackingTap>,
    @InjectModel(Deeplink.name)
    private readonly deeplinkModel: Model<Deeplink>,
    @InjectModel(MissionOrder.name)
    private readonly missionOrderModel: Model<MissionOrder>,
  ) {
    super();
  }

  async findOffer(
    offerId: string,
    tx?: TransactionToken,
  ): Promise<StoredOfferRow | null> {
    const query = this.offerModel.findById(offerId);
    if (tx) query.session(mongoSessionOf(tx));
    return (await query.lean()) as unknown as StoredOfferRow | null;
  }

  async findOfferOnPrimary(offerId: string): Promise<StoredOfferRow | null> {
    return (await this.offerModel
      .findById(offerId)
      .read('primary')
      .lean()) as unknown as StoredOfferRow | null;
  }

  async offerIsStored(offerId: string): Promise<boolean> {
    return (await this.offerModel.findById(offerId)) !== null;
  }

  async deleteOfferUnlessProviderBound(offerId: string): Promise<boolean> {
    return (
      (await this.offerModel.findOneAndDelete(unlessProviderBound(offerId))) !==
      null
    );
  }

  async deleteOfferUnlessProviderBoundInRun(
    offerId: string,
    tx: TransactionToken,
  ): Promise<boolean> {
    const deleted = await this.offerModel.deleteOne(
      unlessProviderBound(offerId),
      { session: mongoSessionOf(tx) },
    );
    return deleted.deletedCount === 1;
  }

  async deleteFavorites(
    offerId: string,
    tx: TransactionToken | null,
  ): Promise<void> {
    await this.favoriteOfferModel.deleteMany(
      { offer_id: new Types.ObjectId(offerId) },
      ...inRunOptions(tx),
    );
  }

  async removeFromTopBrands(
    offerId: string,
    tx: TransactionToken | null,
  ): Promise<void> {
    await this.topBrandConfigModel.updateOne(
      {},
      {
        $pull: {
          brands: { offerId },
          brandsDesktop: { offerId },
          brandsMobile: { offerId },
        },
      },
      ...inRunOptions(tx),
    );
  }

  async deleteSearchBoosts(
    offerId: string,
    tx: TransactionToken | null,
  ): Promise<void> {
    await this.searchBoostModel.deleteMany(
      { offer_id: offerId },
      ...inRunOptions(tx),
    );
  }

  async hasOrders(
    offerId: string,
    programme: OfferHistoryKey,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const filter = historyOf(offerId, programme).orders;
    if (filter === null) return false;
    return (
      (await this.conversionModel
        .exists(filter as QueryFilter<Conversion>)
        .session(sessionOrNull(tx))
        .exec()) !== null
    );
  }

  async hasTrackingTaps(
    offerId: string,
    programme: OfferHistoryKey,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const filter = historyOf(offerId, programme).trackingTaps;
    if (filter === null) return false;
    return (
      (await this.trackingTapModel
        .exists(filter as QueryFilter<TrackingTap>)
        .session(sessionOrNull(tx))
        .exec()) !== null
    );
  }

  async hasSavedLinks(
    offerId: string,
    programme: OfferHistoryKey,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const filter = historyOf(offerId, programme).savedLinks;
    if (filter === null) return false;
    return (
      (await this.deeplinkModel
        .exists(filter as QueryFilter<Deeplink>)
        .session(sessionOrNull(tx))
        .exec()) !== null
    );
  }

  async hasClaims(
    offerId: string,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const filter = historyOf(offerId, {}).claims;
    return (
      (await this.missionOrderModel
        .exists(filter as QueryFilter<MissionOrder>)
        .session(sessionOrNull(tx))
        .exec()) !== null
    );
  }
}

/** The history filters for the programme, as the service built them (#3112). */
function historyOf(offerId: string, programme: OfferHistoryKey) {
  return offerHistoryFilters(new Types.ObjectId(offerId), programme);
}

/** The programme delete port provider for OfferModule's providers. */
export const OFFER_DELETE_PORT_PROVIDER: Provider = {
  provide: OfferDeletePort,
  useFactory: (
    pool: Pool | null | undefined,
    offerModel?: Model<Offer>,
    favoriteOfferModel?: Model<FavoriteOffer>,
    topBrandConfigModel?: Model<TopBrandConfig>,
    searchBoostModel?: Model<SearchBoostRule>,
    conversionModel?: Model<Conversion>,
    trackingTapModel?: Model<TrackingTap>,
    deeplinkModel?: Model<Deeplink>,
    missionOrderModel?: Model<MissionOrder>,
  ): OfferDeletePort => {
    if (resolveDataStoreConfig(process.env).store !== 'postgres') {
      if (
        !offerModel ||
        !favoriteOfferModel ||
        !topBrandConfigModel ||
        !searchBoostModel ||
        !conversionModel ||
        !trackingTapModel ||
        !deeplinkModel ||
        !missionOrderModel
      ) {
        throw new Error(
          'OfferDeletePort Mongoose models are required when DATA_STORE is mongo.',
        );
      }
      return new MongoOfferDeleteAdapter(
        offerModel,
        favoriteOfferModel,
        topBrandConfigModel,
        searchBoostModel,
        conversionModel,
        trackingTapModel,
        deeplinkModel,
        missionOrderModel,
      );
    }
    if (!pool) {
      throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
    }
    return new PostgresOfferDeleteAdapter(pool);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(FavoriteOffer.name), optional: true },
    { token: getModelToken(TopBrandConfig.name), optional: true },
    { token: getModelToken(SearchBoostRule.name), optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(TrackingTap.name), optional: true },
    { token: getModelToken(Deeplink.name), optional: true },
    { token: getModelToken(MissionOrder.name), optional: true },
  ],
};
