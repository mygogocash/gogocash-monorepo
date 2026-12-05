import type { TransactionToken } from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { AdminAccountsPort } from './admin-accounts.port';
import type {
  AdminAccountsContractHarness,
  SeedAccount,
} from './admin-accounts.port.contract';

/**
 * The contract of the roster methods of `AdminAccountsPort` (#6402 Part 19):
 * the roster list and count, the roster lock, and the in-run read, count,
 * edit and delete that `AdminService` makes under that lock. Every adapter
 * runs it beside `admin-accounts.port.contract.ts`, on the same harness.
 *
 * Every read and write meets a decoy stored BEFORE the wanted row, so a call
 * that lost a condition meets the decoy first (natural order). The list and
 * the count meet one row for each clause of the viewer's filter, each decided
 * by that clause alone, and one row for each clause that must not match. A
 * write meets a twin of its target with the same role, stored first, and a
 * target whose role moved. The in-run reads meet a write the same run made
 * and has not committed. A write in a run that then fails leaves nothing
 * written. A store failure is a rejection from every method that asks the
 * store, never a null, an empty list or a count; an empty assignment asks
 * the store nothing.
 */
export interface AdminRosterContractHarness extends AdminAccountsContractHarness {
  /** Empties the accounts and the roster lock records. */
  reset(): Promise<void>;
  /** Every roster lock record as stored. */
  storedLocks(): Promise<Array<Record<string, unknown>>>;
}

const ANSWERED = Symbol('answered instead of failing');
async function failureOf(call: () => unknown): Promise<unknown> {
  try {
    await call();
  } catch (error) {
    return error;
  }
  return ANSWERED;
}

/** Thrown by a run on purpose, after its writes. */
class RunFailedOnPurpose extends Error {}

const accountHex = (n: number) => `19ac${n.toString(16).padStart(20, '0')}`;
const UNKNOWN_HEX = '000000000000000000000f19';
const SEEDED = new Date('2099-11-01T05:00:00.000Z');
/** The clock the contract runs at: what a write stamps. */
const CONTRACT_NOW = new Date('2099-11-15T05:00:00.000Z');

const SUPERADMINS = ['superadmin', 'super_admin'] as const;
const ROSTER_LOCK = { _id: 'superadmin-roster' };

