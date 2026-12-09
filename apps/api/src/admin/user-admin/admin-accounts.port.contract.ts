import type { TransactionPort } from 'src/data-access/transaction.port';
import {
  expectExactPortRow,
  expectPlainRow,
} from 'src/test-support/mongo-port-contract';

import type { AdminAccountsPort } from './admin-accounts.port';

/**
 * The contract every `AdminAccountsPort` adapter keeps (#6402 Part 14). The
 * MongoDB adapter runs it on a real replica set and on an in-memory stand-in
 * for its model (CI); a later store runs the same suite.
 *
 * Every read and write meets a decoy stored BEFORE the wanted row, so a call
 * that lost a condition meets the decoy first (natural order): account 1 is
 * the twin of account 2, with the same name, role, generation and scope and
 * another id, email and hash. Each answer is compared whole, with its types:
 * the store's id as the harness names it (`idOf`), dates as Dates, nested
 * values plain. A row stored without a field, with it null, or with a value of
 * another type answers what the schema reads (its defaults and casts); the
 * labels read answers rows as stored. Generation 0 of the password write
 * matches through each of its two spellings alone (a stored 0, a row with no
 * generation) and never a stored null; generation 3 matches neither a row with
 * no generation nor a stored null. Each filter that must not match a missing
 * field (the two reads by email, both shapes of the labels read, the exact
 * generation) meets a row without that field that no text or value names, so
 * a form that also matches a missing field (`null` in an `$in`, or an
 * `$exists: false` branch) changes an answer. A store failure is a rejection
 * from every method, never a null, an empty list or a count.
 */
export type SeedAccount = { _id: string } & Record<string, unknown>;

