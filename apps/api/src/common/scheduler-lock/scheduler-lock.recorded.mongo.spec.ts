import path from 'node:path';
import { randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  loggerWarningLog,
  mongoCommandLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';

import { MongoSchedulerLockAdapter } from './scheduler-lock.mongo.adapter';
import { SchedulerLock, SchedulerLockSchema } from './scheduler-lock.schema';
import { SchedulerLockService } from './scheduler-lock.service';

/**
 * #6396 Part 4. The JSON was recorded on `(model, options)` before the port.
 * Replay goes through MongoSchedulerLockAdapter and must match those files
 * unchanged. UUIDs are pinned. `expires_at` from `$$NOW` is `$fresh`; the
 * epoch release is `$epoch`.
 */
const UUID_KEY = '__schedulerLockRecordedUuid';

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

const LOCK_KEY = 'recorded-scheduler:v1';
const COLLECTION = 'scheduler_locks';
const EPOCH = '1970-01-01T00:00:00.000Z';
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

function resetUuids(): void {
  (globalThis as { [UUID_KEY]?: number })[UUID_KEY] = 0;
  // The import must be the mock, or the recordings are not stable.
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

/** `Logger.error` lines. The lost-lock line is error, not warn. */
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

describeLocalMongo('scheduler lock, recorded service output (#6396)', () => {
  jest.setTimeout(120_000);
  let connection: Connection;
  let lockModel: Model<SchedulerLock>;

  const conn = () => connection;
  const rows = (): EffectSource => {
    const inner = changedRowsIn(conn, COLLECTION);
    return {
      begin: () => inner.begin(),
      end: async () => {
        const changes = (await inner.end()) as Array<{
          op: string;
          row: Record<string, unknown>;
        }>;
        return changes.map((change) => {
          const row = { ...change.row };
          const expiry = row.expires_at as { $date?: string } | undefined;
          if (expiry && typeof expiry.$date === 'string') {
            row.expires_at =
              expiry.$date === EPOCH ? { $epoch: true } : { $fresh: true };
          }
          return { op: change.op, row };
        });
      },
    };
  };
  const replay = recordedServiceCalls(
    path.join(__dirname, '../../test-support/recorded/scheduler-lock'),
    {
      effects: {
        warnings: loggerWarningLog(),
        errors: loggerErrorLog(),
        rows: rows(),
        commands: mongoCommandLog(conn, [COLLECTION]),
      },
    },
  );

  function open(model: Model<SchedulerLock> = lockModel): SchedulerLockService {
    return new SchedulerLockService(new MongoSchedulerLockAdapter(model), {
      lockKey: LOCK_KEY,
      ttlMs: 60_000,
      heartbeatMs: 3_600_000,
    });
  }

  async function expire(): Promise<void> {
    await lockModel.updateOne(
      { _id: LOCK_KEY },
      [{ $set: { expires_at: { $subtract: ['$$NOW', 1000] } } }],
      { updatePipeline: true },
    );
  }

  /**
   * The compare misses and exists says the row is absent, then a row appears
   * before the create. The create is the real upsert and raises E11000.
   */
  function duplicateOnCreate(): Model<SchedulerLock> {
    let finds = 0;
    return new Proxy(lockModel, {
      get(target, prop) {
        const value: unknown = Reflect.get(target, prop, target);
        if (typeof value !== 'function') return value;
        if (prop === 'findOneAndUpdate') {
          return (...args: unknown[]) => {
            finds += 1;
            return value.apply(target, args);
          };
        }
        if (prop === 'exists') {
          return (...args: unknown[]) => {
            const real = value.apply(target, args) as {
              maxTimeMS: (ms: number) => unknown;
            };
            const wrapped = {
              maxTimeMS(ms: number) {
                real.maxTimeMS(ms);
                return wrapped;
              },
              then(
                onFulfilled: ((v: unknown) => unknown) | null,
                onRejected?: (e: unknown) => unknown,
              ) {
                return Promise.resolve()
                  .then(async () => {
                    const found = await (real as unknown as Promise<unknown>);
                    if (finds >= 1) {
                      await target.create({
                        _id: LOCK_KEY,
                        owner_token: 'planted-owner',
                        counter: 1,
                        expires_at: new Date(EPOCH),
                        incarnation: 'planted-incarnation',
                      });
                    }
                    return found;
                  })
                  .then(onFulfilled, onRejected);
              },
            };
            return wrapped;
          };
        }
        return value.bind(target);
      },
    }) as unknown as Model<SchedulerLock>;
  }

  function failingModel(): Model<SchedulerLock> {
    return {
      findOneAndUpdate: () => ({
        maxTimeMS: () => ({
          exec: () => Promise.reject(new Error('network down')),
        }),
      }),
    } as unknown as Model<SchedulerLock>;
  }

  beforeAll(async () => {
    const database = `recorded_scheduler_lock_${process.pid}_${Date.now()}`;
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
        monitorCommands: true,
      })
      .asPromise();
    lockModel = connection.model<SchedulerLock>(
      SchedulerLock.name,
      SchedulerLockSchema,
    );
    await lockModel.createCollection();
    await lockModel.createIndexes();
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
    const orphans = replay.unreplayed();
    if (orphans.length > 0) {
      throw new Error(`No step replayed ${orphans.join(', ')}`);
    }
  });

  beforeEach(async () => {
    await lockModel.deleteMany({});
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
        holder = open(failingModel());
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
