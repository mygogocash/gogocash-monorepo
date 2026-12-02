import { MongoDailyCheckinMemberAdapter } from './daily-checkin-member.mongo.adapter';
import { describeDailyCheckinMemberPortContract } from './daily-checkin-member.port.contract';
import { FakeCollection, fakeModel } from './testing/fake-mongo';

/**
 * #6403 Part 8r: the check-in member port's shared contract on the real
 * MongoDB adapter over the in-memory stand-in the claim specs use, as a plain
 * spec, so CI runs the adapter's behaviour (the real-MongoDB leg skips there).
 * The stand-in compares ids within one type, as MongoDB does.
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
