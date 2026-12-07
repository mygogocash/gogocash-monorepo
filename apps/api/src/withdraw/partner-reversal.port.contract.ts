import { readFileSync } from 'node:fs';
import path from 'node:path';

import { cutMoneyToMinor } from '@gogocash/contracts';
import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import {
  PARTNER_REVERSAL_LINE_IDENTITY_MISMATCH,
  PARTNER_REVERSAL_LINE_STORE_MISSING,
  type PartnerReversalPort,
} from './partner-reversal.port';

/**
 * The contract every `PartnerReversalPort` adapter keeps (#6405 Part 34b,
 * PR B), written against the port only. `partner-reversal.port.contract.fake.spec.ts`
 * runs it in CI on the MongoDB adapter over in-memory models, and
 * `partner-reversal.port.contract.mongo.spec.ts` on a real replica set (the
 * authority). Data is synthetic.
 *
 * Each filter condition has a decoy that differs from the answered row in
 * that condition alone. Every method rejects on a store that is down, never
 * answers null, an empty index or `'unchanged'` for it. Each method that
 * takes a token is shown to read or write inside the run: it sees a row the
 * run stored, which a call without the token does not see before the commit.
 *
 * The line write and the marker writes are money writes (a take-back line is
 * a `walletadjustments` debit), so they are checked for their replay (the
 * same request twice changes state once), two calls at once, a run that
 * fails after them (nothing stays), a rival that wins between the read and
 * the create (outside a run: `'existed'`; inside one: `DuplicateKeyError`,
 * the token spoiled, nothing stays), and every 2-decimal money vector stored
 * and read back as the same double. A token a duplicate key spoiled rejects
 * every call, one with nothing to read or without its store included, and a
 * merge-link loader taken before the duplicate. Every row a read answers is
 * plain (`expectPlainRow`).
 */

type Row = Record<string, unknown>;

export type PartnerReversalStoreKind =
  'conversions' | 'offers' | 'feeRates' | 'walletAdjustments' | 'users';

/** The optional stores a port can be built without. */
export type PartnerReversalOptionalStore =
  'walletAdjustments' | 'feeRates' | 'users';

export interface PartnerReversalContractHarness {
  /** The port over every store. */
  port(): PartnerReversalPort;
  /** The port built without one optional store. */
  portWithout(store: PartnerReversalOptionalStore): PartnerReversalPort;
  /** A port whose every store fails each read and write; optionally without one store. */
  brokenPort(without?: PartnerReversalOptionalStore): PartnerReversalPort;
  /**
   * A port whose next line `create` meets `rival` first: the rival is stored
   * with the call's own options (in the same run when the call has a token,
   * committed otherwise), then the create meets the unique key.
   */
  racedPort(rival: Row): PartnerReversalPort;
  /**
   * A port whose line lookups work and whose line `create` rejects with
   * `failure` itself: the store fails after the lookup found nothing.
   */
  failingCreatePort(failure: Error): PartnerReversalPort;
  /** The transaction port of the same store. */
  transactions(): TransactionPort;
  /** Empties every collection. */
  reset(): Promise<void>;
  /** Stores rows as given, committed, outside the port. */
  store(kind: PartnerReversalStoreKind, ...rows: Row[]): Promise<void>;
  /** Stores rows as given inside the run of `tx`, outside the port. */
  storeInRun(
    tx: TransactionToken,
    kind: PartnerReversalStoreKind,
    ...rows: Row[]
  ): Promise<void>;
  /** The committed rows of one collection, as stored. */
  stored(kind: PartnerReversalStoreKind): Promise<Row[]>;
}

const oid = (hex: string) => new Types.ObjectId(hex);
const MEMBER = oid('6405b3400000000000000a01');
const KEPT = oid('6405b3400000000000000a02');
const OTHER_MEMBER = oid('6405b3400000000000000a03');
const ORDER = oid('6405b3400000000000000c01');
const OTHER_ORDER = oid('6405b3400000000000000c02');
const OPEN_AT = new Date('2026-12-06T03:04:05.000Z');
const EARLIER = new Date('2026-12-01T01:00:00.000Z');

const KEY = `partner-reversal:${ORDER.toHexString()}:1:take_back`;
const OTHER_KEY = `partner-reversal:${ORDER.toHexString()}:2:take_back`;

/** A stored order with its marker fields as given. */
function order(id: Types.ObjectId, extra: Row = {}): Row {
  return {
    _id: id,
    conversion_id: 9001,
    source: 'involve',
    user_id: MEMBER,
    payout: 120.5,
    conversion_status: 'approved',
    note_not_in_schema: 'kept as stored',
    ...extra,
  };
}

/** A take-back line document, as the helper builds one. */
function lineDoc(extra: Row = {}): Row {
  return {
    user_id: MEMBER,
    type: 'debit',
    amount: 12.34,
    currency: 'THB',
    reason: 'Brand notice: Order was cancelled or returned',
    partner_reversal: {
      kind: 'take_back',
      conversion_object_id: ORDER,
      conversion_id: '9001',
      source: 'involve',
      episode: 1,
      partner_status: 'rejected',
      reason_type: 'cancelled_or_returned',
      brand: 'Brand',
    },
    admin_id: 'system:partner-reversal',
    admin_name: 'Partner notice (automatic)',
    idempotency_key: KEY,
    idempotency_effect_hash: 'a'.repeat(64),
    ...extra,
  };
}

/** A line stored outside the port. */
function storedLine(id: string, extra: Row = {}): Row {
  return { _id: oid(id), ...lineDoc(), ...extra };
}

type Vector = { input: string; minor?: number; listed?: unknown };

/**
 * The 2-decimal money vectors a line can hold: the schema's amount range, at
 * least 0.000001 and at most 100,000,000. A vector the cut takes to zero minor
 * units (0.009999994) is in range and stays in.
 */
function lineMoneyVectors(): Array<{ amount: number; minor: number }> {
  const file = JSON.parse(
    readFileSync(
      path.join(
        __dirname,
        '../../../../packages/contracts/src/money-vectors.json',
      ),
      'utf8',
    ),
  ) as { groups: Array<{ scale: number; vectors: Vector[] }> };
  return file.groups
    .filter((group) => group.scale === 2)
    .flatMap((group) => group.vectors)
    .filter(
      (vector) =>
        !vector.listed &&
        typeof vector.minor === 'number' &&
        Number(vector.input) >= 0.000001 &&
        Number(vector.input) <= 100_000_000,
    )
    .map((vector) => ({
      amount: Number(vector.input),
      minor: vector.minor as number,
    }));
}

