import {
  MongoConversionOrderNumberKeysAdapter,
  type OrderNumberKeysBackfillConversionModel,
} from './conversion-order-number-keys.mongo.adapter';
import {
  describeConversionOrderNumberKeysPortContract,
  modelWhoseCursorFailsAfter,
} from './conversion-order-number-keys.port.contract';
import { fakeConversionOrderNumberKeysStore } from './testing/fake-conversion-order-number-keys-store';

/**
 * #6405 Part 34c: the order number key backfill's shared contract, run in CI
 * on the REAL MongoDB adapter over an in-memory conversions collection under
 * the real Conversion model (`testing/fake-conversion-order-number-keys-store.ts`).
 * The same contract runs on a real replica set in
 * `conversion-order-number-keys.port.contract.mongo.spec.ts`.
 */
describe('order number key backfill on an in-memory conversions collection', () => {
  const clean = fakeConversionOrderNumberKeysStore();
  const broken = fakeConversionOrderNumberKeysStore(
    Object.assign(new Error('the conversions store refused the operation'), {
      code: 2,
    }),
  );

  afterAll(async () => {
    await clean.close();
    await broken.close();
  });

  // The cast the CLI makes: the adapter takes the two calls it sends.
  const modelOf = (store: typeof clean) =>
    store.conversionModel as unknown as OrderNumberKeysBackfillConversionModel;
  const adapter = (store: typeof clean) =>
    new MongoConversionOrderNumberKeysAdapter(modelOf(store));

  describeConversionOrderNumberKeysPortContract('fake', () => ({
    ...clean,
    port: () => adapter(clean),
    brokenPort: () => adapter(broken),
    portWhoseReadFailsAfter: (rows, error) =>
      new MongoConversionOrderNumberKeysAdapter(
        modelWhoseCursorFailsAfter(modelOf(clean), rows, error),
      ),
  }));
});
