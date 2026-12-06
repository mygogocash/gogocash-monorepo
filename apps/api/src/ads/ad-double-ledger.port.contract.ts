import { ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { POINT_IDEMPOTENCY_KEY_CONFLICT } from 'src/point/point-ledger-idempotency';

import { reverseQuestTaskAdDouble } from './ad-double-reversal';
import type {
  AdDoubleLedgerPort,
  AdDoubleReversalRow,
} from './ad-double-ledger.port';

/**
 * The contract every `AdDoubleLedgerPort` adapter keeps (#6403 Part 14a). The
 * MongoDB adapter runs it on a real replica set
 * (`ad-double-ledger.port.contract.mongo.spec.ts`, the authority) and on the
 * in-memory fake in CI (`ad-double-ledger.port.contract.fake.spec.ts`).
 *
 * Each condition of a filter is named by a row that matches every other
 * condition and differs in that one alone. Every method fails with the
 * store's error when the store is down, never with an empty answer. The
 * reversal write is a money write (it books a `remove` row), so it is checked
 * for its race, its replay, a run that commits, a run that fails after it,
 * and a rival that wins between the store's check and its insert; and the
 * reversal helper (`reverseQuestTaskAdDouble`) is run over each store for the
 * same conditions.
 */

type Row = Record<string, unknown>;

export interface AdDoubleLedgerContractHarness {
  port(): AdDoubleLedgerPort;
  /** The transaction port of the same store. */
  transactions(): TransactionPort;
  /** Empties the ledger. */
  reset(): Promise<void>;
  /** Stores rows outside the port, as given, with no timestamp added. */
  store(...rows: Row[]): Promise<void>;
  /** Every committed row without `_id` and `__v`, by idempotency key. */
  stored(): Promise<Row[]>;
  /** A port whose store fails every read and every write. */
  brokenPort(): AdDoubleLedgerPort;
  /**
   * A port whose next reversal insert loses a race: `rival` is committed
   * outside any transaction, and the insert then fails with the store's own
   * duplicate error, as when a rival books the key between the store's check
   * and its insert. Every other call is the store's own.
   */
  racedPort(rival: Row): AdDoubleLedgerPort;
  /** True only for the store's own duplicate-key error. */
  isStoreDuplicate(error: unknown): boolean;
  /** True only for the broken store's failure. */
  isStoreDownError(error: unknown): boolean;
}

const MEMBER = new Types.ObjectId('6500000000000000000000a1');
const OTHER_MEMBER = new Types.ObjectId('6500000000000000000000a2');
const idAt = (n: number) =>
  new Types.ObjectId(n.toString(16).padStart(24, '0'));
const minute = (n: number) => new Date(Date.UTC(2026, 10, 20, 0, n));

/** A stored ledger row. */
function ledgerRow(n: number, extra: Row = {}): Row {
  return {
    _id: idAt(n),
    user_id: MEMBER,
    conversion_id: 0,
    point: 20,
    type: 'add',
    action: 'quest_task_v2',
    idempotency_key: `row:${String(n).padStart(3, '0')}`,
    createdAt: minute(n),
    updatedAt: minute(n),
    ...extra,
  };
}

/** A row as `stored()` answers it. */
function asStored(row: Row): Row {
  const { _id: _rowId, __v: _version, ...rest } = row;
  return rest;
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

const AWARD = `quest:6600000000000000000000c1:task:task_scan:user:${MEMBER.toHexString()}`;
const DOUBLE_KEY = `ad_double:v1:${AWARD}`;
const REVERSAL_KEY = `${DOUBLE_KEY}:compensation`;

/** The reversal row a double of 20 points books. */
function reversalRow(
  extra: Partial<AdDoubleReversalRow> = {},
): AdDoubleReversalRow {
  return {
    user_id: MEMBER,
    conversion_id: 0,
    point: 20,
    type: 'remove',
    action: 'quest_task_ad_double',
    idempotency_key: REVERSAL_KEY,
    ...extra,
  };
}

/** The double the reversal takes back. */
const doubleRow = (n: number, extra: Row = {}): Row =>
  ledgerRow(n, {
    action: 'quest_task_ad_double',
    idempotency_key: DOUBLE_KEY,
    ...extra,
  });

export function describeAdDoubleLedgerPortContract(
  name: string,
  harness: () => AdDoubleLedgerContractHarness,
): void {
  describe(`AdDoubleLedgerPort contract: ${name}`, () => {
    let h: AdDoubleLedgerContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const inRun = <T>(work: (tx: TransactionToken) => Promise<T>) =>
      h.transactions().run(work);

    /** `work` in a run that then fails: the run must leave nothing. */
    async function inFailedRun(
      work: (tx: TransactionToken) => Promise<unknown>,
    ): Promise<void> {
      const boom = new Error('the run fails after the write');
      await expect(
        inRun(async (tx) => {
          await work(tx);
          throw boom;
        }),
      ).rejects.toBe(boom);
    }

    /** The broken store must fail the call with its own error. */
    async function expectStoreDown(call: () => unknown): Promise<void> {
      await h.store(ledgerRow(1));
      const error = await failureOf(call);
      expect(h.isStoreDownError(error)).toBe(true);
    }

    describe('rowByKey', () => {
      it('answers the row stored under the key with every field as stored, and not a neighbour', async () => {
        const wanted = ledgerRow(1, { legacy_note: 'kept' });
        await h.store(ledgerRow(2), wanted, ledgerRow(3));

        await expect(h.port().rowByKey('row:001')).resolves.toEqual(wanted);
      });

      it('answers values as stored, not read through the schema', async () => {
        const wanted = ledgerRow(1, {
          user_id: MEMBER.toHexString(),
          point: '20',
        });
        await h.store(wanted);

        await expect(h.port().rowByKey('row:001')).resolves.toEqual(wanted);
      });

      it('answers null when no row holds the key', async () => {
        await h.store(ledgerRow(1));

        await expect(h.port().rowByKey('row:009')).resolves.toBeNull();
      });

      it('rejects when the database fails', async () => {
        await expectStoreDown(() => h.brokenPort().rowByKey('row:001'));
      });
    });

    describe('grantCandidates', () => {
      const from = minute(10);
      const to = minute(20);
      const query = (limit = 100) => ({
        member: MEMBER,
        actions: ['daily_checkin', 'quest_task_v2'],
        from,
        to,
        limit,
      });

      it("answers the member's add rows of the actions created in [from, to), newest first, and no row that differs in one condition", async () => {
        const atFrom = ledgerRow(10, { createdAt: from });
        const checkin = ledgerRow(12, { action: 'daily_checkin' });
        const quest = ledgerRow(15);
        const lastMinute = ledgerRow(19);
        await h.store(
          atFrom,
          checkin,
          quest,
          lastMinute,
          ledgerRow(20, { createdAt: to }),
          ledgerRow(9),
          ledgerRow(13, { user_id: OTHER_MEMBER }),
          ledgerRow(14, { user_id: MEMBER.toHexString() }),
          ledgerRow(16, { type: 'remove' }),
          ledgerRow(17, { action: 'quest_task_ad_double' }),
        );

        await expect(h.port().grantCandidates(query())).resolves.toEqual([
          lastMinute,
          quest,
          checkin,
          atFrom,
        ]);
      });

      it('answers at most the limit, the newest', async () => {
        await h.store(ledgerRow(11), ledgerRow(13), ledgerRow(12));

        await expect(h.port().grantCandidates(query(2))).resolves.toEqual([
          ledgerRow(13),
          ledgerRow(12),
        ]);
      });

      it('rejects when the database fails', async () => {
        await expectStoreDown(() => h.brokenPort().grantCandidates(query()));
      });
    });

    describe('rowsByKeys', () => {
      it('answers every row whose key is listed, and no other', async () => {
        await h.store(ledgerRow(1), ledgerRow(2), ledgerRow(3));

        const rows = await h
          .port()
          .rowsByKeys(['row:001', 'row:003', 'row:009']);
        expect(
          [...rows].sort((a, b) =>
            String(a.idempotency_key).localeCompare(String(b.idempotency_key)),
          ),
        ).toEqual([ledgerRow(1), ledgerRow(3)]);
      });

      it('answers nothing for no keys', async () => {
        await h.store(ledgerRow(1));

        await expect(h.port().rowsByKeys([])).resolves.toEqual([]);
      });

      it('rejects when the database fails', async () => {
        await expectStoreDown(() => h.brokenPort().rowsByKeys(['row:001']));
      });
    });

    describe('awardRows', () => {
      const prefix = `${AWARD}:epoch:`;

      it("answers the member's rows from the prefix up to the prefix and U+FFFF, and no row that differs in one condition", async () => {
        const exact = ledgerRow(1, { idempotency_key: prefix });
        const epoch0 = ledgerRow(2, { idempotency_key: `${prefix}0` });
        const reversal = ledgerRow(3, {
          idempotency_key: `${prefix}0:compensation`,
          type: 'remove',
        });
        await h.store(
          exact,
          epoch0,
          reversal,
          ledgerRow(4, {
            idempotency_key: `${prefix}1`,
            user_id: OTHER_MEMBER,
          }),
          ledgerRow(5, {
            idempotency_key: `${prefix}2`,
            user_id: MEMBER.toHexString(),
          }),
          ledgerRow(6, { idempotency_key: `${AWARD}:epoch;` }),
          ledgerRow(7, { idempotency_key: `${AWARD}:epoch` }),
        );

        const rows = await h.port().awardRows(MEMBER, prefix);
        expect(
          [...rows].sort((a, b) =>
            String(a.idempotency_key).localeCompare(String(b.idempotency_key)),
          ),
        ).toEqual([exact, epoch0, reversal]);
      });

      it('rejects when the database fails', async () => {
        await expectStoreDown(() =>
          h.brokenPort().awardRows(MEMBER, `${AWARD}:epoch:`),
        );
      });
    });

    describe('entryByKey', () => {
      it('answers the row under the key read through the schema (a point stored as text is a number; a member id stays as stored), and not a neighbour', async () => {
        await h.store(
          ledgerRow(2),
          ledgerRow(1, { user_id: MEMBER.toHexString(), point: '20' }),
        );

        await expect(h.port().entryByKey('row:001', null)).resolves.toEqual(
          ledgerRow(1, { user_id: MEMBER.toHexString() }),
        );
      });

      it('answers null when no row holds the key', async () => {
        await h.store(ledgerRow(1));

        await expect(h.port().entryByKey('row:009', null)).resolves.toBeNull();
      });

      it("in a run, sees the run's own reversal, which nothing outside the run sees before it commits", async () => {
        const seen = await inRun(async (tx) => {
          await h.port().insertReversal(reversalRow(), tx);
          return {
            inside: await h.port().entryByKey(REVERSAL_KEY, tx),
            outside: await h.port().entryByKey(REVERSAL_KEY, null),
          };
        });

        expect(seen.inside).toMatchObject(reversalRow());
        expect(seen.outside).toBeNull();
      });

      it('rejects when the database fails', async () => {
        await expectStoreDown(() => h.brokenPort().entryByKey('row:001', null));
      });
    });

    describe('insertReversal', () => {
      it('books the row as given with the store times, answers created, and leaves a neighbour alone', async () => {
        await h.store(ledgerRow(1));

        await expect(
          h.port().insertReversal(reversalRow(), null),
        ).resolves.toBe('created');

        const rows = await h.stored();
        expect(rows).toEqual([
          {
            ...reversalRow(),
            createdAt: expect.any(Date),
            updatedAt: expect.any(Date),
          },
          asStored(ledgerRow(1)),
        ]);
      });

      it('answers exists and leaves every field of a row already under the key but its updatedAt, which the store sets', async () => {
        const bound = ledgerRow(1, {
          idempotency_key: REVERSAL_KEY,
          point: 5,
          type: 'remove',
        });
        await h.store(bound);

        await expect(
          h.port().insertReversal(reversalRow(), null),
        ).resolves.toBe('exists');
        await expect(h.stored()).resolves.toEqual([
          { ...asStored(bound), updatedAt: expect.any(Date) },
        ]);
      });

      it('a replay books no second row and answers exists', async () => {
        await expect(
          h.port().insertReversal(reversalRow(), null),
        ).resolves.toBe('created');
        await expect(
          h.port().insertReversal(reversalRow(), null),
        ).resolves.toBe('exists');

        expect(
          (await h.stored()).filter(
            (row) => row.idempotency_key === REVERSAL_KEY,
          ),
        ).toHaveLength(1);
      });

      it('two inserts at once book one row, and exactly one answers created', async () => {
        for (let round = 0; round < 5; round += 1) {
          await h.reset();
          const answers = await Promise.all([
            h.port().insertReversal(reversalRow(), null),
            h.port().insertReversal(reversalRow(), null),
          ]);

          expect([...answers].sort()).toEqual(['created', 'exists']);
          expect(await h.stored()).toEqual([
            {
              ...reversalRow(),
              createdAt: expect.any(Date),
              updatedAt: expect.any(Date),
            },
          ]);
        }
      });

      it('outside a run, a store duplicate from a rival that won is exists', async () => {
        const rival = ledgerRow(9, { ...reversalRow() });

        await expect(
          h.racedPort(rival).insertReversal(reversalRow(), null),
        ).resolves.toBe('exists');
        await expect(h.stored()).resolves.toEqual([asStored(rival)]);
      });

      it('inside a run, a store duplicate is rethrown unchanged, and the run books nothing of its own', async () => {
        const rival = ledgerRow(9, { ...reversalRow() });
        let thrown: unknown = ANSWERED;

        const failure = await failureOf(() =>
          inRun(async (tx) => {
            try {
              await h.racedPort(rival).insertReversal(reversalRow(), tx);
            } catch (error) {
              thrown = error;
              throw error;
            }
          }),
        );

        expect(h.isStoreDuplicate(thrown)).toBe(true);
        expect(failure).toBeInstanceOf(DuplicateKeyError);
        await expect(h.stored()).resolves.toEqual([asStored(rival)]);
      });

      it('in a run that commits, the row is booked with the run', async () => {
        await expect(
          inRun((tx) => h.port().insertReversal(reversalRow(), tx)),
        ).resolves.toBe('created');

        expect(await h.stored()).toEqual([
          {
            ...reversalRow(),
            createdAt: expect.any(Date),
            updatedAt: expect.any(Date),
          },
        ]);
      });

      it('a run that fails after the insert leaves no row', async () => {
        await h.store(ledgerRow(1));

        await inFailedRun((tx) => h.port().insertReversal(reversalRow(), tx));

        await expect(h.stored()).resolves.toEqual([asStored(ledgerRow(1))]);
      });

      it('rejects when the database fails, and never answers exists', async () => {
        await expectStoreDown(() =>
          h.brokenPort().insertReversal(reversalRow(), null),
        );
      });
    });

    describe('reverseQuestTaskAdDouble over the port (money)', () => {
      const reverse = (
        port: AdDoubleLedgerPort,
        tx: TransactionToken | null = null,
      ) => reverseQuestTaskAdDouble({ ledger: port, awardIdentity: AWARD, tx });

      it('books one remove row for the double and reports it created', async () => {
        await h.store(doubleRow(1));

        await expect(reverse(h.port())).resolves.toEqual({
          reversed: true,
          points: 20,
          created: true,
        });
        expect(
          (await h.stored()).filter(
            (row) => row.idempotency_key === REVERSAL_KEY,
          ),
        ).toEqual([
          {
            ...reversalRow(),
            createdAt: expect.any(Date),
            updatedAt: expect.any(Date),
          },
        ]);
      });

      it('a replay books no second row and reports created false', async () => {
        await h.store(doubleRow(1));

        await reverse(h.port());
        await expect(reverse(h.port())).resolves.toEqual({
          reversed: true,
          points: 20,
          created: false,
        });
        expect(
          (await h.stored()).filter(
            (row) => row.idempotency_key === REVERSAL_KEY,
          ),
        ).toHaveLength(1);
      });

      it('two reversals at once book one row, and exactly one reports created', async () => {
        for (let round = 0; round < 5; round += 1) {
          await h.reset();
          await h.store(doubleRow(1));

          const answers = await Promise.all([
            reverse(h.port()),
            reverse(h.port()),
          ]);

          expect(answers.map((answer) => answer.reversed)).toEqual([
            true,
            true,
          ]);
          expect(answers.filter((answer) => answer.created)).toHaveLength(1);
          expect(
            (await h.stored()).filter(
              (row) => row.idempotency_key === REVERSAL_KEY,
            ),
          ).toHaveLength(1);
        }
      });

      it('a key bound to another amount is refused with POINT_IDEMPOTENCY_KEY_CONFLICT, and the bound row keeps every field but its updatedAt', async () => {
        const bound = ledgerRow(2, {
          ...reversalRow(),
          point: 5,
        });
        await h.store(doubleRow(1), bound);

        const error = await failureOf(() => reverse(h.port()));

        expect(error).toBeInstanceOf(ConflictException);
        expect((error as ConflictException).getResponse()).toMatchObject({
          code: POINT_IDEMPOTENCY_KEY_CONFLICT,
        });
        await expect(h.stored()).resolves.toEqual([
          asStored(doubleRow(1)),
          { ...asStored(bound), updatedAt: expect.any(Date) },
        ]);
      });

      it('outside a run, a reversal that loses the insert reads the winner back and reports created false', async () => {
        await h.store(doubleRow(1));
        const rival = ledgerRow(9, { ...reversalRow() });

        await expect(reverse(h.racedPort(rival))).resolves.toEqual({
          reversed: true,
          points: 20,
          created: false,
        });
      });

      it('in a run that commits, the reversal commits with it', async () => {
        await h.store(doubleRow(1));

        await expect(inRun((tx) => reverse(h.port(), tx))).resolves.toEqual({
          reversed: true,
          points: 20,
          created: true,
        });
        expect(
          (await h.stored()).filter(
            (row) => row.idempotency_key === REVERSAL_KEY,
          ),
        ).toHaveLength(1);
      });

      it('a run that fails after the reversal leaves no reversal row', async () => {
        await h.store(doubleRow(1));

        await inFailedRun((tx) => reverse(h.port(), tx));

        await expect(h.stored()).resolves.toEqual([asStored(doubleRow(1))]);
      });
    });
  });
}
