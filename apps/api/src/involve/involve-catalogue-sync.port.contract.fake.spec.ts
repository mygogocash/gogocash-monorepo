import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  isMongoDuplicateKey,
  MongoTransactionAdapter,
} from 'src/data-access/transaction.mongo.adapter';

import { MongoInvolveCatalogueSyncAdapter } from './involve-catalogue-sync.mongo.adapter';
import {
  describeInvolveCatalogueSyncPortContract,
  idOf,
  type InvolveCatalogueSyncContractHarness,
  type SeedRow,
  type StoredRow,
} from './involve-catalogue-sync.port.contract';
import { FakeCatalogueSyncStore } from './testing/fake-involve-catalogue-sync-models';
import { describeInvolveCatalogueSwitch } from './testing/involve-catalogue-switch.scenarios';

/**
 * #6465 Part 9: the catalogue-sync port's contract in CI. The REAL MongoDB
 * adapter runs over in-memory stand-ins for its two models, and the real
 * `MongoTransactionAdapter` over their connection, so the adapter's own calls
 * and its use of the transaction token are part of the CI gate;
 * `involve-catalogue-sync.port.contract.mongo.spec.ts` runs the same contract
 * on a real replica set.
 */
const store = FakeCatalogueSyncStore.working();
const broken = FakeCatalogueSyncStore.broken();

const adapterOn = (on: FakeCatalogueSyncStore) =>
  new MongoInvolveCatalogueSyncAdapter(
    on.offerModel as never,
    on.feeRateModel as never,
  );

/** `id` becomes an ObjectId `_id`. */
const asStored = ({ id, ...fields }: SeedRow) => ({
  _id: new Types.ObjectId(id),
  ...fields,
});

/** Each ObjectId as hex, in `_id` order. */
const asHex = (rows: Record<string, unknown>[]): StoredRow[] =>
  rows
    .map(
      (row) =>
        Object.fromEntries(
          Object.entries(row).map(([key, value]) => [
            key,
            value instanceof Types.ObjectId ? value.toHexString() : value,
          ]),
        ) as StoredRow,
    )
    .sort((a, b) => a._id.localeCompare(b._id));

const inMemory = (): InvolveCatalogueSyncContractHarness => ({
  port: () => adapterOn(store),
  brokenPort: () => adapterOn(broken),
  reset: async () => store.reset(),
  seedOffers: async (rows) => store.insertOffers(rows.map(asStored)),
  seedFeeRates: async (rows) => store.insertFeeRates(rows.map(asStored)),
  storedOffers: async () => asHex(store.offerRows()),
  offerId: (id) => new Types.ObjectId(id),
  isStoreDuplicate: isMongoDuplicateKey,
  run: (fn) => new MongoTransactionAdapter(store.connection as never).run(fn),
});

describeInvolveCatalogueSyncPortContract('in-memory models', inMemory);

// #6465 Part 10: the service on the port, over the same store.
describeInvolveCatalogueSwitch('in-memory models', inMemory);

/**
 * A write outside a run keeps the store's own error: the port rejects with the
 * very object the store threw, so a caller's `code === 11000` test still
 * works. The shared contract cannot tell a wrapper that copies `code` from the
 * original, so each write meets a store stub that rejects with one sentinel.
 */