export interface AdminAccountsContractHarness {
  port(): AdminAccountsPort;
  /** Runs work in a transaction of the same store. */
  transactions(): TransactionPort;
  /** Empties the accounts (the unique email fence stays). */
  reset(): Promise<void>;
  /** Stores accounts outside the port, as given (`_id` as 24 hex digits), in order. */
  store(rows: SeedAccount[]): Promise<void>;
  /** Every stored account as stored, in stored order, `_id` the store's own id. */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** The store's id for 24 hex digits (an ObjectId on MongoDB). */
  idOf(hex: string): unknown;
  /** A port whose store fails every read and every write. */
  brokenPort(): AdminAccountsPort;
  /** True only for the broken store's own failure, never for another error. */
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

/** Account `n`'s id: 24 hex digits, `14ac` then the counter. */
const accountHex = (n: number) => `14ac${n.toString(16).padStart(20, '0')}`;
/** Below every stored id: a read that widened by `_id` would find a row. */
const UNKNOWN_HEX = '000000000000000000000e14';

const SEEDED = new Date('2099-11-01T05:00:00.000Z');
/** The clock the contract runs at: what a write stamps. */
const CONTRACT_NOW = new Date('2099-11-15T05:00:00.000Z');

/** A stored row with `keys` left out (a legacy row that never had them). */
function without(
  row: Record<string, unknown>,
  ...keys: string[]
): Record<string, unknown> {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

/** Account `n` as stored: a superadmin at head office, generation 3. */
function account(n: number, row: Record<string, unknown> = {}): SeedAccount {
  return {
    _id: accountHex(n),
    username: `Synthetic Admin ${n}`,
    email: `admin-${n}@example.invalid`,
    password: `synthetic-hash-${n}`,
    role: 'superadmin',
    session_version: 3,
    scope: { kind: 'hq' },
    createdAt: SEEDED,
    updatedAt: SEEDED,
    __v: 0,
    ...row,
  };
}

/** The twin (account 1), stored first, and the target (account 2). */
function twinAndTarget(
  target: Record<string, unknown> = {},
  twin: Record<string, unknown> = {},
): SeedAccount[] {
  return [
    account(1, {
      username: 'Synthetic Admin 2',
      email: 'admin-2-twin@example.invalid',
      ...twin,
    }),
    account(2, target),
  ];
}

export function describeAdminAccountsPortContract(
  name: string,
  makeHarness: () => AdminAccountsContractHarness,
): void {
  describe(`AdminAccountsPort contract: ${name}`, () => {
    let h: AdminAccountsContractHarness;

    beforeAll(() => {
      // Only the clock: the driver's own timers keep running.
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
    });

    /** A stored row as a schema read answers it: no hash, the scope's lists. */
    const read = (row: SeedAccount): Record<string, unknown> => {
      const { password: _password, ...rest } = row;
      const out: Record<string, unknown> = { ...rest, _id: h.idOf(row._id) };
      if (row.scope !== undefined) {
        out.scope = {
          regionIds: [],
          countryCodes: [],
          ...(row.scope as object),
        };
      }
      return out;
    };
    /** The same, with the hash (the two reads that compare it). */
    const readWithHash = (row: SeedAccount) => ({
      ...read(row),
      ...(row.password === undefined ? {} : { password: row.password }),
    });
    /** A stored row as `stored()` answers it: as given, the id the store's own. */
    const asStored = (row: SeedAccount) => ({ ...row, _id: h.idOf(row._id) });

    const expectStoreDown = async (call: () => unknown) => {
      const error = await failureOf(call);
      expect(error).not.toBe(ANSWERED);
      expect(h.isStoreDownError(error)).toBe(true);
    };

    describe('findAdminForSignIn', () => {
      it('answers the account of that email with its hash, as the schema reads it', async () => {
        const rows = twinAndTarget();
        await h.store(rows);
        const found = await h
          .port()
          .findAdminForSignIn('admin-2@example.invalid');
        expectPlainRow(found);
        expect(found).toStrictEqual(readWithHash(rows[1]));
      });

      it('matches the email exactly: another case answers null, and a row in another case stored first is not the answer', async () => {
        const rows = [
          account(5, { email: 'Admin-2@Example.Invalid' }),
          ...twinAndTarget(),
        ];
        await h.store(rows);
        expect(
          await h.port().findAdminForSignIn('admin-2@example.invalid'),
        ).toStrictEqual(readWithHash(rows[2]));
        expect(
          await h.port().findAdminForSignIn('ADMIN-2@EXAMPLE.INVALID'),
        ).toBeNull();
      });

      it('answers null for an email no account holds (a row with no email is never it)', async () => {
        await h.store([
          without(account(4), 'email') as SeedAccount,
          ...twinAndTarget(),
        ]);
        expect(
          await h.port().findAdminForSignIn('nobody@example.invalid'),
        ).toBeNull();
      });

      it("answers the schema's defaults for a row stored without a role, a generation or a scope, and no hash for a row without one", async () => {
        const target = without(
          account(2),
          'role',
          'session_version',
          'scope',
          'password',
        ) as SeedAccount;
        await h.store([twinAndTarget()[0], target]);
        expect(
          await h.port().findAdminForSignIn('admin-2@example.invalid'),
        ).toStrictEqual({
          ...read(target),
          role: 'viewer',
          session_version: 0,
        });
      });

      it('answers a generation stored as text as a number, and a null role and generation as null', async () => {
        await h.store(twinAndTarget({ session_version: '4' }));
        expect(
          (await h.port().findAdminForSignIn('admin-2@example.invalid'))
            ?.session_version,
        ).toBe(4);
        await h.reset();
        const rows = twinAndTarget({ role: null, session_version: null });
        await h.store(rows);
        expect(
          await h.port().findAdminForSignIn('admin-2@example.invalid'),
        ).toStrictEqual(readWithHash(rows[1]));
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h.brokenPort().findAdminForSignIn('admin-2@example.invalid'),
        );
      });
    });

    describe('findAdminByEmail', () => {
      it('answers the account of that email without its hash', async () => {
        const rows = twinAndTarget();
        await h.store(rows);
        const found = await h
          .port()
          .findAdminByEmail('admin-2@example.invalid');
        expectPlainRow(found);
        expect(found).toStrictEqual(read(rows[1]));
      });

      it('answers null for another case and for an email no account holds', async () => {
        await h.store([
          account(5, { email: 'Admin-2@Example.Invalid' }),
          without(account(4), 'email') as SeedAccount,
        ]);
        expect(
          await h.port().findAdminByEmail('admin-2@example.invalid'),
        ).toBeNull();
        expect(
          await h.port().findAdminByEmail('nobody@example.invalid'),
        ).toBeNull();
      });

      it("answers the schema's defaults for a row stored without a role or a generation", async () => {
        const target = without(
          account(2),
          'role',
          'session_version',
        ) as SeedAccount;
        await h.store([twinAndTarget()[0], target]);
        expect(
          await h.port().findAdminByEmail('admin-2@example.invalid'),
        ).toStrictEqual({
          ...read(target),
          role: 'viewer',
          session_version: 0,
        });
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h.brokenPort().findAdminByEmail('admin-2@example.invalid'),
        );
      });
    });

    describe('findAdminById', () => {
      it('answers the account of that id without its hash', async () => {
        const rows = twinAndTarget();
        await h.store(rows);
        const found = await h.port().findAdminById(accountHex(2));
        expectPlainRow(found);
        expect(found).toStrictEqual(read(rows[1]));
      });

      it('answers null for an id no account has', async () => {
        await h.store(twinAndTarget());
        expect(await h.port().findAdminById(UNKNOWN_HEX)).toBeNull();
      });

      it('rejects a text that is not an id, and changes nothing', async () => {
        const rows = twinAndTarget();
        await h.store(rows);
        const error = await failureOf(() =>
          h.port().findAdminById('not-an-id'),
        );
        expect(error).not.toBe(ANSWERED);
        expect(h.isStoreDownError(error)).toBe(false);
        expect(await h.stored()).toStrictEqual(rows.map(asStored));
        expect(await h.port().findAdminById(accountHex(2))).toStrictEqual(
          read(rows[1]),
        );
      });

      it("answers the schema's defaults and casts, and a stored scope with its lists", async () => {
        const target = without(
          account(2, { session_version: '7' }),
          'role',
        ) as SeedAccount;
        await h.store([twinAndTarget()[0], target]);
        expect(await h.port().findAdminById(accountHex(2))).toStrictEqual({
          ...read(target),
          role: 'viewer',
          session_version: 7,
        });
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h.brokenPort().findAdminById(accountHex(2)),
        );
      });
    });

    describe('findAdminWithPasswordById', () => {
      it('answers the account of that id with its hash', async () => {
        const rows = twinAndTarget();
        await h.store(rows);
        const found = await h.port().findAdminWithPasswordById(accountHex(2));
        expectPlainRow(found);
        expect(found).toStrictEqual(readWithHash(rows[1]));
      });

      it('answers null for an id no account has, and rejects a text that is not an id', async () => {
        await h.store(twinAndTarget());
        expect(
          await h.port().findAdminWithPasswordById(UNKNOWN_HEX),
        ).toBeNull();
        const error = await failureOf(() =>
          h.port().findAdminWithPasswordById('not-an-id'),
        );
        expect(error).not.toBe(ANSWERED);
        expect(h.isStoreDownError(error)).toBe(false);
      });

      it('answers a null generation as null and a missing one as 0', async () => {
        await h.store(twinAndTarget({ session_version: null }));
        expect(
          (await h.port().findAdminWithPasswordById(accountHex(2)))
            ?.session_version,
        ).toBeNull();
        await h.reset();
        await h.store([
          twinAndTarget()[0],
          without(account(2), 'session_version') as SeedAccount,
        ]);
        expect(
          (await h.port().findAdminWithPasswordById(accountHex(2)))
            ?.session_version,
        ).toBe(0);
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h.brokenPort().findAdminWithPasswordById(accountHex(2)),
        );
      });
    });

