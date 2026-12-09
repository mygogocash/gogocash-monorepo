import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  AdminMyCashbackUsersPort,
  MyCashbackUsersCriteria,
} from './admin-mycashback-users.port';

/**
 * The contract every `AdminMyCashbackUsersPort` adapter keeps (#6402 Part
 * 12). In CI the real MongoDB adapter runs it over in-memory models
 * (`admin-mycashback-users.port.contract.fake.spec.ts`); a real replica set
 * runs it with `npm run test:mongo`
 * (`admin-mycashback-users.port.contract.mongo.spec.ts`). Data is synthetic:
 * ids that start `6c12`, addresses on `.invalid`, counted phone numbers.
 *
 * - Values keep their types: an id answers as the store's id and a date as a
 *   date, never as text (`typed` compares each value with its type), and a
 *   read answers each value as stored: a field the row lacks stays absent and
 *   a value of another type than the schema names stays as it is.
 * - Every read by id stores the target's twin FIRST (every field the same
 *   but the id, one below) and a row above it, so a dropped id, or one
 *   widened either way, reaches another row; an id no row has is tried
 *   between the stored ids and below them. A row of the other collection
 *   with the same id or field is stored too, so a read sent to the wrong
 *   collection answers it.
 * - Each part of the criteria has its own case, and every case runs through
 *   each of the five methods that take criteria on its own (a list in each
 *   order family, the two counts and the matched ids), so a part dropped at
 *   one method fails there: each branch of the search matches a row through
 *   it alone, beside a twin one character off stored before it, and each
 *   status, ban filter and link set has a row that differs in it alone.
 * - Every order is pinned by its answer: rows are stored against it (the
 *   newest last, the newest with the lowest id, names in reverse), with more
 *   rows than a page holds and a second page read.
 * - Every row-returning read answers plain rows with exactly the fields it
 *   promises: the lists never `withdrawalPassword` or `buyerToken`, the
 *   account read never `withdrawalPassword`, the owner read the id and the
 *   market only.
 * - Every method rejects on a store that is down with that store's own
 *   failure (`isStoreFailure`, so a rejection of the adapter's own fails the
 *   case), and none throws at once; a read with a time limit stops at it on
 *   a slow store while the same read with no limit, or a wider one, answers.
 */
export interface AdminMyCashbackUsersContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): AdminMyCashbackUsersPort;
  /** Empties both collections. */
  reset(): Promise<void>;
  /** Writes accounts exactly as given, outside the port, in the order given. */
  storeAccounts(...rows: Row[]): Promise<void>;
  /** Writes members exactly as given, outside the port, in the order given. */
  storeMembers(...rows: Row[]): Promise<void>;
  /** A port whose database fails every read. */
  brokenPort(): AdminMyCashbackUsersPort;
  /**
   * Whether `error` is the failure the broken port's database raises, and
   * not an error of the adapter's own.
   */
  isStoreFailure(error: unknown): boolean;
  /**
   * A port over the same stored rows whose every read takes at least 150 ms
   * of store time for each row it reads.
   */
  slowPort(): AdminMyCashbackUsersPort;
  /** Whether `error` is the store stopping a read that passed its time limit. */
  isTimeLimit(error: unknown): boolean;
  /** Store id representation for 24-hex ids when comparing returned rows (defaults to ObjectId). */
  idOf?(hex: string): unknown;
}

type Row = Record<string, unknown>;

const pad = (n: number) => String(n).padStart(18, '0');
/** An account's id, as the port takes it. */
const accountHex = (n: number) => `6c12aa${pad(n)}`;
/** A member's id. */
const memberHex = (n: number) => `6c12bb${pad(n)}`;
/** A publisher's id, or the id of a balance entry. */
const otherHex = (n: number) => `6c12cc${pad(n)}`;
const oid = (hex: string) => new Types.ObjectId(hex);

const SEEDED = new Date('2026-11-01T05:00:00.000Z');
const hoursAfter = (hours: number) =>
  new Date(SEEDED.getTime() + hours * 3_600_000);

/** A read with this limit stops on the slow port, which takes 150 ms or more a row. */
const TIME_LIMIT_MS = 100;
/** A limit no read here reaches. */
const NO_REACH_MS = 60_000;
/** A page larger than any world here. */
const WHOLE: { skip: number; limit: number } = { skip: 0, limit: 100 };

const NONE: MyCashbackUsersCriteria = {
  search: '',
  status: '',
  bannedFilter: '',
};
const criteria = (
  parts: Partial<MyCashbackUsersCriteria>,
): MyCashbackUsersCriteria => ({ ...NONE, ...parts });

/** A stored account: every field the lists show, one the schema lacks, and both credentials. */
function account(n: number, overrides: Row = {}): Row {
  return {
    _id: oid(accountHex(n)),
    buyerId: `synthetic-buyer-${n}`,
    buyerToken: `synthetic-buyer-token-${String(n).padStart(4, '0')}`,
    phoneNumber: `+66080${String(n).padStart(7, '0')}`,
    email: `account${n}@example.invalid`,
    firstName: 'Synthetic',
    lastName: `Account${n}`,
    banned: false,
    balance: [
      {
        amount: n,
        currency: 'THB',
        lastUpdated: SEEDED,
        _id: oid(otherHex(n)),
      },
    ],
    withdrawalPassword: 'synthetic-hash-never-returned',
    synthetic_unschemed: `kept ${n}`,
    createdAt: hoursAfter(n),
    updatedAt: hoursAfter(n),
    __v: 0,
    ...overrides,
  };
}

