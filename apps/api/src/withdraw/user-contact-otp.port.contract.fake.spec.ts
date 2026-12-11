import { fakeUserContactOtpStore } from './testing/fake-user-contact-otp-store';
import { MongoUserContactOtpAdapter } from './user-contact-otp.mongo.adapter';
import { describeUserContactOtpPortContract } from './user-contact-otp.port.contract';

describe('UserContactOtpPort contract on in-memory models', () => {
  const clean = fakeUserContactOtpStore();
  const broken = fakeUserContactOtpStore(true);

  const adapter = (store: typeof clean) =>
    new MongoUserContactOtpAdapter(
      store.models.otpModel as never,
      store.models.userModel as never,
      store.models.identityModel as never,
    );

  describeUserContactOtpPortContract('fake', () => ({
    port: () => adapter(clean),
    brokenPort: () => adapter(broken),
    reset: () => clean.reset(),
    seed: (data) => clean.seed(data),
    storedUsers: () => clean.storedUsers(),
    storedOtps: () => clean.storedOtps(),
  }));
});
