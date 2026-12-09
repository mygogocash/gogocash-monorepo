import { Logger } from '@nestjs/common';
import mongoose from 'mongoose';
import { createHash } from 'node:crypto';

import { MongoAdminActivityAdapter } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { registerSchedulerLockHolder } from 'src/common/legacy-cron-gate';
import {
  type WriteFence,
  WriteFenceLostError,
  captureSchedulerFence,
  registerSchedulerFenceSource,
  runWithWriteFence,
} from 'src/common/scheduler-lock/scheduler-fence';
import {
  SchedulerLock,
  SchedulerLockSchema,
} from 'src/common/scheduler-lock/scheduler-lock.schema';
import { SCHEDULER_LOCK_KEY } from 'src/common/scheduler-lock/scheduler-lock.service';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { AFFILIATE_MINT_RESERVATION_COLLECTION } from 'src/involve/schemas/affiliate-mint-reservation.schema';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { schedulerLockTakeover } from 'src/test-support/scheduler-lock-takeover';

import { StuckReservationAdminService } from './stuck-reservation-admin.service';
import { StuckReservationAutoClearCron } from './stuck-reservation-autoclear.cron';
import { MongoStuckReservationsAdapter } from './stuck-reservations.mongo.adapter';

/**
 * #6358 Part 2, C: the stuck-reservation auto-clear (row 9 of the scheduled
 * job inventory) runs under the scheduler write fence, on a REAL replica set.
 * The real cron, service, audit writer and lock services; two lock owners and
 * a forced expiry, as `scheduler-fence.mongo.spec.ts` does. Only a real server
 * shows that the fence write in the adoption transaction refuses a run whose
 * lock changed hands, and that nothing that run wrote after it commits.
 *
 * Skipped unless QA_LOCAL_MONGO_URI (or MONGO_URI) is a loopback URI; runs in
 * its own database, dropped in afterAll. Run it with
 * `npm run test:mongo -w gogocash-api --
 * src/admin/stuck-reservations/stuck-reservation-autoclear.takeover.mongo.spec.ts`.
 */
const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;

const HOUR = 60 * 60 * 1000;
const DESTINATION = 'https://merchant.example/fenced-deal';
const TRACKED = 'https://invol.co/fenced-adopted';
const ACTOR = { id: 'admin-fence-spec', label: 'Fence Spec Admin' };
const ADOPTED = 'affiliate.stuck_reservation.auto_adopted';
const CLEARED = 'affiliate.stuck_reservation.cleared';
const WRITES = new Set(['insert', 'update', 'delete', 'findAndModify']);

/** One command this connection sent, with the transaction it ran in. */
type Sent = {
  name: string;
  collection: unknown;
  txn: string | null;
  /** The `_id` a find filtered on, if any. */
  id: unknown;
};
type Reservation = {
  _id: string;
  source: string;
  status: string;
  offer_id: number;
  merchant_id: number;
  user_id: mongoose.Types.ObjectId;
  destination_hash: string;
  destination_url: string;
  owner_token: string;
  attempt_token: string;
  lease_expires_at: Date;
  created_at: Date;
  updated_at: Date;
  tracked_deeplink?: string;
  provider_succeeded_at?: Date;
};

const destinationHash = (destination: string) =>
  createHash('sha256').update(destination, 'utf8').digest('hex');

