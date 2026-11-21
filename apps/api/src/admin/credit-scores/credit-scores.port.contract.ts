import { Types } from 'mongoose';
import { expectExactPortRow } from 'src/test-support/mongo-port-contract';
import type {
  CreditScoreListQuery,
  CreditScoresPort,
  CreditTierCount,
} from './credit-scores.port';

/**
 * The contract every `CreditScoresPort` adapter keeps (#6402 Part 23a). The
 * in-memory collections run it in CI (`credit-scores.port.contract.fake.spec.ts`);
 * a real replica set runs it with `npm run test:mongo`
 * (`credit-scores.port.contract.mongo.spec.ts`), which also pins the
 * collection names. Data is synthetic.
 *
 * Every filter clause has a decoy that differs from a wanted row in that
 * clause alone. At each of the four reads that take the list's query, every
 * `$in` value and `$or` branch it can send has a row that matches through it
 * alone, a search of spaces alone keeps the members with an email or a
 * username, and each score bound, alone or with the other, keeps the score on
 * it. At each of those reads the market scope is read both for a set that
 * holds the home market after another code and for a set without it (a null
 * or missing market stays out), and an empty set reads nothing. A decoy also
 * stands just outside each condition, so a widened one admits it: a market the
 * set does not hold, a member found through the email alone or the username
 * alone who fails another filter, a lookalike of a search with a dot and a
 * plus, a tier in another case, and a score one past a bound or past a bound
 * with a fraction. Every read pins the exact keys of its rows (no store id
 * crosses), every sort and window is pinned, and every method rejects on a
 * store that is down.
 */
export interface CreditScoresContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): CreditScoresPort;
  /** Empties every store. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port. */
  store(kind: StoreKind, ...rows: Row[]): Promise<void>;
  /** A port whose database fails every read. */
  brokenPort(): CreditScoresPort;
}

/** Members (users), the scoring config, the audit trail and conversions. */
export type StoreKind = 'members' | 'configs' | 'scoreChanges' | 'conversions';

type Row = Record<string, unknown>;

const at = (iso: string) => new Date(iso);
const SEEDED_AT = at('2026-11-01T05:00:00.000Z');

/** A 24-hex id: a store's own prefix, then the row number. */
const hexOf = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
const memberId = (n: number) => new Types.ObjectId(hexOf('c5a1', n));
const changeId = (n: number) => new Types.ObjectId(hexOf('c5a2', n));
const conversionId = (n: number) => new Types.ObjectId(hexOf('c5a3', n));
const configId = (n: number) => new Types.ObjectId(hexOf('c5a4', n));
/** Member `n`'s id as the port takes and gives it. */
const idOf = (n: number) => memberId(n).toHexString();

/** The list's query: every market, no filter. */
const query = (
  overrides: Partial<CreditScoreListQuery> = {},
): CreditScoreListQuery => ({ countrySet: 'all', ...overrides });

/**
 * Member `n`: a score of `100 + n`, so a higher `n` lists first, and fields
 * no read may hand on (`mobile`, `id_firebase`, `email_verified`).
 */
function member(n: number, fields: Row = {}): Row {
  return {
    _id: memberId(n),
    email: `member${n}@example.invalid`,
    username: `member${n}`,
    credit_score: 100 + n,
    credit_tier: 'Bronze',
    market: 'TH',
    mobile: `synthetic-mobile-${n}`,
    id_firebase: `synthetic-firebase-${n}`,
    email_verified: true,
    referred_by: null,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    __v: 0,
    ...fields,
  };
}

/**
 * Member `n` with only `fields` beside its id and its sign-in id (the users
 * collection holds one unique `id_firebase` per member).
 */
function bare(n: number, fields: Row = {}): Row {
  return {
    _id: memberId(n),
    id_firebase: `synthetic-firebase-${n}`,
    ...fields,
  };
}

/** The list row member `n` gives, from what `member(n, fields)` stored. */
function listRowOf(stored: Row): Row {
  const row: Row = { _id: String(stored._id) };
  for (const key of [
    'email',
    'username',
    'credit_score',
    'credit_tier',
    'createdAt',
  ]) {
    if (key in stored) row[key] = stored[key];
  }
  return row;
}

/** Audit row `n` of member `memberN`, stored at `createdAt`. */
function change(n: number, memberN: number, createdAt: Date, fields: Row = {}) {
  return {
    _id: changeId(n),
    user_id: memberId(memberN),
    previous_score: n,
    new_score: n * 10,
    previous_tier: `previous-${n}`,
    new_tier: `new-${n}`,
    change_type: 'calculated',
    reason: 'auto_recompute_on_read',
    admin_id: null,
    admin_label: null,
    admin_role: null,
    score_breakdown: { final_score: n * 10 },
    createdAt,
    updatedAt: createdAt,
    __v: 0,
    ...fields,
  };
}

/** Conversion `n` of member `memberN`, with its sale amount and a payout. */
function conversion(
  n: number,
  memberN: number,
  saleAmount: unknown,
  fields: Row = {},
) {
  return {
    _id: conversionId(n),
    user_id: memberId(memberN),
    sale_amount: saleAmount,
    payout: 1,
    status: `status-${n}`,
    createdAt: SEEDED_AT,
    ...fields,
  };
}

