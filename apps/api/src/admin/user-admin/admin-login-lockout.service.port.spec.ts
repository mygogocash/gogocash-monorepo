import { createHash } from 'crypto';

import { Logger } from '@nestjs/common';

import {
  AdminLoginLockedException,
  AdminLoginLockout,
} from './admin-login-lockout';
import type { AdminLoginStreak } from './admin-login-lockout.port';

/**
 * #6402 Part 16: `AdminLoginLockout` on a stand-in `AdminLoginLockoutPort`,
 * in CI. What the lockout hands each port method, in what order, and what it
 * makes of each answer: every store call that fails on its own propagates
 * untouched (a sign-in fails closed) and runs nothing after it; a 'duplicate'
 * insert and a missed compare-and-set are tried again, at most five times;
 * and each threshold is pinned on its boundary.
 */
const NOW = Date.parse('2099-11-23T05:00:00.000Z');
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const EMAIL = 'admin-1@example.invalid';
const CLIENT = '203.0.113.10';
const sha256 = (text: string) =>
  createHash('sha256').update(text).digest('hex');
const ACCOUNT = sha256(EMAIL);
const CLIENT_STREAK = `${ACCOUNT}:${sha256(CLIENT).slice(0, 32)}`;
const STORE_DOWN = new Error('store down');

function streak(
  id: string,
  failures: number,
  row: Partial<AdminLoginStreak> = {},
): AdminLoginStreak {
  return {
    _id: id,
    failures,
    lockedUntil: null,
    expiresAt: new Date(NOW - MINUTE + DAY),
    ...row,
  };
}

type StubPort = {
  ensureIndexes: jest.Mock;
  findStreak: jest.Mock;
  insertStreak: jest.Mock;
  swapStreak: jest.Mock;
  deleteStreak: jest.Mock;
  deleteAccountStreaks: jest.Mock;
};

