import {
  migrateAdminRoles,
  type AdminRoleBackfillCollection,
  type AdminRoleRow,
} from './admin-role-backfill.migration';
import { roleHasAccess, type AdminRole } from './schemas/user-admin.schema';

const TIERS: AdminRole[] = ['viewer', 'support', 'approver', 'superadmin'];

/** In-memory stand-in, so this runs in CI with no Mongo. */
function fakeCollection(rows: AdminRoleRow[]): AdminRoleBackfillCollection & {
  rows: AdminRoleRow[];
} {
  const store = rows.map((r) => ({ ...r }));
  return {
    rows: store,
    find: () => ({
      toArray: () => Promise.resolve(store.map((r) => ({ ...r }))),
    }),
    updateOne: (filter, update) => {
      const row = store.find((r) => r._id === filter._id);
      if (row) row.role = update.$set.role;
      return Promise.resolve({ modifiedCount: row ? 1 : 0 });
    },
  };
}

describe('admin role backfill migration', () => {
  const rows = (): AdminRoleRow[] => [
    { _id: 'a', email: 'root@x.test', role: 'superadmin' },
    { _id: 'b', email: 'nobody@x.test' }, // role absent — the production case
    { _id: 'c', email: 'null@x.test', role: null },
    { _id: 'd', email: 'ui1@x.test', role: 'super_admin' },
    { _id: 'e', email: 'ui2@x.test', role: 'admin' },
    { _id: 'f', email: 'ui3@x.test', role: 'editor' },
  ];

  it('counts without writing when apply is false', async () => {
    const col = fakeCollection(rows());
    const report = await migrateAdminRoles(col, { apply: false });

    expect(report.applied).toBe(false);
    expect(report.modified).toBe(0);
    expect(report.missing_role).toBe(2); // absent + explicit null
    expect(report.legacy_vocabulary).toBe(3);
    expect(report.already_canonical).toBe(1);
    // Nothing touched.
    expect(col.rows.find((r) => r._id === 'b')?.role).toBeUndefined();
    expect(col.rows.find((r) => r._id === 'e')?.role).toBe('admin');
  });

  it('gives a role to rows that have none, matching the schema default', async () => {
    const col = fakeCollection(rows());
    await migrateAdminRoles(col, { apply: true });

    expect(col.rows.find((r) => r._id === 'b')?.role).toBe('viewer');
    expect(col.rows.find((r) => r._id === 'c')?.role).toBe('viewer');
  });

  it('folds the admin-UI vocabulary onto the API vocabulary', async () => {
    const col = fakeCollection(rows());
    await migrateAdminRoles(col, { apply: true });

    expect(col.rows.find((r) => r._id === 'd')?.role).toBe('superadmin');
    expect(col.rows.find((r) => r._id === 'e')?.role).toBe('approver');
    expect(col.rows.find((r) => r._id === 'f')?.role).toBe('support');
  });

  /**
   * THE SAFETY PROPERTY, and the reason this migration is safe to run against
   * live admin accounts at all.
   *
   * `roleHasAccess` already applies exactly these two transformations on every
   * request — a missing role resolves to `viewer`, and the UI vocabulary is
   * mapped through `UI_ROLE_TO_API`. So persisting them changes what is STORED
   * without changing what is GRANTED. Asserted per row against every tier
   * rather than argued, because "it should be equivalent" is precisely the
   * claim a migration must not take on faith.
   */
  it('grants nobody more or less access than before, for every row and every tier', async () => {
    const before = rows();
    const col = fakeCollection(before);
    await migrateAdminRoles(col, { apply: true });

    for (const original of before) {
      const after = col.rows.find((r) => r._id === original._id);
      for (const tier of TIERS) {
        expect({
          id: original._id,
          tier,
          allowed: roleHasAccess(after?.role as string, tier),
        }).toEqual({
          id: original._id,
          tier,
          allowed: roleHasAccess(original.role as string, tier),
        });
      }
    }
  });

  it('is idempotent: a second run finds nothing left to do', async () => {
    const col = fakeCollection(rows());
    await migrateAdminRoles(col, { apply: true });

    const second = await migrateAdminRoles(col, { apply: true });

    expect(second.modified).toBe(0);
    expect(second.residual).toBe(0);
    expect(second.already_canonical).toBe(6);
  });

  /**
   * An unrecognised role is NOT quietly coerced to `viewer`. It means the enum
   * and the data have diverged, which a human has to look at — silently
   * rewriting it would destroy the evidence and could demote a real operator.
   * It is reported and left alone, and because it is left alone it keeps
   * `residual` above zero, which blocks the contract phase.
   */
  it('refuses to guess at an unrecognised role, and blocks the contract phase', async () => {
    const col = fakeCollection([
      { _id: 'x', email: 'weird@x.test', role: 'wizard' },
    ]);

    const report = await migrateAdminRoles(col, { apply: true });

    expect(report.invalid).toBe(1);
    expect(report.modified).toBe(0);
    expect(report.residual).toBe(1);
    expect(col.rows[0].role).toBe('wizard');
  });

  it('records a rollback set naming what each row was changed from', async () => {
    const col = fakeCollection(rows());
    const report = await migrateAdminRoles(col, { apply: true });

    expect(report.preimage).toEqual(
      expect.arrayContaining([
        { _id: 'e', from: 'admin', to: 'approver' },
        { _id: 'b', from: null, to: 'viewer' },
      ]),
    );
    // Untouched rows must not appear, or the rollback would rewrite them.
    expect(report.preimage.map((p) => p._id)).not.toContain('a');
  });
});
