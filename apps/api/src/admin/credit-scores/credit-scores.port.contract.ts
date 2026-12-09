import { Types } from 'mongoose';
import type { RevenueCatOptions } from 'src/customer-billing/revenuecat.types';
import { expectExactPortRow } from 'src/test-support/mongo-port-contract';
import {
  DEFAULT_CREDIT_SCORE_TIERS,
  type CreditScoreListQuery,
  type CreditScoresPort,
  type CreditTierCount,
  type ScoreChangeInput,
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
 *
 * Part 23b (the writes and the rating's reads): every condition of a write
 * or a read has a row that differs from the written or found row in that
 * condition alone and is left alone (a write) or not read (a read), and
 * every member-scoped write stores another member's row that it leaves as
 * stored. Each bound has a row on it and a row just past it. Each text the
 * GoGoPass boost matches exactly has a row in another case. A write's
 * effect is read back from the store, field by field, outside the port.
 */
export interface CreditScoresContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): CreditScoresPort;
  /** Empties every store. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port. */
  store(kind: StoreKind, ...rows: Row[]): Promise<void>;
  /** Every row of `kind` as stored, in the order stored, read outside the port. */
  rows(kind: StoreKind): Promise<Row[]>;
  /** A port whose database fails every read and every write. */
  brokenPort(): CreditScoresPort;
  /** False when relational schema enforces ObjectId format on `memberships.user_id` and `memberships.tier_id`. */
  supportsBsonMixedMembershipIds?: boolean;
  /** False when relational schema enforces NOT NULL on `credit_score_audits.change_type`. */
  supportsMissingAuditChangeType?: boolean;
}

/** Members (users), the scoring config, the audit trail, conversions and GoGoPass memberships. */
export type StoreKind =
  'members' | 'configs' | 'scoreChanges' | 'conversions' | 'memberships';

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

/* ---- Part 23b: the config save, the override and the member's rating ---- */

const membershipId = (n: number) => new Types.ObjectId(hexOf('c5a5', n));
const boostTierId = (n: number) => new Types.ObjectId(hexOf('c5a6', n));
const msFrom = (base: Date, ms: number) => new Date(base.getTime() + ms);
const DAY_MS = 24 * 60 * 60 * 1000;

/** The instant the rating reads the GoGoPass boost at. */
const BOOST_AT = at('2026-11-15T05:00:00.000Z');

/** The GoGoPass terms of the boost. Synthetic: only the four terms are read. */
const BOOST_TERMS: RevenueCatOptions = {
  acceptedEnvironment: 'production',
  apiBaseUrl: 'https://revenuecat.example.invalid/v1',
  apiKey: 'synthetic-api-key',
  enabled: true,
  entitlementId: 'gogopass',
  pilotUserIds: [],
  productIds: ['gogopass_annual_v2', 'gogopass_monthly_v2'],
  purchaseOpensAt: null,
  restoreBehavior: 'keep_original',
  tierId: boostTierId(3).toHexString(),
  webhookAuthorization: 'synthetic-authorization',
  webhookHmacSecret: 'synthetic-secret',
};

/**
 * Member `memberN`'s GoGoPass membership, `n`: one that gives the boost at
 * BOOST_AT under BOOST_TERMS, every condition met with room to spare.
 */
function membership(n: number, memberN: number, fields: Row = {}): Row {
  return {
    _id: membershipId(n),
    user_id: memberId(memberN),
    tier_id: boostTierId(3),
    tier_assignment_started_at: at('2026-10-01T00:00:00.000Z'),
    status: 'active',
    start_date: at('2026-11-01T00:00:00.000Z'),
    end_date: at('2026-12-01T00:00:00.000Z'),
    cancelled_at: null,
    cancellation_reason: null,
    source: 'revenuecat',
    provider_app_user_id: `synthetic-app-user-${memberN}`,
    provider_entitlement_id: 'gogopass',
    provider_product_id: 'gogopass_annual_v2',
    provider_environment: 'production',
    last_verified_at: msFrom(BOOST_AT, -60 * 60 * 1000),
    provider_entitlement_periods: [
      {
        start_date: at('2026-11-01T00:00:00.000Z'),
        end_date: at('2026-12-01T00:00:00.000Z'),
        tier_id: boostTierId(3),
        entitlement_id: 'gogopass',
        product_id: 'gogopass_annual_v2',
        environment: 'production',
      },
    ],
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    __v: 0,
    ...fields,
  };
}

const isStoreId = (value: unknown): value is Types.ObjectId =>
  (value as { _bsontype?: unknown } | null)?._bsontype === 'ObjectId';

