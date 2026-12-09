import { MongoStablecoinWithdrawFeeSeedAdapter } from './stablecoin-withdraw-fee-seed.mongo.adapter';
import { describeStablecoinWithdrawFeeSeedPortContract } from './stablecoin-withdraw-fee-seed.port.contract';
import {
  BROKEN_FEE_RATE_STORE_CODE,
  fakeStablecoinWithdrawFeeSeedStore,
} from './testing/fake-stablecoin-withdraw-fee-seed-store';

/**
 * #6405 Part 8: the stablecoin fee seed port's contract on the real MongoDB
 * adapter over in-memory collection stand-ins under the real Mongoose FeeRate
 * model (`testing/fake-stablecoin-withdraw-fee-seed-store.ts`), so the
 * contract runs in CI, where the real-MongoDB spec skips.
 */
describe('stablecoin fee seed FeeRate calls on in-memory collections', () => {
  const clean = fakeStablecoinWithdrawFeeSeedStore();
  const broken = fakeStablecoinWithdrawFeeSeedStore(true);

  afterAll(async () => {
    await clean.close();
    await broken.close();
  });

  describeStablecoinWithdrawFeeSeedPortContract('fake', () => ({
    port: () => new MongoStablecoinWithdrawFeeSeedAdapter(clean.model),
    brokenPort: () => new MongoStablecoinWithdrawFeeSeedAdapter(broken.model),
    reset: () => clean.reset(),
    store: (rows) => clean.store(rows),
    stored: () => clean.stored(),
    isStoreDownError: (error) =>
      (error as { code?: unknown } | null)?.code === BROKEN_FEE_RATE_STORE_CODE,
  }));
});