/** A stored member: unique sign-in fields, a market and a link list. */
function member(n: number, overrides: Row = {}): Row {
  return {
    _id: oid(memberHex(n)),
    id_firebase: `synthetic-firebase-${n}`,
    email: `member${n}@example.invalid`,
    mobile: `08000000${String(n).padStart(2, '0')}`,
    market: 'TH',
    mycashback_linked_ids: [],
    synthetic_unschemed: `kept ${n}`,
    createdAt: hoursAfter(n),
    updatedAt: hoursAfter(n),
    __v: 0,
    ...overrides,
  };
}

const without = (row: Row, ...keys: string[]): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([key]) => !keys.includes(key)),
  );

/** An account as every list answers it. */
const listed = (row: Row) => without(row, 'withdrawalPassword', 'buyerToken');

/**
 * A value with each id and date marked with its type, at any depth, so a
 * comparison sees an id that became text, or a date that became a number.
 */
function typed(value: unknown): unknown {
  if (
    value !== null &&
    typeof value === 'object' &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId'
  ) {
    return { id: (value as Types.ObjectId).toHexString() };
  }
  if (value instanceof Date) return { date: value.toISOString() };
  if (Array.isArray(value)) return value.map(typed);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, typed(item)]),
    );
  }
  return value;
}

const idsOf = (rows: readonly Row[]) => rows.map((row) => String(row._id));
const sortedIdsOf = (rows: readonly Row[]) => idsOf(rows).sort();
const accountIds = (numbers: readonly number[]) =>
  numbers.map(accountHex).sort();

/** One criteria case: the accounts stored (decoys first) and the ones it must match. */
type CriteriaCase = {
  name: string;
  accounts: Row[];
  criteria: MyCashbackUsersCriteria;
  wanted: number[];
};

const NEEDLE = 'nEEdl';
/** A hex text of 24 characters: account 52's id. */
const HEX_52 = accountHex(52);
/** The id whose 12 bytes spell `abcdefghijkl`. */
const TWELVE = 'abcdefghijkl';
const TWELVE_AS_ID = Buffer.from(TWELVE, 'latin1').toString('hex');

/** Account 83 with no `banned` key at all: a legacy account. */
const LEGACY_83 = (): Row => without(account(83), 'banned');
const banWorld = (): Row[] => [
  account(81, { banned: true }),
  account(82, { banned: false }),
  LEGACY_83(),
];

