import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import {
  RECONCILIATION_LEASE_KEY,
  type QuestProvisionalScoreReconciliationLease,
  type QuestProvisionalScoreReconciliationPort,
} from './quest-provisional-score-reconciliation.port';

type Row = Record<string, unknown>;

export type QuestProvisionalScoreReconciliationContractHarness = {
  port(): QuestProvisionalScoreReconciliationPort;
  /** The port over a store that refuses every write. */
  brokenPort(): QuestProvisionalScoreReconciliationPort;
  /** Empties the lease collection; its unique `lease_key` key stays. */
  reset(): Promise<void>;
  /** Stores rows as given, outside the port. */
  store(rows: Row[]): Promise<void>;
  /** Every stored row as stored, in any order. */
  stored(): Promise<Row[]>;
  /** True for the broken store's own refusal. */
  isStoreDownError(error: unknown): boolean;
};

const at = (iso: string) => new Date(iso);
const plus = (date: Date, ms: number) => new Date(date.getTime() + ms);

const NOW = at('2026-07-01T00:10:00.000Z');
/** The time the store stamps on a write, in the cases that fix it. */
const STORE_TIME = at('2026-07-01T00:11:00.000Z');
const EXPIRES = at('2026-07-01T00:15:00.000Z');
const CUTOFF = at('2026-06-30T23:55:00.000Z');
/**
 * The holder's clock in the race cases, a second behind the taker's: to the
 * holder its lease still runs, while to the taker it ran out at `NOW`.
 */
const HOLDER_NOW = plus(NOW, -1_000);
/** The expiry the holder writes in the race cases; the taker writes EXPIRES. */
const HOLDER_EXPIRES = plus(EXPIRES, 1_000);
const LEASE_ID = new Types.ObjectId('64b00000000000000000c001');
const OTHER_ID = new Types.ObjectId('64b00000000000000000c002');
const HIGH_WATER = new Types.ObjectId('64b00000000000000000a00f');
const NEW_HIGH_WATER = new Types.ObjectId('64b00000000000000000a0ff');
const CURSOR = new Types.ObjectId('64b00000000000000000a003');
const NEW_CURSOR = new Types.ObjectId('64b00000000000000000a004');

/**
 * Another lease in the same collection (the point gap scan's), held by a run
 * whose token is the one this contract's runs use, and run out: no write of
 * this port may touch it.
 */
const OTHER_LEASE: Row = {
  _id: OTHER_ID,
  lease_key: 'quest-provisional-score:point-gap:v1',
  owner_token: 'run-a',
  expires_at: at('2026-06-01T00:00:00.000Z'),
  backoff_attempts: 4,
  last_error_code: 'kept',
};

/** The re-pull's lease row, held by `owner_token`, with a cycle open. */
function lease(fields: Row = {}): Row {
  return {
    _id: LEASE_ID,
    lease_key: RECONCILIATION_LEASE_KEY,
    owner_token: 'run-a',
    expires_at: plus(NOW, 60_000),
    reconciliation_high_water_id: HIGH_WATER,
    reconciliation_cursor_id: CURSOR,
    last_reconciliation_at: at('2026-06-30T12:00:00.000Z'),
    backoff_until: plus(NOW, -60_000),
    backoff_attempts: 2,
    last_error_code: 'authoritative_sync_failed',
    fenced_writes: 3,
    ...fields,
  };
}

function without(row: Row, ...keys: string[]): Row {
  const rest = { ...row };
  for (const key of keys) delete rest[key];
  return rest;
}

/**
 * A row without the fields the store writes itself: its times and the
 * version key Mongoose sets when an upsert creates a row.
 */
function withoutTimes(row: Row | null | undefined): Row | null | undefined {
  if (!row) return row;
  return without(row, 'createdAt', 'updatedAt', '__v');
}

/**
 * Runs `run` with only `Date` faked at STORE_TIME. Mongoose stamps
 * `updatedAt` from the clock when it builds each update, so with the clock
 * fixed a write sent twice sends the very same fields the second time: the
 * row matches and nothing is modified, and an adapter that read
 * `modifiedCount` instead of `matchedCount` would answer false.
 */
