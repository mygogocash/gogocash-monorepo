import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import { flagSourceOf, systemFlag } from 'src/common/transaction-flag-source';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  AdminActivityService,
  AppendActivityInput,
} from '../activity/admin-activity.service';
import { dashboardRange } from '../dashboard/dashboard-range';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import {
  FLAGGED,
  GUARD_PARITY_REASONS,
  STORED_FLAG_SHAPES,
  adminStampedFlag,
  flagStoredBeforeTheStamp,
} from './testing/transaction-flag-rows';
import {
  runTransactionFlagMarketBackfill,
  type TransactionFlagMarketBackfillPort,
} from './transaction-flag-market-backfill';
import type { TransactionKind, TransactionsPort } from './transactions.port';
import { TransactionsService } from './transactions.service';

/**
 * The contract every `TransactionsPort` adapter keeps (#6405 Part 2). The
 * MongoDB adapter runs it on a real replica set and on in-memory stand-ins for
 * its models (CI); a later store runs the same suite.
 *
 * - **Decoys.** For each condition of a method, a row that differs from the
 *   wanted row in that condition alone, stored BEFORE the wanted row and with
 *   a lower id, which the call must leave out or leave alone; for each value
 *   of a list and each branch of an `$or`, a row that matches through it
 *   alone. An unknown id sorts below every stored row of its kind, so an id
 *   clause widened either way answers a row. Each sort is pinned by rows
 *   stored in another order, each bound by one row more than it, each
 *   projection by the exact keys of its rows.
 * - **Both kinds.** Every by-kind method runs on conversions and on
 *   withdrawals, with a row of the other kind holding the same id.
 * - **The filters the service builds** (market scope, status, search, range,
 *   flagged only, the personal-data clauses) cross the port as the service
 *   built them, so the last section drives `TransactionsService` over the
 *   port and gives each clause its decoy on this store.
 * - **The system-hold guard.** Remove flag's guard is decided by the store
 *   at the write. The parity table stores a flag from before the stamp whose
 *   reason is blank to JavaScript in six ways; the server reads four of them
 *   as a machine reason (#6846 round 4, Open Low L2), on both kinds.
 * - **Failures.** A store failure is a rejection from every method, never an
 *   empty list, a null, a zero or `false`.
 */
type Row = Record<string, unknown>;

export type TransactionsCollection =
  'conversions' | 'withdrawals' | 'accounts' | 'events';

export interface TransactionsContractHarness {
  port(): TransactionsPort;
  /**
   * The same port, except that `hook` runs once just before its next flag
   * write reaches the store: another writer between a read and that write.
   */
  portRacing(hook: () => Promise<void>): TransactionsPort;
  /** Empties the four collections. */
  reset(): Promise<void>;
  /** Stores rows outside the port, as given, in the order given. */
  insert(rows: Partial<Record<TransactionsCollection, Row[]>>): Promise<void>;
  /** One collection's rows as stored, every field, in the order stored. */
  stored(collection: TransactionsCollection): Promise<Row[]>;
  /** Another writer's `$set` on one row by its id, outside the port. */
  set(
    collection: TransactionsCollection,
    id: unknown,
    fields: Row,
  ): Promise<void>;
  /** The store's own id for 24 hexadecimal characters. */
  idOf(hex: string): unknown;
  /** The 24 hexadecimal characters of a store id. */
  hexOf(id: unknown): string;
  /** A port whose store fails every read and refuses every write. */
  brokenPort(): TransactionsPort;
  /** True only for the broken store's own failure, never another error. */
  isStoreDownError(error: unknown): boolean;
}

/**
 * What a call fails with. It must fail: a call that answers instead returns a
 * marker the caller's `expect` rejects, so a swallowed store error cannot pass.
 */
const ANSWERED = Symbol('answered instead of failing');
async function failureOf(call: () => unknown): Promise<unknown> {
  try {
    await call();
  } catch (error) {
    return error;
  }
  return ANSWERED;
}

/** Every item of a stream, in the order streamed. */
async function drain<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = [];
  for await (const item of stream) items.push(item);
  return items;
}

/** A 24-hex id, zero-padded, so numeric order and byte order agree. */
const hexAt = (kind: number, n: number) =>
  `${kind.toString(16)}${n.toString(16).padStart(23, '0')}`;
const conversionHex = (n: number) => hexAt(0xc, n);
const withdrawalHex = (n: number) => hexAt(0xd, n);
const memberHex = (n: number) => hexAt(0xb, n);
const accountHex = (n: number) => hexAt(0xa, n);
const eventHex = (n: number) => hexAt(0xe, n);
/** Each kind's unknown id: it sorts below every stored row of that kind. */
const UNKNOWN: Record<TransactionKind, string> = {
  conversion: conversionHex(0),
  withdrawal: withdrawalHex(0),
};

const NOW = new Date('2026-11-20T05:00:00.000Z');
const at = (iso: string) => new Date(iso);
const SWITCH = 'SYSTEM_FLAG_REMOVAL_REFUSE_ENABLED';
const ACTOR = { id: 'admin-1', label: 'ops@example.invalid', role: 'approver' };
const NOTE = 'Synthetic note the admin typed';
const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const VN_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};
const NO_COUNTRY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

/** Ids as text and dates as instants, so rows from any store compare. */
function shown(value: unknown): unknown {
  if (value instanceof Date) return `date:${value.toISOString()}`;
  if (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  ) {
    return `id:${(value as { toHexString(): string }).toHexString()}`;
  }
  if (Array.isArray(value)) return value.map(shown);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Row).map(([key, inner]) => [key, shown(inner)]),
    );
  }
  return value;
}

/** A row as `shown`, without the write's own `updatedAt` stamp. */
function shownWithoutStamp(row: Row): unknown {
  const { updatedAt: _stamp, ...rest } = row;
  return shown(rest);
}

const sortedKeys = (row: unknown) => Object.keys(row as Row).sort();

