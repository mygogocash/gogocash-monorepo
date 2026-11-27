import { Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { MongoOfferDeleteAdapter } from './offer-delete.mongo.adapter';

/**
 * #6463 Part 17: `MongoOfferDeleteAdapter` over model stand-ins, so CI sees the
 * exact calls the adapter sends (the real-MongoDB specs skip in CI). The
 * expectations are the ones `offer.service.spec.ts` held on the models before
 * the move: each call's arguments, every chain method in order, and the
 * session each carries (the run's, `null`, or none at all).
 *
 * Each stand-in query has only the chain methods the service called on it, so
 * a projection, a `maxTimeMS` or a `populate` that is added fails as a missing
 * method, and a chain call that is dropped or reordered fails the recorded
 * order. Writes answer what Mongoose answers.
 */
const OFFER = new Types.ObjectId('6463170100000000000000aa');
const offerId = OFFER.toHexString();

const PROVIDER_BOUND_GUARD = {
  _id: OFFER,
  $nor: [
    {
      source: 'manual',
      provider_offer_id: { $type: 'number' },
      provider_merchant_id: { $type: 'number' },
    },
  ],
};

/** The session the stand-in connection hands the run. */
const SESSION = {
  withTransaction: async (work: () => Promise<unknown>) => work(),
  endSession: async () => undefined,
};

/** `work` with a token whose session is SESSION, as a run hands it. */
async function inRun<T>(
  work: (tx: TransactionToken) => Promise<T>,
): Promise<T> {
  return new MongoTransactionAdapter({
    startSession: async () => SESSION,
  } as never).run(work);
}

/** What each query of the stand-ins was asked, in order, the session named. */
let chain: Array<[string, unknown[]]> = [];

/** A query with exactly `methods` as chain methods, answering `result`. */
function query(result: unknown, methods: readonly string[]) {
  const q: Record<string, unknown> = {
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => Promise.resolve(result).then(onFulfilled, onRejected),
  };
  for (const method of methods) {
    q[method] = (...args: unknown[]) => {
      chain.push([method, args]);
      return q;
    };
  }
  return q;
}

/** A query whose `exec` answers `result`, after exactly `methods`. */
function execQuery(result: unknown, methods: readonly string[]) {
  const q: Record<string, unknown> = {
    exec: () => {
      chain.push(['exec', []]);
      return Promise.resolve(result);
    },
  };
  for (const method of methods) {
    q[method] = (...args: unknown[]) => {
      chain.push([method, args]);
      return q;
    };
  }
  return q;
}

describe('MongoOfferDeleteAdapter calls (#6463 Part 17)', () => {
  let offerModel: Record<string, jest.Mock>;
  let favoriteOfferModel: Record<string, jest.Mock>;
  let topBrandConfigModel: Record<string, jest.Mock>;
  let searchBoostModel: Record<string, jest.Mock>;
  let conversionModel: Record<string, jest.Mock>;
  let trackingTapModel: Record<string, jest.Mock>;
  let deeplinkModel: Record<string, jest.Mock>;
  let missionOrderModel: Record<string, jest.Mock>;
  let adapter: MongoOfferDeleteAdapter;

  beforeEach(() => {
    chain = [];
    offerModel = {
      findById: jest.fn(),
      findOneAndDelete: jest.fn(),
      deleteOne: jest.fn(),
    };
    favoriteOfferModel = {
      deleteMany: jest.fn().mockResolvedValue({ deletedCount: 2 }),
    };
    topBrandConfigModel = {
      updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
    };
    searchBoostModel = {
      deleteMany: jest.fn().mockResolvedValue({ deletedCount: 1 }),
    };
    const exists = () => ({
      exists: jest.fn(() => execQuery(null, ['session'])),
    });
    conversionModel = exists();
    trackingTapModel = exists();
    deeplinkModel = exists();
    missionOrderModel = exists();
    adapter = new MongoOfferDeleteAdapter(
      offerModel as never,
      favoriteOfferModel as never,
      topBrandConfigModel as never,
      searchBoostModel as never,
      conversionModel as never,
      trackingTapModel as never,
      deeplinkModel as never,
      missionOrderModel as never,
    );
  });

  describe('the offer reads', () => {
    const row = { _id: OFFER, source: 'involve', offer_id: 501 };

    it('findOffer sends findById(id).lean() with no session, the id as given', async () => {
      offerModel.findById.mockReturnValue(query(row, ['lean']));

      await expect(adapter.findOffer(offerId)).resolves.toBe(row);

      expect(offerModel.findById).toHaveBeenCalledTimes(1);
      expect(offerModel.findById).toHaveBeenCalledWith(offerId);
      expect(chain).toEqual([['lean', []]]);
    });

    it("findOffer with a token sends findById(id).session(the run's).lean()", async () => {
      offerModel.findById.mockReturnValue(query(row, ['session', 'lean']));

      await inRun((tx) => adapter.findOffer(offerId, tx));

      expect(offerModel.findById).toHaveBeenCalledWith(offerId);
      expect(chain).toEqual([
        ['session', [SESSION]],
        ['lean', []],
      ]);
    });

    it('findOffer answers null for no offer', async () => {
      offerModel.findById.mockReturnValue(query(null, ['lean']));

      await expect(adapter.findOffer(offerId)).resolves.toBeNull();
    });

    it("findOfferOnPrimary sends findById(id).read('primary').lean()", async () => {
      offerModel.findById.mockReturnValue(query(row, ['read', 'lean']));

      await expect(adapter.findOfferOnPrimary(offerId)).resolves.toBe(row);

      expect(offerModel.findById).toHaveBeenCalledWith(offerId);
      expect(chain).toEqual([
        ['read', ['primary']],
        ['lean', []],
      ]);
    });

    it('offerIsStored awaits findById(id) as a document, with no chain call', async () => {
      offerModel.findById.mockReturnValueOnce(query({ _id: OFFER }, []));
      await expect(adapter.offerIsStored(offerId)).resolves.toBe(true);

      offerModel.findById.mockReturnValueOnce(query(null, []));
      await expect(adapter.offerIsStored(offerId)).resolves.toBe(false);

      expect(offerModel.findById.mock.calls).toEqual([[offerId], [offerId]]);
      expect(chain).toEqual([]);
    });
  });

  describe('the offer deletes', () => {
    it('deleteOfferUnlessProviderBound sends findOneAndDelete(the guarded filter) alone, and answers whether a row came back', async () => {
      offerModel.findOneAndDelete.mockResolvedValueOnce({ _id: OFFER });
      await expect(
        adapter.deleteOfferUnlessProviderBound(offerId),
      ).resolves.toBe(true);

      offerModel.findOneAndDelete.mockResolvedValueOnce(null);
      await expect(
        adapter.deleteOfferUnlessProviderBound(offerId),
      ).resolves.toBe(false);

      expect(offerModel.findOneAndDelete.mock.calls).toEqual([
        [PROVIDER_BOUND_GUARD],
        [PROVIDER_BOUND_GUARD],
      ]);
    });

    it("deleteOfferUnlessProviderBoundInRun sends deleteOne(the guarded filter, { session: the run's }), and answers whether one row went", async () => {
      offerModel.deleteOne.mockResolvedValueOnce({ deletedCount: 1 });
      await expect(
        inRun((tx) => adapter.deleteOfferUnlessProviderBoundInRun(offerId, tx)),
      ).resolves.toBe(true);

      offerModel.deleteOne.mockResolvedValueOnce({ deletedCount: 0 });
      await expect(
        inRun((tx) => adapter.deleteOfferUnlessProviderBoundInRun(offerId, tx)),
      ).resolves.toBe(false);

      expect(offerModel.deleteOne.mock.calls).toEqual([
        [PROVIDER_BOUND_GUARD, { session: SESSION }],
        [PROVIDER_BOUND_GUARD, { session: SESSION }],
      ]);
    });
  });

  describe('the cascade', () => {
    const pull = {
      $pull: {
        brands: { offerId },
        brandsDesktop: { offerId },
        brandsMobile: { offerId },
      },
    };

    it('with null, each write sends its filter (and update) and no options', async () => {
      await adapter.deleteFavorites(offerId, null);
      await adapter.removeFromTopBrands(offerId, null);
      await adapter.deleteSearchBoosts(offerId, null);

      expect(favoriteOfferModel.deleteMany.mock.calls).toEqual([
        [{ offer_id: OFFER }],
      ]);
      expect(topBrandConfigModel.updateOne.mock.calls).toEqual([[{}, pull]]);
      expect(searchBoostModel.deleteMany.mock.calls).toEqual([
        [{ offer_id: offerId }],
      ]);
    });

    it("with a token, each write sends { session: the run's }", async () => {
      await inRun(async (tx) => {
        await adapter.deleteFavorites(offerId, tx);
        await adapter.removeFromTopBrands(offerId, tx);
        await adapter.deleteSearchBoosts(offerId, tx);
      });

      expect(favoriteOfferModel.deleteMany.mock.calls).toEqual([
        [{ offer_id: OFFER }, { session: SESSION }],
      ]);
      expect(topBrandConfigModel.updateOne.mock.calls).toEqual([
        [{}, pull, { session: SESSION }],
      ]);
      expect(searchBoostModel.deleteMany.mock.calls).toEqual([
        [{ offer_id: offerId }, { session: SESSION }],
      ]);
    });

    it('sends the id as given where a row stores text: an id in capitals is not lowered', async () => {
      const capitals = offerId.toUpperCase();

      await adapter.removeFromTopBrands(capitals, null);
      await adapter.deleteSearchBoosts(capitals, null);
      await adapter.deleteFavorites(capitals, null);

      expect(topBrandConfigModel.updateOne.mock.calls[0][1]).toEqual({
        $pull: {
          brands: { offerId: capitals },
          brandsDesktop: { offerId: capitals },
          brandsMobile: { offerId: capitals },
        },
      });
      expect(searchBoostModel.deleteMany.mock.calls[0][0]).toEqual({
        offer_id: capitals,
      });
      expect(favoriteOfferModel.deleteMany.mock.calls[0][0]).toEqual({
        offer_id: OFFER,
      });
    });
  });

  describe('the history guard reads', () => {
    const INVOLVE = { source: 'involve', offer_id: 501 };
    const MANUAL = { source: 'manual', offer_id: 900001 };
    const NETWORK = { source: 'accesstrade', offer_id: 501 };

    it('with null, each read sends exists(filter).session(null).exec()', async () => {
      await adapter.hasOrders(offerId, INVOLVE, null);
      await adapter.hasTrackingTaps(offerId, INVOLVE, null);
      await adapter.hasSavedLinks(offerId, INVOLVE, null);
      await adapter.hasClaims(offerId, null);

      expect(conversionModel.exists.mock.calls).toEqual([
        [{ offer_id: 501, source: { $in: ['involve', null] } }],
      ]);
      expect(trackingTapModel.exists.mock.calls).toEqual([
        [{ offer_id: 501, partner: 'involve' }],
      ]);
      expect(deeplinkModel.exists.mock.calls).toEqual([
        [
          {
            offer_id: 501,
            source: { $in: ['involve', null, 'involve_xtra_click'] },
          },
        ],
      ]);
      expect(missionOrderModel.exists.mock.calls).toEqual([
        [{ offer_id: OFFER }],
      ]);
      expect(chain).toEqual(
        Array.from({ length: 4 }, () => [
          ['session', [null]],
          ['exec', []],
        ]).flat(),
      );
    });

    it("with a token, each read sends exists(filter).session(the run's).exec()", async () => {
      await inRun(async (tx) => {
        await adapter.hasOrders(offerId, INVOLVE, tx);
        await adapter.hasTrackingTaps(offerId, INVOLVE, tx);
        await adapter.hasSavedLinks(offerId, INVOLVE, tx);
        await adapter.hasClaims(offerId, tx);
      });

      expect(chain).toEqual(
        Array.from({ length: 4 }, () => [
          ['session', [SESSION]],
          ['exec', []],
        ]).flat(),
      );
    });

    it('answers true when the read finds a row', async () => {
      for (const model of [
        conversionModel,
        trackingTapModel,
        deeplinkModel,
        missionOrderModel,
      ]) {
        model.exists.mockReturnValueOnce(
          execQuery({ _id: 'found' }, ['session']),
        );
      }

      await expect(adapter.hasOrders(offerId, INVOLVE, null)).resolves.toBe(
        true,
      );
      await expect(
        adapter.hasTrackingTaps(offerId, INVOLVE, null),
      ).resolves.toBe(true);
      await expect(adapter.hasSavedLinks(offerId, INVOLVE, null)).resolves.toBe(
        true,
      );
      await expect(adapter.hasClaims(offerId, null)).resolves.toBe(true);
    });

    it('a manual programme: orders by its catalogue identity, taps under the manual partner, and no saved-link read', async () => {
      await expect(adapter.hasOrders(offerId, MANUAL, null)).resolves.toBe(
        false,
      );
      await expect(
        adapter.hasTrackingTaps(offerId, MANUAL, null),
      ).resolves.toBe(false);
      await expect(adapter.hasSavedLinks(offerId, MANUAL, null)).resolves.toBe(
        false,
      );

      expect(conversionModel.exists.mock.calls).toEqual([
        [{ catalog_offer_source: 'manual', catalog_offer_id: 900001 }],
      ]);
      expect(trackingTapModel.exists.mock.calls).toEqual([
        [{ offer_id: 900001, partner: 'manual' }],
      ]);
      expect(deeplinkModel.exists).not.toHaveBeenCalled();
    });

    it('another network: each read by its own source', async () => {
      await adapter.hasOrders(offerId, NETWORK, null);
      await adapter.hasTrackingTaps(offerId, NETWORK, null);
      await adapter.hasSavedLinks(offerId, NETWORK, null);

      expect(conversionModel.exists.mock.calls).toEqual([
        [{ offer_id: 501, source: 'accesstrade' }],
      ]);
      expect(trackingTapModel.exists.mock.calls).toEqual([
        [{ offer_id: 501, partner: 'accesstrade' }],
      ]);
      expect(deeplinkModel.exists.mock.calls).toEqual([
        [{ offer_id: 501, source: 'accesstrade' }],
      ]);
    });

    it.each<[string, Record<string, unknown>]>([
      ['no offer_id', { source: 'involve' }],
      ['offer_id as text', { source: 'involve', offer_id: '501' }],
      ['offer_id NaN', { source: 'involve', offer_id: Number.NaN }],
    ])(
      'a programme with %s: no order, tap or saved-link read at all',
      async (_case, programme) => {
        await expect(adapter.hasOrders(offerId, programme, null)).resolves.toBe(
          false,
        );
        await expect(
          adapter.hasTrackingTaps(offerId, programme, null),
        ).resolves.toBe(false);
        await expect(
          adapter.hasSavedLinks(offerId, programme, null),
        ).resolves.toBe(false);

        expect(conversionModel.exists).not.toHaveBeenCalled();
        expect(trackingTapModel.exists).not.toHaveBeenCalled();
        expect(deeplinkModel.exists).not.toHaveBeenCalled();
      },
    );
  });

  describe('a store failure', () => {
    it('reaches the caller from every call: none is caught', async () => {
      const down = new Error('store down');
      const rejecting = (methods: readonly string[]) => {
        const q = query(undefined, methods);
        q.then = (_ok?: unknown, onRejected?: (reason: unknown) => unknown) =>
          Promise.reject(down).then(undefined, onRejected);
        return q;
      };
      offerModel.findById.mockImplementation(() =>
        rejecting(['session', 'read', 'lean']),
      );
      offerModel.findOneAndDelete.mockRejectedValue(down);
      offerModel.deleteOne.mockRejectedValue(down);
      favoriteOfferModel.deleteMany.mockRejectedValue(down);
      topBrandConfigModel.updateOne.mockRejectedValue(down);
      searchBoostModel.deleteMany.mockRejectedValue(down);
      for (const model of [
        conversionModel,
        trackingTapModel,
        deeplinkModel,
        missionOrderModel,
      ]) {
        model.exists.mockImplementation(() => ({
          session: () => ({ exec: () => Promise.reject(down) }),
        }));
      }
      const INVOLVE = { source: 'involve', offer_id: 501 };

      for (const call of [
        () => adapter.findOffer(offerId),
        () => adapter.findOfferOnPrimary(offerId),
        () => adapter.offerIsStored(offerId),
        () => adapter.deleteOfferUnlessProviderBound(offerId),
        () =>
          inRun((tx) =>
            adapter.deleteOfferUnlessProviderBoundInRun(offerId, tx),
          ),
        () => adapter.deleteFavorites(offerId, null),
        () => adapter.removeFromTopBrands(offerId, null),
        () => adapter.deleteSearchBoosts(offerId, null),
        () => adapter.hasOrders(offerId, INVOLVE, null),
        () => adapter.hasTrackingTaps(offerId, INVOLVE, null),
        () => adapter.hasSavedLinks(offerId, INVOLVE, null),
        () => adapter.hasClaims(offerId, null),
      ]) {
        await expect(call()).rejects.toBe(down);
      }
    });
  });
});
