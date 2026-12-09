import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionPort } from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  AuthProviderAvailabilityPort,
  AvailabilityCell,
} from './auth-provider-availability.port';

/**
 * The contract every `AuthProviderAvailabilityPort` adapter keeps (#6396
 * Part 5). The MongoDB adapter runs it now; a Postgres adapter runs the
 * same suite.
 *
 * Cells of one `writeCells` share a transaction. A throw after the write,
 * or a store refusal, leaves none of that call's rows. `addLegacyCellFence`
 * adds the pre-migration unique fence on (platform, provider). A market
 * cell for a pair that already has a base row is then a duplicate:
 * `writeCells` throws `DuplicateKeyError`, and a callback that swallows it
 * still ends the run after one attempt with nothing committed.
 */
export interface AuthProviderAvailabilityContractHarness {
  port(): AuthProviderAvailabilityPort;
  transactions(): TransactionPort;
  reset(): Promise<void>;
  /** Every cell, read outside the port, without `_id` or `__v`. */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** Inserts a row exactly as given, outside the port. */
  storeRaw(row: Record<string, unknown>): Promise<void>;
  /**
   * The pre-migration unique fence on (platform, provider). A market cell
   * for a pair that already has a base row is then a duplicate.
   */
  addLegacyCellFence(): Promise<void>;
  brokenPort(): AuthProviderAvailabilityPort;
  /**
   * True on PostgreSQL, where `auth_provider_availability.market` is a nullable
   * text column so an omitted base market and a SQL `NULL` market read identically
   * in `stored()`.
   */
  readonly nullableBaseMarket?: boolean;
}

const ACTOR = 'admin-1';

const lineOff: AvailabilityCell = {
  platform: 'web',
  provider: 'line',
  enabled: false,
};
const googleOn: AvailabilityCell = {
  platform: 'web',
  provider: 'google',
  enabled: true,
};
const googleOff: AvailabilityCell = {
  platform: 'web',
  provider: 'google',
  enabled: false,
};

function cellOf(row: Record<string, unknown>) {
  return {
    platform: row.platform,
    provider: row.provider,
    market: row.market,
    enabled: row.enabled,
    updated_by: row.updated_by,
  };
}

