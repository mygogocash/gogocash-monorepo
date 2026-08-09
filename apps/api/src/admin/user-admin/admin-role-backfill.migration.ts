import type { AdminRole } from './schemas/user-admin.schema';

/**
 * Backfill: give every admin row an explicit role, written in ONE vocabulary.
 *
 * Today `role` is `required: false` and its enum accepts two vocabularies at
 * once — the API tiers (viewer/support/approver/superadmin) and the admin-UI
 * spellings (viewer/editor/admin/super_admin) that invited accounts are created
 * with. `roleHasAccess` papers over both on every request: a missing role
 * resolves to `viewer`, and the UI spellings are mapped through
 * `UI_ROLE_TO_API`.
 *
 * WHY THIS IS SAFE TO RUN AGAINST LIVE ADMIN ACCOUNTS. This migration writes
 * exactly the two transformations the read path already performs, so it changes
 * what is STORED without changing what is GRANTED. That is not an argument to
 * be taken on trust — admin-role-backfill.migration.spec.ts asserts it per row
 * against all four tiers, comparing `roleHasAccess` before and after.
 *
 * Sequencing (the repo's expand -> backfill -> contract rule):
 *   1. EXPAND   — `role` optional, enum accepts both vocabularies, default
 *                 'viewer'. Already shipped; this is today's schema.
 *   2. BACKFILL — this migration.
 *   3. CONTRACT — only once `residual` reads 0, narrow the schema to
 *                 `required: true` with the four API tiers, and delete
 *                 `UI_ROLE_TO_API` along with the read-time normalisation.
 *
 * The contract step is what actually buys something: while a role can be absent
 * or spelled two ways, every consumer has to normalise, and any consumer that
 * forgets silently treats an admin as a viewer — or, if the fallback were ever
 * written the other way round, as a superadmin.
 *
 * An unrecognised role is deliberately NOT coerced. See `invalid` below.
 */

const UI_TO_API: Record<string, AdminRole> = {
  super_admin: 'superadmin',
  admin: 'approver',
  editor: 'support',
  viewer: 'viewer',
};

const CANONICAL: readonly AdminRole[] = [
  'viewer',
  'support',
  'approver',
  'superadmin',
];

/** Matches the schema default, and what `roleHasAccess` resolves absence to. */
const DEFAULT_ROLE: AdminRole = 'viewer';

export type AdminRoleRow = {
  _id: unknown;
  email?: string;
  role?: unknown;
};

/**
 * Duck-typed so the spec can pass an in-memory fake and run in CI with no
 * Mongo, matching the other migrations in this repo.
 */
export type AdminRoleBackfillCollection = {
  find(filter?: Record<string, unknown>): {
    toArray(): Promise<AdminRoleRow[]>;
  };
  updateOne(
    filter: { _id: unknown },
    update: { $set: { role: AdminRole } },
  ): Promise<{ modifiedCount?: number }>;
};

export type AdminRolePreimage = {
  _id: unknown;
  from: string | null;
  to: AdminRole;
};

export type AdminRoleBackfillReport = {
  scanned: number;
  /** Absent or null — resolves to `viewer` today. */
  missing_role: number;
  /** Stored in the admin-UI spelling. */
  legacy_vocabulary: number;
  already_canonical: number;
  /**
   * Present, but in neither vocabulary. NOT rewritten: it means the enum and
   * the data have diverged, which a human has to look at. Silently coercing it
   * to `viewer` would destroy the evidence and could demote a real operator.
   * Because these are skipped they keep `residual` above zero, which is what
   * blocks the contract phase until someone resolves them.
   */
  invalid: number;
  invalid_ids: unknown[];
  modified: number;
  applied: boolean;
  /** THE ROLLBACK SET — only rows this run actually rewrote. */
  preimage: AdminRolePreimage[];
  /** Rows still not canonical after the run. Contract phase requires 0. */
  residual: number;
};

function classify(role: unknown):
  | { kind: 'canonical' }
  | { kind: 'missing' | 'legacy'; to: AdminRole }
  | {
      kind: 'invalid';
    } {
  if (role === undefined || role === null || role === '') {
    return { kind: 'missing', to: DEFAULT_ROLE };
  }
  if (typeof role !== 'string') return { kind: 'invalid' };
  if ((CANONICAL as readonly string[]).includes(role)) {
    return { kind: 'canonical' };
  }
  const mapped = UI_TO_API[role];
  if (mapped) return { kind: 'legacy', to: mapped };
  return { kind: 'invalid' };
}

/**
 * Count, then (with `apply`) write. Idempotent: a second run reports
 * `modified: 0` and `residual: 0`.
 */
export async function migrateAdminRoles(
  collection: AdminRoleBackfillCollection,
  options: { apply: boolean },
): Promise<AdminRoleBackfillReport> {
  const { apply } = options;
  const rows = await collection.find({}).toArray();

  let missing = 0;
  let legacy = 0;
  let canonical = 0;
  const invalidIds: unknown[] = [];
  const pending: AdminRolePreimage[] = [];

  for (const row of rows) {
    const verdict = classify(row.role);
    if (verdict.kind === 'canonical') {
      canonical += 1;
      continue;
    }
    if (verdict.kind === 'invalid') {
      invalidIds.push(row._id);
      continue;
    }
    if (verdict.kind === 'missing') missing += 1;
    else legacy += 1;

    pending.push({
      _id: row._id,
      from: typeof row.role === 'string' ? row.role : null,
      to: verdict.to,
    });
  }

  if (!apply) {
    return {
      scanned: rows.length,
      missing_role: missing,
      legacy_vocabulary: legacy,
      already_canonical: canonical,
      invalid: invalidIds.length,
      invalid_ids: invalidIds,
      modified: 0,
      applied: false,
      preimage: [],
      residual: pending.length + invalidIds.length,
    };
  }

  const written: AdminRolePreimage[] = [];
  for (const change of pending) {
    const result = await collection.updateOne(
      { _id: change._id },
      { $set: { role: change.to } },
    );
    // Only rows actually rewritten belong in the rollback set. Including a
    // no-op would make a rollback rewrite a row this run never touched.
    if ((result?.modifiedCount ?? 0) > 0) written.push(change);
  }

  return {
    scanned: rows.length,
    missing_role: missing,
    legacy_vocabulary: legacy,
    already_canonical: canonical,
    invalid: invalidIds.length,
    invalid_ids: invalidIds,
    modified: written.length,
    applied: true,
    preimage: written,
    // Anything not rewritten is still non-canonical. Invalid rows keep this
    // above zero on purpose.
    residual: pending.length - written.length + invalidIds.length,
  };
}
