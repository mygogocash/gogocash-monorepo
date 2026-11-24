import { Types } from 'mongoose';

import { describePolicyPortContract } from './policy.port.contract';
import { FakePolicyStore } from './testing/fake-policy-store';

/**
 * The port contract on the in-memory store (#6462 Part 11), so CI, which
 * skips the replica-set spec, runs it too.
 */
describe('FakePolicyStore (#6462 Part 11)', () => {
  const store = new FakePolicyStore();
  const byIdText = (rows: Array<Record<string, unknown>>) =>
    rows
      .map((row) => ({ ...row }))
      .sort((left, right) => String(left._id).localeCompare(String(right._id)));

  describePolicyPortContract('fake', () => ({
    port: () => store,
    transactions: () => store.transactions(),
    brokenPort: () => store.brokenPort(),
    brokenPoliciesPort: () => store.withFailingPolicies(),
    reset: async () => store.reset(),
    newId: () => new Types.ObjectId(),
    idText: (id) => String(id),
    storeCategories: async (rows) => store.storeCategories(rows),
    storePolicies: async (rows) => store.storePolicies(rows),
    storeCategoryIn: async (tx, row) => store.storeCategories([row], tx),
    policyRows: async () => byIdText(store.policies),
    holdTermsTemplate: async (templateId) =>
      store.holdTermsTemplate(templateId),
  }));
});
