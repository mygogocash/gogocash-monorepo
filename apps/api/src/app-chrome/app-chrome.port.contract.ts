import type { AppChromeFeatureBadge } from '@gogocash/contracts';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import type { AppChromeCell, AppChromePort } from './app-chrome.port';

/**
 * The contract every `AppChromePort` adapter keeps (#6395 Part 3). The
 * MongoDB adapter runs it now; the Postgres adapter runs the same suite, so
 * the two cannot drift.
 */
export interface AppChromeContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): AppChromePort;
  /** Empties the store. */
  reset(): Promise<void>;
  /**
   * Every stored row, read outside the port, without store-only fields (for
   * MongoDB, `_id` and `__v`).
   */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): AppChromePort;
  /**
   * A port over a store that holds some cells, each of which costs the
   * database `msPerRow` to read, so a read that has no time limit takes at
   * least `slowReadMs`.
   */
  slowPort(): AppChromePort;
  msPerRow: number;
  slowReadMs: number;
  /**
   * Time the limit test allows for the network round trips of a limited read,
   * on top of the limit itself. Measured by a store that is not on this
   * machine; leave it out (0) for a store that is.
   */
  roundTripAllowanceMs?: number;
  /** True for the error the database raises when a read passes its limit. */
  isTimeLimitError(error: unknown): boolean;
}

const T0 = new Date('2026-11-01T01:02:03.004Z');
const T1 = new Date('2026-11-02T05:06:07.008Z');

/**
 * The time limit the bounded read asks for, and what is allowed on top of it
 * for the round trip. The database checks the limit between rows, so it stops
 * within one row of the limit; the test allows two.
 */
export const LIMIT_MS = 300;
const MARGIN_MS = 150;
/** A limit applied this many times too large must still fail the test. */
const TOO_LARGE_FACTOR = 3;

/**
 * The time the bounded read must finish inside: the limit, two rows, the
 * margin and the harness's round trip allowance. The allowance must never let
 * a read with a limit three times too large pass (that read takes at least
 * `TOO_LARGE_FACTOR * LIMIT_MS`), so a bound at or above that throws: the
 * store is too far away to test the limit, and the test fails.
 */
export function limitReadBound(msPerRow: number, allowanceMs = 0): number {
  const bound = LIMIT_MS + 2 * msPerRow + MARGIN_MS + allowanceMs;
  if (bound >= TOO_LARGE_FACTOR * LIMIT_MS) {
    throw new Error(
      `the server is too far away to test the limit: a round trip allowance of ${allowanceMs} ms makes the bound ${bound} ms, which is not below ${TOO_LARGE_FACTOR * LIMIT_MS} ms, the time a limit ${TOO_LARGE_FACTOR} times too large would take`,
    );
  }
  return bound;
}

function cell(overrides: Partial<AppChromeCell> = {}): AppChromeCell {
  return {
    market: 'TH',
    slot: 'bottom_nav_4',
    destination: 'quest',
    updated_at: T0,
    updated_by: 'admin-1',
    ...overrides,
  };
}

function badged(
  badge: AppChromeFeatureBadge,
  overrides: Partial<AppChromeCell> = {},
): AppChromeCell & { badge: AppChromeFeatureBadge } {
  return { ...cell(overrides), badge };
}

