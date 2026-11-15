import { createFakeAdsStore, FakeCollection } from './fake-ads-store';
import { describeFakeAdsStoreFidelity } from './fake-ads-store.fidelity';

/**
 * The fidelity table over the in-memory fake, in CI (#6395 Part 5 review 2).
 * `fake-ads-store.fidelity.mongo.spec.ts` runs the same table on a real
 * MongoDB, so a row that passes here and fails there means the fake drifted:
 * fix the fake, never the expected answer.
 */
const NOW = new Date('2026-11-15T05:00:00.000Z');

describeFakeAdsStoreFidelity('the fake store', async () => {
  const store = createFakeAdsStore(() => NOW);
  const compound = new FakeCollection(
    'fidelity_compound',
    [{ name: 'uniq_ab', fields: ['a', 'b'] }],
    () => NOW,
  );
  return {
    model: store.permitModel,
    insertRaw: async (row) => {
      store.permits.insertRaw(row);
    },
    insertCompound: async (doc) => {
      compound.insertRaw(doc);
    },
    rows: async () => store.permits.docs,
  };
});
