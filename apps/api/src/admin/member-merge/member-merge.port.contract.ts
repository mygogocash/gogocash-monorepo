import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  MemberMergePort,
  MemberMergeUserFields,
} from './member-merge.port';

/**
 * The contract every `MemberMergePort` adapter keeps (#6405 Part 5), written
 * against the port only. `member-merge.port.contract.fake.spec.ts` runs it in
 * CI on the MongoDB adapter over in-memory models, and
 * `member-merge.port.contract.mongo.spec.ts` on a real replica set. Data is
 * synthetic.
 *
 * Every filter clause has a decoy that differs from an answered row in that
 * clause alone: another member's rows by id and by text, a row on each side
 * of each date bound, a legacy `aff_sub1` of another member and one in
 * capitals. Each branch of the member `$in` and of the conversions' `$or`
 * has a row that only it reaches. Each read pins the exact keys of its rows
 * and rejects on a store that is down.
 */
type Row = Record<string, unknown>;
export type MemberMergeStoreKind =
  | 'users'
  | 'withdraws'
  | 'withdrawMethods'
  | 'conversions'
  | 'points'
  | 'memberships'
  | 'tiers'
  | 'admins';

export interface MemberMergeContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): MemberMergePort;
  /** Empties every store. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port, in the order given. */
  store(kind: MemberMergeStoreKind, ...rows: Row[]): Promise<void>;
  /** A port whose every read fails, as a database that is down. */
  brokenPort(): MemberMergePort;
  /** False when relational schema enforces ObjectId format on `memberships.user_id`. */
  supportsBsonMixedMembershipIds?: boolean;
}

const MEMBER = 1;
const ROW = 2;
const TIER = 3;
const ADMIN = 4;

/** A fixed 24-hex id in lower case: `640505`, the kind, then the row number. */
const hexOf = (kind: number, n: number): string =>
  `640505${kind.toString(16).padStart(2, '0')}${n.toString(16).padStart(16, '0')}`;
const idOf = (kind: number, n: number) => new Types.ObjectId(hexOf(kind, n));
/** The member's id holds letters, so its capitals differ from it. */
const MEMBER_HEX = hexOf(MEMBER, 0xabc1);
const MEMBER_ID = new Types.ObjectId(MEMBER_HEX);
const OTHER_HEX = hexOf(MEMBER, 0xabc2);
const OTHER_ID = new Types.ObjectId(OTHER_HEX);

/** The Bangkok month the point reads are bounded by (1 Nov 2026 to 1 Dec 2026). */
const MONTH_START = new Date('2026-10-31T17:00:00.000Z');
const NEXT_MONTH_START = new Date('2026-11-30T17:00:00.000Z');

/** The fields `findMember(_, 'facts')` answers, `_id` included. */
const FACT_FIELDS = [
  '_id',
  'username',
  'email',
  'mobile',
  'verified_phone_e164',
  'id_firebase',
  'provider',
  'id_password',
  'id_google',
  'id_line',
  'credit_score',
  'wallet_frozen',
  'wallet_frozen_at',
  'wallet_frozen_by',
  'disabled',
  'market',
  'anonymized_at',
  'deletion_requested_at',
  'deletion_scheduled_for',
  'merged_into_user_id',
  'createdAt',
] as const;

const FIELDS_OF: Record<MemberMergeUserFields, readonly string[]> = {
  scope: ['_id', 'market'],
  facts: FACT_FIELDS,
  kept_name: ['_id', 'username', 'anonymized_at', 'market'],
};

/** The fields `memberships` answers; never `_id`. */
const MEMBERSHIP_FIELDS = [
  'source',
  'status',
  'end_date',
  'tier_id',
  'provider_entitlement_id',
  'provider_environment',
  'provider_status',
  'provider_store',
  'will_renew',
] as const;

