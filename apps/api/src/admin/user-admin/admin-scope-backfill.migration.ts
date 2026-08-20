import type { AdminGeoScope } from '../scope/admin-geo-scope';

/**
 * Expand-phase backfill: write an explicit HQ scope onto every admin that
 * still lacks one. Read-time already treats a missing field as HQ, so this
 * only changes what is stored.
 */
const DEFAULT_HQ_SCOPE: AdminGeoScope = { kind: 'hq' };

export type AdminScopeRow = {
  _id: unknown;
  scope?: unknown;
};

export type AdminScopeBackfillCollection = {
  find(filter?: Record<string, unknown>): {
    toArray(): Promise<AdminScopeRow[]>;
  };
  updateOne(
    filter: { _id: unknown },
    update: { $set: { scope: AdminGeoScope } },
  ): Promise<{ modifiedCount?: number }>;
};

export type AdminScopeBackfillReport = {
  scanned: number;
  missing_scope: number;
  already_set: number;
  modified: number;
  applied: boolean;
};

function hasScope(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    typeof (value as { kind?: unknown }).kind === 'string'
  );
}

export async function migrateAdminScopes(
  collection: AdminScopeBackfillCollection,
  options: { apply: boolean },
): Promise<AdminScopeBackfillReport> {
  const rows = await collection.find({}).toArray();
  const missing = rows.filter((row) => !hasScope(row.scope));
  if (!options.apply) {
    return {
      scanned: rows.length,
      missing_scope: missing.length,
      already_set: rows.length - missing.length,
      modified: 0,
      applied: false,
    };
  }
  let modified = 0;
  for (const row of missing) {
    const result = await collection.updateOne(
      { _id: row._id },
      { $set: { scope: DEFAULT_HQ_SCOPE } },
    );
    if ((result?.modifiedCount ?? 0) > 0) modified += 1;
  }
  return {
    scanned: rows.length,
    missing_scope: missing.length,
    already_set: rows.length - missing.length,
    modified,
    applied: true,
  };
}
