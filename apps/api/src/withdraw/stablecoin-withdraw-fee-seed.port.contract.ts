import { Types } from 'mongoose';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import { usdLaneCountryCodes } from '@gogocash/contracts';

import {
  StablecoinWithdrawFeeSeed,
  usdLaneRule,
} from './stablecoin-withdraw-fee.seed';
import type {
  StablecoinUsdRegionRule,
  StablecoinWithdrawFeeSeedPort,
} from './stablecoin-withdraw-fee-seed.port';

/**
 * The behaviour every StablecoinWithdrawFeeSeedPort adapter keeps (#6405
 * Part 8). It runs on the real MongoDB adapter over a replica set
 * (`stablecoin-withdraw-fee-seed.port.contract.mongo.spec.ts`) and on the
 * same adapter over in-memory collection stand-ins under the real Mongoose
 * model (`stablecoin-withdraw-fee-seed.port.contract.fake.spec.ts`).
 *
 * Each clause of the push's guard has a decoy that differs in that clause
 * alone; the read is lean, so a value the schema would cast is answered as
 * stored; and a refused read or write rejects instead of answering null or
 * false.
 */

type Row = Record<string, unknown>;

export type StablecoinWithdrawFeeSeedContractHarness = {
  port(): StablecoinWithdrawFeeSeedPort;
  /** Every read fails and every write is refused. */
  brokenPort(): StablecoinWithdrawFeeSeedPort;
  /** Empties the FeeRate rows. */
  reset(): Promise<void>;
  /** Stores FeeRate rows as given, in this order, outside the port. */
  store(rows: Row[]): Promise<void>;
  /** Every stored FeeRate row, as stored, ordered by `_id`. */
  stored(): Promise<Row[]>;
  /** Whether `error` is the broken store's refusal. */
  isStoreDownError(error: unknown): boolean;
  /** Whether the store distinguishes a string `_id` from an ObjectId `_id` (true on MongoDB; false on SQL text PKs). */
  readonly supportsStringId?: boolean;
};

const FEE_RATE = new Types.ObjectId('64f000000000000000000001');
const OTHER_FEE_RATE = new Types.ObjectId('64f000000000000000000002');
const NO_FEE_RATE = new Types.ObjectId('64f000000000000000000009');

function rule(countryCode: string): StablecoinUsdRegionRule {
  return {
    id: `seed-usd-${countryCode}`,
    countryCode,
    currency: 'USD',
    feeWithdraw: 1,
    minimumWithdraw: 5,
    max_cap_mode: 'percent',
    max_cap_percent: 0,
    max_cap_amount: 0,
    max_cap_currency: 'USD',
  };
}

function region(countryCode: string, currency: string, extra: Row = {}): Row {
  return {
    id: `hq-${countryCode}-${currency}`,
    countryCode,
    currency,
    feeWithdraw: 2,
    minimumWithdraw: 10,
    max_cap_mode: 'percent',
    max_cap_percent: 0,
    max_cap_amount: 0,
    max_cap_currency: currency,
    ...extra,
  };
}

function feeRateRow(id: Types.ObjectId, regions: Row[]): Row {
  return {
    _id: id,
    feeWithdraw: 0.02,
    minimumWithdraw: 100,
    withdraw_regions: regions,
  };
}

async function failureOf(run: () => Promise<unknown>): Promise<unknown> {
  return run().then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: unknown) => error,
  );
}

function regionsOf(row: Row | undefined): unknown {
  return row?.withdraw_regions;
}

