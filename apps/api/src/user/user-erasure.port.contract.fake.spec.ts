import { Types } from 'mongoose';

import { FakeUserErasure } from './user-erasure.fake';
import {
  describeUserErasurePortContract,
  ERASURE_METHODS,
  type ErasureMethod,
} from './user-erasure.port.contract';

type Row = Record<string, unknown> & { _id: Types.ObjectId };
const stores = ERASURE_METHODS.map((): Row[] => []);
const rows = (method: ErasureMethod) => stores[ERASURE_METHODS.indexOf(method)];
const fake = (missing?: ErasureMethod) => {
  const [quest, withdraw, ...optional] = stores;
  return new FakeUserErasure(
    missing === 'deleteQuestActivity' ? undefined! : quest,
    missing === 'deleteWithdrawMethods' ? undefined! : withdraw,
    ...optional.map((store, i) =>
      ERASURE_METHODS[i + 2] === missing ? undefined : store,
    ),
  );
};

describeUserErasurePortContract('fake', {
  port: () => fake(),
  brokenPort: () => {
    const port = fake();
    port.fail = Object.assign(new Error('writes are refused'), {
      name: 'MongoServerError',
      code: 166,
    });
    return port;
  },
  withoutCollection: (method, run) => run(fake(method)),
  reset: async (method) => {
    rows(method).length = 0;
  },
  seed: async (method, seed) => {
    rows(method).push(...seed);
  },
  stored: async (method) => [...rows(method)],
});

it('deletes every preference in a legacy collection without its unique index', async () => {
  const user_id = new Types.ObjectId();
  const decoy = { user_id: String(user_id) };
  const preferences = [{ user_id }, { user_id }, decoy];
  const port = new FakeUserErasure(
    [],
    [],
    undefined,
    undefined,
    undefined,
    preferences,
  );
  expect(await port.deleteNotificationPreferences(user_id)).toStrictEqual({
    deletedCount: 2,
  });
  expect(preferences).toStrictEqual([decoy]);
});
