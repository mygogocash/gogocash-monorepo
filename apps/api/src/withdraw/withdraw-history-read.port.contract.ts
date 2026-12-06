import { readFileSync } from 'node:fs';
import path from 'node:path';

import { cutMoneyToMicro, cutMoneyToMinor } from '@gogocash/contracts';
import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { WithdrawReadPort } from './withdraw-read.port';

/**
 * The contract every `WithdrawReadPort` adapter keeps for the member's
 * withdrawal history (#6405 Part 25b): the page, its total and its three
 * status counts (`WithdrawService.findAll` on main), and one withdrawal with
 * its owner's contact (`detailWithdraw`). Written against the port only.
 * `withdraw-history-read.port.contract.fake.spec.ts` runs it in CI on the
 * MongoDB adapter over in-memory models, and
 * `withdraw-history-read.port.contract.mongo.spec.ts` on a real replica set.
 * Data is synthetic.
 *
 * Every clause has a decoy that differs from an answered row in that clause
 * alone: another member's withdrawal, one stored under the member's hex text
 * instead of the ObjectId, a status in capitals, a search hit in a field the
 * box does not search, a search that is a pattern. Each read pins what kind
 * of row it answers (plain, as stored, without the two fields the schema
 * hides) and rejects on a store that is down.
 *
 * The D11 block stores every money vector of
 * `packages/contracts/src/money-vectors.json` (2 and 6 decimals) as a
 * withdrawal's amounts and checks that the page and the detail answer each as
 * the same double, so its minor units are the vector's.
 */
type Row = Record<string, unknown>;

export type WithdrawHistoryStoreKind = 'users' | 'withdraws';

export interface WithdrawHistoryReadContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): WithdrawReadPort;
  /** Empties every store. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port, in the order given. */
  store(kind: WithdrawHistoryStoreKind, ...rows: Row[]): Promise<void>;
  /** A port whose every read fails, as a database that is down. */
  brokenPort(): WithdrawReadPort;
}

const MEMBER = 1;
const ROW = 2;

/** A fixed 24-hex id in lower case: `64052b`, the kind, then the row number. */
const hexOf = (kind: number, n: number): string =>
  `64052b${kind.toString(16).padStart(2, '0')}${n.toString(16).padStart(16, '0')}`;
const idOf = (kind: number, n: number) => new Types.ObjectId(hexOf(kind, n));
const MEMBER_HEX = hexOf(MEMBER, 0xabc1);
const MEMBER_ID = new Types.ObjectId(MEMBER_HEX);
const OTHER_HEX = hexOf(MEMBER, 0xabc2);
const OTHER_ID = new Types.ObjectId(OTHER_HEX);
const NOBODY_ID = idOf(MEMBER, 0xdead);

/** The n-th day of October 2026, at 10:00 UTC. */
const day = (n: number) =>
  new Date(`2026-10-${String(n).padStart(2, '0')}T10:00:00.000Z`);

/** The ids of a list of rows, as hex, in the order answered. */
const idsOf = (rows: readonly object[]): string[] =>
  rows.map((row) => String((row as Row)._id));
const hexOfRow = (n: number) => idOf(ROW, 0x300 + n).toHexString();

/**
 * A row with every `undefined` key left out: the driver would store one as
 * null, and a missing field is what each decoy means.
 */
const stored = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

const member = (id: Types.ObjectId, over: Row = {}): Row =>
  stored({
    _id: id,
    username: `Member ${id.toHexString().slice(-4)}`,
    email: `member-${id.toHexString().slice(-4)}@example.invalid`,
    mobile: `+6600000${id.toHexString().slice(-4)}`,
    market: 'TH',
    legacy_note: 'kept from an old import',
    ...over,
  });

/** A withdrawal of the member, made on day `n` of October unless said. */
const withdrawal = (n: number, over: Row = {}): Row =>
  stored({
    _id: idOf(ROW, 0x300 + n),
    user_id: MEMBER_ID,
    mycashback_id: [],
    status: 'pending',
    method: 'bank_transfer',
    currency: 'THB',
    amount_total: 100,
    amount_net: 85,
    bank_name: 'Synthetic Bank',
    account_name: 'Synthetic Member',
    account_number: '000111222',
    createdAt: day(Math.min(28, Math.max(1, n))),
    ...over,
  });

const FIRST_PAGE = { skip: 0, limit: 10 };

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