describe('MongoInvolveCatalogueSyncAdapter outside a run: the store error is kept', () => {
  const duplicate = Object.assign(new Error('sentinel duplicate'), {
    code: 11000,
  });
  const other = Object.assign(new Error('sentinel failure'), {
    code: 'other',
  });
  const over = (sentinel: Error) =>
    new MongoInvolveCatalogueSyncAdapter(
      { updateOne: () => Promise.reject(sentinel) } as never,
      {} as never,
    );

  it.each([
    [
      'relinkTrackingIdentity',
      (a: MongoInvolveCatalogueSyncAdapter) =>
        a.relinkTrackingIdentity(new Types.ObjectId(idOf(1)), {}, null),
    ],
    [
      'writeClaimedProgramme',
      (a: MongoInvolveCatalogueSyncAdapter) =>
        a.writeClaimedProgramme(1, null, {}, null),
    ],
    [
      'refreshProgramme',
      (a: MongoInvolveCatalogueSyncAdapter) =>
        a.refreshProgramme(1, { $set: {} }, true, null),
    ],
  ])(
    '%s rejects with the same duplicate error object',
    async (_name, write) => {
      await expect(write(over(duplicate))).rejects.toBe(duplicate);
    },
  );

  it('insertImportedOffer rejects with the same object for a failure that is not a duplicate', async () => {
    await expect(over(other).insertImportedOffer(1, {}, null)).rejects.toBe(
      other,
    );
  });

  it('insertImportedOffer answers duplicate for the duplicate code, as main does, with the same object as its cause', async () => {
    const answer = await over(duplicate).insertImportedOffer(1, {}, null);
    expect(answer).toStrictEqual({ outcome: 'duplicate', cause: duplicate });
    expect((answer as { cause: unknown }).cause).toBe(duplicate);
  });
});

/**
 * A real server honours `select: 'offer_name -_id'`; the in-memory models do
 * not model it, so they refuse it. They refuse it on a miss too: a read that
 * finds nothing must not hide that the guard is there.
 */
describe('the in-memory models refuse a select that excludes a field', () => {
  it.each(['readClaimedProgramme', 'readRefreshProgramme'] as const)(
    '%s refuses the exclusion whether or not a programme matches',
    async (method) => {
      const own = FakeCatalogueSyncStore.working();
      const adapter = adapterOn(own);
      const refusal = /do not take the select exclusion -_id/;
      await expect(adapter[method](1, 'offer_name -_id')).rejects.toThrow(
        refusal,
      );
      own.insertOffers([
        { _id: new Types.ObjectId(idOf(1)), source: 'involve', offer_id: 1 },
      ]);
      await expect(adapter[method](1, 'offer_name -_id')).rejects.toThrow(
        refusal,
      );
    },
  );
});

/**
 * The in-memory transaction commits only what the run wrote. A write another
 * caller commits meanwhile stays (the shared contract pins that); the cases
 * the contract cannot run on a real server, a write to the same row, are
 * refused rather than resolved silently.
 */
describe('the in-memory transaction at commit', () => {
  const holder = {
    _id: new Types.ObjectId(idOf(1)),
    source: 'involve',
    offer_id: 1,
    merchant_id: 1,
    offer_name: 'Before',
  };

  it('refuses a commit over a row that was changed outside the run, and keeps the outside write', async () => {
    const own = FakeCatalogueSyncStore.working();
    own.insertOffers([holder]);
    const adapter = adapterOn(own);
    await expect(
      new MongoTransactionAdapter(own.connection as never).run(async (tx) => {
        await adapter.refreshProgramme(
          1,
          { $set: { offer_name: 'Inside' } },
          false,
          tx,
        );
        await adapter.refreshProgramme(
          1,
          { $set: { offer_name: 'Outside' } },
          false,
          null,
        );
      }),
    ).rejects.toThrow(/changed outside it/);
    expect(own.offerRows()[0].offer_name).toBe('Outside');
  });

  it('refuses a commit whose insert meets a unique key an outside insert took meanwhile, as a duplicate', async () => {
    const own = FakeCatalogueSyncStore.working();
    const adapter = adapterOn(own);
    const fields = { source: 'involve', merchant_id: 3, offer_name: 'New' };
    await expect(
      new MongoTransactionAdapter(own.connection as never).run(async (tx) => {
        await adapter.insertImportedOffer(
          7,
          { ...fields, provider_external_id: 'ext-1' },
          tx,
        );
        await adapter.insertImportedOffer(
          8,
          { ...fields, provider_external_id: 'ext-1' },
          null,
        );
      }),
    ).rejects.toBeInstanceOf(DuplicateKeyError);
    expect(own.offerRows().map((row) => row.offer_id)).toStrictEqual([8]);
  });
});
