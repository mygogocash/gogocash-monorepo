import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { AdminRegionRecord } from './admin-geo-scope';
import type { AdminScopePort } from './admin-scope.port';

/**
 * The contract every `AdminScopePort` adapter keeps (#6402 Part 18b). The
 * MongoDB adapter runs it on a real replica set and on an in-memory stand-in
 * for its two models (CI); a later store runs the same suite.
 *
 * The seed meets a region of another slug stored before it, so a seed that
 * lost its slug condition finds that row and adds nothing; it also meets a
 * stored row of its own slug, which it must keep as stored. The list meets
 * its rows stored out of slug order, and a row stored without its country
 * list, which it answers as stored. The account read meets a decoy account
 * stored before the wanted one, so a read that lost its id condition answers
 * the decoy (the #7300 review's surviving mutant S3), and unknown ids that
 * sort below and above every stored id. Reads answer rows as stored, compared
 * whole with their types (the store's id as the harness names it, dates as
 * Dates), never the password hash. A store failure is a rejection from every
 * method, never a null or an empty list.
 */
export type SeedRow = { _id: string } & Record<string, unknown>;

export interface AdminScopeContractHarness {
  port(): AdminScopePort;
  /** Empties the regions and the admin accounts (the unique slug fence stays). */
  reset(): Promise<void>;
  /** Stores region rows outside the port, as given (`_id` as 24 hex digits), in order. */
  storeRegions(rows: SeedRow[]): Promise<void>;
  /** Stores admin accounts outside the port, as given, in order. */
  storeAccounts(rows: SeedRow[]): Promise<void>;
  /** Every region row as stored, in stored order, `_id` the store's own id. */
  storedRegions(): Promise<Array<Record<string, unknown>>>;
  /** The store's id for 24 hex digits (an ObjectId on MongoDB). */
  idOf(hex: string): unknown;
  /** A port whose store fails every read and every write. */
  brokenPort(): AdminScopePort;
  /** True only for the broken store's own failure, never for another error. */
  isStoreDownError(error: unknown): boolean;
  /** True only for the store's refusal of a value that is not an id's text. */
  isMalformedIdError(error: unknown): boolean;
  /** Optional Postgres flag: omit Mongoose `__v` on returned/stored rows. */
  readonly omitVersion?: boolean;
  /**
   * Optional Postgres flag (`0044` declares `admin_regions.country_codes`
   * NOT NULL). Defaults to `true` for MongoDB/Fake.
   */
  readonly supportsMissingCountryCodes?: boolean;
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

/** Row `n`'s id: 24 hex digits, `18b0` then the counter. */
const rowHex = (n: number) => `18b0${n.toString(16).padStart(20, '0')}`;

const SEEDED = new Date('2099-11-01T05:00:00.000Z');

/** The region fields every write is compared on. */
const REGION_FIELDS = ['slug', 'label', 'countryCodes'] as const;

/** Region `n` as stored, with `row` over the defaults. */
function region(
  n: number,
  slug: string,
  row: Record<string, unknown> = {},
): SeedRow {
  return {
    _id: rowHex(n),
    slug,
    label: `Synthetic Region ${n}`,
    countryCodes: ['TH'],
    createdAt: SEEDED,
    updatedAt: SEEDED,
    __v: 0,
    ...row,
  };
}

/** Admin account `n` as stored, with `row` over the defaults. */
function account(n: number, row: Record<string, unknown> = {}): SeedRow {
  return {
    _id: rowHex(100 + n),
    username: `Synthetic Admin ${n}`,
    email: `admin-${n}@example.invalid`,
    password: `synthetic-hash-${n}`,
    role: 'viewer',
    session_version: 0,
    scope: { kind: 'country', countryCodes: ['TH'] },
    createdAt: SEEDED,
    updatedAt: SEEDED,
    __v: 0,
    ...row,
  };
}

function pick(
  row: Record<string, unknown>,
  fields: readonly string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    if (Object.prototype.hasOwnProperty.call(row, field)) {
      out[field] = row[field];
    }
  }
  return out;
}

const SEED: AdminRegionRecord = {
  slug: 'sea',
  label: 'Southeast Asia',
  countryCodes: ['TH', 'VN', 'PH', 'LA'],
};

