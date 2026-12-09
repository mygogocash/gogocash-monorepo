import { MongoPayoutShadowHistogramAdapter } from './payout-shadow-histogram.mongo.adapter';
import { describePayoutShadowHistogramPortContract } from './payout-shadow-histogram.port.contract';
import { PAYOUT_SHADOW_COLLECTION } from './payout-shadow-histogram.store';
import {
  BROKEN_SHADOW_STORE_CODE,
  fakePayoutShadowHistogramStore,
  INDEX_OPTIONS_CONFLICT,
} from './testing/fake-payout-shadow-histogram-store';

/**
 * #6405 Part 8: the shadow histogram port's contract on the real MongoDB
 * adapter over an in-memory stand-in for its connection
 * (`testing/fake-payout-shadow-histogram-store.ts`), so the contract runs in
 * CI, where the real-MongoDB spec skips.
 */
describe('payout shadow histogram storage on an in-memory stand-in', () => {
  const clean = fakePayoutShadowHistogramStore();
  const broken = fakePayoutShadowHistogramStore(true);

  describePayoutShadowHistogramPortContract('fake', () => ({
    port: () =>
      new MongoPayoutShadowHistogramAdapter(clean.connection as never),
    brokenPort: () =>
      new MongoPayoutShadowHistogramAdapter(broken.connection as never),
    reset: async () => clean.reset(),
    store: async (rows) => clean.store(rows),
    stored: async () => clean.stored(),
    indexes: async () =>
      clean.indexes().map((index) => ({
        key: index.key,
        ...(index.expireAfterSeconds === undefined
          ? {}
          : { forgetAfterSeconds: index.expireAfterSeconds }),
      })),
    isStoreDownError: (error) =>
      (error as { code?: unknown } | null)?.code === BROKEN_SHADOW_STORE_CODE,
    buildIndex: async (index) => {
      await clean.connection
        .collection(PAYOUT_SHADOW_COLLECTION)
        .createIndex(
          index.key,
          index.forgetAfterSeconds === undefined
            ? {}
            : { expireAfterSeconds: index.forgetAfterSeconds },
        );
      clean.names.length = 0;
    },
    isIndexConflictError: (error) =>
      (error as { code?: unknown } | null)?.code === INDEX_OPTIONS_CONFLICT,
  }));

  it('asks only for the documented collection', async () => {
    clean.reset();
    const adapter = new MongoPayoutShadowHistogramAdapter(
      clean.connection as never,
    );
    await adapter.ensureIndexes();
    await adapter.countRejection(
      {
        _id: '2026-08-25::CreateWithdrawDto::bank_name::too_long',
        day: '2026-08-25',
        dto: 'CreateWithdrawDto',
        field: 'bank_name',
        reason: 'too_long',
      },
      new Date('2026-08-25T12:00:00.000Z'),
      new Date('2026-11-23T12:00:00.000Z'),
    );
    expect(new Set(clean.names)).toEqual(new Set([PAYOUT_SHADOW_COLLECTION]));
  });
});