export function describeAuthProviderAvailabilityPortContract(
  name: string,
  harness: () => AuthProviderAvailabilityContractHarness,
): void {
  describe(`AuthProviderAvailabilityPort contract: ${name}`, () => {
    let h: AuthProviderAvailabilityContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('reads an empty collection as no rows', async () => {
      await expect(h.port().readRows()).resolves.toEqual([]);
    });

    it('returns a stored row as a plain row, including a key this build does not know', async () => {
      await h.storeRaw({
        platform: 'desktop',
        provider: 'google',
        enabled: false,
        updated_at: new Date('2026-11-15T05:00:00.000Z'),
        updated_by: 'hand',
      });
      const rows = await h.port().readRows();
      expect(rows).toHaveLength(1);
      expectPlainRow(rows[0]);
      expect(rows[0]).toEqual(
        expect.objectContaining({
          platform: 'desktop',
          provider: 'google',
          enabled: false,
          updated_by: 'hand',
        }),
      );
      expect(rows[0].market).toBeUndefined();
    });

    it('upserts a base cell with no market field, then updates that same cell', async () => {
      const port = h.port();
      await h
        .transactions()
        .run((tx) => port.writeCells([googleOn], undefined, ACTOR, tx));
      let rows = await h.stored();
      expect(rows).toHaveLength(1);
      expect(cellOf(rows[0])).toEqual({
        platform: 'web',
        provider: 'google',
        market: null,
        enabled: true,
        updated_by: ACTOR,
      });
      expect(rows[0].updated_at).toBeInstanceOf(Date);

      await h
        .transactions()
        .run((tx) =>
          port.writeCells(
            [{ ...googleOn, enabled: false }],
            undefined,
            'admin-2',
            tx,
          ),
        );
      rows = await h.stored();
      expect(rows).toHaveLength(1);
      expect(cellOf(rows[0])).toEqual({
        platform: 'web',
        provider: 'google',
        market: null,
        enabled: false,
        updated_by: 'admin-2',
      });
    });

    it('writes a market cell and a base cell in one call, with one timestamp', async () => {
      await h
        .transactions()
        .run((tx) => h.port().writeCells([lineOff], 'VN', ACTOR, tx));
      await h
        .transactions()
        .run((tx) =>
          h.port().writeCells([lineOff, googleOn], undefined, ACTOR, tx),
        );
      const rows = await h.stored();
      const vn = rows.find((row) => row.market === 'VN');
      const bases = rows.filter((row) => row.market === null);
      expect(cellOf(vn ?? {})).toEqual({
        platform: 'web',
        provider: 'line',
        market: 'VN',
        enabled: false,
        updated_by: ACTOR,
      });
      expect(bases).toHaveLength(2);
      const stamps = bases.map((row) => row.updated_at);
      expect(stamps[0]).toEqual(stamps[1]);
    });

    it('an empty cell list writes nothing', async () => {
      await h.storeRaw({
        platform: 'web',
        provider: 'line',
        enabled: true,
        updated_at: new Date('2026-11-15T05:00:00.000Z'),
        updated_by: 'hand',
      });
      await h
        .transactions()
        .run((tx) => h.port().writeCells([], 'VN', ACTOR, tx));
      expect(await h.stored()).toHaveLength(1);
    });

    it('a throw after the write leaves no row from that call', async () => {
      await h.storeRaw({
        platform: 'ios',
        provider: 'apple',
        enabled: true,
        updated_at: new Date('2026-11-15T05:00:00.000Z'),
        updated_by: 'hand',
      });
      const boom = new Error('planned failure before the commit');
      await expect(
        h.transactions().run(async (tx) => {
          await h.port().writeCells([googleOn], undefined, ACTOR, tx);
          throw boom;
        }),
      ).rejects.toBe(boom);
      const rows = await h.stored();
      expect(rows.map(cellOf)).toEqual([
        {
          platform: 'ios',
          provider: 'apple',
          market: h.nullableBaseMarket ? null : undefined,
          enabled: true,
          updated_by: 'hand',
        },
      ]);
    });

    it('lists the indexes the store has, as plain objects', async () => {
      const indexes = await h.port().listIndexes();
      expect(indexes.length).toBeGreaterThan(0);
      expectPlainRow(indexes);
    });

    it('throws from every method when the database fails, never an empty answer', async () => {
      const port = h.brokenPort();
      await expect(port.readRows()).rejects.toThrow();
      await expect(port.listIndexes()).rejects.toThrow();
      await expect(
        h
          .transactions()
          .run((tx) => port.writeCells([googleOn], undefined, ACTOR, tx)),
      ).rejects.toThrow();
    });

    const seedConflictingBase = async () => {
      await h.addLegacyCellFence();
      await h.storeRaw({
        platform: 'web',
        provider: 'google',
        enabled: true,
        updated_by: 'seed',
      });
    };

    const expectOnlyTheSeed = async () => {
      expect((await h.stored()).map(cellOf)).toEqual([
        {
          platform: 'web',
          provider: 'google',
          market: h.nullableBaseMarket ? null : undefined,
          enabled: true,
          updated_by: 'seed',
        },
      ]);
    };

    it('inside run, writeCells itself rejects with DuplicateKeyError', async () => {
      await seedConflictingBase();
      let seen: unknown;
      let attempts = 0;
      await expect(
        h.transactions().run(async (tx) => {
          attempts += 1;
          if (attempts > 1) throw new Error('fn ran again');
          try {
            await h.port().writeCells([lineOff, googleOff], 'VN', ACTOR, tx);
          } catch (error) {
            seen = error;
            throw error;
          }
        }),
      ).rejects.toBeInstanceOf(DuplicateKeyError);
      expect(seen).toBeInstanceOf(DuplicateKeyError);
      expect(attempts).toBe(1);
      await expectOnlyTheSeed();
    });

    it('a duplicate that fn swallows still ends run with an error and commits nothing', async () => {
      await seedConflictingBase();
      let attempts = 0;
      await expect(
        h.transactions().run(async (tx) => {
          attempts += 1;
          if (attempts > 1) throw new Error('fn ran again');
          await h
            .port()
            .writeCells([lineOff, googleOff], 'VN', ACTOR, tx)
            .catch(() => undefined);
        }),
      ).rejects.toBeInstanceOf(DuplicateKeyError);
      expect(attempts).toBe(1);
      await expectOnlyTheSeed();
    });
  });
}