export function describeStablecoinWithdrawFeeSeedPortContract(
  name: string,
  harness: () => StablecoinWithdrawFeeSeedContractHarness,
): void {
  describe(`StablecoinWithdrawFeeSeedPort contract: ${name}`, () => {
    const h = harness();
    let port: StablecoinWithdrawFeeSeedPort;

    beforeEach(async () => {
      await h.reset();
      port = h.port();
    });

    describe('firstFeeRate', () => {
      it('answers null when no FeeRate is stored', async () => {
        await expect(port.firstFeeRate()).resolves.toBeNull();
      });

      it('answers the stored row as stored, values the schema would cast included', async () => {
        const stored = {
          _id: FEE_RATE,
          feeWithdraw: '0.02',
          legacy_note: 'kept',
          withdraw_regions: [
            { countryCode: 'ph', currency: 'usd', feeWithdraw: '2' },
          ],
        };
        await h.store([stored]);
        const row = await port.firstFeeRate();
        expectPlainRow(row);
        expect(row).toEqual(stored);
      });

      it('answers a row with no withdraw_regions without one', async () => {
        await h.store([{ _id: FEE_RATE, feeWithdraw: 0.02 }]);
        const row = await port.firstFeeRate();
        expect(row).toEqual({ _id: FEE_RATE, feeWithdraw: 0.02 });
        expect(row).not.toHaveProperty('withdraw_regions');
      });

      it('answers the first of two stored rows', async () => {
        await h.store([
          feeRateRow(OTHER_FEE_RATE, []),
          feeRateRow(FEE_RATE, [region('VN', 'USD')]),
        ]);
        expect(await port.firstFeeRate()).toEqual(
          feeRateRow(OTHER_FEE_RATE, []),
        );
      });

      it('propagates a refused read', async () => {
        const error = await failureOf(() => h.brokenPort().firstFeeRate());
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('pushUsdRegion', () => {
      it('appends the rule after the stored regions and answers true, past a region of another currency or another country', async () => {
        const regions = [
          region('TH', 'THB'),
          region('VN', 'VND'),
          region('PH', 'USD'),
        ];
        await h.store([feeRateRow(FEE_RATE, regions)]);
        await expect(
          port.pushUsdRegion(FEE_RATE, 'VN', rule('VN')),
        ).resolves.toBe(true);
        const [row] = await h.stored();
        expect(regionsOf(row)).toEqual([...regions, rule('VN')]);
        expect(row).toMatchObject({ feeWithdraw: 0.02, minimumWithdraw: 100 });
      });

      it('answers false and stores nothing when the country already has a USD region, whatever its fee', async () => {
        const rows = [
          feeRateRow(FEE_RATE, [
            region('TH', 'THB'),
            { countryCode: 'VN', currency: 'USD' },
          ]),
        ];
        await h.store(rows);
        await expect(
          port.pushUsdRegion(FEE_RATE, 'VN', rule('VN')),
        ).resolves.toBe(false);
        expect(await h.stored()).toEqual(rows);
      });

      it('changes only the FeeRate row with the id it is given', async () => {
        const first = feeRateRow(FEE_RATE, [region('TH', 'THB')]);
        const second = feeRateRow(OTHER_FEE_RATE, [region('TH', 'THB')]);
        await h.store([first, second]);
        await expect(
          port.pushUsdRegion(OTHER_FEE_RATE, 'MY', rule('MY')),
        ).resolves.toBe(true);
        const [storedFirst, storedSecond] = await h.stored();
        expect(storedFirst).toEqual(first);
        expect(regionsOf(storedSecond)).toEqual([
          region('TH', 'THB'),
          rule('MY'),
        ]);
      });

      it('answers false and stores nothing for an id no FeeRate has', async () => {
        const rows = [feeRateRow(FEE_RATE, [region('TH', 'THB')])];
        await h.store(rows);
        await expect(
          port.pushUsdRegion(NO_FEE_RATE, 'SG', rule('SG')),
        ).resolves.toBe(false);
        expect(await h.stored()).toEqual(rows);
      });

      if (h.supportsStringId !== false) {
        it('answers false and stores nothing when the only row has the same hex as a string _id', async () => {
          const rows = [
            {
              ...feeRateRow(FEE_RATE, [region('TH', 'THB')]),
              _id: FEE_RATE.toHexString(),
            },
          ];
          await h.store(rows);
          await expect(
            port.pushUsdRegion(FEE_RATE, 'SG', rule('SG')),
          ).resolves.toBe(false);
          expect(await h.stored()).toEqual(rows);
        });
      }

      it('appends one rule when two calls for the same row and country run at once', async () => {
        await h.store([feeRateRow(FEE_RATE, [region('TH', 'THB')])]);
        const answers = await Promise.all([
          port.pushUsdRegion(FEE_RATE, 'ID', rule('ID')),
          port.pushUsdRegion(FEE_RATE, 'ID', rule('ID')),
        ]);
        expect([...answers].sort()).toEqual([false, true]);
        const [row] = await h.stored();
        expect(regionsOf(row)).toEqual([region('TH', 'THB'), rule('ID')]);
      });

      it('appends once when the same call is sent twice', async () => {
        await h.store([feeRateRow(FEE_RATE, [])]);
        await expect(
          port.pushUsdRegion(FEE_RATE, 'LA', rule('LA')),
        ).resolves.toBe(true);
        const once = await h.stored();
        await expect(
          port.pushUsdRegion(FEE_RATE, 'LA', rule('LA')),
        ).resolves.toBe(false);
        expect(await h.stored()).toEqual(once);
        expect(regionsOf(once[0])).toEqual([rule('LA')]);
      });

      it('propagates a refused write', async () => {
        const error = await failureOf(() =>
          h.brokenPort().pushUsdRegion(FEE_RATE, 'VN', rule('VN')),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('the seed on this port', () => {
      it('two seeds at once push each USD-lane country once, after an HQ-authored row they keep', async () => {
        const hq = region('PH', 'USD');
        await h.store([feeRateRow(FEE_RATE, [hq])]);
        await Promise.all([
          new StablecoinWithdrawFeeSeed(h.port()).seedUsdLaneRules(),
          new StablecoinWithdrawFeeSeed(h.port()).seedUsdLaneRules(),
        ]);
        const [row] = await h.stored();
        expect(regionsOf(row)).toEqual([
          hq,
          ...usdLaneCountryCodes()
            .filter((iso2) => iso2 !== 'PH')
            .map((iso2) => usdLaneRule(iso2)),
        ]);
      });

      it('a second seed changes nothing', async () => {
        await h.store([feeRateRow(FEE_RATE, [])]);
        await new StablecoinWithdrawFeeSeed(h.port()).seedUsdLaneRules();
        const once = await h.stored();
        await new StablecoinWithdrawFeeSeed(h.port()).seedUsdLaneRules();
        expect(await h.stored()).toEqual(once);
        expect(regionsOf(once[0])).toEqual(
          usdLaneCountryCodes().map((iso2) => usdLaneRule(iso2)),
        );
      });
    });
  });
}
