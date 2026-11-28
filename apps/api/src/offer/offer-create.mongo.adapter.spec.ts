import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { MongoOfferCreateAdapter } from './offer-create.mongo.adapter';

/**
 * #6463 Part 16: `MongoOfferCreateAdapter` over a model stand-in, so CI sees
 * the exact calls the adapter sends (the real-MongoDB specs skip in CI). The
 * expectations are the calls `OfferService.createAdminOffer` made on the
 * model before the move (`offer.service.ts:1783`, `:1983` and `:2064` at
 * `f8209e3b1`): each call's arguments, every chain method in order, and the
 * session each carries.
 *
 * The owner read's stand-in query has only the chain methods the service
 * called, so a `lean`, a projection or a session that is added fails as a
 * missing method, and a chain call that is dropped or reordered fails the
 * recorded order.
 */
const OWNER = new Types.ObjectId('646316c0ffee0000000000bb');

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

/** A stand-in document: `toObject()` answers a fresh copy of `row`. */
function document(row: Record<string, unknown>) {
  return { toObject: jest.fn(() => ({ ...row })) };
}

function duplicate(): Error {
  return Object.assign(new Error('E11000 duplicate key error'), {
    code: 11000,
  });
}

describe('MongoOfferCreateAdapter calls (#6463 Part 16)', () => {
  let chain: Array<[string, unknown[]]>;
  let offerModel: { create: jest.Mock; findById: jest.Mock };
  let adapter: MongoOfferCreateAdapter;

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

  beforeEach(() => {
    chain = [];
    offerModel = { create: jest.fn(), findById: jest.fn() };
    adapter = new MongoOfferCreateAdapter(offerModel as never);
  });

  describe('create', () => {
    const fields = Object.freeze({
      _id: OWNER,
      offer_name: 'Shape - CPS',
      source: 'manual',
    });

    it('outside a run sends create(fields): the one document, no options argument, and answers toObject()', async () => {
      const created = document({ ...fields, __v: 0 });
      offerModel.create.mockResolvedValue(created);

      const row = await adapter.create(fields, null);

      expect(offerModel.create).toHaveBeenCalledTimes(1);
      expect(offerModel.create.mock.calls[0]).toHaveLength(1);
      expect(offerModel.create.mock.calls[0][0]).toBe(fields);
      expect(created.toObject).toHaveBeenCalledTimes(1);
      expect(created.toObject).toHaveBeenCalledWith();
      expect(row).toEqual({ ...fields, __v: 0 });
    });

    it('in a run sends create([fields], { session }) with the run session, and answers the first document toObject()', async () => {
      const created = document({ ...fields, __v: 0 });
      offerModel.create.mockResolvedValue([created]);

      const row = await inRun((tx) => adapter.create(fields, tx));

      expect(offerModel.create).toHaveBeenCalledTimes(1);
      const [docs, options] = offerModel.create.mock.calls[0] as [
        unknown[],
        { session: unknown },
      ];
      expect(offerModel.create.mock.calls[0]).toHaveLength(2);
      expect(docs).toHaveLength(1);
      expect(docs[0]).toBe(fields);
      expect(Object.keys(options)).toEqual(['session']);
      expect(options.session).toBe(SESSION);
      expect(row).toEqual({ ...fields, __v: 0 });
    });

    it("outside a run lets a duplicate key through as the store's own error", async () => {
      const refused = duplicate();
      offerModel.create.mockRejectedValue(refused);

      await expect(adapter.create(fields, null)).rejects.toBe(refused);
    });

    it('in a run turns a duplicate key into DuplicateKeyError, with the store error as its cause', async () => {
      const refused = duplicate();
      offerModel.create.mockRejectedValue(refused);

      const error = await inRun((tx) => adapter.create(fields, tx)).catch(
        (thrown: unknown) => thrown,
      );

      expect(error).toBeInstanceOf(DuplicateKeyError);
      expect((error as DuplicateKeyError).cause).toBe(refused);
    });

    it('in a run poisons the token on a duplicate key, so the run fails even when the caller goes on', async () => {
      offerModel.create.mockRejectedValue(duplicate());

      const error = await inRun(async (tx) => {
        await adapter.create(fields, tx).catch(() => undefined);
        return 'went on';
      }).catch((thrown: unknown) => thrown);

      expect(error).toBeInstanceOf(DuplicateKeyError);
    });

    it('in a run lets any other store error through unchanged', async () => {
      const down = new Error('the store is down');
      offerModel.create.mockRejectedValue(down);

      await expect(inRun((tx) => adapter.create(fields, tx))).rejects.toBe(
        down,
      );
    });
  });

  describe('committedOffer', () => {
    it("sends findById(ObjectId).read('primary').exec(), hydrated, and answers toObject()", async () => {
      const found = document({ _id: OWNER, offer_name: 'Found' });
      offerModel.findById.mockReturnValue(execQuery(found, ['read']));

      const row = await adapter.committedOffer(OWNER.toHexString());

      expect(offerModel.findById).toHaveBeenCalledTimes(1);
      const [id] = offerModel.findById.mock.calls[0] as [unknown];
      expect(offerModel.findById.mock.calls[0]).toHaveLength(1);
      expect(id).toBeInstanceOf(Types.ObjectId);
      expect(String(id)).toBe(OWNER.toHexString());
      expect(chain).toEqual([
        ['read', ['primary']],
        ['exec', []],
      ]);
      expect(found.toObject).toHaveBeenCalledWith();
      expect(row).toEqual({ _id: OWNER, offer_name: 'Found' });
    });

    it('answers null when no offer has the id', async () => {
      offerModel.findById.mockReturnValue(execQuery(null, ['read']));

      await expect(
        adapter.committedOffer(OWNER.toHexString()),
      ).resolves.toBeNull();
    });

    it('lets a store error through', async () => {
      const down = new Error('the store is down');
      offerModel.findById.mockReturnValue({
        read: () => ({ exec: () => Promise.reject(down) }),
      });

      await expect(adapter.committedOffer(OWNER.toHexString())).rejects.toBe(
        down,
      );
    });
  });
});