export function describeWithdrawHistoryReadPortContract(
  label: string,
  makeHarness: () => WithdrawHistoryReadContractHarness,
): void {
  describe(`WithdrawReadPort history contract (${label}, #6405 Part 25b)`, () => {
    const harness = makeHarness();
    let port: WithdrawReadPort;

    beforeEach(async () => {
      await harness.reset();
      port = harness.port();
    });

    describe('memberWithdrawals', () => {
      it("answers the member's withdrawals newest first, and no other member's", async () => {
        await harness.store(
          'withdraws',
          withdrawal(2),
          withdrawal(5),
          withdrawal(3),
          withdrawal(6, { user_id: OTHER_ID }),
          withdrawal(7, { user_id: MEMBER_HEX }),
        );

        const rows = await port.memberWithdrawals(MEMBER_ID, FIRST_PAGE);

        expectPlainRow(rows);
        expect(idsOf(rows)).toEqual([hexOfRow(5), hexOfRow(3), hexOfRow(2)]);
      });

      it('answers each withdrawal as stored, with no default added', async () => {
        await harness.store('withdraws', {
          _id: idOf(ROW, 0x301),
          user_id: MEMBER_ID,
          status: 'paid',
          currency: 'USDT',
          amount_total: '7.5',
          amount_net: 7,
          createdAt: day(1),
        });

        await expect(
          port.memberWithdrawals(MEMBER_ID, FIRST_PAGE),
        ).resolves.toEqual([
          {
            _id: idOf(ROW, 0x301),
            user_id: MEMBER_ID,
            status: 'paid',
            currency: 'USDT',
            amount_total: '7.5',
            amount_net: 7,
            createdAt: day(1),
          },
        ]);
      });

      it('leaves out the two fields the schema hides from every member read', async () => {
        await harness.store(
          'withdraws',
          withdrawal(1, {
            status: 'returned',
            return_reason: 'synthetic: account closed',
            return_evidence_file: 'synthetic-evidence.pdf',
          }),
        );

        const [row] = await port.memberWithdrawals(MEMBER_ID, FIRST_PAGE);

        expect(row._id).toEqual(idOf(ROW, 0x301));
        expect('return_reason' in row).toBe(false);
        expect('return_evidence_file' in row).toBe(false);
      });

      it('pages after sorting: skip and limit count from the newest', async () => {
        await harness.store(
          'withdraws',
          withdrawal(4),
          withdrawal(1),
          withdrawal(5),
          withdrawal(2),
          withdrawal(3),
          withdrawal(9, { user_id: OTHER_ID }),
        );

        await expect(
          port.memberWithdrawals(MEMBER_ID, { skip: 2, limit: 2 }).then(idsOf),
        ).resolves.toEqual([hexOfRow(3), hexOfRow(2)]);
        await expect(
          port.memberWithdrawals(MEMBER_ID, { skip: 4, limit: 2 }).then(idsOf),
        ).resolves.toEqual([hexOfRow(1)]);
        await expect(
          port.memberWithdrawals(MEMBER_ID, { skip: 0, limit: 1 }).then(idsOf),
        ).resolves.toEqual([hexOfRow(5)]);
      });

      it('finds the search in the address, account name, bank name or account number, in any case, and nowhere else', async () => {
        await harness.store(
          'withdraws',
          withdrawal(1, { address: '0xKiwI-wallet' }),
          withdrawal(2, { account_name: 'KIWI shop' }),
          withdrawal(3, { bank_name: 'the kiwi bank' }),
          withdrawal(4, { account_number: 'acct-Kiwi-4' }),
          withdrawal(5, { tx_hash: 'kiwi', reference: 'kiwi' }),
          withdrawal(6),
          withdrawal(7, { user_id: OTHER_ID, bank_name: 'kiwi' }),
        );

        const rows = await port.memberWithdrawals(MEMBER_ID, {
          ...FIRST_PAGE,
          search: 'kiwi',
        });

        expect(idsOf(rows)).toEqual([
          hexOfRow(4),
          hexOfRow(3),
          hexOfRow(2),
          hexOfRow(1),
        ]);
      });

      it('matches the search literally, never as a pattern', async () => {
        await harness.store(
          'withdraws',
          withdrawal(1, { bank_name: 'bank a.c' }),
          withdrawal(2, { bank_name: 'bank abc' }),
          withdrawal(3, { account_name: 'name (one' }),
          withdrawal(4, { account_name: 'name one' }),
        );

        await expect(
          port
            .memberWithdrawals(MEMBER_ID, { ...FIRST_PAGE, search: 'a.c' })
            .then(idsOf),
        ).resolves.toEqual([hexOfRow(1)]);
        await expect(
          port
            .memberWithdrawals(MEMBER_ID, { ...FIRST_PAGE, search: '(' })
            .then(idsOf),
        ).resolves.toEqual([hexOfRow(3)]);
        await expect(
          port
            .memberWithdrawals(MEMBER_ID, { ...FIRST_PAGE, search: '.*' })
            .then(idsOf),
        ).resolves.toEqual([]);
      });

      it('reads every withdrawal of the member for an empty or absent search', async () => {
        await harness.store(
          'withdraws',
          withdrawal(1, { bank_name: '' }),
          withdrawal(2),
          withdrawal(3, { user_id: OTHER_ID }),
          // None of the four searched fields: an empty search that adds a
          // match-any-text clause would leave this row out.
          withdrawal(4, {
            bank_name: undefined,
            account_name: undefined,
            account_number: undefined,
          }),
        );

        for (const search of [undefined, '']) {
          await expect(
            port
              .memberWithdrawals(MEMBER_ID, { ...FIRST_PAGE, search })
              .then(idsOf),
          ).resolves.toEqual([hexOfRow(4), hexOfRow(2), hexOfRow(1)]);
        }
      });

      it('answers an empty list when the member has none', async () => {
        await harness.store('withdraws', withdrawal(1, { user_id: OTHER_ID }));
        await expect(
          port.memberWithdrawals(MEMBER_ID, FIRST_PAGE),
        ).resolves.toEqual([]);
      });

      it('rejects on a failing store instead of answering an empty list', async () => {
        await expect(
          harness.brokenPort().memberWithdrawals(MEMBER_ID, FIRST_PAGE),
        ).rejects.toBeDefined();
      });
    });

    describe('countMemberWithdrawals', () => {
      it("counts every withdrawal of the member, on every page, and no other member's", async () => {
        await harness.store(
          'withdraws',
          ...[1, 2, 3, 4, 5].map((n) => withdrawal(n)),
          withdrawal(6, { user_id: OTHER_ID }),
          withdrawal(7, { user_id: MEMBER_HEX }),
          // None of the four searched fields: a total that turns an empty
          // search into a match-any-text clause would not count this row.
          withdrawal(8, {
            bank_name: undefined,
            account_name: undefined,
            account_number: undefined,
          }),
        );

        await expect(port.countMemberWithdrawals(MEMBER_ID)).resolves.toBe(6);
        await expect(port.countMemberWithdrawals(MEMBER_ID, '')).resolves.toBe(
          6,
        );
      });

      it('counts what the search finds, literally and in any case', async () => {
        await harness.store(
          'withdraws',
          withdrawal(1, { bank_name: 'KIWI bank' }),
          withdrawal(2, { account_number: 'kiwi-2' }),
          withdrawal(3, { tx_hash: 'kiwi' }),
          withdrawal(4, { bank_name: 'k.wi bank' }),
          withdrawal(5, { user_id: OTHER_ID, bank_name: 'kiwi' }),
        );

        await expect(
          port.countMemberWithdrawals(MEMBER_ID, 'kiwi'),
        ).resolves.toBe(2);
        await expect(
          port.countMemberWithdrawals(MEMBER_ID, 'k.wi'),
        ).resolves.toBe(1);
      });

      it('answers 0 when the member has none', async () => {
        await expect(port.countMemberWithdrawals(MEMBER_ID)).resolves.toBe(0);
      });

      it('rejects on a failing store instead of answering 0', async () => {
        await expect(
          harness.brokenPort().countMemberWithdrawals(MEMBER_ID),
        ).rejects.toBeDefined();
      });
    });

    describe('countMemberWithdrawalsIn', () => {
      it('counts the pending, settled and released withdrawals of the member, each status spelled exactly', async () => {
        await harness.store(
          'withdraws',
          withdrawal(1, { status: 'pending' }),
          withdrawal(2, { status: 'pending' }),
          withdrawal(3, { status: 'approved' }),
          withdrawal(4, { status: 'paid' }),
          withdrawal(5, { status: 'completed' }),
          withdrawal(6, { status: 'rejected' }),
          withdrawal(7, { status: 'returned' }),
          withdrawal(8, { status: 'returned' }),
          withdrawal(9, { status: 'returned' }),
          // Decoys: a status in capitals, a status in no group, another
          // member, and the member's hex text.
          withdrawal(10, { status: 'Pending' }),
          withdrawal(11, { status: 'PAID' }),
          withdrawal(12, { status: 'Rejected' }),
          withdrawal(13, { status: 'awaiting_payout_details' }),
          withdrawal(14, { status: 'pending', user_id: OTHER_ID }),
          withdrawal(15, { status: 'paid', user_id: OTHER_ID }),
          withdrawal(16, { status: 'rejected', user_id: OTHER_ID }),
          withdrawal(17, { status: 'pending', user_id: MEMBER_HEX }),
          withdrawal(18, { status: 'paid', user_id: MEMBER_HEX }),
          withdrawal(19, { status: 'rejected', user_id: MEMBER_HEX }),
        );

        await expect(
          port.countMemberWithdrawalsIn(MEMBER_ID, 'pending'),
        ).resolves.toBe(2);
        await expect(
          port.countMemberWithdrawalsIn(MEMBER_ID, 'settled'),
        ).resolves.toBe(3);
        await expect(
          port.countMemberWithdrawalsIn(MEMBER_ID, 'released'),
        ).resolves.toBe(4);
      });

      it('counts with no regard to the search box', async () => {
        await harness.store(
          'withdraws',
          withdrawal(1, { status: 'paid', bank_name: 'kiwi' }),
          withdrawal(2, { status: 'paid', bank_name: 'other' }),
        );

        await expect(
          port.countMemberWithdrawalsIn(MEMBER_ID, 'settled'),
        ).resolves.toBe(2);
      });

      it('answers 0 for each group when the member has none', async () => {
        for (const bucket of ['pending', 'settled', 'released'] as const) {
          await expect(
            port.countMemberWithdrawalsIn(MEMBER_ID, bucket),
          ).resolves.toBe(0);
        }
      });

      it('rejects on a failing store instead of answering 0', async () => {
        for (const bucket of ['pending', 'settled', 'released'] as const) {
          await expect(
            harness.brokenPort().countMemberWithdrawalsIn(MEMBER_ID, bucket),
          ).rejects.toBeDefined();
        }
      });
    });

    describe('findWithdrawalDetail', () => {
      it("answers the withdrawal as stored, with its owner's id, email and mobile only", async () => {
        await harness.store('users', member(MEMBER_ID), member(OTHER_ID));
        await harness.store(
          'withdraws',
          withdrawal(1, {
            return_reason: 'synthetic: account closed',
            return_evidence_file: 'synthetic-evidence.pdf',
          }),
        );

        const row = await port.findWithdrawalDetail(hexOfRow(1), MEMBER_HEX);

        expectPlainRow(row);
        expectPlainRow(row?.user_id);
        expect(row).toEqual({
          _id: idOf(ROW, 0x301),
          user_id: {
            _id: MEMBER_ID,
            email: `member-${MEMBER_HEX.slice(-4)}@example.invalid`,
            mobile: `+6600000${MEMBER_HEX.slice(-4)}`,
          },
          mycashback_id: [],
          status: 'pending',
          method: 'bank_transfer',
          currency: 'THB',
          amount_total: 100,
          amount_net: 85,
          bank_name: 'Synthetic Bank',
          account_name: 'Synthetic Member',
          account_number: '000111222',
          createdAt: day(1),
        });
      });

      it('answers it to its owner, and null to another member who asks', async () => {
        await harness.store('users', member(MEMBER_ID), member(OTHER_ID));
        await harness.store('withdraws', withdrawal(1));

        await expect(
          port
            .findWithdrawalDetail(hexOfRow(1), MEMBER_HEX)
            .then((row) => row?._id),
        ).resolves.toEqual(idOf(ROW, 0x301));
        await expect(
          port.findWithdrawalDetail(hexOfRow(1), OTHER_HEX),
        ).resolves.toBeNull();
      });

      it("answers any member's withdrawal when no requester is given", async () => {
        await harness.store('users', member(OTHER_ID));
        await harness.store('withdraws', withdrawal(1, { user_id: OTHER_ID }));

        for (const requester of [undefined, '']) {
          const row = await port.findWithdrawalDetail(hexOfRow(1), requester);
          expect(row?._id).toEqual(idOf(ROW, 0x301));
          expect(row?.user_id?._id).toEqual(OTHER_ID);
        }
      });

      it('does not answer a withdrawal stored under the hex text of the requester', async () => {
        await harness.store('users', member(MEMBER_ID));
        await harness.store(
          'withdraws',
          withdrawal(1, { user_id: MEMBER_HEX }),
        );

        await expect(
          port.findWithdrawalDetail(hexOfRow(1), MEMBER_HEX),
        ).resolves.toBeNull();
      });

      it('answers null for an id no withdrawal has', async () => {
        await harness.store('users', member(MEMBER_ID));
        await harness.store('withdraws', withdrawal(1));

        await expect(
          port.findWithdrawalDetail(hexOfRow(2), MEMBER_HEX),
        ).resolves.toBeNull();
        await expect(
          port.findWithdrawalDetail(hexOfRow(2)),
        ).resolves.toBeNull();
      });

      it('answers the owner as null when no member has its id', async () => {
        await harness.store('users', member(OTHER_ID));
        await harness.store('withdraws', withdrawal(1, { user_id: NOBODY_ID }));

        const row = await port.findWithdrawalDetail(hexOfRow(1));

        expect(row?._id).toEqual(idOf(ROW, 0x301));
        expect(row?.user_id).toBeNull();
      });

      it('answers the owner a hex-text user_id spells, as populate casts the stored id', async () => {
        await harness.store('users', member(MEMBER_ID), member(OTHER_ID));
        await harness.store(
          'withdraws',
          withdrawal(1, { user_id: OTHER_HEX }),
          withdrawal(2, { user_id: MEMBER_HEX }),
        );

        const row = await port.findWithdrawalDetail(hexOfRow(1));

        expectPlainRow(row);
        expectPlainRow(row?.user_id);
        expect(row?._id).toEqual(idOf(ROW, 0x301));
        expect(row?.user_id).toEqual({
          _id: OTHER_ID,
          email: `member-${OTHER_HEX.slice(-4)}@example.invalid`,
          mobile: `+6600000${OTHER_HEX.slice(-4)}`,
        });
      });

      it('answers the owner as null when the hex text of user_id names no member', async () => {
        await harness.store('users', member(MEMBER_ID), member(OTHER_ID));
        await harness.store(
          'withdraws',
          withdrawal(1, { user_id: NOBODY_ID.toHexString() }),
        );

        const row = await port.findWithdrawalDetail(hexOfRow(1));

        expect(row?._id).toEqual(idOf(ROW, 0x301));
        expect(row?.user_id).toBeNull();
      });

      it('rejects with the CastError when user_id holds text that is no id, never the text as the owner', async () => {
        await harness.store('users', member(MEMBER_ID));
        await harness.store(
          'withdraws',
          withdrawal(1, { user_id: 'not-hex-owner' }),
        );

        await expect(
          port.findWithdrawalDetail(hexOfRow(1)),
        ).rejects.toMatchObject({
          name: 'CastError',
          kind: 'ObjectId',
          path: '_id',
          value: 'not-hex-owner',
        });
      });

      it('rejects an id that is not an id, as the ObjectId cast does', async () => {
        const castFailure = {
          name: 'BSONError',
          message: expect.stringMatching(/24 character hex string/),
        };
        await expect(
          port.findWithdrawalDetail('not-an-id', MEMBER_HEX),
        ).rejects.toMatchObject(castFailure);
        await expect(
          port.findWithdrawalDetail(hexOfRow(1), 'not-an-id'),
        ).rejects.toMatchObject(castFailure);
      });

      it('rejects on a failing store instead of answering null', async () => {
        await expect(
          harness.brokenPort().findWithdrawalDetail(hexOfRow(1), MEMBER_HEX),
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

      it('answers each stored amount as the same double on the page and in the detail', async () => {
        const amounts = vectors.map((vector) => Number(vector.input));
        await harness.store('users', member(MEMBER_ID));
        await harness.store(
          'withdraws',
          ...amounts.map((amount, i) =>
            withdrawal(i, {
              amount_total: amount,
              amount_net: amount,
              createdAt: new Date(day(1).getTime() + i * 60_000),
            }),
          ),
        );

        const page = await port.memberWithdrawals(MEMBER_ID, {
          skip: 0,
          limit: amounts.length + 10,
        });
        const pageById = new Map(page.map((row) => [String(row._id), row]));

        const mismatches: string[] = [];
        for (const [i, vector] of vectors.entries()) {
          const amount = amounts[i];
          const detail = await port.findWithdrawalDetail(
            hexOfRow(i),
            MEMBER_HEX,
          );
          const read: Array<[string, unknown]> = [
            ['page amount_total', pageById.get(hexOfRow(i))?.amount_total],
            ['page amount_net', pageById.get(hexOfRow(i))?.amount_net],
            ['detail amount_total', detail?.amount_total],
            ['detail amount_net', detail?.amount_net],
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
        }
        expect(mismatches).toEqual([]);
        expect(page).toHaveLength(vectors.length);
      });
    });
  });
}
