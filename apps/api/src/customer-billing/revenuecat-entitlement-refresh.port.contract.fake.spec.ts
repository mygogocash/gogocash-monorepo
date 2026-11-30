import { MongoRevenueCatEntitlementRefreshAdapter } from './revenuecat-entitlement-refresh.mongo.adapter';
import { describeRevenueCatEntitlementRefreshPortContract } from './revenuecat-entitlement-refresh.port.contract';
import { fakeRevenueCatStore } from './testing/fake-revenuecat-store';

/**
 * #6404 Part 5: the entitlement refresh port contract, run in CI on the REAL
 * MongoDB adapter over the in-memory store (filters evaluated, values
 * compared and rows sorted as MongoDB does, the schemas' casts and setters
 * applied, any chain the adapter does not build missing). The same contract
 * runs on a real replica set in
 * `revenuecat-entitlement-refresh.port.contract.mongo.spec.ts`.
 */
describeRevenueCatEntitlementRefreshPortContract(
  'in-memory collections',
  () => {
    let store = fakeRevenueCatStore();
    const adapter = (of: ReturnType<typeof fakeRevenueCatStore>) =>
      new MongoRevenueCatEntitlementRefreshAdapter(
        of.memberships as never,
        of.permits as never,
      );
    return {
      port: () => adapter(store),
      brokenPort: () => {
        const broken = fakeRevenueCatStore();
        broken.memberships.failWith = new Error('store down');
        broken.permits.failWith = new Error('store down');
        return adapter(broken);
      },
      reset: async () => {
        store = fakeRevenueCatStore();
      },
      store: async (collection, ...rows) => {
        const model =
          collection === 'memberships' ? store.memberships : store.permits;
        model.docs.push(...rows.map((row) => ({ ...row })));
      },
    };
  },
);