/** A member row with every field the sheet reads set, and two it never asks for. */
const member = (id: Types.ObjectId, over: Row = {}): Row => ({
  _id: id,
  username: `Member ${id.toHexString().slice(-4)}`,
  email: `member-${id.toHexString().slice(-4)}@example.com`,
  mobile: '0812345001',
  verified_phone_e164: '+66812345001',
  id_firebase: `firebase-${id.toHexString().slice(-4)}`,
  provider: 'google.com',
  id_password: 'synthetic-password-uid',
  id_google: 'synthetic-google-uid',
  id_line: 'U-synthetic',
  credit_score: 480,
  wallet_frozen: true,
  wallet_frozen_at: new Date('2026-10-11T04:00:00.000Z'),
  wallet_frozen_by: hexOf(ADMIN, 1),
  disabled: false,
  market: 'TH',
  anonymized_at: null,
  deletion_requested_at: null,
  deletion_scheduled_for: null,
  merged_into_user_id: null,
  createdAt: new Date('2024-06-01T03:00:00.000Z'),
  // Never asked for.
  referred_by: OTHER_HEX,
  updatedAt: new Date('2026-11-01T03:00:00.000Z'),
  ...over,
});

const pick = (row: Row, keys: readonly string[]): Row =>
  Object.fromEntries(
    keys
      .filter((key) => Object.prototype.hasOwnProperty.call(row, key))
      .map((key) => [key, row[key]]),
  );

/** Plain rows in a stable order, for a comparison that does not lean on order. */
const ordered = <T>(rows: T[]): T[] =>
  [...rows].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

