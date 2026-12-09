import { Types } from 'mongoose';
import {
  expectPlainRow,
  isMaxTimeMSExpired,
} from 'src/test-support/mongo-port-contract';
import type { PointLedgerReadPort } from './point-ledger-read.port';

/**
 * The PointLedgerReadPort contract (#6403 Part 11c-1). The CI leg runs the
 * shipped adapter over in-memory collections
 * (`testing/point-ledger-read.fake.ts`); the MongoDB leg runs it on a replica
 * set. Every case pins one read the service sent on main, with a decoy for
 * each clause of its filter, so a dropped or changed clause fails here as it
 * would fail the recordings of #7542.
 */

type Row = Record<string, unknown>;

/** Rows to store, by MongoDB collection name (`conversion` is the $lookup's). */
export type PointLedgerSeed = Partial<
  Record<
    | 'users'
    | 'points'
    | 'conversions'
    | 'conversion'
    | 'referralpayouts'
    | 'quests',
    Row[]
  >
>;

type Harness = {
  port(): PointLedgerReadPort;
  /** Every read is refused by the store. */
  brokenPort(): PointLedgerReadPort;
  /** `points` holds SLOW_POINT_ROWS, and each row read costs SLOW_MS_PER_ROW. */
  slowPort(): PointLedgerReadPort;
  reset(): Promise<void>;
  seed(rows: PointLedgerSeed): Promise<void>;
  capabilities?: {
    distinctLookupCollection?: boolean;
  };
  isTimeLimitError?: (error: unknown) => boolean;
  refusal?: () => Record<string, unknown>;
};

const id = (n: number) => new Types.ObjectId(n.toString(16).padStart(24, '0'));
const at = (iso: string) => new Date(iso);

const MEMBER = id(0x11c1);
const OTHER = id(0x11c2);
const FRIEND_A = id(0x11ca);
const FRIEND_B = id(0x11cb);
const FRIEND_C = id(0x11cc);
const FRIEND_D = id(0x11cd);
const STRANGER = id(0x11ce);
const UNKNOWN = id(0x11cf);

/** Three rewarded-ad rows of MEMBER, the slow store's whole `points`. */
export const SLOW_POINT_ROWS: Row[] = [1, 2, 3].map((n) => ({
  _id: id(0x5100 + n),
  user_id: MEMBER,
  point: n,
  type: 'add',
  action: 'rewarded_ad',
}));
export const SLOW_MS_PER_ROW = 1_000;

function member(_id: Types.ObjectId, username: string, extra: Row = {}): Row {
  return {
    _id,
    username,
    email: `${username}@example.test`,
    mobile: '0800000000',
    createdAt: at('2026-10-01T03:00:00.000Z'),
    ...extra,
  };
}

let nextRow = 0x7000;
function ledger(
  userId: unknown,
  type: string,
  point: unknown,
  extra: Row = {},
): Row {
  nextRow += 1;
  return {
    _id: id(nextRow),
    user_id: userId,
    point,
    type,
    action: 'purchase',
    createdAt: at('2026-10-10T03:00:00.000Z'),
    updatedAt: at('2026-10-10T03:00:00.000Z'),
    ...extra,
  };
}

function byText(values: unknown[]): string[] {
  return values.map((value) => String(value)).sort();
}

function byPoint<T extends { point?: unknown }>(rows: T[]): T[] {
  return [...rows].sort((left, right) =>
    String(left.point).localeCompare(String(right.point), 'en', {
      numeric: true,
    }),
  );
}

function byId<T>(rows: T[]): T[] {
  return [...rows].sort((left, right) =>
    String((left as Row)._id).localeCompare(String((right as Row)._id)),
  );
}

