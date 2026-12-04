import { Types } from 'mongoose';

import { MongoDailyCheckinMemberAdapter } from './daily-checkin-member.mongo.adapter';
import { describeDailyCheckinMemberPortContract } from './daily-checkin-member.port.contract';
import { FakeCollection, fakeModel } from './testing/fake-mongo';

/**
 * #6403 Part 8r: the check-in member port's shared contract on the real
 * MongoDB adapter over the in-memory stand-in the claim specs use, as a plain
 * spec, so CI runs the adapter's behaviour (the real-MongoDB leg skips there).
 * The stand-in compares an ObjectId with its hex string as equal (it casts),
 * so a wrongly typed id is pinned only by the real-MongoDB leg.
 */
const users = new FakeCollection('users');

/** A model whose every read fails, as the failing view does on MongoDB. */
const brokenModel = {
  findById: () => ({
    lean() {
      return this;
    },
    exec: () => Promise.reject(new Error('the member store is down')),
  }),
};

describeDailyCheckinMemberPortContract('in-memory stand-in', () => ({
  port: () => new MongoDailyCheckinMemberAdapter(fakeModel(users) as never),
  reset: async () => {
    users.docs.splice(0, users.docs.length);
  },
  storeMember: async (row) => {
    users.insert({ ...row });
  },
  brokenPort: () => new MongoDailyCheckinMemberAdapter(brokenModel as never),
}));

describe('the member read keeps its call shape', () => {
  // A boolean answer cannot show what the read fetched, so this pins the
  // query chain the move kept call for call: the id, an `{ _id: 1 }`
  // projection, `.lean()`, then `.exec()`.
  it('sends findById(id, { _id: 1 }) and reads it lean', async () => {
    const id = new Types.ObjectId();
    const lean = jest.fn();
    const exec = jest.fn(async () => ({ _id: id }));
    const query = { lean, exec };
    lean.mockReturnValue(query);
    const findById = jest.fn(() => query);

    const found = await new MongoDailyCheckinMemberAdapter({
      findById,
    } as never).memberExists(id);

    expect(found).toBe(true);
    expect(findById.mock.calls).toEqual([[id, { _id: 1 }]]);
    expect(lean).toHaveBeenCalledTimes(1);
    expect(exec).toHaveBeenCalledTimes(1);
  });
});
