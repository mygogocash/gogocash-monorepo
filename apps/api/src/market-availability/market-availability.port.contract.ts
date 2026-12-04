import {
  expectExactPortRow,
  expectPlainRow,
} from 'src/test-support/mongo-port-contract';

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
  /** Writes one withdraw fee document exactly as given, outside the port. */
  storeFeeRate(row: Record<string, unknown>): Promise<void>;
  /** Writes one legal document exactly as given, outside the port. */
  storeLegalDocument(row: Record<string, unknown>): Promise<void>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): MarketAvailabilityPort;
}

/** The fields a store adds on its own (`_id`, `__v`), left out. */
function withoutStoreFields(
  row: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(row).filter(([key]) => key !== '_id' && key !== '__v'),
  );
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

    describe('readFeeRate (#6396 Part 9)', () => {
      it('answers null when no fee document is stored', async () => {
        await expect(h.port().readFeeRate()).resolves.toBeNull();
      });

      it('answers the first stored fee document, whole and as stored', async () => {
        await h.storeFeeRate({
          feeWithdraw: 7,
          minimumWithdraw: 30,
          withdraw_regions: [
            {
              id: 'vn-usd',
              countryCode: 'VN',
              currency: 'USD',
              feeWithdraw: 1,
              minimumWithdraw: 5,
            },
          ],
        });
        await h.storeFeeRate({ feeWithdraw: 99, withdraw_regions: [] });
        const fee = await h.port().readFeeRate();
        expectPlainRow(fee);
        expect(withoutStoreFields(fee!)).toEqual({
          feeWithdraw: 7,
          minimumWithdraw: 30,
          withdraw_regions: [
            {
              id: 'vn-usd',
              countryCode: 'VN',
              currency: 'USD',
              feeWithdraw: 1,
              minimumWithdraw: 5,
            },
          ],
        });
      });
    });

    describe('readLegalDocumentMarkets (#6396 Part 9)', () => {
      it('answers an empty list when no legal document names a market', async () => {
        await h.storeLegalDocument({ type: 'terms', market: null });
        await h.storeLegalDocument({ type: 'privacy' });
        await expect(h.port().readLegalDocumentMarkets()).resolves.toEqual([]);
      });

      it('answers only the documents that name a market, each with only its market, as stored', async () => {
        await h.storeLegalDocument({ type: 'terms', market: 'VN', version: 3 });
        await h.storeLegalDocument({ type: 'terms', market: null });
        await h.storeLegalDocument({ type: 'privacy', version: 1 });
        await h.storeLegalDocument({ type: 'privacy', market: 'th ' });
        await h.storeLegalDocument({ type: 'privacy', market: 'TH' });
        await h.storeLegalDocument({ type: 'terms', market: 'VN' });
        const answers = await h.port().readLegalDocumentMarkets();
        for (const answer of answers) expectExactPortRow(answer, ['market']);
        expect(answers.map((answer) => answer.market).sort()).toEqual([
          'TH',
          'VN',
          'VN',
          'th ',
        ]);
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

      it('throws on the fee read and on the legal read, never an empty answer (#6396 Part 9)', async () => {
        const port = h.brokenPort();
        await expect(port.readFeeRate()).rejects.toThrow();
        await expect(port.readLegalDocumentMarkets()).rejects.toThrow();
      });
    });
  });
}