function without(row: SeedAccount, ...keys: string[]): SeedAccount {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

/** Account `n` as stored: a superadmin at head office. */
function account(n: number, row: Record<string, unknown> = {}): SeedAccount {
  return {
    _id: accountHex(n),
    username: `Roster Admin ${n}`,
    email: `roster-${n}@example.invalid`,
    password: `synthetic-hash-${n}`,
    role: 'superadmin',
    session_version: 2,
    scope: { kind: 'hq' },
    createdAt: SEEDED,
    updatedAt: SEEDED,
    __v: 0,
    ...row,
  };
}

const country = (...countryCodes: string[]) => ({
  kind: 'country',
  countryCodes,
});
const region = (...regionIds: string[]) => ({ kind: 'region', regionIds });

export function describeAdminRosterContract(
  name: string,
  makeHarness: () => AdminRosterContractHarness,
): void {
  describe(`AdminAccountsPort roster contract: ${name}`, () => {
    let h: AdminRosterContractHarness;
    let port: AdminAccountsPort;

    beforeAll(() => {
      jest.useFakeTimers({
        now: CONTRACT_NOW,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
    });
    afterAll(() => {
      jest.useRealTimers();
    });
    beforeEach(async () => {
      h = makeHarness();
      await h.reset();
      port = h.port();
    });

    /** A stored row as a lean read answers it: as stored, no hash. */
    const asStored = (row: SeedAccount): Record<string, unknown> => {
      const { password: _password, ...rest } = row;
      return { ...rest, _id: h.idOf(row._id) };
    };
    /** A stored row as a schema read answers it: no hash, defaults, the scope's lists. */
    const read = (row: SeedAccount): Record<string, unknown> => {
      const out = asStored(row);
      if (!('role' in out)) out.role = 'viewer';
      if (!('session_version' in out)) out.session_version = 0;
      if (row.scope !== undefined) {
        out.scope = {
          regionIds: [],
          countryCodes: [],
          ...(row.scope as object),
        };
      }
      return out;
    };
    const storedRow = async (hex: string) =>
      (await h.stored()).find((row) => String(row._id).endsWith(hex.slice(-6)));
    const run = <T>(work: (tx: TransactionToken) => Promise<T>) =>
      h.transactions().run(work);
    /** Runs `work`, then fails the run on purpose; resolves when it rolled back. */
    const runThenFail = async (
      work: (tx: TransactionToken) => Promise<unknown>,
    ) => {
      await expect(
        run(async (tx) => {
          await work(tx);
          throw new RunFailedOnPurpose('the run fails after its writes');
        }),
      ).rejects.toBeInstanceOf(RunFailedOnPurpose);
    };
    const expectStoreDown = async (call: () => unknown) => {
      const error = await failureOf(call);
      expect(error).not.toBe(ANSWERED);
      expect(h.isStoreDownError(error)).toBe(true);
    };

    /**
     * One row per clause of a Vietnam viewer's filter, each matched by that
     * clause alone, and one per clause that must not match, in stored order.
     */
    const viewerWorld = (): SeedAccount[] => [
      account(1, { scope: country('PH') }), // another country: never
      account(2, { scope: region('mekong') }), // a region the roster does not know: never
      without(account(3), 'scope'), // no scope kind
      account(4, { scope: { kind: 'hq' } }), // head office
      account(5, { scope: country('PH', 'VN') }), // shares Vietnam
      account(6, { scope: region('sea') }), // Southeast Asia holds Vietnam
      account(7, { scope: country('TH') }), // another country: never
    ];
    const VIEWER_SEES = [2, 3, 4, 5].map((i) => i); // indexes into viewerWorld()

    describe('findRosterPage', () => {
      it('answers every account to head office, as stored and in stored order, without hashes', async () => {
        const rows = [
          account(1),
          without(account(2, { role: 'admin' }), 'session_version', 'scope'),
          without(account(3), 'role'),
        ];
        await h.store(rows);
        const page = await port.findRosterPage(
          { countrySet: 'all' },
          { skip: 0, limit: 10 },
        );
        for (const row of page) expectPlainRow(row);
        expect(page).toStrictEqual(rows.map(asStored));
      });

      it('passes over `skip` accounts and answers at most `limit`', async () => {
        const rows = [1, 2, 3, 4, 5].map((n) => account(n));
        await h.store(rows);
        expect(
          await port.findRosterPage(
            { countrySet: 'all' },
            { skip: 1, limit: 2 },
          ),
        ).toStrictEqual([rows[1], rows[2]].map(asStored));
      });

      it('matches the search inside the username or the email, in any letter case', async () => {
        const rows = [
          account(1, { username: 'Charlie', email: 'charlie@example.invalid' }),
          account(2, {
            username: 'The ALPHA desk',
            email: 'desk@example.invalid',
          }),
          account(3, {
            username: 'Bravo',
            email: 'bravo.alpha@example.invalid',
          }),
          account(4, { username: 'Delta', email: 'delta@example.invalid' }),
        ];
        await h.store(rows);
        expect(
          await port.findRosterPage(
            { countrySet: 'all', search: 'alpha' },
            { skip: 0, limit: 10 },
          ),
        ).toStrictEqual([rows[1], rows[2]].map(asStored));
      });

      it('matches the search as literal text, never as a pattern', async () => {
        const rows = [
          account(1, { username: 'abz', email: 'a-b-z@example.invalid' }),
          account(2, {
            username: 'Literal a.*z',
            email: 'lit@example.invalid',
          }),
        ];
        await h.store(rows);
        expect(
          await port.findRosterPage(
            { countrySet: 'all', search: 'A.*Z' },
            { skip: 0, limit: 10 },
          ),
        ).toStrictEqual([asStored(rows[1])]);
      });

      it('answers a country viewer the accounts with no scope kind, at head office, sharing a country, and of a region holding one', async () => {
        const rows = viewerWorld();
        await h.store(rows);
        expect(
          await port.findRosterPage(
            { countrySet: ['VN'] },
            { skip: 0, limit: 10 },
          ),
        ).toStrictEqual(VIEWER_SEES.map((i) => asStored(rows[i])));
      });

      it('leaves out the region accounts for a viewer whose countries no known region holds', async () => {
        const rows = [
          account(1, { scope: region('sea') }),
          account(2, { scope: country('JP') }),
        ];
        await h.store(rows);
        expect(
          await port.findRosterPage(
            { countrySet: ['JP'] },
            { skip: 0, limit: 10 },
          ),
        ).toStrictEqual([asStored(rows[1])]);
      });

      it('answers a country viewer only the accounts it may see that also match the search', async () => {
        const rows = [
          account(1, { scope: country('PH'), username: 'Match Outside' }),
          account(2, { scope: country('VN'), username: 'Other' }),
          account(3, { scope: country('VN'), username: 'Match Inside' }),
        ];
        await h.store(rows);
        expect(
          await port.findRosterPage(
            { countrySet: ['VN'], search: 'match' },
            { skip: 0, limit: 10 },
          ),
        ).toStrictEqual([asStored(rows[2])]);
      });

      it('answers an empty assignment no account, and asks the store nothing', async () => {
        await h.store(viewerWorld());
        expect(
          await port.findRosterPage({ countrySet: [] }, { skip: 0, limit: 10 }),
        ).toStrictEqual([]);
        await expect(
          h
            .brokenPort()
            .findRosterPage({ countrySet: [] }, { skip: 0, limit: 10 }),
        ).resolves.toStrictEqual([]);
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h
            .brokenPort()
            .findRosterPage({ countrySet: 'all' }, { skip: 0, limit: 10 }),
        );
      });
    });

    describe('countRoster', () => {
      it('counts every account the query names, whatever the page', async () => {
        const rows = viewerWorld();
        await h.store(rows);
        expect(await port.countRoster({ countrySet: 'all' })).toBe(7);
        expect(await port.countRoster({ countrySet: ['VN'] })).toBe(4);
        expect(
          await port.countRoster({ countrySet: ['VN'], search: 'admin 5' }),
        ).toBe(1);
        expect(
          await port.countRoster({ countrySet: 'all', search: 'ROSTER-1@' }),
        ).toBe(1);
      });

      it('counts 0 for an empty assignment, and asks the store nothing', async () => {
        await h.store(viewerWorld());
        expect(await port.countRoster({ countrySet: [] })).toBe(0);
        await expect(
          h.brokenPort().countRoster({ countrySet: [] }),
        ).resolves.toBe(0);
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h.brokenPort().countRoster({ countrySet: 'all' }),
        );
      });
    });

    describe('takeRosterLock', () => {
      it('creates the lock record on its first take and moves it on by one on each take after', async () => {
        await run((tx) => port.takeRosterLock(tx));
        expect(await h.storedLocks()).toStrictEqual([
          { ...ROSTER_LOCK, sequence: 1 },
        ]);
        await run((tx) => port.takeRosterLock(tx));
        expect(await h.storedLocks()).toStrictEqual([
          { ...ROSTER_LOCK, sequence: 2 },
        ]);
      });

      it('writes nothing when its run fails', async () => {
        await runThenFail((tx) => port.takeRosterLock(tx));
        expect(await h.storedLocks()).toStrictEqual([]);
        await run((tx) => port.takeRosterLock(tx));
        await runThenFail((tx) => port.takeRosterLock(tx));
        expect(await h.storedLocks()).toStrictEqual([
          { ...ROSTER_LOCK, sequence: 1 },
        ]);
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          run((tx) => h.brokenPort().takeRosterLock(tx)),
        );
      });
    });

    describe('findRosterAccount', () => {
      it('answers the account of that id as stored, without its hash or any default', async () => {
        const rows = [
          without(account(1), 'role', 'scope'),
          without(account(2), 'role', 'session_version', 'scope'),
        ];
        await h.store(rows);
        const found = await run((tx) =>
          port.findRosterAccount(accountHex(2), tx),
        );
        expectPlainRow(found);
        expect(found).toStrictEqual(asStored(rows[1]));
      });

      it('answers null for an id no account has', async () => {
        await h.store([account(1), account(2)]);
        expect(
          await run((tx) => port.findRosterAccount(UNKNOWN_HEX, tx)),
        ).toBeNull();
      });

      it("sees its run's own writes", async () => {
        await h.store([account(1), account(2)]);
        const seen = await run(async (tx) => {
          await port.deleteRosterAccount(
            { id: accountHex(2), role: 'superadmin' },
            tx,
          );
          return port.findRosterAccount(accountHex(2), tx);
        });
        expect(seen).toBeNull();
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          run((tx) => h.brokenPort().findRosterAccount(accountHex(2), tx)),
        );
      });
    });

    describe('countAdminsWithRole', () => {
      it('counts the accounts stored with one of the roles, exactly', async () => {
        await h.store([
          account(1, { role: 'superadmin' }),
          account(2, { role: 'admin' }),
          without(account(3), 'role'),
          account(4, { role: 'super_admin' }),
          account(5, { role: 'Superadmin' }),
          account(6, { role: null }),
          account(7, { role: 'viewer' }),
        ]);
        expect(
          await run((tx) => port.countAdminsWithRole(SUPERADMINS, tx)),
        ).toBe(2);
        expect(
          await run((tx) => port.countAdminsWithRole(['super_admin'], tx)),
        ).toBe(1);
        expect(
          await run((tx) => port.countAdminsWithRole(['viewer'], tx)),
        ).toBe(1);
      });

      it("sees its run's own writes", async () => {
        await h.store([account(1), account(2), account(3, { role: 'admin' })]);
        const seen = await run(async (tx) => {
          await port.deleteRosterAccount(
            { id: accountHex(2), role: 'superadmin' },
            tx,
          );
          return port.countAdminsWithRole(SUPERADMINS, tx);
        });
        expect(seen).toBe(1);
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          run((tx) => h.brokenPort().countAdminsWithRole(SUPERADMINS, tx)),
        );
      });
    });

    describe('updateRosterAccount', () => {
      it('sets the role on the target alone and answers it after the write, through the schema and without its hash', async () => {
        const rows = [account(1), account(2)];
        await h.store(rows);
        const updated = await run((tx) =>
          port.updateRosterAccount(
            { id: accountHex(2), role: 'superadmin' },
            { role: 'accountant' },
            tx,
          ),
        );
        expectPlainRow(updated);
        const after = {
          ...rows[1],
          role: 'accountant',
          updatedAt: CONTRACT_NOW,
        };
        expect(updated).toStrictEqual(read(after));
        expect(await h.stored()).toStrictEqual([
          { ...rows[0], _id: h.idOf(rows[0]._id) },
          { ...after, _id: h.idOf(after._id) },
        ]);
      });

      it('sets the scope, and leaves the role as stored when the patch names none', async () => {
        const rows = [
          account(1, { role: 'admin' }),
          account(2, { role: 'admin' }),
        ];
        await h.store(rows);
        const scope = { kind: 'country', countryCodes: ['VN'], regionIds: [] };
        const updated = await run((tx) =>
          port.updateRosterAccount(
            { id: accountHex(2), role: 'admin' },
            { scope: scope as never },
            tx,
          ),
        );
        expect(updated).toStrictEqual(
          read({ ...rows[1], scope, updatedAt: CONTRACT_NOW }),
        );
        expect((await storedRow(accountHex(1)))?.scope).toStrictEqual({
          kind: 'hq',
        });
      });

      it('answers null and writes nothing when the target no longer holds the role read', async () => {
        const rows = [
          account(1, { role: 'admin' }),
          account(2, { role: 'admin' }),
        ];
        await h.store(rows);
        expect(
          await run((tx) =>
            port.updateRosterAccount(
              { id: accountHex(2), role: 'superadmin' },
              { role: 'viewer' },
              tx,
            ),
          ),
        ).toBeNull();
        expect(await h.stored()).toStrictEqual(
          rows.map((row) => ({ ...row, _id: h.idOf(row._id) })),
        );
      });

      it.each([
        ['stored with no role', (row: SeedAccount) => without(row, 'role')],
        [
          'stored with a null role',
          (row: SeedAccount) => ({ ...row, role: null }),
        ],
        [
          'stored with an empty role',
          (row: SeedAccount) => ({ ...row, role: '' }),
        ],
      ])(
        'matches a target read with no role when it is %s',
        async (_label, shape) => {
          const rows = [shape(account(1)), shape(account(2))];
          await h.store(rows);
          const updated = await run((tx) =>
            port.updateRosterAccount(
              { id: accountHex(2), role: undefined },
              { role: 'admin' },
              tx,
            ),
          );
          expect(updated?.role).toBe('admin');
          expect((await storedRow(accountHex(2)))?.role).toBe('admin');
          expect(await storedRow(accountHex(1))).toStrictEqual({
            ...rows[0],
            _id: h.idOf(rows[0]._id),
          });
        },
      );

      it("never matches a target read with no role when it holds the schema's default", async () => {
        await h.store([account(2, { role: 'viewer' })]);
        expect(
          await run((tx) =>
            port.updateRosterAccount(
              { id: accountHex(2), role: undefined },
              { role: 'admin' },
              tx,
            ),
          ),
        ).toBeNull();
        expect((await storedRow(accountHex(2)))?.role).toBe('viewer');
      });

      it('answers null for an id no account has', async () => {
        await h.store([account(1)]);
        expect(
          await run((tx) =>
            port.updateRosterAccount(
              { id: UNKNOWN_HEX, role: 'superadmin' },
              { role: 'admin' },
              tx,
            ),
          ),
        ).toBeNull();
      });

      it('writes nothing when its run fails', async () => {
        const rows = [account(1), account(2)];
        await h.store(rows);
        await runThenFail((tx) =>
          port.updateRosterAccount(
            { id: accountHex(2), role: 'superadmin' },
            { role: 'admin' },
            tx,
          ),
        );
        expect(await h.stored()).toStrictEqual(
          rows.map((row) => ({ ...row, _id: h.idOf(row._id) })),
        );
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          run((tx) =>
            h
              .brokenPort()
              .updateRosterAccount(
                { id: accountHex(2), role: 'superadmin' },
                { role: 'admin' },
                tx,
              ),
          ),
        );
      });
    });

    describe('deleteRosterAccount', () => {
      it('deletes the target alone and answers it as it was, through the schema and without its hash', async () => {
        const rows = [
          without(account(1), 'role'),
          without(account(2), 'role', 'session_version'),
        ];
        await h.store(rows);
        const deleted = await run((tx) =>
          port.deleteRosterAccount({ id: accountHex(2), role: undefined }, tx),
        );
        expectPlainRow(deleted);
        expect(deleted).toStrictEqual(read(rows[1]));
        expect(await h.stored()).toStrictEqual([
          { ...rows[0], _id: h.idOf(rows[0]._id) },
        ]);
      });

      it('answers null and deletes nothing when the target no longer holds the role read', async () => {
        const rows = [
          account(1, { role: 'admin' }),
          account(2, { role: 'admin' }),
        ];
        await h.store(rows);
        expect(
          await run((tx) =>
            port.deleteRosterAccount(
              { id: accountHex(2), role: 'superadmin' },
              tx,
            ),
          ),
        ).toBeNull();
        expect(await h.stored()).toHaveLength(2);
      });

      it('matches a target read with no role only when it holds none, never the default', async () => {
        await h.store([
          account(1, { role: '' }),
          account(2, { role: 'viewer' }),
          account(3, { role: null }),
        ]);
        expect(
          await run((tx) =>
            port.deleteRosterAccount(
              { id: accountHex(2), role: undefined },
              tx,
            ),
          ),
        ).toBeNull();
        expect(
          (
            await run((tx) =>
              port.deleteRosterAccount(
                { id: accountHex(3), role: undefined },
                tx,
              ),
            )
          )?._id,
        ).toStrictEqual(h.idOf(accountHex(3)));
        expect((await h.stored()).map((row) => row.role)).toStrictEqual([
          '',
          'viewer',
        ]);
      });

      it('answers null for an id no account has', async () => {
        await h.store([account(1)]);
        expect(
          await run((tx) =>
            port.deleteRosterAccount(
              { id: UNKNOWN_HEX, role: 'superadmin' },
              tx,
            ),
          ),
        ).toBeNull();
        expect(await h.stored()).toHaveLength(1);
      });

      it('deletes nothing when its run fails', async () => {
        await h.store([account(1), account(2)]);
        await runThenFail((tx) =>
          port.deleteRosterAccount(
            { id: accountHex(2), role: 'superadmin' },
            tx,
          ),
        );
        expect(await h.stored()).toHaveLength(2);
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          run((tx) =>
            h
              .brokenPort()
              .deleteRosterAccount(
                { id: accountHex(2), role: 'superadmin' },
                tx,
              ),
          ),
        );
      });
    });
  });
}
