import { readFileSync } from 'node:fs';
import path from 'node:path';

import { cutMoneyToMicro, cutMoneyToMinor } from '@gogocash/contracts';
import { Types } from 'mongoose';

import { systemFlag } from 'src/common/transaction-flag-source';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { WithdrawReadPort } from './withdraw-read.port';

/**
 * The contract every `WithdrawReadPort` adapter keeps (#6405 Part 24),
 * written against the port only. `withdraw-read.port.contract.fake.spec.ts`
 * runs it in CI on the MongoDB adapter over in-memory models, and
 * `withdraw-read.port.contract.mongo.spec.ts` on a real replica set. Data is
 * synthetic.
 *
 * Every filter clause has a decoy that differs from an answered row in that
 * clause alone: another member's rows, a row stored under the member's hex
 * text instead of the ObjectId, a status in capitals, a voided companion, a
 * GoGoCash withdrawal with no `mycashback_id` at all. Each read pins what
 * kind of row it answers (whole and hydrated, or plain and as stored) and
 * rejects on a store that is down.
 *
 * The D11 block stores every money vector of
 * `packages/contracts/src/money-vectors.json` (2 and 6 decimals, the ones
 * the rule computes) in each amount these reads answer, and checks that
 * each comes back as the same double, so its minor units are the vector's.
 */
type Row = Record<string, unknown>;
export type WithdrawReadStoreKind =
  | 'users'
  | 'feeRates'
  | 'conversions'
  | 'offers'
  | 'withdraws'
  | 'walletAdjustments'
  | 'myCashbackAccounts';

export interface WithdrawReadContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): WithdrawReadPort;
  /** Empties every store. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port, in the order given. */
  store(kind: WithdrawReadStoreKind, ...rows: Row[]): Promise<void>;
  /** A port whose every read fails, as a database that is down. */
  brokenPort(): WithdrawReadPort;
  /**
   * Whether the store runs the upsize cap's `$switch` and its Bangkok window
   * bounds. The fake's evaluator runs neither, so the upsize cases run on
   * the real store only; the fake spec pins the same branch by call shape.
   */
  readonly runsUpsizeCap: boolean;
}

const MEMBER = 1;
const ROW = 2;
const ACCOUNT = 3;

/** A fixed 24-hex id in lower case: `640524`, the kind, then the row number. */
const hexOf = (kind: number, n: number): string =>
  `640524${kind.toString(16).padStart(2, '0')}${n.toString(16).padStart(16, '0')}`;
const idOf = (kind: number, n: number) => new Types.ObjectId(hexOf(kind, n));
const MEMBER_HEX = hexOf(MEMBER, 0xabc1);
const MEMBER_ID = new Types.ObjectId(MEMBER_HEX);
const OTHER_HEX = hexOf(MEMBER, 0xabc2);
const OTHER_ID = new Types.ObjectId(OTHER_HEX);
const ACCOUNT_1 = idOf(ACCOUNT, 1);
const ACCOUNT_2 = idOf(ACCOUNT, 2);
const ACCOUNT_3 = idOf(ACCOUNT, 3);

const GLOBAL_MAX_CAP = 1000;
const PURCHASED_AT = new Date('2026-10-01T03:00:00.000Z');
/** The upsize cap enforcement date the upsize cases set, before every purchase but one. */
const UPSIZE_ENFORCE_FROM = '2026-09-01T00:00:00.000Z';

/** The ids of a list of rows, as hex, sorted: the reads promise no order. */
const idsOf = (rows: readonly object[]): string[] =>
  rows.map((row) => String((row as Row)._id)).sort();
const hexIds = (...ids: Types.ObjectId[]): string[] =>
  ids.map((id) => id.toHexString()).sort();

/**
 * A row with every `undefined` key left out: the driver would store one as
 * null, and a missing field is what each decoy means.
 */
const stored = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

/** A member row with a few stored fields and one the schema does not name. */
const member = (id: Types.ObjectId | string, over: Row = {}): Row =>
  stored({
    _id: id,
    username: `Member ${String(id).slice(-4)}`,
    email: `member-${String(id).slice(-4)}@example.com`,
    market: 'VN',
    mycashback_linked_ids: [ACCOUNT_1],
    legacy_note: 'kept from an old import',
    ...over,
  });

/** An approved purchase of the member, by `user_id`. */
const conversion = (n: number, over: Row = {}): Row =>
  stored({
    _id: idOf(ROW, 0x100 + n),
    user_id: MEMBER_ID,
    conversion_status: 'approved',
    conversion_id: `p24-${n}`,
    offer_id: 'offer-1',
    source: 'involve',
    currency: 'THB',
    payout: 100,
    datetime_conversion: PURCHASED_AT,
    ...over,
  });

const offer = (n: number, over: Row = {}): Row =>
  stored({
    _id: idOf(ROW, 0x200 + n),
    offer_id: `offer-${n}`,
    source: 'involve',
    name: `Shop ${n}`,
    max_cap: 50,
    ...over,
  });

const withdrawal = (n: number, over: Row = {}): Row =>
  stored({
    _id: idOf(ROW, 0x300 + n),
    user_id: MEMBER_ID,
    mycashback_id: [],
    status: 'pending',
    currency: 'THB',
    amount_total: 10,
    amount_net: 9,
    ...over,
  });

