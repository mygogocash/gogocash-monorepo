import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionPort } from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { AdminRolesPort } from './admin-roles.port';

/**
 * The contract every `AdminRolesPort` adapter keeps (#6402 Part 18). The
 * MongoDB adapter runs it on a real replica set and on an in-memory stand-in
 * for its models and connection (CI); a later store runs the same suite.
 *
 * Every read and write meets a decoy stored BEFORE the wanted row, so a call
 * that lost its id condition meets the decoy first (natural order). Every
 * call that is for custom roles only meets a built-in stored under the id it
 * is asked about, so a call that lost `system: false` answers, writes or
 * deletes the built-in. The list meets its rows stored out of id order. Reads
 * answer rows as stored, compared whole with their types (the store's id as
 * the harness names it, dates as Dates). Each write inside a run is undone
 * when the run fails after it, and a duplicate it meets ends the run with
 * `DuplicateKeyError` after one attempt, also when the run's work swallows
 * it. A store failure is a rejection from every method, never a null, a
 * false, an empty list or a count.
 */
export type SeedRole = { _id: string } & Record<string, unknown>;
export type SeedAccount = { _id: string } & Record<string, unknown>;

export interface AdminRolesContractHarness {
  port(): AdminRolesPort;
  /** Runs work in a transaction of the same store. */
  transactions(): TransactionPort;
  /** Empties the catalog and the admin accounts (the unique id fence stays). */
  reset(): Promise<void>;
  /** Stores catalog rows outside the port, as given (`_id` as 24 hex digits), in order. */
  storeRoles(rows: SeedRole[]): Promise<void>;
  /** Stores admin accounts outside the port, as given, in order. */
  storeAccounts(rows: SeedAccount[]): Promise<void>;
  /** Every catalog row as stored, in stored order, `_id` the store's own id. */
  storedRoles(): Promise<Array<Record<string, unknown>>>;
  /** The store's id for 24 hex digits (an ObjectId on MongoDB). */
  idOf(hex: string): unknown;
  /** A port whose store fails every read and every write. */
  brokenPort(): AdminRolesPort;
  /** True only for the broken store's own failure, never for another error. */
  isStoreDownError(error: unknown): boolean;
  /** Optional Postgres flag: omit Mongoose `__v` on returned/stored rows. */
  readonly omitVersion?: boolean;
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

/** Row `n`'s id: 24 hex digits, `18ac` then the counter. */
const rowHex = (n: number) => `18ac${n.toString(16).padStart(20, '0')}`;

const SEEDED = new Date('2099-11-01T05:00:00.000Z');
/** The clock the contract runs at: what a write stamps. */
const CONTRACT_NOW = new Date('2099-11-18T05:00:00.000Z');

/** The catalog fields every write is compared on. */
const CATALOG_FIELDS = [
  'roleId',
  'label',
  'description',
  'system',
  'permissions',
] as const;

/** A custom role as stored. */
function custom(
  n: number,
  roleId: string,
  row: Record<string, unknown> = {},
): SeedRole {
  return {
    _id: rowHex(n),
    roleId,
    label: `Synthetic Role ${n}`,
    description: `Custom role ${n}`,
    system: false,
    permissions: ['offers:edit'],
    createdAt: SEEDED,
    updatedAt: SEEDED,
    __v: 0,
    ...row,
  };
}

/** A built-in role as the boot seed stores it. */
function builtIn(
  n: number,
  roleId: string,
  row: Record<string, unknown> = {},
): SeedRole {
  return custom(n, roleId, {
    label: `Built-in ${n}`,
    description: `Built-in role ${n}`,
    system: true,
    permissions: ['dashboard:view'],
    ...row,
  });
}

/**
 * The catalog the reads meet: a custom decoy stored first (`aa_decoy`), the
 * wanted custom role (`ops_lead`), and a built-in stored under the id the
 * custom-only calls are asked about (`qa_builtin`).
 */
function catalog(): SeedRole[] {
  return [
    custom(1, 'aa_decoy', { label: 'Decoy Role' }),
    custom(2, 'ops_lead', {
      label: 'Ops Lead',
      permissions: ['offers:edit', 'members:view'],
    }),
    builtIn(3, 'qa_builtin'),
  ];
}

/** Admin account `n` as stored, with `row` over the defaults. */
function account(n: number, row: Record<string, unknown> = {}): SeedAccount {
  return {
    _id: rowHex(100 + n),
    username: `Synthetic Admin ${n}`,
    email: `admin-${n}@example.invalid`,
    role: 'superadmin',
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

const byGroup = (
  rows: ReadonlyArray<{ _id?: string | null; count?: number }>,
) =>
  [...rows].sort((a, b) =>
    String(a._id ?? '').localeCompare(String(b._id ?? '')),
  );

export function describeAdminRolesPortContract(
  name: string,
  makeHarness: () => AdminRolesContractHarness,
): void {
  describe(`AdminRolesPort contract: ${name}`, () => {
    let h: AdminRolesContractHarness;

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

    /** A stored row as a read answers it: whole, the id the store's own. */
    const asStored = (row: SeedRole): Record<string, unknown> => {
      const base: Record<string, unknown> = { ...row, _id: h.idOf(row._id) };
      if (!h.omitVersion) return base;
      const { __v: _omit, ...rest } = base;
      return rest;
    };
    /** The catalog fields of every stored row, in stored order. */
    const storedCatalog = async () =>
      (await h.storedRoles()).map((row) => pick(row, CATALOG_FIELDS));
    const catalogOf = (rows: SeedRole[]) =>
      rows.map((row) => pick(row, CATALOG_FIELDS));

    const expectStoreDown = async (call: () => unknown) => {
      const error = await failureOf(call);
      expect(error).not.toBe(ANSWERED);
      expect(h.isStoreDownError(error)).toBe(true);
    };

    /** Runs `work` in a run that fails after it; answers the run's failure. */
    const failAfter = async (work: (tx: never) => Promise<unknown>) => {
      const failure = new Error('the next write of the run failed');
      const error = await failureOf(() =>
        h.transactions().run(async (tx) => {
          await work(tx as never);
          throw failure;
        }),
      );
      expect(error).toBe(failure);
    };

    describe('upsertBuiltInRole', () => {
      const SEED = {
        roleId: 'qa_builtin',
        label: 'QA Built-in',
        description: 'Seeded by the boot',
        permissions: ['dashboard:view', 'offers:view'],
      };

      it('adds the built-in when no row holds its id, and changes no other row', async () => {
        const rows = [custom(1, 'aa_decoy'), custom(2, 'ops_lead')];
        await h.storeRoles(rows);
        await h.port().upsertBuiltInRole(SEED);
        expect(await storedCatalog()).toStrictEqual([
          ...catalogOf(rows),
          { ...SEED, system: true },
        ]);
      });

      it('overwrites the label, description and permissions of the row of that id, and only that row', async () => {
        const rows = catalog();
        await h.storeRoles(rows);
        await h.port().upsertBuiltInRole(SEED);
        expect(await storedCatalog()).toStrictEqual([
          ...catalogOf(rows.slice(0, 2)),
          { ...SEED, system: true },
        ]);
      });

      it('makes a custom role stored under that id a built-in', async () => {
        const rows = [custom(1, 'aa_decoy'), custom(2, 'qa_builtin')];
        await h.storeRoles(rows);
        await h.port().upsertBuiltInRole(SEED);
        expect(await storedCatalog()).toStrictEqual([
          ...catalogOf(rows.slice(0, 1)),
          { ...SEED, system: true },
        ]);
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() => h.brokenPort().upsertBuiltInRole(SEED));
      });
    });

    describe('listRoles', () => {
      it('answers every row, built-in and custom, as stored, by role id ascending', async () => {
        const rows = [
          custom(1, 'zz_last'),
          builtIn(2, 'mm_builtin'),
          custom(3, 'aa_first', { description: '' }),
          custom(4, 'mm_custom', { permissions: [] }),
        ];
        await h.storeRoles(rows);
        const listed = await h.port().listRoles();
        expectPlainRow(listed);
        expect(listed).toStrictEqual(
          [rows[2], rows[1], rows[3], rows[0]].map(asStored),
        );
      });

      it('answers an empty list for an empty catalog', async () => {
        expect(await h.port().listRoles()).toStrictEqual([]);
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() => h.brokenPort().listRoles());
      });
    });

    describe('findCustomRole', () => {
      it('answers the custom role of that id, as stored', async () => {
        const rows = catalog();
        await h.storeRoles(rows);
        const found = await h.port().findCustomRole('ops_lead');
        expectPlainRow(found);
        expect(found).toStrictEqual(asStored(rows[1]));
      });

      it('answers null for a built-in of that id and for an id no row holds', async () => {
        await h.storeRoles(catalog());
        expect(await h.port().findCustomRole('qa_builtin')).toBeNull();
        expect(await h.port().findCustomRole('nobody')).toBeNull();
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() => h.brokenPort().findCustomRole('ops_lead'));
      });
    });

    describe('customRoleExists', () => {
      it('is true for a custom role of that id', async () => {
        await h.storeRoles(catalog());
        expect(await h.port().customRoleExists('ops_lead')).toBe(true);
      });

      it('is false for a built-in of that id and for an id no row holds', async () => {
        await h.storeRoles(catalog());
        expect(await h.port().customRoleExists('qa_builtin')).toBe(false);
        expect(await h.port().customRoleExists('nobody')).toBe(false);
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h.brokenPort().customRoleExists('ops_lead'),
        );
      });
    });

    describe('findRole', () => {
      it('answers the row of that id, custom or built-in, as stored', async () => {
        const rows = catalog();
        await h.storeRoles(rows);
        expect(await h.port().findRole('ops_lead')).toStrictEqual(
          asStored(rows[1]),
        );
        const builtInRow = await h.port().findRole('qa_builtin');
        expectPlainRow(builtInRow);
        expect(builtInRow).toStrictEqual(asStored(rows[2]));
      });

      it('answers null for an id no row holds', async () => {
        await h.storeRoles(catalog());
        expect(await h.port().findRole('nobody')).toBeNull();
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() => h.brokenPort().findRole('ops_lead'));
      });
    });

