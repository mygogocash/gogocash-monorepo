import {
  FakeUserLoginModel,
  storeRefusal,
} from 'src/auth/testing/fake-user-login-model';

import { MongoTelegramMemberAdapter } from './telegram-member.mongo.adapter';
import { describeTelegramMemberPortContract } from './telegram-member.port.contract';

/**
 * #6399 Part 10: the Telegram login's member port contract in CI, on the
 * shipped `MongoTelegramMemberAdapter` over an in-memory `User` model that
 * hydrates on the real schema (so a stored number casts to text) and reads
 * each filter as MongoDB does.
 * `telegram-member.port.contract.mongo.spec.ts` runs the same cases on a real
 * replica set and stays the authority.
 */
const model = new FakeUserLoginModel();

describeTelegramMemberPortContract('fake', {
  port: () => new MongoTelegramMemberAdapter(model as never),
  brokenPort: () => {
    const broken = new FakeUserLoginModel();
    broken.failWith = storeRefusal();
    return new MongoTelegramMemberAdapter(broken as never);
  },
  reset: async () => {
    model.rows.length = 0;
  },
  seed: async (rows) => {
    model.rows.push(...rows.map((row) => ({ ...row })));
  },
});
