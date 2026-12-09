import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel, getModelToken } from '@nestjs/mongoose';
import { type Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import {
  FAVORITE_OFFER_CARD_FIELDS,
  OfferFavoritePort,
  type FavoriteOfferRow,
  type FavoritePage,
  type FavoriteWithOfferRow,
} from './offer-favorite.port';
import { PostgresOfferFavoriteAdapter } from './offer-favorite.postgres.adapter';
import { plainRows } from './offer-plain-rows';
import { FavoriteOffer } from './schemas/favorite-offer.schema';
import { Offer } from './schemas/offer.schema';

type Row = Record<string, unknown>;

/**
 * `OfferFavoritePort` on MongoDB (#6463 Part 11). Each method sends the
 * commands `OfferService` sent before the move, and nothing else:
 *
 * - `isFavorite`: `findOne({ user_id, offer_id })`, awaited, a hydrated read;
 * - `addFavoriteOffer`: `new FavoriteOffer({ user_id, offer_id }).save()`, one
 *   insert, with no read before it;
 * - `removeFavoriteOffer`: `deleteOne({ user_id, offer_id })`, which removes
 *   one row;
 * - `findFavoritesWithOffers`: `find({ user_id }).skip().limit().lean()`, no
 *   sort, then one `find` of the offers the page names, `{ _id: { $in } }`
 *   with the card fields and `lean`. This is what `populate('offer_id', ...)`
 *   sent, so the favorites are in the store's own order, which on MongoDB is
 *   the order of the `favorite_user_offer_v1` index;
 * - `countFavorites`: `countDocuments({ user_id })`, awaited.
 *
 * A store error is rethrown. An id is built here with `new Types.ObjectId`,
 * before any command, so an id that is not an id throws and sends nothing.
 * Rows leave through `plainRows`: ids are hex strings.
 */
@Injectable()
export class MongoOfferFavoriteAdapter extends OfferFavoritePort {
  constructor(
    @InjectModel(FavoriteOffer.name)
    private readonly favoriteOfferModel: Model<FavoriteOffer>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
  ) {
    super();
  }

  async isFavorite(userId: string, offerId: string): Promise<boolean> {
    const existing = await this.favoriteOfferModel.findOne({
      user_id: new Types.ObjectId(userId),
      offer_id: new Types.ObjectId(offerId),
    });
    return existing != null;
  }

  async addFavoriteOffer(
    userId: string,
    offerId: string,
  ): Promise<FavoriteOfferRow> {
    const favorite = new this.favoriteOfferModel({
      user_id: new Types.ObjectId(userId),
      offer_id: new Types.ObjectId(offerId),
    });
    const saved = await favorite.save();
    return plainRows([saved.toObject()])[0] as FavoriteOfferRow;
  }

  async removeFavoriteOffer(userId: string, offerId: string): Promise<boolean> {
    const removed = await this.favoriteOfferModel.deleteOne({
      user_id: new Types.ObjectId(userId),
      offer_id: new Types.ObjectId(offerId),
    });
    return removed.deletedCount > 0;
  }

  async findFavoritesWithOffers(
    userId: string,
    page: FavoritePage,
  ): Promise<FavoriteWithOfferRow[]> {
    const favorites = (await this.favoriteOfferModel
      .find({ user_id: new Types.ObjectId(userId) })
      .skip(page.skip)
      .limit(page.limit)
      .lean()) as unknown as Row[];

    const wanted = offerIdsNamedBy(favorites);
    const offers =
      wanted.length === 0
        ? []
        : ((await this.offerModel
            .find({ _id: { $in: wanted } } as never)
            .select(FAVORITE_OFFER_CARD_FIELDS.join(' '))
            .lean()) as unknown as Row[]);
    const offerById = new Map(
      offers.map((offer) => [String(offer._id), offer] as const),
    );

    // The offer goes where `offer_id` was, so the key keeps its place. A
    // favorite that stores no `offer_id` stays without one, and one that
    // stores null keeps null.
    const shown = favorites.map((favorite) => {
      const stored = favorite.offer_id;
      if (stored === undefined || stored === null) return favorite;
      return { ...favorite, offer_id: offerById.get(String(stored)) ?? null };
    });
    return plainRows(shown) as unknown as FavoriteWithOfferRow[];
  }

  async countFavorites(userId: string): Promise<number> {
    const total = await this.favoriteOfferModel.countDocuments({
      user_id: new Types.ObjectId(userId),
    });
    return total;
  }
}

/**
 * The offer ids a page of favorites names, as `populate` collected them, so
 * the read of the offers is the command it sent: the values of the rows that
 * store an `offer_id` (a missing key adds nothing, a stored `null` adds
 * `null`), each once and in the order they first appear, an id and the same
 * id as text counted apart. Mongoose casts the text to an id when it sends
 * the query. When every value is `null`, no offer is read.
 */
function offerIdsNamedBy(favorites: readonly Row[]): unknown[] {
  const seen = new Set<string>();
  const ids: unknown[] = [];
  for (const favorite of favorites) {
    const value = favorite.offer_id;
    if (value === undefined) continue;
    const key =
      value === null
        ? 'null'
        : typeof value === 'string'
          ? `text:${value}`
          : `id:${String(value)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    ids.push(value);
  }
  return ids.every((id) => id === null) ? [] : ids;
}

/** The favorites port provider for OfferModule's providers. */
export const OFFER_FAVORITE_PORT_PROVIDER: Provider = {
  provide: OfferFavoritePort,
  useFactory: (
    pool: Pool | null | undefined,
    favoriteOfferModel?: Model<FavoriteOffer>,
    offerModel?: Model<Offer>,
  ): OfferFavoritePort => {
    if (resolveDataStoreConfig(process.env).store !== 'postgres') {
      if (!favoriteOfferModel || !offerModel) {
        throw new Error(
          'FavoriteOffer and Offer models are required when DATA_STORE is mongo.',
        );
      }
      return new MongoOfferFavoriteAdapter(favoriteOfferModel, offerModel);
    }
    if (!pool) {
      throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
    }
    return new PostgresOfferFavoriteAdapter(pool);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(FavoriteOffer.name), optional: true },
    { token: getModelToken(Offer.name), optional: true },
  ],
};