export function describeAdminScopePortContract(
  name: string,
  makeHarness: () => AdminScopeContractHarness,
): void {
  describe(`AdminScopePort contract: ${name}`, () => {
    let h: AdminScopeContractHarness;

    beforeEach(async () => {
      h = makeHarness();
      await h.reset();
    });

    /** A stored row as a read answers it: whole, the id the store's own. */
    const asStored = (row: SeedRow): Record<string, unknown> => {
      const base: Record<string, unknown> = { ...row, _id: h.idOf(row._id) };
      if (!h.omitVersion) return base;
      const { __v: _omit, ...rest } = base;
      return rest;
    };
    /** A stored account as the read answers it: whole, without the hash. */
    const asRead = (row: SeedRow) => {
      const read: Record<string, unknown> = asStored(row);
      delete read.password;
      return read;
    };
    /** The region fields of every stored row, in stored order. */
    const storedRegionFields = async () =>
      (await h.storedRegions()).map((row) => pick(row, REGION_FIELDS));
    const regionFieldsOf = (rows: Array<Record<string, unknown>>) =>
      rows.map((row) => pick(row, REGION_FIELDS));

    const expectStoreDown = async (call: () => unknown) => {
      const error = await failureOf(call);
      expect(error).not.toBe(ANSWERED);
      expect(h.isStoreDownError(error)).toBe(true);
    };

    describe('seedRegion', () => {
      it('adds the region when no row holds its slug, after a region of another slug, and changes no other row', async () => {
        const rows = [region(1, 'aa-decoy', { countryCodes: ['VN'] })];
        await h.storeRegions(rows);
        await h.port().seedRegion(SEED);
        expect(await storedRegionFields()).toStrictEqual([
          ...regionFieldsOf(rows),
          { ...SEED },
        ]);
      });

      it('adds the region to an empty store once, however often it runs', async () => {
        await h.port().seedRegion(SEED);
        await h.port().seedRegion(SEED);
        expect(await storedRegionFields()).toStrictEqual([{ ...SEED }]);
      });

      it('keeps a stored row of its slug as stored: its label and country list stay, and no row is added', async () => {
        const rows = [
          region(1, 'aa-decoy'),
          region(2, 'sea', { label: 'South East Asia', countryCodes: ['TH'] }),
        ];
        await h.storeRegions(rows);
        await h.port().seedRegion(SEED);
        await h.port().seedRegion(SEED);
        expect(await storedRegionFields()).toStrictEqual(regionFieldsOf(rows));
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() => h.brokenPort().seedRegion(SEED));
      });
    });

    describe('listRegions', () => {
      it('answers every row, as stored, by slug ascending', async () => {
        const rows = [
          region(1, 'zz-last', { countryCodes: ['VN'] }),
          region(2, 'aa-first', { countryCodes: [] }),
          region(3, 'mm-middle', {
            label: 'Middle',
            countryCodes: ['TH', 'LA'],
          }),
        ];
        await h.storeRegions(rows);
        const listed = await h.port().listRegions();
        expectPlainRow(listed);
        expect(listed).toStrictEqual([rows[1], rows[2], rows[0]].map(asStored));
      });

      it('answers a row stored without a country list or times as stored, with no default filled in', async () => {
        if (h.supportsMissingCountryCodes === false) return;
        const bare: SeedRow = {
          _id: rowHex(4),
          slug: 'bare',
          label: 'Bare Region',
        };
        await h.storeRegions([bare]);
        expect(await h.port().listRegions()).toStrictEqual([asStored(bare)]);
      });

      it('answers an empty list for an empty store', async () => {
        expect(await h.port().listRegions()).toStrictEqual([]);
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() => h.brokenPort().listRegions());
      });
    });

    describe('findStoredAdmin', () => {
      /** The decoy is stored first, so a read that lost its id answers it. */
      const accounts = () => [
        account(1, { scope: { kind: 'hq' }, role: 'superadmin' }),
        account(2, { scope: { kind: 'country', countryCodes: ['VN'] } }),
        account(3, { scope: { kind: 'region', regionIds: ['sea'] } }),
      ];

      it('answers the account of that id, as stored and without its password hash', async () => {
        const rows = accounts();
        await h.storeAccounts(rows);
        const found = await h.port().findStoredAdmin(rowHex(102));
        expectPlainRow(found);
        expect(found).toStrictEqual(asRead(rows[1]));
      });

      it('answers an account stored without a scope, a role or a generation as stored, with no default filled in', async () => {
        const bare: SeedRow = {
          _id: rowHex(110),
          username: 'Legacy Admin',
          email: 'legacy@example.invalid',
          password: 'synthetic-hash-legacy',
        };
        await h.storeAccounts([...accounts(), bare]);
        expect(await h.port().findStoredAdmin(rowHex(110))).toStrictEqual(
          asRead(bare),
        );
      });

      it('answers null for an id no account has, below and above every stored id', async () => {
        await h.storeAccounts(accounts());
        expect(
          await h.port().findStoredAdmin('000000000000000000000001'),
        ).toBeNull();
        expect(
          await h.port().findStoredAdmin('ffffffffffffffffffffffff'),
        ).toBeNull();
      });

      it('rejects a value that is not an id’s text with the store’s cast error', async () => {
        await h.storeAccounts(accounts());
        const error = await failureOf(() =>
          h.port().findStoredAdmin('not-an-admin-id'),
        );
        expect(error).not.toBe(ANSWERED);
        expect(h.isMalformedIdError(error)).toBe(true);
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h.brokenPort().findStoredAdmin(rowHex(102)),
        );
      });
    });
  });
}
