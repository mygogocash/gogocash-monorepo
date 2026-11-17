import { Types } from 'mongoose';

import { captureEveryLog } from 'src/test-support/capture-every-log';

import { MongoOfferFavoriteAdapter } from './offer-favorite.mongo.adapter';
import { FAVORITE_OFFER_CARD_FIELDS } from './offer-favorite.port';
import { describeOfferFavoritePortContract } from './offer-favorite.port.contract';
import {
  BROKEN_FAVORITE_STORE_MESSAGE,
  brokenFavoriteStore,
  fakeFavoriteStore,
} from './testing/fake-favorite-store';
import {
  brokenOfferStore,
  fakeOfferStore,
  storedWithObjectIds,
} from './testing/fake-offer-store';

/**
 * The favorites port contract on in-memory fakes (#6463 Part 11). CI runs this
 * file. `offer-favorite.port.contract.mongo.spec.ts` runs the same suite on a
 * real MongoDB and skips in CI.
 *
 * The real adapter runs over a `FavoriteOffer` model that has a constructor
 * and `save`, `findOne`, `deleteOne`, `countDocuments` and `find` with `skip`,
 * `limit` and `lean` only, and over an `Offer` model that has `find` with
 * `select` and `lean`: an option added to a call is a missing method and fails.
 * The favorites keep no unique key, as the real collection has none. The offers
 * keep the unique `{ source, offer_id }` pair, and read an `_id` given as text
 * as the ObjectId Mongoose casts it to.
 */

const ID_FIELDS = ['_id', 'user_id', 'offer_id'] as const;
const HEX_ID = /^[a-f0-9]{24}$/i;

/** A favorite as the store keeps it: its ids are ObjectIds. */
function stored(row: Record<string, unknown>): Record<string, unknown> {
  const out = { ...row };
  for (const field of ID_FIELDS) {
    const value = out[field];
    if (typeof value === 'string' && HEX_ID.test(value)) {
      out[field] = new Types.ObjectId(value);
    }
  }
  return out;
}

/** A stored favorite as a contract reads it: ids as hex, no `__v`. */
function hex(row: Record<string, unknown>): Record<string, unknown> {
  const out = { ...row };
  delete out.__v;
  for (const field of ID_FIELDS) {
    const value = out[field];
    if (value instanceof Types.ObjectId) out[field] = value.toHexString();
  }
  return out;
}

const byId = (a: Record<string, unknown>, b: Record<string, unknown>) =>
  String(a._id).localeCompare(String(b._id));

const idAt = (n: number) => n.toString(16).padStart(24, '0');
const oid = (n: number) => new Types.ObjectId(idAt(n));

/** The select the list sends for the offers: today's populate list, in order. */
const CARD_SELECT =
  'offer_name offer_id logo_desktop logo logo_mobile commission_store product_type offer_name_display offer_display_tags categories countries is_global status disabled';

