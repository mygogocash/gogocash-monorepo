import { readFileSync } from 'node:fs';
import path from 'node:path';

import { cutMoneyToMicro, cutMoneyToMinor } from '@gogocash/contracts';
import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { OfferMaxCapReader } from './conversion-offer-identity.util';
import type {
  ConversionTermsStorePort,
  TermsStampSnapshot,
  UpsizeStampSnapshot,
} from './conversion-terms-store.port';
import { stampPurchaseTermsSnapshot } from './purchase-terms-snapshot';
import { stampUpsizeMaxCapSnapshot } from './upsize-max-cap-snapshot';

/**
 * The behaviour every `ConversionTermsStorePort` adapter keeps (#6405 Part
 * 34a, PR B), written against the port and the two stamps that use it. It
 * runs on the real MongoDB adapter over a replica set
 * (`conversion-terms-store.port.contract.mongo.spec.ts`) and on the same
 * adapter over in-memory collection stand-ins
 * (`conversion-terms-store.port.contract.fake.spec.ts`).
 *
 * Every filter clause has a decoy that differs from the answered row in that
 * clause alone, every projection is pinned by stored fields it must leave
 * out, every read is lean (a value stored as text stays text), each guarded
 * write is shown to change one row once and never a decided row, two writers
 * of one row are forced to meet at the write, and a store that is down
 * rejects with its own error. Data is synthetic.
 */

type Row = Record<string, unknown>;

export type ConversionTermsStoreSeed = {
  conversions?: Row[];
  feerates?: Row[];
  offers?: Row[];
};

export type ConversionTermsStoreHarness = {
  /** The adapter over the healthy store; with no FeeRate model when `feeRate` is false. */
  port(options?: { feeRate?: boolean }): ConversionTermsStorePort;
  /**
   * Every collection is a failing view: each read rejects with code 2 and
   * each write with code 166.
   */
  brokenPort(): ConversionTermsStorePort;
  /**
   * The fields of the error the broken store itself rejects a read or a
   * write with (its `name` and `code`, and its `message` where the store
   * fixes one), so a case can show the adapter hands that error on unchanged
   * and not a new one that copies its code.
   */
  storeError(kind: 'read' | 'write'): Row;
  /** The Offer model of the healthy store, for the stamps' offer cap read. */
  offerModel(): OfferMaxCapReader;
  reset(): Promise<void>;
  seed(rows: ConversionTermsStoreSeed): Promise<void>;
  /** Every stored conversion, whole and as stored. */
  storedConversions(): Promise<Row[]>;
};

/** 6405 34a, then the row's number: the same id on every run, with hex letters. */
function oid(n: number): Types.ObjectId {
  return new Types.ObjectId(`64053a${n.toString(16).padStart(18, '0')}`);
}

const SEEDED_AT = new Date('2026-11-17T04:30:00.000Z');
const PURCHASED_AT = new Date('2026-10-11T05:00:00.000Z'); // 12:00 Bangkok
const OLD_STAMP_AT = new Date('2026-11-01T02:00:00.000Z');
const NOW = new Date('2026-11-17T05:30:00.000Z');
/** A second writer's clock in the races: one minute after NOW. */
const LATER = new Date('2026-11-17T05:31:00.000Z');

/**
 * A stored order with every field either stamp reads set to its own value,
 * and fields neither reads (`payout`, `user_id`, `conversion_status`,
 * `locked_cashback`) that a projection must leave out. Stored `pending`
 * unless a case says otherwise; the reads answer an order in any status.
 */
function order(n: number, over: Row = {}): Row {
  return {
    _id: oid(n),
    conversion_id: 7100 + n,
    source: 'involve',
    offer_id: 10,
    catalog_offer_id: 10,
    catalog_offer_source: 'involve',
    attribution_source: 'postback',
    catalog_max_cap: 450,
    datetime_conversion: PURCHASED_AT,
    offer_name: 'Synthetic Shop',
    quest_synthetic_reward: false,
    catalog_currency: 'THB',
    catalog_policy_version: 3,
    original_currency: 'THB',
    currency: 'THB',
    conversion_status: 'pending',
    payout: 37.55,
    sale_amount: 1250.5,
    locked_cashback: 26.28,
    user_id: oid(0xf00),
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...over,
  };
}

/** A provider-tuple order (no `conversion_id`), as a non-Involve row is stored. */
function tupleOrder(n: number, over: Row = {}): Row {
  const row = order(n, {
    source: 'accesstrade',
    provider_account: 'acct-b',
    provider_conversion_id: `AT-${n}`,
    ...over,
  });
  delete row.conversion_id;
  return row;
}

const UPSIZE_FIELDS = [
  '_id',
  'offer_id',
  'source',
  'catalog_offer_id',
  'catalog_offer_source',
  'attribution_source',
  'catalog_max_cap',
  'datetime_conversion',
  'upsize_window_matched',
  'upsize_max_cap_snapshot',
  'upsize_snapshot_at',
] as const;

const TERMS_FIELDS = [
  '_id',
  'createdAt',
  'offer_name',
  'quest_synthetic_reward',
  'catalog_currency',
  'catalog_policy_version',
  'original_currency',
  'currency',
  'offer_id',
  'source',
  'catalog_offer_id',
  'catalog_offer_source',
  'attribution_source',
  'catalog_max_cap',
  'datetime_conversion',
  'upsize_window_matched',
  'upsize_max_cap_snapshot',
  'terms_fee_percent',
  'terms_max_cap',
  'terms_member_rate',
  'terms_snapshot_at',
] as const;