const adjustment = (n: number, over: Row = {}): Row =>
  stored({
    _id: idOf(ROW, 0x400 + n),
    user_id: MEMBER_ID,
    type: 'credit',
    amount: 5,
    currency: 'THB',
    ...over,
  });

const account = (id: Types.ObjectId, over: Row = {}): Row =>
  stored({
    _id: id,
    buyerId: `buyer-${id.toHexString().slice(-4)}`,
    buyerToken: 'synthetic-token',
    balance: [{ amount: 120.5, currency: 'THB' }],
    ...over,
  });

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

/**
 * The switches these reads depend on, left unset for each test and put back
 * after it: the upsize cap date turns the cap expression into a `$switch` the
 * fake's evaluator does not run, and the held-order switch changes which
 * conversions count. A test that needs one sets it itself.
 */
const PINNED_SWITCHES = [
  'UPSIZE_MAX_CAP_ENFORCE_FROM',
  'HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED',
] as const;

export function describeWithdrawReadPortContract(
  label: string,
  makeHarness: () => WithdrawReadContractHarness,
): void {
  describe(`WithdrawReadPort contract (${label})`, () => {
    const harness = makeHarness();
    let port: WithdrawReadPort;

    let savedSwitches: Array<readonly [string, string | undefined]> = [];

    beforeEach(async () => {
      savedSwitches = PINNED_SWITCHES.map(
        (name) => [name, process.env[name]] as const,
      );
      for (const name of PINNED_SWITCHES) delete process.env[name];
      await harness.reset();
      port = harness.port();
    });

    afterEach(() => {
      for (const [name, value] of savedSwitches) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    });

    describe('findMember', () => {
      it('answers null for an id no row has', async () => {
        await harness.store('users', member(OTHER_ID));
        await expect(port.findMember(MEMBER_HEX)).resolves.toBeNull();
      });

      it('answers the member asked for, not another stored before it, whole and plain', async () => {
        await harness.store('users', member(OTHER_ID), member(MEMBER_ID));

        const found = await port.findMember(MEMBER_HEX);

        expectPlainRow(found);
        expect(found).toMatchObject({
          username: `Member ${MEMBER_HEX.slice(-4)}`,
          email: `member-${MEMBER_HEX.slice(-4)}@example.com`,
          market: 'VN',
          legacy_note: 'kept from an old import',
        });
        expect(String(found!._id)).toBe(MEMBER_HEX);
        expect(found!._id).toBeInstanceOf(Types.ObjectId);
        expect(hexIds(...found!.mycashback_linked_ids!)).toEqual(
          hexIds(ACCOUNT_1),
        );
      });

      it('fills the schema defaults and casts each value, as a hydrated read does', async () => {
        const {
          market: _market,
          mycashback_linked_ids: _ids,
          ...bare
        } = member(MEMBER_ID);
        await harness.store('users', { ...bare, credit_score: '480' });

        const found = (await port.findMember(MEMBER_HEX)) as unknown as Row;

        expect(found.market).toBe('TH');
        expect(found.mycashback_linked_ids).toEqual([]);
        expect(found.wallet_frozen).toBe(false);
        expect(found.credit_score).toBe(480);
      });

      it('does not answer a member stored under the hex text of the id', async () => {
        await harness.store('users', member(MEMBER_HEX));
        await expect(port.findMember(MEMBER_HEX)).resolves.toBeNull();
      });

      it('rejects on a failing store instead of answering null', async () => {
        await expect(
          harness.brokenPort().findMember(MEMBER_HEX),
        ).rejects.toBeDefined();
      });
    });

    describe('findFeeRate', () => {
      it('answers null when no fee row is stored', async () => {
        await expect(port.findFeeRate()).resolves.toBeNull();
      });

      it('answers one stored fee row, whole, with defaults filled and values cast, whichever row the store reads first', async () => {
        const first = idOf(ROW, 1);
        const second = idOf(ROW, 2);
        await harness.store(
          'feeRates',
          {
            _id: first,
            system: '30',
            max_cap: GLOBAL_MAX_CAP,
            fee_withdraw_thb: 20,
            fee_withdraw_usd: 0.6,
            legacy_note: 'kept',
          },
          { _id: second, system: '99', max_cap: 1 },
        );
        const expectedById: Record<string, Row> = {
          [first.toHexString()]: {
            system: 30,
            max_cap: GLOBAL_MAX_CAP,
            fee_withdraw_thb: 20,
            fee_withdraw_usd: 0.6,
            withdraw_regions: [],
            global_max_cap_mode: 'percent',
            legacy_note: 'kept',
          },
          [second.toHexString()]: {
            system: 99,
            max_cap: 1,
            withdraw_regions: [],
            global_max_cap_mode: 'percent',
          },
        };

        const fee = (await port.findFeeRate()) as unknown as Row;

        expectPlainRow(fee);
        expect(Object.keys(expectedById)).toContain(String(fee._id));
        expect(fee).toMatchObject(expectedById[String(fee._id)]);
      });

      it('rejects on a failing store instead of answering null', async () => {
        await expect(harness.brokenPort().findFeeRate()).rejects.toBeDefined();
      });
    });

    describe('withdrawableConversions', () => {
      const read = (paidOnlyFrom: Date | null = null) =>
        port.withdrawableConversions(MEMBER_ID, paidOnlyFrom, GLOBAL_MAX_CAP);

      it('answers an empty list when the member has no withdrawable conversion', async () => {
        await harness.store(
          'conversions',
          conversion(1, { user_id: OTHER_ID }),
        );
        await expect(read()).resolves.toEqual([]);
      });

      it('answers the member approved conversions by id and by legacy aff_sub1, and no other', async () => {
        await harness.store(
          'conversions',
          conversion(1),
          conversion(2, { conversion_status: ' Paid ' }),
          conversion(3, {
            user_id: undefined,
            aff_sub1: `user_id:${MEMBER_HEX}`,
            conversion_status: 'paid',
          }),
          // Decoys, each wrong in one clause.
          conversion(4, { user_id: OTHER_ID }),
          conversion(5, { conversion_status: 'pending' }),
          conversion(6, { user_id: MEMBER_HEX }),
          conversion(7, {
            user_id: undefined,
            aff_sub1: `user_id:${MEMBER_HEX}`,
            conversion_status: 'Approved',
          }),
          conversion(8, {
            user_id: undefined,
            aff_sub1: `user_id:${OTHER_HEX}`,
          }),
        );

        const rows = await read();

        expectPlainRow(rows);
        expect(idsOf(rows)).toEqual(
          hexIds(idOf(ROW, 0x101), idOf(ROW, 0x102), idOf(ROW, 0x103)),
        );
      });

      it('answers a purchase whose status is stored as a list holding an approved status, as MongoDB reads an $in of patterns over a list', async () => {
        await harness.store(
          'conversions',
          conversion(1, { conversion_status: ['paid'] }),
          conversion(2, { conversion_status: [' Approved ', 'pending'] }),
          // Decoy: a list with no approved status.
          conversion(3, { conversion_status: ['pending', 'rejected'] }),
        );

        expect(idsOf(await read())).toEqual(
          hexIds(idOf(ROW, 0x101), idOf(ROW, 0x102)),
        );
      });

      it('leaves out a held approved purchase (flagged, no open take-back) while the held-order switch is on, and counts it while it is off', async () => {
        await harness.store(
          'conversions',
          // The unflagged twin of the held row: eligible money still counts.
          conversion(1),
          conversion(2, { ...systemFlag('p24_held_order') }),
          // Flagged with an open take-back line: kept, as the rule keeps it.
          conversion(3, {
            ...systemFlag('p24_held_order'),
            partner_reversal_open_at: new Date('2026-10-20T00:00:00.000Z'),
          }),
          conversion(4, { flagged: false }),
          // The legacy aff_sub1 branch holds a flagged row out too.
          conversion(5, {
            user_id: undefined,
            aff_sub1: `user_id:${MEMBER_HEX}`,
            ...systemFlag('p24_held_order'),
          }),
        );

        process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED = '1';
        expect(idsOf(await read())).toEqual(
          hexIds(idOf(ROW, 0x101), idOf(ROW, 0x103), idOf(ROW, 0x104)),
        );

        delete process.env.HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED;
        expect(idsOf(await read())).toEqual(
          hexIds(
            idOf(ROW, 0x101),
            idOf(ROW, 0x102),
            idOf(ROW, 0x103),
            idOf(ROW, 0x104),
            idOf(ROW, 0x105),
          ),
        );
      });

      it('leaves out a purchase the partner approved after the cut-over and has not paid', async () => {
        const cutover = new Date('2026-10-15T00:00:00.000Z');
        await harness.store(
          'conversions',
          conversion(1, {
            partner_approved_at: new Date('2026-10-10T00:00:00.000Z'),
          }),
          conversion(2, {
            partner_approved_at: new Date('2026-10-20T00:00:00.000Z'),
          }),
        );

        expect(idsOf(await read(cutover))).toEqual(hexIds(idOf(ROW, 0x101)));
        expect(idsOf(await read(null))).toEqual(
          hexIds(idOf(ROW, 0x101), idOf(ROW, 0x102)),
        );
      });

      it('joins the one catalogue row its source and offer id name, and leaves the key out when none does', async () => {
        await harness.store(
          'offers',
          offer(9, { source: 'optimise', name: 'Wrong source' }),
          offer(1, { name: 'Shop 1, first' }),
          offer(1, { _id: idOf(ROW, 0x2ff), name: 'Shop 1, second' }),
          offer(2, { source: undefined }),
          offer(9, {
            _id: idOf(ROW, 0x2fe),
            source: 'involve',
            name: 'Shop 9',
          }),
        );
        await harness.store(
          'conversions',
          conversion(1),
          conversion(2, { offer_id: 'offer-2', source: undefined }),
          conversion(3, { offer_id: 'offer-9', source: 'involve' }),
          conversion(4, { offer_id: 'offer-404' }),
        );

        const rows = await read();
        const byId = new Map(rows.map((row) => [String(row._id), row]));

        expect(
          (byId.get(idOf(ROW, 0x101).toHexString())!.offer as Row).name,
        ).toBe('Shop 1, first');
        expect(
          (byId.get(idOf(ROW, 0x102).toHexString())!.offer as Row).offer_id,
        ).toBe('offer-2');
        expect(
          (byId.get(idOf(ROW, 0x103).toHexString())!.offer as Row).name,
        ).toBe('Shop 9');
        const unmatched = byId.get(idOf(ROW, 0x104).toHexString())!;
        expect('offer' in unmatched).toBe(false);
      });

      it('gives each conversion the cap it pays under', async () => {
        await harness.store(
          'offers',
          offer(1, { max_cap: 50 }),
          offer(2, { max_cap: 0 }),
          offer(3, { max_cap: null }),
        );
        await harness.store(
          'conversions',
          conversion(1, { offer_id: 'offer-1' }),
          conversion(2, { offer_id: 'offer-2' }),
          conversion(3, { offer_id: 'offer-3' }),
          conversion(4, { offer_id: 'offer-404' }),
          conversion(5, {
            offer_id: 'offer-1',
            catalog_offer_source: 'manual',
            catalog_offer_id: 'manual-1',
            catalog_max_cap: 70,
          }),
          conversion(6, {
            offer_id: 'offer-1',
            attribution_source: 'shop_detail_manual',
            catalog_max_cap: -1,
          }),
          conversion(7, {
            offer_id: 'offer-1',
            catalog_offer_source: 'manual',
            catalog_offer_id: 'manual-1',
          }),
        );

        const caps = Object.fromEntries(
          (await read()).map((row) => [String(row.conversion_id), row.max_cap]),
        );

        expect(caps).toEqual({
          'p24-1': 50,
          'p24-2': GLOBAL_MAX_CAP,
          'p24-3': GLOBAL_MAX_CAP,
          'p24-4': GLOBAL_MAX_CAP,
          'p24-5': 70,
          'p24-6': GLOBAL_MAX_CAP,
          'p24-7': null,
        });
      });

      it.each([
        ['60, as the recorded fee row has', 60],
        ['missing, as a fee row without max_cap', undefined],
      ])(
        'gives each conversion the cap it pays under when the fee cap is %s',
        async (_label, feeMaxCap) => {
          await harness.store(
            'offers',
            offer(1, { max_cap: 50 }),
            offer(2, { max_cap: 0 }),
            offer(3, { max_cap: null }),
          );
          await harness.store(
            'conversions',
            conversion(1, { offer_id: 'offer-1' }),
            conversion(2, { offer_id: 'offer-2' }),
            conversion(3, { offer_id: 'offer-3' }),
            conversion(4, { offer_id: 'offer-404' }),
            conversion(5, {
              offer_id: 'offer-1',
              catalog_offer_source: 'manual',
              catalog_offer_id: 'manual-1',
              catalog_max_cap: 70,
            }),
            conversion(6, {
              offer_id: 'offer-1',
              attribution_source: 'shop_detail_manual',
              catalog_max_cap: -1,
            }),
            conversion(7, {
              offer_id: 'offer-1',
              catalog_offer_source: 'manual',
              catalog_offer_id: 'manual-1',
            }),
          );

          // A missing fee cap goes into the pipeline as undefined: the driver
          // sends it as null and the fake keeps it undefined. Both mean no
          // cap (`checkWithdraw` then falls back to `fee.max_cap`), so each
          // is read as null here.
          const caps = Object.fromEntries(
            (
              await port.withdrawableConversions(
                MEMBER_ID,
                null,
                feeMaxCap as number,
              )
            ).map((row) => [String(row.conversion_id), row.max_cap ?? null]),
          );

          // An Off cap (0 or below) pays the fee cap, or 0 when it is missing.
          const offCap = feeMaxCap ?? 0;
          expect(caps).toEqual({
            'p24-1': 50,
            'p24-2': offCap,
            'p24-3': feeMaxCap ?? null,
            'p24-4': feeMaxCap ?? null,
            'p24-5': 70,
            'p24-6': offCap,
            'p24-7': null,
          });
        },
      );

      it('joins a manual purchase to the catalogue row its catalogue source and id name, not the partner offer it carries', async () => {
        await harness.store(
          'offers',
          offer(1, { name: 'Partner shop 1' }),
          offer(1, {
            _id: idOf(ROW, 0x2f0),
            offer_id: 'manual-1',
            source: 'involve',
            name: 'Manual id, partner source',
          }),
          offer(1, {
            _id: idOf(ROW, 0x2f1),
            offer_id: 'manual-1',
            source: 'manual',
            name: 'Manual shop 1',
          }),
        );
        await harness.store(
          'conversions',
          conversion(1, {
            catalog_offer_source: 'manual',
            catalog_offer_id: 'manual-1',
            catalog_max_cap: 70,
          }),
          // Each override alone: the catalogue id with the partner source,
          // and the catalogue source with the partner id (no such row).
          conversion(2, { catalog_offer_id: 'manual-1' }),
          conversion(3, { catalog_offer_source: 'manual' }),
          conversion(4),
        );

        const byId = new Map(
          (await read()).map((row) => [String(row.conversion_id), row]),
        );

        expect((byId.get('p24-1')!.offer as Row).name).toBe('Manual shop 1');
        expect((byId.get('p24-2')!.offer as Row).name).toBe(
          'Manual id, partner source',
        );
        expect('offer' in byId.get('p24-3')!).toBe(false);
        expect((byId.get('p24-4')!.offer as Row).name).toBe('Partner shop 1');
      });

      /*
       * #2845: with `UPSIZE_MAX_CAP_ENFORCE_FROM` set, a partner purchase's
       * cap goes through `buildUpsizeMaxCapExpression`: a saved snapshot that
       * matched pays its snapshot, one that did not pays the base cap, and a
       * purchase with no snapshot pays the upsize cap when the live window
       * (Bangkok wall time, both ends inclusive) holds its purchase time.
       * Each case sets the date inside the test, reads, unsets it, reads
       * again, and leaves it unset in a `finally`. The upsize cap (200, 150,
       * 300) differs from the base cap (50, 40) in every row the branch
       * decides, so a branch dropped or rebuilt changes an answer.
       */
      if (harness.runsUpsizeCap) {
        describe('with the upsize cap enforced', () => {
          const upsizeEvent = (n: number, over: Row = {}): Row =>
            offer(n, {
              max_cap: 50,
              upsize_max_cap: 200,
              upsize_start_date: '2026-09-25',
              upsize_end_date: '2026-10-05',
              ...over,
            });

          /** The caps with the date set, then with it unset. */
          const capsEnforcedAndNot = async () => {
            const caps = async () =>
              Object.fromEntries(
                (await read()).map((row) => [
                  String(row.conversion_id),
                  row.max_cap,
                ]),
              );
            process.env.UPSIZE_MAX_CAP_ENFORCE_FROM = UPSIZE_ENFORCE_FROM;
            try {
              const enforced = await caps();
              delete process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
              return { enforced, notEnforced: await caps() };
            } finally {
              delete process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
            }
          };

          it('pays a saved snapshot that matched, whatever the live window says, and the base cap when the snapshot is not positive', async () => {
            await harness.store('offers', upsizeEvent(1));
            await harness.store(
              'conversions',
              conversion(1, {
                upsize_window_matched: true,
                upsize_max_cap_snapshot: 150,
              }),
              // Purchased after the live window ended: the snapshot still pays.
              conversion(2, {
                upsize_window_matched: true,
                upsize_max_cap_snapshot: 150,
                datetime_conversion: new Date('2026-11-01T03:00:00.000Z'),
              }),
              conversion(3, {
                upsize_window_matched: true,
                upsize_max_cap_snapshot: 0,
              }),
            );

            expect(await capsEnforcedAndNot()).toEqual({
              enforced: { 'p24-1': 150, 'p24-2': 150, 'p24-3': 50 },
              notEnforced: { 'p24-1': 50, 'p24-2': 50, 'p24-3': 50 },
            });
          });

          it('pays the base cap for a saved snapshot that did not match, even inside a live upsize window', async () => {
            await harness.store('offers', upsizeEvent(1));
            await harness.store(
              'conversions',
              conversion(1, { upsize_window_matched: false }),
              // The twin with no snapshot: the live window pays it the upsize cap.
              conversion(2),
            );

            expect(await capsEnforcedAndNot()).toEqual({
              enforced: { 'p24-1': 50, 'p24-2': 200 },
              notEnforced: { 'p24-1': 50, 'p24-2': 50 },
            });
          });

          it('pays a purchase with no snapshot the upsize cap the live window gives it', async () => {
            await harness.store(
              'offers',
              upsizeEvent(1),
              // An open window (no dates).
              upsizeEvent(2, {
                max_cap: 40,
                upsize_max_cap: 300,
                upsize_start_date: undefined,
                upsize_end_date: undefined,
              }),
              // No upsize cap: 0 is none.
              upsizeEvent(3, {
                max_cap: 40,
                upsize_max_cap: 0,
                upsize_start_date: undefined,
                upsize_end_date: undefined,
              }),
            );
            const at = (iso: string) => ({
              datetime_conversion: new Date(iso),
            });
            await harness.store(
              'conversions',
              conversion(1),
              // 25 Sep 00:00 in Bangkok, the first instant of the window.
              conversion(2, at('2026-09-24T17:00:00.000Z')),
              // One second before it.
              conversion(3, at('2026-09-24T16:59:59.000Z')),
              // 5 Oct 23:30 in Bangkok, inside the last day.
              conversion(4, at('2026-10-05T16:30:00.000Z')),
              // 6 Oct 00:30 in Bangkok, after it.
              conversion(5, at('2026-10-05T17:30:00.000Z')),
              // Inside the open window, but before the enforcement date.
              conversion(6, {
                offer_id: 'offer-2',
                ...at('2026-08-15T00:00:00.000Z'),
              }),
              conversion(7, { offer_id: 'offer-2' }),
              conversion(8, { offer_id: 'offer-3' }),
              // A manual purchase keeps its click-time snapshot.
              conversion(9, {
                catalog_offer_source: 'manual',
                catalog_offer_id: 'offer-1',
                catalog_max_cap: 70,
              }),
            );

            expect(await capsEnforcedAndNot()).toEqual({
              enforced: {
                'p24-1': 200,
                'p24-2': 200,
                'p24-3': 50,
                'p24-4': 200,
                'p24-5': 50,
                'p24-6': 40,
                'p24-7': 300,
                'p24-8': 40,
                'p24-9': 70,
              },
              notEnforced: {
                'p24-1': 50,
                'p24-2': 50,
                'p24-3': 50,
                'p24-4': 50,
                'p24-5': 50,
                'p24-6': 40,
                'p24-7': 40,
                'p24-8': 40,
                'p24-9': 70,
              },
            });
          });
        });
      }

      it('says whether each manual purchase has a resolved policy', async () => {
        const manual = {
          catalog_offer_source: 'manual',
          catalog_offer_id: 'manual-1',
          catalog_max_cap: 70,
          catalog_policy_version: 2,
          catalog_currency: 'THB',
        };
        await harness.store(
          'conversions',
          conversion(1),
          conversion(2, manual),
          conversion(3, { ...manual, catalog_policy_version: 0 }),
          conversion(4, {
            ...manual,
            currency: 'USD',
            original_currency: 'thb',
          }),
          conversion(5, { ...manual, currency: 'USD' }),
        );

        const resolved = Object.fromEntries(
          (await read()).map((row) => [
            String(row.conversion_id),
            row.catalog_policy_resolved,
          ]),
        );

        expect(resolved).toEqual({
          'p24-1': true,
          'p24-2': true,
          'p24-3': false,
          'p24-4': true,
          'p24-5': false,
        });
      });

      it('answers each conversion as stored, with no default added', async () => {
        await harness.store('conversions', {
          _id: idOf(ROW, 0x101),
          user_id: MEMBER_ID,
          conversion_status: 'approved',
          payout: 12.345,
          legacy_note: 'kept',
        });

        const [row] = await read();

        expect(row).toEqual({
          _id: idOf(ROW, 0x101),
          user_id: MEMBER_ID,
          conversion_status: 'approved',
          payout: 12.345,
          legacy_note: 'kept',
          max_cap: GLOBAL_MAX_CAP,
          catalog_policy_resolved: true,
        });
      });

      it('rejects on a failing store instead of answering an empty list', async () => {
        await expect(
          harness
            .brokenPort()
            .withdrawableConversions(MEMBER_ID, null, GLOBAL_MAX_CAP),
        ).rejects.toBeDefined();
      });
    });

    describe('reservedWithdrawals', () => {
      it('answers the member GoGoCash withdrawals in every reserved status, and no other', async () => {
        await harness.store(
          'withdraws',
          withdrawal(1, { status: 'pending' }),
          withdrawal(2, { status: 'awaiting_payout_details' }),
          withdrawal(3, { status: 'approved' }),
          withdrawal(4, { status: 'paid' }),
          withdrawal(5, { status: 'completed' }),
          // Decoys, each wrong in one clause.
          withdrawal(6, { status: 'rejected' }),
          withdrawal(7, { status: 'returned' }),
          withdrawal(8, { status: 'Pending' }),
          withdrawal(9, { user_id: OTHER_ID }),
          withdrawal(10, { user_id: MEMBER_HEX }),
          withdrawal(11, { mycashback_id: [ACCOUNT_1] }),
          withdrawal(12, { mycashback_id: undefined }),
        );

        const rows = await port.reservedWithdrawals(MEMBER_ID);

        expectPlainRow(rows);
        expect(idsOf(rows)).toEqual(
          hexIds(
            idOf(ROW, 0x301),
            idOf(ROW, 0x302),
            idOf(ROW, 0x303),
            idOf(ROW, 0x304),
            idOf(ROW, 0x305),
          ),
        );
      });

      it('answers each withdrawal as stored, with no default added', async () => {
        await harness.store('withdraws', {
          _id: idOf(ROW, 0x301),
          user_id: MEMBER_ID,
          mycashback_id: [],
          status: 'paid',
          currency: 'USDT',
          amount_total: '7.5',
        });

        const rows = await port.reservedWithdrawals(MEMBER_ID);

        expect(rows).toEqual([
          {
            _id: idOf(ROW, 0x301),
            user_id: MEMBER_ID,
            mycashback_id: [],
            status: 'paid',
            currency: 'USDT',
            amount_total: '7.5',
          },
        ]);
        // The stored text comes back as text, and the row type says so: it
        // reads `number | string`, which has no `toFixed` (type-checked by
        // `tsc`, not by Jest).
        expect(typeof rows[0].amount_total).toBe('string');
        // @ts-expect-error `amount_total` is `number | string`: a string has no `toFixed`
        expect(rows[0].amount_total.toFixed).toBeUndefined();
      });

      it('answers an empty list when the member has none', async () => {
        await harness.store('withdraws', withdrawal(1, { user_id: OTHER_ID }));
        await expect(port.reservedWithdrawals(MEMBER_ID)).resolves.toEqual([]);
      });

      it('rejects on a failing store instead of answering an empty list', async () => {
        await expect(
          harness.brokenPort().reservedWithdrawals(MEMBER_ID),
        ).rejects.toBeDefined();
      });
    });

    describe('walletAdjustments', () => {
      it('answers every adjustment of the member as stored, and no other', async () => {
        await harness.store(
          'walletAdjustments',
          adjustment(1),
          adjustment(2, { type: 'debit', amount: 2.5, currency: undefined }),
          adjustment(3, { user_id: OTHER_ID }),
          adjustment(4, { user_id: MEMBER_HEX }),
        );

        const rows = await port.walletAdjustments(MEMBER_ID);

        expectPlainRow(rows);
        expect(idsOf(rows)).toEqual(hexIds(idOf(ROW, 0x401), idOf(ROW, 0x402)));
        const debit = rows.find(
          (row) => String(row._id) === idOf(ROW, 0x402).toHexString(),
        ) as unknown as Row;
        expect('currency' in debit).toBe(false);
      });

      it('answers an empty list when the member has none', async () => {
        await expect(port.walletAdjustments(MEMBER_ID)).resolves.toEqual([]);
      });

      it('rejects on a failing store instead of answering an empty list', async () => {
        await expect(
          harness.brokenPort().walletAdjustments(MEMBER_ID),
        ).rejects.toBeDefined();
      });
    });

    describe('findMyCashbackAccount', () => {
      it('answers the account with the id, as stored, or null', async () => {
        await harness.store(
          'myCashbackAccounts',
          account(ACCOUNT_2),
          account(ACCOUNT_1, { balance: undefined }),
        );

        await expect(
          port.findMyCashbackAccount(ACCOUNT_1.toHexString()),
        ).resolves.toEqual({
          _id: ACCOUNT_1,
          buyerId: `buyer-${ACCOUNT_1.toHexString().slice(-4)}`,
          buyerToken: 'synthetic-token',
        });
        await expect(
          port.findMyCashbackAccount(ACCOUNT_3.toHexString()),
        ).resolves.toBeNull();
      });

      it('rejects on a failing store instead of answering null', async () => {
        await expect(
          harness.brokenPort().findMyCashbackAccount(ACCOUNT_1.toHexString()),
        ).rejects.toBeDefined();
      });
    });

    describe('findMyCashbackOwner', () => {
      it('answers the member who holds the account, whole, by ObjectId or hex text', async () => {
        await harness.store(
          'users',
          member(OTHER_ID, { mycashback_linked_ids: [ACCOUNT_2] }),
          member(MEMBER_ID, {
            mycashback_linked_ids: [ACCOUNT_3, ACCOUNT_1],
            market: undefined,
          }),
        );

        const byId = await port.findMyCashbackOwner(ACCOUNT_1);
        const byHex = await port.findMyCashbackOwner(ACCOUNT_1.toHexString());

        expectPlainRow(byId);
        expect(String(byId!._id)).toBe(MEMBER_HEX);
        expect(String(byHex!._id)).toBe(MEMBER_HEX);
        expect((byId as unknown as Row).legacy_note).toBe(
          'kept from an old import',
        );
        // Hydrated: the schema's default market is filled in.
        expect(byId!.market).toBe('TH');
      });

      it('answers null when nobody holds the account', async () => {
        await harness.store(
          'users',
          member(MEMBER_ID, { mycashback_linked_ids: [ACCOUNT_2] }),
          member(OTHER_ID, {
            mycashback_linked_ids: [ACCOUNT_1.toHexString()],
          }),
        );
        await expect(port.findMyCashbackOwner(ACCOUNT_1)).resolves.toBeNull();
      });

      it('answers null without reading for an id that is not an id', async () => {
        await expect(
          harness.brokenPort().findMyCashbackOwner('not-an-id'),
        ).resolves.toBeNull();
      });

      it('rejects on a failing store instead of answering null', async () => {
        await expect(
          harness.brokenPort().findMyCashbackOwner(ACCOUNT_1),
        ).rejects.toBeDefined();
      });
    });

    describe('myCashbackAccounts', () => {
      it('answers the accounts with the ids, as stored, and no other', async () => {
        await harness.store(
          'myCashbackAccounts',
          account(ACCOUNT_1),
          account(ACCOUNT_2),
          account(ACCOUNT_3),
        );

        const rows = await port.myCashbackAccounts([ACCOUNT_3, ACCOUNT_1]);

        expectPlainRow(rows);
        expect(idsOf(rows)).toEqual(hexIds(ACCOUNT_1, ACCOUNT_3));
        expect(rows.find((row) => ACCOUNT_1.equals(row._id))).toEqual(
          account(ACCOUNT_1),
        );
      });

      it('answers an empty list for no ids', async () => {
        await harness.store('myCashbackAccounts', account(ACCOUNT_1));
        await expect(port.myCashbackAccounts([])).resolves.toEqual([]);
      });

      it('rejects on a failing store instead of answering an empty list', async () => {
        await expect(
          harness.brokenPort().myCashbackAccounts([ACCOUNT_1]),
        ).rejects.toBeDefined();
      });
    });

    describe('myCashbackReservedWithdrawals', () => {
      it('answers the reserved, unvoided withdrawals of the accounts, under any member', async () => {
        await harness.store(
          'withdraws',
          withdrawal(1, { mycashback_id: [ACCOUNT_1] }),
          withdrawal(2, {
            mycashback_id: [ACCOUNT_3, ACCOUNT_2],
            status: 'paid',
            user_id: OTHER_ID,
          }),
          withdrawal(3, {
            mycashback_id: [ACCOUNT_1],
            status: 'awaiting_payout_details',
            mycashback_voided_at: null,
          }),
          // Decoys, each wrong in one clause.
          withdrawal(4, {
            mycashback_id: [ACCOUNT_1],
            mycashback_voided_at: new Date('2026-11-01T00:00:00.000Z'),
          }),
          withdrawal(5, { mycashback_id: [ACCOUNT_1], status: 'rejected' }),
          withdrawal(6, { mycashback_id: [ACCOUNT_1], status: 'Paid' }),
          withdrawal(7, { mycashback_id: [ACCOUNT_3] }),
          withdrawal(8, { mycashback_id: [] }),
        );

        const rows = await port.myCashbackReservedWithdrawals([
          ACCOUNT_1,
          ACCOUNT_2,
        ]);

        expectPlainRow(rows);
        expect(idsOf(rows)).toEqual(
          hexIds(idOf(ROW, 0x301), idOf(ROW, 0x302), idOf(ROW, 0x303)),
        );
      });

      it('answers an empty list for no accounts', async () => {
        await harness.store('withdraws', withdrawal(1, { mycashback_id: [] }));
        await expect(port.myCashbackReservedWithdrawals([])).resolves.toEqual(
          [],
        );
      });

      it('rejects on a failing store instead of answering an empty list', async () => {
        await expect(
          harness.brokenPort().myCashbackReservedWithdrawals([ACCOUNT_1]),
        ).rejects.toBeDefined();
      });
    });

    describe('D11: every money vector reads back to its minor unit', () => {
      const vectors = moneyVectors();

      it('covers the 2- and 6-decimal groups of the rule', () => {
        expect(vectors.length).toBeGreaterThanOrEqual(50);
        expect(new Set(vectors.map((vector) => vector.scale))).toEqual(
          new Set([2, 6]),
        );
      });

      it('answers each stored amount as the same double, so its minor units are the vector', async () => {
        const amounts = vectors.map((vector) => Number(vector.input));
        await harness.store(
          'offers',
          ...amounts.map((amount, i) => offer(1000 + i, { max_cap: amount })),
        );
        await harness.store(
          'conversions',
          ...amounts.map((amount, i) =>
            conversion(i, { offer_id: `offer-${1000 + i}`, payout: amount }),
          ),
        );
        await harness.store(
          'withdraws',
          ...amounts.map((amount, i) =>
            withdrawal(i, {
              amount_total: amount,
              amount_net: amount,
              mycashback_id: [],
            }),
          ),
          ...amounts.map((amount, i) =>
            withdrawal(1000 + i, {
              amount_total: amount,
              amount_net: amount,
              mycashback_id: [ACCOUNT_1],
            }),
          ),
        );
        await harness.store(
          'walletAdjustments',
          ...amounts.map((amount, i) => adjustment(i, { amount })),
        );
        await harness.store(
          'myCashbackAccounts',
          account(ACCOUNT_1, {
            balance: amounts.map((amount) => ({ amount, currency: 'THB' })),
          }),
        );

        const conversions = await port.withdrawableConversions(
          MEMBER_ID,
          null,
          GLOBAL_MAX_CAP,
        );
        const reserved = await port.reservedWithdrawals(MEMBER_ID);
        const adjustments = await port.walletAdjustments(MEMBER_ID);
        const [mcb] = await port.myCashbackAccounts([ACCOUNT_1]);
        const companions = await port.myCashbackReservedWithdrawals([
          ACCOUNT_1,
        ]);

        const by = <T extends object>(rows: readonly T[], key: string) =>
          new Map(rows.map((row) => [String((row as Row)[key]), row]));
        const conversionsByRef = by(conversions, 'conversion_id');
        const reservedById = by(reserved, '_id');
        const adjustmentsById = by(adjustments, '_id');
        const companionsById = by(companions, '_id');

        const mismatches: string[] = [];
        vectors.forEach((vector, i) => {
          const amount = amounts[i];
          const read: Array<[string, unknown]> = [
            ['payout', conversionsByRef.get(`p24-${i}`)?.payout],
            // A shop cap at or below 0 is Off and pays the global cap.
            ...(amount > 0
              ? [
                  ['max_cap', conversionsByRef.get(`p24-${i}`)?.max_cap] as [
                    string,
                    unknown,
                  ],
                ]
              : []),
            [
              'amount_total',
              reservedById.get(idOf(ROW, 0x300 + i).toHexString())
                ?.amount_total,
            ],
            [
              'adjustment',
              adjustmentsById.get(idOf(ROW, 0x400 + i).toHexString())?.amount,
            ],
            [
              'mycashback balance',
              (mcb?.balance as unknown as Row[] | undefined)?.[i]?.amount,
            ],
            [
              'mycashback amount_net',
              companionsById.get(idOf(ROW, 0x300 + 1000 + i).toHexString())
                ?.amount_net,
            ],
          ];
          for (const [what, value] of read) {
            const same =
              typeof value === 'number' &&
              Object.is(value, amount) &&
              minorOf(value, vector.scale) === vector.minor;
            if (!same) {
              mismatches.push(
                `${vector.group} ${vector.input} ${what}: ${String(value)}`,
              );
            }
          }
        });
        expect(mismatches).toEqual([]);
        expect(conversions).toHaveLength(vectors.length);
      });
    });
  });
}