describe('MongoOfferFavoriteAdapter on the fake stores (CI)', () => {
  const favorites = fakeFavoriteStore();
  const offers = fakeOfferStore({
    uniqueKeys: [['source', 'offer_id']],
    browse: true,
  });
  const adapter = () =>
    new MongoOfferFavoriteAdapter(
      favorites.model as never,
      offers.model as never,
    );

  describeOfferFavoritePortContract('fake stores', () => ({
    port: adapter,
    reset: async () => {
      favorites.clear();
      offers.clear();
    },
    insertFavorites: async (rows) => favorites.insert(rows.map(stored)),
    storedFavorites: async () => favorites.rows().map(hex).sort(byId),
    insertOffers: async (docs) =>
      offers.insert(docs.map((doc) => storedWithObjectIds(doc, ['brand_id']))),
    idAt,
    brokenPort: () =>
      new MongoOfferFavoriteAdapter(
        brokenFavoriteStore() as never,
        brokenOfferStore() as never,
      ),
    isStoreDownError: (error) =>
      error instanceof Error && error.message === BROKEN_FAVORITE_STORE_MESSAGE,
  }));

  describe('the queries the adapter sends', () => {
    beforeEach(() => {
      favorites.clear();
      offers.clear();
    });

    const member = idAt(1);
    const offer = idAt(11);
    const pair = { user_id: oid(1), offer_id: oid(11) };

    it('keeps the card fields in the order the favorites list has always selected them', () => {
      expect(FAVORITE_OFFER_CARD_FIELDS.join(' ')).toBe(CARD_SELECT);
    });

    it('looks for a favorite with one findOne on the pair, and nothing else', async () => {
      await adapter().isFavorite(member, offer);

      expect(favorites.calls).toEqual([{ method: 'findOne', filter: pair }]);
      expect(offers.calls).toEqual([]);
    });

    it('stores a favorite with one constructor and one save of the pair, with no read before it', async () => {
      await adapter().addFavoriteOffer(member, offer);

      expect(favorites.calls).toEqual([{ method: 'save', document: pair }]);
      expect(offers.calls).toEqual([]);
    });

    it('removes a favorite with one deleteOne on the pair, and nothing else', async () => {
      await adapter().removeFavoriteOffer(member, offer);

      expect(favorites.calls).toEqual([{ method: 'deleteOne', filter: pair }]);
    });

    it("reads a page with a lean find of the member's rows with the skip and the limit, no sort, then one read of the offers", async () => {
      favorites.insert([
        stored({ _id: idAt(101), user_id: idAt(1), offer_id: idAt(11) }),
        stored({ _id: idAt(102), user_id: idAt(1), offer_id: idAt(12) }),
      ]);

      await adapter().findFavoritesWithOffers(member, { skip: 0, limit: 2 });

      expect(favorites.calls).toEqual([
        {
          method: 'find',
          filter: { user_id: oid(1) },
          skip: 0,
          limit: 2,
          lean: true,
        },
      ]);
      expect(offers.calls).toEqual([
        {
          method: 'find',
          filter: { _id: { $in: [oid(11), oid(12)] } },
          select: CARD_SELECT,
          lean: true,
        },
      ]);
    });

    it('passes a skip of zero on, as the list always did', async () => {
      await adapter().findFavoritesWithOffers(member, { skip: 6, limit: 3 });

      expect(favorites.calls).toEqual([
        {
          method: 'find',
          filter: { user_id: oid(1) },
          skip: 6,
          limit: 3,
          lean: true,
        },
      ]);
    });

    it('counts with one countDocuments on the member, and nothing else', async () => {
      await adapter().countFavorites(member);

      expect(favorites.calls).toEqual([
        { method: 'countDocuments', filter: { user_id: oid(1) } },
      ]);
    });

    describe('the offers read, as populate sent it', () => {
      const row = (n: number, offerValue: unknown) =>
        stored({ _id: idAt(100 + n), user_id: idAt(1), offer_id: offerValue });

      it('names each offer once, in the order the favorites come, with null kept when another id is named', async () => {
        favorites.insert([
          row(1, oid(12)),
          row(2, oid(11)),
          row(3, oid(12)),
          row(4, null),
          row(5, oid(13)),
          row(6, null),
        ]);

        await adapter().findFavoritesWithOffers(member, { skip: 0, limit: 10 });

        expect(offers.calls).toHaveLength(1);
        expect(offers.calls[0].filter).toEqual({
          _id: { $in: [oid(12), oid(11), null, oid(13)] },
        });
      });

      it('counts an id and the same id as text apart, and sends the text for Mongoose to cast', async () => {
        favorites.insert([
          row(1, oid(11)),
          { ...row(2, null), offer_id: idAt(11) },
          { ...row(3, null), offer_id: idAt(11) },
        ]);

        await adapter().findFavoritesWithOffers(member, { skip: 0, limit: 10 });

        expect(offers.calls[0].filter).toEqual({
          _id: { $in: [oid(11), idAt(11)] },
        });
      });

      it('reads no offer when no favorite on the page stores an offer id', async () => {
        const missing = { _id: oid(101), user_id: oid(1) };
        favorites.insert([missing]);

        const rows = await adapter().findFavoritesWithOffers(member, {
          skip: 0,
          limit: 10,
        });

        expect(offers.calls).toEqual([]);
        expect(rows).toHaveLength(1);
        expect('offer_id' in rows[0]).toBe(false);
      });

      it('reads no offer when every stored offer id is null', async () => {
        favorites.insert([row(1, null), row(2, null)]);

        const rows = await adapter().findFavoritesWithOffers(member, {
          skip: 0,
          limit: 10,
        });

        expect(offers.calls).toEqual([]);
        expect(rows.map((favorite) => favorite.offer_id)).toEqual([null, null]);
      });

      it('shows an offer for a favorite that stores its id as text', async () => {
        offers.insert([
          storedWithObjectIds(
            {
              _id: idAt(11),
              offer_id: 501,
              source: 'involve',
              offer_name: 'A',
            },
            [],
          ),
        ]);
        favorites.insert([{ ...row(1, null), offer_id: idAt(11) }]);

        const [shown] = await adapter().findFavoritesWithOffers(member, {
          skip: 0,
          limit: 10,
        });

        expect(shown.offer_id).toEqual({
          _id: idAt(11),
          offer_id: 501,
          offer_name: 'A',
        });
      });

      it('keeps the key where it was: the offer goes where offer_id was', async () => {
        offers.insert([
          storedWithObjectIds(
            {
              _id: idAt(11),
              offer_id: 501,
              source: 'involve',
              offer_name: 'A',
            },
            [],
          ),
        ]);
        favorites.insert([
          {
            user_id: oid(1),
            _id: oid(101),
            offer_id: oid(11),
            createdAt: new Date('2026-11-10T05:00:00.000Z'),
          },
        ]);

        const [shown] = await adapter().findFavoritesWithOffers(member, {
          skip: 0,
          limit: 10,
        });

        expect(Object.keys(shown)).toEqual([
          'user_id',
          '_id',
          'offer_id',
          'createdAt',
        ]);
      });
    });

    it('fails the whole list when the offers cannot be read: it never shows favorites without their offers', async () => {
      favorites.insert([
        stored({ _id: idAt(101), user_id: idAt(1), offer_id: idAt(11) }),
      ]);
      const port = new MongoOfferFavoriteAdapter(
        favorites.model as never,
        brokenOfferStore() as never,
      );

      await expect(
        port.findFavoritesWithOffers(member, { skip: 0, limit: 10 }),
      ).rejects.toThrow(BROKEN_FAVORITE_STORE_MESSAGE);
    });

    it('logs nothing, on success or on a store failure: no Nest level, no console and no stream write', async () => {
      favorites.insert([
        stored({ _id: idAt(101), user_id: idAt(1), offer_id: idAt(11) }),
      ]);
      offers.insert([
        storedWithObjectIds(
          { _id: idAt(11), offer_id: 501, source: 'involve', offer_name: 'A' },
          [],
        ),
      ]);
      const broken = new MongoOfferFavoriteAdapter(
        brokenFavoriteStore() as never,
        brokenOfferStore() as never,
      );
      const calls: Array<
        (port: MongoOfferFavoriteAdapter) => Promise<unknown>
      > = [
        (port) => port.isFavorite(member, offer),
        (port) => port.addFavoriteOffer(member, offer),
        (port) => port.removeFavoriteOffer(member, offer),
        (port) => port.findFavoritesWithOffers(member, { skip: 0, limit: 10 }),
        (port) => port.countFavorites(member),
      ];

      const capture = captureEveryLog();
      try {
        for (const call of calls) {
          await call(adapter());
          await expect(call(broken)).rejects.toThrow(
            BROKEN_FAVORITE_STORE_MESSAGE,
          );
        }

        expect(capture.calls).toEqual([]);
        expect(capture.writes).toEqual([]);
      } finally {
        capture.restore();
      }
    });

    it('builds every id before it sends anything: an id that is not an id sends no command', async () => {
      const port = adapter();
      await expect(port.isFavorite('nope', offer)).rejects.toThrow();
      await expect(port.addFavoriteOffer(member, 'nope')).rejects.toThrow();
      await expect(port.removeFavoriteOffer('nope', offer)).rejects.toThrow();
      await expect(
        port.findFavoritesWithOffers('nope', { skip: 0, limit: 1 }),
      ).rejects.toThrow();
      await expect(port.countFavorites('nope')).rejects.toThrow();

      expect(favorites.calls).toEqual([]);
      expect(offers.calls).toEqual([]);
    });
  });
});
