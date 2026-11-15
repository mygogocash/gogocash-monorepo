import mongoose, { type ClientSession } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { schedulerLockTakeover } from 'src/test-support/scheduler-lock-takeover';

import {
  type WriteFence,
  WriteFenceLostError,
  captureSchedulerFence,
  currentWriteFence,
  registerSchedulerFenceSource,
  runWithWriteFence,
} from './scheduler-fence';
import { SchedulerLock, SchedulerLockSchema } from './scheduler-lock.schema';
import { SCHEDULER_LOCK_KEY } from './scheduler-lock.service';
import { registerSchedulerLockHolder } from '../legacy-cron-gate';

/**
 * #6358 Part 2, S: the write fence against a REAL replica set. Only a real
 * server shows that the fence check, a write on the lock record inside the
 * transaction, conflicts with a takeover: a read would not (money-write
 * skill, section 1, "A read is not a lock"). Two lock owners and a forced
 * expiry, as `scheduler-lock.mongo.spec.ts` does. Skipped unless
 * QA_LOCAL_MONGO_URI (or MONGO_URI) is a loopback URI; runs in its own
 * database, dropped in afterAll. Run it with
 * `npm run test:mongo -w gogocash-api --
 * src/common/scheduler-lock/scheduler-fence.mongo.spec.ts`.
 */
const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;

type Row = { _id: string };
type LockCommand = { name: string; inTransaction: boolean; maxTimeMS: unknown };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

