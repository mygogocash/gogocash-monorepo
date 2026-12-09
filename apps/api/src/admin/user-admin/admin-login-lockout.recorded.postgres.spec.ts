import { readFileSync } from 'node:fs';
import path from 'node:path';

import { HttpException } from '@nestjs/common';
import type { Pool } from 'pg';

import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';

import { sha256Hex } from '../testing/admin-identity-recording';
import {
  checkF6Replayed,
  installPgQueryHooks,
  startAdminF6Postgres,
  stepClock2099,
  type AdminF6PostgresHandle,
  type PgQueryHook,
} from '../testing/admin-f6-recording.postgres';
import { AdminLoginLockout } from './admin-login-lockout';
import { PostgresAdminLoginLockoutAdapter } from './admin-login-lockout.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[admin-login-lockout recorded postgres spec] skipped: ${skipReason}`,
  );
}

const DIR = path.join(
  __dirname,
  '..',
  '..',
  'test-support',
  'recorded',
  'admin-login-lockout',
);
const SCHEMA = 'public';

const EMAIL = 'admin-1@example.invalid';
const OTHER_EMAIL = 'admin-2@example.invalid';
const CLIENT = '203.0.113.10';
const OTHER_CLIENT = '203.0.113.20';
const THIRD_CLIENT = '203.0.113.30';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const account = (email: string) => sha256Hex(email.trim().toLowerCase());
const clientStreak = (email: string, client: string) =>
  `${account(email)}:${sha256Hex(client).slice(0, 32)}`;

const MARKERS: Array<[string, string]> = [];
for (const e of [EMAIL, OTHER_EMAIL]) {
  MARKERS.push([account(e), `<account of ${e}>`]);
}
for (const c of [CLIENT, OTHER_CLIENT, THIRD_CLIENT]) {
  MARKERS.push([sha256Hex(c).slice(0, 32), `<client ${c}>`]);
}
for (const e of [EMAIL, OTHER_EMAIL]) {
  MARKERS.push([account(e).slice(0, 12), `<account of ${e}, first 12>`]);
}

function marked(value: unknown): unknown {
  if (typeof value === 'string') {
    let text = value;
    for (const [hash, marker] of MARKERS) text = text.split(hash).join(marker);
    return text;
  }
  if (Array.isArray(value)) return value.map(marked);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[marked(k) as string] = marked(v);
    }
    return out;
  }
  return value;
}

type StreakSeed = {
  _id: string;
  failures: number;
  lockedUntil: Date | null;
  expiresAt: Date;
  account?: string;
};

function streak(
  id: string,
  failures: number,
  at: Date,
  row: Partial<StreakSeed> = {},
): StreakSeed {
  return {
    _id: id,
    failures,
    lockedUntil: null,
    expiresAt: new Date(at.getTime() + DAY),
    ...row,
  };
}

function decoys(at: Date): StreakSeed[] {
  return [
    streak(account(OTHER_EMAIL), 2, at),
    streak(clientStreak(OTHER_EMAIL, CLIENT), 2, at, {
      account: account(OTHER_EMAIL),
    }),
    streak(clientStreak(EMAIL, OTHER_CLIENT), 2, at, {
      account: account(EMAIL),
    }),
  ];
}