async function withStoreTimeFixed(run: () => Promise<void>): Promise<void> {
  jest.useFakeTimers({
    now: STORE_TIME,
    doNotFake: [
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'requestIdleCallback',
      'cancelIdleCallback',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
    ],
  });
  try {
    await run();
  } finally {
    jest.useRealTimers();
  }
}

async function refusal(run: () => Promise<unknown>): Promise<unknown> {
  return run().then(
    () => {
      throw new Error('the broken store answered');
    },
    (error: unknown) => error,
  );
}

/**
 * #6405 Part 19a: what every `QuestProvisionalScoreReconciliationPort`
 * adapter keeps: one lease row under its key, taken only when free, and
 * written only by the run that holds it.
 */
export function describeQuestProvisionalScoreReconciliationPortContract(
  name: string,
  harness: () => QuestProvisionalScoreReconciliationContractHarness,
): void {
  describe(`QuestProvisionalScoreReconciliationPort contract (${name})`, () => {
    let h: QuestProvisionalScoreReconciliationContractHarness;

    /** The rows other than the re-pull's own that the test stored. */
    let siblings: Row[];

    beforeEach(async () => {
      h = harness();
      siblings = [];
      await h.reset();
    });

    /** Stores rows and remembers which belong to other leases. */
    async function storeRows(rows: Row[]): Promise<void> {
      siblings.push(
        ...rows.filter((row) => row.lease_key !== RECONCILIATION_LEASE_KEY),
      );
      await h.store(rows);
    }

    async function reset(): Promise<void> {
      siblings = [];
      await h.reset();
    }

    /**
     * The re-pull's lease rows, after asserting that every other lease the
     * test stored is still there as stored, and that no other row appeared.
     */
    async function storedLeases(): Promise<Row[]> {
      const rows = await h.stored();
      const others = rows.filter(
        (row) => row.lease_key !== RECONCILIATION_LEASE_KEY,
      );
      expect(others.map((row) => withoutTimes(row))).toEqual(
        siblings.map((row) => withoutTimes(row)),
      );
      return rows.filter((row) => row.lease_key === RECONCILIATION_LEASE_KEY);
    }

    async function storedLease(): Promise<Row | undefined> {
      const rows = await storedLeases();
      expect(rows.length).toBeLessThanOrEqual(1);
      return rows[0];
    }

    /**
     * Five rounds, each from a fresh row: the re-pull's lease held by run-a,
     * run out at `NOW` with a cycle open, next to the sibling lease. In each
     * round run-a's `write` (on its clock, a second behind) and run-b's take
     * at `NOW` are sent at once, and `check` gets both answers, the stored
     * lease without its times and the seed. Two reads at once first open a
     * second connection, so the two calls are not queued on one.
     */
    async function raceTheTake<T>(
      write: (port: QuestProvisionalScoreReconciliationPort) => Promise<T>,
      check: (round: {
        answer: T;
        taken: QuestProvisionalScoreReconciliationLease | null;
        row: Row | null | undefined;
        seed: Row;
      }) => void,
    ): Promise<void> {
      for (let round = 0; round < 5; round += 1) {
        await reset();
        const seed = lease({ expires_at: NOW });
        await storeRows([seed, OTHER_LEASE]);
        await Promise.all([h.stored(), h.stored()]);
        const port = h.port();

        const [answer, taken] = await Promise.all([
          write(port),
          port.takeLease('run-b', NOW, EXPIRES, CUTOFF),
        ]);

        check({
          answer,
          taken,
          row: withoutTimes(await storedLease()),
          seed,
        });
      }
    }

    /** The row run-b's take leaves on the seed. */
    function takenBy(seed: Row): Row {
      return { ...seed, owner_token: 'run-b', expires_at: EXPIRES };
    }

    describe('takeLease', () => {
      it('takeLease creates the lease for the token when there is none, and answers it', async () => {
        await storeRows([OTHER_LEASE]);

        const taken = await h.port().takeLease('run-b', NOW, EXPIRES, CUTOFF);

        expectPlainRow(taken);
        const row = await storedLease();
        expect(without(withoutTimes(row)!, '_id')).toEqual({
          lease_key: RECONCILIATION_LEASE_KEY,
          owner_token: 'run-b',
          expires_at: EXPIRES,
          backoff_attempts: 0,
        });
        expect(row!._id).toBeInstanceOf(Types.ObjectId);
        expect(row!.createdAt).toBeInstanceOf(Date);
        expect(withoutTimes(taken)).toEqual(withoutTimes(row));
        expect((await h.stored()).length).toBe(2);
      });

      it('takeLease takes a lease that ran out at the time, keeps its cycle fields and answers them', async () => {
        const seed = lease({ expires_at: NOW, backoff_until: NOW });
        await storeRows([seed, OTHER_LEASE]);

        const taken = await h.port().takeLease('run-b', NOW, EXPIRES, CUTOFF);

        const expected = { ...seed, owner_token: 'run-b', expires_at: EXPIRES };
        expectPlainRow(taken);
        expect(withoutTimes(taken)).toEqual(expected);
        expect(withoutTimes(await storedLease())).toEqual(expected);
      });

      it('takeLease takes a lease that stores no expiry, no backoff time and no last cycle', async () => {
        const seed = without(
          lease(),
          'expires_at',
          'backoff_until',
          'reconciliation_high_water_id',
          'reconciliation_cursor_id',
          'last_reconciliation_at',
        );
        await storeRows([seed]);

        const taken = await h.port().takeLease('run-b', NOW, EXPIRES, CUTOFF);

        expect(withoutTimes(taken)).toEqual({
          ...seed,
          owner_token: 'run-b',
          expires_at: EXPIRES,
        });
      });

      it('takeLease answers null and changes nothing while another run holds the lease', async () => {
        const seed = lease({ expires_at: plus(NOW, 1) });
        await storeRows([seed, OTHER_LEASE]);

        await expect(
          h.port().takeLease('run-b', NOW, EXPIRES, CUTOFF),
        ).resolves.toBeNull();

        expect(await storedLease()).toEqual(seed);
      });

      it('takeLease answers null while the lease backs off, and takes it once the backoff time is reached', async () => {
        const backingOff = lease({
          expires_at: plus(NOW, -60_000),
          backoff_until: plus(NOW, 1),
        });
        await storeRows([backingOff]);

        await expect(
          h.port().takeLease('run-b', NOW, EXPIRES, CUTOFF),
        ).resolves.toBeNull();
        expect(await storedLease()).toEqual(backingOff);

        await reset();
        await storeRows([{ ...backingOff, backoff_until: NOW }]);
        const taken = await h.port().takeLease('run-c', NOW, EXPIRES, CUTOFF);
        expect(taken).toMatchObject({ owner_token: 'run-c' });
      });

      it('takeLease answers null for a finished cycle until the cycle interval has passed', async () => {
        const finished = without(
          lease({
            expires_at: plus(NOW, -60_000),
            last_reconciliation_at: plus(CUTOFF, 1),
          }),
          'reconciliation_high_water_id',
          'reconciliation_cursor_id',
        );
        await storeRows([finished]);

        await expect(
          h.port().takeLease('run-b', NOW, EXPIRES, CUTOFF),
        ).resolves.toBeNull();
        expect(await storedLease()).toEqual(finished);

        await reset();
        await storeRows([{ ...finished, last_reconciliation_at: CUTOFF }]);
        const taken = await h.port().takeLease('run-c', NOW, EXPIRES, CUTOFF);
        expect(taken).toMatchObject({ owner_token: 'run-c' });
      });

      it('takeLease takes a lease with a cycle open whatever the time of its last cycle', async () => {
        await storeRows([
          lease({ expires_at: plus(NOW, -1), last_reconciliation_at: NOW }),
        ]);

        const taken = await h.port().takeLease('run-b', NOW, EXPIRES, CUTOFF);

        expect(taken).toMatchObject({
          owner_token: 'run-b',
          reconciliation_high_water_id: HIGH_WATER,
          last_reconciliation_at: NOW,
        });
      });

      it('takeLease eight times at once with no lease row lets exactly one run take it', async () => {
        await storeRows([OTHER_LEASE]);
        const tokens = Array.from({ length: 8 }, (_unused, i) => `run-${i}`);

        const settled = await Promise.allSettled(
          tokens.map((token) =>
            h.port().takeLease(token, NOW, EXPIRES, CUTOFF),
          ),
        );

        // A rejected take shows its reason (a raw duplicate key, say).
        expect(
          settled.map((result) =>
            result.status === 'fulfilled'
              ? 'fulfilled'
              : `rejected: ${String(result.reason)}`,
          ),
        ).toEqual(tokens.map(() => 'fulfilled'));
        const answers = settled.map((result) =>
          result.status === 'fulfilled' ? result.value : undefined,
        );
        const winners = answers.filter((answer) => answer !== null);
        expect(winners).toHaveLength(1);
        const row = await storedLease();
        expect(tokens).toContain(row!.owner_token);
        expect(winners[0]!.owner_token).toBe(row!.owner_token);
      });

      it('takeLease eight times at once on a lease that ran out lets exactly one run take it', async () => {
        const seed = lease({ expires_at: plus(NOW, -1) });
        await storeRows([seed]);
        const tokens = Array.from({ length: 8 }, (_unused, i) => `run-${i}`);

        const settled = await Promise.allSettled(
          tokens.map((token) =>
            h.port().takeLease(token, NOW, EXPIRES, CUTOFF),
          ),
        );

        expect(
          settled.map((result) =>
            result.status === 'fulfilled'
              ? 'fulfilled'
              : `rejected: ${String(result.reason)}`,
          ),
        ).toEqual(tokens.map(() => 'fulfilled'));
        const winners = settled
          .map((result) =>
            result.status === 'fulfilled' ? result.value : undefined,
          )
          .filter((answer) => answer !== null);
        expect(winners).toHaveLength(1);
        const row = await storedLease();
        expect(withoutTimes(row)).toEqual({
          ...seed,
          owner_token: winners[0]!.owner_token,
          expires_at: EXPIRES,
        });
      });

      it('takeLease sent twice by one run takes the lease once, and the second answers null', async () => {
        await storeRows([lease({ expires_at: plus(NOW, -1) })]);
        const port = h.port();

        const first = await port.takeLease('run-b', NOW, EXPIRES, CUTOFF);
        const once = withoutTimes(await storedLease());
        const second = await port.takeLease('run-b', NOW, EXPIRES, CUTOFF);

        expect(first).toMatchObject({ owner_token: 'run-b' });
        expect(second).toBeNull();
        expect(withoutTimes(await storedLease())).toEqual(once);
      });

      it('takeLease propagates a refused write', async () => {
        const error = await refusal(() =>
          h.brokenPort().takeLease('run-b', NOW, EXPIRES, CUTOFF),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('startCycle', () => {
      it('startCycle opens a cycle to the high-water id on the lease of the token, even one that ran out', async () => {
        const seed = lease({ expires_at: plus(NOW, -1) });
        await storeRows([seed, OTHER_LEASE]);

        await expect(
          h.port().startCycle('run-a', NEW_HIGH_WATER, EXPIRES),
        ).resolves.toBe(true);

        expect(withoutTimes(await storedLease())).toEqual({
          ...without(
            seed,
            'reconciliation_cursor_id',
            'backoff_until',
            'last_error_code',
          ),
          reconciliation_high_water_id: NEW_HIGH_WATER,
          expires_at: EXPIRES,
          backoff_attempts: 0,
        });
      });

      it('startCycle answers false and changes nothing on a lease another run holds, or with no lease', async () => {
        const seed = lease();
        await storeRows([seed, OTHER_LEASE]);

        await expect(
          h.port().startCycle('run-b', NEW_HIGH_WATER, EXPIRES),
        ).resolves.toBe(false);
        expect(await storedLease()).toEqual(seed);

        await reset();
        await expect(
          h.port().startCycle('run-a', NEW_HIGH_WATER, EXPIRES),
        ).resolves.toBe(false);
        expect(await h.stored()).toEqual([]);
      });

      it('startCycle sent twice, with the store time fixed, answers true both times and the second changes nothing', async () => {
        await storeRows([lease(), OTHER_LEASE]);
        const port = h.port();

        await withStoreTimeFixed(async () => {
          await expect(
            port.startCycle('run-a', NEW_HIGH_WATER, EXPIRES),
          ).resolves.toBe(true);
          const once = await storedLease();
          expect(once).toMatchObject({
            reconciliation_high_water_id: NEW_HIGH_WATER,
            expires_at: EXPIRES,
            updatedAt: STORE_TIME,
          });

          await expect(
            port.startCycle('run-a', NEW_HIGH_WATER, EXPIRES),
          ).resolves.toBe(true);

          expect(await storedLease()).toEqual(once);
        });
      });

      it('startCycle propagates a refused write', async () => {
        const error = await refusal(() =>
          h.brokenPort().startCycle('run-a', NEW_HIGH_WATER, EXPIRES),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('renewLease', () => {
      it('renewLease moves only the expiry of the lease of the token while it runs', async () => {
        const seed = lease({ expires_at: plus(NOW, 1) });
        await storeRows([seed, OTHER_LEASE]);

        await expect(h.port().renewLease('run-a', NOW, EXPIRES)).resolves.toBe(
          true,
        );

        expect(withoutTimes(await storedLease())).toEqual({
          ...seed,
          expires_at: EXPIRES,
        });
      });

      it('renewLease answers false and changes nothing once the lease has run out', async () => {
        for (const expiresAt of [NOW, plus(NOW, -1)]) {
          await reset();
          const seed = lease({ expires_at: expiresAt });
          await storeRows([seed]);

          await expect(
            h.port().renewLease('run-a', NOW, EXPIRES),
          ).resolves.toBe(false);
          expect(await storedLease()).toEqual(seed);
        }
      });

      it('renewLease answers false and changes nothing on a lease another run holds', async () => {
        const seed = lease({ expires_at: plus(NOW, 60_000) });
        await storeRows([seed, OTHER_LEASE]);

        await expect(h.port().renewLease('run-b', NOW, EXPIRES)).resolves.toBe(
          false,
        );
        expect(await storedLease()).toEqual(seed);
      });

      it('renewLease answers false and leaves another lease alone when there is no row of the re-pull, even one held by the same token and still running', async () => {
        // Only the lease key keeps this renewal off the gap scan's lease: its
        // token is the caller's and it has not run out.
        const running = { ...OTHER_LEASE, expires_at: plus(NOW, 60_000) };
        await storeRows([running]);

        await expect(h.port().renewLease('run-a', NOW, EXPIRES)).resolves.toBe(
          false,
        );

        expect(await h.stored()).toEqual([running]);
      });

      it('renewLease sent twice, with the store time fixed, answers true both times and the second changes nothing', async () => {
        await storeRows([lease({ expires_at: plus(NOW, 1) }), OTHER_LEASE]);
        const port = h.port();

        await withStoreTimeFixed(async () => {
          await expect(port.renewLease('run-a', NOW, EXPIRES)).resolves.toBe(
            true,
          );
          const once = await storedLease();
          expect(once).toMatchObject({
            expires_at: EXPIRES,
            updatedAt: STORE_TIME,
          });

          await expect(port.renewLease('run-a', NOW, EXPIRES)).resolves.toBe(
            true,
          );

          expect(await storedLease()).toEqual(once);
        });
      });

      it('renewLease propagates a refused write', async () => {
        const error = await refusal(() =>
          h.brokenPort().renewLease('run-a', NOW, EXPIRES),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('checkpoint', () => {
      it('checkpoint saves the cursor on the lease of the token, keeps its high-water id and clears its backoff', async () => {
        const seed = lease({ expires_at: plus(NOW, -1) });
        await storeRows([seed, OTHER_LEASE]);

        await expect(
          h.port().checkpoint('run-a', NEW_CURSOR, EXPIRES),
        ).resolves.toBe(true);

        expect(withoutTimes(await storedLease())).toEqual({
          ...without(seed, 'backoff_until', 'last_error_code'),
          reconciliation_cursor_id: NEW_CURSOR,
          expires_at: EXPIRES,
          backoff_attempts: 0,
        });
      });

      it('checkpoint answers false and changes nothing on a lease another run holds', async () => {
        const seed = lease();
        await storeRows([seed, OTHER_LEASE]);

        await expect(
          h.port().checkpoint('run-b', NEW_CURSOR, EXPIRES),
        ).resolves.toBe(false);
        expect(await storedLease()).toEqual(seed);
      });

      it('checkpoint sent twice, with the store time fixed, answers true both times and the second changes nothing', async () => {
        await storeRows([lease(), OTHER_LEASE]);
        const port = h.port();

        await withStoreTimeFixed(async () => {
          await expect(
            port.checkpoint('run-a', NEW_CURSOR, EXPIRES),
          ).resolves.toBe(true);
          const once = await storedLease();
          expect(once).toMatchObject({
            reconciliation_cursor_id: NEW_CURSOR,
            updatedAt: STORE_TIME,
          });

          await expect(
            port.checkpoint('run-a', NEW_CURSOR, EXPIRES),
          ).resolves.toBe(true);

          expect(await storedLease()).toEqual(once);
        });
      });

      it('checkpoint propagates a refused write', async () => {
        const error = await refusal(() =>
          h.brokenPort().checkpoint('run-a', NEW_CURSOR, EXPIRES),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('completeCycle', () => {
      it('completeCycle closes the cycle at the time and gives the lease back', async () => {
        const seed = lease();
        await storeRows([seed, OTHER_LEASE]);

        await h.port().completeCycle('run-a', NOW);

        expect(withoutTimes(await storedLease())).toEqual({
          ...without(
            seed,
            'reconciliation_cursor_id',
            'reconciliation_high_water_id',
            'backoff_until',
            'last_error_code',
          ),
          last_reconciliation_at: NOW,
          expires_at: NOW,
          backoff_attempts: 0,
        });
      });

      it('completeCycle changes nothing on a lease another run holds', async () => {
        const seed = lease();
        await storeRows([seed, OTHER_LEASE]);

        await h.port().completeCycle('run-b', NOW);

        expect(await storedLease()).toEqual(seed);
      });

      it('completeCycle sent twice leaves the lease as one left it', async () => {
        await storeRows([lease()]);
        const port = h.port();
        await port.completeCycle('run-a', NOW);
        const once = withoutTimes(await storedLease());

        await port.completeCycle('run-a', NOW);

        expect(withoutTimes(await storedLease())).toEqual(once);
      });

      it('completeCycle propagates a refused write', async () => {
        const error = await refusal(() =>
          h.brokenPort().completeCycle('run-a', NOW),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('releaseLease', () => {
      it('releaseLease gives the lease back at the time and keeps the cycle open', async () => {
        const seed = lease();
        await storeRows([seed, OTHER_LEASE]);

        await h.port().releaseLease('run-a', NOW);

        expect(withoutTimes(await storedLease())).toEqual({
          ...seed,
          expires_at: NOW,
        });
      });

      it('releaseLease changes nothing on a lease another run holds', async () => {
        const seed = lease();
        await storeRows([seed, OTHER_LEASE]);

        await h.port().releaseLease('run-b', NOW);

        expect(await storedLease()).toEqual(seed);
      });

      it('releaseLease sent twice leaves the lease as one left it', async () => {
        const seed = lease();
        await storeRows([seed, OTHER_LEASE]);
        const port = h.port();
        await port.releaseLease('run-a', NOW);
        const once = withoutTimes(await storedLease());
        expect(once).toEqual({ ...seed, expires_at: NOW });

        await port.releaseLease('run-a', NOW);

        expect(withoutTimes(await storedLease())).toEqual(once);
      });

      it('releaseLease propagates a refused write', async () => {
        const error = await refusal(() =>
          h.brokenPort().releaseLease('run-a', NOW),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('markGraceClosedIncomplete', () => {
      it('markGraceClosedIncomplete gives the lease back with grace_closed_incomplete and keeps the cycle where it stopped', async () => {
        const seed = lease();
        await storeRows([seed, OTHER_LEASE]);

        await h.port().markGraceClosedIncomplete('run-a', NOW);

        expect(withoutTimes(await storedLease())).toEqual({
          ...seed,
          expires_at: NOW,
          last_error_code: 'grace_closed_incomplete',
        });
      });

      it('markGraceClosedIncomplete changes nothing on a lease another run holds', async () => {
        const seed = lease();
        await storeRows([seed, OTHER_LEASE]);

        await h.port().markGraceClosedIncomplete('run-b', NOW);

        expect(await storedLease()).toEqual(seed);
      });

      it('markGraceClosedIncomplete sent twice leaves the lease as one left it', async () => {
        const seed = lease();
        await storeRows([seed, OTHER_LEASE]);
        const port = h.port();
        await port.markGraceClosedIncomplete('run-a', NOW);
        const once = withoutTimes(await storedLease());
        expect(once).toEqual({
          ...seed,
          expires_at: NOW,
          last_error_code: 'grace_closed_incomplete',
        });

        await port.markGraceClosedIncomplete('run-a', NOW);

        expect(withoutTimes(await storedLease())).toEqual(once);
      });

      it('markGraceClosedIncomplete propagates a refused write', async () => {
        const error = await refusal(() =>
          h.brokenPort().markGraceClosedIncomplete('run-a', NOW),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('a lease another run took over', () => {
      it('after another run takes the lease that ran out, the first run renews, starts, checkpoints, completes, releases and marks nothing', async () => {
        await storeRows([lease({ expires_at: NOW }), OTHER_LEASE]);
        const port = h.port();
        await expect(
          port.takeLease('run-b', NOW, EXPIRES, CUTOFF),
        ).resolves.toMatchObject({ owner_token: 'run-b' });
        const taken = withoutTimes(await storedLease());

        const answers = [
          await port.renewLease('run-a', plus(NOW, -1_000), EXPIRES),
          await port.startCycle('run-a', NEW_HIGH_WATER, EXPIRES),
          await port.checkpoint('run-a', NEW_CURSOR, EXPIRES),
        ];
        await port.completeCycle('run-a', NOW);
        await port.releaseLease('run-a', NOW);
        await port.markGraceClosedIncomplete('run-a', NOW);

        expect(answers).toEqual([false, false, false]);
        expect(withoutTimes(await storedLease())).toEqual(taken);
      });

      it('a renewal by the holder and a take by another run at once leave the lease with exactly one of them', async () => {
        // The holder's clock is a second behind: to it the lease still runs,
        // while to the other run it ran out. Five rounds, each from the start.
        for (let round = 0; round < 5; round += 1) {
          await reset();
          const seed = lease({ expires_at: NOW });
          await storeRows([seed]);
          const port = h.port();
          const renewedUntil = plus(EXPIRES, 1_000);

          const [renewed, taken] = await Promise.all([
            port.renewLease('run-a', plus(NOW, -1_000), renewedUntil),
            port.takeLease('run-b', NOW, EXPIRES, CUTOFF),
          ]);

          expect([renewed, taken !== null].filter(Boolean)).toHaveLength(1);
          expect(withoutTimes(await storedLease())).toEqual(
            renewed
              ? { ...seed, expires_at: renewedUntil }
              : { ...seed, owner_token: 'run-b', expires_at: EXPIRES },
          );
        }
      });

      // Each write below is one compare-and-set on the holder's row, so a
      // race with the take ends in one of the two serial orders. A write
      // that reads the row and then writes it by `_id` lets the take land in
      // between, and then writes run-a's fields onto run-b's lease.

      it('a cycle start by the holder and a take by another run at once leave the lease with exactly one of them', async () => {
        await raceTheTake(
          (port) => port.startCycle('run-a', NEW_HIGH_WATER, HOLDER_EXPIRES),
          ({ answer: started, taken, row, seed }) => {
            // Started first, the lease runs past `NOW` and the take misses.
            expect([started, taken !== null].filter(Boolean)).toHaveLength(1);
            expect(row).toEqual(
              started
                ? {
                    ...without(
                      seed,
                      'reconciliation_cursor_id',
                      'backoff_until',
                      'last_error_code',
                    ),
                    reconciliation_high_water_id: NEW_HIGH_WATER,
                    expires_at: HOLDER_EXPIRES,
                    backoff_attempts: 0,
                  }
                : takenBy(seed),
            );
            expect(withoutTimes(taken)).toEqual(started ? null : row);
          },
        );
      });

      it('a checkpoint by the holder and a take by another run at once leave the lease with exactly one of them', async () => {
        await raceTheTake(
          (port) => port.checkpoint('run-a', NEW_CURSOR, HOLDER_EXPIRES),
          ({ answer: saved, taken, row, seed }) => {
            // Saved first, the lease runs past `NOW` and the take misses.
            expect([saved, taken !== null].filter(Boolean)).toHaveLength(1);
            expect(row).toEqual(
              saved
                ? {
                    ...without(seed, 'backoff_until', 'last_error_code'),
                    reconciliation_cursor_id: NEW_CURSOR,
                    expires_at: HOLDER_EXPIRES,
                    backoff_attempts: 0,
                  }
                : takenBy(seed),
            );
            expect(withoutTimes(taken)).toEqual(saved ? null : row);
          },
        );
      });

      it('a cycle completion by the holder and a take by another run at once leave the lease with exactly one of them', async () => {
        await raceTheTake(
          (port) => port.completeCycle('run-a', HOLDER_NOW),
          ({ taken, row, seed }) => {
            // Completed first, the cycle closed after CUTOFF and the take
            // misses; taken first, the completion meets run-b's token.
            expect(row).toEqual(
              taken === null
                ? {
                    ...without(
                      seed,
                      'reconciliation_cursor_id',
                      'reconciliation_high_water_id',
                      'backoff_until',
                      'last_error_code',
                    ),
                    last_reconciliation_at: HOLDER_NOW,
                    expires_at: HOLDER_NOW,
                    backoff_attempts: 0,
                  }
                : takenBy(seed),
            );
            expect(withoutTimes(taken)).toEqual(taken === null ? null : row);
          },
        );
      });

      it('a give-back by the holder and a take by another run at once leave the lease with the take in either order', async () => {
        await raceTheTake(
          (port) => port.releaseLease('run-a', HOLDER_NOW),
          ({ taken, row, seed }) => {
            // Given back first, the take still finds the lease run out; taken
            // first, the give-back meets run-b's token. Never run-a's expiry.
            expect(row).toEqual(takenBy(seed));
            expect(withoutTimes(taken)).toEqual(row);
          },
        );
      });

      it('a grace close by the holder and a take by another run at once leave the lease with the take in either order, and never with the holder expiry', async () => {
        await raceTheTake(
          (port) => port.markGraceClosedIncomplete('run-a', HOLDER_NOW),
          ({ taken, row, seed }) => {
            // Marked first, the take keeps the error code it finds; taken
            // first, the mark meets run-b's token.
            expect([
              takenBy(seed),
              { ...takenBy(seed), last_error_code: 'grace_closed_incomplete' },
            ]).toContainEqual(row);
            expect(row).toMatchObject({ expires_at: EXPIRES });
            expect(withoutTimes(taken)).toEqual(row);
          },
        );
      });
    });
  });
}
