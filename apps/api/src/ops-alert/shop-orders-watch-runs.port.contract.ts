import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  ShopOrdersWatchRunWrite,
  ShopOrdersWatchRunsPort,
} from './shop-orders-watch-runs.port';

/**
 * The contract every `ShopOrdersWatchRunsPort` adapter keeps (#6401 Part 5).
 * The MongoDB adapter runs it now; a Postgres adapter runs the same suite.
 *
 * The list cap (30) and the read limit (3000 ms) are literals here. The
 * contract does not import them from the adapter, so a shared constant cannot
 * hide a drift. A store failure rejects with an error whose message is not
 * the unfinished-port sentinel. Data is synthetic.
 */
const UNBUILT_PORT_SENTINEL = 'shop orders watch runs port is not built';

/** The read limit the adapter asks for. Kept here, not imported. */
const READ_LIMIT_MS = 3000;
const MARGIN_MS = 150;
/** A limit applied this many times too large must still fail the test. */
const TOO_LARGE_FACTOR = 3;
/** The list returns this many days. The suite seeds one more. */
const LIST_LIMIT = 30;

export interface ShopOrdersWatchRunsContractHarness {
  port(): ShopOrdersWatchRunsPort;
  reset(): Promise<void>;
  /** Every run, read outside the port, without `__v`. */
  stored(): Promise<Array<Record<string, unknown>>>;
  store(row: Record<string, unknown>): Promise<void>;
  brokenPort(): ShopOrdersWatchRunsPort;
  /**
   * A port over a store whose rows each cost `msPerRow` to read, so a read
   * with no time limit takes at least `slowReadMs`.
   */
  slowPort(): ShopOrdersWatchRunsPort;
  msPerRow: number;
  slowReadMs: number;
  /** Extra time a far-away store may spend on the round trip. Local is 0. */
  roundTripAllowanceMs?: number;
  /** True for the error the database raises when a read passes its limit. */
  isTimeLimitError(error: unknown): boolean;
}

const RAN_AT = new Date('2026-10-28T17:30:00.000Z');
const DAY = '2026-10-29';
const OTHER_DAY = '2026-10-28';
const OLD_DAY = '2026-01-01';
const CUTOFF = '2026-07-31';

const SHOP = {
  source: 'involve',
  offer_id: 1001,
  shop: 'Shopee',
  verdict: 'flagged' as const,
  baseline_taps: 2000,
  baseline_orders: 1660,
  recent_taps: 1000,
  recent_orders: 630,
  expected: 830,
  drop: 0.24,
  z: 5.67,
};

const WRITE: ShopOrdersWatchRunWrite = {
  _id: DAY,
  ran_at: RAN_AT,
  mode: 'dry-run',
  status: 'dry_run',
  baseline_start: new Date('2026-10-05T17:00:00.000Z'),
  recent_start: new Date('2026-10-19T17:00:00.000Z'),
  recent_end: new Date('2026-10-26T17:00:00.000Z'),
  programmes: 1,
  judged: 1,
  flagged: 1,
  near_misses: 0,
  shops: [SHOP],
  shops_left_out: 0,
};

/**
 * The time a limited read must finish inside: the limit, two rows, the
 * margin and the harness allowance. The allowance must never let a limit
 * three times too large pass.
 */
function limitReadBound(msPerRow: number, allowanceMs = 0): number {
  const bound = READ_LIMIT_MS + 2 * msPerRow + MARGIN_MS + allowanceMs;
  if (bound >= TOO_LARGE_FACTOR * READ_LIMIT_MS) {
    throw new Error(
      `the server is too far away to test the limit: a round trip allowance of ${allowanceMs} ms makes the bound ${bound} ms, which is not below ${TOO_LARGE_FACTOR * READ_LIMIT_MS} ms`,
    );
  }
  return bound;
}

function dayRow(id: string, note: string): Record<string, unknown> {
  return {
    _id: id,
    ran_at: RAN_AT,
    mode: 'dry-run',
    status: 'failed',
    note,
    shops: [{ shop: note }],
  };
}

async function expectStoreFailure(run: () => Promise<unknown>): Promise<void> {
  const pending = run();
  await expect(pending).rejects.toBeInstanceOf(Error);
  await pending.catch((caught: unknown) => {
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(TypeError);
    expect((caught as Error).message).not.toContain(UNBUILT_PORT_SENTINEL);
  });
}

