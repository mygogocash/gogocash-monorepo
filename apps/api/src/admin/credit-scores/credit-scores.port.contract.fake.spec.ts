import { MongoCreditScoresAdapter } from './credit-scores.mongo.adapter';
import {
  describeCreditScoresPortContract,
  type StoreKind,
} from './credit-scores.port.contract';
import {
  creditScoresModels,
  type CreditScoresModels,
} from './testing/fake-credit-scores-models';

/**
 * #6402 Parts 23a and 23b: the credit-score port's shared contract, run in
 * CI on the REAL MongoDB adapter over the in-memory collections (filters,
 * sorts, windows, projections, pipelines and writes evaluated, values
 * compared as MongoDB compares them, an operator, option or stage the port
 * does not build refused). The same contract runs on a real replica set in
 * `credit-scores.port.contract.mongo.spec.ts`.
 */
const COLLECTION: Record<StoreKind, keyof CreditScoresModels> = {
  members: 'users',
  configs: 'configs',
  scoreChanges: 'audits',
  conversions: 'conversions',
  memberships: 'memberships',
};

const adapterOn = (models: CreditScoresModels) =>
  new MongoCreditScoresAdapter(
    models.users as never,
    models.configs as never,
    models.audits as never,
    models.conversions as never,
    models.memberships as never,
  );

describeCreditScoresPortContract('in-memory collections', () => {
  let models = creditScoresModels();
  return {
    port: () => adapterOn(models),
    reset: async () => {
      models = creditScoresModels();
    },
    store: async (kind, ...rows) => {
      models[COLLECTION[kind]].collection.docs.push(
        ...rows.map((row) => ({ ...row })),
      );
    },
    rows: async (kind) =>
      models[COLLECTION[kind]].collection.docs.map((row) => ({ ...row })),
    brokenPort: () => {
      const broken = creditScoresModels();
      for (const model of Object.values(broken)) {
        model.collection.failWith = new Error('store down');
      }
      return adapterOn(broken);
    },
  };
});
