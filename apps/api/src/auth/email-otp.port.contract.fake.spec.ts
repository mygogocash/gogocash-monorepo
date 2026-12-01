import { describeEmailOtpPortContract } from './email-otp.port.contract';
import { FakeEmailOtp } from './testing/fake-email-otp';

/**
 * #6399 Part 5: the email OTP port's shared contract in CI, on the in-memory
 * fake. `email-otp.port.contract.mongo.spec.ts` runs the same cases on a real
 * replica set and stays the authority: a case that passes here and fails
 * there means the fake drifted from MongoDB, so fix the fake.
 */
const store = new FakeEmailOtp();
const byId = (a: { _id: { toHexString(): string } }, b: typeof a) =>
  a._id.toHexString() < b._id.toHexString() ? -1 : 1;

describeEmailOtpPortContract('fake', {
  port: () => store,
  brokenPort: () => {
    const broken = new FakeEmailOtp([]);
    broken.fail = Object.assign(new Error('the store refused the command'), {
      name: 'MongoServerError',
      code: 166,
    });
    return broken;
  },
  reset: async () => {
    store.rows.length = 0;
  },
  seed: async (rows) => {
    store.rows.push(...rows.map((row) => ({ ...row })));
  },
  stored: async () => [...store.rows].sort(byId).map((row) => ({ ...row })),
});