async function expectTimeLimit(
  h: ShopOrdersWatchRunsContractHarness,
  run: (port: ShopOrdersWatchRunsPort) => Promise<unknown>,
): Promise<void> {
  const bound = limitReadBound(h.msPerRow, h.roundTripAllowanceMs);
  expect(h.slowReadMs).toBeGreaterThan(bound);
  const port = h.slowPort();
  const started = Date.now();
  const error = await run(port).then(
    () => undefined,
    (caught: unknown) => caught,
  );
  const elapsed = Date.now() - started;
  expect(error).toBeDefined();
  expect(h.isTimeLimitError(error)).toBe(true);
  expect(elapsed).toBeLessThan(bound);
}

export function describeShopOrdersWatchRunsPortContract(
  name: string,
  harness: () => ShopOrdersWatchRunsContractHarness,
): void {
  describe(`ShopOrdersWatchRunsPort contract: ${name}`, () => {
    let h: ShopOrdersWatchRunsContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it("saving replaces the day's run", async () => {
      const other = dayRow(OTHER_DAY, 'other-day');
      const older = dayRow(OLD_DAY, 'older-day');
      await h.store(dayRow(DAY, 'wiped'));
      await h.store(other);
      await h.store(older);
      await expect(h.port().replaceDay(WRITE)).resolves.toBeUndefined();
      const rows = await h.stored();
      expect(rows).toHaveLength(3);
      expect(rows.find((row) => row._id === DAY)).toEqual(WRITE);
      expect(rows.find((row) => row._id === OTHER_DAY)).toEqual(other);
      expect(rows.find((row) => row._id === OLD_DAY)).toEqual(older);
    });

    it('replaceDay inserts a day that is not stored and leaves another day untouched', async () => {
      const other = dayRow(OTHER_DAY, 'stays');
      await h.store(other);
      await h.port().replaceDay(WRITE);
      const rows = await h.stored();
      expect(rows.find((row) => row._id === DAY)).toEqual(WRITE);
      expect(rows.find((row) => row._id === OTHER_DAY)).toEqual(other);
    });

    it('saving prunes old runs', async () => {
      const before = dayRow('2026-07-30', 'before-cutoff');
      const cutoff = dayRow(CUTOFF, 'on-cutoff');
      const after = dayRow('2026-08-01', 'after-cutoff');
      await h.store(before);
      await h.store(cutoff);
      await h.store(after);
      await expect(h.port().deleteOlderThan(CUTOFF)).resolves.toBeUndefined();
      const rows = await h.stored();
      expect(rows.map((row) => row._id).sort()).toEqual([CUTOFF, '2026-08-01']);
      expect(rows.find((row) => row._id === CUTOFF)).toEqual(cutoff);
      expect(rows.find((row) => row._id === '2026-08-01')).toEqual(after);
    });

    it('the list keeps its descending _id order and its limit', async () => {
      const days = Array.from({ length: LIST_LIMIT + 1 }, (_, index) => {
        const day = new Date(Date.UTC(2026, 0, 1 + index))
          .toISOString()
          .slice(0, 10);
        return day;
      });
      for (const day of days) {
        await h.store({
          _id: day,
          ran_at: RAN_AT,
          shops: [{ shop: day }],
        });
      }
      const listed = await h.port().listNewest();
      expectPlainRow(listed);
      expect(listed).toHaveLength(LIST_LIMIT);
      expect(listed[0]?._id).toBe('2026-01-31');
      expect(listed[LIST_LIMIT - 1]?._id).toBe('2026-01-02');
      expect(listed.map((row) => row._id)).not.toContain('2026-01-01');
      for (const row of listed) expect(row).not.toHaveProperty('shops');
      const oldest = await h.port().findDay('2026-01-01');
      expectPlainRow(oldest);
      expect(oldest).toEqual(
        expect.objectContaining({
          _id: '2026-01-01',
          shops: [{ shop: '2026-01-01' }],
        }),
      );
    });

    it('the list stops at maxTimeMS', async () => {
      await expectTimeLimit(h, (port) => port.listNewest());
    });

    it('findDay stops at maxTimeMS', async () => {
      await expectTimeLimit(h, (port) => port.findDay('2099-01-01'));
    });

    it('replaceDay throws when the database fails', async () => {
      await expectStoreFailure(() => h.brokenPort().replaceDay(WRITE));
    });

    it('deleteOlderThan throws when the database fails', async () => {
      await expectStoreFailure(() => h.brokenPort().deleteOlderThan(CUTOFF));
    });

    it('listNewest throws when the database fails and does not answer an empty list', async () => {
      await expectStoreFailure(() => h.brokenPort().listNewest());
    });

    it('findDay throws when the database fails and does not answer null', async () => {
      await expectStoreFailure(() => h.brokenPort().findDay(DAY));
    });
  });
}
