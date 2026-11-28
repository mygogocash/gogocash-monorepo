import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  AdminLoginLockoutPort,
  AdminLoginStreak,
  AdminLoginStreakState,
} from './admin-login-lockout.port';

/**
 * The contract every `AdminLoginLockoutPort` adapter keeps (#6402 Part 16).
 * The MongoDB adapter runs it on a real replica set and on an in-memory
 * stand-in for its connection (CI); a later store runs the same suite.
 *
 * Every read and write meets a decoy stored BEFORE the wanted streak, so a
 * call that lost a condition meets the decoy first: a streak of another id
 * with the same count for the id clauses, the same id at another count for
 * the compare-and-set, another account's client streak for the account-wide
 * delete. A store failure is a rejection from every method, never a null,
 * `false` or 'duplicate', so a sign-in fails closed. The indexes are pinned by
 * their keys, their expiry and the absence of a partial filter, in the order
 * they are built.
 */
export type StreakIndex = {
  /** The indexed fields, in order, with their direction. */
  key: Record<string, unknown>;
  /** A row is forgotten this many seconds after the indexed time; absent: never. */
  forgetAfterSeconds?: number;
  /** Only rows that match it are indexed; absent: every row. */
  partialFilter?: unknown;
  /** The index refuses a second row with the same key; absent: it does not. */
  unique?: boolean;
};

export interface AdminLoginLockoutContractHarness {
  port(): AdminLoginLockoutPort;
  /** Empties the streaks and drops every index but the id's. */
  reset(): Promise<void>;
  /** Stores streaks outside the port, as given, in the order given. */
  store(rows: AdminLoginStreak[]): Promise<void>;
  /** The streaks as stored, every field, in stored order. */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** The streaks' indexes but the id's, in the order they were built. */
  indexes(): Promise<StreakIndex[]>;
  /** A port whose store fails every read and every write. */
  brokenPort(): AdminLoginLockoutPort;
  /** True only for the broken store's own failure, never for another error. */
  isStoreDownError(error: unknown): boolean;
}

/**
 * What a call fails with. It must fail: a call that answers instead returns a
 * marker the caller's `expect` rejects, so a swallowed store error cannot pass.
 */
const ANSWERED = Symbol('answered instead of failing');
async function failureOf(call: () => unknown): Promise<unknown> {
  try {
    await call();
  } catch (error) {
    return error;
  }
  return ANSWERED;
}

const ACCOUNT = 'a'.repeat(64);
const OTHER_ACCOUNT = 'b'.repeat(64);
const clientOf = (account: string, n: number) =>
  `${account}:${n.toString(16).padStart(32, '0')}`;

const LOCKED_UNTIL = new Date('2099-11-23T05:01:00.000Z');
const EXPIRES = new Date('2099-11-24T05:00:00.000Z');
const LATER_EXPIRES = new Date('2099-11-24T05:10:00.000Z');

function streak(
  id: string,
  failures: number,
  row: Partial<AdminLoginStreak> = {},
): AdminLoginStreak {
  return {
    _id: id,
    failures,
    lockedUntil: null,
    expiresAt: EXPIRES,
    ...row,
  };
}

function clientStreak(
  account: string,
  n: number,
  failures: number,
  row: Partial<AdminLoginStreak> = {},
): AdminLoginStreak {
  return streak(clientOf(account, n), failures, { account, ...row });
}

const asStored = (row: AdminLoginStreak) => ({ ...row });

const state = (
  row: Partial<AdminLoginStreakState> = {},
): AdminLoginStreakState => ({
  failures: 6,
  lockedUntil: LOCKED_UNTIL,
  expiresAt: LATER_EXPIRES,
  ...row,
});