/** The marker fields of the stored order `id`. */
async function markerOf(
  h: PartnerReversalContractHarness,
  id: Types.ObjectId,
): Promise<Row> {
  const row = (await h.stored('conversions')).find((stored) =>
    (stored._id as Types.ObjectId).equals(id),
  );
  if (!row) throw new Error('the order is not stored');
  return {
    open_at: row.partner_reversal_open_at,
    count: row.partner_reversal_count,
    payout: row.payout,
  };
}

const ANSWERED = Symbol('answered instead of failing');
/** What a call fails with; a call that answers returns a marker no `expect` accepts. */
async function failureOf(call: () => unknown): Promise<unknown> {
  try {
    await call();
  } catch (error) {
    return error;
  }
  return ANSWERED;
}

/** Awaits a read's answer, asserts it is a plain row, and answers it. */
async function plain<T>(answer: T | Promise<T>): Promise<T> {
  const row = await answer;
  expectPlainRow(row);
  return row;
}

/** A store failure the port must hand back as it is. */
class StoreRefused extends Error {
  readonly code = 'STORE_REFUSED';
  constructor() {
    super('the store refused the write');
  }
}

class RunFailed extends Error {
  constructor() {
    super('the run failed after its writes');
  }
}

export function describePartnerReversalPortContract(
  name: string,
  harness: () => PartnerReversalContractHarness,
): void {
  describe(`PartnerReversalPort contract: ${name}`, () => {
    let h: PartnerReversalContractHarness;
    let port: PartnerReversalPort;
    beforeEach(async () => {
      h = harness();
      await h.reset();
      port = h.port();
    });

    const inRun = <T>(work: (tx: TransactionToken) => Promise<T>) =>
      h.transactions().run(work);

    describe('findOrderRow', () => {
      it('answers the Involve order stored under the notice conversion_id, lean and as stored, and no row of another id', async () => {
        await h.store(
          'conversions',
          order(ORDER),
          order(OTHER_ORDER, { conversion_id: 9002 }),
        );
        await expect(
          plain(
            port.findOrderRow(null, {
              conversion_id: 9001,
              source: 'involve',
              provider_conversion_id: 'not-read-for-involve',
            }),
          ),
        ).resolves.toEqual(order(ORDER));
      });

      it('reads an Involve notice by conversion_id alone, so a row of another network under that number is answered (the helper checks the network)', async () => {
        await h.store('conversions', order(ORDER, { source: 'optimise' }));
        await expect(
          plain(port.findOrderRow(null, { conversion_id: 9001 })),
        ).resolves.toEqual(order(ORDER, { source: 'optimise' }));
      });

      it('reads any other network by its canonical address, and no row that differs in its source, account or id alone', async () => {
        const address = {
          source: 'optimise',
          provider_account: 'acct-1',
          provider_conversion_id: 'OPT-77',
        };
        await h.store(
          'conversions',
          order(oid('6405b3400000000000000c11'), {
            ...address,
            source: 'accesstrade',
          }),
          order(oid('6405b3400000000000000c12'), {
            ...address,
            provider_account: 'acct-2',
          }),
          order(oid('6405b3400000000000000c13'), {
            ...address,
            provider_conversion_id: 'OPT-78',
          }),
          order(ORDER, { ...address, conversion_id: 77 }),
        );
        await expect(
          plain(
            port.findOrderRow(null, {
              conversion_id: 77,
              source: ' Optimise ',
              provider_account: 'acct-1',
              provider_conversion_id: 'OPT-77',
            }),
          ),
        ).resolves.toEqual(order(ORDER, { ...address, conversion_id: 77 }));
      });

      it('answers null when no order is stored under the notice', async () => {
        await h.store('conversions', order(ORDER));
        await expect(
          port.findOrderRow(null, { conversion_id: 9999 }),
        ).resolves.toBeNull();
      });

      it('refuses a notice with no provider identity before any read', async () => {
        await expect(
          h.brokenPort().findOrderRow(null, { source: 'involve' }),
        ).rejects.toBeInstanceOf(BadRequestException);
      });

      it('reads inside the run: it sees an order the run stored, which a read outside the run does not', async () => {
        await inRun(async (tx) => {
          await h.storeInRun(tx, 'conversions', order(ORDER));
          await expect(
            plain(port.findOrderRow(tx, { conversion_id: 9001 })),
          ).resolves.toEqual(order(ORDER));
          await expect(
            port.findOrderRow(null, { conversion_id: 9001 }),
          ).resolves.toBeNull();
        });
      });

      it('rejects on a failing store instead of answering null', async () => {
        await expect(
          h.brokenPort().findOrderRow(null, { conversion_id: 9001 }),
        ).rejects.toThrow();
      });
    });

    describe('openMarker', () => {
      it('opens episode 1 on an order with no marker and no count, with the date given, and answers changed', async () => {
        // The decoy is a fresh order stored first: a write that ignores the
        // _id would open it instead.
        await h.store('conversions', order(OTHER_ORDER), order(ORDER));
        await expect(port.openMarker(null, ORDER, 1, OPEN_AT)).resolves.toBe(
          'changed',
        );
        expect(await markerOf(h, ORDER)).toEqual({
          open_at: OPEN_AT,
          count: 1,
          payout: 120.5,
        });
        expect(await markerOf(h, OTHER_ORDER)).toEqual({
          open_at: undefined,
          count: undefined,
          payout: 120.5,
        });
      });

      it('opens episode 2 only on a closed order whose count is 1, and leaves another closed order with count 1 stored first as it is', async () => {
        await h.store(
          'conversions',
          order(OTHER_ORDER, { partner_reversal_count: 1 }),
          order(ORDER, { partner_reversal_count: 1 }),
        );
        await expect(port.openMarker(null, ORDER, 2, OPEN_AT)).resolves.toBe(
          'changed',
        );
        expect(await markerOf(h, ORDER)).toEqual({
          open_at: OPEN_AT,
          count: 2,
          payout: 120.5,
        });
        expect(await markerOf(h, OTHER_ORDER)).toEqual({
          open_at: undefined,
          count: 1,
          payout: 120.5,
        });
      });

      it('leaves an order whose take-back is open as it is, and answers unchanged', async () => {
        await h.store(
          'conversions',
          order(ORDER, {
            partner_reversal_open_at: EARLIER,
            partner_reversal_count: 1,
          }),
        );
        await expect(port.openMarker(null, ORDER, 2, OPEN_AT)).resolves.toBe(
          'unchanged',
        );
        expect(await markerOf(h, ORDER)).toEqual({
          open_at: EARLIER,
          count: 1,
          payout: 120.5,
        });
      });

      it('refuses a stale episode: episode 1 on an order with a count, and episode 3 on a count of 1', async () => {
        await h.store(
          'conversions',
          order(ORDER, { partner_reversal_count: 1 }),
        );
        await expect(port.openMarker(null, ORDER, 1, OPEN_AT)).resolves.toBe(
          'unchanged',
        );
        await expect(port.openMarker(null, ORDER, 3, OPEN_AT)).resolves.toBe(
          'unchanged',
        );
        expect(await markerOf(h, ORDER)).toEqual({
          open_at: undefined,
          count: 1,
          payout: 120.5,
        });
      });

      it('changes the order once when two calls open the same episode at once', async () => {
        await h.store('conversions', order(ORDER));
        const outcomes = await Promise.all([
          port.openMarker(null, ORDER, 1, OPEN_AT),
          port.openMarker(null, ORDER, 1, EARLIER),
        ]);
        expect([...outcomes].sort()).toEqual(['changed', 'unchanged']);
        const marker = await markerOf(h, ORDER);
        expect(marker.count).toBe(1);
        expect(marker.open_at).toEqual(
          outcomes[0] === 'changed' ? OPEN_AT : EARLIER,
        );
      });

      it('writes inside the run: an order the run stored is opened, the commit keeps it, and a fresh order stored first stays as it is', async () => {
        await h.store('conversions', order(OTHER_ORDER));
        await inRun(async (tx) => {
          await h.storeInRun(tx, 'conversions', order(ORDER));
          await expect(port.openMarker(tx, ORDER, 1, OPEN_AT)).resolves.toBe(
            'changed',
          );
        });
        expect(await markerOf(h, ORDER)).toEqual({
          open_at: OPEN_AT,
          count: 1,
          payout: 120.5,
        });
        expect(await markerOf(h, OTHER_ORDER)).toEqual({
          open_at: undefined,
          count: undefined,
          payout: 120.5,
        });
      });

      it('rejects on a failing store instead of answering unchanged', async () => {
        await expect(
          h.brokenPort().openMarker(null, ORDER, 1, OPEN_AT),
        ).rejects.toThrow();
      });
    });

    describe('closeMarker', () => {
      it('closes the open episode: the open time goes, the count stays, and answers changed; another order open under the same episode, stored first, stays open', async () => {
        await h.store(
          'conversions',
          order(OTHER_ORDER, {
            partner_reversal_open_at: OPEN_AT,
            partner_reversal_count: 2,
          }),
          order(ORDER, {
            partner_reversal_open_at: EARLIER,
            partner_reversal_count: 2,
          }),
        );
        await expect(port.closeMarker(null, ORDER, 2)).resolves.toBe('changed');
        expect(await markerOf(h, ORDER)).toEqual({
          open_at: undefined,
          count: 2,
          payout: 120.5,
        });
        expect(await markerOf(h, OTHER_ORDER)).toEqual({
          open_at: OPEN_AT,
          count: 2,
          payout: 120.5,
        });
      });

      it('changes the order once when two calls close the same open episode at once, in fresh rounds: one answers changed, one unchanged, the open time goes and the count stays', async () => {
        for (let round = 0; round < 12; round += 1) {
          await h.reset();
          await h.store(
            'conversions',
            order(OTHER_ORDER, {
              partner_reversal_open_at: OPEN_AT,
              partner_reversal_count: 1,
            }),
            order(ORDER, {
              partner_reversal_open_at: EARLIER,
              partner_reversal_count: 1,
            }),
          );
          const outcomes = await Promise.all([
            port.closeMarker(null, ORDER, 1),
            port.closeMarker(null, ORDER, 1),
          ]);
          expect([...outcomes].sort()).toEqual(['changed', 'unchanged']);
          expect(await markerOf(h, ORDER)).toEqual({
            open_at: undefined,
            count: 1,
            payout: 120.5,
          });
          expect(await markerOf(h, OTHER_ORDER)).toEqual({
            open_at: OPEN_AT,
            count: 1,
            payout: 120.5,
          });
        }
      });

      it('leaves an order open under another episode, and a closed order, as they are', async () => {
        await h.store(
          'conversions',
          order(ORDER, {
            partner_reversal_open_at: EARLIER,
            partner_reversal_count: 2,
          }),
          order(OTHER_ORDER, { partner_reversal_count: 1 }),
        );
        await expect(port.closeMarker(null, ORDER, 1)).resolves.toBe(
          'unchanged',
        );
        await expect(port.closeMarker(null, OTHER_ORDER, 1)).resolves.toBe(
          'unchanged',
        );
        expect(await markerOf(h, ORDER)).toEqual({
          open_at: EARLIER,
          count: 2,
          payout: 120.5,
        });
        expect(await markerOf(h, OTHER_ORDER)).toEqual({
          open_at: undefined,
          count: 1,
          payout: 120.5,
        });
      });

      it('writes inside the run: an order the run opened is closed again, and another order open under the same episode, stored first, stays open', async () => {
        await h.store(
          'conversions',
          order(OTHER_ORDER, {
            partner_reversal_open_at: OPEN_AT,
            partner_reversal_count: 1,
          }),
        );
        await inRun(async (tx) => {
          await h.storeInRun(
            tx,
            'conversions',
            order(ORDER, {
              partner_reversal_open_at: EARLIER,
              partner_reversal_count: 1,
            }),
          );
          await expect(port.closeMarker(tx, ORDER, 1)).resolves.toBe('changed');
        });
        expect(await markerOf(h, ORDER)).toEqual({
          open_at: undefined,
          count: 1,
          payout: 120.5,
        });
        expect(await markerOf(h, OTHER_ORDER)).toEqual({
          open_at: OPEN_AT,
          count: 1,
          payout: 120.5,
        });
      });

      it('rejects on a failing store instead of answering unchanged', async () => {
        await expect(
          h.brokenPort().closeMarker(null, ORDER, 1),
        ).rejects.toThrow();
      });
    });

    describe('readFeeSingleton', () => {
      const fee = (hex: string, system: number) => ({
        _id: oid(hex),
        system,
        max_cap: 500,
        field_not_in_schema: 'kept',
      });

      it('answers the first fee record, lean and as stored, not the one stored after it', async () => {
        await h.store(
          'feeRates',
          fee('6405b3400000000000000f01', 20),
          fee('6405b3400000000000000f02', 35),
        );
        await expect(plain(port.readFeeSingleton(null))).resolves.toEqual(
          fee('6405b3400000000000000f01', 20),
        );
      });

      it('answers null when no fee record is stored', async () => {
        await expect(port.readFeeSingleton(null)).resolves.toBeNull();
      });

      it('answers null and reads nothing when built without the fee store', async () => {
        await h.store('feeRates', fee('6405b3400000000000000f01', 20));
        await expect(
          h.portWithout('feeRates').readFeeSingleton(null),
        ).resolves.toBeNull();
        await expect(
          h.brokenPort('feeRates').readFeeSingleton(null),
        ).resolves.toBeNull();
      });

      it('reads inside the run: it sees a fee record the run stored, which a read outside the run does not', async () => {
        await inRun(async (tx) => {
          await h.storeInRun(
            tx,
            'feeRates',
            fee('6405b3400000000000000f01', 20),
          );
          await expect(plain(port.readFeeSingleton(tx))).resolves.toEqual(
            fee('6405b3400000000000000f01', 20),
          );
          await expect(port.readFeeSingleton(null)).resolves.toBeNull();
        });
      });

      it('rejects on a failing store instead of answering null', async () => {
        await expect(h.brokenPort().readFeeSingleton(null)).rejects.toThrow();
      });
    });

    describe('readOfferMaxCaps', () => {
      const offer = (hex: string, extra: Row) => ({
        _id: oid(hex),
        offer_name: 'Shop',
        status: 'active',
        ...extra,
      });

      it('answers the cap fields of the offer each order joins, keyed by source and offer id, the other source apart', async () => {
        await h.store(
          'offers',
          offer('6405b3400000000000000d01', {
            offer_id: 501,
            source: 'involve',
            max_cap: 120,
            upsize_max_cap: 300,
            upsize_start_date: '2026-12-01',
            upsize_end_date: '2026-12-31',
          }),
          offer('6405b3400000000000000d02', {
            offer_id: 501,
            source: 'optimise',
            max_cap: 80,
          }),
          offer('6405b3400000000000000d03', {
            offer_id: 599,
            source: 'involve',
            max_cap: 1,
          }),
        );
        const index = await port.readOfferMaxCaps(null, [
          { offer_id: 501 },
          { offer_id: 501, source: 'optimise' },
        ]);
        expect([...index.keys()].sort()).toEqual([
          'involve\u0000501',
          'optimise\u0000501',
        ]);
        expect(index.get('involve\u0000501')).toEqual({
          max_cap: 120,
          upsize_max_cap: 300,
          upsize_start_date: '2026-12-01',
          upsize_end_date: '2026-12-31',
        });
        expect(index.get('optimise\u0000501')).toEqual({ max_cap: 80 });
        for (const caps of index.values()) expectPlainRow(caps);
      });

      it('keeps the first offer stored under a key: an offer with no source reads as Involve', async () => {
        await h.store(
          'offers',
          offer('6405b3400000000000000d01', {
            offer_id: 502,
            source: 'involve',
            max_cap: 10,
          }),
          offer('6405b3400000000000000d02', { offer_id: 502, max_cap: 99 }),
        );
        const index = await port.readOfferMaxCaps(null, [{ offer_id: 502 }]);
        expect(index.get('involve\u0000502')).toEqual({ max_cap: 10 });
        for (const caps of index.values()) expectPlainRow(caps);
      });

      it("reads an offer with no source as Involve when it is the only offer under the key, and takes its cap, not the other source's", async () => {
        await h.store(
          'offers',
          offer('6405b3400000000000000d11', { offer_id: 506, max_cap: 99 }),
          offer('6405b3400000000000000d12', {
            offer_id: 506,
            source: 'optimise',
            max_cap: 5,
          }),
          offer('6405b3400000000000000d13', { offer_id: 507, max_cap: 7 }),
        );
        const index = await port.readOfferMaxCaps(null, [{ offer_id: 506 }]);
        expect([...index.keys()].sort()).toEqual([
          'involve\u0000506',
          'optimise\u0000506',
        ]);
        expect(index.get('involve\u0000506')).toEqual({ max_cap: 99 });
        expect(index.get('optimise\u0000506')).toEqual({ max_cap: 5 });
        for (const caps of index.values()) expectPlainRow(caps);
      });

      it('reads nothing for manual orders, orders with no numeric offer id, and no orders', async () => {
        const broken = h.brokenPort();
        await expect(
          broken.readOfferMaxCaps(null, [
            { offer_id: 503, catalog_offer_source: 'manual' },
            { offer_id: 504, attribution_source: 'shop_detail_manual' },
            { offer_id: '505' },
          ]),
        ).resolves.toEqual(new Map());
        await expect(broken.readOfferMaxCaps(null, [])).resolves.toEqual(
          new Map(),
        );
      });

      it('reads inside the run: it sees an offer the run stored, which a read outside the run does not', async () => {
        await inRun(async (tx) => {
          await h.storeInRun(
            tx,
            'offers',
            offer('6405b3400000000000000d01', {
              offer_id: 501,
              source: 'involve',
              max_cap: 120,
            }),
          );
          const inside = await port.readOfferMaxCaps(tx, [{ offer_id: 501 }]);
          expect(inside.get('involve\u0000501')).toEqual({ max_cap: 120 });
          for (const caps of inside.values()) expectPlainRow(caps);
          await expect(
            port.readOfferMaxCaps(null, [{ offer_id: 501 }]),
          ).resolves.toEqual(new Map());
        });
      });

      it('rejects on a failing store instead of answering an empty index', async () => {
        await expect(
          h.brokenPort().readOfferMaxCaps(null, [{ offer_id: 501 }]),
        ).rejects.toThrow();
      });
    });

    describe('mergeLinkLoader', () => {
      it('reads an account merge link raw: its id and pointer only, as stored, and null for an unknown id', async () => {
        await h.store(
          'users',
          {
            _id: MEMBER,
            merged_into_user_id: KEPT,
            name: 'not projected',
          },
          { _id: KEPT, name: 'kept' },
        );
        const load = port.mergeLinkLoader(null);
        expect(load).not.toBeNull();
        await expect(plain(load!(MEMBER))).resolves.toEqual({
          _id: MEMBER,
          merged_into_user_id: KEPT,
        });
        await expect(plain(load!(KEPT))).resolves.toEqual({ _id: KEPT });
        await expect(load!(OTHER_MEMBER)).resolves.toBeNull();
      });

      it('keeps a pointer it cannot cast as stored (a text), so a broken link is never read as not merged', async () => {
        await h.store('users', {
          _id: MEMBER,
          merged_into_user_id: 'not an id',
        });
        await expect(
          plain(port.mergeLinkLoader(null)!(MEMBER)),
        ).resolves.toEqual({
          _id: MEMBER,
          merged_into_user_id: 'not an id',
        });
      });

      it('is null when built without the member store', () => {
        expect(h.portWithout('users').mergeLinkLoader(null)).toBeNull();
      });

      it('reads inside the run: it sees an account the run stored, which a read outside the run does not', async () => {
        await inRun(async (tx) => {
          await h.storeInRun(tx, 'users', {
            _id: MEMBER,
            merged_into_user_id: KEPT,
          });
          await expect(
            plain(port.mergeLinkLoader(tx)!(MEMBER)),
          ).resolves.toEqual({
            _id: MEMBER,
            merged_into_user_id: KEPT,
          });
          await expect(port.mergeLinkLoader(null)!(MEMBER)).resolves.toBeNull();
        });
      });

      it('rejects on a failing store instead of answering null', async () => {
        await expect(
          h.brokenPort().mergeLinkLoader(null)!(MEMBER),
        ).rejects.toThrow();
      });
    });

    describe('findLine', () => {
      it('answers the line with the key on the one owner, lean and as stored, and no line of another member or key', async () => {
        await h.store(
          'walletAdjustments',
          storedLine('6405b3400000000000000e01', { user_id: OTHER_MEMBER }),
          storedLine('6405b3400000000000000e02', {
            idempotency_key: OTHER_KEY,
          }),
          storedLine('6405b3400000000000000e03'),
        );
        await expect(
          plain(port.findLine(null, [MEMBER], KEY)),
        ).resolves.toEqual(storedLine('6405b3400000000000000e03'));
      });

      it('answers a line stored on the second of two owners, and no line of a third member with the key', async () => {
        await h.store(
          'walletAdjustments',
          storedLine('6405b3400000000000000e01', { user_id: OTHER_MEMBER }),
          storedLine('6405b3400000000000000e02', { user_id: MEMBER }),
        );
        await expect(
          plain(port.findLine(null, [KEPT, MEMBER], KEY)),
        ).resolves.toEqual(storedLine('6405b3400000000000000e02'));
        await expect(port.findLine(null, [KEPT], KEY)).resolves.toBeNull();
      });

      it('answers null when no line has the key on the owners', async () => {
        await h.store(
          'walletAdjustments',
          storedLine('6405b3400000000000000e01', {
            idempotency_key: OTHER_KEY,
          }),
        );
        await expect(
          port.findLine(null, [KEPT, MEMBER], KEY),
        ).resolves.toBeNull();
      });

      it('reads inside the run: it sees a line the run stored, which a read outside the run does not', async () => {
        await inRun(async (tx) => {
          await h.storeInRun(
            tx,
            'walletAdjustments',
            storedLine('6405b3400000000000000e01'),
          );
          await expect(
            plain(port.findLine(tx, [MEMBER], KEY)),
          ).resolves.toEqual(storedLine('6405b3400000000000000e01'));
          await expect(port.findLine(null, [MEMBER], KEY)).resolves.toBeNull();
        });
      });

      it('rejects, reading nothing, when built without the line store', async () => {
        await expect(
          h.brokenPort('walletAdjustments').findLine(null, [MEMBER], KEY),
        ).rejects.toThrow(PARTNER_REVERSAL_LINE_STORE_MISSING);
      });

      it('rejects on a failing store instead of answering null', async () => {
        await expect(
          h.brokenPort().findLine(null, [MEMBER], KEY),
        ).rejects.toThrow();
      });
    });

    describe('createLineOnce', () => {
      const linesOf = async () => h.stored('walletAdjustments');

      it('stores the line through the schema and answers created', async () => {
        await expect(
          port.createLineOnce(
            null,
            MEMBER,
            KEY,
            lineDoc({
              currency: 'thb',
              partner_reversal: {
                ...(lineDoc().partner_reversal as Row),
                partner_status: ' REJECTED ',
              },
            }),
          ),
        ).resolves.toBe('created');
        const lines = await linesOf();
        expect(lines).toHaveLength(1);
        expect(lines[0]).toEqual({
          ...lineDoc(),
          _id: expect.any(Types.ObjectId),
          createdAt: expect.any(Date),
          updatedAt: expect.any(Date),
          __v: 0,
        });
      });

      it('answers existed and writes nothing when the member already has a line with the key', async () => {
        await h.store(
          'walletAdjustments',
          storedLine('6405b3400000000000000e01'),
        );
        await expect(
          port.createLineOnce(null, MEMBER, KEY, lineDoc({ amount: 99 })),
        ).resolves.toBe('existed');
        await expect(linesOf()).resolves.toEqual([
          storedLine('6405b3400000000000000e01'),
        ]);
      });

      it('changes state once for the same request twice', async () => {
        await expect(
          port.createLineOnce(null, MEMBER, KEY, lineDoc()),
        ).resolves.toBe('created');
        await expect(
          port.createLineOnce(null, MEMBER, KEY, lineDoc()),
        ).resolves.toBe('existed');
        await expect(linesOf()).resolves.toHaveLength(1);
      });

      it('reads the key on the given member only: a line of another member with the key does not count', async () => {
        await h.store(
          'walletAdjustments',
          storedLine('6405b3400000000000000e01', { user_id: OTHER_MEMBER }),
        );
        await expect(
          port.createLineOnce(null, MEMBER, KEY, lineDoc()),
        ).resolves.toBe('created');
        await expect(linesOf()).resolves.toHaveLength(2);
      });

      it('answers existed outside a run when a rival stores the key between the read and the create', async () => {
        const rival = storedLine('6405b3400000000000000e09', { amount: 7 });
        await expect(
          h.racedPort(rival).createLineOnce(null, MEMBER, KEY, lineDoc()),
        ).resolves.toBe('existed');
        await expect(linesOf()).resolves.toEqual([rival]);
      });

      it("refuses a document with an _id before any read, whether the _id is another line's, unused or null, and stores nothing", async () => {
        // The line holding the _id belongs to the same member under another
        // key, so the owner and key of the document are free: a create would
        // meet the _id index, not the owner and key one, and main's mapping
        // would answer 'existed' for a key that has no line.
        const holder = storedLine('6405b3400000000000000e05', {
          idempotency_key: OTHER_KEY,
          amount: 5,
        });
        await h.store('walletAdjustments', holder);
        const withIds = [
          lineDoc({ _id: holder._id, amount: 99 }),
          lineDoc({ _id: oid('6405b3400000000000000e06'), amount: 98 }),
          lineDoc({ _id: null, amount: 97 }),
        ];
        for (const doc of withIds) {
          const refused = await failureOf(() =>
            port.createLineOnce(null, MEMBER, KEY, doc),
          );
          // A port that answers 'existed' or 'created' here resolves, so
          // `failureOf` answers ANSWERED and this fails.
          expect(refused).toBeInstanceOf(Error);
          expect((refused as Error).message).toBe(
            PARTNER_REVERSAL_LINE_IDENTITY_MISMATCH,
          );
          // Before any read: on a store that fails every read, the refusal
          // is still the answer, never the store's own error.
          const unread = await failureOf(() =>
            h.brokenPort().createLineOnce(null, MEMBER, KEY, doc),
          );
          expect(unread).toBeInstanceOf(Error);
          expect((unread as Error).message).toBe(
            PARTNER_REVERSAL_LINE_IDENTITY_MISMATCH,
          );
        }
        await expect(linesOf()).resolves.toEqual([holder]);
        await expect(port.findLine(null, [MEMBER], KEY)).resolves.toBeNull();
        // The same document without an _id is stored under its own key.
        await expect(
          port.createLineOnce(null, MEMBER, KEY, lineDoc({ amount: 99 })),
        ).resolves.toBe('created');
        await expect(port.findLine(null, [MEMBER], KEY)).resolves.toEqual(
          expect.objectContaining({ amount: 99, idempotency_key: KEY }),
        );
        await expect(linesOf()).resolves.toHaveLength(2);
      });

      it('stores one line when two calls write the same key at once', async () => {
        const outcomes = await Promise.all([
          port.createLineOnce(null, MEMBER, KEY, lineDoc()),
          port.createLineOnce(null, MEMBER, KEY, lineDoc()),
        ]);
        expect([...outcomes].sort()).toEqual(['created', 'existed']);
        await expect(linesOf()).resolves.toHaveLength(1);
      });

      it('rejects a document the schema refuses with its ValidationError, not existed', async () => {
        const failure = await failureOf(() =>
          port.createLineOnce(null, MEMBER, KEY, lineDoc({ amount: 0 })),
        );
        expect((failure as Error).name).toBe('ValidationError');
        await expect(linesOf()).resolves.toEqual([]);
      });

      it('writes inside the run: a line the run read is not written twice, and the commit keeps the new one', async () => {
        await inRun(async (tx) => {
          await expect(
            port.createLineOnce(tx, MEMBER, KEY, lineDoc()),
          ).resolves.toBe('created');
          await expect(
            port.createLineOnce(tx, MEMBER, KEY, lineDoc()),
          ).resolves.toBe('existed');
          await expect(port.findLine(null, [MEMBER], KEY)).resolves.toBeNull();
        });
        await expect(linesOf()).resolves.toHaveLength(1);
      });

      it('in a run, rejects a rival duplicate with DuplicateKeyError, spoils the token and ends the run with nothing written', async () => {
        const rival = storedLine('6405b3400000000000000e09', { amount: 7 });
        let inside: unknown = ANSWERED;
        let afterwards: unknown = ANSWERED;
        let runs = 0;
        const run = await failureOf(() =>
          inRun(async (tx) => {
            // A plain error is never retried, so a port that lets the run go
            // again after the duplicate fails here at once, not at the test
            // timeout while the driver re-runs it (#6557 Q2 lesson).
            runs += 1;
            if (runs > 1) {
              throw new Error('the run ran again after a duplicate key');
            }
            inside = await failureOf(() =>
              h.racedPort(rival).createLineOnce(tx, MEMBER, KEY, lineDoc()),
            );
            afterwards = await failureOf(() =>
              port.findLine(tx, [MEMBER], KEY),
            );
            return 'swallowed';
          }),
        );
        expect(runs).toBe(1);
        expect(inside).toBeInstanceOf(DuplicateKeyError);
        expect(afterwards).toBe(inside);
        expect(run).toBe(inside);
        await expect(linesOf()).resolves.toEqual([]);
      });

      it('in a run, rejects a document the schema refuses with its own error, not DuplicateKeyError', async () => {
        let inside: unknown = ANSWERED;
        await inRun(async (tx) => {
          inside = await failureOf(() =>
            port.createLineOnce(tx, MEMBER, KEY, lineDoc({ amount: 0 })),
          );
        });
        expect((inside as Error).name).toBe('ValidationError');
        expect(inside).not.toBeInstanceOf(DuplicateKeyError);
        await expect(linesOf()).resolves.toEqual([]);
      });

      it('rejects, reading nothing, when built without the line store', async () => {
        await expect(
          h
            .brokenPort('walletAdjustments')
            .createLineOnce(null, MEMBER, KEY, lineDoc()),
        ).rejects.toThrow(PARTNER_REVERSAL_LINE_STORE_MISSING);
      });

      it('rejects on a failing store with the store error, not existed and not DuplicateKeyError', async () => {
        const failure = await failureOf(() =>
          h.brokenPort().createLineOnce(null, MEMBER, KEY, lineDoc()),
        );
        expect(failure).toBeInstanceOf(Error);
        expect(failure).not.toBeInstanceOf(DuplicateKeyError);
      });

      it('rejects with the store error itself when the lookup finds nothing and the create then fails, not existed, and stores no line', async () => {
        const failure = new StoreRefused();
        const refused = await failureOf(() =>
          h
            .failingCreatePort(failure)
            .createLineOnce(null, MEMBER, KEY, lineDoc()),
        );
        expect(refused).toBe(failure);
        await expect(linesOf()).resolves.toEqual([]);
      });

      it('in a run, rejects with the store error itself when the create fails after the lookup, leaves the token live, and stores no line', async () => {
        const failure = new StoreRefused();
        let inside: unknown = ANSWERED;
        await inRun(async (tx) => {
          inside = await failureOf(() =>
            h
              .failingCreatePort(failure)
              .createLineOnce(tx, MEMBER, KEY, lineDoc()),
          );
          await expect(port.findLine(tx, [MEMBER], KEY)).resolves.toBeNull();
        });
        expect(inside).toBe(failure);
        expect(inside).not.toBeInstanceOf(DuplicateKeyError);
        await expect(linesOf()).resolves.toEqual([]);
      });

      it('refuses a document of another key or another member before any read, even when the member already has a line with the key, and stores nothing', async () => {
        await h.store(
          'walletAdjustments',
          storedLine('6405b3400000000000000e01'),
        );
        const otherKey = lineDoc({ idempotency_key: OTHER_KEY });
        const otherOwner = lineDoc({ user_id: OTHER_MEMBER });
        const noOwner = lineDoc({ user_id: undefined });
        // Stored as text it would never match the lookup by ObjectId.
        const textOwner = lineDoc({ user_id: MEMBER.toHexString() });
        for (const doc of [otherKey, otherOwner, noOwner, textOwner]) {
          const refused = await failureOf(() =>
            port.createLineOnce(null, MEMBER, KEY, doc),
          );
          expect(refused).toBeInstanceOf(Error);
          expect((refused as Error).message).toBe(
            PARTNER_REVERSAL_LINE_IDENTITY_MISMATCH,
          );
          // Before any read: on a store that fails every read, the mismatch
          // is still the answer, never the store's own error.
          const unread = await failureOf(() =>
            h.brokenPort().createLineOnce(null, MEMBER, KEY, doc),
          );
          expect(unread).toBeInstanceOf(Error);
          expect((unread as Error).message).toBe(
            PARTNER_REVERSAL_LINE_IDENTITY_MISMATCH,
          );
        }
        // The same document under its own key and owner is stored.
        await expect(
          port.createLineOnce(null, OTHER_MEMBER, KEY, otherOwner),
        ).resolves.toBe('created');
        await expect(
          port.createLineOnce(null, MEMBER, OTHER_KEY, otherKey),
        ).resolves.toBe('created');
        await expect(linesOf()).resolves.toHaveLength(3);
      });

      it('in a run, refuses a document of another key with its own error, leaves the token live, and stores nothing', async () => {
        let inside: unknown = ANSWERED;
        let unread: unknown = ANSWERED;
        await inRun(async (tx) => {
          inside = await failureOf(() =>
            port.createLineOnce(
              tx,
              MEMBER,
              KEY,
              lineDoc({ idempotency_key: OTHER_KEY }),
            ),
          );
          await expect(port.findLine(tx, [MEMBER], KEY)).resolves.toBeNull();
          // Before any read: on a store that fails every read, the mismatch
          // is still the answer, and the token stays live after it.
          unread = await failureOf(() =>
            h
              .brokenPort()
              .createLineOnce(
                tx,
                MEMBER,
                KEY,
                lineDoc({ idempotency_key: OTHER_KEY }),
              ),
          );
          await expect(port.findLine(tx, [MEMBER], KEY)).resolves.toBeNull();
        });
        expect((inside as Error).message).toBe(
          PARTNER_REVERSAL_LINE_IDENTITY_MISMATCH,
        );
        expect(unread).toBeInstanceOf(Error);
        expect((unread as Error).message).toBe(
          PARTNER_REVERSAL_LINE_IDENTITY_MISMATCH,
        );
        expect(unread).not.toBeInstanceOf(DuplicateKeyError);
        expect(inside).not.toBeInstanceOf(DuplicateKeyError);
        await expect(linesOf()).resolves.toEqual([]);
      });

      it('stores every 2-decimal money vector and reads it back as the same double, so its minor units are the vector', async () => {
        const vectors = lineMoneyVectors();
        expect(vectors.length).toBeGreaterThanOrEqual(10);
        // The boundary the cut takes to zero minor units is among them.
        expect(vectors.some((vector) => vector.minor === 0)).toBe(true);
        for (const [i, vector] of vectors.entries()) {
          const key = `partner-reversal:${ORDER.toHexString()}:${i + 1}:take_back`;
          await expect(
            port.createLineOnce(
              null,
              MEMBER,
              key,
              lineDoc({ amount: vector.amount, idempotency_key: key }),
            ),
          ).resolves.toBe('created');
          const line = await plain(port.findLine(null, [MEMBER], key));
          expect(Object.is(line?.amount, vector.amount)).toBe(true);
          expect(cutMoneyToMinor(line?.amount as number)).toBe(vector.minor);
        }
      });
    });

    describe('a token a duplicate key spoiled', () => {
      const rival = () => storedLine('6405b3400000000000000e09', { amount: 7 });

      /** Spoils the run's token: a rival stores the key, so the create meets it. */
      const spoil = (tx: TransactionToken) =>
        failureOf(() =>
          h.racedPort(rival()).createLineOnce(tx, MEMBER, KEY, lineDoc()),
        );

      it('rejects every later call with the saved DuplicateKeyError, even one with nothing to read or no store to read', async () => {
        let runs = 0;
        const seen: Record<string, unknown> = {};
        const run = await failureOf(() =>
          inRun(async (tx) => {
            runs += 1;
            if (runs > 1) {
              throw new Error('the run ran again after a duplicate key');
            }
            seen.duplicate = await spoil(tx);
            seen.noOrders = await failureOf(() =>
              port.readOfferMaxCaps(tx, []),
            );
            seen.manualOnly = await failureOf(() =>
              port.readOfferMaxCaps(tx, [
                { offer_id: 503, catalog_offer_source: 'manual' },
              ]),
            );
            seen.noFeeStore = await failureOf(() =>
              h.portWithout('feeRates').readFeeSingleton(tx),
            );
            seen.noMemberStore = await failureOf(() =>
              h.portWithout('users').mergeLinkLoader(tx),
            );
            return 'swallowed';
          }),
        );
        expect(runs).toBe(1);
        expect(seen.duplicate).toBeInstanceOf(DuplicateKeyError);
        expect(seen.noOrders).toBe(seen.duplicate);
        expect(seen.manualOnly).toBe(seen.duplicate);
        expect(seen.noFeeStore).toBe(seen.duplicate);
        expect(seen.noMemberStore).toBe(seen.duplicate);
        expect(run).toBe(seen.duplicate);
      });

      /**
       * Spoils the run's token, then makes each call in it. Answers what the
       * duplicate and each call failed with; the run swallows them all, and
       * must not run twice.
       */
      const afterDuplicate = async (
        calls: Record<string, (tx: TransactionToken) => unknown>,
      ) => {
        let runs = 0;
        const seen: Record<string, unknown> = {};
        const run = await failureOf(() =>
          inRun(async (tx) => {
            runs += 1;
            if (runs > 1) {
              throw new Error('the run ran again after a duplicate key');
            }
            seen.duplicate = await spoil(tx);
            for (const [call, make] of Object.entries(calls)) {
              seen[call] = await failureOf(() => make(tx));
            }
            return 'swallowed';
          }),
        );
        expect(runs).toBe(1);
        expect(seen.duplicate).toBeInstanceOf(DuplicateKeyError);
        expect(run).toBe(seen.duplicate);
        return seen;
      };

      it('rejects findLine with the saved DuplicateKeyError, also on a port built without the line store', async () => {
        const seen = await afterDuplicate({
          withStore: (tx) => port.findLine(tx, [MEMBER], KEY),
          noStore: (tx) =>
            h.portWithout('walletAdjustments').findLine(tx, [MEMBER], KEY),
        });
        expect(seen.withStore).toBe(seen.duplicate);
        expect(seen.noStore).toBe(seen.duplicate);
      });

      it('rejects createLineOnce with the saved DuplicateKeyError, also for a document of another key or owner and on a port built without the line store', async () => {
        const seen = await afterDuplicate({
          sameLine: (tx) =>
            port.createLineOnce(
              tx,
              MEMBER,
              OTHER_KEY,
              lineDoc({ idempotency_key: OTHER_KEY }),
            ),
          otherKey: (tx) =>
            port.createLineOnce(
              tx,
              MEMBER,
              KEY,
              lineDoc({ idempotency_key: OTHER_KEY }),
            ),
          otherOwner: (tx) =>
            port.createLineOnce(
              tx,
              MEMBER,
              KEY,
              lineDoc({ user_id: OTHER_MEMBER }),
            ),
          noStore: (tx) =>
            h
              .portWithout('walletAdjustments')
              .createLineOnce(tx, MEMBER, KEY, lineDoc()),
          noStoreOtherKey: (tx) =>
            h
              .portWithout('walletAdjustments')
              .createLineOnce(
                tx,
                MEMBER,
                KEY,
                lineDoc({ idempotency_key: OTHER_KEY }),
              ),
        });
        expect(seen.sameLine).toBe(seen.duplicate);
        expect(seen.otherKey).toBe(seen.duplicate);
        expect(seen.otherOwner).toBe(seen.duplicate);
        expect(seen.noStore).toBe(seen.duplicate);
        expect(seen.noStoreOtherKey).toBe(seen.duplicate);
      });

      it('keeps the missing-store and the mismatch errors for a token that is live', async () => {
        const seen: Record<string, unknown> = {};
        await inRun(async (tx) => {
          seen.findNoStore = await failureOf(() =>
            h.portWithout('walletAdjustments').findLine(tx, [MEMBER], KEY),
          );
          seen.createNoStore = await failureOf(() =>
            h
              .portWithout('walletAdjustments')
              .createLineOnce(tx, MEMBER, KEY, lineDoc()),
          );
          seen.mismatch = await failureOf(() =>
            port.createLineOnce(
              tx,
              MEMBER,
              KEY,
              lineDoc({ idempotency_key: OTHER_KEY }),
            ),
          );
        });
        for (const [call, message] of [
          ['findNoStore', PARTNER_REVERSAL_LINE_STORE_MISSING],
          ['createNoStore', PARTNER_REVERSAL_LINE_STORE_MISSING],
          ['mismatch', PARTNER_REVERSAL_LINE_IDENTITY_MISMATCH],
        ] as const) {
          expect(seen[call]).toBeInstanceOf(Error);
          expect(seen[call]).not.toBeInstanceOf(DuplicateKeyError);
          expect((seen[call] as Error).message).toBe(message);
        }
      });

      it('rejects a merge-link loader taken before the duplicate with the saved error on each call, and reads nothing for it', async () => {
        await h.store('users', { _id: MEMBER, merged_into_user_id: KEPT });
        let runs = 0;
        const seen: Record<string, unknown> = {};
        const run = await failureOf(() =>
          inRun(async (tx) => {
            runs += 1;
            if (runs > 1) {
              throw new Error('the run ran again after a duplicate key');
            }
            const load = port.mergeLinkLoader(tx)!;
            await expect(plain(load(MEMBER))).resolves.toEqual({
              _id: MEMBER,
              merged_into_user_id: KEPT,
            });
            seen.duplicate = await spoil(tx);
            seen.first = await failureOf(() => load(MEMBER));
            seen.second = await failureOf(() => load(KEPT));
            return 'swallowed';
          }),
        );
        expect(runs).toBe(1);
        expect(seen.duplicate).toBeInstanceOf(DuplicateKeyError);
        expect(seen.first).toBe(seen.duplicate);
        expect(seen.second).toBe(seen.duplicate);
        expect(run).toBe(seen.duplicate);
      });
    });

    describe('a run that fails after its writes', () => {
      it('leaves neither the opened marker nor the created line', async () => {
        await h.store('conversions', order(ORDER));
        await expect(
          inRun(async (tx) => {
            await expect(
              port.createLineOnce(tx, MEMBER, KEY, lineDoc()),
            ).resolves.toBe('created');
            await expect(port.openMarker(tx, ORDER, 1, OPEN_AT)).resolves.toBe(
              'changed',
            );
            throw new RunFailed();
          }),
        ).rejects.toBeInstanceOf(RunFailed);
        await expect(h.stored('walletAdjustments')).resolves.toEqual([]);
        expect(await markerOf(h, ORDER)).toEqual({
          open_at: undefined,
          count: undefined,
          payout: 120.5,
        });
      });

      it('leaves a closed marker open again', async () => {
        await h.store(
          'conversions',
          order(ORDER, {
            partner_reversal_open_at: EARLIER,
            partner_reversal_count: 1,
          }),
        );
        await expect(
          inRun(async (tx) => {
            await port.closeMarker(tx, ORDER, 1);
            throw new RunFailed();
          }),
        ).rejects.toBeInstanceOf(RunFailed);
        expect(await markerOf(h, ORDER)).toEqual({
          open_at: EARLIER,
          count: 1,
          payout: 120.5,
        });
      });
    });
  });
}