/** The listed fields a row has, as stored. */
function only(row: Row, fields: readonly string[]): Row {
  return Object.fromEntries(
    fields.filter((field) => field in row).map((field) => [field, row[field]]),
  );
}

const upsizeSnapshot = (cap: number): UpsizeStampSnapshot => ({
  upsize_window_matched: true,
  upsize_max_cap_snapshot: cap,
  upsize_snapshot_at: NOW,
});

const termsSnapshot = (fee: number, cap: number): TermsStampSnapshot => ({
  terms_fee_percent: fee,
  terms_max_cap: cap,
  terms_member_rate: 2.5,
  terms_snapshot_at: NOW,
});

/** An Involve offer with an upsize window around the purchase (10 to 12 Oct, Bangkok). */
function offer(n: number, over: Row = {}): Row {
  return {
    _id: oid(0x500 + n),
    offer_id: 10,
    source: 'involve',
    offer_name: 'Synthetic Shop',
    max_cap: 500,
    commission_store: 2.5,
    upsize_max_cap: 900,
    upsize_start_date: '2026-10-10',
    upsize_end_date: '2026-10-12',
    upsize_start_time: '09:00',
    upsize_end_time: '18:00',
    ...over,
  };
}

/**
 * A legacy offer stored with no `source` field at all, which the stamps
 * read as an Involve offer (`source ?? 'involve'`).
 */
function legacyOffer(n: number, over: Row = {}): Row {
  const row = offer(n, over);
  delete row.source;
  return row;
}

const FEE_ROW: Row = {
  _id: oid(0x700),
  id: 'fee-structure',
  feeWithdraw: 15,
  minimumWithdraw: 100,
  system: 30,
  max_cap: 750.25,
  max_cap_mode: 'percent',
};

const ENFORCE_FROM = new Date('2026-10-01T00:00:00.000Z');
const CUTOFF = new Date('2026-01-01T00:00:00.000Z');
const INGEST_STARTED = new Date('2026-11-17T04:00:00.000Z');

/** The payload an ingest stamps: the order's address as the provider sent it. */
const payloadOf = (row: Row): Row =>
  row.conversion_id !== undefined
    ? { conversion_id: row.conversion_id, offer_id: row.offer_id }
    : {
        source: row.source,
        provider_account: row.provider_account,
        provider_conversion_id: row.provider_conversion_id,
        offer_id: row.offer_id,
      };

/**
 * A two-party barrier: each `arrive` waits until both have arrived. Fails
 * the test after five seconds rather than hanging when one never comes.
 */
function twoPartyGate() {
  let arrived = 0;
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => (open = resolve));
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error('the second writer never reached the write')),
      5_000,
    );
  });
  return {
    async arrive() {
      arrived += 1;
      if (arrived === 2) open();
      await Promise.race([opened, timedOut]);
    },
    close: () => clearTimeout(timer),
  };
}

