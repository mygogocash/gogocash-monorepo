import { HttpException } from '@nestjs/common';

import {
  ADMIN_LOGIN_FAILURES_COLLECTION,
  AdminLoginLockedException,
  AdminLoginLockout,
} from './admin-login-lockout';
import { MongoAdminLoginLockoutAdapter } from './admin-login-lockout.mongo.adapter';

/**
 * FE-1: backoff for POST /admin/login, in two tiers.
 *
 * - Per (account, client): five attempts, then 1 min doubling to 15 min. One
 *   client's failures back off that client only, so a flood from one client
 *   cannot lock the real admin out from another.
 * - Per account, across clients: each client's first five attempts also count
 *   here; at 100 the whole account backs off. That bounds a distributed brute
 *   force, and one client alone can never reach it.
 *
 * Every attempt is reserved (counted) before the password is checked, so a
 * parallel burst cannot slip past a lock; a success clears both streaks.
 *
 * The fake collection implements exactly the operations the lockout uses
 * (findOne, insertOne, updateOne with equality + $set, deleteOne, deleteMany,
 * createIndex), with Mongo's duplicate-key error on insert races.
 */
type FailureDoc = {
  _id: string;
  account?: string;
  failures: number;
  lockedUntil: Date | null;
  expiresAt: Date;
};

const fakeConnection = () => {
  const docs = new Map<string, FailureDoc>();
  const duplicateKey = () =>
    Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
  const copy = (doc: FailureDoc): FailureDoc => ({ ...doc });
  const col = {
    findOne: jest.fn(async ({ _id }: { _id: string }) => {
      const doc = docs.get(_id);
      return doc ? copy(doc) : null;
    }),
    insertOne: jest.fn(async (doc: FailureDoc) => {
      if (docs.has(doc._id)) throw duplicateKey();
      docs.set(doc._id, copy(doc));
      return { acknowledged: true };
    }),
    updateOne: jest.fn(
      async (
        filter: { _id: string; failures: number },
        update: { $set: Omit<FailureDoc, '_id'> },
      ) => {
        const doc = docs.get(filter._id);
        if (!doc || doc.failures !== filter.failures) {
          return { matchedCount: 0, modifiedCount: 0 };
        }
        docs.set(filter._id, { ...doc, ...update.$set });
        return { matchedCount: 1, modifiedCount: 1 };
      },
    ),
    deleteOne: jest.fn(async ({ _id }: { _id: string }) => {
      docs.delete(_id);
      return { deletedCount: 1 };
    }),
    deleteMany: jest.fn(async ({ account }: { account: string }) => {
      let deletedCount = 0;
      for (const [id, doc] of docs) {
        if (doc.account === account) {
          docs.delete(id);
          deletedCount += 1;
        }
      }
      return { deletedCount };
    }),
    createIndex: jest.fn(async () => 'index'),
  };
  const collection = jest.fn(() => col);
  return { docs, col, collection, connection: { collection } };
};

const MINUTE = 60_000;
const T0 = Date.parse('2026-10-17T00:00:00Z');
const OWNER = 'owner@gogocash.co';
const ATTACKER = 'edge-unverified';
const STAFF = 'fwd:203.0.113.7';

