import { Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoCategoryIntegrityAdapter } from './category-integrity.mongo.adapter';
import { describeCategoryIntegrityPortContract } from './category-integrity.port.contract';
import {
  FakeCategoryIntegrityStore,
  throwingCategoryIntegrityModel,
} from './testing/fake-category-integrity-store';

/**
 * The port contract on the real adapter over the in-memory store, so CI
 * (which skips the replica-set spec) runs it too (#6462 Part 8; the policies
 * and lifecycle commands since Part 10).
 */
describe('MongoCategoryIntegrityAdapter on the fake store (#6462 Part 8)', () => {
  const store = new FakeCategoryIntegrityStore();
  // Copies: the store updates a row in place, and a test compares before with after.
  const byId = (rows: Array<Record<string, unknown>>) =>
    rows
      .map((row) => ({ ...row }))
      .sort((left, right) => String(left._id).localeCompare(String(right._id)));

  describeCategoryIntegrityPortContract('fake', () => ({
    port: () =>
      new MongoCategoryIntegrityAdapter(
        store.categoryModel() as never,
        store.offerModel() as never,
        store.sourceModel() as never,
        store.stateModel() as never,
        store.policyModel() as never,
        store.commandModel() as never,
      ),
    transactions: () =>
      new MongoTransactionAdapter(store.connection() as never),
    brokenPort: () =>
      new MongoCategoryIntegrityAdapter(
        throwingCategoryIntegrityModel() as never,
        throwingCategoryIntegrityModel() as never,
        throwingCategoryIntegrityModel() as never,
        throwingCategoryIntegrityModel() as never,
        throwingCategoryIntegrityModel() as never,
        throwingCategoryIntegrityModel() as never,
      ),
    reset: async () => store.reset(),
    newId: () => new Types.ObjectId(),
    sameId: (left, right) =>
      left instanceof Types.ObjectId &&
      right instanceof Types.ObjectId &&
      left.equals(right),
    idText: (id) => (id as Types.ObjectId).toHexString(),
    storeLatches: async (rows) => {
      store.states.push(...rows.map((row) => ({ ...row })));
    },
    storeCategories: async (rows) => {
      store.categories.push(...rows.map((row) => ({ ...row })));
    },
    storeAliases: async (rows) => {
      store.sources.push(...rows.map((row) => ({ ...row })));
    },
    storeOffers: async (rows) => {
      store.offers.push(...rows.map((row) => ({ ...row })));
    },
    storePolicies: async (rows) => {
      store.policies.push(...rows.map((row) => ({ ...row })));
    },
    storeCommands: async (rows) => {
      store.commands.push(...rows.map((row) => ({ ...row })));
    },
    categoryRows: async () => byId(store.categories),
    aliasRows: async () => byId(store.sources),
    policyRows: async () => byId(store.policies),
    commandRows: async () => byId(store.commands),
    withoutBookkeeping: (row) => row,
  }));
});
