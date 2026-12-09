import {
  expectPlainRow,
  isMaxTimeMSExpired,
} from 'src/test-support/mongo-port-contract';

import type {
  MemberMarketCount,
  ProductAccessPort,
  StoredGrantContact,
} from './product-access.port';

/**
 * The contract every `ProductAccessPort` adapter keeps (#6396 Part 2). The
 * MongoDB adapter runs it now; a Postgres adapter runs the same suite.
 *
 * Member ids cross the port as hex strings. Stored rows are read outside
 * the port. `__v` and a generated `_id` are omitted there.
 */
export interface ProductAccessContractHarness {
  port(): ProductAccessPort;
  reset(): Promise<void>;
  storedAccess(): Promise<Array<Record<string, unknown>>>;
  storedGrants(): Promise<Array<Record<string, unknown>>>;
  brokenPort(): ProductAccessPort;
  seedAccess(row: {
    product: string;
    mode: string;
    updatedBy: string;
  }): Promise<void>;
  seedGrant(row: {
    product: string;
    userId: string;
    grantedBy: string;
    createdAt: Date;
  }): Promise<void>;
}

const USER_A = '507f1f77bcf86cd799439011';
const USER_B = '507f1f77bcf86cd799439012';
const T0 = new Date('2026-11-01T00:00:00.000Z');
const T1 = new Date('2026-11-02T00:00:00.000Z');
const T2 = new Date('2026-11-03T00:00:00.000Z');

function idOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null) {
    const toHex = (value as { toHexString?: unknown }).toHexString;
    if (typeof toHex === 'function') {
      const hex = (toHex as () => unknown).call(value);
      if (typeof hex === 'string') return hex;
    }
  }
  return String(value);
}

