import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { Logger } from '@nestjs/common';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import type { EffectSource } from 'src/test-support/recorded-response';
import { loggerWarningLog } from 'src/test-support/recorded-service-call';

import { PostgresSchedulerLockAdapter } from './scheduler-lock.postgres.adapter';
import { SchedulerLockService } from './scheduler-lock.service';

const UUID_KEY = '__schedulerLockPgRecordedUuid';

jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomUUID: () => {
      const slot = globalThis as { [UUID_KEY]?: number };
      slot[UUID_KEY] = (slot[UUID_KEY] ?? 0) + 1;
      return `00000000-0000-4000-8000-${String(slot[UUID_KEY]).padStart(12, '0')}`;
    },
  };
});

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[scheduler-lock recorded postgres spec] skipped: ${skipReason}`,
  );
}

const LOCK_KEY = 'recorded-scheduler:v1';
const EPOCH = '1970-01-01T00:00:00.000Z';
const RECORDED_DIR = path.join(
  __dirname,
  '../../test-support/recorded/scheduler-lock',
);

function resetUuids(): void {
  (globalThis as { [UUID_KEY]?: number })[UUID_KEY] = 0;
  if (!String(randomUUID()).startsWith('00000000-0000-4000-8000-')) {
    throw new Error('randomUUID is not pinned');
  }
  (globalThis as { [UUID_KEY]?: number })[UUID_KEY] = 0;
}

function caught(run: () => Promise<unknown>): Promise<unknown> {
  return run().then(
    (returned) => ({ returned }),
    (error: unknown) => {
      const err = error instanceof Error ? error : new Error('unknown error');
      return { threw: err.name, message: err.message };
    },
  );
}

function loggerErrorLog(): EffectSource {
  let spy: jest.SpyInstance | undefined;
  return {
    begin() {
      spy?.mockRestore();
      spy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
    },
    end() {
      const lines = (spy?.mock.calls ?? []).map((call) =>
        call.map((part) =>
          typeof part === 'string' ? part : JSON.stringify(part),
        ),
      );
      spy?.mockRestore();
      spy = undefined;
      return lines;
    },
  };
}

describePostgres('scheduler lock on PostgreSQL 19 (#6424 parity)', () => {
  jest.setTimeout(120_000);

  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  const replayed = new Set<string>();

  const open = (
    adapter: PostgresSchedulerLockAdapter = new PostgresSchedulerLockAdapter(
      pool,
      schema,
    ),
  ): SchedulerLockService =>
    new SchedulerLockService(adapter, {
      lockKey: LOCK_KEY,
      ttlMs: 60_000,
      heartbeatMs: 3_600_000,
    });

  async function expire(): Promise<void> {
    await pool.query(
      `UPDATE "${schema}".scheduler_locks
         SET expires_at = clock_timestamp() - interval '1 second'
         WHERE id = $1`,
      [LOCK_KEY],
    );
  }

  function duplicateOnCreate(): PostgresSchedulerLockAdapter {
    const real = new PostgresSchedulerLockAdapter(pool, schema);
    let finds = 0;
    return new Proxy(real, {
      get(target, prop) {
        if (prop === 'compareAndTake') {
          return async (
            ...args: Parameters<PostgresSchedulerLockAdapter['compareAndTake']>
          ) => {
            finds += 1;
            return target.compareAndTake(...args);
          };
        }
        if (prop === 'recordExists') {
          return async (
            ...args: Parameters<PostgresSchedulerLockAdapter['recordExists']>
          ) => {
            const found = await target.recordExists(...args);
            if (finds >= 1) {
              await pool.query(
                `INSERT INTO "${schema}".scheduler_locks
                     (id, owner_token, counter, expires_at, incarnation)
                   VALUES ($1, 'planted-owner', 1, $2::timestamptz, 'planted-incarnation')`,
                [LOCK_KEY, EPOCH],
              );
            }
            return found;
          };
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }

  function failingAdapter(): PostgresSchedulerLockAdapter {
    const failPool = {
      connect: () => Promise.reject(new Error('network down')),
      query: () => Promise.reject(new Error('network down')),
    } as unknown as Pool;
    return new PostgresSchedulerLockAdapter(failPool, schema);
  }

  async function snapshotRows(): Promise<
    Map<string, { rawIso: string; row: Record<string, unknown> }>
  > {
    const res = await pool.query<{
      id: string;
      owner_token: string;
      counter: number;
      expires_at: Date;
      expires_us: string;
      incarnation: string | null;
    }>(
      `SELECT id, owner_token, counter, expires_at,
                to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS expires_us,
                incarnation
         FROM "${schema}".scheduler_locks
         ORDER BY id ASC`,
    );
    return new Map(
      res.rows.map((r) => {
        const iso = new Date(r.expires_at).toISOString();
        return [
          r.id,
          {
            rawIso: r.expires_us,
            row: {
              _id: r.id,
              counter: Number(r.counter),
              owner_token: r.owner_token,
              expires_at: iso === EPOCH ? { $epoch: true } : { $fresh: true },
              incarnation: r.incarnation,
            },
          },
        ];
      }),
    );
  }

  function diffRows(
    before: Map<string, { rawIso: string; row: Record<string, unknown> }>,
    after: Map<string, { rawIso: string; row: Record<string, unknown> }>,
  ): Array<{
    op: 'inserted' | 'updated' | 'deleted';
    row: Record<string, unknown>;
  }> {
    const out: Array<{
      op: 'inserted' | 'updated' | 'deleted';
      row: Record<string, unknown>;
    }> = [];
    for (const [id, entry] of after) {
      const prev = before.get(id);
      if (prev === undefined) {
        out.push({ op: 'inserted', row: entry.row });
      } else if (
        prev.rawIso !== entry.rawIso ||
        JSON.stringify(prev.row) !== JSON.stringify(entry.row)
      ) {
        out.push({ op: 'updated', row: entry.row });
      }
    }
    for (const [id, entry] of before) {
      if (!after.has(id)) out.push({ op: 'deleted', row: entry.row });
    }
    return out;
  }

  async function replay(
    name: string,
    callValue: unknown,
    run: () => Promise<unknown>,
    prepare?: () => Promise<void>,
  ): Promise<void> {
    replayed.add(`${name}.json`);
    if (prepare) await prepare();
    const warnSrc = loggerWarningLog();
    const errSrc = loggerErrorLog();
    warnSrc.begin();
    errSrc.begin();
    const beforeRows = await snapshotRows();

    const output = await run();

    const afterRows = await snapshotRows();
    const live = {
      call: JSON.parse(JSON.stringify(callValue)),
      output: JSON.parse(JSON.stringify(output)),
      effects: {
        warnings: JSON.parse(JSON.stringify(await warnSrc.end())),
        errors: JSON.parse(JSON.stringify(await errSrc.end())),
        rows: JSON.parse(JSON.stringify(diffRows(beforeRows, afterRows))),
      },
    };

    const recorded = JSON.parse(
      readFileSync(path.join(RECORDED_DIR, `${name}.json`), 'utf8'),
    ) as {
      call: unknown;
      output: unknown;
      effects: {
        warnings: unknown;
        errors: unknown;
        rows: unknown;
      };
    };

    expect(live.call).toStrictEqual(recorded.call);
    expect(live.output).toStrictEqual(recorded.output);
    expect(live.effects.warnings).toStrictEqual(recorded.effects.warnings);
    expect(live.effects.errors).toStrictEqual(recorded.effects.errors);
    expect(live.effects.rows).toStrictEqual(recorded.effects.rows);
  }

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('schedlock');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
  });

  beforeEach(async () => {
    await pool.query(`DELETE FROM "${schema}".scheduler_locks`);
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    try {
      const files = existsSync(RECORDED_DIR)
        ? readdirSync(RECORDED_DIR)
            .filter((file) => file.endsWith('.json'))
            .sort()
        : [];
      const orphans = files.filter((file) => !replayed.has(file));
      checkEveryStepReplayed(orphans, RECORDED_DIR, jestRunFilter());
    } finally {
      await server?.stop();
    }
  });

  const call = (method: string) => ({
    service: 'SchedulerLockService',
    method,
    lockKey: LOCK_KEY,
  });

  it('01 acquires on an empty collection', () => {
    let holder: SchedulerLockService;
    return replay(
      '01-acquire-empty',
      call('tryAcquire'),
      () => caught(() => holder.tryAcquire()),
      async () => {
        resetUuids();
        holder = open();
      },
    );
  });

  it('02 refuses a second holder while the first holds', () => {
    let second: SchedulerLockService;
    return replay(
      '02-second-holder-refused',
      call('tryAcquire'),
      () => caught(() => second.tryAcquire()),
      async () => {
        resetUuids();
        const first = open();
        second = open();
        if (!(await first.tryAcquire())) throw new Error('prepare missed');
      },
    );
  });

  it('03 a same owner taking it again does not bump the counter', () => {
    let holder: SchedulerLockService;
    return replay(
      '03-same-owner-retake',
      call('tryAcquire'),
      () => caught(() => holder.tryAcquire()),
      async () => {
        resetUuids();
        holder = open();
        if (!(await holder.tryAcquire())) throw new Error('prepare missed');
      },
    );
  });

  it('04 renews while this owner holds it', () => {
    let holder: SchedulerLockService;
    return replay(
      '04-renew',
      call('renew'),
      () => caught(() => holder.renew()),
      async () => {
        resetUuids();
        holder = open();
        if (!(await holder.tryAcquire())) throw new Error('prepare missed');
      },
    );
  });

  it('05 a stale renew is refused and logs that the lock was lost', () => {
    let holder: SchedulerLockService;
    return replay(
      '05-stale-renew-lost',
      call('renew'),
      () => caught(() => holder.renew()),
      async () => {
        resetUuids();
        holder = open();
        const other = open();
        if (!(await holder.tryAcquire())) throw new Error('prepare missed');
        await expire();
        if (!(await other.tryAcquire())) throw new Error('takeover missed');
      },
    );
  });

  it('06 release sets the expiry to the epoch', () => {
    let holder: SchedulerLockService;
    return replay(
      '06-release',
      call('release'),
      () => caught(() => holder.release()),
      async () => {
        resetUuids();
        holder = open();
        if (!(await holder.tryAcquire())) throw new Error('prepare missed');
      },
    );
  });

  it('07 a stale release matches nothing', () => {
    let holder: SchedulerLockService;
    return replay(
      '07-stale-release',
      call('release'),
      () => caught(() => holder.release()),
      async () => {
        resetUuids();
        holder = open();
        const other = open();
        if (!(await holder.tryAcquire())) throw new Error('prepare missed');
        await expire();
        if (!(await other.tryAcquire())) throw new Error('takeover missed');
      },
    );
  });

  it('08 a duplicate key on create is not taken', () => {
    let holder: SchedulerLockService;
    return replay(
      '08-duplicate-on-create',
      call('tryAcquire'),
      () => caught(() => holder.tryAcquire()),
      () => {
        resetUuids();
        holder = open(duplicateOnCreate());
        return Promise.resolve();
      },
    );
  });

  it('09 a store failure throws', () => {
    let holder: SchedulerLockService;
    return replay(
      '09-store-failure',
      call('tryAcquire'),
      () => caught(() => holder.tryAcquire()),
      () => {
        resetUuids();
        holder = open(failingAdapter());
        return Promise.resolve();
      },
    );
  });

  it('10 start with the switch off writes nothing', () => {
    let holder: SchedulerLockService;
    return replay(
      '10-start-switch-off',
      { ...call('start'), switch: 'off' },
      async () => {
        const previous = process.env.SCHEDULER_LOCK_ENABLED;
        delete process.env.SCHEDULER_LOCK_ENABLED;
        try {
          await holder.start();
          return { returned: null };
        } finally {
          if (previous === undefined) delete process.env.SCHEDULER_LOCK_ENABLED;
          else process.env.SCHEDULER_LOCK_ENABLED = previous;
        }
      },
      () => {
        resetUuids();
        holder = open();
        return Promise.resolve();
      },
    );
  });

  it('11 after the holder expires a new owner takes it', () => {
    let next: SchedulerLockService;
    return replay(
      '11-expired-holder-taken',
      call('tryAcquire'),
      () => caught(() => next.tryAcquire()),
      async () => {
        resetUuids();
        const crashed = open();
        next = open();
        if (!(await crashed.tryAcquire())) throw new Error('prepare missed');
        await expire();
      },
    );
  });
});
