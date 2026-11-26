import { ADMIN_LOGIN_FAILURES_COLLECTION } from './admin-login-lockout';
import { MongoAdminLoginLockoutAdapter } from './admin-login-lockout.mongo.adapter';

/**
 * #6402 Part 16: the driver calls `MongoAdminLoginLockoutAdapter` sends, on a
 * connection stand-in that keeps each collection request and each call, in
 * CI. Arguments are compared as JSON text, so their key order is the one the
 * lockout sent before the move. The contract pins what the calls answer; the
 * recorded suite pins the commands on a real server.
 */
const ACCOUNT = 'a'.repeat(64);
const CLIENT = `${ACCOUNT}:${'c'.repeat(32)}`;
const LOCKED_UNTIL = new Date('2099-11-23T05:01:00.000Z');
const EXPIRES = new Date('2099-11-24T05:00:00.000Z');

type Call = { method: string; args: unknown[] };

function connectionOver(answer: (method: string) => Promise<unknown>) {
  const asked: string[] = [];
  const calls: Call[] = [];
  const connection = {
    collection: (name: string) => {
      asked.push(name);
      return new Proxy(
        {},
        {
          get:
            (_target, method) =>
            (...args: unknown[]) => {
              calls.push({ method: String(method), args });
              return answer(String(method));
            },
        },
      );
    },
  };
  return {
    adapter: new MongoAdminLoginLockoutAdapter(connection as never),
    asked,
    calls,
  };
}

const text = (value: unknown) => JSON.stringify(value);
const resolving = (value: unknown) => () => Promise.resolve(value);

describe('MongoAdminLoginLockoutAdapter calls (#6402 Part 16)', () => {
  it('builds the expiry index, then the account index, asking for the collection each time', async () => {
    const { adapter, asked, calls } = connectionOver(resolving('index'));
    await expect(adapter.ensureIndexes()).resolves.toBeUndefined();
    expect(asked).toEqual([
      ADMIN_LOGIN_FAILURES_COLLECTION,
      ADMIN_LOGIN_FAILURES_COLLECTION,
    ]);
    expect(ADMIN_LOGIN_FAILURES_COLLECTION).toBe('admin_login_failures');
    expect(text(calls)).toBe(
      text([
        {
          method: 'createIndex',
          args: [{ expiresAt: 1 }, { expireAfterSeconds: 0 }],
        },
        { method: 'createIndex', args: [{ account: 1 }] },
      ]),
    );
  });

  it('stops at the first index that fails, rejecting with its error', async () => {
    const failure = new Error('no expiry index');
    const { adapter, calls } = connectionOver(() => Promise.reject(failure));
    await expect(adapter.ensureIndexes()).rejects.toBe(failure);
    expect(calls).toHaveLength(1);
  });

  it('reads one streak by its id, answering it as the driver did', async () => {
    const row = {
      _id: CLIENT,
      account: ACCOUNT,
      failures: 2,
      lockedUntil: null,
      expiresAt: EXPIRES,
    };
    const { adapter, calls } = connectionOver(resolving(row));
    await expect(adapter.findStreak(CLIENT)).resolves.toBe(row);
    expect(text(calls)).toBe(
      text([{ method: 'findOne', args: [{ _id: CLIENT }] }]),
    );
  });

  it('inserts the id first, then the state in the order the lockout built it', async () => {
    const { adapter, calls } = connectionOver(
      resolving({ acknowledged: true, insertedId: CLIENT }),
    );
    await expect(
      adapter.insertStreak(CLIENT, {
        account: ACCOUNT,
        failures: 1,
        lockedUntil: null,
        expiresAt: EXPIRES,
      }),
    ).resolves.toBe('created');
    expect(text(calls)).toBe(
      text([
        {
          method: 'insertOne',
          args: [
            {
              _id: CLIENT,
              account: ACCOUNT,
              failures: 1,
              lockedUntil: null,
              expiresAt: EXPIRES,
            },
          ],
        },
      ]),
    );
  });

  it('answers duplicate for a duplicate key (11000)', async () => {
    const { adapter } = connectionOver(() =>
      Promise.reject(
        Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
      ),
    );
    await expect(
      adapter.insertStreak(ACCOUNT, {
        failures: 1,
        lockedUntil: null,
        expiresAt: EXPIRES,
      }),
    ).resolves.toBe('duplicate');
  });

  it.each([
    ['an 11001', Object.assign(new Error('E11001'), { code: 11001 })],
    ['a store failure', new Error('store down')],
    ['a code that is text', Object.assign(new Error('x'), { code: '11000' })],
  ])('rethrows %s from an insert untouched', async (_name, failure) => {
    const { adapter } = connectionOver(() => Promise.reject(failure));
    await expect(
      adapter.insertStreak(ACCOUNT, {
        failures: 1,
        lockedUntil: null,
        expiresAt: EXPIRES,
      }),
    ).rejects.toBe(failure);
  });

  it('compares and sets on the id and the count it was given, the state as $set', async () => {
    const { adapter, calls } = connectionOver(
      resolving({ matchedCount: 1, modifiedCount: 1 }),
    );
    const state = {
      failures: 6,
      lockedUntil: LOCKED_UNTIL,
      expiresAt: EXPIRES,
    };
    await expect(adapter.swapStreak(ACCOUNT, 5, state)).resolves.toBe(true);
    expect(text(calls)).toBe(
      text([
        {
          method: 'updateOne',
          args: [{ _id: ACCOUNT, failures: 5 }, { $set: state }],
        },
      ]),
    );
  });

  it.each([0, 2])(
    'answers false unless exactly one streak matched (%i)',
    async (matchedCount) => {
      const { adapter } = connectionOver(resolving({ matchedCount }));
      await expect(
        adapter.swapStreak(ACCOUNT, 5, {
          failures: 6,
          lockedUntil: null,
          expiresAt: EXPIRES,
        }),
      ).resolves.toBe(false);
    },
  );

  it('deletes one streak by its id', async () => {
    const { adapter, calls } = connectionOver(resolving({ deletedCount: 1 }));
    await expect(adapter.deleteStreak(CLIENT)).resolves.toBeUndefined();
    expect(text(calls)).toBe(
      text([{ method: 'deleteOne', args: [{ _id: CLIENT }] }]),
    );
  });

  it('deletes every client streak of an account by the account field', async () => {
    const { adapter, calls } = connectionOver(resolving({ deletedCount: 2 }));
    await expect(
      adapter.deleteAccountStreaks(ACCOUNT),
    ).resolves.toBeUndefined();
    expect(text(calls)).toBe(
      text([{ method: 'deleteMany', args: [{ account: ACCOUNT }] }]),
    );
  });
});