const ids = (rows: ReadonlyArray<{ _id: unknown }>) =>
  rows.map((row) => row._id);
const idsOf = (...members: number[]) => members.map(idOf);
const byTier = (counts: CreditTierCount[]) =>
  [...counts].sort((a, b) =>
    String(a.tier ?? '') < String(b.tier ?? '') ? -1 : 1,
  );

export function describeCreditScoresPortContract(
  name: string,
  makeHarness: () => CreditScoresContractHarness,
): void {
  describe(`CreditScoresPort contract: ${name}`, () => {
    const harness = makeHarness();
    const port = () => harness.port();
    const store = (kind: StoreKind, ...rows: Row[]) =>
      harness.store(kind, ...rows);

    beforeEach(async () => {
      await harness.reset();
    });

    describe('listMembers', () => {
      it('reads every member, the highest score first, each row with its id as text and only the list fields', async () => {
        const rows = [member(1), member(3), member(2)];
        await store('members', ...rows);

        const listed = await port().listMembers(query(), {
          skip: 0,
          limit: 10,
        });

        expect(listed).toStrictEqual([
          listRowOf(rows[1]),
          listRowOf(rows[2]),
          listRowOf(rows[0]),
        ]);
        for (const row of listed) {
          expectExactPortRow(row, [
            '_id',
            'email',
            'username',
            'credit_score',
            'credit_tier',
            'createdAt',
          ]);
        }
      });

      it('leaves out a field the member lacks and keeps one stored as null', async () => {
        await store(
          'members',
          bare(1, { credit_score: 5 }),
          bare(2, {
            email: null,
            username: null,
            credit_score: null,
            credit_tier: null,
            createdAt: null,
          }),
        );

        const listed = await port().listMembers(query(), {
          skip: 0,
          limit: 10,
        });

        expect(listed).toStrictEqual([
          { _id: idOf(1), credit_score: 5 },
          {
            _id: idOf(2),
            email: null,
            username: null,
            credit_score: null,
            credit_tier: null,
            createdAt: null,
          },
        ]);
      });

      it('skips the first `skip` rows and reads at most `limit`', async () => {
        await store('members', ...[1, 2, 3, 4, 5].map((n) => member(n)));

        const listed = await port().listMembers(query(), { skip: 1, limit: 2 });

        expect(ids(listed)).toEqual(idsOf(4, 3));
      });

      it('finds a search in the email alone, in the username alone, case ignored, its outer spaces trimmed', async () => {
        await store(
          'members',
          member(1, { email: 'Ann.Lee@example.invalid', username: 'first' }),
          member(2, {
            email: 'second@example.invalid',
            username: 'ANN.LEE-fan',
          }),
          member(3, { email: 'third@example.invalid', username: 'third' }),
        );

        const listed = await port().listMembers(
          query({ search: '  ann.lee ' }),
          {
            skip: 0,
            limit: 10,
          },
        );

        expect(ids(listed)).toEqual(idsOf(2, 1));
      });

      it('reads every character of a search as itself: a dot and a plus do not match a lookalike in the email or the username', async () => {
        await store(
          'members',
          member(1, { email: 'a.b+c@example.invalid' }),
          member(2, { email: 'aXbbc@example.invalid' }),
          member(3, { username: 'aXbbc' }),
        );

        const listed = await port().listMembers(query({ search: 'a.b+c' }), {
          skip: 0,
          limit: 10,
        });

        expect(ids(listed)).toEqual(idsOf(1));
      });

      it('keeps every member with an email or a username for a search of spaces alone', async () => {
        await store(
          'members',
          member(1, { username: null }),
          member(2, { email: null }),
          member(3, { email: null, username: null }),
        );

        const listed = await port().listMembers(query({ search: '   ' }), {
          skip: 0,
          limit: 10,
        });

        expect(ids(listed)).toEqual(idsOf(2, 1));
      });

      it('matches a tier exactly, case and all, after trimming it', async () => {
        await store(
          'members',
          member(1, { credit_tier: 'Gold' }),
          member(2, { credit_tier: 'gold' }),
          member(3, { credit_tier: 'Silver' }),
        );

        const listed = await port().listMembers(query({ tier: ' Gold ' }), {
          skip: 0,
          limit: 10,
        });

        expect(ids(listed)).toEqual(idsOf(1));
      });

      it('reads tier none as a stored none, a null tier and a missing tier, each on its own', async () => {
        const noTier = member(3);
        delete noTier.credit_tier;
        await store(
          'members',
          member(1, { credit_tier: 'none' }),
          member(2, { credit_tier: null }),
          noTier,
          member(4, { credit_tier: 'Bronze' }),
          member(5, { credit_tier: 'None' }),
        );

        const listed = await port().listMembers(query({ tier: 'none' }), {
          skip: 0,
          limit: 10,
        });

        expect(ids(listed)).toEqual(idsOf(3, 2, 1));
      });

      it('keeps a minimum score and a maximum score themselves, and drops the scores just outside', async () => {
        await store('members', ...[1, 2, 3, 4, 5].map((n) => member(n)));

        const both = await port().listMembers(
          query({ minScore: 102, maxScore: 104 }),
          { skip: 0, limit: 10 },
        );
        const fromMin = await port().listMembers(query({ minScore: 104 }), {
          skip: 0,
          limit: 10,
        });
        const toMax = await port().listMembers(query({ maxScore: 102 }), {
          skip: 0,
          limit: 10,
        });

        expect(ids(both)).toEqual(idsOf(4, 3, 2));
        expect(ids(fromMin)).toEqual(idsOf(5, 4));
        expect(ids(toMax)).toEqual(idsOf(2, 1));
      });

      it('reads a score bound with a fraction as a number, alone or with the other', async () => {
        await store('members', member(1), member(2), member(3));

        const toMax = await port().listMembers(query({ maxScore: 101.5 }), {
          skip: 0,
          limit: 10,
        });
        const fromMin = await port().listMembers(query({ minScore: 102.5 }), {
          skip: 0,
          limit: 10,
        });
        const both = await port().listMembers(
          query({ minScore: 101.5, maxScore: 102.5 }),
          { skip: 0, limit: 10 },
        );

        expect(ids(toMax)).toEqual(idsOf(1));
        expect(ids(fromMin)).toEqual(idsOf(3));
        expect(ids(both)).toEqual(idsOf(2));
      });

      it('reads the markets of a set that holds the home market after another one, and members with no market', async () => {
        const noMarket = member(4);
        delete noMarket.market;
        await store(
          'members',
          member(1, { market: 'TH' }),
          member(2, { market: 'VN' }),
          member(3, { market: null }),
          noMarket,
          member(5, { market: 'SG' }),
        );

        const mixed = await port().listMembers(
          query({ countrySet: ['VN', 'TH'] }),
          { skip: 0, limit: 10 },
        );
        const home = await port().listMembers(query({ countrySet: ['TH'] }), {
          skip: 0,
          limit: 10,
        });
        const away = await port().listMembers(query({ countrySet: ['SG'] }), {
          skip: 0,
          limit: 10,
        });
        const none = await port().listMembers(query({ countrySet: [] }), {
          skip: 0,
          limit: 10,
        });
        const every = await port().listMembers(query({ countrySet: 'all' }), {
          skip: 0,
          limit: 10,
        });

        expect(ids(mixed)).toEqual(idsOf(4, 3, 2, 1));
        expect(ids(home)).toEqual(idsOf(4, 3, 1));
        expect(ids(away)).toEqual(idsOf(5));
        expect(none).toEqual([]);
        expect(ids(every)).toEqual(idsOf(5, 4, 3, 2, 1));
      });

      it('keeps only the member that passes every filter: each decoy fails one filter alone', async () => {
        const wanted = {
          email: 'ann@example.invalid',
          credit_tier: 'Gold',
          market: 'VN',
        };
        await store(
          'members',
          member(50, wanted),
          member(51, { ...wanted, email: 'bob@example.invalid' }),
          member(52, { ...wanted, credit_tier: 'Silver' }),
          member(53, { ...wanted, credit_score: 149 }),
          member(54, { ...wanted, credit_score: 161 }),
          member(55, { ...wanted, market: 'SG' }),
          member(56, {
            ...wanted,
            email: 'six@example.invalid',
            username: 'ann@six',
            market: 'SG',
          }),
          member(57, {
            ...wanted,
            email: 'seven@example.invalid',
            username: 'ann@seven',
            credit_tier: 'Silver',
          }),
          member(58, {
            ...wanted,
            email: 'eight@example.invalid',
            username: 'ann@eight',
            credit_score: 161,
          }),
        );

        const listed = await port().listMembers(
          query({
            search: 'ann@',
            tier: 'Gold',
            minScore: 150,
            maxScore: 160,
            countrySet: ['VN', 'TH'],
          }),
          { skip: 0, limit: 10 },
        );

        expect(ids(listed)).toEqual(idsOf(50));
      });
    });

    describe('countMembers', () => {
      it('counts the members that pass every filter, whatever the window: each decoy fails one filter alone', async () => {
        const wanted = {
          email: 'ann@example.invalid',
          credit_tier: 'Gold',
          market: 'VN',
        };
        await store(
          'members',
          member(50, wanted),
          member(56, {
            ...wanted,
            username: 'ann-two',
            email: 'two@example.invalid',
            credit_score: 160,
          }),
          member(51, { ...wanted, email: 'bob@example.invalid' }),
          member(52, { ...wanted, credit_tier: 'Silver' }),
          member(53, { ...wanted, credit_score: 149 }),
          member(54, { ...wanted, credit_score: 161 }),
          member(55, { ...wanted, market: 'SG' }),
          member(57, {
            ...wanted,
            username: 'ann-seven',
            email: 'seven@example.invalid',
            market: 'SG',
          }),
          member(58, {
            ...wanted,
            username: 'ann-eight',
            email: 'eight@example.invalid',
            credit_tier: 'Silver',
          }),
          member(59, {
            ...wanted,
            username: 'ann-nine',
            email: 'nine@example.invalid',
            credit_score: 161,
          }),
          member(60, { ...wanted, credit_tier: 'gold' }),
        );

        const counted = await port().countMembers(
          query({
            search: 'ann',
            tier: 'Gold',
            minScore: 150,
            maxScore: 160,
            countrySet: ['VN', 'TH'],
          }),
        );

        expect(counted).toBe(2);
      });

      it('counts tier none as a stored none, a null and a missing tier, a null or missing market for a set with the home market only, and nothing for an empty set', async () => {
        const noTier = member(3, { market: null });
        delete noTier.credit_tier;
        const noMarket = member(6, { credit_tier: 'none' });
        delete noMarket.market;
        await store(
          'members',
          member(1, { credit_tier: 'none' }),
          member(2, { credit_tier: null }),
          noTier,
          member(4, { credit_tier: 'Gold' }),
          member(5, { credit_tier: 'none', market: 'SG' }),
          noMarket,
          member(7, { credit_tier: 'None' }),
          member(8, { credit_tier: 'none', market: 'VN' }),
        );

        expect(
          await port().countMembers(
            query({ tier: 'none', countrySet: ['TH'] }),
          ),
        ).toBe(4);
        expect(
          await port().countMembers(
            query({ tier: 'none', countrySet: ['SG'] }),
          ),
        ).toBe(1);
        expect(
          await port().countMembers(query({ tier: 'none', countrySet: [] })),
        ).toBe(0);
      });

      it('counts 0 when no member matches', async () => {
        await store('members', member(1));

        expect(await port().countMembers(query({ search: 'nobody' }))).toBe(0);
      });

      it('counts a minimum score alone and a maximum score alone, each itself kept, and drops the scores just outside', async () => {
        await store('members', ...[1, 2, 3, 4, 5].map((n) => member(n)));

        expect(await port().countMembers(query({ minScore: 104 }))).toBe(2);
        expect(await port().countMembers(query({ maxScore: 102 }))).toBe(2);
      });

      it('counts every member with an email or a username for a search of spaces alone', async () => {
        await store(
          'members',
          member(1, { username: null }),
          member(2, { email: null }),
          member(3, { email: null, username: null }),
        );

        expect(await port().countMembers(query({ search: '   ' }))).toBe(2);
      });

      it('counts a search as itself in the email and the username: a dot and a plus do not match a lookalike', async () => {
        await store(
          'members',
          member(1, { email: 'a.b+one@example.invalid' }),
          member(2, { email: 'aXbbtwo@example.invalid' }),
          member(3, { username: 'A.B+three' }),
          member(4, { username: 'axbfour' }),
        );

        expect(await port().countMembers(query({ search: 'a.b+' }))).toBe(2);
      });

      it('counts a score bound with a fraction as a number, alone or with the other', async () => {
        await store('members', member(1), member(2), member(3));

        expect(await port().countMembers(query({ maxScore: 101.5 }))).toBe(1);
        expect(await port().countMembers(query({ minScore: 102.5 }))).toBe(1);
        expect(
          await port().countMembers(
            query({ minScore: 101.5, maxScore: 102.5 }),
          ),
        ).toBe(1);
      });
    });

    describe('countMembersPerTier', () => {
      it('counts the members of each stored tier, case kept, a missing and a null tier under null, a stored none on its own', async () => {
        const noTier = member(6);
        delete noTier.credit_tier;
        await store(
          'members',
          member(1, { credit_tier: 'Gold' }),
          member(2, { credit_tier: 'Gold' }),
          member(3, { credit_tier: 'gold' }),
          member(4, { credit_tier: 'none' }),
          member(5, { credit_tier: null }),
          noTier,
        );

        const counts = await port().countMembersPerTier(query());

        expect(byTier(counts)).toStrictEqual([
          { tier: null, count: 2 },
          { tier: 'Gold', count: 2 },
          { tier: 'gold', count: 1 },
          { tier: 'none', count: 1 },
        ]);
        for (const count of counts)
          expectExactPortRow(count, ['tier', 'count']);
      });

      it('counts only the members that pass the search, the scores and the market: each decoy fails one alone', async () => {
        const wanted = { username: 'ann', credit_tier: 'Gold', market: 'VN' };
        const noMarketTier = member(60, { ...wanted, credit_tier: 'Copper' });
        delete noMarketTier.market;
        await store(
          'members',
          member(50, wanted),
          member(56, {
            ...wanted,
            credit_tier: 'Silver',
            username: 'second',
            email: 'ANN@example.invalid',
          }),
          member(58, { ...wanted, credit_tier: 'Platinum', market: 'TH' }),
          member(59, { ...wanted, credit_tier: 'Bronze', market: null }),
          noMarketTier,
          member(51, { ...wanted, username: 'bob' }),
          member(53, { ...wanted, credit_score: 149 }),
          member(54, { ...wanted, credit_score: 161 }),
          member(55, { ...wanted, market: 'SG' }),
          member(52, {
            ...wanted,
            username: 'fifty-two',
            email: 'ann.52@example.invalid',
            market: 'SG',
          }),
          member(57, {
            ...wanted,
            username: 'fifty-seven',
            email: 'ann.57@example.invalid',
            credit_score: 161,
          }),
        );

        const counts = await port().countMembersPerTier({
          search: 'ann',
          minScore: 150,
          maxScore: 160,
          countrySet: ['VN', 'TH'],
        });

        expect(byTier(counts)).toStrictEqual([
          { tier: 'Bronze', count: 1 },
          { tier: 'Copper', count: 1 },
          { tier: 'Gold', count: 1 },
          { tier: 'Platinum', count: 1 },
          { tier: 'Silver', count: 1 },
        ]);
        expect(
          byTier(
            await port().countMembersPerTier({
              search: 'ann',
              minScore: 150,
              maxScore: 160,
              countrySet: ['VN'],
            }),
          ),
        ).toStrictEqual([
          { tier: 'Gold', count: 1 },
          { tier: 'Silver', count: 1 },
        ]);
        expect(
          await port().countMembersPerTier({
            search: 'ann',
            minScore: 150,
            maxScore: 160,
            countrySet: ['SG'],
          }),
        ).toStrictEqual([{ tier: 'Gold', count: 2 }]);
        expect(
          await port().countMembersPerTier({
            search: 'ann',
            minScore: 150,
            maxScore: 160,
            countrySet: [],
          }),
        ).toEqual([]);
      });

      it('answers no entry when no member matches', async () => {
        await store('members', member(1));

        expect(
          await port().countMembersPerTier({
            countrySet: 'all',
            search: 'nobody',
          }),
        ).toEqual([]);
      });

      it('counts a minimum score alone and a maximum score alone, each itself kept, and drops the scores just outside', async () => {
        await store('members', ...[1, 2, 3, 4, 5].map((n) => member(n)));

        expect(
          await port().countMembersPerTier(query({ minScore: 104 })),
        ).toStrictEqual([{ tier: 'Bronze', count: 2 }]);
        expect(
          await port().countMembersPerTier(query({ maxScore: 102 })),
        ).toStrictEqual([{ tier: 'Bronze', count: 2 }]);
      });

      it('counts every member with an email or a username for a search of spaces alone', async () => {
        await store(
          'members',
          member(1, { username: null, credit_tier: 'Gold' }),
          member(2, { email: null, credit_tier: 'Silver' }),
          member(3, { email: null, username: null }),
        );

        const counts = await port().countMembersPerTier(
          query({ search: '   ' }),
        );

        expect(byTier(counts)).toStrictEqual([
          { tier: 'Gold', count: 1 },
          { tier: 'Silver', count: 1 },
        ]);
      });

      it('counts a search as itself in the email and the username: a dot and a plus do not match a lookalike', async () => {
        await store(
          'members',
          member(1, { email: 'a.b+one@example.invalid' }),
          member(2, { email: 'aXbbtwo@example.invalid' }),
          member(3, { username: 'A.B+three' }),
          member(4, { username: 'axbfour' }),
        );

        expect(
          await port().countMembersPerTier(query({ search: 'a.b+' })),
        ).toStrictEqual([{ tier: 'Bronze', count: 2 }]);
      });

      it('counts a score bound with a fraction as a number, alone or with the other', async () => {
        await store('members', member(1), member(2), member(3));

        expect(
          await port().countMembersPerTier(query({ maxScore: 101.5 })),
        ).toStrictEqual([{ tier: 'Bronze', count: 1 }]);
        expect(
          await port().countMembersPerTier(query({ minScore: 102.5 })),
        ).toStrictEqual([{ tier: 'Bronze', count: 1 }]);
        expect(
          await port().countMembersPerTier(
            query({ minScore: 101.5, maxScore: 102.5 }),
          ),
        ).toStrictEqual([{ tier: 'Bronze', count: 1 }]);
      });
    });

    describe('listMatchedMemberIds', () => {
      it('reads the ids of the members that pass every filter, the highest id first: each decoy fails one alone', async () => {
        const wanted = { email: 'ann@example.invalid', market: 'VN' };
        const noMarketMember = member(60, wanted);
        delete noMarketMember.market;
        await store(
          'members',
          member(50, wanted),
          member(57, {
            ...wanted,
            email: 'x@example.invalid',
            username: 'Ann',
          }),
          member(56, { ...wanted, credit_tier: 'Gold' }),
          member(58, { ...wanted, market: 'TH' }),
          member(59, { ...wanted, market: null }),
          noMarketMember,
          member(51, { ...wanted, email: 'bob@example.invalid' }),
          member(53, { ...wanted, credit_score: 149 }),
          member(54, { ...wanted, credit_score: 161 }),
          member(55, { ...wanted, market: 'SG' }),
          member(52, {
            ...wanted,
            email: 'two@example.invalid',
            username: 'ann-two',
            market: 'SG',
          }),
          member(61, {
            ...wanted,
            email: 'one@example.invalid',
            username: 'ann-one',
            credit_score: 161,
          }),
        );

        const matched = await port().listMatchedMemberIds({
          search: 'ann',
          minScore: 150,
          maxScore: 160,
          countrySet: ['VN', 'TH'],
        });

        expect(matched).toEqual(idsOf(60, 59, 58, 57, 56, 50));
        expect(
          await port().listMatchedMemberIds({
            search: 'ann',
            minScore: 150,
            maxScore: 160,
            countrySet: ['VN'],
          }),
        ).toEqual(idsOf(57, 56, 50));
        expect(
          await port().listMatchedMemberIds({
            search: 'ann',
            minScore: 150,
            maxScore: 160,
            countrySet: ['SG'],
          }),
        ).toEqual(idsOf(55, 52));
        expect(
          await port().listMatchedMemberIds({
            search: 'ann',
            minScore: 150,
            maxScore: 160,
            countrySet: [],
          }),
        ).toEqual([]);
      });

      it('reads at most 100 ids and leaves out the oldest member', async () => {
        await store(
          'members',
          ...Array.from({ length: 101 }, (_, i) =>
            member(i + 1, { credit_score: 7 }),
          ),
        );

        const matched = await port().listMatchedMemberIds(query());

        expect(matched).toHaveLength(100);
        expect(matched[0]).toBe(idOf(101));
        expect(matched[99]).toBe(idOf(2));
        expect(matched).not.toContain(idOf(1));
      });

      it('answers no id when no member matches', async () => {
        await store('members', member(1));

        expect(
          await port().listMatchedMemberIds({
            countrySet: 'all',
            search: 'nobody',
          }),
        ).toEqual([]);
      });

      it('reads a minimum score alone and a maximum score alone, each itself kept, and drops the scores just outside', async () => {
        await store('members', ...[1, 2, 3, 4, 5].map((n) => member(n)));

        expect(
          await port().listMatchedMemberIds(query({ minScore: 104 })),
        ).toEqual(idsOf(5, 4));
        expect(
          await port().listMatchedMemberIds(query({ maxScore: 102 })),
        ).toEqual(idsOf(2, 1));
      });

      it('reads every member with an email or a username for a search of spaces alone', async () => {
        await store(
          'members',
          member(1, { username: null }),
          member(2, { email: null }),
          member(3, { email: null, username: null }),
        );

        expect(
          await port().listMatchedMemberIds(query({ search: '   ' })),
        ).toEqual(idsOf(2, 1));
      });

      it('reads a search as itself in the email and the username: a dot and a plus do not match a lookalike', async () => {
        await store(
          'members',
          member(1, { email: 'a.b+one@example.invalid' }),
          member(2, { email: 'aXbbtwo@example.invalid' }),
          member(3, { username: 'A.B+three' }),
          member(4, { username: 'axbfour' }),
        );

        expect(
          await port().listMatchedMemberIds(query({ search: 'a.b+' })),
        ).toEqual(idsOf(3, 1));
      });

      it('reads a score bound with a fraction as a number, alone or with the other', async () => {
        await store('members', member(1), member(2), member(3));

        expect(
          await port().listMatchedMemberIds(query({ maxScore: 101.5 })),
        ).toEqual(idsOf(1));
        expect(
          await port().listMatchedMemberIds(query({ minScore: 102.5 })),
        ).toEqual(idsOf(3));
        expect(
          await port().listMatchedMemberIds(
            query({ minScore: 101.5, maxScore: 102.5 }),
          ),
        ).toEqual(idsOf(2));
      });
    });

    describe('findConfig', () => {
      it('answers null when no config is stored', async () => {
        expect(await port().findConfig()).toBeNull();
      });

      it('reads the stored bands, weights and ceiling as stored, and nothing else', async () => {
        const tiers = [
          {
            name: 'Bronze',
            min_score: 0,
            max_score: 500,
            color: '#101010',
            benefits: ['Synthetic benefit'],
            benefit_keys: ['synthetic_key'],
          },
          { name: 'Gold', min_score: 501, max_score: 900, color: '#202020' },
        ];
        const weights = {
          conversion_count: 0.4,
          total_spend: 0.3,
          referral_count: 0.2,
          account_age_days: 0.1,
        };
        await store('configs', {
          _id: configId(1),
          tiers,
          weights,
          max_score: 900,
          createdAt: SEEDED_AT,
          updatedAt: SEEDED_AT,
          __v: 3,
        });

        const config = await port().findConfig();

        expect(config).toStrictEqual({ tiers, weights, max_score: 900 });
        expectExactPortRow(config, ['tiers', 'weights', 'max_score']);
      });

      it('leaves out a field the stored config lacks', async () => {
        await store('configs', { _id: configId(1), max_score: 500 });

        expect(await port().findConfig()).toStrictEqual({ max_score: 500 });
      });
    });

    describe('findDetailMember', () => {
      it("reads the member's id as text, email, username, score, tier, createdAt and market, and nothing else", async () => {
        await store('members', member(1, { market: 'VN' }), member(2));

        const found = await port().findDetailMember(idOf(1));

        expect(found).toStrictEqual({
          _id: idOf(1),
          email: 'member1@example.invalid',
          username: 'member1',
          credit_score: 101,
          credit_tier: 'Bronze',
          createdAt: SEEDED_AT,
          market: 'VN',
        });
        expectExactPortRow(found, [
          '_id',
          'email',
          'username',
          'credit_score',
          'credit_tier',
          'createdAt',
          'market',
        ]);
      });

      it('leaves out a field the member lacks and keeps one stored as null', async () => {
        await store('members', bare(1, { email: null, market: null }));

        expect(await port().findDetailMember(idOf(1))).toStrictEqual({
          _id: idOf(1),
          email: null,
          market: null,
        });
      });

      it('answers null for a member that is not stored, whoever else is', async () => {
        await store('members', member(2));

        expect(await port().findDetailMember(idOf(1))).toBeNull();
      });
    });

    describe('findAuditMember', () => {
      it("reads the member's market alone", async () => {
        await store(
          'members',
          member(1, { market: 'VN' }),
          member(2, { market: 'SG' }),
        );

        const found = await port().findAuditMember(idOf(1));

        expect(found).toStrictEqual({ market: 'VN' });
        expectExactPortRow(found, ['market']);
      });

      it('answers an empty row for a member with no market, and null for one that is not stored', async () => {
        const noMarket = member(1);
        delete noMarket.market;
        await store('members', noMarket);

        expect(await port().findAuditMember(idOf(1))).toStrictEqual({});
        expect(await port().findAuditMember(idOf(2))).toBeNull();
      });
    });

    describe('listScoreChanges', () => {
      it("reads every row of the member, the newest first, each whole with its ids as text, and no other member's row", async () => {
        const rows = [
          change(1, 1, at('2026-10-01T00:00:00.000Z')),
          change(2, 1, at('2026-10-20T00:00:00.000Z'), {
            change_type: 'manual_override',
            admin_id: 'synthetic-admin',
            score_breakdown: { nested: { by: memberId(9) } },
          }),
          change(3, 2, at('2026-10-25T00:00:00.000Z')),
          change(4, 1, at('2026-10-05T00:00:00.000Z')),
        ];
        await store('scoreChanges', ...rows);

        const listed = await port().listScoreChanges(idOf(1));

        expect(listed).toStrictEqual([
          {
            ...rows[1],
            _id: changeId(2).toHexString(),
            user_id: idOf(1),
            score_breakdown: { nested: { by: idOf(9) } },
          },
          { ...rows[3], _id: changeId(4).toHexString(), user_id: idOf(1) },
          { ...rows[0], _id: changeId(1).toHexString(), user_id: idOf(1) },
        ]);
        for (const row of listed) expectExactPortRow(row, Object.keys(rows[0]));
      });

      it('answers no row for a member with no change', async () => {
        await store('scoreChanges', change(1, 2, SEEDED_AT));

        expect(await port().listScoreChanges(idOf(1))).toEqual([]);
      });
    });

    describe('findHistoryMember', () => {
      it("reads the member's createdAt, score, tier and market, without its id or anything else", async () => {
        await store('members', member(1, { market: 'VN' }), member(2));

        const found = await port().findHistoryMember(idOf(1));

        expect(found).toStrictEqual({
          createdAt: SEEDED_AT,
          credit_score: 101,
          credit_tier: 'Bronze',
          market: 'VN',
        });
        expectExactPortRow(found, [
          'createdAt',
          'credit_score',
          'credit_tier',
          'market',
        ]);
      });

      it('hands on a createdAt stored as text as it is, leaves out what the member lacks, and answers null for no member', async () => {
        await store(
          'members',
          bare(1, {
            createdAt: '2026-03-04T00:00:00.000Z',
            email: 'x@example.invalid',
          }),
        );

        expect(await port().findHistoryMember(idOf(1))).toStrictEqual({
          createdAt: '2026-03-04T00:00:00.000Z',
        });
        expect(await port().findHistoryMember(idOf(2))).toBeNull();
      });
    });

    describe('findScoreChangeBefore and listScoreChangesFrom', () => {
      const START = at('2026-10-31T17:00:00.000Z');
      const beforeStart = (ms: number) => new Date(START.getTime() - ms);

      it("reads the member's newest row strictly before the start: a row at the start and another member's newer row are not it", async () => {
        await store(
          'scoreChanges',
          change(1, 1, at('2026-10-01T00:00:00.000Z')),
          change(2, 1, beforeStart(3_600_000)),
          change(3, 2, beforeStart(1)),
          change(4, 1, START),
        );

        const found = await port().findScoreChangeBefore(idOf(1), START);

        expect(found).toStrictEqual({
          new_score: 20,
          new_tier: 'new-2',
          createdAt: beforeStart(3_600_000),
        });
        expectExactPortRow(found, ['new_score', 'new_tier', 'createdAt']);
      });

      it('takes the higher row id of two rows of one instant before the start', async () => {
        const instant = beforeStart(60_000);
        await store(
          'scoreChanges',
          change(6, 1, instant),
          change(7, 1, instant),
          change(5, 1, instant),
        );

        expect(
          await port().findScoreChangeBefore(idOf(1), START),
        ).toStrictEqual({
          new_score: 70,
          new_tier: 'new-7',
          createdAt: instant,
        });
      });

      it('answers null when the member has no row before the start', async () => {
        await store(
          'scoreChanges',
          change(1, 1, START),
          change(2, 2, beforeStart(1)),
        );

        expect(await port().findScoreChangeBefore(idOf(1), START)).toBeNull();
      });

      it("reads the member's rows from the start on, the oldest first: a row 1 ms before and another member's row are not read", async () => {
        await store(
          'scoreChanges',
          change(1, 1, at('2026-11-10T00:00:00.000Z')),
          change(2, 1, beforeStart(1)),
          change(3, 2, at('2026-11-02T00:00:00.000Z')),
          change(4, 1, START),
        );

        const listed = await port().listScoreChangesFrom(idOf(1), START);

        expect(listed).toStrictEqual([
          {
            previous_score: 4,
            previous_tier: 'previous-4',
            new_score: 40,
            new_tier: 'new-4',
            createdAt: START,
          },
          {
            previous_score: 1,
            previous_tier: 'previous-1',
            new_score: 10,
            new_tier: 'new-1',
            createdAt: at('2026-11-10T00:00:00.000Z'),
          },
        ]);
        for (const row of listed) {
          expectExactPortRow(row, [
            'previous_score',
            'previous_tier',
            'new_score',
            'new_tier',
            'createdAt',
          ]);
        }
      });

      it('reads two rows of one instant from the start on in row id order', async () => {
        const instant = at('2026-11-03T00:00:00.000Z');
        await store(
          'scoreChanges',
          change(6, 1, instant),
          change(5, 1, instant),
          change(7, 1, instant),
        );

        const listed = await port().listScoreChangesFrom(idOf(1), START);

        expect(listed.map((row) => row.new_score)).toEqual([50, 60, 70]);
      });
    });

    describe('findScoredMember', () => {
      it("reads the member's createdAt alone, and null for a member that is not stored", async () => {
        await store(
          'members',
          member(1),
          member(2, { createdAt: at('2026-01-02T00:00:00.000Z') }),
        );

        const found = await port().findScoredMember(idOf(1));

        expect(found).toStrictEqual({ createdAt: SEEDED_AT });
        expectExactPortRow(found, ['createdAt']);
        expect(await port().findScoredMember(idOf(3))).toBeNull();
      });

      it('answers an empty row for a member with no createdAt', async () => {
        await store('members', bare(1, { email: 'x@example.invalid' }));

        expect(await port().findScoredMember(idOf(1))).toStrictEqual({});
      });
    });

    describe("the score's conversion reads", () => {
      it("counts and sums the member's own conversions: another member's and one that holds the id as text are not the member's", async () => {
        await store(
          'conversions',
          conversion(1, 1, 100),
          conversion(2, 1, 250.5),
          conversion(3, 2, 1_000),
          conversion(4, 1, 5_000, { user_id: idOf(1) }),
        );

        expect(await port().countConversions(idOf(1))).toBe(2);
        expect(await port().sumConversionSpend(idOf(1))).toBe(350.5);
      });

      it('adds nothing for an amount that is not a number', async () => {
        await store(
          'conversions',
          conversion(1, 1, 100),
          conversion(2, 1, '999'),
          conversion(3, 1, null),
        );

        expect(await port().countConversions(idOf(1))).toBe(3);
        expect(await port().sumConversionSpend(idOf(1))).toBe(100);
      });

      it('counts and sums 0 for a member with no conversion', async () => {
        await store('conversions', conversion(1, 2, 100));

        expect(await port().countConversions(idOf(1))).toBe(0);
        expect(await port().sumConversionSpend(idOf(1))).toBe(0);
      });
    });

    describe('countReferredMembers', () => {
      it('counts the members that name the id exactly as given: another inviter, the id in capitals or as a store id are not it', async () => {
        await store(
          'members',
          member(11, { referred_by: idOf(1) }),
          member(12, { referred_by: idOf(1) }),
          member(13, { referred_by: idOf(2) }),
          member(14, { referred_by: idOf(1).toUpperCase() }),
          member(15, { referred_by: memberId(1) }),
        );

        expect(await port().countReferredMembers(idOf(1))).toBe(2);
        expect(await port().countReferredMembers(idOf(3))).toBe(0);
      });
    });

    describe('a store that is down', () => {
      it('rejects every read, never an empty answer', async () => {
        const broken = harness.brokenPort();
        const reads: Array<[string, () => Promise<unknown>]> = [
          [
            'listMembers',
            () => broken.listMembers(query(), { skip: 0, limit: 10 }),
          ],
          ['countMembers', () => broken.countMembers(query())],
          ['countMembersPerTier', () => broken.countMembersPerTier(query())],
          [
            'listMatchedMemberIds',
            () => broken.listMatchedMemberIds(query({ search: 'a' })),
          ],
          ['findConfig', () => broken.findConfig()],
          ['findDetailMember', () => broken.findDetailMember(idOf(1))],
          ['findAuditMember', () => broken.findAuditMember(idOf(1))],
          ['listScoreChanges', () => broken.listScoreChanges(idOf(1))],
          ['findHistoryMember', () => broken.findHistoryMember(idOf(1))],
          [
            'findScoreChangeBefore',
            () => broken.findScoreChangeBefore(idOf(1), SEEDED_AT),
          ],
          [
            'listScoreChangesFrom',
            () => broken.listScoreChangesFrom(idOf(1), SEEDED_AT),
          ],
          ['findScoredMember', () => broken.findScoredMember(idOf(1))],
          ['countConversions', () => broken.countConversions(idOf(1))],
          ['sumConversionSpend', () => broken.sumConversionSpend(idOf(1))],
          ['countReferredMembers', () => broken.countReferredMembers(idOf(1))],
        ];

        const outcomes: Record<string, string> = {};
        for (const [method, read] of reads) {
          outcomes[method] = await read().then(
            () => 'answered',
            () => 'rejected',
          );
        }

        expect(outcomes).toStrictEqual(
          Object.fromEntries(reads.map(([method]) => [method, 'rejected'])),
        );
      });
    });
  });
}
