import mongoose from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { SchedulerLock, SchedulerLockSchema } from './scheduler-lock.schema';
import {
  SCHEDULER_LOCK_KEY,
  SchedulerLockService,
} from './scheduler-lock.service';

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
    const service = new SchedulerLockService(lockModel, {
      ttlMs: TTL_MS,
      ...options,
    });
    services.push(service);
    return service;
  }

  const record = () => lockModel.findById(SCHEDULER_LOCK_KEY).lean();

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
  });

  afterEach(async () => {
    await Promise.all(services.splice(0).map((service) => service.stop()));
    delete process.env.CRON_ENABLED;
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

  it('a process with crons disabled never tries to take it', async () => {
    process.env.CRON_ENABLED = 'false';
    const a = instance({ heartbeatMs: 50 });
    await a.start();
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(a.isHeld()).toBe(false);
    expect(await lockModel.countDocuments({})).toBe(0);
  });
});
