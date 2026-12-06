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

import {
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
 * and read back as the same double.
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

/** The 2-decimal money vectors a line can hold (above 0, at most 100,000,000). */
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
        vector.minor > 0 &&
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
          port.findOrderRow(null, {
            conversion_id: 9001,
            source: 'involve',
            provider_conversion_id: 'not-read-for-involve',
          }),
        ).resolves.toEqual(order(ORDER));
      });

      it('reads an Involve notice by conversion_id alone, so a row of another network under that number is answered (the helper checks the network)', async () => {
        await h.store('conversions', order(ORDER, { source: 'optimise' }));
        await expect(
          port.findOrderRow(null, { conversion_id: 9001 }),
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
          port.findOrderRow(null, {
            conversion_id: 77,
            source: ' Optimise ',
            provider_account: 'acct-1',
            provider_conversion_id: 'OPT-77',
          }),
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
            port.findOrderRow(tx, { conversion_id: 9001 }),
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
        await h.store('conversions', order(ORDER), order(OTHER_ORDER));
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

      it('opens episode 2 only on a closed order whose count is 1', async () => {
        await h.store(
          'conversions',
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

      it('writes inside the run: an order the run stored is opened, and the commit keeps it', async () => {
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
      });

      it('rejects on a failing store instead of answering unchanged', async () => {
        await expect(
          h.brokenPort().openMarker(null, ORDER, 1, OPEN_AT),
        ).rejects.toThrow();
      });
    });

    describe('closeMarker', () => {
      it('closes the open episode: the open time goes, the count stays, and answers changed', async () => {
        await h.store(
          'conversions',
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

      it('writes inside the run: an order the run opened is closed again', async () => {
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
        await expect(port.readFeeSingleton(null)).resolves.toEqual(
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
          await expect(port.readFeeSingleton(tx)).resolves.toEqual(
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
        await expect(load!(MEMBER)).resolves.toEqual({
          _id: MEMBER,
          merged_into_user_id: KEPT,
        });
        await expect(load!(KEPT)).resolves.toEqual({ _id: KEPT });
        await expect(load!(OTHER_MEMBER)).resolves.toBeNull();
      });

      it('keeps a pointer it cannot cast as stored (a text), so a broken link is never read as not merged', async () => {
        await h.store('users', {
          _id: MEMBER,
          merged_into_user_id: 'not an id',
        });
        await expect(port.mergeLinkLoader(null)!(MEMBER)).resolves.toEqual({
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
          await expect(port.mergeLinkLoader(tx)!(MEMBER)).resolves.toEqual({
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
        await expect(port.findLine(null, [MEMBER], KEY)).resolves.toEqual(
          storedLine('6405b3400000000000000e03'),
        );
      });

      it('answers a line stored on the second of two owners, and no line of a third member with the key', async () => {
        await h.store(
          'walletAdjustments',
          storedLine('6405b3400000000000000e01', { user_id: OTHER_MEMBER }),
          storedLine('6405b3400000000000000e02', { user_id: MEMBER }),
        );
        await expect(port.findLine(null, [KEPT, MEMBER], KEY)).resolves.toEqual(
          storedLine('6405b3400000000000000e02'),
        );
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
          await expect(port.findLine(tx, [MEMBER], KEY)).resolves.toEqual(
            storedLine('6405b3400000000000000e01'),
          );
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

      it('stores every 2-decimal money vector and reads it back as the same double, so its minor units are the vector', async () => {
        const vectors = lineMoneyVectors();
        expect(vectors.length).toBeGreaterThanOrEqual(10);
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
          const line = await port.findLine(null, [MEMBER], key);
          expect(Object.is(line?.amount, vector.amount)).toBe(true);
          expect(cutMoneyToMinor(line?.amount as number)).toBe(vector.minor);
        }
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