suite(
  'stuck-reservation auto-clear under the write fence (#6358 Part 2 C)',
  () => {
    jest.setTimeout(60_000);

    const database = `stuck_autoclear_fence_${process.pid}_${Date.now()}`;
    const mongoUri = baseMongoUri
      ? localMongoDatabaseUri(baseMongoUri, database)
      : '';
    let connection: mongoose.Connection;
    let reservations: mongoose.mongo.Collection<Reservation>;
    let lockModel: mongoose.Model<SchedulerLock>;
    let deeplinkModel: mongoose.Model<Deeplink>;
    let activityModel: mongoose.Model<AdminActivityEvent>;
    let service: StuckReservationAdminService;
    let cron: StuckReservationAutoClearCron;
    let takeover: ReturnType<typeof schedulerLockTakeover>;
    let warn: jest.SpyInstance;
    let error: jest.SpyInstance;
    let info: jest.SpyInstance;
    const sent: Sent[] = [];

    const lockRecord = () =>
      lockModel
        .findById(SCHEDULER_LOCK_KEY)
        .lean<SchedulerLock & { fenced_writes?: number }>();

    /** Every command sent to `scheduler_locks` since the last reset. */
    const lockCommands = () =>
      sent.filter((command) => command.collection === 'scheduler_locks');

    /** The reservations a transaction read, by id: the rows the loop reached. */
    const reachedInTransaction = () => [
      ...new Set(
        sent
          .filter(
            (command) =>
              command.txn !== null &&
              command.name === 'find' &&
              command.collection === AFFILIATE_MINT_RESERVATION_COLLECTION,
          )
          .map((command) => String(command.id)),
      ),
    ];

    /**
     * The writes of each transaction in `commands`, as `command collection`,
     * in the order the transactions began. A transaction that wrote nothing
     * is an empty list.
     */
    function transactionWrites(commands: readonly Sent[] = sent): string[][] {
      const byTxn = new Map<string, string[]>();
      for (const command of commands) {
        if (command.txn === null) continue;
        const writes = byTxn.get(command.txn) ?? [];
        if (WRITES.has(command.name)) {
          writes.push(`${command.name} ${String(command.collection)}`);
        }
        byTxn.set(command.txn, writes);
      }
      return [...byTxn.values()];
    }

    /** The first write of each transaction that wrote, as `command collection`. */
    const firstWriteOfEachTransaction = () =>
      transactionWrites().flatMap((writes) => writes.slice(0, 1));

    const messages = (spy: jest.SpyInstance) =>
      spy.mock.calls.map(([message]) => String(message));
    const refusalsLogged = () =>
      messages(warn).filter((m) => m.startsWith('scheduler_fence_refused'));

    /** A stuck reservation with one exact, trusted cached link: adoptable. */
    async function seedAdoptable(id: string): Promise<void> {
      const row = reservation(id);
      await reservations.insertOne(row);
      await deeplinkModel.create({
        source: row.source,
        user_id: row.user_id,
        offer_id: row.offer_id,
        merchant_id: row.merchant_id,
        destination_hash: row.destination_hash,
        destination_url: row.destination_url,
        deeplink: TRACKED,
      });
    }

    /** A stuck reservation with no cached link: left for review, clearable by hand. */
    async function seedWithoutLink(id: string): Promise<void> {
      await reservations.insertOne(reservation(id));
    }

    function reservation(id: string): Reservation {
      return {
        _id: id,
        source: 'involve',
        status: 'provider_started',
        offer_id: 5005,
        merchant_id: 103851,
        // Its own member, so each row has its own cached link.
        user_id: new mongoose.Types.ObjectId(),
        destination_hash: destinationHash(DESTINATION),
        destination_url: DESTINATION,
        owner_token: 'owner',
        attempt_token: 'attempt',
        lease_expires_at: new Date(Date.now() - 3 * HOUR),
        created_at: new Date(),
        updated_at: new Date(),
      };
    }

    /** The rows the run adopted, and the rows it left as they were. */
    async function outcome(ids: string[]) {
      const rows = await reservations.find({ _id: { $in: ids } }).toArray();
      const adopted = rows.filter((row) => row.status === 'provider_succeeded');
      const untouched = rows.filter(
        (row) =>
          row.status === 'provider_started' &&
          !('tracked_deeplink' in row) &&
          !('provider_succeeded_at' in row),
      );
      const audited = await activityModel
        .find({ action: ADOPTED })
        .lean<Array<{ entity_id: string }>>();
      return {
        adopted: adopted.map((row) => row._id).sort(),
        untouched: untouched.length,
        audited: audited.map((row) => row.entity_id).sort(),
      };
    }

    /**
     * Runs `action` at a point of the run: `before` the `n`th adoption session
     * starts, or `after` it ended, which is after that row committed and before
     * the loop reaches the next row. The service opens one session per row on
     * this connection, so this is where a paused run would lose the lock.
     */
    function atSession(
      n: number,
      when: 'before' | 'after',
      action: () => Promise<unknown>,
    ): jest.SpyInstance {
      const start = connection.startSession.bind(connection);
      let started = 0;
      return jest.spyOn(connection, 'startSession').mockImplementation((async (
        options?: unknown,
      ) => {
        started += 1;
        const mine = started === n;
        if (mine && when === 'before') await action();
        const session = await start(options as never);
        if (mine && when === 'after') {
          const end = session.endSession.bind(session);
          session.endSession = async (...args: Parameters<typeof end>) => {
            await end(...args);
            await action();
          };
        }
        return session;
      }) as never);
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
        const command = event.command ?? {};
        const lsid = command.lsid?.id;
        sent.push({
          name: event.commandName,
          collection: command[event.commandName],
          // A retryable write outside a transaction (a takeover's) carries a
          // txnNumber too; only a command inside a transaction says
          // `autocommit: false`.
          txn:
            command.autocommit === false && lsid
              ? `${lsid.toString('hex')}:${String(command.txnNumber)}`
              : null,
          id: command.filter?._id,
        });
      });
      lockModel = connection.model<SchedulerLock>(
        SchedulerLock.name,
        SchedulerLockSchema,
      );
      deeplinkModel = connection.model<Deeplink>(Deeplink.name, DeeplinkSchema);
      activityModel = connection.model<AdminActivityEvent>(
        AdminActivityEvent.name,
        AdminActivityEventSchema,
      );
      await Promise.all([
        lockModel.createCollection(),
        deeplinkModel.createCollection(),
        activityModel.createCollection(),
        connection.createCollection(AFFILIATE_MINT_RESERVATION_COLLECTION),
      ]);
      await Promise.all([
        lockModel.init(),
        deeplinkModel.init(),
        activityModel.init(),
      ]);
      reservations = connection.db!.collection<Reservation>(
        AFFILIATE_MINT_RESERVATION_COLLECTION,
      );
      service = new StuckReservationAdminService(
        new MongoStuckReservationsAdapter(deeplinkModel),
        new AdminActivityService(new MongoAdminActivityAdapter(activityModel)),
        new MongoTransactionAdapter(connection),
      );
      cron = new StuckReservationAutoClearCron(service);
    });

    afterAll(async () => {
      await connection?.db?.dropDatabase();
      await connection?.close();
    });

    beforeEach(async () => {
      await Promise.all([
        lockModel.deleteMany({}),
        deeplinkModel.deleteMany({}),
        activityModel.deleteMany({}),
        reservations.deleteMany({}),
      ]);
      delete process.env.CRON_ENABLED;
      delete process.env.STUCK_RESERVATION_AUTOCLEAR_ENABLED;
      process.env.SCHEDULER_LOCK_ENABLED = '1';
      takeover = schedulerLockTakeover(lockModel);
      warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});
      info = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
      sent.length = 0;
    });

    afterEach(async () => {
      jest.restoreAllMocks();
      await takeover.stopAll();
      registerSchedulerFenceSource(null);
      registerSchedulerLockHolder(null);
      delete process.env.SCHEDULER_LOCK_ENABLED;
    });

    const IDS = ['res-fence-1', 'res-fence-2', 'res-fence-3'];

    it('refuses the next fenced write after a takeover: nothing more commits, the loop ends, scheduler_fence_refused is logged', async () => {
      await takeover.hold();
      for (const id of IDS) await seedAdoptable(id);
      let b: Awaited<ReturnType<typeof takeover.takeOver>> | undefined;
      // The first row commits under the fence; then the run pauses past its
      // expiry and another process takes the lock over.
      const sessions = atSession(1, 'after', async () => {
        b = await takeover.takeOver();
      });
      sent.length = 0;

      await expect(cron.run()).resolves.toBeUndefined();

      const result = await outcome(IDS);
      expect(result.adopted).toHaveLength(1);
      expect(result.audited).toEqual(result.adopted);
      expect(result.untouched).toBe(2);
      // The loop ended at the refused row: two sessions, the third row never
      // started, and the refused row read nothing, since the fence write comes
      // first. (It may take two attempts: a takeover that landed after its
      // snapshot makes the fence write conflict, and the retry fails the filter.)
      expect(sessions).toHaveBeenCalledTimes(2);
      expect(reachedInTransaction()).toEqual(result.adopted);
      expect(refusalsLogged()).toEqual([
        'scheduler_fence_refused job=stuck_reservation_autoclear',
      ]);
      expect(messages(error)).toEqual([]);
      // B took the record with the first row's committed check on it.
      expect(await lockRecord()).toMatchObject({
        owner_token: b!.ownerToken,
        counter: 2,
        fenced_writes: 1,
      });
    });

    it('a takeover that commits after the transaction took its snapshot: write conflict, a retry that checks the fence again and is refused, nothing of that row commits', async () => {
      await takeover.hold();
      const real = captureSchedulerFence()!;
      expect(real).not.toBeNull();
      for (const id of IDS) await seedAdoptable(id);
      // One session per row, so the call count is the row the loop is on.
      const sessions = jest.spyOn(connection, 'startSession');
      let b: Awaited<ReturnType<typeof takeover.takeOver>> | undefined;
      /** Where row 2's commands begin in `sent`. */
      let rowTwoFrom = -1;
      // The run's fence, with a takeover slipped into row 2's first attempt:
      // the attempt reads the lock record in its session (its snapshot is now
      // taken), B takes the lock over and commits, then the real check runs
      // against a record that changed after the snapshot.
      const checks: string[] = [];
      const run: WriteFence = {
        async assertInSession(session) {
          const row = sessions.mock.calls.length;
          if (row === 2 && b === undefined) {
            rowTwoFrom = sent.length;
            await lockModel
              .findById(SCHEDULER_LOCK_KEY)
              .session(session)
              .lean();
            b = await takeover.takeOver();
          }
          try {
            await real.assertInSession(session);
            checks.push(`row ${row}: passed`);
          } catch (caught) {
            const failure = caught as Error & {
              code?: number;
              hasErrorLabel?: (label: string) => boolean;
            };
            checks.push(
              `row ${row}: ${failure.name} ${String(failure.code ?? '')} ${String(
                failure.hasErrorLabel?.('TransientTransactionError') ?? false,
              )}`,
            );
            throw caught;
          }
        },
        assertHeld: () => real.assertHeld(),
      };
      registerSchedulerFenceSource(() => run);
      sent.length = 0;

      await expect(cron.run()).resolves.toBeUndefined();

      // Row 2's attempt 1 conflicts (WriteConflict 112, transient),
      // withTransaction runs the work again, and attempt 2 checks the fence
      // again and is refused. A check made only on the first attempt would let
      // attempt 2 adopt row 2.
      expect(checks).toEqual([
        'row 1: passed',
        'row 2: MongoServerError 112 true',
        'row 2: WriteFenceLostError  false',
      ]);
      const result = await outcome(IDS);
      expect(result.adopted).toHaveLength(1);
      expect(result.audited).toEqual(result.adopted);
      expect(result.untouched).toBe(2);
      // The loop ended at row 2: the third row never started, and row 2 read
      // no reservation in either attempt.
      expect(sessions).toHaveBeenCalledTimes(2);
      expect(reachedInTransaction()).toEqual(result.adopted);
      expect(refusalsLogged()).toEqual([
        'scheduler_fence_refused job=stuck_reservation_autoclear',
      ]);
      expect(messages(error)).toEqual([]);
      expect(await lockRecord()).toMatchObject({
        owner_token: b!.ownerToken,
        counter: 2,
        fenced_writes: 1,
      });
      // Row 2 ran two attempts, and neither sent a write but its fence check.
      expect(transactionWrites(sent.slice(rowTwoFrom))).toEqual([
        ['update scheduler_locks'],
        ['update scheduler_locks'],
      ]);
    });

    it('a takeover before the first write: nothing commits at all', async () => {
      await takeover.hold();
      for (const id of IDS) await seedAdoptable(id);
      const sessions = atSession(1, 'before', () => takeover.takeOver());
      sent.length = 0;

      await cron.run();

      expect(await outcome(IDS)).toEqual({
        adopted: [],
        untouched: 3,
        audited: [],
      });
      expect(sessions).toHaveBeenCalledTimes(1);
      expect(reachedInTransaction()).toEqual([]);
      expect(refusalsLogged()).toHaveLength(1);
      expect((await lockRecord())?.fenced_writes).toBeUndefined();
    });

    it('keeps the fence captured at the start: a lock lost and taken back still refuses the old run', async () => {
      const a = await takeover.hold();
      for (const id of IDS) await seedAdoptable(id);
      // After the first row: B takes over, then A takes the lock back. A run
      // that started now would get counter 3; this run started under 1.
      atSession(1, 'after', async () => {
        await takeover.takeOver();
        await takeover.expire();
        expect(await a.tryAcquire()).toBe(true);
        expect(a.fencingToken).toBe(3);
      });

      await cron.run();

      const result = await outcome(IDS);
      expect(result.adopted).toHaveLength(1);
      expect(result.untouched).toBe(2);
      expect(refusalsLogged()).toHaveLength(1);
      expect(await lockRecord()).toMatchObject({
        owner_token: a.ownerToken,
        counter: 3,
        fenced_writes: 1,
      });
    });

    it('commits as today while the lock is held, with the fence as the first write of every transaction', async () => {
      const a = await takeover.hold();
      for (const id of IDS) await seedAdoptable(id);
      await seedWithoutLink('res-fence-no-link');
      sent.length = 0;

      await cron.run();

      expect(await outcome(IDS)).toEqual({
        adopted: [...IDS].sort(),
        untouched: 0,
        audited: [...IDS].sort(),
      });
      await expect(
        reservations.findOne({ _id: 'res-fence-no-link' }),
      ).resolves.toMatchObject({ status: 'provider_started' });
      expect(messages(info)).toEqual([
        'Stuck-reservation auto-adoption: 3 exact cached result(s) recovered.',
        'Stuck-reservation auto-adoption: 1 left for review (auto_adoption_not_proven).',
      ]);
      expect(refusalsLogged()).toEqual([]);
      // One transaction per stuck row, the row with no link included; each
      // opens with the fence write, before the reservation and activity writes.
      expect(firstWriteOfEachTransaction()).toEqual(
        Array(4).fill('update scheduler_locks'),
      );
      expect(await lockRecord()).toMatchObject({
        owner_token: a.ownerToken,
        counter: 1,
        fenced_writes: 4,
      });
    });

    it('the service lets the refusal end its loop: autoClear rejects with WriteFenceLostError', async () => {
      await takeover.hold();
      const stale = captureSchedulerFence();
      await takeover.takeOver();
      for (const id of IDS) await seedAdoptable(id);
      const sessions = jest.spyOn(connection, 'startSession');

      await expect(
        runWithWriteFence(stale, () => service.autoClear()),
      ).rejects.toThrow(WriteFenceLostError);

      expect(sessions).toHaveBeenCalledTimes(1);
      expect((await outcome(IDS)).untouched).toBe(3);
    });

    describe("the admin's manual clear carries no fence", () => {
      it('clears on a process that holds no lock, and sends nothing to scheduler_locks', async () => {
        const other = takeover.owner();
        expect(await other.tryAcquire()).toBe(true);
        await seedWithoutLink('res-manual-1');
        sent.length = 0;

        await expect(service.clear(['res-manual-1'], ACTOR)).resolves.toEqual({
          cleared: 1,
          refused: [],
        });

        await expect(
          reservations.findOne({ _id: 'res-manual-1' }),
        ).resolves.toMatchObject({ status: 'provider_rejected' });
        await expect(
          activityModel.countDocuments({
            action: CLEARED,
            entity_id: 'res-manual-1',
          }),
        ).resolves.toBe(1);
        expect(lockCommands()).toEqual([]);
      });

      it('clears even inside a run whose fence was lost: clearRows never checks it', async () => {
        await takeover.hold();
        const stale = captureSchedulerFence();
        await takeover.takeOver();
        await seedWithoutLink('res-manual-2');
        sent.length = 0;

        await expect(
          runWithWriteFence(stale, () =>
            service.clear(['res-manual-2'], ACTOR),
          ),
        ).resolves.toEqual({ cleared: 1, refused: [] });

        await expect(
          reservations.findOne({ _id: 'res-manual-2' }),
        ).resolves.toMatchObject({ status: 'provider_rejected' });
        expect(lockCommands()).toEqual([]);
      });
    });

    it('with SCHEDULER_LOCK_ENABLED unset: the run and the manual clear behave as today, and nothing reads or writes scheduler_locks', async () => {
      delete process.env.SCHEDULER_LOCK_ENABLED;
      const source = jest.fn(() => null);
      const a = takeover.owner();
      await a.start();
      a.onApplicationBootstrap();
      registerSchedulerFenceSource(source);
      for (const id of IDS) await seedAdoptable(id);
      await seedWithoutLink('res-unset-no-link');
      sent.length = 0;

      expect(captureSchedulerFence()).toBeNull();
      await cron.run();
      await expect(
        service.clear(['res-unset-no-link'], ACTOR),
      ).resolves.toEqual({ cleared: 1, refused: [] });
      await a.onApplicationShutdown();

      expect(await outcome(IDS)).toEqual({
        adopted: [...IDS].sort(),
        untouched: 0,
        audited: [...IDS].sort(),
      });
      expect(source).not.toHaveBeenCalled();
      expect(lockCommands()).toEqual([]);
      expect(refusalsLogged()).toEqual([]);
      // Three adoptions and the manual clear: each transaction's first write
      // is the reservation's, as today (the row with no link writes nothing).
      expect(firstWriteOfEachTransaction()).toEqual(
        Array(4).fill(`update ${AFFILIATE_MINT_RESERVATION_COLLECTION}`),
      );
    });
  },
);
