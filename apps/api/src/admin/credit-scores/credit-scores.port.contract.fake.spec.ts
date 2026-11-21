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
 * #6402 Part 23a: the credit-score port's shared contract, run in CI on the
 * REAL MongoDB adapter over the in-memory collections (filters, sorts,
 * windows, projections and pipelines evaluated, values compared as MongoDB
 * compares them, an operator or stage the reads do not build refused). The
 * same contract runs on a real replica set in
 * `credit-scores.port.contract.mongo.spec.ts`.
 */
const COLLECTION: Record<StoreKind, keyof CreditScoresModels> = {
  members: 'users',
  configs: 'configs',
  scoreChanges: 'audits',
  conversions: 'conversions',
};

const adapterOn = (models: CreditScoresModels) =>
  new MongoCreditScoresAdapter(
    models.users as never,
    models.configs as never,
    models.audits as never,
    models.conversions as never,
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
    brokenPort: () => {
      const broken = creditScoresModels();
      for (const model of Object.values(broken)) {
        model.collection.failWith = new Error('store down');
      }
      return adapterOn(broken);
    },
  };
});