/** The port, with both writers held at `method` until both have reached it. */
function heldAtTheWrite(
  port: ConversionTermsStorePort,
  method: 'stampUpsizeOnce' | 'stampTermsOnce',
  gate: ReturnType<typeof twoPartyGate>,
): ConversionTermsStorePort {
  return new Proxy(port, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver) as unknown;
      if (key !== method || typeof value !== 'function') return value;
      return async (...args: unknown[]) => {
        await gate.arrive();
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}

type Vector = { input: string; minor?: number; listed?: unknown };
type VectorGroup = { name: string; scale: number; vectors: Vector[] };

/** The money vectors the rule computes, at 2 and 6 decimals. */
function moneyVectors(): Array<Vector & { scale: number; group: string }> {
  const file = JSON.parse(
    readFileSync(
      path.join(
        __dirname,
        '../../../../packages/contracts/src/money-vectors.json',
      ),
      'utf8',
    ),
  ) as { groups: VectorGroup[] };
  return file.groups
    .filter((group) => group.scale === 2 || group.scale === 6)
    .flatMap((group) =>
      group.vectors
        .filter((vector) => !vector.listed)
        .map((vector) => ({
          ...vector,
          scale: group.scale,
          group: group.name,
        })),
    );
}

/** The minor units of an amount at a scale, `-0` read as 0. */
const minorOf = (amount: number, scale: number): number =>
  (scale === 2 ? cutMoneyToMinor(amount) : cutMoneyToMicro(amount)) + 0;

/** The stored row with the given `_id`. */
async function storedRow(
  harness: ConversionTermsStoreHarness,
  id: Types.ObjectId,
): Promise<Row | undefined> {
  return (await harness.storedConversions()).find(
    (row) => row._id instanceof Types.ObjectId && row._id.equals(id),
  );
}

/** The `updatedAt` of a write is the call's own time: between start and end. */
function expectWrittenBetween(value: unknown, from: number, to: number) {
  expect(value).toBeInstanceOf(Date);
  const at = (value as Date).getTime();
  expect(at).toBeGreaterThanOrEqual(from);
  expect(at).toBeLessThanOrEqual(to);
}

export function describeConversionTermsStorePortContract(
  label: string,
  makeHarness: () => ConversionTermsStoreHarness,
): void {
  describe(`ConversionTermsStorePort contract (${label})`, () => {
    const harness = makeHarness();
    let port: ConversionTermsStorePort;

    beforeEach(async () => {
      await harness.reset();
      port = harness.port();
    });

    describe('the conversions identity index (uniq_conversion_provider_identity)', () => {
      const tuple = { source: 'accesstrade', provider_account: 'acct-b' };

      it('refuses a second row with the whole provider tuple, and keeps only the first', async () => {
        await harness.seed({
          conversions: [tupleOrder(1, { provider_conversion_id: 'AT-1' })],
        });

        await expect(
          harness.seed({
            conversions: [tupleOrder(2, { provider_conversion_id: 'AT-1' })],
          }),
        ).rejects.toMatchObject({ code: 11000 });

        const stored = await harness.storedConversions();
        expect(stored.map((row) => row._id)).toStrictEqual([oid(1)]);
      });

      it('accepts a row that differs from the first in the source, the account or the provider id alone', async () => {
        await harness.seed({
          conversions: [
            tupleOrder(1, { provider_conversion_id: 'AT-1' }),
            tupleOrder(2, {
              source: 'optimise',
              provider_conversion_id: 'AT-1',
            }),
            tupleOrder(3, {
              provider_account: 'acct-c',
              provider_conversion_id: 'AT-1',
            }),
            tupleOrder(4, { provider_conversion_id: 'AT-2' }),
          ],
        });

        const stored = await harness.storedConversions();
        expect(stored.map((row) => row._id)).toStrictEqual([
          oid(1),
          oid(2),
          oid(3),
          oid(4),
        ]);
      });

      it('accepts legacy rows with an account but no provider id, absent or null, as the partial index leaves them out', async () => {
        const absent = (n: number) => {
          const row = tupleOrder(n, tuple);
          delete row.provider_conversion_id;
          return row;
        };

        await harness.seed({
          conversions: [
            absent(1),
            absent(2),
            tupleOrder(3, { ...tuple, provider_conversion_id: null }),
            tupleOrder(4, { ...tuple, provider_conversion_id: null }),
          ],
        });

        const stored = await harness.storedConversions();
        expect(stored.map((row) => row._id)).toStrictEqual([
          oid(1),
          oid(2),
          oid(3),
          oid(4),
        ]);
      });
    });

    describe('readUpsizeRow', () => {
      it('answers the row at its conversion_id with only the upsize fields, as stored and plain, not another stored before it', async () => {
        const target = order(0xa1, {
          upsize_window_matched: false,
          upsize_max_cap_snapshot: 310,
          upsize_snapshot_at: OLD_STAMP_AT,
          terms_fee_percent: 25,
        });
        await harness.seed({ conversions: [order(0xa0), target] });

        const row = await port.readUpsizeRow({ conversion_id: 7100 + 0xa1 });

        expectPlainRow(row);
        expect(row).toStrictEqual(only(target, UPSIZE_FIELDS));
      });

      it('answers the row at its provider tuple, past a decoy that differs in each part of the tuple alone', async () => {
        const target = tupleOrder(0xb1);
        await harness.seed({
          conversions: [
            tupleOrder(0xb2),
            tupleOrder(0xb3, {
              provider_account: 'acct-c',
              provider_conversion_id: 'AT-177',
            }),
            tupleOrder(0xb4, {
              source: 'optimise',
              provider_conversion_id: 'AT-177',
            }),
            target,
          ],
        });

        const row = await port.readUpsizeRow({
          source: 'accesstrade',
          provider_account: 'acct-b',
          provider_conversion_id: 'AT-177',
        });

        expect(row).toStrictEqual(only(target, UPSIZE_FIELDS));
      });

      it('answers the row at its address in any status: approved and rejected as well as pending', async () => {
        const approved = order(0xa5, { conversion_status: 'approved' });
        const rejected = tupleOrder(0xa6, { conversion_status: 'rejected' });
        await harness.seed({ conversions: [approved, rejected] });

        const rows = [
          await port.readUpsizeRow({ conversion_id: 7100 + 0xa5 }),
          await port.readUpsizeRow({
            source: 'accesstrade',
            provider_account: 'acct-b',
            provider_conversion_id: `AT-${0xa6}`,
          }),
        ];

        expect(rows).toStrictEqual([
          only(approved, UPSIZE_FIELDS),
          only(rejected, UPSIZE_FIELDS),
        ]);
      });

      it('answers a value stored as text as text (a lean read, no cast)', async () => {
        const target = order(0xa2, {
          datetime_conversion: '2026-10-11T05:00:00.000Z',
          catalog_max_cap: '450',
        });
        await harness.seed({ conversions: [target] });

        const row = await port.readUpsizeRow({ conversion_id: 7100 + 0xa2 });

        expect(row?.datetime_conversion).toBe('2026-10-11T05:00:00.000Z');
        expect(row?.catalog_max_cap).toBe('450');
      });

      it('answers null when no row has the address', async () => {
        await harness.seed({ conversions: [order(0xa3)] });

        await expect(
          port.readUpsizeRow({ conversion_id: 7100 + 0xa4 }),
        ).resolves.toBeNull();
      });

      it('rejects with the store error when the store is down', async () => {
        await expect(
          harness.brokenPort().readUpsizeRow({ conversion_id: 7101 }),
        ).rejects.toMatchObject(harness.storeError('read'));
      });
    });

    describe('readTermsRow', () => {
      it('answers the row at its conversion_id with only the terms fields, as stored and plain, not another stored before it', async () => {
        const target = order(0xc1, {
          upsize_window_matched: true,
          upsize_max_cap_snapshot: 900,
          upsize_snapshot_at: OLD_STAMP_AT,
          terms_fee_percent: 25,
          terms_max_cap: 610.5,
          terms_member_rate: 3.25,
          terms_snapshot_at: OLD_STAMP_AT,
        });
        await harness.seed({ conversions: [order(0xc0), target] });

        const row = await port.readTermsRow({ conversion_id: 7100 + 0xc1 });

        expectPlainRow(row);
        expect(row).toStrictEqual(only(target, TERMS_FIELDS));
      });

      it('answers the row at its provider tuple, past a decoy that differs in each part of the tuple alone', async () => {
        const target = tupleOrder(0xc5);
        await harness.seed({
          conversions: [
            tupleOrder(0xc6),
            tupleOrder(0xc7, {
              provider_account: 'acct-c',
              provider_conversion_id: 'AT-197',
            }),
            tupleOrder(0xc8, {
              source: 'optimise',
              provider_conversion_id: 'AT-197',
            }),
            target,
          ],
        });

        const row = await port.readTermsRow({
          source: 'accesstrade',
          provider_account: 'acct-b',
          provider_conversion_id: 'AT-197',
        });

        expect(row).toStrictEqual(only(target, TERMS_FIELDS));
      });

      it('answers the row at its address in any status: approved and rejected as well as pending', async () => {
        const approved = order(0xca, { conversion_status: 'approved' });
        const rejected = tupleOrder(0xcb, { conversion_status: 'rejected' });
        await harness.seed({ conversions: [approved, rejected] });

        const rows = [
          await port.readTermsRow({ conversion_id: 7100 + 0xca }),
          await port.readTermsRow({
            source: 'accesstrade',
            provider_account: 'acct-b',
            provider_conversion_id: `AT-${0xcb}`,
          }),
        ];

        expect(rows).toStrictEqual([
          only(approved, TERMS_FIELDS),
          only(rejected, TERMS_FIELDS),
        ]);
      });

      it('answers a value stored as text as text (a lean read, no cast)', async () => {
        await harness.seed({
          conversions: [order(0xc2, { createdAt: '2026-11-17T04:30:00.000Z' })],
        });

        const row = await port.readTermsRow({ conversion_id: 7100 + 0xc2 });

        expect(row?.createdAt).toBe('2026-11-17T04:30:00.000Z');
      });

      it('answers null when no row has the address', async () => {
        await harness.seed({ conversions: [order(0xc3)] });

        await expect(
          port.readTermsRow({ conversion_id: 7100 + 0xc4 }),
        ).resolves.toBeNull();
      });

      it('rejects with the store error when the store is down', async () => {
        await expect(
          harness.brokenPort().readTermsRow({ conversion_id: 7101 }),
        ).rejects.toMatchObject(harness.storeError('read'));
      });
    });

    describe('feeStructure', () => {
      it('answers the Fee Structure row whole, as stored and plain', async () => {
        await harness.seed({ feerates: [FEE_ROW] });

        const fee = await port.feeStructure();

        expectPlainRow(fee);
        expect(fee).toStrictEqual(FEE_ROW);
      });

      it('answers null when no Fee Structure is stored', async () => {
        await expect(port.feeStructure()).resolves.toBeNull();
      });

      it('answers undefined, and reads nothing, when built with no FeeRate model', async () => {
        await harness.seed({ feerates: [FEE_ROW] });

        await expect(
          harness.port({ feeRate: false }).feeStructure(),
        ).resolves.toBeUndefined();
      });

      it('rejects with the store error when the store is down', async () => {
        await expect(harness.brokenPort().feeStructure()).rejects.toMatchObject(
          harness.storeError('read'),
        );
      });
    });

    describe('memberRateRows', () => {
      it('answers every offer with the id, from every source, with only its id, source and member rate', async () => {
        const involve = offer(1);
        const optimise = offer(2, { source: 'optimise', commission_store: 4 });
        await harness.seed({
          offers: [
            offer(3, { offer_id: 11, commission_store: 9 }),
            involve,
            offer(4, { offer_id: '10', source: 'impact' }),
            optimise,
          ],
        });

        const rows = await port.memberRateRows(10);

        expectPlainRow(rows);
        const fields = ['_id', 'offer_id', 'source', 'commission_store'];
        expect(
          [...rows].sort((a, b) =>
            String(a.source).localeCompare(String(b.source)),
          ),
        ).toStrictEqual([only(involve, fields), only(optimise, fields)]);
      });

      it('answers a legacy offer stored with no source, one with a null source, and a member rate stored as text, each as stored', async () => {
        const noSource = legacyOffer(0x20, { commission_store: '6%' });
        const nullSource = offer(0x21, {
          offer_id: 13,
          source: null,
          commission_store: 7,
        });
        await harness.seed({
          offers: [
            legacyOffer(0x22, { offer_id: 11, commission_store: 9 }),
            noSource,
            offer(0x23, { offer_id: 14, source: null, commission_store: 8 }),
            nullSource,
          ],
        });

        const fields = ['_id', 'offer_id', 'source', 'commission_store'];
        await expect(port.memberRateRows(10)).resolves.toStrictEqual([
          only(noSource, fields),
        ]);
        await expect(port.memberRateRows(13)).resolves.toStrictEqual([
          only(nullSource, fields),
        ]);
      });

      it('answers an empty list for an id no offer has', async () => {
        await harness.seed({ offers: [offer(5)] });

        await expect(port.memberRateRows(12)).resolves.toStrictEqual([]);
      });

      it('rejects with the store error when the store is down', async () => {
        await expect(
          harness.brokenPort().memberRateRows(10),
        ).rejects.toMatchObject(harness.storeError('read'));
      });
    });

    describe.each([
      {
        method: 'stampUpsizeOnce' as const,
        guard: 'upsize_window_matched',
        decided: {
          upsize_window_matched: false,
          upsize_snapshot_at: OLD_STAMP_AT,
        },
        nulled: { upsize_window_matched: null },
        stamp: (p: ConversionTermsStorePort, id: unknown, n: number) =>
          p.stampUpsizeOnce(id, upsizeSnapshot(n)),
        written: (n: number): Row => ({ ...upsizeSnapshot(n) }),
      },
      {
        method: 'stampTermsOnce' as const,
        guard: 'terms_fee_percent',
        decided: { terms_fee_percent: 20, terms_snapshot_at: OLD_STAMP_AT },
        nulled: { terms_fee_percent: null },
        stamp: (p: ConversionTermsStorePort, id: unknown, n: number) =>
          p.stampTermsOnce(id, termsSnapshot(30, n)),
        written: (n: number): Row => ({ ...termsSnapshot(30, n) }),
      },
    ])('$method', ({ guard, decided, nulled, stamp, written }) => {
      it('sets the snapshot and updatedAt on the row with that _id only, and answers true', async () => {
        const target = order(0xd1);
        const neighbour = order(0xd0);
        await harness.seed({ conversions: [neighbour, target] });

        const from = Date.now();
        await expect(stamp(port, oid(0xd1), 610)).resolves.toBe(true);
        const to = Date.now();

        const { updatedAt, ...after } = (await storedRow(harness, oid(0xd1)))!;
        const before: Row = { ...target };
        delete before.updatedAt;
        expect(after).toStrictEqual({ ...before, ...written(610) });
        expectWrittenBetween(updatedAt, from, to);
        expect(await storedRow(harness, oid(0xd0))).toStrictEqual(neighbour);
      });

      it(`answers false and leaves a decided row as it was (the ${guard} guard)`, async () => {
        const target = order(0xd2, decided);
        await harness.seed({ conversions: [target] });

        await expect(stamp(port, oid(0xd2), 610)).resolves.toBe(false);

        expect(await storedRow(harness, oid(0xd2))).toStrictEqual(target);
      });

      it(`answers false and leaves a row whose ${guard} is stored as null as it was`, async () => {
        const target = order(0xd3, nulled);
        await harness.seed({ conversions: [target] });

        await expect(stamp(port, oid(0xd3), 610)).resolves.toBe(false);

        expect(await storedRow(harness, oid(0xd3))).toStrictEqual(target);
      });

      it('stamps the same request sent twice once (idempotency)', async () => {
        await harness.seed({ conversions: [order(0xd4)] });

        await expect(stamp(port, oid(0xd4), 610)).resolves.toBe(true);
        const once = await storedRow(harness, oid(0xd4));
        await expect(stamp(port, oid(0xd4), 610)).resolves.toBe(false);

        expect(await storedRow(harness, oid(0xd4))).toStrictEqual(once);
        expect(once).toMatchObject(written(610));
      });

      it('two workers stamping one row at once leave only the winning stamp (two-worker race)', async () => {
        await harness.seed({ conversions: [order(0xd5), order(0xd6)] });
        // Warm the pool: two reads at once, so the race below is two connections.
        await Promise.all([
          harness.port().readUpsizeRow({ conversion_id: 7100 + 0xd6 }),
          harness.port().readUpsizeRow({ conversion_id: 7100 + 0xd6 }),
        ]);

        const answers = await Promise.all([
          stamp(harness.port(), oid(0xd5), 610),
          stamp(harness.port(), oid(0xd5), 820),
        ]);

        expect([...answers].sort()).toEqual([false, true]);
        const winner = answers[0] ? 610 : 820;
        expect(await storedRow(harness, oid(0xd5))).toMatchObject(
          written(winner),
        );
      });

      it('answers false and stores nothing when no row has the _id, or only its hex as a string _id', async () => {
        const textId = order(0xd8, { _id: oid(0xd7).toHexString() });
        await harness.seed({ conversions: [textId] });

        await expect(stamp(port, oid(0xd7), 610)).resolves.toBe(false);

        expect(await harness.storedConversions()).toStrictEqual([textId]);
      });

      it('rejects with the store error when the store is down', async () => {
        await expect(
          stamp(harness.brokenPort(), oid(0xd9), 610),
        ).rejects.toMatchObject(harness.storeError('write'));
      });
    });

    describe('D11: every money vector the stamps store reads back to its minor unit', () => {
      const vectors = moneyVectors();

      it('covers the 2- and 6-decimal groups of the rule', () => {
        expect(vectors.length).toBeGreaterThanOrEqual(50);
        expect(new Set(vectors.map((vector) => vector.scale))).toEqual(
          new Set([2, 6]),
        );
      });

      it('stores each cap and rate as the same double, so its minor units are the vector', async () => {
        const amounts = vectors.map((vector) => Number(vector.input));
        await harness.seed({
          conversions: amounts.map((_, i) => order(0x1000 + i)),
        });

        for (const [i, amount] of amounts.entries()) {
          await port.stampUpsizeOnce(oid(0x1000 + i), upsizeSnapshot(amount));
          await port.stampTermsOnce(oid(0x1000 + i), {
            terms_fee_percent: amount,
            terms_max_cap: amount,
            terms_member_rate: amount,
            terms_snapshot_at: NOW,
          });
        }

        const mismatches: string[] = [];
        for (const [i, vector] of vectors.entries()) {
          const address = { conversion_id: 7100 + 0x1000 + i };
          const upsize = await port.readUpsizeRow(address);
          const terms = await port.readTermsRow(address);
          const read: Array<[string, unknown]> = [
            ['upsize_max_cap_snapshot', upsize?.upsize_max_cap_snapshot],
            ['terms_fee_percent', terms?.terms_fee_percent],
            ['terms_max_cap', terms?.terms_max_cap],
            ['terms_member_rate', terms?.terms_member_rate],
          ];
          for (const [what, value] of read) {
            const same =
              typeof value === 'number' &&
              Object.is(value, amounts[i]) &&
              minorOf(value, vector.scale) === vector.minor;
            if (!same) {
              mismatches.push(
                `${vector.group} ${vector.input} ${what}: ${String(value)}`,
              );
            }
          }
        }
        expect(mismatches).toEqual([]);
      });
    });

    describe('the stamps on the port', () => {
      // The terms stamp's Max cap reads UPSIZE_MAX_CAP_ENFORCE_FROM from the
      // process: cleared for each case and put back after it, so a shell
      // that exports it cannot change the cap these cases expect.
      let savedUpsizeEnforceFrom: string | undefined;
      beforeEach(() => {
        savedUpsizeEnforceFrom = process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
        delete process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
      });
      afterEach(() => {
        if (savedUpsizeEnforceFrom === undefined) {
          delete process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
        } else {
          process.env.UPSIZE_MAX_CAP_ENFORCE_FROM = savedUpsizeEnforceFrom;
        }
      });

      const upsize = (p: ConversionTermsStorePort, row: Row, at = NOW) =>
        stampUpsizeMaxCapSnapshot(
          {
            store: p,
            offerModel: harness.offerModel(),
            enforceFrom: ENFORCE_FROM,
            now: () => at,
          },
          payloadOf(row),
        );
      const terms = (p: ConversionTermsStorePort, row: Row, at = NOW) =>
        stampPurchaseTermsSnapshot(
          {
            store: p,
            offerModel: harness.offerModel(),
            cutoff: CUTOFF,
            historyFrom: null,
            now: () => at,
          },
          payloadOf(row),
          { firstStoredFrom: INGEST_STARTED },
        );

      it('the upsize stamp saves the cap of a purchase in the window once, then answers already_decided (idempotency)', async () => {
        const target = order(0xe1);
        await harness.seed({ conversions: [target], offers: [offer(6)] });

        await expect(upsize(port, target)).resolves.toBe('stamped');
        const once = await storedRow(harness, oid(0xe1));
        await expect(upsize(port, target)).resolves.toBe('already_decided');

        expect(once).toMatchObject({
          upsize_window_matched: true,
          upsize_max_cap_snapshot: 900,
          upsize_snapshot_at: NOW,
        });
        expect(await storedRow(harness, oid(0xe1))).toStrictEqual(once);
      });

      it('two upsize stamps of one order at once: one stamped, one already_decided, one decision stored (two-worker race)', async () => {
        const target = order(0xe2);
        await harness.seed({ conversions: [target], offers: [offer(7)] });
        const gate = twoPartyGate();
        // Each writer stamps its own time, so a second write is never a no-op.
        let answers: string[];
        try {
          answers = await Promise.all([
            upsize(
              heldAtTheWrite(harness.port(), 'stampUpsizeOnce', gate),
              target,
              NOW,
            ),
            upsize(
              heldAtTheWrite(harness.port(), 'stampUpsizeOnce', gate),
              target,
              LATER,
            ),
          ]);
        } finally {
          gate.close();
        }
        expect([...answers].sort()).toEqual(['already_decided', 'stamped']);
        expect(await storedRow(harness, oid(0xe2))).toMatchObject({
          upsize_window_matched: true,
          upsize_max_cap_snapshot: 900,
          upsize_snapshot_at: answers[0] === 'stamped' ? NOW : LATER,
        });
      });

      it('the terms stamp saves the Fee Structure %, the cap and the member rate once, then answers already_decided (idempotency)', async () => {
        const target = order(0xe3, { createdAt: SEEDED_AT });
        await harness.seed({
          conversions: [target],
          offers: [
            offer(8),
            offer(9, { source: 'optimise', commission_store: 4 }),
          ],
          feerates: [FEE_ROW],
        });

        await expect(terms(port, target)).resolves.toBe('stamped');
        const once = await storedRow(harness, oid(0xe3));
        await expect(terms(port, target)).resolves.toBe('already_decided');

        expect(once).toMatchObject({
          terms_fee_percent: 30,
          terms_max_cap: 500,
          terms_member_rate: 2.5,
          terms_snapshot_at: NOW,
        });
        expect(await storedRow(harness, oid(0xe3))).toStrictEqual(once);
      });

      it('two terms stamps of one order at once: one stamped, one already_decided, one set of terms stored (two-worker race)', async () => {
        const target = order(0xe4);
        await harness.seed({
          conversions: [target],
          offers: [offer(10)],
          feerates: [FEE_ROW],
        });
        const gate = twoPartyGate();
        // Each writer stamps its own time, so a second write is never a no-op.
        let answers: string[];
        try {
          answers = await Promise.all([
            terms(
              heldAtTheWrite(harness.port(), 'stampTermsOnce', gate),
              target,
              NOW,
            ),
            terms(
              heldAtTheWrite(harness.port(), 'stampTermsOnce', gate),
              target,
              LATER,
            ),
          ]);
        } finally {
          gate.close();
        }
        expect([...answers].sort()).toEqual(['already_decided', 'stamped']);
        expect(await storedRow(harness, oid(0xe4))).toMatchObject({
          terms_fee_percent: 30,
          terms_max_cap: 500,
          terms_snapshot_at: answers[0] === 'stamped' ? NOW : LATER,
        });
      });

      it('both stamps save a new purchase stored as approved, as they save a pending one', async () => {
        const forUpsize = order(0xea, { conversion_status: 'approved' });
        const forTerms = order(0xeb, { conversion_status: 'approved' });
        await harness.seed({
          conversions: [forUpsize, forTerms],
          offers: [offer(14)],
          feerates: [FEE_ROW],
        });

        await expect(upsize(port, forUpsize)).resolves.toBe('stamped');
        await expect(terms(port, forTerms)).resolves.toBe('stamped');

        expect(await storedRow(harness, oid(0xea))).toMatchObject({
          conversion_status: 'approved',
          upsize_window_matched: true,
          upsize_max_cap_snapshot: 900,
          upsize_snapshot_at: NOW,
        });
        expect(await storedRow(harness, oid(0xeb))).toMatchObject({
          conversion_status: 'approved',
          terms_fee_percent: 30,
          terms_max_cap: 500,
          terms_member_rate: 2.5,
          terms_snapshot_at: NOW,
        });
      });

      it('the terms stamp saves the member rate of a legacy offer stored with no source, read from its text, and not an Optimise rate of the same id', async () => {
        const target = order(0xec);
        await harness.seed({
          conversions: [target],
          offers: [
            offer(15, { source: 'optimise', commission_store: 4 }),
            legacyOffer(16, { commission_store: '6%' }),
          ],
          feerates: [FEE_ROW],
        });

        await expect(terms(port, target)).resolves.toBe('stamped');

        expect(await storedRow(harness, oid(0xec))).toMatchObject({
          terms_fee_percent: 30,
          terms_max_cap: 500,
          terms_member_rate: 6,
          terms_snapshot_at: NOW,
        });
      });

      it('the terms stamp on a store with no FeeRate model answers fee_missing and writes nothing', async () => {
        const target = order(0xe5);
        await harness.seed({
          conversions: [target],
          offers: [offer(11)],
          feerates: [FEE_ROW],
        });

        await expect(
          terms(harness.port({ feeRate: false }), target),
        ).resolves.toBe('fee_missing');

        expect(await storedRow(harness, oid(0xe5))).toStrictEqual(target);
      });

      it('a store that is down rejects both stamps with its own error', async () => {
        const target = order(0xe6);
        await expect(
          upsize(harness.brokenPort(), target),
        ).rejects.toMatchObject(harness.storeError('read'));
        await expect(terms(harness.brokenPort(), target)).rejects.toMatchObject(
          harness.storeError('read'),
        );
      });
    });
  });
}

/** One command the adapter handed the collection, in the shape it was sent. */
export type SentCommand = {
  collection: string;
  op: 'findOne' | 'find' | 'updateOne';
  filter: Row;
  projection?: Row;
  update?: Row;
  /** The options argument as the collection got it: `{}` when the adapter sent none. */
  options: Row;
};

export type MongoConversionTermsStoreAdapterHarness =
  ConversionTermsStoreHarness & {
    /** The commands sent since the last `reset`, in order. */
    sent(): SentCommand[];
  };

/**
 * What the MongoDB adapter sends, beyond what the port promises: main's
 * filter, projection and `$set` keys in main's order (#6405 Part 34a, PR A
 * pins the same in the recordings' key-order test). Runs on both legs.
 */
export function describeMongoConversionTermsStoreAdapter(
  label: string,
  makeHarness: () => MongoConversionTermsStoreAdapterHarness,
): void {
  describe(`MongoConversionTermsStoreAdapter wire (${label})`, () => {
    const harness = makeHarness();

    beforeEach(async () => {
      await harness.reset();
    });

    const keys = (row: Row | undefined) => Object.keys(row ?? {});

    /** A read hands the driver its projection and nothing else: no maxTimeMS, hint, collation, sort or session. */
    const expectOptionsAreOnlyTheProjection = (read: SentCommand) => {
      expect(keys(read.options)).toEqual(['projection']);
      expect(read.options.projection).toStrictEqual(read.projection);
    };

    it('reads the upsize row with the filter and projection of main, keys in order', async () => {
      await harness.port().readUpsizeRow({
        source: 'accesstrade',
        provider_account: 'acct-b',
        provider_conversion_id: 'AT-1',
      });

      const [read] = harness.sent();
      expect(read).toMatchObject({ collection: 'conversions', op: 'findOne' });
      expect(keys(read.filter)).toEqual([
        'source',
        'provider_account',
        'provider_conversion_id',
      ]);
      expect(read.filter).toStrictEqual({
        source: 'accesstrade',
        provider_account: 'acct-b',
        provider_conversion_id: 'AT-1',
      });
      expect(keys(read.projection)).toEqual([...UPSIZE_FIELDS]);
      expectOptionsAreOnlyTheProjection(read);
    });

    it('reads the terms row with the filter and projection of main, keys in order', async () => {
      await harness.port().readTermsRow({ conversion_id: 7101 });

      const [read] = harness.sent();
      expect(read).toMatchObject({ collection: 'conversions', op: 'findOne' });
      // Exactly main's filter: an added clause (a status, say) fails here.
      expect(read.filter).toStrictEqual({ conversion_id: 7101 });
      expect(keys(read.projection)).toEqual([...TERMS_FIELDS]);
      expectOptionsAreOnlyTheProjection(read);
    });

    it('reads the member rate rows by offer id with the filter and projection of main, keys in order', async () => {
      await harness.port().memberRateRows(10);

      const [read] = harness.sent();
      expect(read).toMatchObject({ collection: 'offers', op: 'find' });
      // Exactly main's filter: an added clause (a source, say) fails here.
      expect(read.filter).toStrictEqual({ offer_id: 10 });
      expect(keys(read.projection)).toEqual([
        'offer_id',
        'source',
        'commission_store',
      ]);
      expectOptionsAreOnlyTheProjection(read);
    });

    it('answers the member rate rows in the order the read of main answers them, as the stamp takes the first that matches', async () => {
      // A legacy row with no source and an Involve row both match an Involve
      // purchase, with different rates: the order decides the saved rate.
      await harness.seed({
        offers: [
          legacyOffer(0x30, { commission_store: 6 }),
          offer(0x31, { source: 'optimise', commission_store: 4 }),
          offer(0x32, { commission_store: 2.5 }),
        ],
      });
      const mains = await harness
        .offerModel()
        .find({ offer_id: 10 }, { offer_id: 1, source: 1, commission_store: 1 })
        .lean();
      expect(
        mains.map((row) => String((row as Row).commission_store)).sort(),
      ).toEqual(['2.5', '4', '6']);

      await expect(harness.port().memberRateRows(10)).resolves.toStrictEqual(
        mains,
      );
    });

    it('reads the Fee Structure with an empty filter and no projection', async () => {
      await harness.port().feeStructure();

      const [read] = harness.sent();
      expect(read).toMatchObject({ collection: 'feerates', op: 'findOne' });
      expect(read.filter).toStrictEqual({});
      expect(read.projection).toBeUndefined();
      expect(read.options).toStrictEqual({});
    });

    it('sends no command when built with no FeeRate model', async () => {
      await harness.seed({ feerates: [FEE_ROW] });

      await expect(
        harness.port({ feeRate: false }).feeStructure(),
      ).resolves.toBeUndefined();

      expect(harness.sent()).toStrictEqual([]);
    });

    it.each([
      [
        'stampUpsizeOnce',
        'upsize_window_matched',
        (port: ConversionTermsStorePort) =>
          port.stampUpsizeOnce(oid(0xf1), upsizeSnapshot(900)),
        [
          'upsize_window_matched',
          'upsize_max_cap_snapshot',
          'upsize_snapshot_at',
        ],
      ],
      [
        'stampTermsOnce',
        'terms_fee_percent',
        (port: ConversionTermsStorePort) =>
          port.stampTermsOnce(oid(0xf1), termsSnapshot(30, 500)),
        [
          'terms_fee_percent',
          'terms_max_cap',
          'terms_member_rate',
          'terms_snapshot_at',
        ],
      ],
    ] as const)(
      '%s guards on _id then %s and sets only the snapshot and updatedAt, keys in order',
      async (_method, guard, write, fields) => {
        await write(harness.port());

        const [sent] = harness.sent();
        expect(sent).toMatchObject({
          collection: 'conversions',
          op: 'updateOne',
        });
        expect(keys(sent.filter)).toEqual(['_id', guard]);
        expect(sent.filter[guard]).toStrictEqual({ $exists: false });
        expect(keys(sent.update)).toEqual(['$set']);
        expect(keys(sent.update?.$set as Row)).toEqual([
          ...fields,
          'updatedAt',
        ]);
        expect(sent.options).toStrictEqual({});
      },
    );
  });
}
