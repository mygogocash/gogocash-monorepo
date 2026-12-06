import { Types } from 'mongoose';

import { MongoTelegramAuthReplayAdapter } from './telegram-auth-replay.mongo.adapter';
import {
  DUPLICATE_EXPIRY,
  describeTelegramAuthReplayPortContract,
} from './telegram-auth-replay.port.contract';
import { FakeOneTimeStoreModel } from './testing/fake-one-time-store-model';

/**
 * #6399 Part 11: the Telegram replay ledger port's shared contract in CI, on
 * the shipped `MongoTelegramAuthReplayAdapter` over an in-memory model that
 * reads every filter as MongoDB does and never casts. The duplicate port's
 * model is unique on the expiry too and holds a row with `DUPLICATE_EXPIRY`,
 * as the MongoDB leg's copy of the collection does.
 * `telegram-auth-replay.port.contract.mongo.spec.ts` runs the same cases on
 * a real replica set and stays the authority.
 */
const model = new FakeOneTimeStoreModel(['signature_digest']);
const byId = (a: { _id: { toHexString(): string } }, b: typeof a) =>
  a._id.toHexString() < b._id.toHexString() ? -1 : 1;

describeTelegramAuthReplayPortContract('fake', {
  port: () => new MongoTelegramAuthReplayAdapter(model as never),
  brokenPort: () => {
    const broken = new FakeOneTimeStoreModel(['signature_digest']);
    broken.fail = Object.assign(new Error('the store refused the command'), {
      name: 'MongoServerError',
      code: 166,
    });
    return new MongoTelegramAuthReplayAdapter(broken as never);
  },
  duplicatePort: async () => {
    const duplicate = new FakeOneTimeStoreModel(
      ['signature_digest', 'expires_at'],
      [
        {
          _id: new Types.ObjectId(),
          signature_digest: 'z'.repeat(64),
          expires_at: DUPLICATE_EXPIRY,
        },
      ],
    );
    return new MongoTelegramAuthReplayAdapter(duplicate as never);
  },
  reset: async () => {
    model.rows.length = 0;
  },
  seed: async (rows) => {
    model.rows.push(...rows.map((row) => ({ ...row })));
  },
  stored: async () =>
    [...model.rows]
      .sort(byId)
      .map(({ createdAt: _c, updatedAt: _u, ...row }) => ({ ...row })),
});