    describe('listRoleLabels', () => {
      it('answers the id and label of every row, built-in and custom, and no other field', async () => {
        const rows = catalog();
        await h.storeRoles(rows);
        const labels = await h.port().listRoleLabels();
        expectPlainRow(labels);
        expect(
          [...labels].sort((a, b) => a.roleId.localeCompare(b.roleId)),
        ).toStrictEqual(
          [rows[0], rows[1], rows[2]].map((row) => ({
            _id: h.idOf(row._id),
            roleId: row.roleId,
            label: row.label,
          })),
        );
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() => h.brokenPort().listRoleLabels());
      });
    });

    describe('roleIdTaken', () => {
      it('is true for an id a custom role or a built-in holds, and false for one no row holds', async () => {
        await h.storeRoles(catalog());
        expect(await h.port().roleIdTaken('ops_lead')).toBe(true);
        expect(await h.port().roleIdTaken('qa_builtin')).toBe(true);
        expect(await h.port().roleIdTaken('nobody')).toBe(false);
      });

      it('is false on an empty catalog', async () => {
        expect(await h.port().roleIdTaken('ops_lead')).toBe(false);
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() => h.brokenPort().roleIdTaken('ops_lead'));
      });
    });

    describe('insertCustomRole', () => {
      const NEW = {
        roleId: 'qa_lead',
        label: 'QA Lead',
        description: 'Checks the catalogue',
        permissions: ['offers:edit', 'members:view'],
      };
      const insert = (role = NEW) =>
        h.transactions().run((tx) => h.port().insertCustomRole(role, tx));

      it('adds the role as a custom role, after the rows stored before it', async () => {
        const rows = catalog();
        await h.storeRoles(rows);
        await insert();
        expect(await storedCatalog()).toStrictEqual([
          ...catalogOf(rows),
          { ...NEW, system: false },
        ]);
        expect(await h.port().findCustomRole('qa_lead')).toMatchObject({
          ...NEW,
          system: false,
        });
      });

      it('commits nothing when the run fails after the write', async () => {
        const rows = catalog();
        await h.storeRoles(rows);
        await failAfter((tx) => h.port().insertCustomRole(NEW, tx));
        expect(await storedCatalog()).toStrictEqual(catalogOf(rows));
      });

      it('ends the run with DuplicateKeyError for an id a custom role or a built-in holds, and stores nothing', async () => {
        const rows = catalog();
        await h.storeRoles(rows);
        for (const roleId of ['ops_lead', 'qa_builtin']) {
          const error = await failureOf(() => insert({ ...NEW, roleId }));
          expect(error).toBeInstanceOf(DuplicateKeyError);
          expect(await storedCatalog()).toStrictEqual(catalogOf(rows));
        }
      });

      it('ends the run after one attempt when its work swallows the duplicate, and commits nothing of it', async () => {
        const rows = catalog();
        await h.storeRoles(rows);
        let attempts = 0;
        const seen: unknown[] = [];
        const error = await failureOf(() =>
          h.transactions().run(async (tx) => {
            attempts += 1;
            await h
              .port()
              .insertCustomRole({ ...NEW, roleId: 'zz_first_of_the_run' }, tx);
            try {
              await h
                .port()
                .insertCustomRole({ ...NEW, roleId: 'ops_lead' }, tx);
            } catch (caught) {
              seen.push(caught);
            }
          }),
        );
        expect(seen).toHaveLength(1);
        expect(seen[0]).toBeInstanceOf(DuplicateKeyError);
        expect(error).toBeInstanceOf(DuplicateKeyError);
        expect(attempts).toBe(1);
        expect(await storedCatalog()).toStrictEqual(catalogOf(rows));
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h
            .transactions()
            .run((tx) => h.brokenPort().insertCustomRole(NEW, tx)),
        );
      });
    });

    describe('updateCustomRole', () => {
      const update = (
        roleId: string,
        patch: Record<string, unknown> = { label: 'Ops Head' },
      ) =>
        h
          .transactions()
          .run((tx) => h.port().updateCustomRole(roleId, patch, tx));

      it("sets the patch's fields on that custom role only, and answers the row after the write", async () => {
        const rows = catalog();
        await h.storeRoles(rows);
        const updated = await update('ops_lead');
        expectPlainRow(updated);
        expect(updated).toStrictEqual({
          ...asStored(rows[1]),
          label: 'Ops Head',
          updatedAt: CONTRACT_NOW,
        });
        expect(await storedCatalog()).toStrictEqual([
          ...catalogOf([rows[0]]),
          { ...pick(rows[1], CATALOG_FIELDS), label: 'Ops Head' },
          ...catalogOf([rows[2]]),
        ]);
      });

      it('writes only the fields the patch holds: a description and permissions keep the label', async () => {
        const rows = catalog();
        await h.storeRoles(rows);
        const patch = {
          description: 'Runs the ops desk',
          permissions: ['members:view'],
        };
        expect(await update('ops_lead', patch)).toMatchObject({
          roleId: 'ops_lead',
          label: 'Ops Lead',
          ...patch,
        });
        expect((await storedCatalog())[1]).toStrictEqual({
          ...pick(rows[1], CATALOG_FIELDS),
          ...patch,
        });
      });

      it('answers null and writes nothing for a built-in of that id or an id no row holds', async () => {
        const rows = catalog();
        await h.storeRoles(rows);
        expect(await update('qa_builtin')).toBeNull();
        expect(await update('nobody')).toBeNull();
        expect(await storedCatalog()).toStrictEqual(catalogOf(rows));
      });

      it('commits nothing when the run fails after the write', async () => {
        const rows = catalog();
        await h.storeRoles(rows);
        await failAfter((tx) =>
          h.port().updateCustomRole('ops_lead', { label: 'Ops Head' }, tx),
        );
        expect(await storedCatalog()).toStrictEqual(catalogOf(rows));
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h
            .transactions()
            .run((tx) =>
              h
                .brokenPort()
                .updateCustomRole('ops_lead', { label: 'Ops Head' }, tx),
            ),
        );
      });
    });

    describe('deleteCustomRole', () => {
      const remove = (roleId: string) =>
        h.transactions().run((tx) => h.port().deleteCustomRole(roleId, tx));

      it('deletes that custom role only, and answers true', async () => {
        const rows = catalog();
        await h.storeRoles(rows);
        expect(await remove('ops_lead')).toBe(true);
        expect(await storedCatalog()).toStrictEqual(
          catalogOf([rows[0], rows[2]]),
        );
      });

      it('answers false and keeps every row for a built-in of that id or an id no row holds', async () => {
        const rows = catalog();
        await h.storeRoles(rows);
        expect(await remove('qa_builtin')).toBe(false);
        expect(await remove('nobody')).toBe(false);
        expect(await storedCatalog()).toStrictEqual(catalogOf(rows));
      });

      it('commits nothing when the run fails after the write', async () => {
        const rows = catalog();
        await h.storeRoles(rows);
        await failAfter((tx) => h.port().deleteCustomRole('ops_lead', tx));
        expect(await storedCatalog()).toStrictEqual(catalogOf(rows));
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() =>
          h
            .transactions()
            .run((tx) => h.brokenPort().deleteCustomRole('ops_lead', tx)),
        );
      });
    });

    describe('countHoldersByRole', () => {
      it('counts the admin accounts by their stored role, an account with no role or a null one under null', async () => {
        const accounts = [
          account(1),
          account(2, { role: 'viewer' }),
          account(3),
          account(4, { role: null }),
          account(5, { role: 'ops_lead' }),
          account(6),
        ];
        delete accounts[2].role;
        await h.storeAccounts(accounts);
        const counts = await h.port().countHoldersByRole();
        expectPlainRow(counts);
        expect(byGroup(counts)).toStrictEqual(
          byGroup([
            { _id: null, count: 2 },
            { _id: 'ops_lead', count: 1 },
            { _id: 'superadmin', count: 2 },
            { _id: 'viewer', count: 1 },
          ]),
        );
      });

      it('answers no groups when no account is stored', async () => {
        expect(await h.port().countHoldersByRole()).toStrictEqual([]);
      });

      it('rejects when the store is down', async () => {
        await expectStoreDown(() => h.brokenPort().countHoldersByRole());
      });
    });
  });
}