const CRITERIA_CASES: CriteriaCase[] = [
  {
    name: 'no criteria: every account',
    accounts: [account(1), account(2), account(3)],
    criteria: NONE,
    wanted: [1, 2, 3],
  },
  {
    name: 'a search matches through each of the five fields on its own, in any case, never through a twin one character off',
    accounts: [
      account(11, { email: 'neadle.mail@example.invalid' }),
      account(12, { phoneNumber: '+66 NEADLE 0012' }),
      account(13, { buyerId: 'buyer-neadle-13' }),
      account(14, { firstName: 'Neadlea' }),
      account(15, { lastName: 'Neadleson' }),
      account(21, { email: 'needle.mail@example.invalid' }),
      account(22, { phoneNumber: '+66 NEEDLE 0022' }),
      account(23, { buyerId: 'BUYER-NEEDLE-23' }),
      account(24, { firstName: 'Needlea' }),
      account(25, { lastName: 'NEEDLESON' }),
    ],
    criteria: criteria({ search: NEEDLE }),
    wanted: [21, 22, 23, 24, 25],
  },
  {
    name: 'a search reads a pattern character as itself: a dot is a dot',
    accounts: [
      account(31, { email: 'xabcx@example.invalid' }),
      account(32, { email: 'xa.cx@example.invalid' }),
    ],
    criteria: criteria({ search: 'a.c' }),
    wanted: [32],
  },
  {
    name: 'a search that would be a broken pattern is read as text',
    accounts: [
      account(40, { firstName: 'Synthetic + Name' }),
      account(41, { firstName: 'Synthetic (+) Name' }),
    ],
    criteria: criteria({ search: '(+)' }),
    wanted: [41],
  },
  {
    name: 'a search of 24 hex characters also matches the account with that id and every account it publishes, not an id one off',
    accounts: [
      account(51, { publisherId: oid(accountHex(50)) }),
      account(53),
      account(52),
      account(54, { publisherId: oid(HEX_52) }),
    ],
    criteria: criteria({ search: HEX_52 }),
    wanted: [52, 54],
  },
  {
    name: 'a search of 24 hex characters in upper case matches the same id and publisher id',
    accounts: [
      account(51, { publisherId: oid(accountHex(50)) }),
      account(53),
      account(52),
      account(54, { publisherId: oid(HEX_52) }),
    ],
    criteria: criteria({ search: HEX_52.toUpperCase() }),
    wanted: [52, 54],
  },
  {
    name: 'a search of 12 characters never matches an id or a publisher id, only the text that holds it',
    accounts: [
      account(61, { _id: oid(TWELVE_AS_ID) }),
      account(62, { publisherId: oid(TWELVE_AS_ID) }),
      account(63, { firstName: `Synthetic ${TWELVE}` }),
    ],
    criteria: criteria({ search: TWELVE }),
    wanted: [63],
  },
  {
    name: 'a search of 23 hex characters matches no id, only the text that holds it',
    accounts: [
      account(71),
      account(72, { lastName: `Holds ${accountHex(71).slice(0, 23)}` }),
    ],
    criteria: criteria({ search: accountHex(71).slice(0, 23) }),
    wanted: [72],
  },
  {
    name: 'a search of 25 hex characters matches no id, only the text that holds it',
    accounts: [
      account(73),
      account(74, { lastName: `Holds ${accountHex(73)}0` }),
    ],
    criteria: criteria({ search: `${accountHex(73)}0` }),
    wanted: [74],
  },
  {
    name: "status 'active': an account that is not banned, one with no ban stored included",
    accounts: banWorld(),
    criteria: criteria({ status: 'active' }),
    wanted: [82, 83],
  },
  {
    name: "status 'banned': a banned account only",
    accounts: [
      account(82, { banned: false }),
      LEGACY_83(),
      account(81, { banned: true }),
    ],
    criteria: criteria({ status: 'banned' }),
    wanted: [81],
  },
  {
    name: "status 'linked': the linked accounts only",
    accounts: [account(91), account(92), account(93)],
    criteria: criteria({
      status: 'linked',
      linkedIds: [accountHex(92), accountHex(93)],
    }),
    wanted: [92, 93],
  },
  {
    name: "status 'linked' with an empty link set matches no account",
    accounts: [account(91), account(92), account(93)],
    criteria: criteria({ status: 'linked', linkedIds: [] }),
    wanted: [],
  },
  {
    name: "status 'linked' with no link set matches no account (never every account)",
    accounts: [account(91), account(92), account(93)],
    criteria: criteria({ status: 'linked' }),
    wanted: [],
  },
  {
    name: "status 'unlinked': every account but the linked ones",
    accounts: [account(91), account(92), account(93)],
    criteria: criteria({ status: 'unlinked', linkedIds: [accountHex(91)] }),
    wanted: [92, 93],
  },
  {
    name: "status 'unlinked' with an empty link set: every account",
    accounts: [account(91), account(92), account(93)],
    criteria: criteria({ status: 'unlinked', linkedIds: [] }),
    wanted: [91, 92, 93],
  },
  {
    name: "status 'unlinked' with no link set: every account",
    accounts: [account(91), account(92), account(93)],
    criteria: criteria({ status: 'unlinked' }),
    wanted: [91, 92, 93],
  },
  {
    name: "ban filter 'active': an account that is not banned, one with no ban stored included",
    accounts: banWorld(),
    criteria: criteria({ bannedFilter: 'active' }),
    wanted: [82, 83],
  },
  {
    name: "ban filter 'banned': a banned account only",
    accounts: [
      account(82, { banned: false }),
      LEGACY_83(),
      account(81, { banned: true }),
    ],
    criteria: criteria({ bannedFilter: 'banned' }),
    wanted: [81],
  },
  {
    name: "the ban filter wins over status: status 'banned' with ban filter 'active'",
    accounts: banWorld(),
    criteria: criteria({ status: 'banned', bannedFilter: 'active' }),
    wanted: [82, 83],
  },
  {
    name: "the ban filter wins over status: status 'active' with ban filter 'banned'",
    accounts: [
      account(82, { banned: false }),
      LEGACY_83(),
      account(81, { banned: true }),
    ],
    criteria: criteria({ status: 'active', bannedFilter: 'banned' }),
    wanted: [81],
  },
  {
    name: "a link status and a ban filter both hold: 'unlinked' and 'banned'",
    accounts: [
      account(101, { banned: true }),
      account(102, { banned: false }),
      account(103, { banned: true }),
    ],
    criteria: criteria({
      status: 'unlinked',
      bannedFilter: 'banned',
      linkedIds: [accountHex(101)],
    }),
    wanted: [103],
  },
  {
    name: "a link status and a ban filter both hold: 'linked' and 'active'",
    accounts: [
      account(101, { banned: true }),
      account(102, { banned: false }),
      account(104, { banned: false }),
    ],
    criteria: criteria({
      status: 'linked',
      bannedFilter: 'active',
      linkedIds: [accountHex(101), accountHex(104)],
    }),
    wanted: [104],
  },
  {
    name: 'a search and a status both hold',
    accounts: [
      account(81, { banned: true }),
      account(21, { email: 'needle.mail@example.invalid', banned: false }),
      account(26, { email: 'needle.banned@example.invalid', banned: true }),
    ],
    criteria: criteria({ search: NEEDLE, status: 'banned' }),
    wanted: [26],
  },
  {
    name: 'a status or a ban filter the port does not know sets nothing',
    accounts: banWorld(),
    criteria: criteria({ status: 'archived', bannedFilter: 'everyone' }),
    wanted: [81, 82, 83],
  },
];

