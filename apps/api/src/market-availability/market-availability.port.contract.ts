import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  MarketAvailabilityPort,
  MarketAvailabilitySet,
} from './market-availability.port';

/**
 * The contract every `MarketAvailabilityPort` adapter keeps (#6396 Part 3).
 * The MongoDB adapter runs it now; a later adapter runs the same suite, so
 * the two cannot drift. Data is synthetic.
 */
export interface MarketAvailabilityContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): MarketAvailabilityPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /** Every stored row, read outside the port, without store-only fields. */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** Writes one row exactly as given, outside the port. */
  storeRaw(row: Record<string, unknown>): Promise<void>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): MarketAvailabilityPort;
}

const T0 = new Date('2026-11-15T05:00:00.000Z');
const T1 = new Date('2026-11-15T06:00:00.000Z');

function set(
  market: string,
  overrides: Partial<MarketAvailabilitySet> = {},
): MarketAvailabilitySet {
  return {
    market,
    updated_at: T0,
    updated_by: 'recorder-admin',
    ...overrides,
  };
}

export function describeMarketAvailabilityPortContract(
  name: string,
  harness: () => MarketAvailabilityContractHarness,
): void {
  describe(`MarketAvailabilityPort contract: ${name}`, () => {
    let h: MarketAvailabilityContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('readRows', () => {
      it('answers an empty list when no row was ever written', async () => {
        await expect(h.port().readRows()).resolves.toEqual([]);
      });

      it('answers a raw row as stored, without filling an absent flag', async () => {
        await h.storeRaw({
          market: 'VN',
          updated_at: T0,
          updated_by: 'recorder-admin',
        });
        const rows = await h.port().readRows();
        expectPlainRow(rows);
        expect(rows).toEqual([
          expect.objectContaining({
            market: 'VN',
            updated_at: T0,
            updated_by: 'recorder-admin',
          }),
        ]);
        expect(rows[0]).not.toHaveProperty('launched');
        expect(rows[0]).not.toHaveProperty('withdrawals_enabled');
        expect(rows[0]).not.toHaveProperty('hold_reason');
      });
    });

    describe('writeRow', () => {
      it('creates the one row and a second market does not replace it', async () => {
        await h
          .port()
          .writeRow(
            'TH',
            set('TH', { launched: true, withdrawals_enabled: true }),
          );
        await h
          .port()
          .writeRow(
            'VN',
            set('VN', { launched: false, withdrawals_enabled: false }),
          );
        const rows = await h.port().readRows();
        expectPlainRow(rows);
        expect(rows).toHaveLength(2);
        expect(rows).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              market: 'TH',
              launched: true,
              withdrawals_enabled: true,
              updated_at: T0,
              updated_by: 'recorder-admin',
            }),
            expect.objectContaining({
              market: 'VN',
              launched: false,
              withdrawals_enabled: false,
            }),
          ]),
        );
      });

      it('updates the same market and leaves a flag the set does not name', async () => {
        await h
          .port()
          .writeRow(
            'VN',
            set('VN', { launched: true, withdrawals_enabled: false }),
          );
        await h
          .port()
          .writeRow(
            'VN',
            set('VN', { updated_at: T1, hold_reason: 'counsel' }),
          );
        expect(await h.stored()).toEqual([
          {
            market: 'VN',
            launched: true,
            withdrawals_enabled: false,
            hold_reason: 'counsel',
            updated_at: T1,
            updated_by: 'recorder-admin',
          },
        ]);
      });

      it('clears a hold reason when the set names an empty one', async () => {
        await h.port().writeRow('VN', set('VN', { hold_reason: 'counsel' }));
        await h.port().writeRow('VN', set('VN', { hold_reason: '' }));
        const [row] = await h.stored();
        expect(row?.hold_reason).toBe('');
      });
    });

    describe('a store that is down', () => {
      it('throws on a read and on a write, and writes nothing', async () => {
        const port = h.brokenPort();
        await expect(port.readRows()).rejects.toThrow();
        await expect(
          port.writeRow('TH', set('TH', { launched: true })),
        ).rejects.toThrow();
        expect(await h.stored()).toEqual([]);
      });
    });
  });
}
