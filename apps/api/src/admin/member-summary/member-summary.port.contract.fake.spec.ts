import { MongoMemberSummaryAdapter } from './member-summary.mongo.adapter';
import { describeMemberSummaryPortContract } from './member-summary.port.contract';
import {
  fakeMemberReadModels,
  type FakeMemberReadModels,
} from './testing/fake-member-read-models';

/**
 * #6402 Part 6: the member summary port's shared contract, run in CI on the
 * REAL MongoDB adapter over in-memory models (the aggregation's `$match` and
 * `$group` run with MongoDB's meaning, nothing cast). The same contract runs on
 * a real replica set in `member-summary.port.contract.mongo.spec.ts`.
 */
const adapterOn = (models: FakeMemberReadModels) =>
  new MongoMemberSummaryAdapter(
    models.conversions as never,
    models.withdraws as never,
  );

describeMemberSummaryPortContract('in-memory models', () => {
  let models = fakeMemberReadModels();
  return {
    port: () => adapterOn(models),
    reset: async () => {
      models = fakeMemberReadModels();
    },
    store: async (kind, ...rows) => {
      models[kind].docs.push(...rows.map((row) => ({ ...row })));
    },
    brokenPort: () => {
      const broken = fakeMemberReadModels();
      broken.conversions.failWith = new Error('store down');
      broken.withdraws.failWith = new Error('store down');
      return adapterOn(broken);
    },
  };
});