export function describeMemberMergePortContract(
  name: string,
  harness: () => MemberMergeContractHarness,
): void {
  describe(`MemberMergePort contract: ${name}`, () => {
    let h: MemberMergeContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('findMember', () => {
      it.each(['facts', 'scope', 'kept_name'] as const)(
        'answers the member with the %s fields only, as stored',
        async (fields) => {
          const stored = member(MEMBER_ID);
          await h.store('users', member(OTHER_ID), stored);

          const row = await h.port().findMember(MEMBER_HEX, fields);

          expectPlainRow(row);
          expect(row).toEqual(pick(stored, FIELDS_OF[fields]));
          expect(Object.keys(row!).sort()).toEqual(
            [...FIELDS_OF[fields]].sort(),
          );
          expect(row!._id).toBeInstanceOf(Types.ObjectId);
        },
      );

      it('answers the member asked for, not another member stored before it', async () => {
        await h.store('users', member(OTHER_ID), member(MEMBER_ID));

        const row = await h.port().findMember(MEMBER_HEX, 'scope');

        expect(String(row?._id)).toBe(MEMBER_HEX);
      });

      it('answers null for an id no row has', async () => {
        await h.store('users', member(OTHER_ID));

        await expect(
          h.port().findMember(MEMBER_HEX, 'facts'),
        ).resolves.toBeNull();
      });

      it('leaves out a field the row does not store, and keeps a stored null', async () => {
        const stored = member(MEMBER_ID, { market: undefined });
        delete stored.market;
        await h.store('users', stored);

        const row = await h.port().findMember(MEMBER_HEX, 'kept_name');

        expect(row).toEqual({
          _id: MEMBER_ID,
          username: stored.username,
          anonymized_at: null,
        });
        expect(Object.keys(row!).sort()).toEqual([
          '_id',
          'anonymized_at',
          'username',
        ]);
      });

      it.each(['facts', 'scope', 'kept_name'] as const)(
        'rejects on a failing store instead of answering null (%s)',
        async (fields) => {
          await expect(
            h.brokenPort().findMember(MEMBER_HEX, fields),
          ).rejects.toBeDefined();
        },
      );
    });

    describe('countConversions', () => {
      it("counts the member's conversions under the ObjectId, the hex text and the legacy aff_sub1, once each", async () => {
        await h.store(
          'conversions',
          // The member's: one row reached by each branch alone, and one by two.
          { _id: idOf(ROW, 1), user_id: MEMBER_ID },
          { _id: idOf(ROW, 2), user_id: MEMBER_HEX },
          { _id: idOf(ROW, 3), aff_sub1: `user_id:${MEMBER_HEX}` },
          {
            _id: idOf(ROW, 4),
            user_id: MEMBER_ID,
            aff_sub1: `user_id:${MEMBER_HEX}`,
          },
          // Decoys.
          { _id: idOf(ROW, 5), user_id: OTHER_ID },
          { _id: idOf(ROW, 6), user_id: OTHER_HEX },
          { _id: idOf(ROW, 7), aff_sub1: `user_id:${OTHER_HEX}` },
          {
            _id: idOf(ROW, 8),
            aff_sub1: `user_id:${MEMBER_HEX.toUpperCase()}`,
          },
          { _id: idOf(ROW, 9), user_id: MEMBER_HEX.toUpperCase() },
        );

        await expect(h.port().countConversions(MEMBER_HEX)).resolves.toBe(4);
      });

      it('answers 0 for a member with no conversion', async () => {
        await h.store('conversions', { _id: idOf(ROW, 1), user_id: OTHER_ID });

        await expect(h.port().countConversions(MEMBER_HEX)).resolves.toBe(0);
      });

      it('rejects on a failing store instead of answering 0', async () => {
        await expect(
          h.brokenPort().countConversions(MEMBER_HEX),
        ).rejects.toBeDefined();
      });
    });

    describe('countInvitedFriends', () => {
      it("counts the accounts whose referred_by is the member's hex text exactly", async () => {
        await h.store(
          'users',
          member(MEMBER_ID),
          { _id: idOf(ROW, 1), referred_by: MEMBER_HEX },
          { _id: idOf(ROW, 2), referred_by: MEMBER_HEX },
          // Decoys: another inviter, the id in capitals, the id as an ObjectId.
          { _id: idOf(ROW, 3), referred_by: OTHER_HEX },
          { _id: idOf(ROW, 4), referred_by: MEMBER_HEX.toUpperCase() },
          { _id: idOf(ROW, 5), referred_by: MEMBER_ID },
          { _id: idOf(ROW, 6) },
        );

        await expect(h.port().countInvitedFriends(MEMBER_HEX)).resolves.toBe(2);
      });

      it('rejects on a failing store instead of answering 0', async () => {
        await expect(
          h.brokenPort().countInvitedFriends(MEMBER_HEX),
        ).rejects.toBeDefined();
      });
    });

    describe('withdrawalStatuses', () => {
      it("answers the status of each of the member's withdrawals under either id form, and nothing else of the row", async () => {
        await h.store(
          'withdraws',
          { _id: idOf(ROW, 1), user_id: MEMBER_ID, status: 'paid', amount: 5 },
          {
            _id: idOf(ROW, 2),
            user_id: MEMBER_HEX,
            status: ' Pending ',
            amount: 7,
          },
          { _id: idOf(ROW, 3), user_id: MEMBER_ID, amount: 9 },
          // Decoys.
          { _id: idOf(ROW, 4), user_id: OTHER_ID, status: 'rejected' },
          { _id: idOf(ROW, 5), user_id: OTHER_HEX, status: 'approved' },
        );

        const rows = await h.port().withdrawalStatuses(MEMBER_HEX);

        expectPlainRow(rows);
        expect(ordered(rows)).toEqual(
          ordered([{ status: 'paid' }, { status: ' Pending ' }, {}]),
        );
        for (const row of rows) {
          expect(Object.keys(row).filter((key) => key !== 'status')).toEqual(
            [],
          );
        }
      });

      it('answers an empty list for a member with none', async () => {
        await h.store('withdraws', {
          _id: idOf(ROW, 1),
          user_id: OTHER_ID,
          status: 'paid',
        });

        await expect(h.port().withdrawalStatuses(MEMBER_HEX)).resolves.toEqual(
          [],
        );
      });

      it('rejects on a failing store instead of answering an empty list', async () => {
        await expect(
          h.brokenPort().withdrawalStatuses(MEMBER_HEX),
        ).rejects.toBeDefined();
      });
    });

    describe('countPayoutMethods', () => {
      it("counts the member's payout methods under either id form", async () => {
        await h.store(
          'withdrawMethods',
          { _id: idOf(ROW, 1), user_id: MEMBER_ID, account_no: '111' },
          { _id: idOf(ROW, 2), user_id: MEMBER_ID, account_no: '112' },
          { _id: idOf(ROW, 3), user_id: MEMBER_HEX, account_no: '113' },
          // Decoys.
          { _id: idOf(ROW, 4), user_id: OTHER_ID, account_no: '222' },
          { _id: idOf(ROW, 5), user_id: OTHER_HEX, account_no: '223' },
        );

        await expect(h.port().countPayoutMethods(MEMBER_HEX)).resolves.toBe(3);
      });

      it('rejects on a failing store instead of answering 0', async () => {
        await expect(
          h.brokenPort().countPayoutMethods(MEMBER_HEX),
        ).rejects.toBeDefined();
      });
    });

    describe('pointMovements', () => {
      it("answers the member's movements from the start, inclusive, to the end, exclusive, under either id form, with their type and point only", async () => {
        const just = (date: Date, ms: number) => new Date(date.getTime() + ms);
        await h.store(
          'points',
          {
            _id: idOf(ROW, 1),
            user_id: MEMBER_ID,
            type: 'add',
            point: 100,
            createdAt: MONTH_START,
            note: 'never asked for',
          },
          {
            _id: idOf(ROW, 2),
            user_id: MEMBER_HEX,
            type: 'remove',
            point: 10,
            createdAt: just(MONTH_START, 60_000),
          },
          {
            _id: idOf(ROW, 3),
            user_id: MEMBER_ID,
            type: 'add',
            point: 7,
            createdAt: just(NEXT_MONTH_START, -1),
          },
          // Decoys: either side of the bounds, and another member.
          {
            _id: idOf(ROW, 4),
            user_id: MEMBER_ID,
            type: 'add',
            point: 999,
            createdAt: just(MONTH_START, -1),
          },
          {
            _id: idOf(ROW, 5),
            user_id: MEMBER_ID,
            type: 'add',
            point: 888,
            createdAt: NEXT_MONTH_START,
          },
          {
            _id: idOf(ROW, 6),
            user_id: OTHER_ID,
            type: 'add',
            point: 777,
            createdAt: just(MONTH_START, 60_000),
          },
          {
            _id: idOf(ROW, 7),
            user_id: OTHER_HEX,
            type: 'add',
            point: 666,
            createdAt: just(MONTH_START, 60_000),
          },
        );

        const rows = await h
          .port()
          .pointMovements(MEMBER_HEX, MONTH_START, NEXT_MONTH_START);

        expectPlainRow(rows);
        expect(ordered(rows)).toEqual(
          ordered([
            { type: 'add', point: 100 },
            { type: 'remove', point: 10 },
            { type: 'add', point: 7 },
          ]),
        );
      });

      it('answers an empty list when no movement falls between the bounds', async () => {
        await h.store('points', {
          _id: idOf(ROW, 1),
          user_id: MEMBER_ID,
          type: 'add',
          point: 5,
          createdAt: NEXT_MONTH_START,
        });

        await expect(
          h.port().pointMovements(MEMBER_HEX, MONTH_START, NEXT_MONTH_START),
        ).resolves.toEqual([]);
      });

      it('rejects on a failing store instead of answering an empty list', async () => {
        await expect(
          h
            .brokenPort()
            .pointMovements(MEMBER_HEX, MONTH_START, NEXT_MONTH_START),
        ).rejects.toBeDefined();
      });
    });

    describe('memberships', () => {
      const membership = (n: number, over: Row = {}): Row => ({
        _id: idOf(ROW, n),
        user_id: MEMBER_ID,
        source: 'revenuecat',
        status: 'active',
        end_date: new Date('2027-01-15T00:00:00.000Z'),
        tier_id: idOf(TIER, 1),
        provider_entitlement_id: 'gogopass',
        provider_environment: 'production',
        provider_status: 'active',
        provider_store: 'APP_STORE',
        will_renew: true,
        // Never asked for.
        provider_app_user_id: 'synthetic-app-user',
        createdAt: new Date('2026-01-15T00:00:00.000Z'),
        ...over,
      });

      it("answers the member's membership rows with the rule fields only, and no id", async () => {
        const stored = membership(1);
        await h.store(
          'memberships',
          membership(2, { user_id: OTHER_ID }),
          stored,
        );

        const rows = await h.port().memberships(MEMBER_HEX);

        expectPlainRow(rows);
        expect(rows).toEqual([pick(stored, MEMBERSHIP_FIELDS)]);
        expect(Object.keys(rows[0]).sort()).toEqual(
          [...MEMBERSHIP_FIELDS].sort(),
        );
      });

      it("does not answer a membership stored under the id's hex text: the path holds ObjectIds", async () => {
        if (h.supportsBsonMixedMembershipIds === false) {
          await expect(h.port().memberships(MEMBER_HEX)).resolves.toEqual([]);
          return;
        }
        await h.store('memberships', membership(1, { user_id: MEMBER_HEX }));

        await expect(h.port().memberships(MEMBER_HEX)).resolves.toEqual([]);
      });

      it('answers at most 10 rows', async () => {
        await h.store(
          'memberships',
          ...Array.from({ length: 11 }, (_, n) =>
            membership(n + 1, { status: `status-${n + 1}` }),
          ),
        );

        await expect(h.port().memberships(MEMBER_HEX)).resolves.toHaveLength(
          10,
        );
      });

      it('rejects on a failing store instead of answering an empty list', async () => {
        await expect(
          h.brokenPort().memberships(MEMBER_HEX),
        ).rejects.toBeDefined();
      });
    });

    describe('membershipTierName', () => {
      it("answers the tier's name only, not another tier stored before it", async () => {
        await h.store(
          'tiers',
          { _id: idOf(TIER, 2), name: 'Gold', level: 2 },
          { _id: idOf(TIER, 1), name: 'Basic', level: 1 },
        );

        const row = await h.port().membershipTierName(hexOf(TIER, 1));

        expectPlainRow(row);
        expect(row).toEqual({ name: 'Basic' });
        expect(Object.keys(row!)).toEqual(['name']);
      });

      it('answers null for a tier id no row has', async () => {
        await h.store('tiers', { _id: idOf(TIER, 2), name: 'Gold' });

        await expect(
          h.port().membershipTierName(hexOf(TIER, 1)),
        ).resolves.toBeNull();
      });

      it('rejects on a failing store instead of answering null', async () => {
        await expect(
          h.brokenPort().membershipTierName(hexOf(TIER, 1)),
        ).rejects.toBeDefined();
      });
    });

    describe('adminUsername', () => {
      it("answers the admin's username only, not another admin stored before it", async () => {
        await h.store(
          'admins',
          { _id: idOf(ADMIN, 2), username: 'someone.else', role: 'admin' },
          { _id: idOf(ADMIN, 1), username: 'krit.n', role: 'super_admin' },
        );

        const row = await h.port().adminUsername(hexOf(ADMIN, 1));

        expectPlainRow(row);
        expect(row).toEqual({ username: 'krit.n' });
        expect(Object.keys(row!)).toEqual(['username']);
      });

      it('answers null for an admin id no row has', async () => {
        await h.store('admins', { _id: idOf(ADMIN, 2), username: 'other' });

        await expect(
          h.port().adminUsername(hexOf(ADMIN, 1)),
        ).resolves.toBeNull();
      });

      it('rejects on a failing store instead of answering null', async () => {
        await expect(
          h.brokenPort().adminUsername(hexOf(ADMIN, 1)),
        ).rejects.toBeDefined();
      });
    });
  });
}