type CriteriaMethod = [
  string,
  (
    port: AdminMyCashbackUsersPort,
    c: MyCashbackUsersCriteria,
  ) => Promise<string[] | number>,
  'ids' | 'count',
];

const CRITERIA_METHODS: CriteriaMethod[] = [
  [
    'listMyCashbackUsers',
    async (port, c) =>
      sortedIdsOf(await port.listMyCashbackUsers(c, 'newest', WHOLE)),
    'ids',
  ],
  [
    'listMyCashbackUsersByBalance',
    async (port, c) =>
      sortedIdsOf(await port.listMyCashbackUsersByBalance(c, WHOLE)),
    'ids',
  ],
  ['countMyCashbackUsers', (port, c) => port.countMyCashbackUsers(c), 'count'],
  [
    'countMyCashbackUsersWithin',
    (port, c) => port.countMyCashbackUsersWithin(c, NO_REACH_MS),
    'count',
  ],
  [
    'listMatchedMyCashbackUserIds',
    async (port, c) =>
      (
        await port.listMatchedMyCashbackUserIds(c, {
          limit: 100,
          maxTimeMS: NO_REACH_MS,
        })
      )
        .slice()
        .sort(),
    'ids',
  ],
];

export function describeAdminMyCashbackUsersPortContract(
  name: string,
  makeHarness: () => AdminMyCashbackUsersContractHarness,
): void {
  describe(`AdminMyCashbackUsersPort contract (${name})`, () => {
    const harness = makeHarness();
    const port = () => harness.port();
    const expectedTyped = (value: unknown): unknown => {
      if (!harness.idOf) return typed(value);
      const idOf = harness.idOf;
      const mapIds = (v: unknown): unknown => {
        if (
          v !== null &&
          typeof v === 'object' &&
          (v as { _bsontype?: unknown })._bsontype === 'ObjectId'
        ) {
          return idOf((v as Types.ObjectId).toHexString());
        }
        if (v instanceof Date) return { date: v.toISOString() };
        if (Array.isArray(v)) return v.map(mapIds);
        if (v !== null && typeof v === 'object') {
          return Object.fromEntries(
            Object.entries(v).map(([k, item]) => [k, mapIds(item)]),
          );
        }
        return v;
      };
      return mapIds(value);
    };

    beforeEach(async () => {
      await harness.reset();
    });

    // ======================================================================
    // findMemberById (updateUser)
    // ======================================================================
    describe('findMemberById', () => {
      it('answers the member with the id, every field as stored: no default for a missing market, a number kept a number', async () => {
        const target = without(member(5, { mobile: 812345678 }), 'market');
        await harness.storeMembers(member(4), target, member(6));
        const found = await port().findMemberById(memberHex(5));
        expectPlainRow(found);
        expect(typed(found)).toEqual(expectedTyped(target));
      });

      it('answers null for an id no member has, between the stored ids and below them', async () => {
        await harness.storeMembers(member(4), member(6));
        await expect(port().findMemberById(memberHex(5))).resolves.toBeNull();
        await expect(port().findMemberById(memberHex(1))).resolves.toBeNull();
      });

      it('reads members only: an account with the id is not answered', async () => {
        await harness.storeAccounts(account(5, { _id: oid(memberHex(5)) }));
        await harness.storeMembers(member(4), member(6));
        await expect(port().findMemberById(memberHex(5))).resolves.toBeNull();
      });
    });

    // ======================================================================
    // findMyCashbackUserById (getMyCashBackUser)
    // ======================================================================
    describe('findMyCashbackUserById', () => {
      it('answers the account with the id, every field but the withdrawal password: the buyer token, a legacy field named like a credential and one the schema lacks kept', async () => {
        const target = account(5, {
          legacy_partner_secret: 'synthetic-legacy',
        });
        await harness.storeAccounts(account(4), target, account(6));
        const found = await port().findMyCashbackUserById(accountHex(5));
        expectPlainRow(found);
        expect(typed(found)).toEqual(
          expectedTyped(without(target, 'withdrawalPassword')),
        );
        expect(found).not.toHaveProperty('withdrawalPassword');
        expect(found).toHaveProperty(
          'buyerToken',
          'synthetic-buyer-token-0005',
        );
      });

      it('finds the account by an id written in upper case', async () => {
        await harness.storeAccounts(account(4), account(5), account(6));
        const found = await port().findMyCashbackUserById(
          accountHex(5).toUpperCase(),
        );
        expect(found ? String(found._id) : null).toBe(accountHex(5));
      });

      it('answers null for an id no account has, between the stored ids and below them', async () => {
        await harness.storeAccounts(account(4), account(6));
        await expect(
          port().findMyCashbackUserById(accountHex(5)),
        ).resolves.toBeNull();
        await expect(
          port().findMyCashbackUserById(accountHex(1)),
        ).resolves.toBeNull();
      });

      it('reads accounts only: a member with the id is not answered', async () => {
        await harness.storeMembers(member(5, { _id: oid(accountHex(5)) }));
        await harness.storeAccounts(account(4), account(6));
        await expect(
          port().findMyCashbackUserById(accountHex(5)),
        ).resolves.toBeNull();
      });
    });

    // ======================================================================
    // findLinkOwnerMarket (getMyCashBackUser, a country scope)
    // ======================================================================
    describe('findLinkOwnerMarket', () => {
      it('answers the member whose link list holds the account, as its id and market only, not a member linking another account', async () => {
        await harness.storeMembers(
          member(1, {
            market: 'MY',
            mycashback_linked_ids: [oid(accountHex(4))],
          }),
          member(2, {
            market: 'VN',
            mycashback_linked_ids: [oid(accountHex(3)), oid(accountHex(5))],
          }),
          member(3, {
            market: 'PH',
            mycashback_linked_ids: [oid(accountHex(6))],
          }),
        );
        const owner = await port().findLinkOwnerMarket(accountHex(5));
        expectPlainRow(owner);
        expect(typed(owner)).toEqual(
          expectedTyped({ _id: oid(memberHex(2)), market: 'VN' }),
        );
      });

      it.each<[string, Row, Row]>([
        ['a blank market', { market: '' }, { market: '' }],
        ['a market of spaces', { market: '   ' }, { market: '   ' }],
        ['no market stored', {}, {}],
      ])(
        'answers the market as stored: %s',
        async (_label, stored, answered) => {
          const owner = {
            ...without(member(2), 'market'),
            ...stored,
            mycashback_linked_ids: [oid(accountHex(5))],
          };
          await harness.storeMembers(member(1), owner);
          const found = await port().findLinkOwnerMarket(accountHex(5));
          expect(typed(found)).toEqual(
            expectedTyped({ _id: oid(memberHex(2)), ...answered }),
          );
        },
      );

      it('answers null when no member links the account: an empty list, no list, a null list and links to other accounts', async () => {
        await harness.storeMembers(
          member(1, { mycashback_linked_ids: [oid(accountHex(4))] }),
          member(2, { mycashback_linked_ids: [] }),
          without(member(3), 'mycashback_linked_ids'),
          member(4, { mycashback_linked_ids: null }),
          member(5, { mycashback_linked_ids: [oid(accountHex(6))] }),
        );
        await expect(
          port().findLinkOwnerMarket(accountHex(5)),
        ).resolves.toBeNull();
      });

      it('reads members only: an account carrying a link list is not answered', async () => {
        await harness.storeAccounts(
          account(9, {
            mycashback_linked_ids: [oid(accountHex(5))],
            market: 'MY',
          }),
        );
        await harness.storeMembers(member(1));
        await expect(
          port().findLinkOwnerMarket(accountHex(5)),
        ).resolves.toBeNull();
      });

      it.each(['', 'not-an-id', 'undefined', 'null'])(
        'answers null for a text that cannot be an id (%p), never a member with no list',
        async (text) => {
          await harness.storeMembers(
            without(member(1), 'mycashback_linked_ids'),
            member(2, { mycashback_linked_ids: null }),
          );
          await expect(port().findLinkOwnerMarket(text)).resolves.toBeNull();
        },
      );

      it.each(['', 'not-an-id'])(
        'answers null for a text that cannot be an id (%p) without a read, even on a store that is down',
        async (text) => {
          await expect(
            harness.brokenPort().findLinkOwnerMarket(text),
          ).resolves.toBeNull();
        },
      );
    });

    // ======================================================================
    // The criteria: each part at each method on its own
    // ======================================================================
    describe('the criteria', () => {
      const runs = CRITERIA_METHODS.flatMap(([method, read, kind]) =>
        CRITERIA_CASES.map((c) => [method, c.name, read, kind, c] as const),
      );
      it.each(runs)('%s: %s', async (_method, _name, read, kind, c) => {
        await harness.storeAccounts(...c.accounts);
        const answer = await read(port(), c.criteria);
        if (kind === 'count') {
          expect(answer).toBe(c.wanted.length);
        } else {
          expect(answer).toEqual(accountIds(c.wanted));
        }
      });
    });

    // ======================================================================
    // listMyCashbackUsers (name and newest)
    // ======================================================================
    describe('listMyCashbackUsers', () => {
      // Stored oldest first, and the newest has the lowest id.
      const NEWEST_WORLD = () => [
        account(12, { createdAt: hoursAfter(1) }),
        account(13, { createdAt: hoursAfter(2) }),
        account(14, { createdAt: hoursAfter(3) }),
        account(15, { createdAt: hoursAfter(4) }),
        account(11, { createdAt: hoursAfter(5) }),
      ];

      it("'newest' answers the newest first, whatever the order stored or the ids", async () => {
        await harness.storeAccounts(...NEWEST_WORLD());
        const rows = await port().listMyCashbackUsers(NONE, 'newest', WHOLE);
        expect(idsOf(rows)).toEqual([11, 15, 14, 13, 12].map(accountHex));
      });

      it("'newest' reads one page: the second page of two", async () => {
        await harness.storeAccounts(...NEWEST_WORLD());
        const rows = await port().listMyCashbackUsers(NONE, 'newest', {
          skip: 2,
          limit: 2,
        });
        expect(idsOf(rows)).toEqual([14, 13].map(accountHex));
      });

      // Stored in reverse of the order wanted: every key decides a pair.
      const NAME_WORLD = () => [
        account(31, {
          firstName: 'Bob',
          lastName: 'Aaa',
          email: 'a31@example.invalid',
        }),
        account(32, {
          firstName: 'Ann',
          lastName: 'Bee',
          email: 'b32@example.invalid',
        }),
        account(33, {
          firstName: 'Ann',
          lastName: 'Bee',
          email: 'a33@example.invalid',
        }),
        account(34, {
          firstName: 'Ann',
          lastName: 'Ace',
          email: 'z34@example.invalid',
        }),
        account(35, {
          firstName: 'Abe',
          lastName: 'Zed',
          email: 'z35@example.invalid',
        }),
      ];

      it("'name' answers by first name, then last name, then email, each rising", async () => {
        await harness.storeAccounts(...NAME_WORLD());
        const rows = await port().listMyCashbackUsers(NONE, 'name', WHOLE);
        expect(idsOf(rows)).toEqual([35, 34, 33, 32, 31].map(accountHex));
      });

      it("'name' reads one page: the second page of two", async () => {
        await harness.storeAccounts(...NAME_WORLD());
        const rows = await port().listMyCashbackUsers(NONE, 'name', {
          skip: 2,
          limit: 2,
        });
        expect(idsOf(rows)).toEqual([33, 32].map(accountHex));
      });

      it.each(['newest', 'name'] as const)(
        "'%s' answers every stored field but the two credentials, as stored",
        async (sort) => {
          const target = account(5, {
            legacy_partner_secret: 'synthetic-legacy',
          });
          await harness.storeAccounts(target);
          const rows = await port().listMyCashbackUsers(NONE, sort, WHOLE);
          expectPlainRow(rows);
          expect(typed(rows)).toEqual(expectedTyped([listed(target)]));
        },
      );
    });

    // ======================================================================
    // listMyCashbackUsersByBalance
    // ======================================================================
    describe('listMyCashbackUsersByBalance', () => {
      const entry = (amount: unknown, currency: string, n: number): Row => ({
        ...(amount === undefined ? {} : { amount }),
        currency,
        lastUpdated: SEEDED,
        _id: oid(otherHex(n)),
      });
      // Stored lowest total first. 41 holds three small entries whose sum
      // beats 42's one larger entry; 47 holds an entry with no amount beside
      // one of 5. Two pairs tie, and each stores its older account first, so
      // a tie-break that is dropped and leaves a pair as stored fails. 43 and
      // 44 tie at 7: 44 is the older (hour 40, against 43's hour 50) but
      // holds the higher id and the later updatedAt, so a tie-break on `_id`
      // or `updatedAt`, newest first, puts 44 first and fails. 45 (no list)
      // and 46 (an empty list) tie at 0: 45 is the older and holds the lower
      // id, so an `_id` tie-break, lowest first, puts 45 first and fails.
      const BALANCE_WORLD = () => [
        without(account(45), 'balance'),
        account(46, { balance: [], createdAt: hoursAfter(60) }),
        account(47, {
          balance: [entry(undefined, 'THB', 471), entry(5, 'MYR', 472)],
        }),
        account(44, {
          balance: [entry(7, 'THB', 441)],
          createdAt: hoursAfter(40),
        }),
        account(43, {
          balance: [entry(7, 'THB', 431)],
          createdAt: hoursAfter(50),
        }),
        account(42, { balance: [entry(80, 'THB', 421)] }),
        account(41, {
          balance: [
            entry(30, 'THB', 411),
            entry(30, 'MYR', 412),
            entry(30, 'USD', 413),
          ],
        }),
      ];

      it('answers the highest total first, every currency summed unconverted, a missing list or amount counting 0, the newer first between equal totals', async () => {
        await harness.storeAccounts(...BALANCE_WORLD());
        const rows = await port().listMyCashbackUsersByBalance(NONE, WHOLE);
        expect(idsOf(rows)).toEqual(
          [41, 42, 43, 44, 47, 46, 45].map(accountHex),
        );
      });

      it('reads one page: the second page of three', async () => {
        await harness.storeAccounts(...BALANCE_WORLD());
        const rows = await port().listMyCashbackUsersByBalance(NONE, {
          skip: 3,
          limit: 3,
        });
        expect(idsOf(rows)).toEqual([44, 47, 46].map(accountHex));
      });

      it('answers every stored field but the two credentials, as stored, and no field of its own', async () => {
        const target = account(5, {
          legacy_partner_secret: 'synthetic-legacy',
        });
        await harness.storeAccounts(target);
        const rows = await port().listMyCashbackUsersByBalance(NONE, WHOLE);
        expectPlainRow(rows);
        expect(typed(rows)).toEqual(expectedTyped([listed(target)]));
      });
    });

    // ======================================================================
    // The counts
    // ======================================================================
    describe('countMyCashbackUsersWithin', () => {
      it('stops at its time limit on a slow store; the count with no limit, or a wider one, answers', async () => {
        await harness.storeAccounts(account(1), account(2), account(3));
        const slow = harness.slowPort();
        const failure = await slow
          .countMyCashbackUsersWithin(NONE, TIME_LIMIT_MS)
          .then(
            () => undefined,
            (error: unknown) => error,
          );
        expect(harness.isTimeLimit(failure)).toBe(true);
        await expect(slow.countMyCashbackUsers(NONE)).resolves.toBe(3);
        await expect(
          slow.countMyCashbackUsersWithin(NONE, NO_REACH_MS),
        ).resolves.toBe(3);
      });
    });

    // ======================================================================
    // listLinkedMyCashbackIds
    // ======================================================================
    describe('listLinkedMyCashbackIds', () => {
      const LINK_WORLD = () => [
        member(1, {
          mycashback_linked_ids: [oid(accountHex(1)), oid(accountHex(2))],
        }),
        member(2, { mycashback_linked_ids: [oid(accountHex(3))] }),
        member(3, { mycashback_linked_ids: [] }),
        without(member(4), 'mycashback_linked_ids'),
        member(5, { mycashback_linked_ids: null }),
        member(6, { mycashback_linked_ids: [null] }),
        member(7, { mycashback_linked_ids: ['synthetic-not-an-id'] }),
      ];
      const LINKED = [
        accountHex(1),
        accountHex(2),
        accountHex(3),
        'synthetic-not-an-id',
      ].sort();

      it.each<[string, number | undefined]>([
        ['with no time limit', undefined],
        ['with a time limit', NO_REACH_MS],
      ])(
        'answers every value of the link lists as text, %s: no null, nothing for an empty or missing list, a text that is no id included',
        async (_label, maxTimeMS) => {
          await harness.storeMembers(...LINK_WORLD());
          const ids = await port().listLinkedMyCashbackIds(maxTimeMS);
          expect(ids.every((id) => typeof id === 'string')).toBe(true);
          expect([...new Set(ids)].sort()).toEqual(LINKED);
        },
      );

      it('reads members only: an account carrying a link list adds nothing', async () => {
        await harness.storeAccounts(
          account(9, { mycashback_linked_ids: [oid(accountHex(8))] }),
        );
        await harness.storeMembers(...LINK_WORLD());
        const ids = await port().listLinkedMyCashbackIds();
        expect([...new Set(ids)].sort()).toEqual(LINKED);
      });

      it('stops at its time limit on a slow store; with no limit, or a wider one, it answers', async () => {
        await harness.storeMembers(...LINK_WORLD().slice(0, 3));
        const slow = harness.slowPort();
        const failure = await slow.listLinkedMyCashbackIds(TIME_LIMIT_MS).then(
          () => undefined,
          (error: unknown) => error,
        );
        expect(harness.isTimeLimit(failure)).toBe(true);
        const linked = [accountHex(1), accountHex(2), accountHex(3)];
        expect(
          [...new Set(await slow.listLinkedMyCashbackIds())].sort(),
        ).toEqual(linked);
        expect(
          [...new Set(await slow.listLinkedMyCashbackIds(NO_REACH_MS))].sort(),
        ).toEqual(linked);
      });
    });

    // ======================================================================
    // findMembersLinkingAny (the link stamps)
    // ======================================================================
    describe('findMembersLinkingAny', () => {
      it('answers every member linking one of the ids, as its id and whole link list, never one linking only others', async () => {
        await harness.storeMembers(
          member(1, { mycashback_linked_ids: [oid(accountHex(9))] }),
          member(2, {
            mycashback_linked_ids: [oid(accountHex(8)), oid(accountHex(1))],
          }),
          member(3, {
            mycashback_linked_ids: [oid(accountHex(2)), oid(accountHex(3))],
          }),
          member(4, { mycashback_linked_ids: [] }),
          without(member(5), 'mycashback_linked_ids'),
        );
        const owners = await port().findMembersLinkingAny([
          accountHex(1),
          accountHex(2),
          accountHex(3),
          accountHex(4),
        ]);
        expectPlainRow(owners);
        const byId = [...owners].sort((a, b) =>
          String(a._id).localeCompare(String(b._id)),
        );
        expect(typed(byId)).toEqual(
          expectedTyped([
            {
              _id: oid(memberHex(2)),
              mycashback_linked_ids: [oid(accountHex(8)), oid(accountHex(1))],
            },
            {
              _id: oid(memberHex(3)),
              mycashback_linked_ids: [oid(accountHex(2)), oid(accountHex(3))],
            },
          ]),
        );
      });

      it('answers no member for no ids', async () => {
        await harness.storeMembers(
          member(2, { mycashback_linked_ids: [oid(accountHex(1))] }),
        );
        await expect(port().findMembersLinkingAny([])).resolves.toEqual([]);
      });

      it('reads members only: an account carrying a link list is not answered', async () => {
        await harness.storeAccounts(
          account(9, { mycashback_linked_ids: [oid(accountHex(1))] }),
        );
        await expect(
          port().findMembersLinkingAny([accountHex(1)]),
        ).resolves.toEqual([]);
      });
    });

    // ======================================================================
    // listMatchedMyCashbackUserIds
    // ======================================================================
    describe('listMatchedMyCashbackUserIds', () => {
      // Five matches stored oldest first: 61 is the newest with the lowest
      // id, 64 and 65 share an instant, and 66 does not match.
      const MATCH_WORLD = () => [
        account(62, {
          email: 'm62.needle@example.invalid',
          createdAt: hoursAfter(1),
        }),
        account(63, {
          email: 'm63.needle@example.invalid',
          createdAt: hoursAfter(2),
        }),
        account(64, {
          email: 'm64.needle@example.invalid',
          createdAt: hoursAfter(3),
        }),
        account(65, {
          email: 'm65.needle@example.invalid',
          createdAt: hoursAfter(3),
        }),
        account(66, { createdAt: hoursAfter(9) }),
        account(61, {
          email: 'm61.needle@example.invalid',
          createdAt: hoursAfter(4),
        }),
      ];
      const SEARCH = criteria({ search: NEEDLE });

      it('answers the ids as text, the newest first, the higher id first in one instant', async () => {
        await harness.storeAccounts(...MATCH_WORLD());
        const ids = await port().listMatchedMyCashbackUserIds(SEARCH, {
          limit: 100,
          maxTimeMS: NO_REACH_MS,
        });
        expect(ids).toEqual([61, 65, 64, 63, 62].map(accountHex));
      });

      it('answers at most the limit, the newest ones', async () => {
        await harness.storeAccounts(...MATCH_WORLD());
        const ids = await port().listMatchedMyCashbackUserIds(SEARCH, {
          limit: 3,
          maxTimeMS: NO_REACH_MS,
        });
        expect(ids).toEqual([61, 65, 64].map(accountHex));
      });

      it('stops at its time limit on a slow store; with a wider limit it answers', async () => {
        await harness.storeAccounts(...MATCH_WORLD().slice(0, 3));
        const slow = harness.slowPort();
        const failure = await slow
          .listMatchedMyCashbackUserIds(SEARCH, {
            limit: 100,
            maxTimeMS: TIME_LIMIT_MS,
          })
          .then(
            () => undefined,
            (error: unknown) => error,
          );
        expect(harness.isTimeLimit(failure)).toBe(true);
        await expect(
          slow.listMatchedMyCashbackUserIds(SEARCH, {
            limit: 100,
            maxTimeMS: NO_REACH_MS,
          }),
        ).resolves.toEqual([64, 63, 62].map(accountHex));
      });
    });

    // ======================================================================
    // A store that is down
    // ======================================================================
    describe('a store that is down', () => {
      const calls: Array<
        [string, (port: AdminMyCashbackUsersPort) => Promise<unknown>]
      > = [
        ['findMemberById', (p) => p.findMemberById(memberHex(1))],
        [
          'findMyCashbackUserById',
          (p) => p.findMyCashbackUserById(accountHex(1)),
        ],
        ['findLinkOwnerMarket', (p) => p.findLinkOwnerMarket(accountHex(1))],
        [
          'listMyCashbackUsersByBalance',
          (p) => p.listMyCashbackUsersByBalance(NONE, WHOLE),
        ],
        [
          "listMyCashbackUsers ('newest')",
          (p) => p.listMyCashbackUsers(NONE, 'newest', WHOLE),
        ],
        [
          "listMyCashbackUsers ('name')",
          (p) => p.listMyCashbackUsers(NONE, 'name', WHOLE),
        ],
        ['countMyCashbackUsers', (p) => p.countMyCashbackUsers(NONE)],
        [
          'countMyCashbackUsersWithin',
          (p) => p.countMyCashbackUsersWithin(NONE, NO_REACH_MS),
        ],
        [
          'listLinkedMyCashbackIds (no limit)',
          (p) => p.listLinkedMyCashbackIds(),
        ],
        [
          'listLinkedMyCashbackIds (a limit)',
          (p) => p.listLinkedMyCashbackIds(NO_REACH_MS),
        ],
        [
          'findMembersLinkingAny',
          (p) => p.findMembersLinkingAny([accountHex(1)]),
        ],
        [
          'listMatchedMyCashbackUserIds',
          (p) =>
            p.listMatchedMyCashbackUserIds(criteria({ search: NEEDLE }), {
              limit: 100,
              maxTimeMS: NO_REACH_MS,
            }),
        ],
      ];

      it.each(calls)(
        '%s rejects with the store failure, never an answer, and does not throw at once',
        async (_name, call) => {
          let pending: Promise<unknown> | undefined;
          expect(() => {
            pending = call(harness.brokenPort());
          }).not.toThrow();
          const failure = await (pending as Promise<unknown>).then(
            () => undefined,
            (error: unknown) => error,
          );
          expect(harness.isStoreFailure(failure)).toBe(true);
        },
      );
    });
  });
}