export function describeAppChromePortContract(
  name: string,
  harness: () => AppChromeContractHarness,
): void {
  describe(`AppChromePort contract: ${name}`, () => {
    let h: AppChromeContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('lists nothing from an empty store', async () => {
      const rows = await h.port().listCells();
      expectPlainRow(rows);
      expect(rows).toEqual([]);
    });

    it('lists every cell in the order it was first written; a later update does not move it', async () => {
      const port = h.port();
      await port.upsertCell(badged('none'));
      await port.upsertCell(
        badged('beta', {
          market: 'VN',
          slot: 'feature.spend',
          destination: 'live',
        }),
      );
      await port.insertCellIfAbsent(
        cell({
          market: 'PH',
          destination: 'favorites',
          updated_by: 'seed:app-chrome',
        }),
      );
      await port.upsertCell(
        badged('none', { destination: 'favorites', updated_at: T1 }),
      );
      const rows = await port.listCells();
      expectPlainRow(rows);
      expect(
        rows.map((row) => `${String(row.market)}.${String(row.slot)}`),
      ).toEqual(['TH.bottom_nav_4', 'VN.feature.spend', 'PH.bottom_nav_4']);
      expect(rows[0]).toEqual(
        expect.objectContaining(
          badged('none', { destination: 'favorites', updated_at: T1 }),
        ),
      );
      expect(rows[0].updated_at).toBeInstanceOf(Date);
    });

    it('seeds an absent cell with exactly its fields and no badge', async () => {
      const seed = cell({
        market: 'VN',
        destination: 'favorites',
        updated_by: 'seed:app-chrome',
      });
      await h.port().insertCellIfAbsent(seed);
      const stored = await h.stored();
      expect(stored).toEqual([seed]);
      expect(Object.keys(stored[0])).not.toContain('badge');
    });

    it('seeds the absent slot of a market that already has a cell in another slot', async () => {
      const port = h.port();
      const chosen = badged('none', { market: 'VN', destination: 'quest' });
      await port.upsertCell(chosen);
      const seed = cell({
        market: 'VN',
        slot: 'feature.quest',
        destination: 'hidden',
        updated_at: T1,
        updated_by: 'seed:app-chrome',
      });
      await port.insertCellIfAbsent(seed);
      const stored = await h.stored();
      expect(stored).toHaveLength(2);
      expect(stored).toEqual(expect.arrayContaining([chosen, seed]));
    });

    it('leaves a stored cell as it is when the seed runs again, its time and author included', async () => {
      const port = h.port();
      const chosen = badged('none', { market: 'PH', destination: 'quest' });
      await port.upsertCell(chosen);
      await port.insertCellIfAbsent(
        cell({
          market: 'PH',
          destination: 'favorites',
          updated_at: T1,
          updated_by: 'seed:app-chrome',
        }),
      );
      expect(await h.stored()).toEqual([chosen]);
    });

    it('two seeds racing on an empty store leave one row', async () => {
      const port = h.port();
      const seed = cell({ market: 'VN', destination: 'favorites' });
      await Promise.all([
        port.insertCellIfAbsent(seed),
        port.insertCellIfAbsent({ ...seed, updated_at: T1 }),
      ]);
      expect(await h.stored()).toHaveLength(1);
    });

    it('an admin change sets every field of a stored cell, and adds an absent one', async () => {
      const port = h.port();
      await port.upsertCell(
        badged('beta', { slot: 'feature.spend', destination: 'live' }),
      );
      const changed = badged('none', {
        slot: 'feature.spend',
        destination: 'hidden',
        updated_at: T1,
        updated_by: 'admin-2',
      });
      await port.upsertCell(changed);
      const other = badged('none', {
        slot: 'mobile.density',
        destination: '5',
      });
      await port.upsertCell(other);
      const stored = await h.stored();
      expect(stored).toHaveLength(2);
      expect(stored).toEqual(expect.arrayContaining([changed, other]));
    });

    // Contract item from the Part 2 review: AppChromeService.readPublicChrome
    // reads with a limit for the product-access gate (#4921). No recorded
    // route reaches it, so this test is the only proof the limit survives.
    it('readPublicChrome limit: a read with maxTimeMS stops at that limit and throws, never waits or falls back', async () => {
      const bound = limitReadBound(h.msPerRow, h.roundTripAllowanceMs);
      // Only the limit can end the read inside the bound: the whole read is
      // slower than it.
      expect(h.slowReadMs).toBeGreaterThan(bound);
      const port = h.slowPort();
      const started = Date.now();
      const error = await port.listCells({ maxTimeMS: LIMIT_MS }).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      const elapsed = Date.now() - started;
      expect(error).toBeDefined();
      expect(h.isTimeLimitError(error)).toBe(true);
      // A limit applied larger than asked (three times, say) runs past this.
      // With a round trip allowance, a limit applied twice too large is no
      // longer always caught on a slow link, because the bound can then sit at
      // or above the time such a read takes. Three times too large is still
      // caught: `limitReadBound` throws before the bound can reach that time.
      expect(elapsed).toBeLessThan(bound);
    });

    it('a read without maxTimeMS is not bounded: the same slow read answers', async () => {
      const rows = await h.slowPort().listCells();
      expectPlainRow(rows);
      expect(rows.length).toBeGreaterThan(0);
    });

    it('throws from every method when the database fails, never an empty answer', async () => {
      const port = h.brokenPort();
      await expect(port.listCells()).rejects.toThrow();
      await expect(port.listCells({ maxTimeMS: 5_000 })).rejects.toThrow();
      await expect(port.insertCellIfAbsent(cell())).rejects.toThrow();
      await expect(port.upsertCell(badged('none'))).rejects.toThrow();
    });
  });
}