export function describePointLedgerReadPortContract(
  name: string,
  harness: () => Harness,
) {
  describe(`PointLedgerReadPort contract (${name})`, () => {
    beforeEach(async () => harness().reset());

    it('findMember answers only the _id of the member with that id', async () => {
      const { port, seed } = harness();
      await seed({
        users: [member(MEMBER, 'member'), member(OTHER, 'other')],
      });
      const found = await port().findMember(MEMBER);
      expectPlainRow(found);
      expect(found).toStrictEqual({ _id: MEMBER });
    });

    it('findMember answers null for an id no member has', async () => {
      const { port, seed } = harness();
      await seed({ users: [member(OTHER, 'other')] });
      await expect(port().findMember(UNKNOWN)).resolves.toBeNull();
    });

    it("pointTotal sums the point of the member's rows of the asked type only", async () => {
      const { port, seed } = harness();
      await seed({
        points: [
          ledger(MEMBER, 'add', 120, { conversion_id: 9001 }),
          ledger(MEMBER, 'add', 30.25, { action: 'rewarded_ad' }),
          ledger(MEMBER, 'remove', 40, { action: 'purchase_reversal' }),
          ledger(MEMBER, 'remove', 2.5),
          // Neither add nor remove.
          ledger(MEMBER, 'hold', 999),
          // Another member's rows.
          ledger(OTHER, 'add', 500),
          ledger(OTHER, 'remove', 7),
          // An amount stored as text: `$sum` skips it.
          ledger(MEMBER, 'add', '15'),
          // The member's id stored as text: the uncast match never sees it.
          ledger(MEMBER.toHexString(), 'add', 64),
        ],
      });
      await expect(port().pointTotal(MEMBER, 'add')).resolves.toBe(150.25);
      await expect(port().pointTotal(MEMBER, 'remove')).resolves.toBe(42.5);
    });

    it('pointTotal answers 0 when the member has no row of the type', async () => {
      const { port, seed } = harness();
      await seed({
        points: [ledger(MEMBER, 'add', 10), ledger(OTHER, 'remove', 3)],
      });
      await expect(port().pointTotal(MEMBER, 'remove')).resolves.toBe(0);
      await expect(port().pointTotal(UNKNOWN, 'add')).resolves.toBe(0);
    });

    it("netLedgerRowsForAction answers the member's add and remove rows of the action, with point and type only", async () => {
      const { port, seed } = harness();
      await seed({
        points: [
          ledger(MEMBER, 'add', 5, {
            action: 'rewarded_ad',
            idempotency_key: 'ad:1',
            conversion_id: 1,
          }),
          ledger(MEMBER, 'remove', 2, { action: 'rewarded_ad' }),
          // Another action, another member, a type that is neither.
          ledger(MEMBER, 'add', 70, { action: 'purchase' }),
          ledger(OTHER, 'add', 90, { action: 'rewarded_ad' }),
          ledger(MEMBER, 'hold', 30, { action: 'rewarded_ad' }),
        ],
      });
      const rows = await port().netLedgerRowsForAction(MEMBER, 'rewarded_ad');
      expectPlainRow(rows);
      expect(byPoint(rows)).toStrictEqual([
        { point: 2, type: 'remove' },
        { point: 5, type: 'add' },
      ]);
    });

    it('netLedgerRowsForAction stops a read that passes 2 s of server time', async () => {
      const error = await harness()
        .slowPort()
        .netLedgerRowsForAction(MEMBER, 'rewarded_ad')
        .then(
          () => null,
          (thrown: unknown) => thrown,
        );
      const checkTimeout = harness().isTimeLimitError ?? isMaxTimeMSExpired;
      expect(checkTimeout(error)).toBe(true);
    }, 30_000);

    it('hasOtherPurchaseCredit finds a purchase credit of the conversion under each stored form and any other key', async () => {
      const { port, seed, reset } = harness();
      const credits = [
        ledger(MEMBER, 'add', 10, {
          conversion_id: 9001,
          idempotency_key: 'retired:1',
        }),
        // The conversion id stored as text: a cast filter would drop it.
        ledger(MEMBER, 'add', 10, { conversion_id: '9001' }),
        // A balance-only purchase credit pays the same purchase.
        ledger(MEMBER, 'add', 10, {
          conversion_id: 9001,
          action: 'purchase_balance_only',
        }),
        // The retired job's row: no key at all.
        ledger(MEMBER, 'add', 10, { conversion_id: 9001 }),
      ];
      for (const credit of credits) {
        await reset();
        await seed({ points: [credit] });
        await expect(
          port().hasOtherPurchaseCredit(MEMBER, 9001, 'payout:own'),
        ).resolves.toBe(true);
      }
    });

    it("hasOtherPurchaseCredit answers false for the payout's own key and for each decoy", async () => {
      const { port, seed } = harness();
      await seed({
        points: [
          ledger(MEMBER, 'add', 10, {
            conversion_id: 9001,
            idempotency_key: 'payout:own',
          }),
          ledger(MEMBER, 'remove', 10, { conversion_id: 9001 }),
          ledger(MEMBER, 'add', 10, {
            conversion_id: 9001,
            action: 'referral',
          }),
          ledger(OTHER, 'add', 10, { conversion_id: 9001 }),
          ledger(MEMBER, 'add', 10, { conversion_id: 9002 }),
          ledger(MEMBER.toHexString(), 'add', 10, { conversion_id: 9001 }),
        ],
      });
      await expect(
        port().hasOtherPurchaseCredit(MEMBER, 9001, 'payout:own'),
      ).resolves.toBe(false);
    });

    it("referralCreditRows answers the member's referral rows with user_id and referral_id populated as _id and username only", async () => {
      const { port, seed } = harness();
      const credited = ledger(MEMBER, 'add', 50, {
        action: 'referral',
        referral_id: FRIEND_A,
      });
      await seed({
        users: [member(MEMBER, 'member'), member(FRIEND_A, 'friend.a')],
        points: [
          credited,
          // The member's own purchase, and another member's referral row.
          ledger(MEMBER, 'add', 70, { referral_id: FRIEND_A }),
          ledger(OTHER, 'add', 50, {
            action: 'referral',
            referral_id: FRIEND_A,
          }),
        ],
      });
      const rows = await port().referralCreditRows(MEMBER);
      expectPlainRow(rows);
      expect(rows).toHaveLength(1);
      expectPlainRow(rows[0].user_id);
      expectPlainRow(rows[0].referral_id);
      expect(rows[0]).toStrictEqual({
        ...credited,
        user_id: { _id: MEMBER, username: 'member' },
        referral_id: { _id: FRIEND_A, username: 'friend.a' },
      });
    });

    it('referralCreditRows answers each row as the schema casts it, with null for a referral_id no member has', async () => {
      const { port, seed } = harness();
      const stored = ledger(MEMBER, 'add', '50', {
        action: 'referral',
        referral_id: UNKNOWN,
        conversion_id: '9001',
      });
      await seed({ users: [member(MEMBER, 'member')], points: [stored] });
      const rows = await port().referralCreditRows(MEMBER);
      expect(rows).toStrictEqual([
        {
          ...stored,
          point: 50,
          conversion_id: 9001,
          user_id: { _id: MEMBER, username: 'member' },
          referral_id: null,
        },
      ]);
    });

    it("invitedFriends answers the members whose referred_by is the inviter's hex id, with _id, username and createdAt only", async () => {
      const { port, seed } = harness();
      await seed({
        users: [
          member(MEMBER, 'member'),
          member(FRIEND_A, 'friend.a', {
            referred_by: MEMBER.toHexString(),
            createdAt: at('2026-10-02T03:00:00.000Z'),
          }),
          member(FRIEND_B, 'friend.b', {
            referred_by: MEMBER.toHexString(),
            createdAt: at('2026-10-20T03:00:00.000Z'),
          }),
          member(STRANGER, 'stranger', { referred_by: OTHER.toHexString() }),
        ],
      });
      const rows = await port().invitedFriends(MEMBER.toHexString());
      expectPlainRow(rows);
      expect(byId(rows)).toStrictEqual([
        {
          _id: FRIEND_A,
          username: 'friend.a',
          createdAt: at('2026-10-02T03:00:00.000Z'),
        },
        {
          _id: FRIEND_B,
          username: 'friend.b',
          createdAt: at('2026-10-20T03:00:00.000Z'),
        },
      ]);
    });

    it('invitedFriends answers an empty list when nobody was invited', async () => {
      const { port, seed } = harness();
      await seed({
        users: [
          member(MEMBER, 'member'),
          member(STRANGER, 'stranger', { referred_by: OTHER.toHexString() }),
        ],
      });
      await expect(
        port().invitedFriends(MEMBER.toHexString()),
      ).resolves.toEqual([]);
    });

    it('approvedPurchaserIds answers each listed friend with an approved purchase once, leaving out synthetic payouts', async () => {
      const { port, seed } = harness();
      const purchase = (userId: Types.ObjectId, extra: Row = {}): Row => ({
        _id: new Types.ObjectId(),
        user_id: userId,
        conversion_status: 'approved',
        offer_name: 'Shop',
        ...extra,
      });
      await seed({
        conversions: [
          purchase(FRIEND_A),
          // A row stored as 'Paid' still counts, once.
          purchase(FRIEND_A, { conversion_status: ' Paid ' }),
          purchase(FRIEND_B, { conversion_status: 'paid' }),
          // Friend C: only rows that are not purchases.
          purchase(FRIEND_C, { conversion_status: 'pending' }),
          purchase(FRIEND_C, { offer_name: 'referral_bonus_conversion' }),
          purchase(FRIEND_C, { quest_synthetic_reward: true }),
          // An approved purchase of someone not on the list.
          purchase(STRANGER),
        ],
      });
      const ids = await port().approvedPurchaserIds([
        FRIEND_A,
        FRIEND_B,
        FRIEND_C,
        FRIEND_D,
      ]);
      expect(byText(ids)).toEqual(byText([FRIEND_A, FRIEND_B]));
      ids.forEach((value) => expect(value).toBeInstanceOf(Types.ObjectId));
    });

    it('approvedPurchaserIds answers an empty list for an empty friend list', async () => {
      const { port, seed } = harness();
      await seed({
        conversions: [
          {
            _id: new Types.ObjectId(),
            user_id: FRIEND_A,
            conversion_status: 'approved',
            offer_name: 'Shop',
          },
        ],
      });
      await expect(port().approvedPurchaserIds([])).resolves.toEqual([]);
    });

    it("referralPayouts answers the inviter's payout rows for the listed friends, with the five summary fields", async () => {
      const { port, seed } = harness();
      const payout = (
        referrer: Types.ObjectId,
        referee: Types.ObjectId,
        extra: Row = {},
      ): Row => ({
        _id: new Types.ObjectId(),
        referrer_id: referrer,
        referee_id: referee,
        source_conversion_id: 1,
        source_payout_key: 'source',
        source_amount: 100,
        percent: 10,
        bonus_amount: 10,
        idempotency_key: `bonus:${referrer.toHexString()}:${referee.toHexString()}`,
        createdAt: at('2026-10-21T03:00:00.000Z'),
        updatedAt: at('2026-10-21T03:00:00.000Z'),
        ...extra,
      });
      const paidB = payout(MEMBER, FRIEND_B, { bonus_amount: 12.5 });
      const voidedB = payout(MEMBER, FRIEND_B, {
        idempotency_key: 'bonus:voided',
        voided_at: at('2026-10-25T03:00:00.000Z'),
      });
      await seed({
        referralpayouts: [
          paidB,
          voidedB,
          // Another inviter's payout, and a friend not on the list.
          payout(OTHER, FRIEND_B),
          payout(MEMBER, STRANGER),
        ],
      });
      const rows = await port().referralPayouts(MEMBER, [FRIEND_B, FRIEND_D]);
      expectPlainRow(rows);
      const summary = (row: Row) => ({
        _id: row._id,
        referee_id: row.referee_id,
        bonus_amount: row.bonus_amount,
        idempotency_key: row.idempotency_key,
        ...(row.voided_at === undefined ? {} : { voided_at: row.voided_at }),
        createdAt: row.createdAt,
      });
      expect(byId(rows)).toStrictEqual(
        byId([summary(paidB), summary(voidedB)]),
      );
    });

    it('referralPayouts answers an empty list for an empty friend list', async () => {
      const { port, seed } = harness();
      await seed({
        referralpayouts: [
          {
            _id: new Types.ObjectId(),
            referrer_id: MEMBER,
            referee_id: FRIEND_B,
            bonus_amount: 10,
            idempotency_key: 'bonus:b',
          },
        ],
      });
      await expect(port().referralPayouts(MEMBER, [])).resolves.toEqual([]);
    });

    it("latestReferralBonusCurrency answers the currency of the inviter's latest referral bonus conversion", async () => {
      const { port, seed } = harness();
      const latest = id(0x11e2);
      const bonus = (_id: Types.ObjectId, extra: Row): Row => ({
        _id,
        user_id: MEMBER,
        offer_name: 'referral_bonus_conversion',
        conversion_status: 'approved',
        ...extra,
      });
      await seed({
        conversions: [
          bonus(id(0x11e1), {
            currency: 'THB',
            datetime_conversion: at('2026-10-01T00:00:00.000Z'),
          }),
          bonus(latest, {
            currency: 'VND',
            datetime_conversion: at('2026-10-20T00:00:00.000Z'),
          }),
          bonus(id(0x11e3), {
            currency: 'IDR',
            datetime_conversion: at('2026-10-10T00:00:00.000Z'),
          }),
          // Newer, but another offer, and another member's bonus.
          bonus(id(0x11e4), {
            offer_name: 'Shop',
            currency: 'USD',
            datetime_conversion: at('2026-10-30T00:00:00.000Z'),
          }),
          bonus(id(0x11e5), {
            user_id: OTHER,
            currency: 'SGD',
            datetime_conversion: at('2026-10-31T00:00:00.000Z'),
          }),
        ],
      });
      const found = await port().latestReferralBonusCurrency(MEMBER);
      expectPlainRow(found);
      expect(found).toStrictEqual({ _id: latest, currency: 'VND' });
    });

    it('latestReferralBonusCurrency answers null when the inviter has no referral bonus', async () => {
      const { port, seed } = harness();
      await seed({
        conversions: [
          {
            _id: new Types.ObjectId(),
            user_id: MEMBER,
            offer_name: 'Shop',
            currency: 'THB',
          },
        ],
      });
      await expect(
        port().latestReferralBonusCurrency(MEMBER),
      ).resolves.toBeNull();
    });

    it('referralBonusRows answers the conversions holding one of the keys, with the key and the four state fields', async () => {
      const { port, seed } = harness();
      const settled = {
        _id: id(0x11f1),
        user_id: MEMBER,
        offer_name: 'referral_bonus_conversion',
        currency: 'THB',
        referral_bonus_payout_key: 'bonus:b',
        conversion_status: 'approved',
        referral_bonus_settled_at: at('2026-10-22T00:00:00.000Z'),
      };
      const reversed = {
        _id: id(0x11f2),
        user_id: MEMBER,
        offer_name: 'referral_bonus_conversion',
        referral_bonus_payout_key: 'bonus:c',
        conversion_status: 'rejected',
        referral_bonus_reversal_open_at: at('2026-10-23T00:00:00.000Z'),
        referral_bonus_reversal_final_at: at('2026-10-24T00:00:00.000Z'),
      };
      await seed({
        conversions: [
          settled,
          reversed,
          // A key that was not asked for, and a row with no key.
          { ...settled, _id: id(0x11f3), referral_bonus_payout_key: 'bonus:x' },
          { _id: id(0x11f4), user_id: MEMBER, conversion_status: 'approved' },
        ],
      });
      const rows = await port().referralBonusRows(['bonus:b', 'bonus:c']);
      expectPlainRow(rows);
      expect(byId(rows)).toStrictEqual([
        {
          _id: settled._id,
          referral_bonus_payout_key: 'bonus:b',
          conversion_status: 'approved',
          referral_bonus_settled_at: settled.referral_bonus_settled_at,
        },
        {
          _id: reversed._id,
          referral_bonus_payout_key: 'bonus:c',
          conversion_status: 'rejected',
          referral_bonus_reversal_open_at:
            reversed.referral_bonus_reversal_open_at,
          referral_bonus_reversal_final_at:
            reversed.referral_bonus_reversal_final_at,
        },
      ]);
    });

    it('publishedQuests answers every quest not stored as a draft, a missing status included, as stored', async () => {
      const { port, seed } = harness();
      const window = {
        start_date: at('2026-09-30T17:00:00.000Z'),
        end_date: at('2026-10-31T16:59:59.000Z'),
      };
      const published = {
        _id: id(0x11d1),
        title: 'October',
        publication_status: 'published',
        ...window,
      };
      const legacy = { _id: id(0x11d3), title: 'Legacy', ...window };
      await seed({
        quests: [
          published,
          { ...published, _id: id(0x11d2), publication_status: 'draft' },
          legacy,
        ],
      });
      const quests = await port().publishedQuests();
      expectPlainRow(quests);
      expect(byId(quests)).toStrictEqual([published, legacy]);
    });

    it("pointsInWindow sums the member's add rows by their conversion's date, or by their own date when no conversion matches", async () => {
      const { port, seed } = harness();
      const start = at('2026-10-01T00:00:00.000Z');
      const end = at('2026-10-31T00:00:00.000Z');
      const outside = at('2026-12-01T00:00:00.000Z');
      const conversion = (conversionId: number, datetime: Date): Row => ({
        _id: new Types.ObjectId(),
        conversion_id: conversionId,
        datetime_conversion: datetime,
      });
      const byConversion = ledger(MEMBER, 'add', 100, {
        conversion_id: 9001,
        createdAt: outside,
      });
      const onTheFirstInstant = ledger(MEMBER, 'add', 9, {
        conversion_id: 9005,
        action: 'purchase_balance_only',
        createdAt: outside,
      });
      const byOwnDateAtTheEnd = ledger(MEMBER, 'add', 5, {
        action: 'rewarded_ad',
        createdAt: end,
      });
      const unmatchedConversion = ledger(MEMBER, 'add', 3, {
        conversion_id: 9003,
        createdAt: at('2026-10-15T00:00:00.000Z'),
      });
      const onTheLastInstant = ledger(MEMBER, 'add', 19, {
        conversion_id: 9007,
        createdAt: outside,
      });
      const byOwnDateAtTheStart = ledger(MEMBER, 'add', 29, {
        action: 'rewarded_ad',
        createdAt: start,
      });
      const distinctLookup =
        harness().capabilities?.distinctLookupCollection ?? true;
      await seed({
        ...(distinctLookup
          ? {
              conversion: [
                conversion(9001, at('2026-10-05T00:00:00.000Z')),
                conversion(9002, at('2026-09-01T00:00:00.000Z')),
                conversion(9005, start),
                conversion(9006, new Date(start.getTime() - 1)),
                conversion(9007, end),
                conversion(9008, new Date(end.getTime() + 1)),
              ],
              // Only `conversion` is joined: a row here leaves 9004 unmatched.
              conversions: [conversion(9004, at('2026-10-05T00:00:00.000Z'))],
            }
          : {
              // Single `conversions` table in SQL: 9004 omitted so its point row stays unmatched.
              conversions: [
                conversion(9001, at('2026-10-05T00:00:00.000Z')),
                conversion(9002, at('2026-09-01T00:00:00.000Z')),
                conversion(9005, start),
                conversion(9006, new Date(start.getTime() - 1)),
                conversion(9007, end),
                conversion(9008, new Date(end.getTime() + 1)),
              ],
            }),
        points: [
          byConversion,
          onTheFirstInstant,
          byOwnDateAtTheEnd,
          unmatchedConversion,
          onTheLastInstant,
          byOwnDateAtTheStart,
          // Its conversion is 1 ms after the window.
          ledger(MEMBER, 'add', 23, {
            conversion_id: 9008,
            createdAt: outside,
          }),
          // Its conversion is outside, though its own date is inside.
          ledger(MEMBER, 'add', 7, {
            conversion_id: 9002,
            createdAt: at('2026-10-10T00:00:00.000Z'),
          }),
          // Its conversion is 1 ms before the window.
          ledger(MEMBER, 'add', 13, {
            conversion_id: 9006,
            createdAt: outside,
          }),
          // Its own date is 1 ms after the window, and no conversion matches.
          ledger(MEMBER, 'add', 17, {
            createdAt: new Date(end.getTime() + 1),
          }),
          // Joined only through `conversions`, so its own date counts: outside.
          ledger(MEMBER, 'add', 11, {
            conversion_id: 9004,
            createdAt: outside,
          }),
          // A remove, and another member's add, inside the window.
          ledger(MEMBER, 'remove', 50, { conversion_id: 9001 }),
          ledger(OTHER, 'add', 999, { conversion_id: 9001 }),
        ],
      });
      const sum = await port().pointsInWindow(MEMBER, start, end);
      expectPlainRow(sum);
      const listed = (row: Row) => ({
        point: row.point,
        ...(row.conversion_id === undefined
          ? {}
          : { conversion_id: row.conversion_id }),
        action: row.action,
        createdAt: row.createdAt,
      });
      expect({
        totalPoints: sum?.totalPoints,
        list_of_point: byPoint(sum?.list_of_point ?? []),
        keys: Object.keys(sum ?? {}).sort(),
      }).toStrictEqual({
        totalPoints: 165,
        list_of_point: [
          listed(unmatchedConversion),
          listed(byOwnDateAtTheEnd),
          listed(onTheFirstInstant),
          listed(onTheLastInstant),
          listed(byOwnDateAtTheStart),
          listed(byConversion),
        ],
        keys: ['list_of_point', 'totalPoints'],
      });
    });

    it('pointsInWindow answers null when no row falls in the window', async () => {
      const { port, seed } = harness();
      await seed({
        points: [
          ledger(MEMBER, 'add', 5, {
            createdAt: at('2026-09-01T00:00:00.000Z'),
          }),
          ledger(OTHER, 'add', 5, {
            createdAt: at('2026-10-05T00:00:00.000Z'),
          }),
        ],
      });
      await expect(
        port().pointsInWindow(
          MEMBER,
          at('2026-10-01T00:00:00.000Z'),
          at('2026-10-31T00:00:00.000Z'),
        ),
      ).resolves.toBeNull();
    });

    describe('a refused read is propagated, never answered empty', () => {
      const refusals: Array<[string, (port: PointLedgerReadPort) => unknown]> =
        [
          ['findMember', (port) => port.findMember(MEMBER)],
          ['pointTotal', (port) => port.pointTotal(MEMBER, 'add')],
          [
            'netLedgerRowsForAction',
            (port) => port.netLedgerRowsForAction(MEMBER, 'rewarded_ad'),
          ],
          [
            'hasOtherPurchaseCredit',
            (port) => port.hasOtherPurchaseCredit(MEMBER, 9001, 'payout:own'),
          ],
          ['referralCreditRows', (port) => port.referralCreditRows(MEMBER)],
          [
            'invitedFriends',
            (port) => port.invitedFriends(MEMBER.toHexString()),
          ],
          [
            'approvedPurchaserIds',
            (port) => port.approvedPurchaserIds([FRIEND_A]),
          ],
          [
            'referralPayouts',
            (port) => port.referralPayouts(MEMBER, [FRIEND_A]),
          ],
          [
            'latestReferralBonusCurrency',
            (port) => port.latestReferralBonusCurrency(MEMBER),
          ],
          ['referralBonusRows', (port) => port.referralBonusRows(['bonus:b'])],
          ['publishedQuests', (port) => port.publishedQuests()],
          [
            'pointsInWindow',
            (port) =>
              port.pointsInWindow(
                MEMBER,
                at('2026-10-01T00:00:00.000Z'),
                at('2026-10-31T00:00:00.000Z'),
              ),
          ],
        ];
      it.each(refusals)('%s propagates a refused read', async (_name, call) => {
        const expected = harness().refusal?.() ?? { code: 2 };
        await expect(call(harness().brokenPort())).rejects.toMatchObject(
          expected,
        );
      });
    });
  });
}
