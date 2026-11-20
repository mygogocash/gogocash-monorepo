import {
  fakeMemberReadModels,
  type FakeMemberReadModels,
} from '../member-summary/testing/fake-member-read-models';
import { MongoAdminLookupAdapter } from './admin-lookup.mongo.adapter';
import { describeAdminLookupPortContract } from './admin-lookup.port.contract';

/**
 * #6402 Part 6: the palette lookup port's shared contract, run in CI on the
 * REAL MongoDB adapter over in-memory models (filters cast as the schemas cast
 * them, values compared as MongoDB compares them, a hint that names no index
 * refused). The same contract runs on a real replica set in
 * `admin-lookup.port.contract.mongo.spec.ts`.
 */
const adapterOn = (models: FakeMemberReadModels) =>
  new MongoAdminLookupAdapter(
    models.conversions as never,
    models.withdraws as never,
    models.claims as never,
  );

const MODEL_OF = {
  conversions: 'conversions',
  payouts: 'withdraws',
  claims: 'claims',
} as const;

describeAdminLookupPortContract('in-memory models', () => {
  let models = fakeMemberReadModels();
  return {
    port: () => adapterOn(models),
    reset: async () => {
      models = fakeMemberReadModels();
    },
    store: async (kind, ...rows) => {
      models[MODEL_OF[kind]].docs.push(...rows.map((row) => ({ ...row })));
    },
    brokenPort: () => {
      const broken = fakeMemberReadModels();
      broken.conversions.failWith = new Error('store down');
      broken.withdraws.failWith = new Error('store down');
      broken.claims.failWith = new Error('store down');
      return adapterOn(broken);
    },
  };
});
