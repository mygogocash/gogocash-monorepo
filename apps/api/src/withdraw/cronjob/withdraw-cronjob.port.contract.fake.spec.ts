import { MongoWithdrawCronjobAdapter } from './withdraw-cronjob.mongo.adapter';
import { describeWithdrawCronjobPortContract } from './withdraw-cronjob.port.contract';
import {
  BROKEN_CRONJOB_STORE_CODE,
  fakeWithdrawCronjobStore,
} from './testing/fake-withdraw-cronjob-store';

/**
 * #6405 Part 18: the withdraw cronjob port's contract on the real MongoDB
 * adapter over in-memory collection stand-ins under the real Mongoose
 * Conversion and MissionOrder models (`testing/fake-withdraw-cronjob-store.ts`),
 * so the contract runs in CI, where the real-MongoDB spec skips.
 */
describe('withdraw cronjob Conversion and claim reads on in-memory collections', () => {
  const clean = fakeWithdrawCronjobStore();
  const broken = fakeWithdrawCronjobStore(true);

  afterAll(async () => {
    await clean.close();
    await broken.close();
  });

  describeWithdrawCronjobPortContract('fake', () => ({
    port: () =>
      new MongoWithdrawCronjobAdapter(
        clean.conversionModel,
        clean.missionOrderModel,
      ),
    portWithoutClaims: () =>
      new MongoWithdrawCronjobAdapter(clean.conversionModel),
    brokenPort: () =>
      new MongoWithdrawCronjobAdapter(
        broken.conversionModel,
        broken.missionOrderModel,
      ),
    reset: () => clean.reset(),
    storeConversions: (rows) => clean.storeConversions(rows),
    storeClaims: (rows) => clean.storeClaims(rows),
    isStoreDownError: (error) =>
      (error as { code?: unknown } | null)?.code === BROKEN_CRONJOB_STORE_CODE,
  }));
});
