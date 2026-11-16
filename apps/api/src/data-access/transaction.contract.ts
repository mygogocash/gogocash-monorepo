import { DuplicateKeyError } from './duplicate-key.error';
import type { TransactionPort, TransactionToken } from './transaction.port';

/**
 * The contract every `TransactionPort` adapter keeps (#6395). The MongoDB
 * adapter runs it now; the Postgres adapter (#6408) runs the same suite, so
 * the two cannot drift.
 *
 * A harness gives the suite a fresh port and a scratch table it can write to
 * inside a transaction, whose `key` is unique, and an error its database
 * treats as transient.
 */
export interface TransactionContractHarness {
  port(): TransactionPort;
  /**
   * Insert one row with this key, inside the transaction. A key already
   * there fails with the database's own duplicate error, let through
   * unchanged, as a write still made through a named exception does.
   */
  insert(tx: TransactionToken, key: string): Promise<void>;
  /**
   * The same insert as an adapter method makes it (#6557): a key already
   * there throws `DuplicateKeyError`, which ends the run.
   */
  insertGuarded(tx: TransactionToken, key: string): Promise<void>;
  /**
   * Insert-if-absent on the unique key, inside the transaction, in the shape
   * that raises no error for a key already there (an upsert on the key with
   * `$setOnInsert` on MongoDB, `ON CONFLICT DO NOTHING` on Postgres).
   */
  insertIfAbsent(
    tx: TransactionToken,
    key: string,
  ): Promise<'inserted' | 'exists'>;
  /**
   * Read the numeric `value` of a row with this key inside the transaction for
   * an upcoming update (#6557 Q1A). On Postgres, the adapter must lock the row
   * (`SELECT ... FOR UPDATE`) so a concurrent writer waits instead of reading
   * stale data; on MongoDB, the snapshot read ensures a concurrent write
   * raises a write conflict and retries.
   */
  readForUpdate(tx: TransactionToken, key: string): Promise<number>;
  /** Set the numeric `value` of an existing row inside the transaction. */
  writeValue(tx: TransactionToken, key: string, value: number): Promise<void>;
  /** How many rows with this key are committed (read outside any transaction). */
  committed(key: string): Promise<number>;
  /** The committed numeric `value` for this key, or null if absent. */
  committedValue(key: string): Promise<number | null>;
  /** An error the database would retry the whole transaction for. */
  transientError(): Error;
  /**
   * A database error that is neither transient nor a duplicate key, such as
   * a failed document validation.
   */
  nonTransientError(): Error;
  /** Make the next commit fail with a transient error, once. */
  failNextCommit(): void;
}

/** Thrown by a test's `fn` when the port runs it again after a duplicate. */
const RAN_AGAIN = 'the function ran again after a duplicate key';

/** How long a run that meets a duplicate may take: one attempt, no retry loop. */
const AT_ONCE_MS = 2_000;