suite('scheduler write fence on a real Mongo (#6358 Part 2)', () => {
  jest.setTimeout(60_000);

  const database = `scheduler_fence_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  let connection: mongoose.Connection;
  let lockModel: mongoose.Model<SchedulerLock>;
  let rowModel: mongoose.Model<Row>;
  let takeover: ReturnType<typeof schedulerLockTakeover>;
  /** Every command this connection sent to `scheduler_locks`. */
  const lockCommands: LockCommand[] = [];

  const record = () =>
    lockModel
      .findById(SCHEDULER_LOCK_KEY)
      .lean<SchedulerLock & { fenced_writes?: number }>();

  /**
   * One transaction the way a fenced job runs it: the fence check is the
   * first write, then the money write (a row here). `before` runs at the top
   * of each attempt, `after` between the check and the row.
   */
  async function fencedWrite(
    fence: WriteFence | null,
    id: string,
    hooks: {
      before?: (session: ClientSession, attempt: number) => Promise<void>;
      after?: (session: ClientSession, attempt: number) => Promise<void>;
    } = {},
    attempts = { count: 0 },
  ): Promise<void> {
    const session = await connection.startSession();
    try {
      await session.withTransaction(async () => {
        attempts.count += 1;
        await hooks.before?.(session, attempts.count);
        await fence?.assertInSession(session);
        await hooks.after?.(session, attempts.count);
        await rowModel.create([{ _id: id }], { session });
      });
    } finally {
      await session.endSession();
    }
  }

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(mongoUri, {
        autoIndex: false,
        autoCreate: false,
        monitorCommands: true,
      })
      .asPromise();
    connection.getClient().on('commandStarted', (event) => {
      if (event.command?.[event.commandName] !== 'scheduler_locks') return;
      lockCommands.push({
        name: event.commandName,
        // Not `txnNumber`: a retryable write outside a transaction carries one
        // too. Only a command inside a transaction says `autocommit: false`.
        inTransaction: event.command.autocommit === false,
        maxTimeMS: event.command.maxTimeMS,
      });
    });
    lockModel = connection.model<SchedulerLock>(
      SchedulerLock.name,
      SchedulerLockSchema,
    );
    rowModel = connection.model<Row>(
      'FencedRow',
      new mongoose.Schema<Row>({ _id: String }, { collection: 'fenced_rows' }),
    );
    await lockModel.createCollection();
    await rowModel.createCollection();
    await Promise.all([lockModel.init(), rowModel.init()]);
  });

  afterAll(async () => {
    await connection?.db?.dropDatabase();
    await connection?.close();
  });

  beforeEach(async () => {
    await lockModel.deleteMany({});
    await rowModel.deleteMany({});
    process.env.SCHEDULER_LOCK_ENABLED = '1';
    takeover = schedulerLockTakeover(lockModel);
    lockCommands.length = 0;
  });

  afterEach(async () => {
    await takeover.stopAll();
    registerSchedulerFenceSource(null);
    registerSchedulerLockHolder(null);
    delete process.env.SCHEDULER_LOCK_ENABLED;
  });

  it('refuses the write after a takeover: WriteFenceLostError, nothing committed, no retry', async () => {
    await takeover.hold();
    const fence = captureSchedulerFence();
    expect(fence).not.toBeNull();
    const b = await takeover.takeOver();
    expect(b.fencingToken).toBe(2);

    const attempts = { count: 0 };
    await expect(fencedWrite(fence, 'row-1', {}, attempts)).rejects.toThrow(
      WriteFenceLostError,
    );
    expect(attempts.count).toBe(1);
    expect(await rowModel.countDocuments({})).toBe(0);
    const stored = await record();
    expect(stored).toMatchObject({ owner_token: b.ownerToken, counter: 2 });
    expect(stored?.fenced_writes).toBeUndefined();

    // Control: the same transaction without the check commits, so the
    // refusal above came from the fence.
    await fencedWrite(null, 'row-2');
    expect(await rowModel.countDocuments({})).toBe(1);
  });

  it('commits while the run holds the lock, and the check is a write in the transaction', async () => {
    const a = await takeover.hold();
    const fence = captureSchedulerFence();
    lockCommands.length = 0;

    await fencedWrite(fence, 'row-1');
    await fencedWrite(fence, 'row-2');

    expect(await rowModel.countDocuments({})).toBe(2);
    expect(await record()).toMatchObject({
      owner_token: a.ownerToken,
      counter: 1,
      fenced_writes: 2,
    });
    expect(lockCommands.slice(0, 2)).toEqual([
      { name: 'update', inTransaction: true, maxTimeMS: expect.any(Number) },
      { name: 'update', inTransaction: true, maxTimeMS: expect.any(Number) },
    ]);
  });

  it('a takeover tried while the fenced transaction is open lands only after it commits', async () => {
    const a = await takeover.hold();
    const fence = captureSchedulerFence();
    // A paused past its expiry: from here a takeover is allowed.
    await takeover.expire();
    const b = takeover.owner();
    let taking: Promise<boolean> | undefined;
    let landed = false;

    await fencedWrite(fence, 'row-1', {
      after: async () => {
        taking ??= b.tryAcquire().then((taken) => {
          landed = true;
          return taken;
        });
        await sleep(300);
        // Read outside the transaction: the takeover has not landed.
        expect(landed).toBe(false);
        expect(await record()).toMatchObject({
          owner_token: a.ownerToken,
          counter: 1,
        });
      },
    });

    expect(await taking).toBe(true);
    expect(await rowModel.countDocuments({})).toBe(1);
    // The record B took already carried A's committed check.
    expect(await record()).toMatchObject({
      owner_token: b.ownerToken,
      counter: 2,
      fenced_writes: 1,
    });
  });

  it('a takeover that lands after the transaction began makes it retry, and the retry is refused', async () => {
    await takeover.hold();
    const fence = captureSchedulerFence();
    const attempts = { count: 0 };

    await expect(
      fencedWrite(
        fence,
        'row-1',
        {
          before: async (session, attempt) => {
            // A read first: the transaction now has its snapshot.
            await rowModel.findOne({}).session(session).lean();
            if (attempt === 1) await takeover.takeOver();
          },
        },
        attempts,
      ),
    ).rejects.toThrow(WriteFenceLostError);

    expect(attempts.count).toBe(2);
    expect(await rowModel.countDocuments({})).toBe(0);
    expect((await record())?.fenced_writes).toBeUndefined();
  });

  it('a fence captured before the lock was lost and taken back stays refused', async () => {
    const a = await takeover.hold();
    const before = captureSchedulerFence();
    await takeover.takeOver();
    await takeover.expire();
    expect(await a.tryAcquire()).toBe(true);
    // Same owner token as before, but the counter rose twice.
    expect(a.fencingToken).toBe(3);

    await expect(fencedWrite(before, 'row-1')).rejects.toThrow(
      WriteFenceLostError,
    );
    await expect(before!.assertHeld()).rejects.toThrow(WriteFenceLostError);
    expect(await rowModel.countDocuments({})).toBe(0);

    // A run that starts now captures the counter held now, and writes.
    await fencedWrite(captureSchedulerFence(), 'row-2');
    expect(await rowModel.countDocuments({})).toBe(1);
  });

  it('a fence captured before the record was made again is refused, though the counter is back at 1', async () => {
    await takeover.hold();
    const fence = captureSchedulerFence();
    await lockModel.deleteOne({ _id: SCHEDULER_LOCK_KEY });
    const b = takeover.owner();
    expect(await b.tryAcquire()).toBe(true);
    expect(b.fencingToken).toBe(1);

    await expect(fencedWrite(fence, 'row-1')).rejects.toThrow(
      WriteFenceLostError,
    );
    expect(await rowModel.countDocuments({})).toBe(0);
  });

  it('a fence captured before the record was deleted and made again by the same owner is refused, at the same counter', async () => {
    const a = await takeover.hold();
    const before = captureSchedulerFence();
    await lockModel.deleteOne({ _id: SCHEDULER_LOCK_KEY });
    expect(await a.tryAcquire()).toBe(true);
    // The same owner token and the same counter: only the record is new.
    expect(a.fencingToken).toBe(1);
    expect(await record()).toMatchObject({
      owner_token: a.ownerToken,
      counter: 1,
    });

    await expect(fencedWrite(before, 'row-1')).rejects.toThrow(
      WriteFenceLostError,
    );
    await expect(before!.assertHeld()).rejects.toThrow(WriteFenceLostError);
    expect(await rowModel.countDocuments({})).toBe(0);

    // A run that starts now captures the new record, and writes.
    await fencedWrite(captureSchedulerFence(), 'row-2');
    expect(await rowModel.countDocuments({})).toBe(1);
  });

  it('a fence survives its own owner taking the lock again when nobody else took it', async () => {
    const a = await takeover.hold();
    const before = captureSchedulerFence();
    await takeover.expire();
    expect(await a.tryAcquire()).toBe(true);
    expect(a.fencingToken).toBe(1);

    await fencedWrite(before, 'row-1');
    expect(await rowModel.countDocuments({})).toBe(1);
  });

  it('assertHeld() passes while held and refuses after a takeover', async () => {
    await takeover.hold();
    const fence = captureSchedulerFence();
    await expect(fence!.assertHeld()).resolves.toBeUndefined();

    await takeover.takeOver();
    await expect(fence!.assertHeld()).rejects.toThrow(WriteFenceLostError);
  });

  it('assertInSession() outside a transaction is refused and writes nothing', async () => {
    await takeover.hold();
    const fence = captureSchedulerFence();
    const session = await connection.startSession();
    try {
      await expect(fence!.assertInSession(session)).rejects.toThrow(
        /open transaction/,
      );
    } finally {
      await session.endSession();
    }
    expect((await record())?.fenced_writes).toBeUndefined();
  });

  describe('with the switch on and no lock held, every write is refused', () => {
    it('when no lock service is running', async () => {
      const fence = captureSchedulerFence();
      expect(fence).not.toBeNull();
      await expect(fencedWrite(fence, 'row-1')).rejects.toThrow(
        WriteFenceLostError,
      );
      await expect(fence!.assertHeld()).rejects.toThrow(WriteFenceLostError);
      expect(await rowModel.countDocuments({})).toBe(0);
    });

    it('when another process holds the lock', async () => {
      const other = takeover.owner();
      expect(await other.tryAcquire()).toBe(true);
      const a = takeover.owner();
      await a.start();
      expect(a.isHeld()).toBe(false);

      await expect(
        fencedWrite(captureSchedulerFence(), 'row-1'),
      ).rejects.toThrow(WriteFenceLostError);
      expect(await rowModel.countDocuments({})).toBe(0);
    });

    it('once the local lock deadline has passed, though the record still names this process', async () => {
      const a = await takeover.hold({ ttlMs: 300 });
      // No heartbeat renews it, so this process stops believing it holds it.
      await sleep(400);
      expect(a.isHeld()).toBe(false);
      // Nobody took it over: the record still names A at its counter.
      expect(await record()).toMatchObject({
        owner_token: a.ownerToken,
        counter: 1,
      });

      await expect(
        fencedWrite(captureSchedulerFence(), 'row-1'),
      ).rejects.toThrow(WriteFenceLostError);
      expect(await rowModel.countDocuments({})).toBe(0);
      expect((await record())?.fenced_writes).toBeUndefined();
    });

    it('after the holder stopped', async () => {
      const a = await takeover.hold();
      await a.stop();

      await expect(
        fencedWrite(captureSchedulerFence(), 'row-1'),
      ).rejects.toThrow(WriteFenceLostError);
      expect(await rowModel.countDocuments({})).toBe(0);
    });
  });

  describe('SCHEDULER_LOCK_ENABLED unset or not 1', () => {
    it.each([undefined, '', '0', 'true', ' 1', 'yes'])(
      'with the switch at %j there is no fence and nothing reads or writes scheduler_locks',
      async (value) => {
        if (value === undefined) delete process.env.SCHEDULER_LOCK_ENABLED;
        else process.env.SCHEDULER_LOCK_ENABLED = value;
        const source = jest.fn(() => null);
        const a = takeover.owner();
        await a.start();
        a.onApplicationBootstrap();
        registerSchedulerFenceSource(source);
        await sleep(100);

        const fence = captureSchedulerFence();
        expect(fence).toBeNull();
        // A job's run, as group B to D will write it.
        await runWithWriteFence(fence, async () => {
          const session = await connection.startSession();
          try {
            await session.withTransaction(async () => {
              await currentWriteFence()?.assertInSession(session);
              await rowModel.create([{ _id: 'row-1' }], { session });
            });
          } finally {
            await session.endSession();
          }
        });
        await a.onApplicationShutdown();

        expect(source).not.toHaveBeenCalled();
        expect(lockCommands).toEqual([]);
        expect(await rowModel.countDocuments({})).toBe(1);
      },
    );
  });

  describe('the fence carrier', () => {
    it('is null outside runWithWriteFence and kept across real driver awaits inside it', async () => {
      expect(currentWriteFence()).toBeNull();
      await takeover.hold();
      const fence = captureSchedulerFence()!;
      const other: WriteFence = {
        assertInSession: () => Promise.resolve(),
        assertHeld: () => Promise.resolve(),
      };
      // One pooled connection, so calls wait in the driver's queue.
      const narrow = await mongoose
        .createConnection(mongoUri, {
          autoIndex: false,
          autoCreate: false,
          maxPoolSize: 1,
        })
        .asPromise();
      const narrowRows = narrow.model<Row>(
        'FencedRow',
        new mongoose.Schema<Row>(
          { _id: String },
          { collection: 'fenced_rows' },
        ),
      );
      const seen: boolean[] = [];
      const otherSeen: boolean[] = [];
      try {
        await Promise.all([
          runWithWriteFence(fence, async () => {
            seen.push(currentWriteFence() === fence);
            await narrowRows.create({ _id: 'a-1' });
            seen.push(currentWriteFence() === fence);
            await narrowRows.find({}).lean();
            seen.push(currentWriteFence() === fence);
            const session = await connection.startSession();
            try {
              await session.withTransaction(async () => {
                seen.push(currentWriteFence() === fence);
                await currentWriteFence()!.assertInSession(session);
                await rowModel.create([{ _id: 'a-2' }], { session });
                seen.push(currentWriteFence() === fence);
              });
            } finally {
              await session.endSession();
            }
            seen.push(currentWriteFence() === fence);
            await sleep(20);
            seen.push(currentWriteFence() === fence);
          }),
          runWithWriteFence(other, async () => {
            await narrowRows.create({ _id: 'b-1' });
            otherSeen.push(currentWriteFence() === other);
            await narrowRows.countDocuments({});
            otherSeen.push(currentWriteFence() === other);
          }),
          runWithWriteFence(null, async () => {
            await narrowRows.create({ _id: 'c-1' });
            otherSeen.push(currentWriteFence() === null);
          }),
        ]);
      } finally {
        await narrow.close();
      }

      expect(seen).toEqual([true, true, true, true, true, true, true]);
      expect(otherSeen).toEqual([true, true, true]);
      expect(currentWriteFence()).toBeNull();
      expect((await record())?.fenced_writes).toBe(1);
    });
  });
});