/** A stored value as a port hands it on: every store id as its text, at any depth. */
function withTextIds(value: unknown): unknown {
  if (isStoreId(value)) return value.toHexString();
  if (Array.isArray(value)) return value.map(withTextIds);
  if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, withTextIds(item)]),
    );
  }
  return value;
}

/** One band of a stored config. */
function band(name: string, min: number, max: number, fields: Row = {}): Row {
  return {
    name,
    min_score: min,
    max_score: max,
    color: '#606060',
    benefits: [],
    benefit_keys: [],
    ...fields,
  };
}

const SAVED_WEIGHTS = {
  conversion_count: 0.4,
  total_spend: 0.3,
  referral_count: 0.2,
  account_age_days: 0.1,
};
const SHIPPED_WEIGHTS = {
  conversion_count: 0.25,
  total_spend: 0.25,
  referral_count: 0.25,
  account_age_days: 0.25,
};

/** Config `n`: two bands up to 1000, the saved weights. */
function config(n: number, fields: Row = {}): Row {
  return {
    _id: configId(n),
    tiers: [band('Low', 0, 300), band('High', 301, 1000)],
    weights: SAVED_WEIGHTS,
    max_score: 1000,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    __v: 0,
    ...fields,
  };
}

/** The audit row an admin's override adds. */
function overrideChange(
  fields: Partial<ScoreChangeInput> = {},
): ScoreChangeInput {
  return {
    previous_score: 420,
    new_score: 650,
    previous_tier: 'Silver',
    new_tier: 'Gold',
    change_type: 'manual_override',
    reason: 'Synthetic reason',
    admin_id: 'synthetic-admin',
    admin_label: 'admin@example.invalid',
    admin_role: 'superadmin',
    score_breakdown: {},
    ...fields,
  };
}

/** The audit row a member's rating adds: no admin label or role. */
function calculatedChange(): ScoreChangeInput {
  return {
    previous_score: 0,
    new_score: 63,
    previous_tier: 'none',
    new_tier: 'Bronze',
    change_type: 'calculated',
    reason: 'auto_recompute_on_read',
    admin_id: null,
    score_breakdown: {
      final_score: 63,
      base_score: 63,
      gogopass_bonus_score: 0,
    },
  };
}

/** The stored row whose `_id` is `id`, or undefined. */
const rowWithId = (rows: Row[], id: Types.ObjectId) =>
  rows.find((row) => isStoreId(row._id) && row._id.equals(id));

