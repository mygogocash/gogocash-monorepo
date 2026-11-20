import { MongoAdminGoGoPassAdapter } from './admin-gogopass.mongo.adapter';
import {
  describeAdminGoGoPassPortContract,
  type StoreKind,
} from './admin-gogopass.port.contract';
import {
  goGoPassModels,
  type GoGoPassModels,
} from './testing/fake-gogopass-store';

/**
 * #6402 Part 9b: the GoGoPass port's shared contract, run in CI on the REAL
 * MongoDB adapter over the in-memory collections (filters and pipelines
 * evaluated, values compared as MongoDB compares them, an operator or stage
 * the reads do not build refused). The same contract runs on a real replica
 * set in `admin-gogopass.port.contract.mongo.spec.ts`.
 */
const COLLECTION: Record<StoreKind, keyof GoGoPassModels> = {
  memberships: 'memberships',
  accounts: 'users',
  waivers: 'redemptions',
  points: 'points',
};

const emptyModels = () =>
  goGoPassModels({ memberships: [], users: [], redemptions: [], points: [] });

const adapterOn = (models: GoGoPassModels) =>
  new MongoAdminGoGoPassAdapter(
    models.memberships as never,
    models.redemptions as never,
    models.points as never,
  );

describeAdminGoGoPassPortContract('in-memory collections', () => {
  let models = emptyModels();
  return {
    port: () => adapterOn(models),
    reset: async () => {
      models = emptyModels();
    },
    store: async (kind, ...rows) => {
      models[COLLECTION[kind]].docs.push(...rows.map((row) => ({ ...row })));
    },
    brokenPort: () => {
      const broken = emptyModels();
      for (const collection of Object.values(broken)) {
        collection.failWith = new Error('store down');
      }
      return adapterOn(broken);
    },
  };
});
