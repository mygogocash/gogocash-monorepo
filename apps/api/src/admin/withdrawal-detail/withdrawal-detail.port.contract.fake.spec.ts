import { fakeMemberReadModels } from '../member-summary/testing/fake-member-read-models';
import { MongoWithdrawalDetailAdapter } from './withdrawal-detail.mongo.adapter';
import { describeWithdrawalDetailPortContract } from './withdrawal-detail.port.contract';

/**
 * #6402 Part 6: the withdrawal detail port's shared contract, run in CI on the
 * REAL MongoDB adapter over in-memory models (filters cast as the schema
 * casts them, values compared as MongoDB compares them, a method the reads do
 * not use refused). The same contract runs on a real replica set in
 * `withdrawal-detail.port.contract.mongo.spec.ts`.
 */
describeWithdrawalDetailPortContract('in-memory models', () => {
  let models = fakeMemberReadModels();
  return {
    port: () => new MongoWithdrawalDetailAdapter(models.withdraws as never),
    reset: async () => {
      models = fakeMemberReadModels();
    },
    store: async (...rows) => {
      models.withdraws.docs.push(...rows.map((row) => ({ ...row })));
    },
    brokenPort: () => {
      const broken = fakeMemberReadModels();
      broken.withdraws.failWith = new Error('store down');
      return new MongoWithdrawalDetailAdapter(broken.withdraws as never);
    },
  };
});