describe('AdminLoginLockout', () => {
  const build = () => {
    const fake = fakeConnection();
    return {
      ...fake,
      lockout: new AdminLoginLockout(
        new MongoAdminLoginLockoutAdapter(fake.connection as never),
      ),
    };
  };

  const lockedError = async (promise: Promise<unknown>) => {
    const error = await promise.then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(AdminLoginLockedException);
    return error as AdminLoginLockedException;
  };

  const expectLocked = async (
    promise: Promise<unknown>,
    retryAfterSeconds: number,
  ) => {
    const locked = await lockedError(promise);
    expect(locked).toBeInstanceOf(HttpException);
    expect(locked.getStatus()).toBe(429);
    expect(locked.retryAfterSeconds).toBe(retryAfterSeconds);
    expect(locked.getResponse()).toMatchObject({
      code: 'ADMIN_LOGIN_LOCKED',
      retry_after_seconds: retryAfterSeconds,
    });
  };

  const attempts = async (
    lockout: AdminLoginLockout,
    count: number,
    email: string,
    client: string,
    now = T0,
  ) => {
    for (let i = 0; i < count; i += 1) {
      await lockout.reserveAttempt(email, client, now);
    }
  };

  describe('per account and client', () => {
    it('allows five attempts, then backs that client off for a minute', async () => {
      const { lockout } = build();

      for (let i = 0; i < 5; i += 1) {
        await expect(
          lockout.reserveAttempt(OWNER, STAFF, T0 + i),
        ).resolves.toBeUndefined();
      }
      await expectLocked(lockout.reserveAttempt(OWNER, STAFF, T0 + 10), 60);
    });

    it('a flood from one client cannot lock the account owner out from another client', async () => {
      const { lockout } = build();
      await attempts(lockout, 5, OWNER, ATTACKER);
      await lockedError(lockout.reserveAttempt(OWNER, ATTACKER, T0 + 1));

      await expect(
        lockout.reserveAttempt(OWNER, STAFF, T0 + 1),
      ).resolves.toBeUndefined();
    });

    it('doubles the backoff on each failure after a lock expires, capped at fifteen minutes', async () => {
      const { lockout } = build();
      let now = T0;
      await attempts(lockout, 5, OWNER, STAFF, now);

      for (const minutes of [1, 2, 4, 8, 15, 15]) {
        await expectLocked(
          lockout.reserveAttempt(OWNER, STAFF, now + 1),
          minutes * 60,
        );
        now += minutes * MINUTE;
        await expect(
          lockout.reserveAttempt(OWNER, STAFF, now),
        ).resolves.toBeUndefined();
      }
    });

    it('does not extend the lock with attempts made while locked', async () => {
      const { lockout, docs } = build();
      await attempts(lockout, 5, OWNER, STAFF);
      const before = [...docs.values()].map((doc) => ({ ...doc }));

      for (let i = 0; i < 20; i += 1) {
        await lockout
          .reserveAttempt(OWNER, STAFF, T0 + 1_000)
          .catch(() => undefined);
      }

      expect([...docs.values()]).toEqual(before);
    });

    it('keys on the normalized email, so case and whitespace share one streak', async () => {
      const { lockout } = build();
      for (const email of [
        'Owner@GoGoCash.co',
        ' owner@gogocash.co',
        'OWNER@GOGOCASH.CO ',
        'owner@gogocash.co',
        'owner@GoGoCash.co',
      ]) {
        await lockout.reserveAttempt(email, STAFF, T0);
      }

      await expectLocked(lockout.reserveAttempt(OWNER, STAFF, T0), 60);
    });

    it('keeps accounts independent', async () => {
      const { lockout } = build();
      await attempts(lockout, 5, 'attacked@gogocash.co', STAFF);

      await expect(
        lockout.reserveAttempt(OWNER, STAFF, T0),
      ).resolves.toBeUndefined();
    });

    it('lets exactly one of a parallel burst through at the lock boundary', async () => {
      const { lockout } = build();
      await attempts(lockout, 4, OWNER, STAFF);

      const results = await Promise.allSettled(
        Array.from({ length: 10 }, () =>
          lockout.reserveAttempt(OWNER, STAFF, T0 + 1),
        ),
      );

      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      for (const rejected of results.filter((r) => r.status === 'rejected')) {
        expect((rejected as PromiseRejectedResult).reason).toBeInstanceOf(
          AdminLoginLockedException,
        );
      }
    });
  });

  describe('per account, across clients', () => {
    it('backs the whole account off once 100 attempts arrive from many clients', async () => {
      const { lockout } = build();
      for (let client = 0; client < 20; client += 1) {
        await attempts(lockout, 5, OWNER, `fwd:198.51.100.${client}`);
      }

      await expectLocked(lockout.reserveAttempt(OWNER, STAFF, T0 + 1), 60);
    });

    it('one client probing every time its lock lifts never reaches the account-wide lock', async () => {
      const { lockout } = build();
      let now = T0;
      await attempts(lockout, 5, OWNER, ATTACKER, now);
      // A day of waiting out each backoff and trying again.
      for (let i = 0; i < 120; i += 1) {
        const locked = await lockedError(
          lockout.reserveAttempt(OWNER, ATTACKER, now + 1),
        );
        now += locked.retryAfterSeconds * 1000;
        await lockout.reserveAttempt(OWNER, ATTACKER, now);
      }

      await expect(
        lockout.reserveAttempt(OWNER, STAFF, now),
      ).resolves.toBeUndefined();
    });

    it('checks the account-wide lock before spending a client attempt', async () => {
      const { lockout, docs } = build();
      for (let client = 0; client < 20; client += 1) {
        await attempts(lockout, 5, OWNER, `fwd:198.51.100.${client}`);
      }
      const before = docs.size;

      await lockedError(lockout.reserveAttempt(OWNER, STAFF, T0 + 1));

      expect(docs.size).toBe(before);
    });
  });

  describe('clearing', () => {
    it('a successful login clears that client streak and the account streak', async () => {
      const { lockout } = build();
      await attempts(lockout, 4, OWNER, STAFF);

      await lockout.recordSuccess(OWNER, STAFF);

      await attempts(lockout, 5, OWNER, STAFF, T0 + 1);
      await expectLocked(lockout.reserveAttempt(OWNER, STAFF, T0 + 1), 60);
    });

    it("a successful login leaves an attacker's streak from another client in place", async () => {
      const { lockout } = build();
      await attempts(lockout, 5, OWNER, ATTACKER);

      await lockout.recordSuccess(OWNER, STAFF);

      await lockedError(lockout.reserveAttempt(OWNER, ATTACKER, T0 + 1));
    });

    it('clearAccount (password reset) lifts every streak on the account', async () => {
      const { lockout } = build();
      for (let client = 0; client < 20; client += 1) {
        await attempts(lockout, 5, OWNER, `fwd:198.51.100.${client}`);
      }
      await attempts(lockout, 5, 'other@gogocash.co', STAFF);

      await lockout.clearAccount(' Owner@GoGoCash.co ');

      await expect(
        lockout.reserveAttempt(OWNER, 'fwd:198.51.100.0', T0 + 1),
      ).resolves.toBeUndefined();
      await lockedError(
        lockout.reserveAttempt('other@gogocash.co', STAFF, T0 + 1),
      );
    });
  });

  describe('storage', () => {
    it('stores hashes, never the email or client, with a TTL for each streak', async () => {
      const { lockout, docs } = build();

      await lockout.reserveAttempt(OWNER, STAFF, T0);

      expect(docs.size).toBe(2);
      for (const doc of docs.values()) {
        expect(JSON.stringify(doc)).not.toContain('owner');
        expect(JSON.stringify(doc)).not.toContain('203.0.113.7');
        expect(doc.expiresAt.getTime()).toBe(T0 + 24 * 60 * MINUTE);
      }
    });

    it('fails closed when a streak keeps changing under it', async () => {
      const { lockout, col } = build();
      await lockout.reserveAttempt(OWNER, STAFF, T0);
      col.updateOne.mockResolvedValue({ matchedCount: 0, modifiedCount: 0 });

      await lockedError(lockout.reserveAttempt(OWNER, STAFF, T0 + 1));
    });

    it('propagates storage errors instead of failing open', async () => {
      const { lockout, col } = build();
      col.findOne.mockRejectedValue(new Error('mongo down'));

      await expect(lockout.reserveAttempt(OWNER, STAFF, T0)).rejects.toThrow(
        'mongo down',
      );
    });

    it('creates the TTL and account indexes on the documented collection', async () => {
      const { lockout, col, collection } = build();

      await lockout.onModuleInit();

      expect(collection).toHaveBeenCalledWith(ADMIN_LOGIN_FAILURES_COLLECTION);
      expect(ADMIN_LOGIN_FAILURES_COLLECTION).toBe('admin_login_failures');
      expect(col.createIndex).toHaveBeenCalledWith(
        { expiresAt: 1 },
        { expireAfterSeconds: 0 },
      );
      expect(col.createIndex).toHaveBeenCalledWith({ account: 1 });
    });
  });
});
