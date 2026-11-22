import { Types } from 'mongoose';

import { FakeUserAccount } from './user-account.fake';
import {
  describeUserAccountPortContract,
  type UserAccountContractHarness,
} from './user-account.port.contract';
import type { UserAccountPort } from './user-account.port';

const fake = new FakeUserAccount();

const harness: UserAccountContractHarness = {
  port: () => fake,
  reset: () => {
    fake.rows.length = 0;
    fake.fail = null;
    return Promise.resolve();
  },
  stored: () => Promise.resolve(fake.rows.map((row) => ({ ...row }))),
  seed: (row) => {
    fake.rows.push({ ...row });
    return Promise.resolve();
  },
  brokenPort: () => {
    const broken = new FakeUserAccount();
    broken.fail = Object.assign(new Error('users store is down'), {
      name: 'MongoServerError',
    });
    return broken;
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
