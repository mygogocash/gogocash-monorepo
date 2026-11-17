import mongoose from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MongoSchedulerLockAdapter } from './scheduler-lock.mongo.adapter';
import { SchedulerLock, SchedulerLockSchema } from './scheduler-lock.schema';
import {
  SCHEDULER_LOCK_KEY,
  SchedulerLockService,
} from './scheduler-lock.service';
import {
  isLegacyCronEnabled,
  registerSchedulerLockHolder,
} from '../legacy-cron-gate';

/**
 * #6357 part 1: the scheduler lock against a REAL Mongo. The lock is a
 * compare-and-set on one record, so only a real server shows that one of many
 * concurrent acquirers wins, that a stale owner is refused after a takeover,
 * and that the fencing counter rises by one per takeover. Skipped unless
 * QA_LOCAL_MONGO_URI (or MONGO_URI) is a loopback URI; runs in its own
 * database, dropped in afterAll. Run it with
 * `npm run test:mongo -w gogocash-api --
 * src/common/scheduler-lock/scheduler-lock.mongo.spec.ts`.
 */
const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;

suite('SchedulerLockService on a real Mongo (#6357)', () => {
  jest.setTimeout(60_000);

  const database = `scheduler_lock_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  const TTL_MS = 60_000;
  let connection: mongoose.Connection;
  let lockModel: mongoose.Model<SchedulerLock>;
  const services: SchedulerLockService[] = [];

  function instance(
    options: { ttlMs?: number; heartbeatMs?: number } = {},
  ): SchedulerLockService {
    const service = new SchedulerLockService(
      new MongoSchedulerLockAdapter(lockModel),
      {
        ttlMs: TTL_MS,
        ...options,
      },
    );
    services.push(service);
    return service;
  }

  const record = () => lockModel.findById(SCHEDULER_LOCK_KEY).lean();

  /**
   * A model whose calls can be made to fail ("the network is down") or to
   * answer late (the write lands, the answer is held back). The service gets
   * this; the other owner gets the real model.
   */
  type Fault = { mode: 'ok' | 'slow' | 'fail' | 'hang' | 'late-once' };
  const WRITES = ['findOneAndUpdate', 'updateOne', 'exists', 'create'];
  function faultyModel(fault: Fault, slowMs = 150) {
    return new Proxy(lockModel, {
      get(target, prop) {
        const value: unknown = Reflect.get(target, prop, target);
        if (typeof value !== 'function') return value;
        if (!WRITES.includes(String(prop))) return value.bind(target);
        return (...args: unknown[]) => {
          const run = async (): Promise<unknown> => {
            if (fault.mode === 'fail') throw new Error('network down');
            // The next call is held back BEFORE it is sent, then calls are normal.
            if (fault.mode === 'late-once') {
              fault.mode = 'ok';
              await new Promise((resolve) => setTimeout(resolve, slowMs));
            }
            // A connected but unresponsive socket: the call never answers.
            if (fault.mode === 'hang') return new Promise<never>(() => {});
            const pending = value.apply(target, args) as {
              exec?: () => Promise<unknown>;
            };
            const answer = await (pending.exec ? pending.exec() : pending);
            if (fault.mode === 'slow') {
              await new Promise((resolve) => setTimeout(resolve, slowMs));
            }
            return answer;
          };
          const query = {
            maxTimeMS: () => query,
            exec: run,
            then: (a: never, b: never) => run().then(a, b),
          };
          return query;
        };
      },
    });
  }
  function faultyInstance(
    fault: Fault,
    options: { ttlMs: number; heartbeatMs: number; stopWaitMs?: number },
    slowMs = 150,
  ): SchedulerLockService {
    const service = new SchedulerLockService(
      new MongoSchedulerLockAdapter(
        faultyModel(fault, slowMs) as unknown as mongoose.Model<SchedulerLock>,
      ),
      options,
    );
    services.push(service);
    return service;
  }

  /** B keeps asking until it gets the lock; returns when A last held it. */
  async function takeOverWhenFree(
    b: SchedulerLockService,
    withinMs: number,
  ): Promise<void> {
    const started = Date.now();
    while (!(await b.tryAcquire())) {
      if (Date.now() - started > withinMs) throw new Error('never freed');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  /** The holder stopped renewing: its expiry has passed on the database clock. */
  const expireRecord = () =>
    lockModel.updateOne(
      { _id: SCHEDULER_LOCK_KEY },
      { $set: { expires_at: new Date(Date.now() - 1_000) } },
    );

  async function waitFor(check: () => boolean, withinMs: number) {
    const started = Date.now();
    while (!check()) {
      if (Date.now() - started > withinMs) {
        throw new Error(`Condition not met within ${withinMs} ms.`);
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return Date.now() - started;
  }

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(mongoUri, { autoIndex: false, autoCreate: false })
      .asPromise();
    lockModel = connection.model<SchedulerLock>(
      SchedulerLock.name,
      SchedulerLockSchema,
    );
    await lockModel.createCollection();
  });

  afterAll(async () => {
    await connection?.db?.dropDatabase();
    await connection?.close();
  });

  beforeEach(async () => {
    await lockModel.deleteMany({});
    // start() runs only behind the switch (#6357 part 2).
    process.env.SCHEDULER_LOCK_ENABLED = '1';
  });

  afterEach(async () => {
    await Promise.all(services.splice(0).map((service) => service.stop()));
    delete process.env.CRON_ENABLED;
    delete process.env.SCHEDULER_LOCK_ENABLED;
  });

  it('acquires a free lock and records owner, counter 1 and an expiry', async () => {
    const a = instance();
    expect(await a.tryAcquire()).toBe(true);
    expect(a.isHeld()).toBe(true);
    expect(a.fencingToken).toBe(1);

    const stored = await record();
    expect(stored).toMatchObject({ owner_token: a.ownerToken, counter: 1 });
    const left = stored!.expires_at.getTime() - Date.now();
    expect(left).toBeGreaterThan(TTL_MS - 5_000);
    expect(left).toBeLessThanOrEqual(TTL_MS + 5_000);
  });

  it('refuses a second owner while the first one holds it', async () => {
    const a = instance();
    const b = instance();
    expect(await a.tryAcquire()).toBe(true);
    expect(await b.tryAcquire()).toBe(false);
    expect(b.isHeld()).toBe(false);
    expect(b.fencingToken).toBeNull();
    expect(await record()).toMatchObject({
      owner_token: a.ownerToken,
      counter: 1,
    });
  });

  it('lets the holder take it again without raising the counter', async () => {
    const a = instance();
    await a.tryAcquire();
    expect(await a.tryAcquire()).toBe(true);
    expect(await a.tryAcquire()).toBe(true);
    expect(a.fencingToken).toBe(1);
    expect((await record())!.counter).toBe(1);
  });

  it('renew pushes the expiry out and keeps the counter', async () => {
    const a = instance();
    await a.tryAcquire();
    await lockModel.updateOne(
      { _id: SCHEDULER_LOCK_KEY },
      { $set: { expires_at: new Date(Date.now() + 1_000) } },
    );
    expect(await a.renew()).toBe(true);
    const stored = await record();
    expect(stored!.expires_at.getTime() - Date.now()).toBeGreaterThan(
      TTL_MS - 5_000,
    );
    expect(stored!.counter).toBe(1);
  });

  it('after expiry a new owner takes it and the counter rises by one', async () => {
    const a = instance();
    const b = instance();
    await a.tryAcquire();
    await expireRecord();

    expect(await b.tryAcquire()).toBe(true);
    expect(b.fencingToken).toBe(2);
    expect(await record()).toMatchObject({
      owner_token: b.ownerToken,
      counter: 2,
    });
  });

  it('raises the counter on every takeover, never on a re-take', async () => {
    const owners = [instance(), instance(), instance(), instance()];
    const seen: number[] = [];
    for (const owner of owners) {
      await owner.tryAcquire();
      await owner.tryAcquire();
      seen.push((await record())!.counter);
      await expireRecord();
    }
    expect(seen).toEqual([1, 2, 3, 4]);
  });

  it('refuses a stale owner renew after a takeover and reports the loss', async () => {
    const a = instance();
    const b = instance();
    await a.tryAcquire();
    const lost = jest.fn();
    a.onLost(lost);
    await expireRecord();
    await b.tryAcquire();

    expect(await a.renew()).toBe(false);
    expect(a.isHeld()).toBe(false);
    expect(a.fencingToken).toBeNull();
    expect(lost).toHaveBeenCalledTimes(1);
    // The stale renew wrote nothing: B still holds, with its own expiry.
    const stored = await record();
    expect(stored).toMatchObject({ owner_token: b.ownerToken, counter: 2 });
    expect(stored!.expires_at.getTime()).toBeGreaterThan(Date.now());
  });

  it('refuses a stale owner release and leaves the new owner holding', async () => {
    const a = instance();
    const b = instance();
    const c = instance();
    await a.tryAcquire();
    await expireRecord();
    await b.tryAcquire();

    expect(await a.release()).toBe(false);
    expect(await record()).toMatchObject({
      owner_token: b.ownerToken,
      counter: 2,
    });
    expect(await c.tryAcquire()).toBe(false);
    expect(b.isHeld()).toBe(true);
  });

  it('release hands over at once and keeps the counter for the next owner', async () => {
    const a = instance();
    const b = instance();
    await a.tryAcquire();
    expect(await a.release()).toBe(true);
    expect(a.isHeld()).toBe(false);
    expect(await lockModel.countDocuments({})).toBe(1);

    expect(await b.tryAcquire()).toBe(true);
    expect(b.fencingToken).toBe(2);
  });

  it('lets exactly one of many concurrent acquirers win, round after round', async () => {
    for (let round = 1; round <= 5; round += 1) {
      const racers = Array.from({ length: 8 }, () => instance());
      const results = await Promise.all(
        racers.map((racer) => racer.tryAcquire()),
      );
      expect(results.filter(Boolean)).toHaveLength(1);
      const winner = racers[results.indexOf(true)];
      expect(await lockModel.countDocuments({})).toBe(1);
      expect(await record()).toMatchObject({
        owner_token: winner.ownerToken,
        counter: round,
      });
      await expireRecord();
    }
  });

  it('heartbeat keeps the lock past its first expiry and reports a loss within a beat', async () => {
    const heartbeatMs = 100;
    const a = instance({ ttlMs: 400, heartbeatMs });
    const lost = jest.fn();
    a.onLost(lost);
    await a.start();
    expect(a.isHeld()).toBe(true);

    // Held across more than one full ttl: the beats renewed it.
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(a.isHeld()).toBe(true);
    expect(lost).not.toHaveBeenCalled();

    // Another owner takes the record over; the next beat must see it.
    await lockModel.updateOne(
      { _id: SCHEDULER_LOCK_KEY },
      { $set: { owner_token: 'someone-else', counter: 2 } },
    );
    const took = await waitFor(() => lost.mock.calls.length > 0, 1_000);
    expect(took).toBeLessThanOrEqual(heartbeatMs * 3);
    expect(a.isHeld()).toBe(false);
    expect(await record()).toMatchObject({ owner_token: 'someone-else' });
  });

  it('stop releases the lock so a deploy hands over without waiting', async () => {
    const a = instance({ heartbeatMs: 100 });
    const b = instance();
    await a.start();
    await a.stop();
    expect(a.isHeld()).toBe(false);
    expect(await b.tryAcquire()).toBe(true);
    expect(b.fencingToken).toBe(2);
  });

  it('a holder whose renewals fail with errors stops holding before another owner can take over, and says so once', async () => {
    const fault: Fault = { mode: 'ok' };
    const a = faultyInstance(fault, { ttlMs: 600, heartbeatMs: 100 });
    const b = instance({ ttlMs: 600 });
    const lost = jest.fn();
    a.onLost(lost);
    await a.start();
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(a.isHeld()).toBe(true);

    fault.mode = 'fail';
    await takeOverWhenFree(b, 5_000);
    // The instant B holds it, A must already have stopped believing it does.
    expect(a.isHeld()).toBe(false);
    expect(a.fencingToken).toBeNull();
    expect(b.fencingToken).toBe(2);

    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(lost).toHaveBeenCalledTimes(1);
    expect(a.isHeld()).toBe(false);
  });

  it('a holder whose renewals answer late is not believed past the server expiry', async () => {
    const fault: Fault = { mode: 'slow' };
    const a = faultyInstance(fault, { ttlMs: 600, heartbeatMs: 100 });
    const b = instance({ ttlMs: 600 });
    await a.start();
    // Several renewals land on the server and are answered 150 ms later.
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(a.isHeld()).toBe(true);

    fault.mode = 'fail';
    await takeOverWhenFree(b, 5_000);
    expect(a.isHeld()).toBe(false);
  });

  it('measures the local deadline on a monotonic clock, so a wall-clock step back cannot extend it', async () => {
    const a = instance({ ttlMs: 300 });
    await a.tryAcquire();
    const realNow = Date.now.bind(Date);
    const stepped = jest
      .spyOn(Date, 'now')
      .mockImplementation(() => realNow() - 3_600_000);
    try {
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(a.isHeld()).toBe(false);
    } finally {
      stepped.mockRestore();
    }
  });

  it('stamps the first expiry from the database clock, not this host clock', async () => {
    const a = instance();
    const b = instance();
    const realNow = Date.now.bind(Date);
    // This host runs two minutes behind the database.
    const behind = jest
      .spyOn(Date, 'now')
      .mockImplementation(() => realNow() - 120_000);
    try {
      expect(await a.tryAcquire()).toBe(true);
    } finally {
      behind.mockRestore();
    }
    const left = (await record())!.expires_at.getTime() - Date.now();
    expect(left).toBeGreaterThan(TTL_MS - 5_000);
    expect(await b.tryAcquire()).toBe(false);
  });

  it('stop while the first beat is in flight releases what that beat takes', async () => {
    const a = instance({ heartbeatMs: 100 });
    const b = instance();
    const starting = a.start();
    await a.stop();
    await starting;
    expect(a.isHeld()).toBe(false);
    expect(await b.tryAcquire()).toBe(true);
    expect(b.fencingToken).toBe(2);
  });

  it('one throwing onLost listener does not stop the others or make renew throw', async () => {
    const a = instance();
    const b = instance();
    await a.tryAcquire();
    const after = jest.fn();
    a.onLost(() => {
      throw new Error('listener bug');
    });
    a.onLost(after);
    await expireRecord();
    await b.tryAcquire();

    await expect(a.renew()).resolves.toBe(false);
    expect(after).toHaveBeenCalledTimes(1);
  });

  it('does not raise the counter when the same owner takes it again after its own expiry', async () => {
    // Nobody else wrote in between: another owner would have replaced the
    // token. So the fencing token is unchanged and still valid.
    const a = instance();
    await a.tryAcquire();
    await expireRecord();
    expect(await a.tryAcquire()).toBe(true);
    expect(a.fencingToken).toBe(1);
    expect((await record())!.counter).toBe(1);
  });

  it('a deadline set at the first take is counted from the request, not from the late answer (L7)', async () => {
    const fault: Fault = { mode: 'slow' };
    const a = faultyInstance(fault, { ttlMs: 600, heartbeatMs: 10_000 }, 250);
    const b = instance({ ttlMs: 600 });
    expect(await a.tryAcquire()).toBe(true);
    // From here every call fails, so A can never extend what the take gave it.
    fault.mode = 'fail';
    await takeOverWhenFree(b, 5_000);
    expect(a.isHeld()).toBe(false);
    expect(b.fencingToken).toBe(2);
  });

  it('stop waits only a bounded time for a beat that never answers (L8)', async () => {
    const fault: Fault = { mode: 'hang' };
    const a = faultyInstance(fault, {
      ttlMs: 600,
      heartbeatMs: 10_000,
      stopWaitMs: 200,
    });
    void a.start();
    const started = Date.now();
    await a.stop();
    expect(Date.now() - started).toBeLessThan(1_500);
  });

  it('stop still releases a lock the capped beat lands late', async () => {
    const fault: Fault = { mode: 'slow' };
    const a = faultyInstance(
      fault,
      { ttlMs: 60_000, heartbeatMs: 10_000, stopWaitMs: 50 },
      150,
    );
    const b = instance();
    void a.start();
    await a.stop();
    // The beat lands and holds the lock for a moment; the gate must not follow.
    let gateTrue = false;
    for (let i = 0; i < 150; i++) {
      gateTrue ||= isLegacyCronEnabled();
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(gateTrue).toBe(false);
    expect(a.isHeld()).toBe(false);
    expect(await b.tryAcquire()).toBe(true);
  });

  it('a renew sent after stop() stopped waiting does not bring the released lock back (L2)', async () => {
    const fault: Fault = { mode: 'ok' };
    const a = faultyInstance(
      fault,
      { ttlMs: 60_000, heartbeatMs: 100, stopWaitMs: 50 },
      300,
    );
    const b = instance();
    await a.start();
    // The next beat is a renew that reaches the server 300 ms after it starts.
    fault.mode = 'late-once';
    await waitFor(() => fault.mode === 'ok', 2_000);
    await a.stop();
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(await b.tryAcquire()).toBe(true);
    expect(b.fencingToken).toBe(2);
  });

  it('with the switch on, the boot hook starts the lock and the gate follows it (M7)', async () => {
    const a = instance({ heartbeatMs: 50 });
    expect(isLegacyCronEnabled()).toBe(false);
    a.onApplicationBootstrap();
    await waitFor(() => isLegacyCronEnabled(), 2_000);
    expect(a.isHeld()).toBe(true);
  });

  it('puts a server time limit on every database call the lock makes (L8)', async () => {
    const monitored = await mongoose
      .createConnection(mongoUri, {
        autoIndex: false,
        autoCreate: false,
        monitorCommands: true,
      })
      .asPromise();
    const commands: Array<Record<string, unknown>> = [];
    monitored.getClient().on('commandStarted', (event) => {
      if (event.command?.[event.commandName] === 'scheduler_locks') {
        commands.push({ name: event.commandName, ...event.command });
      }
    });
    try {
      const model = monitored.model<SchedulerLock>(
        SchedulerLock.name,
        SchedulerLockSchema,
      );
      const a = new SchedulerLockService(new MongoSchedulerLockAdapter(model), {
        ttlMs: TTL_MS,
      });
      services.push(a);
      await a.tryAcquire(); // absent record: take, exists, upsert
      await a.renew();
      await a.release();
      await a.tryAcquire(); // existing record: one take
      const names = commands.map((command) => command.name);
      expect(names).toEqual(
        expect.arrayContaining(['findAndModify', 'find', 'update']),
      );
      for (const command of commands) {
        expect([command.name, command.maxTimeMS]).toEqual([
          command.name,
          expect.any(Number),
        ]);
      }
    } finally {
      await monitored.close();
    }
  });

  describe('SCHEDULER_LOCK_ENABLED (#6357 part 2)', () => {
    it.each([undefined, '', '0', 'true', ' 1', 'yes'])(
      'with the switch at %j, start() and the shutdown hook never write to scheduler_locks',
      async (value) => {
        if (value === undefined) delete process.env.SCHEDULER_LOCK_ENABLED;
        else process.env.SCHEDULER_LOCK_ENABLED = value;
        const a = instance({ heartbeatMs: 30 });
        await a.start();
        a.onApplicationBootstrap();
        await new Promise((resolve) => setTimeout(resolve, 200));
        await a.onApplicationShutdown();
        expect(a.isHeld()).toBe(false);
        expect(await lockModel.countDocuments({})).toBe(0);
      },
    );

    it('with the switch on, the gate follows the lock this process holds', async () => {
      process.env.CRON_ENABLED = 'true';
      const a = instance({ heartbeatMs: 50, ttlMs: 600 });
      expect(isLegacyCronEnabled()).toBe(false);
      await a.start();
      expect(isLegacyCronEnabled()).toBe(true);
      await a.stop();
      expect(isLegacyCronEnabled()).toBe(false);
    });

    it('with the switch on, a process that does not hold the lock gets false from the gate', async () => {
      const other = instance();
      await other.tryAcquire();
      const a = instance({ heartbeatMs: 50 });
      await a.start();
      expect(a.isHeld()).toBe(false);
      expect(isLegacyCronEnabled()).toBe(false);
      registerSchedulerLockHolder(null);
    });
  });

  it('a process with crons disabled never tries to take it', async () => {
    process.env.CRON_ENABLED = 'false';
    const a = instance({ heartbeatMs: 50 });
    await a.start();
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(a.isHeld()).toBe(false);
    expect(await lockModel.countDocuments({})).toBe(0);
  });
});
