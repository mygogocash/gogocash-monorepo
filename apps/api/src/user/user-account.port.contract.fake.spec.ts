import { Types } from 'mongoose';

import { FakeUserAccount } from './user-account.fake';
import {
  describeUserAccountPortContract,
  type UserAccountContractHarness,
} from './user-account.port.contract';
import type { UserAccountPort } from './user-account.port';

const fake = new FakeUserAccount();

/** A deep copy that keeps ObjectIds and Dates as they are. */
function copy(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return value;
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(copy);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, copy(inner)]),
    );
  }
  return value;
}

const harness: UserAccountContractHarness = {
  port: () => fake,
  reset: () => {
    fake.rows.length = 0;
    fake.fail = null;
    return Promise.resolve();
  },
  stored: () =>
    Promise.resolve(
      fake.rows.map((row) => copy(row) as Record<string, unknown>),
    ),
  seed: (row) => {
    fake.rows.push(copy(row) as Record<string, unknown>);
    return Promise.resolve();
  },
  // Over the same rows, so "writes nothing" reads the rows it would write.
  brokenPort: () => {
    const broken = new FakeUserAccount(fake.rows);
    broken.fail = Object.assign(new Error('users store is down'), {
      name: 'MongoServerError',
    });
    return broken;
  },
  refuseScheduleWrites: async (run) => {
    fake.fail = Object.assign(new Error('Document failed validation'), {
      name: 'MongoServerError',
      code: 121,
    });
    try {
      await run();
    } finally {
      fake.fail = null;
    }
  },
};

describeUserAccountPortContract('fake', harness);

describe('FakeUserAccount keeps ObjectIds as ObjectIds', () => {
  it('returns the seeded ObjectId', async () => {
    const id = new Types.ObjectId();
    await harness.reset();
    await harness.seed({ _id: id, id_firebase: 'keep' });
    const found = await (harness.port() as UserAccountPort).findById(id);
    expect(found?._id).toBeInstanceOf(Types.ObjectId);
  });
});