export function describeTransactionsPortContract(
  name: string,
  harness: () => TransactionsContractHarness,
): void {
  describe(`TransactionsPort contract: ${name}`, () => {
    let h: TransactionsContractHarness;
    const savedSwitch = process.env[SWITCH];

    beforeEach(async () => {
      h = harness();
      await h.reset();
      delete process.env[SWITCH];
    });

    afterEach(() => {
      if (savedSwitch === undefined) delete process.env[SWITCH];
      else process.env[SWITCH] = savedSwitch;
    });

    /** A stored conversion of member 1, in TH, not flagged. */
    const conversion = (n: number, fields: Row = {}): Row => ({
      _id: h.idOf(conversionHex(n)),
      user_id: h.idOf(memberHex(1)),
      aff_sub1: 'guest-click',
      offer_name: 'Alpha Shop',
      payout: 10,
      currency: 'THB',
      conversion_status: 'pending',
      datetime_conversion: at('2026-11-10T03:00:00.000Z'),
      createdAt: at('2026-11-10T04:00:00.000Z'),
      market: 'TH',
      flagged: false,
      ...fields,
    });
    /** A stored withdrawal of member 1, in TH, not flagged. */
    const withdrawal = (n: number, fields: Row = {}): Row => ({
      _id: h.idOf(withdrawalHex(n)),
      user_id: h.idOf(memberHex(1)),
      amount_total: 500,
      currency: 'THB',
      status: 'pending',
      account_name: 'Ann Member',
      bank_name: 'Synthetic Bank',
      createdAt: at('2026-11-10T03:00:00.000Z'),
      market: 'TH',
      flagged: false,
      ...fields,
    });
    const KINDS: ReadonlyArray<{
      kind: TransactionKind;
      collection: 'conversions' | 'withdrawals';
      other: 'conversions' | 'withdrawals';
      row: (n: number, fields?: Row) => Row;
      /** A row of the other kind, with the id of this kind's row `n`. */
      twin: (n: number, fields?: Row) => Row;
      hex: (n: number) => string;
    }> = [
      {
        kind: 'conversion',
        collection: 'conversions',
        other: 'withdrawals',
        row: (n, fields) => conversion(n, fields),
        twin: (n, fields) =>
          withdrawal(0, { _id: h.idOf(conversionHex(n)), ...fields }),
        hex: conversionHex,
      },
      {
        kind: 'withdrawal',
        collection: 'withdrawals',
        other: 'conversions',
        row: (n, fields) => withdrawal(n, fields),
        twin: (n, fields) =>
          conversion(0, { _id: h.idOf(withdrawalHex(n)), ...fields }),
        hex: withdrawalHex,
      },
    ];
    const idsOf = (rows: readonly Row[]) => rows.map((row) => h.hexOf(row._id));
    const storedById = async (collection: TransactionsCollection) =>
      new Map(
        (await h.stored(collection)).map((row) => [h.hexOf(row._id), row]),
      );

    describe('lists and counts', () => {
      it('listConversions answers the rows the filter matches, newest purchase first, at most the limit, each with every stored field', async () => {
        // Stored out of date order; the VN decoy is the newest and first.
        await h.insert({
          conversions: [
            conversion(1, {
              market: 'VN',
              datetime_conversion: at('2026-11-15T00:00:00.000Z'),
            }),
            conversion(2, {
              datetime_conversion: at('2026-11-02T00:00:00.000Z'),
              createdAt: at('2026-11-14T00:00:00.000Z'),
            }),
            conversion(3, {
              datetime_conversion: at('2026-11-04T00:00:00.000Z'),
              createdAt: at('2026-11-01T00:00:00.000Z'),
            }),
            conversion(4, {
              datetime_conversion: at('2026-11-03T00:00:00.000Z'),
              createdAt: at('2026-11-12T00:00:00.000Z'),
            }),
            conversion(5, {
              datetime_conversion: at('2026-11-01T00:00:00.000Z'),
              createdAt: at('2026-11-13T00:00:00.000Z'),
            }),
          ],
          // The other kind, matching and newer: never a conversion.
          withdrawals: [
            withdrawal(9, { createdAt: at('2026-11-16T00:00:00.000Z') }),
          ],
        });
        const port = h.port();
        const rows = await port.listConversions({ market: 'TH' }, 3);
        expectPlainRow(rows);
        expect(idsOf(rows)).toEqual([
          conversionHex(3),
          conversionHex(4),
          conversionHex(2),
        ]);
        const stored = await storedById('conversions');
        expect(rows.map(shown)).toEqual(
          idsOf(rows).map((hex) => shown(stored.get(hex))),
        );
        expect(idsOf(await port.listConversions({ market: 'TH' }, 10))).toEqual(
          [
            conversionHex(3),
            conversionHex(4),
            conversionHex(2),
            conversionHex(5),
          ],
        );
      });

      it('listWithdrawals answers the rows the filter matches, newest request first, at most the limit, each with every stored field', async () => {
        await h.insert({
          withdrawals: [
            withdrawal(1, {
              market: 'VN',
              createdAt: at('2026-11-15T00:00:00.000Z'),
            }),
            withdrawal(2, { createdAt: at('2026-11-02T00:00:00.000Z') }),
            withdrawal(3, { createdAt: at('2026-11-04T00:00:00.000Z') }),
            withdrawal(4, { createdAt: at('2026-11-03T00:00:00.000Z') }),
            withdrawal(5, { createdAt: at('2026-11-01T00:00:00.000Z') }),
          ],
          conversions: [
            conversion(9, {
              datetime_conversion: at('2026-11-16T00:00:00.000Z'),
              createdAt: at('2026-11-16T00:00:00.000Z'),
            }),
          ],
        });
        const port = h.port();
        const rows = await port.listWithdrawals({ market: 'TH' }, 3);
        expectPlainRow(rows);
        expect(idsOf(rows)).toEqual([
          withdrawalHex(3),
          withdrawalHex(4),
          withdrawalHex(2),
        ]);
        const stored = await storedById('withdrawals');
        expect(rows.map(shown)).toEqual(
          idsOf(rows).map((hex) => shown(stored.get(hex))),
        );
        expect(idsOf(await port.listWithdrawals({ market: 'TH' }, 10))).toEqual(
          [
            withdrawalHex(3),
            withdrawalHex(4),
            withdrawalHex(2),
            withdrawalHex(5),
          ],
        );
      });

      it('countConversions and countWithdrawals count the rows the filter matches, of their own kind only', async () => {
        await h.insert({
          conversions: [
            conversion(1, { market: 'VN' }),
            conversion(2),
            conversion(3),
          ],
          withdrawals: [
            withdrawal(1, { market: 'VN' }),
            withdrawal(2),
            withdrawal(3),
            withdrawal(4),
          ],
        });
        const port = h.port();
        expect(await port.countConversions({ market: 'TH' })).toBe(2);
        expect(await port.countWithdrawals({ market: 'TH' })).toBe(3);
        expect(await port.countConversions({ market: 'LA' })).toBe(0);
        expect(await port.countWithdrawals({ market: 'LA' })).toBe(0);
      });
    });

    describe.each(KINDS)('findTransaction: $kind', (kind) => {
      it("answers the row with that id, plain with every stored field: never a neighbour's, never the other kind's", async () => {
        await h.insert({
          [kind.collection]: [kind.row(1), kind.row(2, { payout: 22 })],
          [kind.other]: [kind.twin(2)],
        });
        const row = await h.port().findTransaction(kind.kind, kind.hex(2));
        expectPlainRow(row);
        expect(shown(row)).toEqual(
          shown((await storedById(kind.collection)).get(kind.hex(2))),
        );
      });

      it('reads an id written in capitals as the same row', async () => {
        await h.insert({ [kind.collection]: [kind.row(1), kind.row(2)] });
        const row = await h
          .port()
          .findTransaction(kind.kind, kind.hex(2).toUpperCase());
        expect(h.hexOf((row as Row)._id)).toBe(kind.hex(2));
      });

      it('answers null for an id no row of that kind has: one below every stored row, and one only the other kind has', async () => {
        await h.insert({
          [kind.collection]: [kind.row(1), kind.row(2)],
          [kind.other]: [kind.twin(7)],
        });
        const port = h.port();
        expect(await port.findTransaction(kind.kind, UNKNOWN[kind.kind])).toBe(
          null,
        );
        expect(await port.findTransaction(kind.kind, kind.hex(7))).toBe(null);
      });
    });

    describe('the personal-data reads', () => {
      it('findConversionPeople answers the matching conversions with their id, member and sub only', async () => {
        await h.insert({
          conversions: [
            conversion(1, { market: 'VN', aff_sub1: 'tmn.0811' }),
            conversion(2, { aff_sub1: 'tmn.0812' }),
            conversion(3, { aff_sub1: 'tmn.0813' }),
          ],
        });
        const rows = await h.port().findConversionPeople({ market: 'TH' });
        expectPlainRow(rows);
        expect(rows.map(shown)).toEqual([
          {
            _id: `id:${conversionHex(2)}`,
            user_id: `id:${memberHex(1)}`,
            aff_sub1: 'tmn.0812',
          },
          {
            _id: `id:${conversionHex(3)}`,
            user_id: `id:${memberHex(1)}`,
            aff_sub1: 'tmn.0813',
          },
        ]);
      });

      it('findWithdrawalPeople answers the matching withdrawals with their id and member only', async () => {
        await h.insert({
          withdrawals: [
            withdrawal(1, { market: 'VN', user_id: h.idOf(memberHex(9)) }),
            withdrawal(2, { user_id: h.idOf(memberHex(2)) }),
          ],
        });
        const rows = await h.port().findWithdrawalPeople({ market: 'TH' });
        expectPlainRow(rows);
        expect(rows.map(shown)).toEqual([
          { _id: `id:${withdrawalHex(2)}`, user_id: `id:${memberHex(2)}` },
        ]);
      });
    });

    describe.each(KINDS)('the existence probe: $kind', (kind) => {
      const probe = (port: TransactionsPort, filter: Row) =>
        kind.kind === 'conversion'
          ? port.probeConversions(filter)
          : port.probeWithdrawals(filter);

      it('answers one of the matching rows, with its id only', async () => {
        await h.insert({
          [kind.collection]: [
            kind.row(1, { market: 'VN' }),
            kind.row(2),
            kind.row(3),
          ],
        });
        const rows = await probe(h.port(), { market: 'TH' });
        expectPlainRow(rows);
        expect(rows).toHaveLength(1);
        expect(sortedKeys(rows[0])).toEqual(['_id']);
        expect([kind.hex(2), kind.hex(3)]).toContain(h.hexOf(rows[0]._id));
      });

      it("answers none when nothing matches, the other kind's rows included", async () => {
        await h.insert({
          [kind.collection]: [kind.row(1, { market: 'VN' })],
          [kind.other]: [kind.twin(2)],
        });
        expect(await probe(h.port(), { market: 'TH' })).toEqual([]);
      });
    });

    describe('the MyCashback accounts', () => {
      const account = (n: number, buyerId: string): Row => ({
        _id: h.idOf(accountHex(n)),
        buyerId,
        balance: { amount: 12, currency: 'THB' },
        createdAt: at('2026-10-01T00:00:00.000Z'),
      });

      it('answers the accounts whose buyer id is one given, exactly, each through its own value, with id and buyer id only', async () => {
        await h.insert({
          accounts: [
            account(1, 'TMN.0812'),
            account(2, ' tmn.0812'),
            account(3, 'tmn.0812'),
            account(4, 'tmn.0899'),
            account(5, 'tmn.0813'),
          ],
        });
        const rows = await h
          .port()
          .findMyCashbackAccounts(['tmn.0812', 'tmn.0899']);
        expectPlainRow(rows);
        expect(
          rows
            .map(shown)
            .sort((a, b) =>
              String((a as Row)._id).localeCompare(String((b as Row)._id)),
            ),
        ).toEqual([
          { _id: `id:${accountHex(3)}`, buyerId: 'tmn.0812' },
          { _id: `id:${accountHex(4)}`, buyerId: 'tmn.0899' },
        ]);
      });

      it('answers none for buyer ids no account holds', async () => {
        await h.insert({ accounts: [account(1, 'tmn.0812')] });
        expect(await h.port().findMyCashbackAccounts(['tmn.0000'])).toEqual([]);
      });
    });

    describe.each(KINDS)('the flag writes: $kind', (kind) => {
      /** Every row of both kinds as stored, for a before-and-after compare. */
      const everything = async () => ({
        mine: (await h.stored(kind.collection)).map(shown),
        other: (await h.stored(kind.other)).map(shown),
      });

      it("flagIfNotFlagged sets the admin's flag, source and note on a row that is not flagged, answers it as after, and touches no neighbour", async () => {
        await h.insert({
          [kind.collection]: [
            kind.row(1),
            kind.row(2, { flag_reason: 'predates_mint' }),
          ],
          [kind.other]: [kind.twin(2)],
        });
        const before = await everything();
        const row = await h
          .port()
          .flagIfNotFlagged(kind.kind, kind.hex(2), NOTE);
        expectPlainRow(row);
        expect(row).toMatchObject({
          ...FLAGGED,
          flag_source: 'admin',
          admin_flag_reason: NOTE,
          admin_flag_reason_flagged: true,
          flag_reason: 'predates_mint',
        });
        const after = await everything();
        expect(after.other).toEqual(before.other);
        expect(after.mine[0]).toEqual(before.mine[0]);
        const stored = (await h.stored(kind.collection))[1];
        expect(shownWithoutStamp(stored)).toEqual({
          ...(shownWithoutStamp(
            kind.row(2, { flag_reason: 'predates_mint' }),
          ) as Row),
          ...FLAGGED,
          flag_source: 'admin',
          admin_flag_reason: NOTE,
          admin_flag_reason_flagged: true,
        });
        expect(shown(row)).toEqual(shown(stored));
      });

      it('flagIfNotFlagged takes a row with no flag field as not flagged', async () => {
        const { flagged: _none, ...noFlag } = kind.row(2);
        await h.insert({ [kind.collection]: [noFlag] });
        const row = await h
          .port()
          .flagIfNotFlagged(kind.kind, kind.hex(2), NOTE);
        expect(row).toMatchObject({ ...FLAGGED, flag_source: 'admin' });
      });

      it.each([
        ['the system', () => systemFlag('missing_merchant_id')],
        ['an admin', () => adminStampedFlag()],
        ['a flag stored before the stamp', () => flagStoredBeforeTheStamp()],
      ])(
        'flagIfNotFlagged answers null on a row already flagged by %s, and writes nothing',
        async (_who, flag) => {
          await h.insert({
            [kind.collection]: [kind.row(1), kind.row(2, flag())],
          });
          const before = await everything();
          expect(
            await h.port().flagIfNotFlagged(kind.kind, kind.hex(2), NOTE),
          ).toBe(null);
          expect(await everything()).toEqual(before);
        },
      );

      it("writeFlagNote writes only the note to the system's flag: the flag, its source and the machine reason stay", async () => {
        await h.insert({
          [kind.collection]: [
            kind.row(1, systemFlag('decoy')),
            kind.row(2, systemFlag('missing_merchant_id')),
          ],
          [kind.other]: [kind.twin(2, systemFlag('twin'))],
        });
        const before = await everything();
        const row = await h.port().writeFlagNote(kind.kind, kind.hex(2), NOTE);
        expectPlainRow(row);
        const stored = (await h.stored(kind.collection))[1];
        expect(shownWithoutStamp(stored)).toEqual({
          ...(shownWithoutStamp(
            kind.row(2, systemFlag('missing_merchant_id')),
          ) as Row),
          admin_flag_reason: NOTE,
          admin_flag_reason_flagged: true,
        });
        expect(shown(row)).toEqual(shown(stored));
        const after = await everything();
        expect(after.other).toEqual(before.other);
        expect(after.mine[0]).toEqual(before.mine[0]);
      });

      it('writeFlagNote never adds a source to a flag stored before the stamp', async () => {
        await h.insert({
          [kind.collection]: [
            kind.row(2, flagStoredBeforeTheStamp({ flag_reason: 'x' })),
          ],
        });
        await h.port().writeFlagNote(kind.kind, kind.hex(2), NOTE);
        const [stored] = await h.stored(kind.collection);
        expect(stored).not.toHaveProperty('flag_source');
        expect(stored).toMatchObject({ admin_flag_reason: NOTE });
      });

      it('the three writes answer null for an id no row of that kind has, and write nothing', async () => {
        await h.insert({
          [kind.collection]: [kind.row(1), kind.row(2, adminStampedFlag())],
          [kind.other]: [kind.twin(7)],
        });
        const before = await everything();
        const port = h.port();
        for (const hex of [UNKNOWN[kind.kind], kind.hex(7)]) {
          expect(await port.flagIfNotFlagged(kind.kind, hex, NOTE)).toBe(null);
          expect(await port.writeFlagNote(kind.kind, hex, NOTE)).toBe(null);
          for (const refuseSystemFlag of [false, true]) {
            expect(
              await port.removeFlag(kind.kind, hex, NOTE, { refuseSystemFlag }),
            ).toBe(null);
          }
        }
        expect(await everything()).toEqual(before);
      });

      it.each([false, true])(
        "removeFlag (refuseSystemFlag: %s) clears an admin's flag and its source, writes the note, keeps the machine reason, and touches no neighbour",
        async (refuseSystemFlag) => {
          await h.insert({
            [kind.collection]: [
              kind.row(1, adminStampedFlag()),
              kind.row(
                2,
                adminStampedFlag({
                  flag_reason: 'predates_mint',
                  admin_flag_reason: 'Checking',
                  admin_flag_reason_flagged: true,
                }),
              ),
            ],
            [kind.other]: [kind.twin(2, adminStampedFlag())],
          });
          const before = await everything();
          const row = await h
            .port()
            .removeFlag(kind.kind, kind.hex(2), NOTE, { refuseSystemFlag });
          expectPlainRow(row);
          const stored = (await h.stored(kind.collection))[1];
          const { flag_source: _gone, ...unsourced } = kind.row(
            2,
            adminStampedFlag({ flag_reason: 'predates_mint' }),
          );
          expect(shownWithoutStamp(stored)).toEqual({
            ...(shownWithoutStamp(unsourced) as Row),
            flagged: false,
            admin_flag_reason: NOTE,
            admin_flag_reason_flagged: false,
          });
          expect(shown(row)).toEqual(shown(stored));
          const after = await everything();
          expect(after.other).toEqual(before.other);
          expect(after.mine[0]).toEqual(before.mine[0]);
        },
      );

      it("removeFlag without the guard clears the system's flag too", async () => {
        await h.insert({
          [kind.collection]: [kind.row(2, systemFlag('missing_merchant_id'))],
        });
        const row = await h.port().removeFlag(kind.kind, kind.hex(2), NOTE, {
          refuseSystemFlag: false,
        });
        expect(row).toMatchObject({
          flagged: false,
          flag_reason: 'missing_merchant_id',
        });
        expect(row).not.toHaveProperty('flag_source');
      });

      it("removeFlag with the guard writes nothing to the system's stamped flag and answers null", async () => {
        await h.insert({
          [kind.collection]: [kind.row(2, systemFlag('missing_merchant_id'))],
        });
        const before = await everything();
        expect(
          await h.port().removeFlag(kind.kind, kind.hex(2), NOTE, {
            refuseSystemFlag: true,
          }),
        ).toBe(null);
        expect(await everything()).toEqual(before);
      });

      it("removeFlag with the guard writes exactly the stored shapes flagSourceOf does not read as the system's", async () => {
        const rows = STORED_FLAG_SHAPES.map((shape, index) =>
          kind.row(index + 1, { ...shape }),
        );
        await h.insert({ [kind.collection]: rows });
        const expected = STORED_FLAG_SHAPES.map(
          (shape) => flagSourceOf(shape) !== 'system',
        );
        // Not vacuous: both sides hold shapes.
        expect(expected.filter(Boolean).length).toBeGreaterThan(2);
        expect(expected.filter((each) => !each).length).toBeGreaterThan(2);
        const port = h.port();
        const written: boolean[] = [];
        for (let index = 0; index < rows.length; index += 1) {
          written.push(
            (await port.removeFlag(kind.kind, kind.hex(index + 1), NOTE, {
              refuseSystemFlag: true,
            })) !== null,
          );
        }
        expect(written).toEqual(expected);
        const stored = await h.stored(kind.collection);
        expect(stored.map((row) => row.admin_flag_reason === NOTE)).toEqual(
          expected,
        );
      });

      it.each(GUARD_PARITY_REASONS)(
        'removeFlag with the guard, on a flag stored before the stamp whose reason is $name, writes it only when the store reads no machine reason',
        async ({ reason, serverReadsAMachineReason }) => {
          // JavaScript reads every one of these reasons as blank.
          const shape = flagStoredBeforeTheStamp({ flag_reason: reason });
          expect(flagSourceOf(shape)).toBe('admin');
          await h.insert({ [kind.collection]: [kind.row(2, shape)] });
          const before = await everything();
          const row = await h.port().removeFlag(kind.kind, kind.hex(2), NOTE, {
            refuseSystemFlag: true,
          });
          if (serverReadsAMachineReason) {
            expect(row).toBe(null);
            expect(await everything()).toEqual(before);
          } else {
            expect(row).toMatchObject({ flagged: false, flag_reason: reason });
          }
        },
      );
    });

    describe('the flag-market backfill reads and writes', () => {
      const flagEvent = (n: number, fields: Row = {}): Row => ({
        _id: h.idOf(eventHex(n)),
        occurred_at: at('2026-10-01T00:00:00.000Z'),
        actor_type: 'admin',
        actor_id: 'admin-1',
        action: 'transaction.flag',
        entity_type: 'conversion',
        entity_id: conversionHex(1),
        summary: 'Flagged conversion with an admin note',
        metadata: { flagged: false, admin_flag_reason: 'x' },
        ...fields,
      });

      it.each(KINDS)(
        'findRowMarket answers the $kind row with that id, with its id and market only',
        async (kind) => {
          await h.insert({
            [kind.collection]: [
              kind.row(1, { market: 'VN' }),
              kind.row(2, { market: 'LA' }),
              kind.row(3, { market: '' }),
            ],
            [kind.other]: [kind.twin(2, { market: 'PH' })],
          });
          const port = h.port();
          const row = await port.findRowMarket(kind.kind, kind.hex(2));
          expectPlainRow(row);
          expect(shown(row)).toEqual({
            _id: `id:${kind.hex(2)}`,
            market: 'LA',
          });
          expect(
            shown(await port.findRowMarket(kind.kind, kind.hex(3))),
          ).toEqual({ _id: `id:${kind.hex(3)}`, market: '' });
        },
      );

      it.each(KINDS)(
        'findRowMarket answers only the id of a $kind row with no market, and null for an id that kind does not hold',
        async (kind) => {
          const { market: _none, ...noMarket } = kind.row(2);
          await h.insert({
            [kind.collection]: [kind.row(1), noMarket],
            [kind.other]: [kind.twin(7)],
          });
          const port = h.port();
          expect(
            shown(await port.findRowMarket(kind.kind, kind.hex(2))),
          ).toEqual({ _id: `id:${kind.hex(2)}` });
          expect(await port.findRowMarket(kind.kind, UNKNOWN[kind.kind])).toBe(
            null,
          );
          expect(await port.findRowMarket(kind.kind, kind.hex(7))).toBe(null);
        },
      );

      it('flagEventsWithoutMarket streams the flag events on a conversion or a withdrawal that name no market, each with its id, kind and row id only', async () => {
        await h.insert({
          events: [
            flagEvent(1, { action: 'transaction.flag_refused' }),
            flagEvent(2, { entity_type: 'member' }),
            flagEvent(3, {
              metadata: { market: 'TH' },
            }),
            flagEvent(4, { metadata: { market: null } }),
            flagEvent(5),
            flagEvent(6, {
              entity_type: 'withdrawal',
              entity_id: withdrawalHex(1),
            }),
            flagEvent(7, { metadata: undefined }),
          ].map((row) =>
            Object.fromEntries(
              Object.entries(row).filter(([, value]) => value !== undefined),
            ),
          ),
        });
        const stream = h.port().flagEventsWithoutMarket();
        expect(Array.isArray(stream)).toBe(false);
        expect(typeof stream[Symbol.asyncIterator]).toBe('function');
        const events = await drain(stream);
        expectPlainRow(events);
        expect(
          events
            .map(shown)
            .sort((a, b) =>
              String((a as Row)._id).localeCompare(String((b as Row)._id)),
            ),
        ).toEqual([
          {
            _id: `id:${eventHex(5)}`,
            entity_type: 'conversion',
            entity_id: conversionHex(1),
          },
          {
            _id: `id:${eventHex(6)}`,
            entity_type: 'withdrawal',
            entity_id: withdrawalHex(1),
          },
          {
            _id: `id:${eventHex(7)}`,
            entity_type: 'conversion',
            entity_id: conversionHex(1),
          },
        ]);
      });

      it('stampFlagEventMarket stamps only the event named while it names no market, leaves the rest of it, and answers true', async () => {
        await h.insert({ events: [flagEvent(1), flagEvent(2)] });
        const port = h.port();
        expect(await port.stampFlagEventMarket(h.idOf(eventHex(2)), 'TH')).toBe(
          true,
        );
        // An event that is not stored: its id sorts below both stored ones.
        expect(await port.stampFlagEventMarket(h.idOf(eventHex(0)), 'TH')).toBe(
          false,
        );
        const [first, second] = await h.stored('events');
        expect(shown(first)).toEqual(shown(flagEvent(1)));
        expect(shown(second)).toEqual(
          shown(
            flagEvent(2, {
              metadata: {
                flagged: false,
                admin_flag_reason: 'x',
                market: 'TH',
              },
            }),
          ),
        );
      });

      it('stampFlagEventMarket stores a list of markets as a list', async () => {
        await h.insert({ events: [flagEvent(1)] });
        expect(
          await h
            .port()
            .stampFlagEventMarket(h.idOf(eventHex(1)), ['TH', 'VN']),
        ).toBe(true);
        const [stored] = await h.stored('events');
        expect((stored.metadata as Row).market).toEqual(['TH', 'VN']);
      });

      it('stampFlagEventMarket keeps a market another writer stamped first, and answers false', async () => {
        await h.insert({
          events: [flagEvent(1, { metadata: { market: 'VN' } })],
        });
        expect(
          await h.port().stampFlagEventMarket(h.idOf(eventHex(1)), 'TH'),
        ).toBe(false);
        const [stored] = await h.stored('events');
        expect((stored.metadata as Row).market).toBe('VN');
      });

      it('runs the backfill over the port: a dry run writes nothing, apply stamps each event from its row, a second apply stamps nothing', async () => {
        // A conversion stored before markets were written: it has none.
        const { market: _none, ...unmarked } = conversion(2);
        await h.insert({
          conversions: [conversion(1, { market: 'VN' }), unmarked],
          withdrawals: [withdrawal(1, { market: 'TH' })],
          events: [
            flagEvent(1),
            flagEvent(2, {
              entity_type: 'withdrawal',
              entity_id: withdrawalHex(1),
            }),
            // Names a row that is not stored, and an id that is none.
            flagEvent(3, { entity_id: conversionHex(9) }),
            flagEvent(4, { entity_id: 'not-an-id' }),
            // Names the row with no market: left for head office.
            flagEvent(5, { entity_id: conversionHex(2) }),
          ],
        });
        const port = h.port();
        const before = (await h.stored('events')).map(shown);
        expect(
          await runTransactionFlagMarketBackfill({ port }, { apply: false }),
        ).toEqual({
          mode: 'dry_run',
          scanned: 5,
          stamped: 2,
          no_market: 1,
          row_missing: 2,
          skipped_changed: 0,
          errors: 0,
        });
        expect((await h.stored('events')).map(shown)).toEqual(before);
        expect(
          await runTransactionFlagMarketBackfill({ port }, { apply: true }),
        ).toEqual({
          mode: 'apply',
          scanned: 5,
          stamped: 2,
          no_market: 1,
          row_missing: 2,
          skipped_changed: 0,
          errors: 0,
        });
        const markets = (await h.stored('events')).map(
          (event) => (event.metadata as Row).market,
        );
        expect(markets).toEqual(['VN', 'TH', undefined, undefined, undefined]);
        expect(
          await runTransactionFlagMarketBackfill({ port }, { apply: true }),
        ).toMatchObject({
          scanned: 3,
          stamped: 0,
          no_market: 1,
          row_missing: 2,
        });
      });

      it('skips an event another writer stamps between the read and the write, and keeps its market', async () => {
        await h.insert({
          conversions: [conversion(1, { market: 'TH' })],
          events: [flagEvent(1), flagEvent(2)],
        });
        const port = h.port();
        let raced = false;
        const racing: TransactionFlagMarketBackfillPort = {
          findRowMarket: (kind, id) => port.findRowMarket(kind, id),
          flagEventsWithoutMarket: () => port.flagEventsWithoutMarket(),
          stampFlagEventMarket: async (eventId, market) => {
            if (!raced) {
              raced = true;
              await h.set('events', eventId, { 'metadata.market': 'VN' });
            }
            return port.stampFlagEventMarket(eventId, market);
          },
        };
        const report = await runTransactionFlagMarketBackfill(
          { port: racing },
          { apply: true },
        );
        expect(report).toMatchObject({
          scanned: 2,
          stamped: 1,
          skipped_changed: 1,
          errors: 0,
        });
        expect(
          (await h.stored('events'))
            .map((event) => (event.metadata as Row).market)
            .sort(),
        ).toEqual(['TH', 'VN']);
      });
    });

    describe('a store that is down', () => {
      const calls: Array<[string, (port: TransactionsPort) => unknown]> = [
        ['listConversions', (port) => port.listConversions({}, 1)],
        ['countConversions', (port) => port.countConversions({})],
        ['listWithdrawals', (port) => port.listWithdrawals({}, 1)],
        ['countWithdrawals', (port) => port.countWithdrawals({})],
        [
          'findTransaction (conversion)',
          (port) => port.findTransaction('conversion', conversionHex(1)),
        ],
        [
          'findTransaction (withdrawal)',
          (port) => port.findTransaction('withdrawal', withdrawalHex(1)),
        ],
        ['findConversionPeople', (port) => port.findConversionPeople({})],
        ['findWithdrawalPeople', (port) => port.findWithdrawalPeople({})],
        ['probeConversions', (port) => port.probeConversions({})],
        ['probeWithdrawals', (port) => port.probeWithdrawals({})],
        [
          'findMyCashbackAccounts',
          (port) => port.findMyCashbackAccounts(['tmn.0812']),
        ],
        [
          'flagIfNotFlagged',
          (port) => port.flagIfNotFlagged('withdrawal', withdrawalHex(1), NOTE),
        ],
        [
          'writeFlagNote',
          (port) => port.writeFlagNote('conversion', conversionHex(1), NOTE),
        ],
        [
          'removeFlag',
          (port) =>
            port.removeFlag('withdrawal', withdrawalHex(1), NOTE, {
              refuseSystemFlag: true,
            }),
        ],
        [
          'findRowMarket',
          (port) => port.findRowMarket('withdrawal', withdrawalHex(1)),
        ],
        [
          'flagEventsWithoutMarket',
          (port) => drain(port.flagEventsWithoutMarket()),
        ],
        [
          'stampFlagEventMarket',
          (port) => port.stampFlagEventMarket(h.idOf(eventHex(1)), 'TH'),
        ],
      ];

      it.each(calls)(
        '%s rejects with the store failure',
        async (_name, call) => {
          const error = await failureOf(() => call(h.brokenPort()));
          expect(error).not.toBe(ANSWERED);
          expect(h.isStoreDownError(error)).toBe(true);
        },
      );
    });

    describe('through TransactionsService: the filters it builds, on this store', () => {
      let events: AppendActivityInput[];
      let members: Row[];
      const activity = {
        append: async (input: AppendActivityInput) => {
          events.push(input);
        },
      } as unknown as AdminActivityService;
      const users = {
        findMembersByLinkedMyCashbackIds: async (ids: readonly string[]) =>
          members.filter((member) =>
            (member.mycashback_linked_ids as unknown[]).some((id) =>
              ids.includes(h.hexOf(id)),
            ),
          ),
      };
      const serviceOver = (port: TransactionsPort = h.port()) =>
        new TransactionsService(port, activity, users as never);
      const pageIds = (page: { data: Array<{ _id: string }> }) =>
        page.data.map((row) => row._id);

      beforeEach(() => {
        events = [];
        members = [];
      });

      describe('the list and its count', () => {
        it('reads each kind in the admin markets only: a missing market is the home market, so TH reads it and VN does not; head office reads all', async () => {
          await h.insert({
            conversions: [
              conversion(1, { market: 'VN' }),
              conversion(2, { market: 'TH' }),
            ],
            withdrawals: [
              withdrawal(1, { market: 'VN' }),
              withdrawal(2, { market: 'TH' }),
            ],
          });
          const { market: _c, ...unmarkedConversion } = conversion(3);
          const { market: _w, ...unmarkedWithdrawal } = withdrawal(3);
          await h.insert({
            conversions: [unmarkedConversion],
            withdrawals: [unmarkedWithdrawal],
          });
          const service = serviceOver();
          const ids = async (access: AdminGeoAccess, type: string) => {
            const page = await service.findAll({ type }, access, NOW);
            return { ids: pageIds(page).sort(), total: page.meta.total };
          };
          expect(await ids(TH_ACCESS, 'conversion')).toEqual({
            ids: [conversionHex(2), conversionHex(3)],
            total: 2,
          });
          expect(await ids(TH_ACCESS, 'withdrawal')).toEqual({
            ids: [withdrawalHex(2), withdrawalHex(3)],
            total: 2,
          });
          expect(await ids(VN_ACCESS, 'conversion')).toEqual({
            ids: [conversionHex(1)],
            total: 1,
          });
          expect(await ids(VN_ACCESS, 'withdrawal')).toEqual({
            ids: [withdrawalHex(1)],
            total: 1,
          });
          expect((await ids(HQ_ACCESS, 'conversion')).total).toBe(3);
          expect((await ids(HQ_ACCESS, 'withdrawal')).total).toBe(3);
        });

        it('an admin with no country reads nothing', async () => {
          await h.insert({
            conversions: [conversion(1)],
            withdrawals: [withdrawal(1)],
          });
          const page = await serviceOver().findAll({}, NO_COUNTRY, NOW);
          expect(page).toEqual({
            data: [],
            meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
          });
        });

        it('a conversion status of approved also finds the legacy paid rows and stray spellings the server reads as approved, and nothing else', async () => {
          await h.insert({
            conversions: [
              conversion(1, { conversion_status: 'pending' }),
              conversion(2, { conversion_status: 'unapproved' }),
              conversion(3, {
                conversion_status: `${String.fromCharCode(0x00a0)}approved`,
              }),
              conversion(4, { conversion_status: 'approved' }),
              conversion(5, { conversion_status: 'paid' }),
              conversion(6, { conversion_status: ' Approved\t' }),
            ],
          });
          const page = await serviceOver().findAll(
            { type: 'conversion', status: 'approved' },
            HQ_ACCESS,
            NOW,
          );
          expect(pageIds(page).sort()).toEqual([
            conversionHex(4),
            conversionHex(5),
            conversionHex(6),
          ]);
          expect(page.meta.total).toBe(3);
          const pending = await serviceOver().findAll(
            { type: 'conversion', status: 'pending' },
            HQ_ACCESS,
            NOW,
          );
          expect(pageIds(pending)).toEqual([conversionHex(1)]);
        });

        it('a withdrawal status is matched exactly', async () => {
          await h.insert({
            withdrawals: [
              withdrawal(1, { status: 'completed' }),
              withdrawal(2, { status: 'pending' }),
            ],
          });
          const page = await serviceOver().findAll(
            { type: 'withdrawal', status: 'pending' },
            HQ_ACCESS,
            NOW,
          );
          expect(pageIds(page)).toEqual([withdrawalHex(2)]);
          expect(page.meta.total).toBe(1);
        });

        it('a conversion search finds the offer name, a sub that names no member, and by a whole User ID the member and a legacy sub holding it', async () => {
          const member = memberHex(7);
          await h.insert({
            conversions: [
              // Decoys: a sub naming a member holds the text; another member.
              conversion(1, {
                offer_name: 'Beta',
                aff_sub1: `user_id:${memberHex(2)}-zeta`,
              }),
              conversion(2, {
                offer_name: 'Beta',
                user_id: h.idOf(memberHex(8)),
                aff_sub1: 'guest',
              }),
              conversion(3, { offer_name: 'Zeta Mart', aff_sub1: 'guest' }),
              conversion(4, { offer_name: 'Beta', aff_sub1: 'click-zeta' }),
              conversion(5, {
                offer_name: 'Beta',
                user_id: h.idOf(member),
                aff_sub1: 'guest',
              }),
              conversion(6, {
                offer_name: 'Beta',
                user_id: null,
                aff_sub1: `user_id:${member}`,
              }),
            ],
          });
          const service = serviceOver();
          const found = async (search: string) =>
            pageIds(
              await service.findAll(
                { type: 'conversion', search },
                HQ_ACCESS,
                NOW,
              ),
            ).sort();
          expect(await found('zeta')).toEqual([
            conversionHex(3),
            conversionHex(4),
          ]);
          expect(await found(member)).toEqual([
            conversionHex(5),
            conversionHex(6),
          ]);
          expect(await found(`  ${member.toUpperCase()} `)).toEqual([
            conversionHex(5),
            conversionHex(6),
          ]);
        });

        it('a withdrawal search finds the account name, the bank name, and by a whole User ID the member only', async () => {
          const member = memberHex(7);
          await h.insert({
            withdrawals: [
              withdrawal(1, { account_name: 'Bo', bank_name: 'Other' }),
              withdrawal(2, { account_name: 'Ann Zeta', bank_name: 'Other' }),
              withdrawal(3, { account_name: 'Bo', bank_name: 'Zeta Bank' }),
              withdrawal(4, {
                account_name: 'Bo',
                bank_name: 'Other',
                user_id: h.idOf(member),
              }),
            ],
          });
          const service = serviceOver();
          const found = async (search: string) =>
            pageIds(
              await service.findAll(
                { type: 'withdrawal', search },
                HQ_ACCESS,
                NOW,
              ),
            ).sort();
          expect(await found('zeta')).toEqual([
            withdrawalHex(2),
            withdrawalHex(3),
          ]);
          expect(await found(member)).toEqual([withdrawalHex(4)]);
        });

        it('a range keeps the rows dated inside its window, both bounds included, by the purchase date of a conversion and the request date of a withdrawal', async () => {
          const { from, to } = dashboardRange('7d', NOW).current;
          const ms = (date: Date, offset: number) =>
            new Date(date.getTime() + offset);
          await h.insert({
            conversions: [
              conversion(1, {
                datetime_conversion: ms(from, -1),
                createdAt: from,
              }),
              conversion(2, { datetime_conversion: ms(to, 1), createdAt: to }),
              conversion(3, { datetime_conversion: from }),
              conversion(4, { datetime_conversion: to }),
            ],
            withdrawals: [
              withdrawal(1, { createdAt: ms(from, -1) }),
              withdrawal(2, { createdAt: ms(to, 1) }),
              withdrawal(3, { createdAt: from }),
              withdrawal(4, { createdAt: to }),
            ],
          });
          const page = await serviceOver().findAll(
            { range: '7d' },
            HQ_ACCESS,
            NOW,
          );
          expect(pageIds(page).sort()).toEqual([
            conversionHex(3),
            conversionHex(4),
            withdrawalHex(3),
            withdrawalHex(4),
          ]);
          expect(page.meta.total).toBe(4);
        });

        it('flagged only keeps the flagged rows of each kind', async () => {
          await h.insert({
            conversions: [
              conversion(1),
              conversion(2, systemFlag('x')),
              conversion(3, { flagged: 'true' }),
            ],
            withdrawals: [
              withdrawal(1, { flagged: false }),
              withdrawal(2, adminStampedFlag()),
            ],
          });
          const { flagged: _none, ...unflagged } = withdrawal(3);
          await h.insert({ withdrawals: [unflagged] });
          const page = await serviceOver().findAll(
            { flagged: 'true' },
            HQ_ACCESS,
            NOW,
          );
          expect(pageIds(page).sort()).toEqual([
            conversionHex(2),
            withdrawalHex(2),
          ]);
          expect(page.meta.total).toBe(2);
        });

        it('merges both kinds newest first and pages them: a later page reads past the first page of each kind', async () => {
          // Stored out of date order; every conversion is newer than every
          // withdrawal, so page 2 needs the third and fourth conversion.
          await h.insert({
            conversions: [
              conversion(1, {
                datetime_conversion: at('2026-11-07T00:00:00.000Z'),
              }),
              conversion(2, {
                datetime_conversion: at('2026-11-09T00:00:00.000Z'),
              }),
              conversion(3, {
                datetime_conversion: at('2026-11-06T00:00:00.000Z'),
              }),
              conversion(4, {
                datetime_conversion: at('2026-11-08T00:00:00.000Z'),
              }),
            ],
            withdrawals: [
              withdrawal(1, { createdAt: at('2026-11-01T00:00:00.000Z') }),
              withdrawal(2, { createdAt: at('2026-11-03T00:00:00.000Z') }),
              withdrawal(3, { createdAt: at('2026-11-02T00:00:00.000Z') }),
            ],
          });
          const service = serviceOver();
          const page = (n: number, type?: string) =>
            service
              .findAll(
                { page: String(n), limit: '2', ...(type ? { type } : {}) },
                HQ_ACCESS,
                NOW,
              )
              .then((answer) => ({ ids: pageIds(answer), meta: answer.meta }));
          expect((await page(1)).ids).toEqual([
            conversionHex(2),
            conversionHex(4),
          ]);
          expect(await page(2)).toEqual({
            ids: [conversionHex(1), conversionHex(3)],
            meta: { total: 7, page: 2, limit: 2, totalPages: 4 },
          });
          expect((await page(3)).ids).toEqual([
            withdrawalHex(2),
            withdrawalHex(3),
          ]);
          expect((await page(1, 'withdrawal')).ids).toEqual([
            withdrawalHex(2),
            withdrawalHex(3),
          ]);
          expect((await page(2, 'withdrawal')).ids).toEqual([withdrawalHex(1)]);
        });
      });

      describe('one row', () => {
        it("findOne answers the conversion before a withdrawal with the same id, then the withdrawal, then 404; out of the team's markets, 403", async () => {
          await h.insert({
            conversions: [conversion(1), conversion(2, { market: 'VN' })],
            withdrawals: [
              withdrawal(1, { _id: h.idOf(conversionHex(1)) }),
              withdrawal(5),
            ],
          });
          const service = serviceOver();
          await expect(
            service.findOne(conversionHex(1)),
          ).resolves.toMatchObject({
            _id: conversionHex(1),
            type: 'conversion',
            amount: 10,
          });
          await expect(
            service.findOne(withdrawalHex(5)),
          ).resolves.toMatchObject({
            _id: withdrawalHex(5),
            type: 'withdrawal',
            amount: 500,
          });
          await expect(
            service.findOne(UNKNOWN.conversion),
          ).rejects.toBeInstanceOf(NotFoundException);
          await expect(
            service.findOne(conversionHex(2), TH_ACCESS),
          ).rejects.toBeInstanceOf(ForbiddenException);
        });
      });

      describe('the personal-data checks', () => {
        it('personalDataMatchesOf names the people of the sent conversions a phone search finds, and the member of a sent withdrawal whose account name holds it', async () => {
          members = [
            {
              _id: h.idOf(memberHex(5)),
              mycashback_linked_ids: [h.idOf(accountHex(1))],
            },
          ];
          await h.insert({
            accounts: [
              { _id: h.idOf(accountHex(1)), buyerId: 'tmn.0812' },
              { _id: h.idOf(accountHex(2)), buyerId: 'tmn.0899' },
            ],
            conversions: [
              // Holds the text, but is no phone sub.
              conversion(1, {
                aff_sub1: 'x0812',
                user_id: h.idOf(memberHex(1)),
              }),
              // A phone sub with the text, not sent.
              conversion(2, {
                aff_sub1: 'tmn.08129',
                user_id: h.idOf(memberHex(2)),
              }),
              conversion(3, {
                aff_sub1: '  tmn.0812',
                user_id: h.idOf(memberHex(3)),
              }),
              // A phone sub without the text, sent.
              conversion(4, {
                aff_sub1: 'tmn.0999',
                user_id: h.idOf(memberHex(4)),
              }),
            ],
            withdrawals: [
              // The bank name holds the text, the account name does not.
              withdrawal(1, {
                account_name: 'Bo',
                bank_name: 'Bank 0812',
                user_id: h.idOf(memberHex(8)),
              }),
              withdrawal(2, {
                account_name: 'Ann 0812',
                user_id: h.idOf(memberHex(9)),
              }),
              // The account name holds the text, not sent.
              withdrawal(3, {
                account_name: 'Cy 0812',
                user_id: h.idOf(memberHex(6)),
              }),
            ],
          });
          const sent = [
            { _id: conversionHex(1), type: 'conversion' as const },
            { _id: conversionHex(3), type: 'conversion' as const },
            { _id: conversionHex(4), type: 'conversion' as const },
            { _id: withdrawalHex(1), type: 'withdrawal' as const },
            { _id: withdrawalHex(2), type: 'withdrawal' as const },
          ];
          expect(
            await serviceOver().personalDataMatchesOf('0812', sent),
          ).toEqual({
            subjectIds: [
              memberHex(3),
              accountHex(1),
              memberHex(5),
              memberHex(9),
            ],
          });
          // Only rows that match no clause were sent: the rows that match
          // and were not sent name no one, so nothing is checked.
          expect(
            await serviceOver().personalDataMatchesOf('0812', [
              sent[0],
              sent[2],
            ]),
          ).toBe(null);
          expect(
            await serviceOver().personalDataMatchesOf('0812', [sent[3]]),
          ).toBe(null);
        });

        it('countsPersonalData finds a row by its own data under the list filter, per kind, and none outside the scope or by another field', async () => {
          await h.insert({
            conversions: [
              conversion(1, { aff_sub1: 'tmn.0812', market: 'VN' }),
              conversion(2, { aff_sub1: 'x0812', offer_name: 'Beta' }),
            ],
            withdrawals: [
              withdrawal(1, { account_name: 'Ann 0812', market: 'VN' }),
              withdrawal(2, { account_name: 'Bo', bank_name: 'Bank 0812' }),
            ],
          });
          const service = serviceOver();
          const counts = (query: Row, access: AdminGeoAccess) =>
            service.countsPersonalData(
              { search: '0812', ...query },
              access,
              NOW,
            );
          expect(await counts({}, TH_ACCESS)).toBe(false);
          expect(await counts({ type: 'conversion' }, VN_ACCESS)).toBe(true);
          expect(await counts({ type: 'withdrawal' }, VN_ACCESS)).toBe(true);
          await h.insert({
            conversions: [conversion(3, { aff_sub1: 'TMN.0812' })],
          });
          expect(await counts({ type: 'conversion' }, TH_ACCESS)).toBe(true);
          expect(await counts({ type: 'withdrawal' }, TH_ACCESS)).toBe(false);
        });

        it('personalDataOfRecord finds the MyCashback accounts of a sub by its trimmed and its lower-case forms, each through its own form', async () => {
          await h.insert({
            accounts: [
              { _id: h.idOf(accountHex(1)), buyerId: ' TMN.0812 ' },
              { _id: h.idOf(accountHex(2)), buyerId: 'TMN.0812' },
              { _id: h.idOf(accountHex(3)), buyerId: 'tmn.0812' },
              { _id: h.idOf(accountHex(4)), buyerId: 'tmn.0813' },
            ],
          });
          const found = await serviceOver().personalDataOfRecord({
            type: 'conversion',
            raw: { aff_sub1: ' TMN.0812 ', user_id: h.idOf(memberHex(1)) },
          });
          expect({
            first: found?.subjectIds[0],
            accounts: found?.subjectIds.slice(1).sort(),
          }).toEqual({
            first: memberHex(1),
            accounts: [accountHex(2), accountHex(3)],
          });
        });
      });

      describe.each(KINDS)('Flag and Remove flag: $kind', (kind) => {
        const flag = (
          service: TransactionsService,
          flagged: boolean,
          reason = NOTE,
          access: AdminGeoAccess = HQ_ACCESS,
        ) =>
          service.flagTransaction(
            kind.hex(2),
            kind.kind,
            flagged,
            reason,
            ACTOR,
            access,
          );

        it("Flag on a row that is not flagged stores the admin's flag; on the system's flag, only the note", async () => {
          await h.insert({
            [kind.collection]: [
              kind.row(1),
              kind.row(2),
              kind.row(3, systemFlag('missing_merchant_id')),
            ],
          });
          const service = serviceOver();
          await expect(flag(service, true)).resolves.toMatchObject({
            ...FLAGGED,
            flag_source: 'admin',
            admin_flag_reason: NOTE,
          });
          await expect(
            service.flagTransaction(
              kind.hex(3),
              kind.kind,
              true,
              'Asked the partner',
              ACTOR,
            ),
          ).resolves.toMatchObject({ ...FLAGGED, flag_source: 'system' });
          const stored = await h.stored(kind.collection);
          expect(stored[0]).toMatchObject({ flagged: false });
          expect(stored[2]).toMatchObject({
            flag_source: 'system',
            flag_reason: 'missing_merchant_id',
            admin_flag_reason: 'Asked the partner',
          });
          expect(events.map((event) => event.metadata?.flag_source)).toEqual([
            'admin',
            'system',
          ]);
        });

        it("switched off, Remove flag removes the system's flag, as before", async () => {
          await h.insert({
            [kind.collection]: [kind.row(2, systemFlag('missing_merchant_id'))],
          });
          await expect(flag(serviceOver(), false)).resolves.toMatchObject({
            flagged: false,
          });
          expect(events[0]?.metadata).toMatchObject({ flag_source: 'system' });
        });

        it("switched on, Remove flag refuses the system's stamped flag (409) and writes nothing to the row", async () => {
          process.env[SWITCH] = '1';
          await h.insert({
            [kind.collection]: [kind.row(2, systemFlag('missing_merchant_id'))],
          });
          const before = (await h.stored(kind.collection)).map(shown);
          await expect(flag(serviceOver(), false)).rejects.toBeInstanceOf(
            ConflictException,
          );
          expect((await h.stored(kind.collection)).map(shown)).toEqual(before);
          expect(events.map((event) => event.action)).toEqual([
            'transaction.flag_refused',
          ]);
        });

        it.each(GUARD_PARITY_REASONS)(
          'switched on, Remove flag on a flag stored before the stamp whose reason is $name: 409 where the store reads a machine reason, else removed',
          async ({ reason, serverReadsAMachineReason }) => {
            process.env[SWITCH] = '1';
            await h.insert({
              [kind.collection]: [
                kind.row(2, flagStoredBeforeTheStamp({ flag_reason: reason })),
              ],
            });
            const before = (await h.stored(kind.collection)).map(shown);
            const answer = flag(serviceOver(), false);
            if (serverReadsAMachineReason) {
              await expect(answer).rejects.toMatchObject({
                response: { code: 'TRANSACTION_SYSTEM_HOLD' },
              });
              expect((await h.stored(kind.collection)).map(shown)).toEqual(
                before,
              );
              expect(events.map((event) => event.action)).toEqual([
                'transaction.flag_refused',
              ]);
            } else {
              await expect(answer).resolves.toMatchObject({ flagged: false });
              expect(events.map((event) => event.action)).toEqual([
                'transaction.flag',
              ]);
            }
          },
        );

        it("switched on, Remove flag refuses when the system flags the row between the read and the write (409), and the system's flag stays", async () => {
          process.env[SWITCH] = '1';
          await h.insert({
            [kind.collection]: [
              kind.row(
                2,
                adminStampedFlag({
                  admin_flag_reason: 'Checking',
                  admin_flag_reason_flagged: true,
                }),
              ),
            ],
          });
          const rowId = h.idOf(kind.hex(2));
          const service = serviceOver(
            h.portRacing(() =>
              h.set(kind.collection, rowId, systemFlag('missing_merchant_id')),
            ),
          );
          await expect(flag(service, false)).rejects.toBeInstanceOf(
            ConflictException,
          );
          const [stored] = await h.stored(kind.collection);
          expect(stored).toMatchObject({
            ...FLAGGED,
            flag_source: 'system',
            flag_reason: 'missing_merchant_id',
            admin_flag_reason: 'Checking',
            admin_flag_reason_flagged: true,
          });
          expect(events.map((event) => event.action)).toEqual([
            'transaction.flag_refused',
          ]);
        });

        it('Flag never relabels a system flag that lands between the read and the write: only the note is added', async () => {
          await h.insert({ [kind.collection]: [kind.row(2)] });
          const rowId = h.idOf(kind.hex(2));
          const service = serviceOver(
            h.portRacing(() =>
              h.set(kind.collection, rowId, systemFlag('amount_out_of_range')),
            ),
          );
          await expect(flag(service, true)).resolves.toMatchObject({
            ...FLAGGED,
            flag_source: 'system',
          });
          const [stored] = await h.stored(kind.collection);
          expect(stored).toMatchObject({
            ...FLAGGED,
            flag_source: 'system',
            flag_reason: 'amount_out_of_range',
            admin_flag_reason: NOTE,
          });
        });
      });
    });
  });
}