describePostgres('AdminLoginLockout recorded parity (postgres 19)', () => {
  jest.setTimeout(60_000);
  let pg: AdminF6PostgresHandle;
  let pool: Pool;
  const replayed = new Set<string>();
  const logEffect = everyLogEffect();

  beforeAll(async () => {
    pg = await startAdminF6Postgres(SCHEMA, 4);
    pool = pg.pool;
  });

  afterAll(async () => {
    jest.useRealTimers();
    try {
      checkF6Replayed(DIR, replayed);
    } finally {
      await pg?.stop();
    }
  });

  async function seedStreaks(rows: StreakSeed[]): Promise<void> {
    await pool.query(`TRUNCATE "${SCHEMA}".admin_login_failures`);
    for (const r of rows) {
      await pool.query(
        `INSERT INTO "${SCHEMA}".admin_login_failures
           (id, account, failures, locked_until, expires_at)
         VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz)`,
        [
          r._id,
          r.account ?? null,
          r.failures,
          r.lockedUntil ? r.lockedUntil.toISOString() : null,
          r.expiresAt.toISOString(),
        ],
      );
    }
  }

  async function snapshotRows(): Promise<Map<string, Record<string, unknown>>> {
    const res = await pool.query<{
      id: string;
      account: string | null;
      failures: number;
      locked_until: Date | string | null;
      expires_at: Date | string;
    }>(
      `SELECT id, account, failures, locked_until, expires_at
       FROM "${SCHEMA}".admin_login_failures`,
    );
    const map = new Map<string, Record<string, unknown>>();
    for (const r of res.rows) {
      const doc: Record<string, unknown> = {
        _id: r.id,
        ...(r.account !== null ? { account: r.account } : {}),
        expiresAt: { $date: new Date(r.expires_at).toISOString() },
        failures: Number(r.failures),
        lockedUntil:
          r.locked_until !== null
            ? { $date: new Date(r.locked_until).toISOString() }
            : null,
      };
      map.set(r.id, doc);
    }
    return map;
  }

  function diffRows(
    before: Map<string, Record<string, unknown>>,
    after: Map<string, Record<string, unknown>>,
  ): Array<{ op: string; row: Record<string, unknown> }> {
    const changes: Array<{ op: string; row: Record<string, unknown> }> = [];
    for (const [id, b] of before.entries()) {
      const a = after.get(id);
      if (!a) {
        changes.push({ op: 'deleted', row: b });
      } else if (JSON.stringify(a) !== JSON.stringify(b)) {
        changes.push({ op: 'updated', row: a });
      }
    }
    for (const [id, a] of after.entries()) {
      if (!before.has(id)) {
        changes.push({ op: 'inserted', row: a });
      }
    }
    return marked(changes) as Array<{
      op: string;
      row: Record<string, unknown>;
    }>;
  }

  async function outcome(run: () => Promise<unknown>): Promise<unknown> {
    try {
      const answer = await run();
      return marked(JSON.parse(JSON.stringify({ answered: answer ?? null })));
    } catch (error) {
      if (error instanceof HttpException) {
        return marked({
          threw: error.name,
          status: error.getStatus(),
          response: error.getResponse(),
        });
      }
      const failure = error as Error;
      return marked({ threw: failure.name, message: failure.message });
    }
  }

  const streaks = (
    name: string,
    rows: (at: Date) => StreakSeed[] = () => [],
  ): StreakSeed[] => {
    const at = new Date(stepClock2099(name).getTime() - 10 * MINUTE);
    return [...decoys(at), ...rows(at)];
  };

  async function runStep(
    name: string,
    fn: (lockout: AdminLoginLockout) => Promise<unknown>,
    rowsFn?: (at: Date) => StreakSeed[],
    hooks: PgQueryHook[] = [],
  ): Promise<void> {
    const file = `${name}.json`;
    replayed.add(file);
    const recorded = JSON.parse(readFileSync(path.join(DIR, file), 'utf8')) as {
      output: unknown;
      effects: {
        rows: {
          admin_login_failures?: Array<{
            op: string;
            row: Record<string, unknown>;
          }>;
        };
        logs: unknown[];
      };
    };

    const now = stepClock2099(name);
    jest.useFakeTimers({
      now,
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
      ],
    });
    await seedStreaks(streaks(name, rowsFn));
    const before = await snapshotRows();
    await logEffect.begin();
    const restore =
      hooks.length > 0 ? installPgQueryHooks(pool, hooks) : undefined;
    let out: unknown;
    try {
      const lockout = new AdminLoginLockout(
        new PostgresAdminLoginLockoutAdapter(pool, SCHEMA),
      );
      out = await outcome(() => fn(lockout));
    } finally {
      restore?.();
    }
    const logs = await logEffect.end();
    const after = await snapshotRows();
    const rowChanges = diffRows(before, after);
    jest.useRealTimers();

    expect(out).toStrictEqual(recorded.output);
    const sortKey = (x: { op: string; row: Record<string, unknown> }) =>
      `${x.op}:${String(x.row._id)}`;
    expect(
      [...rowChanges].sort((a, b) => sortKey(a).localeCompare(sortKey(b))),
    ).toStrictEqual(
      [...(recorded.effects.rows.admin_login_failures ?? [])].sort((a, b) =>
        sortKey(a).localeCompare(sortKey(b)),
      ),
    );
    expect(marked(JSON.parse(JSON.stringify(logs)))).toStrictEqual(
      recorded.effects.logs,
    );
  }

  const reserve = (
    name: string,
    email: string,
    client: string,
    rows?: (at: Date) => StreakSeed[],
    hooks?: PgQueryHook[],
  ) =>
    it(name, () =>
      runStep(name, (l) => l.reserveAttempt(email, client), rows, hooks),
    );

  const rivalAttempt = (id: string) => async () => {
    await pool.query(
      `UPDATE "${SCHEMA}".admin_login_failures SET failures = failures + 1 WHERE id = $1`,
      [id],
    );
  };

  describe('the indexes built at boot', () => {
    it('100-the-boot-builds-the-expiry-and-account-indexes', () =>
      runStep('100-the-boot-builds-the-expiry-and-account-indexes', (l) =>
        l.onModuleInit(),
      ));

    it('101-a-failed-expiry-index-skips-both-indexes-with-a-warning', () =>
      runStep(
        '101-a-failed-expiry-index-skips-both-indexes-with-a-warning',
        (l) => l.onModuleInit(),
        undefined,
        [{ match: /CREATE INDEX/i, call: 1, reject: new Error('mongo down') }],
      ));

    it('102-a-failed-account-index-is-logged-and-skipped', () =>
      runStep(
        '102-a-failed-account-index-is-logged-and-skipped',
        (l) => l.onModuleInit(),
        undefined,
        [{ match: /CREATE INDEX/i, call: 2, reject: new Error('mongo down') }],
      ));

    it('103-an-index-failure-that-is-not-an-error-is-logged-as-unknown', () =>
      runStep(
        '103-an-index-failure-that-is-not-an-error-is-logged-as-unknown',
        (l) => l.onModuleInit(),
        undefined,
        [{ match: /CREATE INDEX/i, call: 1, reject: 'store unreachable' }],
      ));
  });

  describe('reserving an attempt', () => {
    reserve('110-a-first-attempt-starts-both-streaks', EMAIL, CLIENT);
    reserve(
      '111-an-address-in-another-case-counts-for-the-same-account',
      ' Admin-1@Example.Invalid ',
      CLIENT,
      (at) => [
        streak(account(EMAIL), 2, at),
        streak(clientStreak(EMAIL, CLIENT), 2, at, {
          account: account(EMAIL),
        }),
      ],
    );
    reserve(
      '112-a-later-attempt-counts-both-streaks-by-compare-and-set',
      EMAIL,
      CLIENT,
      (at) => [
        streak(account(EMAIL), 7, at),
        streak(clientStreak(EMAIL, CLIENT), 2, at, {
          account: account(EMAIL),
        }),
      ],
    );
    reserve(
      '113-the-fifth-attempt-of-one-client-starts-its-first-backoff',
      EMAIL,
      CLIENT,
      (at) => [
        streak(account(EMAIL), 7, at),
        streak(clientStreak(EMAIL, CLIENT), 4, at, {
          account: account(EMAIL),
        }),
      ],
    );
    reserve(
      '114-a-client-in-backoff-is-refused-with-the-seconds-left',
      EMAIL,
      CLIENT,
      () => {
        const now = stepClock2099('114').getTime();
        return [
          streak(account(EMAIL), 5, new Date(now)),
          streak(clientStreak(EMAIL, CLIENT), 5, new Date(now), {
            account: account(EMAIL),
            lockedUntil: new Date(now + 90_500),
          }),
        ];
      },
    );
    reserve(
      '115-a-backoff-that-ends-at-the-step-clock-lets-the-attempt-in',
      EMAIL,
      CLIENT,
      () => {
        const now = stepClock2099('115').getTime();
        return [
          streak(account(EMAIL), 5, new Date(now)),
          streak(clientStreak(EMAIL, CLIENT), 5, new Date(now), {
            account: account(EMAIL),
            lockedUntil: new Date(now),
          }),
        ];
      },
    );
    reserve(
      '116-a-backoff-one-millisecond-from-its-end-refuses-for-a-second',
      EMAIL,
      CLIENT,
      () => {
        const now = stepClock2099('116').getTime();
        return [
          streak(account(EMAIL), 5, new Date(now)),
          streak(clientStreak(EMAIL, CLIENT), 5, new Date(now), {
            account: account(EMAIL),
            lockedUntil: new Date(now + 1),
          }),
        ];
      },
    );
    reserve(
      '117-past-five-attempts-a-client-no-longer-counts-for-the-account',
      EMAIL,
      CLIENT,
      () => {
        const now = stepClock2099('117').getTime();
        return [
          streak(account(EMAIL), 9, new Date(now)),
          streak(clientStreak(EMAIL, CLIENT), 6, new Date(now), {
            account: account(EMAIL),
            lockedUntil: new Date(now - MINUTE),
          }),
        ];
      },
    );
    reserve(
      '118-a-long-streak-backs-off-fifteen-minutes-at-most',
      EMAIL,
      CLIENT,
      () => {
        const now = stepClock2099('118').getTime();
        return [
          streak(account(EMAIL), 9, new Date(now)),
          streak(clientStreak(EMAIL, CLIENT), 20, new Date(now), {
            account: account(EMAIL),
            lockedUntil: new Date(now - MINUTE),
          }),
        ];
      },
    );
    reserve(
      '119-an-account-in-backoff-is-refused-before-any-client-write',
      EMAIL,
      CLIENT,
      () => {
        const now = stepClock2099('119').getTime();
        return [
          streak(account(EMAIL), 100, new Date(now), {
            lockedUntil: new Date(now + 5 * MINUTE),
          }),
        ];
      },
    );
    reserve(
      '120-the-hundredth-account-attempt-starts-its-backoff-and-warns',
      EMAIL,
      THIRD_CLIENT,
      (at) => [streak(account(EMAIL), 99, at)],
    );
    reserve(
      '121-the-ninety-ninth-account-attempt-neither-backs-off-nor-warns',
      EMAIL,
      THIRD_CLIENT,
      (at) => [streak(account(EMAIL), 98, at)],
    );
    reserve(
      '122-a-streak-raced-between-its-read-and-its-write-is-counted-again',
      EMAIL,
      CLIENT,
      (at) => [
        streak(account(EMAIL), 7, at),
        streak(clientStreak(EMAIL, CLIENT), 2, at, {
          account: account(EMAIL),
        }),
      ],
      [
        {
          match: /SELECT id, account, failures/i,
          call: 2,
          after: rivalAttempt(clientStreak(EMAIL, CLIENT)),
        },
      ],
    );
    reserve(
      '123-a-streak-raced-five-times-backs-off-without-counting',
      EMAIL,
      CLIENT,
      (at) => [
        streak(account(EMAIL), 7, at),
        streak(clientStreak(EMAIL, CLIENT), 1, at, {
          account: account(EMAIL),
        }),
      ],
      [
        {
          match: /SELECT id, account, failures/i,
          call: 'every',
          after: rivalAttempt(clientStreak(EMAIL, CLIENT)),
        },
      ],
    );
    reserve(
      '124-a-rival-first-attempt-stored-first-is-counted-again',
      EMAIL,
      CLIENT,
      (at) => [streak(account(EMAIL), 7, at)],
      [
        {
          match: /SELECT id, account, failures/i,
          call: 2,
          after: async () => {
            const s = streak(
              clientStreak(EMAIL, CLIENT),
              1,
              stepClock2099('124'),
              { account: account(EMAIL) },
            );
            await pool.query(
              `INSERT INTO "${SCHEMA}".admin_login_failures (id, account, failures, locked_until, expires_at)
               VALUES ($1, $2, $3, NULL, $4::timestamptz)`,
              [s._id, s.account, s.failures, s.expiresAt.toISOString()],
            );
          },
        },
      ],
    );
    reserve(
      '125-a-duplicate-insert-with-no-stored-streak-is-tried-again',
      EMAIL,
      CLIENT,
      (at) => [streak(account(EMAIL), 7, at)],
      [
        {
          match: /INSERT INTO[\s\S]*admin_login_failures/i,
          call: 1,
          resolve: {
            rows: [],
            rowCount: 0,
            command: 'INSERT',
            oid: 0,
            fields: [],
          },
        },
      ],
    );
    reserve(
      '126-a-first-insert-that-fails-is-a-store-failure',
      EMAIL,
      CLIENT,
      undefined,
      [
        {
          match: /INSERT INTO[\s\S]*admin_login_failures/i,
          call: 1,
          reject: new Error('mongo down'),
        },
      ],
    );
    reserve('127-the-account-read-fails', EMAIL, CLIENT, undefined, [
      {
        match: /SELECT id, account, failures/i,
        call: 1,
        reject: new Error('mongo down'),
      },
    ]);
    reserve(
      '128-the-compare-and-set-fails',
      EMAIL,
      CLIENT,
      (at) => [
        streak(account(EMAIL), 7, at),
        streak(clientStreak(EMAIL, CLIENT), 2, at, {
          account: account(EMAIL),
        }),
      ],
      [
        {
          match: /UPDATE[\s\S]*admin_login_failures/i,
          call: 1,
          reject: new Error('mongo down'),
        },
      ],
    );
    reserve(
      '129-the-account-insert-fails-after-the-client-was-counted',
      EMAIL,
      CLIENT,
      undefined,
      [
        {
          match: /INSERT INTO[\s\S]*admin_login_failures/i,
          call: 2,
          reject: new Error('mongo down'),
        },
      ],
    );
  });

  describe('a success and a password reset', () => {
    const held = (at: Date) => [
      streak(account(EMAIL), 4, at),
      streak(clientStreak(EMAIL, CLIENT), 4, at, { account: account(EMAIL) }),
      streak(clientStreak(EMAIL, THIRD_CLIENT), 1, at, {
        account: account(EMAIL),
      }),
    ];

    const success = (
      name: string,
      rows?: (at: Date) => StreakSeed[],
      hooks?: PgQueryHook[],
    ) =>
      it(name, () =>
        runStep(name, (l) => l.recordSuccess(EMAIL, CLIENT), rows, hooks),
      );

    const clear = (
      name: string,
      rows?: (at: Date) => StreakSeed[],
      hooks?: PgQueryHook[],
    ) =>
      it(name, () => runStep(name, (l) => l.clearAccount(EMAIL), rows, hooks));

    success(
      '130-a-success-clears-this-clients-streak-and-the-account-streak',
      held,
    );
    success('131-a-success-with-no-streak-deletes-nothing');
    success('132-the-client-streak-delete-fails', held, [
      {
        match: /DELETE FROM[\s\S]*admin_login_failures/i,
        call: 1,
        reject: new Error('mongo down'),
      },
    ]);
    success(
      '133-the-account-streak-delete-fails-after-the-client-streak',
      held,
      [
        {
          match: /DELETE FROM[\s\S]*admin_login_failures/i,
          call: 2,
          reject: new Error('mongo down'),
        },
      ],
    );
    clear('140-a-reset-clears-every-streak-of-the-account', held);
    clear('141-the-account-streak-delete-fails', held, [
      {
        match: /DELETE FROM[\s\S]*admin_login_failures/i,
        call: 1,
        reject: new Error('mongo down'),
      },
    ]);
    clear(
      '142-the-client-streaks-delete-fails-after-the-account-streak',
      held,
      [
        {
          match: /DELETE FROM[\s\S]*admin_login_failures/i,
          call: 2,
          reject: new Error('mongo down'),
        },
      ],
    );
  });
});