    describe('listAdmins', () => {
      it('answers every account without hashes, in stored order', async () => {
        const rows = [
          account(5, { role: 'viewer' }),
          without(
            account(3),
            'role',
            'session_version',
            'scope',
          ) as SeedAccount,
          account(4, { scope: { kind: 'country', countryCodes: ['TH'] } }),
        ];
        await h.store(rows);
        const listed = await h.port().listAdmins();
        expectPlainRow(listed);
        expect(listed).toStrictEqual([
          read(rows[0]),
          { ...read(rows[1]), role: 'viewer', session_version: 0 },
          read(rows[2]),
        ]);
      });

      it('answers an empty list when no account is stored', async () => {
        expect(await h.port().listAdmins()).toStrictEqual([]);
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() => h.brokenPort().listAdmins());
      });
    });

    describe('createAdmin', () => {
      it("stores the fields given with the schema's defaults and times, and answers the account without its hash", async () => {
        const rows = twinAndTarget();
        await h.store(rows);
        const created = await h.port().createAdmin(
          {
            username: 'New Synthetic Admin',
            email: 'new.admin@example.invalid',
            password: 'synthetic-hash-new',
            scope: { kind: 'hq' },
          },
          null,
        );
        expectPlainRow(created);
        const stored = await h.stored();
        expect(stored).toHaveLength(3);
        const newRow = {
          _id: stored[2]._id,
          username: 'New Synthetic Admin',
          email: 'new.admin@example.invalid',
          password: 'synthetic-hash-new',
          role: 'viewer',
          session_version: 0,
          scope: { kind: 'hq', regionIds: [], countryCodes: [] },
          createdAt: CONTRACT_NOW,
          updatedAt: CONTRACT_NOW,
          __v: 0,
        };
        expect(stored).toStrictEqual([...rows.map(asStored), newRow]);
        const { password: _password, ...answer } = newRow;
        expect(created).toStrictEqual(answer);
        expect(created._id).not.toBeUndefined();
      });

      it('keeps a role given, and drops a field the schema does not know', async () => {
        const created = await h.port().createAdmin(
          {
            username: 'New Synthetic Admin',
            email: 'new.admin@example.invalid',
            password: 'synthetic-hash-new',
            role: 'support',
            expectedRole: 'superadmin',
          },
          null,
        );
        const [stored] = await h.stored();
        expect(stored).toStrictEqual({
          _id: created._id,
          username: 'New Synthetic Admin',
          email: 'new.admin@example.invalid',
          password: 'synthetic-hash-new',
          role: 'support',
          session_version: 0,
          createdAt: CONTRACT_NOW,
          updatedAt: CONTRACT_NOW,
          __v: 0,
        });
      });

      it('rejects an email another account holds, and stores nothing', async () => {
        const rows = twinAndTarget();
        await h.store(rows);
        const error = await failureOf(() =>
          h.port().createAdmin(
            {
              username: 'New Synthetic Admin',
              email: 'admin-2@example.invalid',
              password: 'synthetic-hash-new',
            },
            null,
          ),
        );
        expect(error).not.toBe(ANSWERED);
        expect(h.isStoreDownError(error)).toBe(false);
        expect(await h.stored()).toStrictEqual(rows.map(asStored));
        expect(
          await h.port().findAdminByEmail('admin-2@example.invalid'),
        ).toStrictEqual(read(rows[1]));
      });

      it('rejects fields missing what the schema requires, and stores nothing', async () => {
        const error = await failureOf(() =>
          h.port().createAdmin({ username: 'No Email Or Hash' }, null),
        );
        expect(error).not.toBe(ANSWERED);
        expect(h.isStoreDownError(error)).toBe(false);
        expect(await h.stored()).toStrictEqual([]);
        expect(await h.port().listAdmins()).toStrictEqual([]);
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h.brokenPort().createAdmin(
            {
              username: 'New Synthetic Admin',
              email: 'new.admin@example.invalid',
              password: 'synthetic-hash-new',
            },
            null,
          ),
        );
      });
    });

    describe('updateAdmin', () => {
      it('sets the patch on that account only, and answers it after the write', async () => {
        const rows = twinAndTarget();
        await h.store(rows);
        const updated = await h
          .port()
          .updateAdmin(accountHex(2), { role: 'approver' });
        expectPlainRow(updated);
        const after = { ...rows[1], role: 'approver', updatedAt: CONTRACT_NOW };
        expect(updated).toStrictEqual(read(after));
        expect(await h.stored()).toStrictEqual([
          asStored(rows[0]),
          asStored(after),
        ]);
      });

      it('stores a scope as the schema casts it, and drops a field the schema does not know', async () => {
        const rows = twinAndTarget();
        await h.store(rows);
        await h.port().updateAdmin(accountHex(2), {
          scope: { kind: 'region', regionIds: ['sea'] },
          expectedRole: 'superadmin',
        });
        expect(await h.stored()).toStrictEqual([
          asStored(rows[0]),
          asStored({
            ...rows[1],
            scope: { kind: 'region', regionIds: ['sea'], countryCodes: [] },
            updatedAt: CONTRACT_NOW,
          }),
        ]);
      });

      it('sets a field the account lacks', async () => {
        const target = without(account(2), 'role') as SeedAccount;
        await h.store([twinAndTarget()[0], target]);
        await h.port().updateAdmin(accountHex(2), { role: 'approver' });
        expect((await h.stored())[1]).toStrictEqual(
          asStored({ ...target, role: 'approver', updatedAt: CONTRACT_NOW }),
        );
      });

      it('answers null for an id no account has, and writes nothing', async () => {
        const rows = twinAndTarget();
        await h.store(rows);
        expect(
          await h.port().updateAdmin(UNKNOWN_HEX, { role: 'approver' }),
        ).toBeNull();
        expect(await h.stored()).toStrictEqual(rows.map(asStored));
      });

      it('rejects a text that is not an id, and writes nothing', async () => {
        const rows = twinAndTarget();
        await h.store(rows);
        const error = await failureOf(() =>
          h.port().updateAdmin('not-an-id', { role: 'approver' }),
        );
        expect(error).not.toBe(ANSWERED);
        expect(h.isStoreDownError(error)).toBe(false);
        expect(await h.stored()).toStrictEqual(rows.map(asStored));
        expect(await h.port().findAdminById(accountHex(2))).toStrictEqual(
          read(rows[1]),
        );
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h.brokenPort().updateAdmin(accountHex(2), { role: 'approver' }),
        );
      });
    });

    describe('renameAdmin', () => {
      it('sets the name on that account only, and answers it after the write', async () => {
        const rows = twinAndTarget();
        await h.store(rows);
        const renamed = await h
          .port()
          .renameAdmin(accountHex(2), 'Renamed Admin');
        expectPlainRow(renamed);
        const after = {
          ...rows[1],
          username: 'Renamed Admin',
          updatedAt: CONTRACT_NOW,
        };
        expect(renamed).toStrictEqual(read(after));
        expect(await h.stored()).toStrictEqual([
          asStored(rows[0]),
          asStored(after),
        ]);
      });

      it('gives a name to an account stored without one', async () => {
        const target = without(account(2), 'username') as SeedAccount;
        await h.store([twinAndTarget()[0], target]);
        await h.port().renameAdmin(accountHex(2), 'Renamed Admin');
        expect((await h.stored())[1]).toStrictEqual(
          asStored({
            ...target,
            username: 'Renamed Admin',
            updatedAt: CONTRACT_NOW,
          }),
        );
      });

      it('answers null for an id no account has, and writes nothing', async () => {
        const rows = twinAndTarget();
        await h.store(rows);
        expect(
          await h.port().renameAdmin(UNKNOWN_HEX, 'Renamed Admin'),
        ).toBeNull();
        expect(await h.stored()).toStrictEqual(rows.map(asStored));
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h.brokenPort().renameAdmin(accountHex(2), 'Renamed Admin'),
        );
      });
    });

    describe('deleteAdmin', () => {
      it('deletes that account only', async () => {
        const rows = twinAndTarget();
        await h.store(rows);
        const result = await h.port().deleteAdmin(accountHex(2));
        expectExactPortRow(result, ['acknowledged', 'deletedCount']);
        expect(result).toStrictEqual({ acknowledged: true, deletedCount: 1 });
        expect(await h.stored()).toStrictEqual([asStored(rows[0])]);
      });

      it('deletes nothing for an id no account has', async () => {
        const rows = twinAndTarget();
        await h.store(rows);
        expect(await h.port().deleteAdmin(UNKNOWN_HEX)).toStrictEqual({
          acknowledged: true,
          deletedCount: 0,
        });
        expect(await h.stored()).toStrictEqual(rows.map(asStored));
      });

      it('rejects a text that is not an id, and deletes nothing', async () => {
        const rows = twinAndTarget();
        await h.store(rows);
        const error = await failureOf(() => h.port().deleteAdmin('not-an-id'));
        expect(error).not.toBe(ANSWERED);
        expect(h.isStoreDownError(error)).toBe(false);
        expect(await h.stored()).toStrictEqual(rows.map(asStored));
        expect(await h.port().listAdmins()).toStrictEqual(rows.map(read));
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() => h.brokenPort().deleteAdmin(accountHex(2)));
      });
    });

    describe('changeAdminPassword', () => {
      const change = (sessionVersion: number, id = accountHex(2)) =>
        h
          .transactions()
          .run((tx) =>
            h
              .port()
              .changeAdminPassword(
                { id, sessionVersion, passwordHash: 'synthetic-hash-new' },
                tx,
              ),
          );
      /** The target after a password change from `version`. */
      const changed = (row: SeedAccount, version: number) =>
        asStored({
          ...row,
          password: 'synthetic-hash-new',
          session_version: version,
          updatedAt: CONTRACT_NOW,
        });

      it('sets the hash and moves the generation on, on that account only', async () => {
        const rows = twinAndTarget();
        await h.store(rows);
        const result = await change(3);
        expectExactPortRow(result, ['matchedCount']);
        expect(result).toStrictEqual({ matchedCount: 1 });
        expect(await h.stored()).toStrictEqual([
          asStored(rows[0]),
          changed(rows[1], 4),
        ]);
      });

      it('at generation 0 matches a stored 0', async () => {
        const rows = twinAndTarget(
          { session_version: 0 },
          { session_version: 0 },
        );
        await h.store(rows);
        expect(await change(0)).toStrictEqual({ matchedCount: 1 });
        expect(await h.stored()).toStrictEqual([
          asStored(rows[0]),
          changed(rows[1], 1),
        ]);
      });

      it('at generation 0 matches an account stored with no generation, and the increment stores 1', async () => {
        const rows = [
          without(twinAndTarget()[0], 'session_version') as SeedAccount,
          without(account(2), 'session_version') as SeedAccount,
        ];
        await h.store(rows);
        expect(await change(0)).toStrictEqual({ matchedCount: 1 });
        expect(await h.stored()).toStrictEqual([
          asStored(rows[0]),
          changed(rows[1], 1),
        ]);
      });

      it('at generation 0 matches neither a generation stored as null nor a stored 1', async () => {
        for (const stored of [null, 1]) {
          await h.reset();
          const rows = twinAndTarget({ session_version: stored });
          await h.store(rows);
          expect(await change(0)).toStrictEqual({ matchedCount: 0 });
          expect(await h.stored()).toStrictEqual(rows.map(asStored));
        }
      });

      it('at generation 3 matches neither a stored 4 nor an account with no generation', async () => {
        for (const rows of [
          twinAndTarget({ session_version: 4 }, { session_version: 4 }),
          [
            twinAndTarget()[0],
            without(account(2), 'session_version') as SeedAccount,
          ],
        ]) {
          await h.reset();
          await h.store(rows);
          expect(await change(3)).toStrictEqual({ matchedCount: 0 });
          expect(await h.stored()).toStrictEqual(rows.map(asStored));
        }
      });

      // The exact shape's stored-null row (recording 530: a rival sets the
      // generation to null after the read found 3).
      it('at generation 3 matches no generation stored as null', async () => {
        const rows = twinAndTarget({ session_version: null });
        await h.store(rows);
        expect(await change(3)).toStrictEqual({ matchedCount: 0 });
        expect(await h.stored()).toStrictEqual(rows.map(asStored));
      });

      it('matches nothing for an id no account has', async () => {
        const rows = twinAndTarget();
        await h.store(rows);
        expect(await change(3, UNKNOWN_HEX)).toStrictEqual({ matchedCount: 0 });
        expect(await h.stored()).toStrictEqual(rows.map(asStored));
      });

      it('sets a hash on an account stored without one', async () => {
        const rows = [
          twinAndTarget()[0],
          without(account(2), 'password') as SeedAccount,
        ];
        await h.store(rows);
        expect(await change(3)).toStrictEqual({ matchedCount: 1 });
        expect((await h.stored())[1]).toStrictEqual(changed(rows[1], 4));
      });

      it('commits nothing when the run fails after the write', async () => {
        const rows = twinAndTarget();
        await h.store(rows);
        const failure = new Error('the next write of the run failed');
        const error = await failureOf(() =>
          h.transactions().run(async (tx) => {
            await h.port().changeAdminPassword(
              {
                id: accountHex(2),
                sessionVersion: 3,
                passwordHash: 'synthetic-hash-new',
              },
              tx,
            );
            throw failure;
          }),
        );
        expect(error).toBe(failure);
        expect(await h.stored()).toStrictEqual(rows.map(asStored));
      });

      it('rejects a text that is not an id, and writes nothing', async () => {
        const rows = twinAndTarget();
        await h.store(rows);
        const error = await failureOf(() => change(3, 'not-an-id'));
        expect(error).not.toBe(ANSWERED);
        expect(h.isStoreDownError(error)).toBe(false);
        expect(await h.stored()).toStrictEqual(rows.map(asStored));
        expect(
          await h.port().findAdminWithPasswordById(accountHex(2)),
        ).toStrictEqual(readWithHash(rows[1]));
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h.transactions().run((tx) =>
            h.brokenPort().changeAdminPassword(
              {
                id: accountHex(2),
                sessionVersion: 3,
                passwordHash: 'synthetic-hash-new',
              },
              tx,
            ),
          ),
        );
      });
    });

    describe('findAdminLabels', () => {
      const byId = (rows: Array<Record<string, unknown>>) =>
        [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));
      /** A row as the labels read answers it: as stored, three fields only. */
      const label = (row: SeedAccount) => {
        const out: Record<string, unknown> = { _id: h.idOf(row._id) };
        if ('email' in row) out.email = row.email;
        if ('username' in row) out.username = row.username;
        return out;
      };
      // Account 15 matches no text and is stored first. Account 10 is named by
      // its id only, 11 by its email only, 12 by its username only, 13 (no
      // email) by its username in the first test only, and 16 (no username,
      // an email no text names) by nothing. The unique email index holds one
      // row without an email, so 13 is the email branches' row without the
      // field and 16 the username branches': each read shape (a text that is
      // an id, and none) has a test that names neither.
      const saverRows = (): SeedAccount[] => [
        account(15, {
          email: 'unrelated@example.invalid',
          username: 'unrelated_admin',
        }),
        account(10, {
          email: 'label-by-id@example.invalid',
          username: 'Label By Id',
        }),
        account(11, {
          email: 'label-by-email@example.invalid',
          username: 'Label By Email',
        }),
        account(12, {
          email: 'label-by-username@example.invalid',
          username: 'label_by_username',
        }),
        without(
          account(13, { username: 'no_email_saver' }),
          'email',
        ) as SeedAccount,
        without(account(16), 'username') as SeedAccount,
      ];

      it('matches each text by id, by email or by username, three fields only, as stored', async () => {
        const rows = saverRows();
        await h.store(rows);
        const found = await h
          .port()
          .findAdminLabels([
            accountHex(10),
            'label-by-email@example.invalid',
            'label_by_username',
            'no_email_saver',
          ]);
        expectPlainRow(found);
        expect(byId(found)).toStrictEqual(
          byId([
            label(rows[1]),
            label(rows[2]),
            label(rows[3]),
            label(rows[4]),
          ]),
        );
      });

      it('with a text that is an id, matches no account through a field it lacks', async () => {
        const rows = saverRows();
        await h.store(rows);
        expect(
          byId(
            await h
              .port()
              .findAdminLabels([
                accountHex(10),
                'label-by-email@example.invalid',
                'label_by_username',
              ]),
          ),
        ).toStrictEqual(byId([label(rows[1]), label(rows[2]), label(rows[3])]));
      });

      it('with no text that is an id, matches by email and username only', async () => {
        const rows = saverRows();
        await h.store(rows);
        expect(
          byId(
            await h
              .port()
              .findAdminLabels([
                'label-by-email@example.invalid',
                'Label By Id',
              ]),
          ),
        ).toStrictEqual(byId([label(rows[2]), label(rows[1])]));
      });

      it('answers values as stored, with no default and no cast', async () => {
        const rows = [account(17, { email: 42, username: 'number_email' })];
        await h.store(rows);
        expect(await h.port().findAdminLabels(['number_email'])).toStrictEqual([
          label(rows[0]),
        ]);
      });

      it('answers an empty list when no text matches', async () => {
        await h.store(saverRows());
        expect(
          await h.port().findAdminLabels(['nobody@example.invalid']),
        ).toStrictEqual([]);
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h.brokenPort().findAdminLabels(['label_by_username']),
        );
      });
    });
  });
}