export function describeProductAccessPortContract(
  name: string,
  harness: () => ProductAccessContractHarness,
): void {
  describe(`ProductAccessPort contract: ${name}`, () => {
    let h: ProductAccessContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('finds no access row for a product that was never stored', async () => {
      await expect(h.port().findAccess('spend')).resolves.toBeNull();
    });

    it('reads a stored mode back as a plain row with mode only', async () => {
      await h.seedAccess({
        product: 'spend',
        mode: 'allowlist',
        updatedBy: 'seed',
      });
      const row = await h.port().findAccess('spend');
      expectPlainRow(row);
      expect(row).toEqual({ mode: 'allowlist' });
    });

    it('inserts a mode and replaces it on the same product, leaving one row', async () => {
      const port = h.port();
      await port.upsertMode('spend', 'off', 'admin-1');
      await port.upsertMode('spend', 'everyone', 'admin-2');
      const rows = await h.storedAccess();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toEqual(
        expect.objectContaining({
          product: 'spend',
          mode: 'everyone',
          updated_by: 'admin-2',
        }),
      );
      expect(await port.findAccess('compare')).toBeNull();
    });

    it('lists no grant ids when the product has none', async () => {
      await expect(h.port().listGrantUserIds('spend')).resolves.toEqual([]);
    });

    it('lists grant ids as strings and no other field', async () => {
      await h.seedGrant({
        product: 'spend',
        userId: USER_A,
        grantedBy: 'admin-1',
        createdAt: T0,
      });
      await h.seedGrant({
        product: 'compare',
        userId: USER_B,
        grantedBy: 'admin-1',
        createdAt: T0,
      });
      const ids = await h.port().listGrantUserIds('spend');
      expect(ids).toEqual([USER_A]);
      expect(ids.every((id) => typeof id === 'string')).toBe(true);
    });

    it('inserts a grant once and keeps the first granted_by', async () => {
      const port = h.port();
      await port.insertGrantIfAbsent('spend', USER_A, 'admin-1');
      await port.insertGrantIfAbsent('spend', USER_A, 'admin-2');
      const rows = await h.storedGrants();
      expect(rows).toHaveLength(1);
      expect(idOf(rows[0].user_id)).toBe(USER_A);
      expect(rows[0].granted_by).toBe('admin-1');
      expect(rows[0].product).toBe('spend');
    });

    it('returns the newest grants, plain, and stops at the limit', async () => {
      await h.seedGrant({
        product: 'spend',
        userId: USER_A,
        grantedBy: 'old',
        createdAt: T0,
      });
      await h.seedGrant({
        product: 'spend',
        userId: USER_B,
        grantedBy: 'new',
        createdAt: T2,
      });
      await h.seedGrant({
        product: 'compare',
        userId: USER_A,
        grantedBy: 'other',
        createdAt: T1,
      });
      const rows = await h.port().findNewestGrants({
        product: 'spend',
        limit: 1,
        maxTimeMS: 5_000,
      });
      expect(rows).toHaveLength(1);
      expectPlainRow(rows);
      expect(rows[0]).toEqual({
        user_id: USER_B,
        granted_by: 'new',
        createdAt: T2,
      });
    });

    it('limits the newest grants to the given members', async () => {
      await h.seedGrant({
        product: 'spend',
        userId: USER_A,
        grantedBy: 'a',
        createdAt: T0,
      });
      await h.seedGrant({
        product: 'spend',
        userId: USER_B,
        grantedBy: 'b',
        createdAt: T1,
      });
      const rows = await h.port().findNewestGrants({
        product: 'spend',
        userIds: [USER_A],
        limit: 200,
        maxTimeMS: 5_000,
      });
      expect(rows.map((row) => row.user_id)).toEqual([USER_A]);
    });

    it('orders the newest grants by createdAt descending', async () => {
      await h.seedGrant({
        product: 'spend',
        userId: USER_A,
        grantedBy: 'a',
        createdAt: T1,
      });
      await h.seedGrant({
        product: 'spend',
        userId: USER_B,
        grantedBy: 'b',
        createdAt: T2,
      });
      const rows = await h.port().findNewestGrants({
        product: 'spend',
        limit: 200,
        maxTimeMS: 5_000,
      });
      expect(rows.map((row) => row.user_id)).toEqual([USER_B, USER_A]);
    });

    it('deletes one grant and treats a missing grant as success', async () => {
      const port = h.port();
      await port.insertGrantIfAbsent('spend', USER_A, 'admin-1');
      await port.insertGrantIfAbsent('compare', USER_A, 'admin-1');
      await port.deleteGrant('spend', USER_A);
      await expect(port.deleteGrant('spend', USER_B)).resolves.toBeUndefined();
      const rows = await h.storedGrants();
      expect(rows).toHaveLength(1);
      expect(rows[0].product).toBe('compare');
    });

    it('deletes every product for one member and leaves the other member', async () => {
      const port = h.port();
      await port.insertGrantIfAbsent('spend', USER_A, 'admin-1');
      await port.insertGrantIfAbsent('compare', USER_A, 'admin-1');
      await port.insertGrantIfAbsent('spend', USER_B, 'admin-1');
      await port.deleteGrantsForUser(USER_A);
      const rows = await h.storedGrants();
      expect(rows).toHaveLength(1);
      expect(idOf(rows[0].user_id)).toBe(USER_B);
    });

    it('seeds Compare Off and does not replace a mode that is already stored', async () => {
      const port = h.port();
      await port.upsertCompareOff('seed:product-access');
      let rows = await h.storedAccess();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toEqual(
        expect.objectContaining({
          product: 'compare',
          mode: 'off',
          updated_by: 'seed:product-access',
        }),
      );
      await port.upsertMode('compare', 'everyone', 'admin-1');
      await port.upsertCompareOff('seed:product-access');
      rows = await h.storedAccess();
      expect(rows).toHaveLength(1);
      expect(rows[0].mode).toBe('everyone');
      expect(rows[0].updated_by).toBe('admin-1');
    });

    it('inserts an access row and throws when that product is already stored', async () => {
      const port = h.port();
      await port.insertAccess({
        product: 'spend',
        mode: 'off',
        updatedBy: 'seed:product-access',
      });
      await expect(
        port.insertAccess({
          product: 'spend',
          mode: 'allowlist',
          updatedBy: 'seed:spend-env-allowlist',
        }),
      ).rejects.toThrow();
      const rows = await h.storedAccess();
      expect(rows).toHaveLength(1);
      expect(rows[0].mode).toBe('off');
    });

    it('builds indexes twice without throwing', async () => {
      await h.port().ensureIndexes();
      await expect(h.port().ensureIndexes()).resolves.toBeUndefined();
    });

    it('throws from every method when the database fails, never an empty or success answer', async () => {
      const port = h.brokenPort();
      await expect(port.ensureIndexes()).rejects.toThrow();
      await expect(port.findAccess('spend')).rejects.toThrow();
      await expect(port.listGrantUserIds('spend')).rejects.toThrow();
      await expect(
        port.listGrantUserIdsBounded('spend', 5_000),
      ).rejects.toThrow();
      await expect(
        port.findNewestGrants({
          product: 'spend',
          limit: 200,
          maxTimeMS: 5_000,
        }),
      ).rejects.toThrow();
      await expect(
        port.upsertMode('spend', 'off', 'admin-1'),
      ).rejects.toThrow();
      await expect(
        port.insertGrantIfAbsent('spend', USER_A, 'admin-1'),
      ).rejects.toThrow();
      await expect(port.deleteGrant('spend', USER_A)).rejects.toThrow();
      await expect(port.deleteGrantsForUser(USER_A)).rejects.toThrow();
      await expect(port.upsertCompareOff('seed')).rejects.toThrow();
      await expect(
        port.insertAccess({
          product: 'spend',
          mode: 'off',
          updatedBy: 'seed',
        }),
      ).rejects.toThrow();
    });
  });
}