export function describeTransactionContract(
  name: string,
  harness: () => TransactionContractHarness,
): void {
  describe(`TransactionPort contract: ${name}`, () => {
    let h: TransactionContractHarness;
    beforeEach(() => {
      h = harness();
    });

    it('commits every write and returns the value of the function', async () => {
      const value = await h.port().run(async (tx) => {
        await h.insert(tx, 'commit-a');
        await h.insert(tx, 'commit-b');
        return 42;
      });
      expect(value).toBe(42);
      expect(await h.committed('commit-a')).toBe(1);
      expect(await h.committed('commit-b')).toBe(1);
    });

    it('returns a falsy value unchanged', async () => {
      expect(await h.port().run(async () => 0)).toBe(0);
      expect(await h.port().run(async () => undefined)).toBeUndefined();
      expect(await h.port().run(async () => '')).toBe('');
    });

    it('leaves no row behind when the function throws, rethrows, and does not retry', async () => {
      const boom = new Error('planned failure');
      let runs = 0;
      await expect(
        h.port().run(async (tx) => {
          runs += 1;
          await h.insert(tx, 'rollback-a');
          await h.insert(tx, 'rollback-b');
          throw boom;
        }),
      ).rejects.toBe(boom);
      expect(runs).toBe(1);
      expect(await h.committed('rollback-a')).toBe(0);
      expect(await h.committed('rollback-b')).toBe(0);
    });

    it('runs the whole function again after a transient error, and keeps one copy of each write', async () => {
      let runs = 0;
      const value = await h.port().run(async (tx) => {
        runs += 1;
        await h.insert(tx, 'retry-a');
        if (runs === 1) throw h.transientError();
        await h.insert(tx, 'retry-b');
        return runs;
      });
      expect(runs).toBe(2);
      expect(value).toBe(2);
      expect(await h.committed('retry-a')).toBe(1);
      expect(await h.committed('retry-b')).toBe(1);
    });

    it('does not retry a database error that is not transient', async () => {
      const permanent = h.nonTransientError();
      let runs = 0;
      await expect(
        h.port().run(async (tx) => {
          runs += 1;
          await h.insert(tx, 'permanent-a');
          throw permanent;
        }),
      ).rejects.toBe(permanent);
      expect(runs).toBe(1);
      expect(await h.committed('permanent-a')).toBe(0);
    });

    it('returns the value of the run that committed, after a failed commit', async () => {
      let runs = 0;
      h.failNextCommit();
      const value = await h.port().run(async (tx) => {
        runs += 1;
        await h.insert(tx, `commit-retry-${runs}`);
        return runs;
      });
      expect(runs).toBe(2);
      expect(value).toBe(2);
      expect(await h.committed('commit-retry-1')).toBe(0);
      expect(await h.committed('commit-retry-2')).toBe(1);
    });

    // #6557 Q2: a duplicate key inside a run ends it at once. Both databases
    // abort the whole transaction on a duplicate: MongoDB then answers every
    // later write, and the commit, with a transient error, so without these
    // rules the driver runs `fn` again for up to 120 s; Postgres turns the
    // commit into a silent rollback. A further run of `fn` throws RAN_AGAIN,
    // so a port that loops fails here in milliseconds, not at a timeout.
    describe('a duplicate key inside a run (#6557)', () => {
      it('ends the run at once: run rejects with DuplicateKeyError, after one attempt, and commits nothing', async () => {
        await h.port().run((tx) => h.insertGuarded(tx, 'dup-a'));
        let runs = 0;
        const started = Date.now();
        const outcome = h.port().run(async (tx) => {
          runs += 1;
          if (runs > 1) throw new Error(RAN_AGAIN);
          await h.insert(tx, 'dup-a-before');
          await h.insertGuarded(tx, 'dup-a');
          return 'committed';
        });
        await expect(outcome).rejects.toThrow(DuplicateKeyError);
        expect(Date.now() - started).toBeLessThan(AT_ONCE_MS);
        expect(runs).toBe(1);
        expect(await h.committed('dup-a')).toBe(1);
        expect(await h.committed('dup-a-before')).toBe(0);
      });

      it('turns a duplicate the database raised, let through fn unchanged, into DuplicateKeyError, with the database error as its cause', async () => {
        await h.port().run((tx) => h.insert(tx, 'dup-raw'));
        let runs = 0;
        const started = Date.now();
        const outcome = h.port().run(async (tx) => {
          runs += 1;
          if (runs > 1) throw new Error(RAN_AGAIN);
          await h.insert(tx, 'dup-raw-before');
          await h.insert(tx, 'dup-raw');
        });
        const error = await outcome.catch((e: unknown) => e);
        expect(error).toBeInstanceOf(DuplicateKeyError);
        expect((error as DuplicateKeyError).cause).toBeDefined();
        expect((error as DuplicateKeyError).cause).not.toBeInstanceOf(
          DuplicateKeyError,
        );
        expect(Date.now() - started).toBeLessThan(AT_ONCE_MS);
        expect(runs).toBe(1);
        expect(await h.committed('dup-raw')).toBe(1);
        expect(await h.committed('dup-raw-before')).toBe(0);
      });

      it('refuses any further use of the token after a duplicate, at once, with DuplicateKeyError', async () => {
        await h.port().run((tx) => h.insertGuarded(tx, 'dup-b'));
        let runs = 0;
        let further: unknown;
        const started = Date.now();
        const outcome = h.port().run(async (tx) => {
          runs += 1;
          if (runs > 1) throw new Error(RAN_AGAIN);
          // Against the rules on the port: fn swallows the duplicate.
          await h.insertGuarded(tx, 'dup-b').catch(() => undefined);
          try {
            await h.insert(tx, 'dup-b-after');
          } catch (error) {
            further = error;
            throw error;
          }
        });
        await expect(outcome).rejects.toThrow(DuplicateKeyError);
        expect(further).toBeInstanceOf(DuplicateKeyError);
        expect(Date.now() - started).toBeLessThan(AT_ONCE_MS);
        expect(runs).toBe(1);
        expect(await h.committed('dup-b')).toBe(1);
        expect(await h.committed('dup-b-after')).toBe(0);
      });

      it('rejects with DuplicateKeyError and commits nothing when fn swallows the duplicate and returns', async () => {
        await h.port().run((tx) => h.insertGuarded(tx, 'dup-c'));
        let runs = 0;
        const started = Date.now();
        const outcome = h.port().run(async (tx) => {
          runs += 1;
          if (runs > 1) throw new Error(RAN_AGAIN);
          await h.insert(tx, 'dup-c-before');
          // Against the rules on the port: fn swallows the duplicate.
          await h.insertGuarded(tx, 'dup-c').catch(() => undefined);
          return 'swallowed';
        });
        await expect(outcome).rejects.toThrow(DuplicateKeyError);
        expect(Date.now() - started).toBeLessThan(AT_ONCE_MS);
        expect(runs).toBe(1);
        expect(await h.committed('dup-c')).toBe(1);
        expect(await h.committed('dup-c-before')).toBe(0);
      });

      // #6557 Q2 review: on MongoDB a later write through a session fn took
      // earlier fails as transient, and the driver would run fn again.
      it('ends with the duplicate, after one attempt, when a store error the database would retry follows it', async () => {
        await h.port().run((tx) => h.insertGuarded(tx, 'dup-d'));
        let runs = 0;
        const started = Date.now();
        const outcome = h.port().run(async (tx) => {
          runs += 1;
          if (runs > 1) throw new Error(RAN_AGAIN);
          await h.insert(tx, 'dup-d-before');
          // Against the rules on the port: fn swallows the duplicate.
          await h.insertGuarded(tx, 'dup-d').catch(() => undefined);
          throw h.transientError();
        });
        await expect(outcome).rejects.toThrow(DuplicateKeyError);
        expect(Date.now() - started).toBeLessThan(AT_ONCE_MS);
        expect(runs).toBe(1);
        expect(await h.committed('dup-d')).toBe(1);
        expect(await h.committed('dup-d-before')).toBe(0);
      });

      // #6569 review: fn's own error after a duplicate (a bug, a refused
      // input) is the more important failure, so it is not hidden behind
      // the duplicate.
      it('lets fn’s own error after a swallowed duplicate reach the caller unchanged, after one attempt', async () => {
        await h.port().run((tx) => h.insertGuarded(tx, 'dup-e'));
        const own = new Error('own');
        let runs = 0;
        const outcome = h.port().run(async (tx) => {
          runs += 1;
          if (runs > 1) throw new Error(RAN_AGAIN);
          await h.insert(tx, 'dup-e-before');
          // Against the rules on the port: fn swallows the duplicate.
          await h.insertGuarded(tx, 'dup-e').catch(() => undefined);
          throw own;
        });
        await expect(outcome).rejects.toBe(own);
        expect(runs).toBe(1);
        expect(await h.committed('dup-e')).toBe(1);
        expect(await h.committed('dup-e-before')).toBe(0);
      });

      it('lets an insert-if-absent of an existing key answer exists inside a run, which goes on and commits', async () => {
        await h.port().run((tx) => h.insertGuarded(tx, 'absent-a'));
        let runs = 0;
        const value = await h.port().run(async (tx) => {
          runs += 1;
          const existing = await h.insertIfAbsent(tx, 'absent-a');
          const fresh = await h.insertIfAbsent(tx, 'absent-b');
          await h.insert(tx, 'absent-after');
          return [existing, fresh];
        });
        expect(value).toEqual(['exists', 'inserted']);
        expect(runs).toBe(1);
        expect(await h.committed('absent-a')).toBe(1);
        expect(await h.committed('absent-b')).toBe(1);
        expect(await h.committed('absent-after')).toBe(1);
      });

      it('lets exactly one of two runs racing on a new key commit; the other rejects with DuplicateKeyError', async () => {
        const claim = () =>
          h.port().run(async (tx) => {
            await h.insertGuarded(tx, 'dup-race');
            return 'claimed';
          });
        const results = await Promise.allSettled([claim(), claim()]);
        const won = results.filter((r) => r.status === 'fulfilled');
        const lost = results.filter(
          (r): r is PromiseRejectedResult => r.status === 'rejected',
        );
        expect(won).toHaveLength(1);
        expect(lost).toHaveLength(1);
        expect(lost[0].reason).toBeInstanceOf(DuplicateKeyError);
        expect(await h.committed('dup-race')).toBe(1);
      });

      it('does not carry a duplicate over to the next run', async () => {
        await h.port().run((tx) => h.insertGuarded(tx, 'dup-next'));
        await expect(
          h.port().run((tx) => h.insertGuarded(tx, 'dup-next')),
        ).rejects.toThrow(DuplicateKeyError);
        const value = await h.port().run(async (tx) => {
          await h.insertGuarded(tx, 'dup-next-fresh');
          return 'committed';
        });
        expect(value).toBe('committed');
        expect(await h.committed('dup-next-fresh')).toBe(1);
      });
    });

    // #6557 Q1A (Postgres note A): two concurrent runs that read then write
    // the same row must serialise or conflict-and-retry so neither effect is
    // lost. On MongoDB a snapshot read + write hits a write conflict and
    // `TransactionPort.run` retries the loser; on Postgres at default READ
    // COMMITTED the read must lock the row (`SELECT ... FOR UPDATE`), otherwise
    // the second commit overwrites the first.
    it('two concurrent runs that read then write the same row: one effect is not lost', async () => {
      await h.port().run((tx) => h.insert(tx, 'lost-update'));
      let aReadDone!: () => void;
      const aHasRead = new Promise<void>((resolve) => {
        aReadDone = resolve;
      });
      let bEnteredRead!: () => void;
      const bHasEnteredRead = new Promise<void>((resolve) => {
        bEnteredRead = resolve;
      });
      let bReadDone!: () => void;
      const bHasRead = new Promise<void>((resolve) => {
        bReadDone = resolve;
      });

      let aRuns = 0;
      let bRuns = 0;
      const runA = h.port().run(async (tx) => {
        aRuns += 1;
        const current = await h.readForUpdate(tx, 'lost-update');
        if (aRuns === 1) {
          aReadDone();
          await bHasEnteredRead;
          // On MongoDB (no read lock), B finishes reading with a pre-write
          // snapshot in milliseconds before A writes. On Postgres with
          // `FOR UPDATE`, B blocks inside readForUpdate until A commits, so
          // AT_ONCE_MS yields instead of deadlocking.
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              bHasRead,
              new Promise<void>((resolve) => {
                timer = setTimeout(resolve, AT_ONCE_MS);
              }),
            ]);
          } finally {
            clearTimeout(timer);
          }
        }
        await h.writeValue(tx, 'lost-update', current + 1);
      });

      const runB = h.port().run(async (tx) => {
        bRuns += 1;
        if (bRuns === 1) {
          await aHasRead;
          bEnteredRead();
          let current: number;
          try {
            current = await h.readForUpdate(tx, 'lost-update');
          } finally {
            bReadDone();
          }
          await runA.catch(() => undefined);
          await h.writeValue(tx, 'lost-update', current + 10);
          return;
        }
        const current = await h.readForUpdate(tx, 'lost-update');
        await h.writeValue(tx, 'lost-update', current + 10);
      });

      await Promise.all([runA, runB]);
      expect(await h.committedValue('lost-update')).toBe(11);
    });
  });
}
