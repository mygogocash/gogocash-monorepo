import type { TransactionPort, TransactionToken } from './transaction.port';

/**
 * The contract every `TransactionPort` adapter keeps (#6395). The MongoDB
 * adapter runs it now; the Postgres adapter (#6408) runs the same suite, so
 * the two cannot drift.
 *
 * A harness gives the suite a fresh port and a scratch table it can write to
 * inside a transaction, and an error its database treats as transient.
 */
export interface TransactionContractHarness {
  port(): TransactionPort;
  /** Insert one row with this key, inside the transaction. */
  insert(tx: TransactionToken, key: string): Promise<void>;
  /** How many rows with this key are committed (read outside any transaction). */
  committed(key: string): Promise<number>;
  /** An error the database would retry the whole transaction for. */
  transientError(): Error;
  /** A database error that is not transient, such as a unique-key violation. */
  nonTransientError(): Error;
  /** Make the next commit fail with a transient error, once. */
  failNextCommit(): void;
}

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
  });
}