/**
 * The member reads every `ProductAccessPort` adapter keeps (#6396 Part 10):
 * the module's reads of `users`, which the user module owns. The CI leg runs
 * the shipped MongoDB adapter over an in-memory model
 * (`product-access.port.contract.fake.spec.ts`); the real-MongoDB leg runs
 * it on a replica set (`product-access.port.contract.mongo.spec.ts`). Data
 * is synthetic.
 */
export interface ProductAccessMemberReadsHarness {
  /** A port over the member store the suite empties before each test. */
  port(): ProductAccessPort;
  /** Empties the member store. */
  reset(): Promise<void>;
  /**
   * Writes one member account exactly as given, outside the port, and
   * answers its new id as a hex string.
   */
  storeUser(row: Record<string, unknown>): Promise<string>;
  /** A port whose member store fails every read. */
  brokenPort(): ProductAccessPort;
  /**
   * True when the error indicates a read passed its `maxTimeMS` / server time
   * limit. Defaults to MongoDB's `MaxTimeMSExpired` (code 50).
   */
  isTimeLimitError?(error: unknown): boolean;
  /**
   * True when `users` can store BSON mixed scalar types (numeric
   * `verified_phone_e164`) and distinguish explicit `email: null` from an
   * omitted key. Defaults to true; PostgreSQL `0005_core_users.sql` types
   * both columns as `text` where SQL NULL means omitted.
   */
  supportsBsonMixedContactTypes?: boolean;
  /**
   * A port whose member store spends `MEMBER_READ_MS_PER_ACCOUNT` of store
   * time on each stored account a read passes over.
   */
  slowPort(): ProductAccessPort;
}

/** Store time per account on the harness's slow store. */
export const MEMBER_READ_MS_PER_ACCOUNT = 400;
/** The bound the time-bound cases pass: 1 account ends inside it, 4 do not. */
const SLOW_BOUND_MS = 1_000;
const BOUND_MS = 5_000;
/** A well-formed member id that no stored account holds. */
const NOBODY = '507f1f77bcf86cd7994390ff';

const byText = (left: string, right: string) =>
  left < right ? -1 : left > right ? 1 : 0;

/** Ids in one order to compare, each checked to be a hex string. */
function ids(answer: string[]): string[] {
  for (const id of answer) expect(typeof id).toBe('string');
  return [...answer].sort(byText);
}