export function describeAdminLoginLockoutPortContract(
  name: string,
  harness: () => AdminLoginLockoutContractHarness,
): void {
  describe(`AdminLoginLockoutPort contract (${name})`, () => {
    let h: AdminLoginLockoutContractHarness;
    let port: AdminLoginLockoutPort;

    beforeEach(async () => {
      h = harness();
      await h.reset();
      port = h.port();
    });

    describe('ensureIndexes', () => {
      it('builds the expiry index on expiresAt (at that time, no partial filter), then the account index', async () => {
        await expect(port.ensureIndexes()).resolves.toBeUndefined();
        expect(await h.indexes()).toEqual([
          { key: { expiresAt: 1 }, forgetAfterSeconds: 0 },
          { key: { account: 1 } },
        ]);
      });

      it('lets one account hold its own streak and many client streaks once built', async () => {
        await port.ensureIndexes();
        const state = (account?: string) => ({
          ...(account ? { account } : {}),
          failures: 1,
          lockedUntil: null,
          expiresAt: EXPIRES,
        });
        await expect(
          port.insertStreak(clientOf(ACCOUNT, 1), state(ACCOUNT)),
        ).resolves.toBe('created');
        await expect(
          port.insertStreak(clientOf(ACCOUNT, 2), state(ACCOUNT)),
        ).resolves.toBe('created');
        await expect(port.insertStreak(ACCOUNT, state())).resolves.toBe(
          'created',
        );
        expect(await h.stored()).toHaveLength(3);
      });

      it('building them again changes nothing', async () => {
        await port.ensureIndexes();
        await expect(port.ensureIndexes()).resolves.toBeUndefined();
        expect(await h.indexes()).toEqual([
          { key: { expiresAt: 1 }, forgetAfterSeconds: 0 },
          { key: { account: 1 } },
        ]);
      });

      it('rejects when the store fails', async () => {
        const error = await failureOf(() => h.brokenPort().ensureIndexes());
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('findStreak', () => {
      it('answers the streak of that id as stored, plain, not the streak stored before it', async () => {
        await h.store([
          streak(OTHER_ACCOUNT, 4),
          streak(ACCOUNT, 4, { lockedUntil: LOCKED_UNTIL }),
        ]);
        const row = await port.findStreak(ACCOUNT);
        expectPlainRow(row);
        expect(row).toEqual(
          asStored(streak(ACCOUNT, 4, { lockedUntil: LOCKED_UNTIL })),
        );
      });

      it('answers a client streak with its account', async () => {
        await h.store([
          clientStreak(ACCOUNT, 1, 2),
          clientStreak(ACCOUNT, 2, 3),
        ]);
        await expect(port.findStreak(clientOf(ACCOUNT, 2))).resolves.toEqual(
          asStored(clientStreak(ACCOUNT, 2, 3)),
        );
      });

      it('answers null for an id with no streak', async () => {
        await h.store([streak(OTHER_ACCOUNT, 4)]);
        await expect(port.findStreak(ACCOUNT)).resolves.toBeNull();
      });

      it('rejects when the store fails, never null', async () => {
        const error = await failureOf(() => h.brokenPort().findStreak(ACCOUNT));
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('insertStreak', () => {
      it('stores a new streak and answers created, the streak stored before it left alone', async () => {
        await h.store([streak(OTHER_ACCOUNT, 4)]);
        await expect(
          port.insertStreak(ACCOUNT, state({ failures: 1, lockedUntil: null })),
        ).resolves.toBe('created');
        expect(await h.stored()).toEqual([
          asStored(streak(OTHER_ACCOUNT, 4)),
          asStored(
            streak(ACCOUNT, 1, { lockedUntil: null, expiresAt: LATER_EXPIRES }),
          ),
        ]);
      });

      it('stores a client streak with its account', async () => {
        await port.insertStreak(
          clientOf(ACCOUNT, 1),
          state({ account: ACCOUNT, failures: 1, lockedUntil: null }),
        );
        expect(await h.stored()).toEqual([
          asStored(
            clientStreak(ACCOUNT, 1, 1, {
              lockedUntil: null,
              expiresAt: LATER_EXPIRES,
            }),
          ),
        ]);
      });

      it('answers duplicate for an id already stored, which it leaves as it was', async () => {
        await h.store([streak(ACCOUNT, 4)]);
        await expect(port.insertStreak(ACCOUNT, state())).resolves.toBe(
          'duplicate',
        );
        expect(await h.stored()).toEqual([asStored(streak(ACCOUNT, 4))]);
      });

      it('rejects when the store fails, never duplicate', async () => {
        const error = await failureOf(() =>
          h.brokenPort().insertStreak(ACCOUNT, state()),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('swapStreak', () => {
      it('writes over the streak at the expected count and answers true, the streak at that count stored before it left alone', async () => {
        await h.store([streak(OTHER_ACCOUNT, 5), streak(ACCOUNT, 5)]);
        await expect(port.swapStreak(ACCOUNT, 5, state())).resolves.toBe(true);
        expect(await h.stored()).toEqual([
          asStored(streak(OTHER_ACCOUNT, 5)),
          asStored(
            streak(ACCOUNT, 6, {
              lockedUntil: LOCKED_UNTIL,
              expiresAt: LATER_EXPIRES,
            }),
          ),
        ]);
      });

      it('answers false and writes nothing when the count moved on', async () => {
        await h.store([streak(ACCOUNT, 6)]);
        await expect(port.swapStreak(ACCOUNT, 5, state())).resolves.toBe(false);
        expect(await h.stored()).toEqual([asStored(streak(ACCOUNT, 6))]);
      });

      it('answers false and stores nothing when the streak is gone', async () => {
        await h.store([streak(OTHER_ACCOUNT, 5)]);
        await expect(port.swapStreak(ACCOUNT, 5, state())).resolves.toBe(false);
        expect(await h.stored()).toEqual([asStored(streak(OTHER_ACCOUNT, 5))]);
      });

      it('keeps a field the new state does not name', async () => {
        await h.store([clientStreak(ACCOUNT, 1, 5)]);
        await expect(
          port.swapStreak(clientOf(ACCOUNT, 1), 5, state()),
        ).resolves.toBe(true);
        expect(await h.stored()).toEqual([
          asStored(
            clientStreak(ACCOUNT, 1, 6, {
              lockedUntil: LOCKED_UNTIL,
              expiresAt: LATER_EXPIRES,
            }),
          ),
        ]);
      });

      it('rejects when the store fails, never false', async () => {
        const error = await failureOf(() =>
          h.brokenPort().swapStreak(ACCOUNT, 5, state()),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('deleteStreak', () => {
      it('forgets the streak of that id, the streak stored before it left alone', async () => {
        await h.store([streak(OTHER_ACCOUNT, 2), streak(ACCOUNT, 2)]);
        await expect(port.deleteStreak(ACCOUNT)).resolves.toBeUndefined();
        expect(await h.stored()).toEqual([asStored(streak(OTHER_ACCOUNT, 2))]);
      });

      it('forgets a client streak and leaves its account streak', async () => {
        await h.store([streak(ACCOUNT, 2), clientStreak(ACCOUNT, 1, 2)]);
        await port.deleteStreak(clientOf(ACCOUNT, 1));
        expect(await h.stored()).toEqual([asStored(streak(ACCOUNT, 2))]);
      });

      it('does nothing for an id with no streak', async () => {
        await h.store([streak(OTHER_ACCOUNT, 2)]);
        await expect(port.deleteStreak(ACCOUNT)).resolves.toBeUndefined();
        expect(await h.stored()).toEqual([asStored(streak(OTHER_ACCOUNT, 2))]);
      });

      it('rejects when the store fails', async () => {
        const error = await failureOf(() =>
          h.brokenPort().deleteStreak(ACCOUNT),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('deleteAccountStreaks', () => {
      it("forgets every client streak of the account, not its own streak nor another account's client streak stored before them", async () => {
        await h.store([
          clientStreak(OTHER_ACCOUNT, 1, 2),
          streak(ACCOUNT, 3),
          clientStreak(ACCOUNT, 1, 2),
          clientStreak(ACCOUNT, 2, 9),
        ]);
        await expect(
          port.deleteAccountStreaks(ACCOUNT),
        ).resolves.toBeUndefined();
        expect(await h.stored()).toEqual([
          asStored(clientStreak(OTHER_ACCOUNT, 1, 2)),
          asStored(streak(ACCOUNT, 3)),
        ]);
      });

      it('does nothing for an account with no client streak', async () => {
        await h.store([clientStreak(OTHER_ACCOUNT, 1, 2), streak(ACCOUNT, 3)]);
        await port.deleteAccountStreaks(ACCOUNT);
        expect(await h.stored()).toEqual([
          asStored(clientStreak(OTHER_ACCOUNT, 1, 2)),
          asStored(streak(ACCOUNT, 3)),
        ]);
      });

      it('rejects when the store fails', async () => {
        const error = await failureOf(() =>
          h.brokenPort().deleteAccountStreaks(ACCOUNT),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });
  });
}
