import { MembershipSchema } from 'src/admin/membership/schemas/membership.schema';
import { GoGoPassBillingEventSchema } from 'src/customer-billing/schemas/gogopass-billing-ledger.schema';
import { GoGoPassEnrollmentPermitSchema } from 'src/customer-billing/schemas/gogopass-enrollment-permit.schema';

import { MongoGoGoPassAccountLifecycleAdapter } from './gogopass-account-lifecycle.mongo.adapter';
import { describeGoGoPassAccountLifecyclePortContract } from './gogopass-account-lifecycle.port.contract';
import {
  brokenLifecycleModel,
  createFakeCollection,
} from './testing/fake-gogopass-lifecycle';

/**
 * The GoGoPass erasure port's shared contract, run in CI (#6399 Part 6).
 * The real adapter runs over in-memory stand-ins. The MongoDB spec is the
 * authority for the server's own updates. Each stand-in keeps its schema's
 * unique indexes, so a seed production could not hold fails here too.
 */

const HIDDEN = new Set(['_id', '__v', 'createdAt', 'updatedAt']);

function visible(rows: Array<Record<string, unknown>>) {
  return rows.map((row) =>
    Object.fromEntries(Object.entries(row).filter(([key]) => !HIDDEN.has(key))),
  );
}

describe('MongoGoGoPassAccountLifecycleAdapter on the fake store (CI)', () => {
  const memberships = createFakeCollection(MembershipSchema);
  const permits = createFakeCollection(GoGoPassEnrollmentPermitSchema);
  const billing = createFakeCollection(GoGoPassBillingEventSchema);

  const adapter = (membershipModel: unknown = memberships.model) =>
    new MongoGoGoPassAccountLifecycleAdapter(
      membershipModel as never,
      permits.model as never,
      billing.model as never,
    );

  describeGoGoPassAccountLifecyclePortContract('fake store', () => ({
    port: () => adapter(),
    firstWriteFailsPort: () => adapter(brokenLifecycleModel()),
    reset: async () => {
      memberships.reset();
      permits.reset();
      billing.reset();
    },
    stored: async () => ({
      memberships: visible(memberships.rows),
      permits: visible(permits.rows),
      billing: visible(billing.rows),
    }),
    storeMembership: async (row) => {
      memberships.insert(row);
    },
    storePermit: async (row) => {
      permits.insert(row);
    },
    storeBilling: async (row) => {
      billing.insert(row);
    },
    brokenPort: () =>
      new MongoGoGoPassAccountLifecycleAdapter(
        brokenLifecycleModel() as never,
        brokenLifecycleModel() as never,
        brokenLifecycleModel() as never,
      ),
  }));
});