/** Contacts by member id, each checked to be a plain row. */
function contacts(answer: StoredGrantContact[]): StoredGrantContact[] {
  expectPlainRow(answer);
  return [...answer].sort((left, right) => byText(left.user_id, right.user_id));
}

/** Groups in one order to compare: by the JSON text of the market. */
function groups(answer: MemberMarketCount[]): MemberMarketCount[] {
  expectPlainRow(answer);
  for (const group of answer) {
    expect(Object.keys(group).sort()).toEqual(['count', 'market']);
  }
  const key = (group: MemberMarketCount) =>
    JSON.stringify(group.market ?? null);
  return [...answer].sort((left, right) => byText(key(left), key(right)));
}

const group = (market: string | null, count: number): MemberMarketCount => ({
  market,
  count,
});

const expectTimedOut = async (
  read: Promise<unknown>,
  isTimeLimitError: (error: unknown) => boolean = isMaxTimeMSExpired,
) => {
  const outcome = await read.then(
    (value) => ({ answered: value }),
    (error: unknown) => ({ timedOut: isTimeLimitError(error) }),
  );
  expect(outcome).toEqual({ timedOut: true });
};

export function describeProductAccessMemberReadsContract(
  name: string,
  harness: () => ProductAccessMemberReadsHarness,
): void {
  describe(`ProductAccessPort member reads contract: ${name}`, () => {
    let h: ProductAccessMemberReadsHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    /**
     * The scope decoys: listed accounts in the home market (stored as TH,
     * null, missing, and switched off), in VN, under a lower-case market,
     * plus a TH account that is not listed and an id nobody holds.
     */
    async function storeScopeDecoys() {
      const decoys = {
        th: await h.storeUser({ market: 'TH' }),
        nullMarket: await h.storeUser({ market: null }),
        noMarket: await h.storeUser({}),
        switchedOff: await h.storeUser({ market: 'TH', disabled: true }),
        vn: await h.storeUser({ market: 'VN' }),
        lowerCase: await h.storeUser({ market: 'th' }),
        unlisted: await h.storeUser({ market: 'TH' }),
      };
      const listed = [
        decoys.th,
        decoys.nullMarket,
        decoys.noMarket,
        decoys.switchedOff,
        decoys.vn,
        decoys.lowerCase,
        NOBODY,
      ];
      return { ...decoys, listed };
    }

    describe('findGrantContacts', () => {
      it('answers no contact for an empty id list', async () => {
        await h.storeUser({ market: 'TH', email: 'a@example.test' });
        await expect(h.port().findGrantContacts([], BOUND_MS)).resolves.toEqual(
          [],
        );
      });

      it('answers each listed member that has an account, with its email and verified phone as stored and no other field, in every market', async () => {
        const full = await h.storeUser({
          market: 'TH',
          email: 'a@example.test',
          verified_phone_e164: '+66800000001',
          name: 'Synthetic A',
          password: 'synthetic-not-a-hash',
          disabled: true,
        });
        const bare = await h.storeUser({ market: 'VN', name: 'Synthetic B' });
        if (h.supportsBsonMixedContactTypes !== false) {
          const odd = await h.storeUser({
            market: 'th',
            email: null,
            verified_phone_e164: 66800000002,
          });
          await h.storeUser({ market: 'TH', email: 'unlisted@example.test' });
          const answer = await h
            .port()
            .findGrantContacts([full, bare, odd, NOBODY], BOUND_MS);
          expect(contacts(answer)).toStrictEqual(
            [
              {
                user_id: full,
                email: 'a@example.test',
                verified_phone_e164: '+66800000001',
              },
              { user_id: bare },
              { user_id: odd, email: null, verified_phone_e164: 66800000002 },
            ].sort((left, right) => byText(left.user_id, right.user_id)),
          );
          return;
        }
        const phoneOnly = await h.storeUser({
          market: 'th',
          verified_phone_e164: '+66800000002',
        });
        await h.storeUser({ market: 'TH', email: 'unlisted@example.test' });
        const answer = await h
          .port()
          .findGrantContacts([full, bare, phoneOnly, NOBODY], BOUND_MS);
        expect(contacts(answer)).toStrictEqual(
          [
            {
              user_id: full,
              email: 'a@example.test',
              verified_phone_e164: '+66800000001',
            },
            { user_id: bare },
            { user_id: phoneOnly, verified_phone_e164: '+66800000002' },
          ].sort((left, right) => byText(left.user_id, right.user_id)),
        );
      });
    });

    describe('listMemberIdsInCountries', () => {
      it('keeps to the listed members in a country set: the home market takes a member with no market, missing or null, switched off or not; another country does not', async () => {
        const d = await storeScopeDecoys();
        const port = h.port();
        expect(
          ids(await port.listMemberIdsInCountries(d.listed, ['TH'], BOUND_MS)),
        ).toEqual(ids([d.th, d.nullMarket, d.noMarket, d.switchedOff]));
        expect(
          ids(await port.listMemberIdsInCountries(d.listed, ['VN'], BOUND_MS)),
        ).toEqual([d.vn]);
        expect(
          ids(await port.listMemberIdsInCountries(d.listed, 'all', BOUND_MS)),
        ).toEqual(
          ids([
            d.th,
            d.nullMarket,
            d.noMarket,
            d.switchedOff,
            d.vn,
            d.lowerCase,
          ]),
        );
      });

      it('answers no id for an empty id list or an empty country set', async () => {
        const d = await storeScopeDecoys();
        const port = h.port();
        await expect(
          port.listMemberIdsInCountries([], ['TH'], BOUND_MS),
        ).resolves.toEqual([]);
        await expect(
          port.listMemberIdsInCountries(d.listed, [], BOUND_MS),
        ).resolves.toEqual([]);
      });
    });

    describe('countMembersInCountries', () => {
      it('counts the listed members in a country set: the home market takes a member with no market, missing or null, switched off or not; another country does not', async () => {
        const d = await storeScopeDecoys();
        const port = h.port();
        await expect(
          port.countMembersInCountries(d.listed, ['TH'], BOUND_MS),
        ).resolves.toBe(4);
        await expect(
          port.countMembersInCountries(d.listed, ['VN'], BOUND_MS),
        ).resolves.toBe(1);
        await expect(
          port.countMembersInCountries(d.listed, 'all', BOUND_MS),
        ).resolves.toBe(6);
      });

      it('counts nobody for an empty id list or an empty country set', async () => {
        const d = await storeScopeDecoys();
        const port = h.port();
        await expect(
          port.countMembersInCountries([], ['TH'], BOUND_MS),
        ).resolves.toBe(0);
        await expect(
          port.countMembersInCountries(d.listed, [], BOUND_MS),
        ).resolves.toBe(0);
      });
    });

    describe('memberExistsInCountries', () => {
      it('answers true only for a member in the country set: the home market takes a member with no market; another country, an empty set and an id nobody holds are false', async () => {
        const d = await storeScopeDecoys();
        const port = h.port();
        const cases: Array<[string, readonly string[] | 'all', boolean]> = [
          [d.th, ['TH'], true],
          [d.nullMarket, ['TH'], true],
          [d.noMarket, ['TH'], true],
          [d.switchedOff, ['TH'], true],
          [d.vn, ['TH'], false],
          [d.lowerCase, ['TH'], false],
          [d.nullMarket, ['VN'], false],
          [d.vn, ['VN'], true],
          [d.vn, 'all', true],
          [d.lowerCase, 'all', true],
          [NOBODY, 'all', false],
          [d.th, [], false],
        ];
        const answers = [];
        for (const [id, countrySet] of cases) {
          answers.push(await port.memberExistsInCountries(id, countrySet));
        }
        expect(answers).toEqual(cases.map(([, , expected]) => expected));
      });
    });

    describe('countMembersByMarket', () => {
      it('answers no group when no account is stored', async () => {
        await expect(
          h.port().countMembersByMarket(['TH', 'VN'], BOUND_MS),
        ).resolves.toEqual([]);
      });

      it('counts the accounts in the countries that can sign in, one group per stored market: disabled true is left out; a missing and a null market group under null with the home market; nothing is folded', async () => {
        await h.storeUser({ market: 'TH' });
        await h.storeUser({ market: 'TH', disabled: false });
        await h.storeUser({ market: 'TH', disabled: null });
        await h.storeUser({ market: 'TH', disabled: true });
        await h.storeUser({ market: null });
        await h.storeUser({});
        await h.storeUser({ market: null, disabled: true });
        await h.storeUser({ market: 'VN', country: 'TH' });
        await h.storeUser({ market: 'VN', disabled: true });
        await h.storeUser({ market: 'PH' });
        await h.storeUser({ market: 'th' });
        await h.storeUser({ market: ' TH' });
        await h.storeUser({ market: '' });
        const port = h.port();
        expect(
          groups(await port.countMembersByMarket(['TH', 'VN'], BOUND_MS)),
        ).toEqual(groups([group('TH', 3), group('VN', 1), group(null, 2)]));
        expect(
          groups(await port.countMembersByMarket(['VN'], BOUND_MS)),
        ).toEqual([group('VN', 1)]);
        expect(
          groups(await port.countMembersByMarket(['PH', 'LA'], BOUND_MS)),
        ).toEqual([group('PH', 1)]);
      });

      it('counts nothing for an empty country set, not every market', async () => {
        await h.storeUser({ market: 'TH' });
        await h.storeUser({});
        await expect(
          h.port().countMembersByMarket([], BOUND_MS),
        ).resolves.toEqual([]);
      });
    });

    describe('time bound', () => {
      it('stops each bounded member read at its maxTimeMS when the store is slower: MaxTimeMSExpired, never an empty answer or zero', async () => {
        const listed = [];
        for (let i = 0; i < 4; i += 1) {
          listed.push(
            await h.storeUser({ market: 'TH', email: `m${i}@example.test` }),
          );
        }
        const port = h.slowPort();
        await expectTimedOut(
          port.findGrantContacts(listed, SLOW_BOUND_MS),
          h.isTimeLimitError,
        );
        await expectTimedOut(
          port.listMemberIdsInCountries(listed, ['TH'], SLOW_BOUND_MS),
          h.isTimeLimitError,
        );
        await expectTimedOut(
          port.countMembersInCountries(listed, ['TH'], SLOW_BOUND_MS),
          h.isTimeLimitError,
        );
        await expectTimedOut(
          port.countMembersByMarket(['TH'], SLOW_BOUND_MS),
          h.isTimeLimitError,
        );
      });

      it('answers each bounded member read in full when the store ends inside the bound', async () => {
        const only = await h.storeUser({
          market: 'TH',
          email: 'only@example.test',
        });
        const port = h.slowPort();
        await expect(
          port.findGrantContacts([only], SLOW_BOUND_MS),
        ).resolves.toEqual([{ user_id: only, email: 'only@example.test' }]);
        await expect(
          port.listMemberIdsInCountries([only], ['TH'], SLOW_BOUND_MS),
        ).resolves.toEqual([only]);
        await expect(
          port.countMembersInCountries([only], ['TH'], SLOW_BOUND_MS),
        ).resolves.toBe(1);
        await expect(
          port.countMembersByMarket(['TH'], SLOW_BOUND_MS),
        ).resolves.toEqual([group('TH', 1)]);
      });
    });

    it('throws from every member read when the database fails, never an empty answer, zero or false', async () => {
      const id = await h.storeUser({ market: 'TH', email: 'a@example.test' });
      const port = h.brokenPort();
      await expect(port.findGrantContacts([id], BOUND_MS)).rejects.toThrow();
      await expect(
        port.listMemberIdsInCountries([id], ['TH'], BOUND_MS),
      ).rejects.toThrow();
      await expect(
        port.countMembersInCountries([id], ['TH'], BOUND_MS),
      ).rejects.toThrow();
      await expect(port.memberExistsInCountries(id, ['TH'])).rejects.toThrow();
      await expect(
        port.countMembersByMarket(['TH'], BOUND_MS),
      ).rejects.toThrow();
    });
  });
}