/** A stamp written between `before` and now. */
function expectStampedSince(value: unknown, before: number): void {
  expect(value).toBeInstanceOf(Date);
  const time = (value as Date).getTime();
  expect(time).toBeGreaterThanOrEqual(before);
  expect(time).toBeLessThanOrEqual(Date.now());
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

      // #6856 re-check 3, L3: a maximum alone reads a stored score, never a
      // null or missing one as 0.
      it('leaves out a member whose score is null or missing for a maximum alone', async () => {
        const noScore = member(4);
        delete noScore.credit_score;
        await store(
          'members',
          member(1),
          member(2),
          member(3, { credit_score: null }),
          noScore,
        );

        const listed = await port().listMembers(query({ maxScore: 300 }), {
          skip: 0,
          limit: 10,
        });

        expect(ids(listed)).toEqual(idsOf(2, 1));
      });

      // #6856 re-check 3, L4: the market scope matches each code exactly.
      it('keeps a blank market and lower-case codes out of a set of codes that holds the home market', async () => {
        await store(
          'members',
          member(1, { market: '' }),
          member(2, { market: 'vn' }),
          member(3, { market: 'th' }),
          member(4),
          member(5, { market: 'VN' }),
        );

        const listed = await port().listMembers(
          query({ countrySet: ['VN', 'TH'] }),
          { skip: 0, limit: 10 },
        );

        expect(ids(listed)).toEqual(idsOf(5, 4));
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

      it('counts no member whose score is null or missing for a maximum alone', async () => {
        const noScore = member(4);
        delete noScore.credit_score;
        await store(
          'members',
          member(1),
          member(2),
          member(3, { credit_score: null }),
          noScore,
        );

        expect(await port().countMembers(query({ maxScore: 300 }))).toBe(2);
      });

      it('counts no blank market and no lower-case code for a set of codes that holds the home market', async () => {
        await store(
          'members',
          member(1, { market: '' }),
          member(2, { market: 'vn' }),
          member(3, { market: 'th' }),
          member(4),
          member(5, { market: 'VN' }),
        );

        expect(
          await port().countMembers(query({ countrySet: ['VN', 'TH'] })),
        ).toBe(2);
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

      it('counts no member whose score is null or missing for a maximum alone', async () => {
        const noScore = member(4);
        delete noScore.credit_score;
        await store(
          'members',
          member(1),
          member(2),
          member(3, { credit_score: null }),
          noScore,
        );

        expect(
          await port().countMembersPerTier(query({ maxScore: 300 })),
        ).toStrictEqual([{ tier: 'Bronze', count: 2 }]);
      });

      it('counts no blank market and no lower-case code for a set of codes that holds the home market', async () => {
        await store(
          'members',
          member(1, { market: '' }),
          member(2, { market: 'vn' }),
          member(3, { market: 'th' }),
          member(4),
          member(5, { market: 'VN' }),
        );

        expect(
          await port().countMembersPerTier(query({ countrySet: ['VN', 'TH'] })),
        ).toStrictEqual([{ tier: 'Bronze', count: 2 }]);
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

      it('reads no member whose score is null or missing for a maximum alone', async () => {
        const noScore = member(4);
        delete noScore.credit_score;
        await store(
          'members',
          member(1),
          member(2),
          member(3, { credit_score: null }),
          noScore,
        );

        expect(
          await port().listMatchedMemberIds(
            query({ search: 'member', maxScore: 300 }),
          ),
        ).toEqual(idsOf(2, 1));
      });

      it('reads no blank market and no lower-case code for a set of codes that holds the home market', async () => {
        await store(
          'members',
          member(1, { market: '' }),
          member(2, { market: 'vn' }),
          member(3, { market: 'th' }),
          member(4),
          member(5, { market: 'VN' }),
        );

        expect(
          await port().listMatchedMemberIds(
            query({ search: 'member', countrySet: ['VN', 'TH'] }),
          ),
        ).toEqual(idsOf(5, 4));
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

    describe('saveConfig', () => {
      it('stores one config from the patch when none is stored, the rest at the shipped defaults, and answers it', async () => {
        const before = Date.now();

        const saved = await port().saveConfig({ weights: SAVED_WEIGHTS });

        const rows = await harness.rows('configs');
        expect(rows).toHaveLength(1);
        expect(Object.keys(rows[0]).sort()).toEqual([
          '__v',
          '_id',
          'createdAt',
          'max_score',
          'tiers',
          'updatedAt',
          'weights',
        ]);
        expect(rows[0]).toMatchObject({
          tiers: DEFAULT_CREDIT_SCORE_TIERS,
          weights: SAVED_WEIGHTS,
          max_score: 1000,
          __v: 0,
        });
        expectStampedSince(rows[0].createdAt, before);
        expectStampedSince(rows[0].updatedAt, before);
        expect(saved).toStrictEqual({
          tiers: DEFAULT_CREDIT_SCORE_TIERS,
          weights: SAVED_WEIGHTS,
          max_score: 1000,
        });
        expectExactPortRow(saved, ['tiers', 'weights', 'max_score']);
      });

      it('stores the shipped weights and default bands beside a ceiling saved alone when none is stored', async () => {
        const saved = await port().saveConfig({ max_score: 500 });

        const rows = await harness.rows('configs');
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          tiers: DEFAULT_CREDIT_SCORE_TIERS,
          weights: SHIPPED_WEIGHTS,
          max_score: 500,
        });
        expect(saved).toStrictEqual({
          tiers: DEFAULT_CREDIT_SCORE_TIERS,
          weights: SHIPPED_WEIGHTS,
          max_score: 500,
        });
      });

      it('stores every field of a whole patch as given when none is stored', async () => {
        const tiers = [
          band('Low', 0, 300, { benefits: ['Synthetic'], benefit_keys: ['k'] }),
          band('High', 301, 900),
        ];

        const saved = await port().saveConfig({
          tiers: tiers as never,
          weights: SAVED_WEIGHTS,
          max_score: 900,
        });

        const rows = await harness.rows('configs');
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          tiers,
          weights: SAVED_WEIGHTS,
          max_score: 900,
        });
        expect(saved).toStrictEqual({
          tiers,
          weights: SAVED_WEIGHTS,
          max_score: 900,
        });
      });

      it('writes only the fields of the patch over the stored config, keeps the rest and its id, and stores no second config', async () => {
        const stored = config(1);
        await store('configs', stored);
        const before = Date.now();

        const saved = await port().saveConfig({ max_score: 900 });

        const rows = await harness.rows('configs');
        expect(rows).toHaveLength(1);
        expectStampedSince(rows[0].updatedAt, before);
        expect(withTextIds({ ...rows[0], updatedAt: 'stamped' })).toStrictEqual(
          withTextIds({ ...stored, max_score: 900, updatedAt: 'stamped' }),
        );
        expect(saved).toStrictEqual({
          tiers: stored.tiers,
          weights: SAVED_WEIGHTS,
          max_score: 900,
        });
      });

      it('writes the bands whole and in the order given, and the weights whole, over the stored ones', async () => {
        const stored = config(1, { max_score: 700 });
        await store('configs', stored);
        const tiers = [band('Top', 301, 700), band('Base', 0, 300)];

        const saved = await port().saveConfig({
          tiers: tiers as never,
          weights: SHIPPED_WEIGHTS,
        });

        const rows = await harness.rows('configs');
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          tiers,
          weights: SHIPPED_WEIGHTS,
          max_score: 700,
        });
        expect(saved).toStrictEqual({
          tiers,
          weights: SHIPPED_WEIGHTS,
          max_score: 700,
        });
      });
    });

    describe("the override's and the rating's member reads", () => {
      it("findOverrideMember reads the member's market, erasure stamp, score and tier, and nothing else", async () => {
        await store(
          'members',
          member(2, { market: 'SG', anonymized_at: SEEDED_AT }),
          member(1, { market: 'VN', anonymized_at: null }),
        );

        const found = await port().findOverrideMember(idOf(1));

        expect(found).toStrictEqual({
          market: 'VN',
          anonymized_at: null,
          credit_score: 101,
          credit_tier: 'Bronze',
        });
        expectExactPortRow(found, [
          'market',
          'anonymized_at',
          'credit_score',
          'credit_tier',
        ]);
      });

      it('findOverrideMember keeps a stamp as stored, leaves out what the member lacks, and answers null for no member', async () => {
        await store('members', bare(2, { anonymized_at: SEEDED_AT }));

        expect(await port().findOverrideMember(idOf(2))).toStrictEqual({
          anonymized_at: SEEDED_AT,
        });
        expect(await port().findOverrideMember(idOf(1))).toBeNull();
      });

      it("findRatedMember reads the member's score, tier, email check, mobile, username and birthdate, and nothing else", async () => {
        await store(
          'members',
          member(2, { birthdate: '1991-01-02', credit_score: 7 }),
          member(1, { birthdate: '1990-01-02' }),
        );

        const found = await port().findRatedMember(idOf(1));

        expect(found).toStrictEqual({
          credit_score: 101,
          credit_tier: 'Bronze',
          email_verified: true,
          mobile: 'synthetic-mobile-1',
          username: 'member1',
          birthdate: '1990-01-02',
        });
        expectExactPortRow(found, [
          'credit_score',
          'credit_tier',
          'email_verified',
          'mobile',
          'username',
          'birthdate',
        ]);
      });

      it('findRatedMember keeps a null as stored, leaves out what the member lacks, and answers null for no member', async () => {
        await store('members', bare(2, { username: null, mobile: '  ' }));

        expect(await port().findRatedMember(idOf(2))).toStrictEqual({
          username: null,
          mobile: '  ',
        });
        expect(await port().findRatedMember(idOf(1))).toBeNull();
      });

      it("findCurrentScore reads the member's score and tier alone", async () => {
        await store(
          'members',
          member(2),
          member(1, { credit_score: 650, credit_tier: 'Gold' }),
        );

        const found = await port().findCurrentScore(idOf(1));

        expect(found).toStrictEqual({ credit_score: 650, credit_tier: 'Gold' });
        expectExactPortRow(found, ['credit_score', 'credit_tier']);
      });

      it('findCurrentScore keeps a null as stored, leaves out what the member lacks, and answers null for no member', async () => {
        await store('members', bare(2, { credit_tier: null }));

        expect(await port().findCurrentScore(idOf(2))).toStrictEqual({
          credit_tier: null,
        });
        expect(await port().findCurrentScore(idOf(1))).toBeNull();
      });
    });

    describe('setOverrideScore', () => {
      it("sets the member's score and tier and nothing else of it, and leaves its twin, stored first, as stored", async () => {
        const twin = member(2, { credit_score: 420, credit_tier: 'Silver' });
        const target = member(1, { credit_score: 420, credit_tier: 'Silver' });
        await store('members', twin, target);
        const before = Date.now();

        const write = await port().setOverrideScore(idOf(1), {
          credit_score: 650,
          credit_tier: 'Gold',
        });

        expect(write).toBe('written');
        const rows = await harness.rows('members');
        const written = rowWithId(rows, memberId(1))!;
        expectStampedSince(written.updatedAt, before);
        expect(withTextIds({ ...written, updatedAt: 'stamped' })).toStrictEqual(
          withTextIds({
            ...target,
            credit_score: 650,
            credit_tier: 'Gold',
            updatedAt: 'stamped',
          }),
        );
        expect(withTextIds(rowWithId(rows, memberId(2)))).toStrictEqual(
          withTextIds(twin),
        );
      });

      it('writes a member whose erasure stamp is null or not stored', async () => {
        const noStamp = member(1);
        await store('members', member(2, { anonymized_at: null }), noStamp);

        expect(
          await port().setOverrideScore(idOf(2), {
            credit_score: 9,
            credit_tier: 'none',
          }),
        ).toBe('written');
        expect(
          await port().setOverrideScore(idOf(1), {
            credit_score: 8,
            credit_tier: 'none',
          }),
        ).toBe('written');
        const rows = await harness.rows('members');
        expect(rowWithId(rows, memberId(2))).toMatchObject({ credit_score: 9 });
        expect(rowWithId(rows, memberId(1))).toMatchObject({ credit_score: 8 });
      });

      it('writes nothing to an erased member and answers stale', async () => {
        const erased = member(1, {
          credit_score: 420,
          anonymized_at: SEEDED_AT,
        });
        await store('members', erased);

        const write = await port().setOverrideScore(idOf(1), {
          credit_score: 650,
          credit_tier: 'Gold',
        });

        expect(write).toBe('stale');
        expect(withTextIds(await harness.rows('members'))).toStrictEqual(
          withTextIds([erased]),
        );
      });

      it('answers stale for a member that is not stored, and writes and adds no member', async () => {
        const other = member(2, { credit_score: 420 });
        await store('members', other);

        const write = await port().setOverrideScore(idOf(1), {
          credit_score: 650,
          credit_tier: 'Gold',
        });

        expect(write).toBe('stale');
        expect(withTextIds(await harness.rows('members'))).toStrictEqual(
          withTextIds([other]),
        );
      });

      it('answers written for a score and tier the member already holds', async () => {
        await store(
          'members',
          member(1, { credit_score: 650, credit_tier: 'Gold' }),
        );

        expect(
          await port().setOverrideScore(idOf(1), {
            credit_score: 650,
            credit_tier: 'Gold',
          }),
        ).toBe('written');
      });
    });

    describe('addScoreChange', () => {
      const OVERRIDE_KEYS = [
        '_id',
        'user_id',
        'previous_score',
        'new_score',
        'previous_tier',
        'new_tier',
        'change_type',
        'reason',
        'admin_id',
        'admin_label',
        'admin_role',
        'createdAt',
        'updatedAt',
        '__v',
      ];

      it("adds the override's row for the member with a new id and its stamps, leaves the stored rows, and answers it as stored with its ids as text", async () => {
        const earlier = [
          change(1, 1, SEEDED_AT),
          change(2, 2, at('2026-11-02T00:00:00.000Z')),
        ];
        await store('scoreChanges', ...earlier);
        const before = Date.now();

        const added = await port().addScoreChange(idOf(1), overrideChange());

        const rows = await harness.rows('scoreChanges');
        expect(rows).toHaveLength(3);
        expect(withTextIds(rows.slice(0, 2))).toStrictEqual(
          withTextIds(earlier),
        );
        const fresh = rows[2];
        expect(Object.keys(fresh).sort()).toEqual([...OVERRIDE_KEYS].sort());
        expect(isStoreId(fresh._id)).toBe(true);
        expect(isStoreId(fresh.user_id)).toBe(true);
        const { score_breakdown: _emptyBreakdown, ...sent } = overrideChange();
        expect(withTextIds(fresh)).toMatchObject({
          ...sent,
          user_id: idOf(1),
          __v: 0,
        });
        expectStampedSince(fresh.createdAt, before);
        expect(fresh.updatedAt).toEqual(fresh.createdAt);
        expect(added).toStrictEqual(withTextIds(fresh));
        expectExactPortRow(added, OVERRIDE_KEYS);
      });

      it("adds the rating's row with a null admin label and role and its breakdown whole", async () => {
        const added = await port().addScoreChange(idOf(1), calculatedChange());

        const rows = await harness.rows('scoreChanges');
        expect(rows).toHaveLength(1);
        expect(withTextIds(rows[0])).toMatchObject({
          ...calculatedChange(),
          user_id: idOf(1),
          admin_label: null,
          admin_role: null,
        });
        expect(added).toStrictEqual(withTextIds(rows[0]));
        expectExactPortRow(added, [...OVERRIDE_KEYS, 'score_breakdown']);
      });

      it('adds a new row with a new id each time', async () => {
        const first = await port().addScoreChange(idOf(1), overrideChange());
        const second = await port().addScoreChange(idOf(1), overrideChange());

        expect(await harness.rows('scoreChanges')).toHaveLength(2);
        expect(first._id).not.toBe(second._id);
      });
    });

    describe('findBoostMembership', () => {
      const boost = (memberN: number, terms: RevenueCatOptions = BOOST_TERMS) =>
        port().findBoostMembership(idOf(memberN), terms, BOOST_AT);

      it("reads the member's membership that gives the boost, whole, every store id as text, and not another member's", async () => {
        const mine = membership(1, 1);
        await store('memberships', membership(2, 2), mine);

        const found = await boost(1);

        expect(found).toStrictEqual(withTextIds(mine));
        expectExactPortRow(found, Object.keys(mine));
      });

      it.each<[string, Row]>([
        ['ends at the instant read', { end_date: BOOST_AT }],
        [
          'starts 1 ms after the instant read',
          { start_date: msFrom(BOOST_AT, 1) },
        ],
        [
          'was last verified 1 ms more than 24 hours before the instant read',
          { last_verified_at: msFrom(BOOST_AT, -DAY_MS - 1) },
        ],
        ['was never verified', { last_verified_at: null }],
        ['is cancelled', { status: 'cancelled' }],
        ['is active in another case', { status: 'Active' }],
        ['an admin gave', { source: 'admin' }],
        ['is from RevenueCat in another case', { source: 'RevenueCat' }],
        ['is of another tier', { tier_id: boostTierId(4) }],
        ...(harness.supportsBsonMixedMembershipIds === false
          ? []
          : [
              [
                'holds its tier as text',
                { tier_id: boostTierId(3).toHexString() },
              ] as [string, Row],
            ]),
        [
          'is of another entitlement',
          { provider_entitlement_id: 'gogopass_plus' },
        ],
        [
          'is of the entitlement in another case',
          { provider_entitlement_id: 'GoGoPass' },
        ],
        ['is from the sandbox', { provider_environment: 'sandbox' }],
        [
          'is from production in another case',
          { provider_environment: 'Production' },
        ],
        [
          'is of a product the terms do not name',
          { provider_product_id: 'gogopass_weekly_v2' },
        ],
        [
          'is of a product of the terms in another case',
          { provider_product_id: 'GOGOPASS_ANNUAL_V2' },
        ],
      ])('reads no membership that %s', async (_case, fields) => {
        await store('memberships', membership(1, 1, fields));

        expect(await boost(1)).toBeNull();
      });

      it("reads no other member's membership, and none that holds the member's id as text", async () => {
        if (harness.supportsBsonMixedMembershipIds === false) {
          await store('memberships', membership(2, 2));
          expect(await boost(1)).toBeNull();
          expect(await boost(2)).not.toBeNull();
          return;
        }
        await store(
          'memberships',
          membership(2, 2),
          membership(3, 3, { user_id: idOf(1) }),
        );

        expect(await boost(1)).toBeNull();
        expect(await boost(2)).not.toBeNull();
      });

      it('reads a membership on each bound: started at the instant read, ending 1 ms after it, verified exactly 24 hours before it', async () => {
        await store(
          'memberships',
          membership(1, 1, { start_date: BOOST_AT }),
          membership(2, 2, { end_date: msFrom(BOOST_AT, 1) }),
          membership(3, 3, { last_verified_at: msFrom(BOOST_AT, -DAY_MS) }),
        );

        expect(await boost(1)).toMatchObject({ start_date: BOOST_AT });
        expect(await boost(2)).toMatchObject({
          end_date: msFrom(BOOST_AT, 1),
        });
        expect(await boost(3)).toMatchObject({
          last_verified_at: msFrom(BOOST_AT, -DAY_MS),
        });
      });

      it('reads a membership of each product the terms name', async () => {
        await store(
          'memberships',
          membership(1, 1, { provider_product_id: 'gogopass_annual_v2' }),
          membership(2, 2, { provider_product_id: 'gogopass_monthly_v2' }),
        );

        expect(await boost(1)).toMatchObject({
          provider_product_id: 'gogopass_annual_v2',
        });
        expect(await boost(2)).toMatchObject({
          provider_product_id: 'gogopass_monthly_v2',
        });
      });

      it('reads a membership the rating itself refuses later: verified after the instant read, its benefits ended, no period covering the instant', async () => {
        const later = membership(1, 1, {
          last_verified_at: msFrom(BOOST_AT, 60 * 1000),
          benefits_terminated_at: msFrom(BOOST_AT, -DAY_MS),
          provider_entitlement_periods: [],
        });
        await store('memberships', later);

        expect(await boost(1)).toStrictEqual(withTextIds(later));
      });

      it('reads none when the terms name no tier or no product, whatever is stored', async () => {
        await store('memberships', membership(1, 1));

        expect(await boost(1, { ...BOOST_TERMS, tierId: '' })).toBeNull();
        expect(await boost(1, { ...BOOST_TERMS, productIds: [] })).toBeNull();
        expect(await boost(1)).not.toBeNull();
      });
    });

    describe('findLatestScoreChange', () => {
      it("reads the member's newest row by its createdAt, what kind it was and the score it set, and nothing else; another member's newer row is not it", async () => {
        await store(
          'scoreChanges',
          change(1, 1, at('2026-11-01T00:00:00.000Z')),
          change(3, 1, at('2026-11-03T00:00:00.000Z'), {
            change_type: 'manual_override',
          }),
          change(2, 1, at('2026-11-02T00:00:00.000Z')),
          change(4, 2, at('2026-11-04T00:00:00.000Z')),
        );

        const latest = await port().findLatestScoreChange(idOf(1));

        expect(latest).toStrictEqual({
          change_type: 'manual_override',
          new_score: 30,
        });
        expectExactPortRow(latest, ['change_type', 'new_score']);
      });

      it('takes the higher row id of two rows of one instant, the lower stored first', async () => {
        const instant = at('2026-11-05T00:00:00.000Z');
        await store(
          'scoreChanges',
          change(5, 1, instant),
          change(6, 1, instant, { change_type: 'manual_override' }),
        );

        expect(await port().findLatestScoreChange(idOf(1))).toStrictEqual({
          change_type: 'manual_override',
          new_score: 60,
        });
      });

      it('leaves out what the newest row lacks, and answers null for a member with no row', async () => {
        if (harness.supportsMissingAuditChangeType === false) {
          expect(await port().findLatestScoreChange(idOf(1))).toBeNull();
          return;
        }
        const bareChange = change(1, 2, SEEDED_AT);
        delete bareChange.change_type;
        await store('scoreChanges', bareChange);

        expect(await port().findLatestScoreChange(idOf(2))).toStrictEqual({
          new_score: 10,
        });
        expect(await port().findLatestScoreChange(idOf(1))).toBeNull();
      });
    });

    describe('setCalculatedScore', () => {
      const HELD = { credit_score: 420, credit_tier: 'Silver' };
      const NEXT = { credit_score: 63, credit_tier: 'Bronze' };

      it('sets the score and tier while the member holds the ones read, and leaves its twin, stored first, as stored', async () => {
        const twin = member(2, HELD);
        const target = member(1, HELD);
        await store('members', twin, target);
        const before = Date.now();

        expect(await port().setCalculatedScore(idOf(1), HELD, NEXT)).toBe(
          'written',
        );

        const rows = await harness.rows('members');
        const written = rowWithId(rows, memberId(1))!;
        expectStampedSince(written.updatedAt, before);
        expect(withTextIds({ ...written, updatedAt: 'stamped' })).toStrictEqual(
          withTextIds({ ...target, ...NEXT, updatedAt: 'stamped' }),
        );
        expect(withTextIds(rowWithId(rows, memberId(2)))).toStrictEqual(
          withTextIds(twin),
        );
      });

      it.each<[string, Row]>([
        ['the score moved after the read', { credit_score: 421 }],
        ['the tier moved after the read', { credit_tier: 'Gold' }],
      ])('writes nothing and answers stale when %s', async (_case, moved) => {
        const stored = member(1, { ...HELD, ...moved });
        await store('members', stored);

        expect(await port().setCalculatedScore(idOf(1), HELD, NEXT)).toBe(
          'stale',
        );
        expect(withTextIds(await harness.rows('members'))).toStrictEqual(
          withTextIds([stored]),
        );
      });

      it('reads a held null as a field stored as null or not stored', async () => {
        const noFields = member(1);
        delete noFields.credit_score;
        delete noFields.credit_tier;
        await store(
          'members',
          noFields,
          member(2, { credit_score: null, credit_tier: null }),
        );
        const held = { credit_score: null, credit_tier: null };

        expect(await port().setCalculatedScore(idOf(1), held, NEXT)).toBe(
          'written',
        );
        expect(await port().setCalculatedScore(idOf(2), held, NEXT)).toBe(
          'written',
        );
        const rows = await harness.rows('members');
        expect(rowWithId(rows, memberId(1))).toMatchObject(NEXT);
        expect(rowWithId(rows, memberId(2))).toMatchObject(NEXT);
      });

      it('answers stale for a held null when a score of 0 or a tier is stored', async () => {
        const stored = [
          member(1, { credit_score: 0, credit_tier: null }),
          member(2, { credit_score: null, credit_tier: 'none' }),
        ];
        await store('members', ...stored);
        const held = { credit_score: null, credit_tier: null };

        expect(await port().setCalculatedScore(idOf(1), held, NEXT)).toBe(
          'stale',
        );
        expect(await port().setCalculatedScore(idOf(2), held, NEXT)).toBe(
          'stale',
        );
        expect(withTextIds(await harness.rows('members'))).toStrictEqual(
          withTextIds(stored),
        );
      });

      it('answers stale for a member that is not stored, and writes and adds no member', async () => {
        const other = member(2, HELD);
        await store('members', other);

        expect(await port().setCalculatedScore(idOf(1), HELD, NEXT)).toBe(
          'stale',
        );
        expect(withTextIds(await harness.rows('members'))).toStrictEqual(
          withTextIds([other]),
        );
      });
    });

    describe("the rating's month reads", () => {
      const START = at('2026-11-01T00:00:00.000Z');

      it("counts and sums the member's own conversions from the start on: one at the start counts; one 1 ms before, another member's and one that holds the id as text do not", async () => {
        await store(
          'conversions',
          conversion(1, 1, 100, { createdAt: START }),
          conversion(2, 1, 250.5, { createdAt: msFrom(START, DAY_MS) }),
          conversion(3, 1, 1_000, { createdAt: msFrom(START, -1) }),
          conversion(4, 2, 2_000, { createdAt: START }),
          conversion(5, 1, 5_000, { user_id: idOf(1), createdAt: START }),
        );

        expect(await port().countConversionsSince(idOf(1), START)).toBe(2);
        expect(await port().sumConversionSpendSince(idOf(1), START)).toBe(
          350.5,
        );
      });

      it('adds nothing for an amount that is not a number', async () => {
        await store(
          'conversions',
          conversion(1, 1, 100, { createdAt: START }),
          conversion(2, 1, '999', { createdAt: START }),
          conversion(3, 1, null, { createdAt: START }),
        );

        expect(await port().countConversionsSince(idOf(1), START)).toBe(3);
        expect(await port().sumConversionSpendSince(idOf(1), START)).toBe(100);
      });

      it('counts and sums 0 for a member with no conversion from the start on', async () => {
        await store(
          'conversions',
          conversion(1, 1, 100, { createdAt: msFrom(START, -1) }),
          conversion(2, 2, 100, { createdAt: START }),
        );

        expect(await port().countConversionsSince(idOf(1), START)).toBe(0);
        expect(await port().sumConversionSpendSince(idOf(1), START)).toBe(0);
      });
    });

    describe('a store that is down', () => {
      it('rejects every Part 23b read and write, never an empty answer or stale', async () => {
        const broken = harness.brokenPort();
        const START = at('2026-11-01T00:00:00.000Z');
        const calls: Array<[string, () => Promise<unknown>]> = [
          ['saveConfig', () => broken.saveConfig({ max_score: 900 })],
          ['findOverrideMember', () => broken.findOverrideMember(idOf(1))],
          [
            'setOverrideScore',
            () =>
              broken.setOverrideScore(idOf(1), {
                credit_score: 1,
                credit_tier: 'none',
              }),
          ],
          [
            'addScoreChange',
            () => broken.addScoreChange(idOf(1), overrideChange()),
          ],
          ['findRatedMember', () => broken.findRatedMember(idOf(1))],
          [
            'findBoostMembership',
            () => broken.findBoostMembership(idOf(1), BOOST_TERMS, BOOST_AT),
          ],
          [
            'findLatestScoreChange',
            () => broken.findLatestScoreChange(idOf(1)),
          ],
          [
            'setCalculatedScore',
            () =>
              broken.setCalculatedScore(
                idOf(1),
                { credit_score: null, credit_tier: null },
                { credit_score: 1, credit_tier: 'none' },
              ),
          ],
          ['findCurrentScore', () => broken.findCurrentScore(idOf(1))],
          [
            'countConversionsSince',
            () => broken.countConversionsSince(idOf(1), START),
          ],
          [
            'sumConversionSpendSince',
            () => broken.sumConversionSpendSince(idOf(1), START),
          ],
        ];

        const outcomes: Record<string, string> = {};
        for (const [method, call] of calls) {
          outcomes[method] = await call().then(
            () => 'answered',
            () => 'rejected',
          );
        }

        expect(outcomes).toStrictEqual(
          Object.fromEntries(calls.map(([method]) => [method, 'rejected'])),
        );
      });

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