/** A port over `rows` (by id) that writes nothing unless a test says so. */
function stubPort(
  rows: AdminLoginStreak[] = [],
  overrides: Partial<StubPort> = {},
): StubPort {
  const byId = new Map(rows.map((row) => [row._id, row]));
  return {
    ensureIndexes: jest.fn().mockResolvedValue(undefined),
    findStreak: jest.fn((id: string) => Promise.resolve(byId.get(id) ?? null)),
    insertStreak: jest.fn().mockResolvedValue('created'),
    swapStreak: jest.fn().mockResolvedValue(true),
    deleteStreak: jest.fn().mockResolvedValue(undefined),
    deleteAccountStreaks: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

const lockoutOver = (port: StubPort) => new AdminLoginLockout(port as never);

/** The port calls, in order, as `method(first argument)`. */
function callsOf(port: StubPort): string[] {
  const calls: Array<[number, string]> = [];
  for (const [method, mock] of Object.entries(port)) {
    mock.mock.calls.forEach((args: unknown[], at: number) => {
      const id = String(args[0])
        .replace(CLIENT_STREAK, 'client')
        .replace(ACCOUNT, 'account');
      calls.push([mock.mock.invocationCallOrder[at], `${method}(${id})`]);
    });
  }
  return calls.sort(([a], [b]) => a - b).map(([, call]) => call);
}

/** Fails the nth call of `method` alone; every other call answers as before. */
function failNth(mock: jest.Mock, nth: number, how: 'reject' | 'throw') {
  const original = mock.getMockImplementation()!;
  let seen = 0;
  mock.mockImplementation((...args: unknown[]) => {
    seen += 1;
    if (seen !== nth) return original(...args);
    if (how === 'throw') throw STORE_DOWN;
    return Promise.reject(STORE_DOWN);
  });
}

async function retryAfter(promise: Promise<unknown>): Promise<number> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(AdminLoginLockedException);
  expect((error as AdminLoginLockedException).getStatus()).toBe(429);
  return (error as AdminLoginLockedException).retryAfterSeconds;
}

describe('AdminLoginLockout on its port (#6402 Part 16)', () => {
  let warnings: jest.SpyInstance;

  beforeEach(() => {
    warnings = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('onModuleInit', () => {
    it('builds the indexes once', async () => {
      const port = stubPort();
      await lockoutOver(port).onModuleInit();
      expect(port.ensureIndexes).toHaveBeenCalledTimes(1);
      expect(warnings).not.toHaveBeenCalled();
    });

    it.each([
      ['an error, by its name', new TypeError('no index'), 'TypeError'],
      ['anything else, as unknown', 'store unreachable', 'unknown'],
    ])(
      'logs a failure that is %s and goes on',
      async (_how, failure, named) => {
        const port = stubPort([], {
          ensureIndexes: jest.fn().mockRejectedValue(failure),
        });
        await expect(lockoutOver(port).onModuleInit()).resolves.toBeUndefined();
        expect(warnings).toHaveBeenCalledWith(
          `admin login lockout indexes skipped: ${named}`,
        );
      },
    );

    it('logs a failure thrown at the call and goes on', async () => {
      const port = stubPort([], {
        ensureIndexes: jest.fn(() => {
          throw STORE_DOWN;
        }),
      });
      await expect(lockoutOver(port).onModuleInit()).resolves.toBeUndefined();
      expect(warnings).toHaveBeenCalledWith(
        'admin login lockout indexes skipped: Error',
      );
    });
  });

  describe('reserveAttempt: the calls', () => {
    it('reads the account first, then counts the client streak, then the account streak, each new', async () => {
      const port = stubPort();
      await lockoutOver(port).reserveAttempt(EMAIL, CLIENT, NOW);
      expect(callsOf(port)).toEqual([
        'findStreak(account)',
        'findStreak(client)',
        'insertStreak(client)',
        'findStreak(account)',
        'insertStreak(account)',
      ]);
      expect(port.insertStreak.mock.calls).toEqual([
        [
          CLIENT_STREAK,
          {
            account: ACCOUNT,
            failures: 1,
            lockedUntil: null,
            expiresAt: new Date(NOW + DAY),
          },
        ],
        [
          ACCOUNT,
          { failures: 1, lockedUntil: null, expiresAt: new Date(NOW + DAY) },
        ],
      ]);
    });

    it('counts stored streaks by compare-and-set on the count it read', async () => {
      const port = stubPort([
        streak(ACCOUNT, 7),
        streak(CLIENT_STREAK, 2, { account: ACCOUNT }),
      ]);
      await lockoutOver(port).reserveAttempt(EMAIL, CLIENT, NOW);
      expect(port.swapStreak.mock.calls).toEqual([
        [
          CLIENT_STREAK,
          2,
          {
            account: ACCOUNT,
            failures: 3,
            lockedUntil: null,
            expiresAt: new Date(NOW + DAY),
          },
        ],
        [
          ACCOUNT,
          7,
          { failures: 8, lockedUntil: null, expiresAt: new Date(NOW + DAY) },
        ],
      ]);
      expect(port.insertStreak).not.toHaveBeenCalled();
    });
  });

  describe('reserveAttempt: each store call failing alone', () => {
    const NEW = 'new streaks';
    const STORED = 'stored streaks';
    const seeds = {
      [NEW]: () => [],
      [STORED]: () => [
        streak(ACCOUNT, 7),
        streak(CLIENT_STREAK, 2, { account: ACCOUNT }),
      ],
    };
    it.each([
      // [streaks, method, nth, the calls made, the failing one last]
      [NEW, 'findStreak', 1, ['findStreak(account)']],
      [NEW, 'findStreak', 2, ['findStreak(account)', 'findStreak(client)']],
      [
        NEW,
        'insertStreak',
        1,
        ['findStreak(account)', 'findStreak(client)', 'insertStreak(client)'],
      ],
      [
        NEW,
        'findStreak',
        3,
        [
          'findStreak(account)',
          'findStreak(client)',
          'insertStreak(client)',
          'findStreak(account)',
        ],
      ],
      [
        NEW,
        'insertStreak',
        2,
        [
          'findStreak(account)',
          'findStreak(client)',
          'insertStreak(client)',
          'findStreak(account)',
          'insertStreak(account)',
        ],
      ],
      [
        STORED,
        'swapStreak',
        1,
        ['findStreak(account)', 'findStreak(client)', 'swapStreak(client)'],
      ],
      [
        STORED,
        'swapStreak',
        2,
        [
          'findStreak(account)',
          'findStreak(client)',
          'swapStreak(client)',
          'findStreak(account)',
          'swapStreak(account)',
        ],
      ],
    ] as const)(
      'with %s, a %s failing at call %i propagates and nothing runs after it',
      async (seed, method, nth, calls) => {
        for (const how of ['reject', 'throw'] as const) {
          const port = stubPort(seeds[seed]());
          failNth(port[method], nth, how);
          await expect(
            lockoutOver(port).reserveAttempt(EMAIL, CLIENT, NOW),
          ).rejects.toBe(STORE_DOWN);
          expect(callsOf(port)).toEqual(calls);
        }
      },
    );
  });

  describe('reserveAttempt: the named results and the retry cap', () => {
    it('reads a streak again when its insert answers duplicate, and counts it on the rival', async () => {
      const rival = streak(CLIENT_STREAK, 1, { account: ACCOUNT });
      const port = stubPort([streak(ACCOUNT, 7)], {
        insertStreak: jest.fn().mockResolvedValueOnce('duplicate'),
      });
      port.findStreak
        .mockResolvedValueOnce(streak(ACCOUNT, 7))
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(rival);
      await lockoutOver(port).reserveAttempt(EMAIL, CLIENT, NOW);
      expect(callsOf(port)).toEqual([
        'findStreak(account)',
        'findStreak(client)',
        'insertStreak(client)',
        'findStreak(client)',
        'swapStreak(client)',
        'findStreak(account)',
        'swapStreak(account)',
      ]);
      expect(port.swapStreak.mock.calls[0].slice(0, 2)).toEqual([
        CLIENT_STREAK,
        1,
      ]);
    });

    it('backs off a minute, counting nothing, after five duplicate inserts', async () => {
      const port = stubPort([], {
        insertStreak: jest.fn().mockResolvedValue('duplicate'),
      });
      expect(
        await retryAfter(lockoutOver(port).reserveAttempt(EMAIL, CLIENT, NOW)),
      ).toBe(60);
      expect(port.insertStreak).toHaveBeenCalledTimes(5);
      expect(port.findStreak).toHaveBeenCalledTimes(6);
    });

    it('counts on the fifth try of a contended streak', async () => {
      const port = stubPort([
        streak(ACCOUNT, 7),
        streak(CLIENT_STREAK, 2, { account: ACCOUNT }),
      ]);
      port.swapStreak
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(false);
      await expect(
        lockoutOver(port).reserveAttempt(EMAIL, CLIENT, NOW),
      ).resolves.toBeUndefined();
      expect(port.swapStreak).toHaveBeenCalledTimes(6);
    });

    it('backs off a minute after five missed compare-and-sets, trying no sixth', async () => {
      const port = stubPort(
        [streak(ACCOUNT, 7), streak(CLIENT_STREAK, 2, { account: ACCOUNT })],
        { swapStreak: jest.fn().mockResolvedValue(false) },
      );
      expect(
        await retryAfter(lockoutOver(port).reserveAttempt(EMAIL, CLIENT, NOW)),
      ).toBe(60);
      expect(port.swapStreak).toHaveBeenCalledTimes(5);
    });
  });

  describe('reserveAttempt: the thresholds on their boundaries', () => {
    it("a client's fifth counted attempt still counts for the account, its sixth does not", async () => {
      const fifth = stubPort([
        streak(ACCOUNT, 7),
        streak(CLIENT_STREAK, 4, { account: ACCOUNT }),
      ]);
      await lockoutOver(fifth).reserveAttempt(EMAIL, CLIENT, NOW);
      expect(fifth.swapStreak).toHaveBeenCalledTimes(2);

      const sixth = stubPort([
        streak(ACCOUNT, 7),
        streak(CLIENT_STREAK, 5, { account: ACCOUNT }),
      ]);
      await lockoutOver(sixth).reserveAttempt(EMAIL, CLIENT, NOW);
      expect(callsOf(sixth)).toEqual([
        'findStreak(account)',
        'findStreak(client)',
        'swapStreak(client)',
      ]);
    });

    it('the fifth counted attempt of a client starts a one-minute backoff, the fourth none', async () => {
      const port = stubPort([
        streak(ACCOUNT, 7),
        streak(CLIENT_STREAK, 3, { account: ACCOUNT }),
      ]);
      await lockoutOver(port).reserveAttempt(EMAIL, CLIENT, NOW);
      expect(port.swapStreak.mock.calls[0][2].lockedUntil).toBeNull();

      const fifth = stubPort([
        streak(ACCOUNT, 7),
        streak(CLIENT_STREAK, 4, { account: ACCOUNT }),
      ]);
      await lockoutOver(fifth).reserveAttempt(EMAIL, CLIENT, NOW);
      expect(fifth.swapStreak.mock.calls[0][2].lockedUntil).toEqual(
        new Date(NOW + MINUTE),
      );
    });

    it('doubles a backoff per attempt and caps it at fifteen minutes', async () => {
      const port = stubPort([
        streak(ACCOUNT, 7),
        streak(CLIENT_STREAK, 7, { account: ACCOUNT }),
      ]);
      await lockoutOver(port).reserveAttempt(EMAIL, CLIENT, NOW);
      expect(port.swapStreak.mock.calls[0][2].lockedUntil).toEqual(
        new Date(NOW + 8 * MINUTE),
      );

      const capped = stubPort([
        streak(ACCOUNT, 7),
        streak(CLIENT_STREAK, 9, { account: ACCOUNT }),
      ]);
      await lockoutOver(capped).reserveAttempt(EMAIL, CLIENT, NOW);
      expect(capped.swapStreak.mock.calls[0][2].lockedUntil).toEqual(
        new Date(NOW + 15 * MINUTE),
      );
    });

    it('warns at the hundredth account attempt, not at the ninety-ninth', async () => {
      const ninetyNinth = stubPort([streak(ACCOUNT, 98)]);
      await lockoutOver(ninetyNinth).reserveAttempt(EMAIL, CLIENT, NOW);
      expect(warnings).not.toHaveBeenCalled();

      const hundredth = stubPort([streak(ACCOUNT, 99)]);
      await lockoutOver(hundredth).reserveAttempt(EMAIL, CLIENT, NOW);
      expect(warnings).toHaveBeenCalledWith(
        `admin login: account-wide backoff engaged for ${ACCOUNT.slice(0, 12)} after 100 attempts from many clients`,
      );
    });

    it('lets a backoff that ends now through, and refuses one a millisecond longer for a second', async () => {
      const ended = stubPort([
        streak(ACCOUNT, 7),
        streak(CLIENT_STREAK, 6, {
          account: ACCOUNT,
          lockedUntil: new Date(NOW),
        }),
      ]);
      await expect(
        lockoutOver(ended).reserveAttempt(EMAIL, CLIENT, NOW),
      ).resolves.toBeUndefined();

      const held = stubPort([
        streak(ACCOUNT, 7),
        streak(CLIENT_STREAK, 6, {
          account: ACCOUNT,
          lockedUntil: new Date(NOW + 1),
        }),
      ]);
      expect(
        await retryAfter(lockoutOver(held).reserveAttempt(EMAIL, CLIENT, NOW)),
      ).toBe(1);
      expect(held.swapStreak).not.toHaveBeenCalled();
    });

    it('refuses a backed-off account before reading or counting any client streak', async () => {
      const port = stubPort([
        streak(ACCOUNT, 100, { lockedUntil: new Date(NOW + 30_001) }),
      ]);
      expect(
        await retryAfter(lockoutOver(port).reserveAttempt(EMAIL, CLIENT, NOW)),
      ).toBe(31);
      expect(callsOf(port)).toEqual(['findStreak(account)']);
    });

    it('lets an account whose backoff ends now count the attempt', async () => {
      const port = stubPort([
        streak(ACCOUNT, 99, { lockedUntil: new Date(NOW) }),
      ]);
      await expect(
        lockoutOver(port).reserveAttempt(EMAIL, CLIENT, NOW),
      ).resolves.toBeUndefined();
      expect(callsOf(port)).toEqual([
        'findStreak(account)',
        'findStreak(client)',
        'insertStreak(client)',
        'findStreak(account)',
        'swapStreak(account)',
      ]);
    });
  });

  describe('recordSuccess and clearAccount', () => {
    it('a success forgets the client streak, then the account streak', async () => {
      const port = stubPort();
      await lockoutOver(port).recordSuccess(EMAIL, CLIENT);
      expect(callsOf(port)).toEqual([
        'deleteStreak(client)',
        'deleteStreak(account)',
      ]);
    });

    it.each([
      [1, ['deleteStreak(client)']],
      [2, ['deleteStreak(client)', 'deleteStreak(account)']],
    ] as const)(
      'a success whose delete %i fails propagates and runs nothing after it',
      async (nth, calls) => {
        for (const how of ['reject', 'throw'] as const) {
          const port = stubPort();
          failNth(port.deleteStreak, nth, how);
          await expect(
            lockoutOver(port).recordSuccess(EMAIL, CLIENT),
          ).rejects.toBe(STORE_DOWN);
          expect(callsOf(port)).toEqual(calls);
        }
      },
    );

    it('a reset forgets the account streak, then every client streak of the account', async () => {
      const port = stubPort();
      await lockoutOver(port).clearAccount(EMAIL);
      expect(callsOf(port)).toEqual([
        'deleteStreak(account)',
        'deleteAccountStreaks(account)',
      ]);
    });

    it.each([
      ['deleteStreak', ['deleteStreak(account)']],
      [
        'deleteAccountStreaks',
        ['deleteStreak(account)', 'deleteAccountStreaks(account)'],
      ],
    ] as const)(
      'a reset whose %s fails propagates and runs nothing after it',
      async (method, calls) => {
        for (const how of ['reject', 'throw'] as const) {
          const port = stubPort();
          failNth(port[method], 1, how);
          await expect(lockoutOver(port).clearAccount(EMAIL)).rejects.toBe(
            STORE_DOWN,
          );
          expect(callsOf(port)).toEqual(calls);
        }
      },
    );
  });
});
