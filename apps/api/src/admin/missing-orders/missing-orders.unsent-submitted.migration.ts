import mongoose from 'mongoose';
/**
 * One-time fix. The old "Assign me" set a claim to `under_review` without
 * sending it to the partner. `under_review` now means Submitted, so those
 * claims read as sent with no record of who sent them. This moves them back to
 * New (`pending`) so admin sends them for real.
 *
 * A claim with a Submit record (`partner_submitted_at`) is never touched.
 * Legacy `investigating` reads as `under_review` (Submitted) everywhere, so it
 * is included. The customer sees "Pending" either way.
 */

/**
 * Submitted-looking, never sent: `partner_submitted_at` null or missing. The
 * read-only post-release check (#2877) counts with this same filter.
 */
export const UNSENT_SUBMITTED_FILTER = {
  status: mongoose.trusted({ $in: ['under_review', 'investigating'] }),
  partner_submitted_at: null,
};

export interface UnsentSubmittedClaimsCollection {
  find(
    filter: Record<string, unknown>,
    options: { projection: Record<string, 1> },
  ): { toArray(): Promise<Array<{ _id: unknown; status?: unknown }>> };
  updateMany(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<{ matchedCount: number; modifiedCount: number }>;
}

export interface UnsentSubmittedReport {
  apply: boolean;
  matched: number;
  moved: number;
  /** The rollback set: each claim found, with the status it had before. */
  affected: Array<{ id: string; previous_status: string }>;
}

export async function moveUnsentSubmittedClaimsToNew(
  collection: UnsentSubmittedClaimsCollection,
  options: { apply: boolean; now?: Date },
): Promise<UnsentSubmittedReport> {
  const rows = await collection
    .find(UNSENT_SUBMITTED_FILTER, { projection: { _id: 1, status: 1 } })
    .toArray();
  const affected = rows.map((row) => ({
    id: String(row._id),
    previous_status: String(row.status),
  }));
  if (!options.apply || rows.length === 0) {
    return { apply: options.apply, matched: rows.length, moved: 0, affected };
  }

  // The filter is repeated so a claim submitted since the count stays put.
  const result = await collection.updateMany(
    {
      ...UNSENT_SUBMITTED_FILTER,
      _id: mongoose.trusted({ $in: rows.map((row) => row._id) }),
    },
    { $set: { status: 'pending', updatedAt: options.now ?? new Date() } },
  );
  return {
    apply: true,
    matched: rows.length,
    moved: result.modifiedCount,
    affected,
  };
}

/**
 * Hosts + database from the URI, credentials stripped, so the target can be
 * printed and confirmed without leaking a password. Same parser as the other
 * migrate-* scripts.
 */
function sanitizedMongoTarget(uri: string): {
  hosts: string;
  database: string | null;
} {
  const match = /^mongodb(?:\+srv)?:\/\/([^/?]+)(?:\/([^?]*))?(?:\?.*)?$/i.exec(
    uri.trim(),
  );
  if (!match) throw new Error('MONGO_URI is not a valid MongoDB URI.');
  const hosts = match[1].slice(match[1].lastIndexOf('@') + 1).toLowerCase();
  const database = match[2] ? decodeURIComponent(match[2]).trim() : '';
  return { hosts, database: database || null };
}

/**
 * Counting is the default. Moving needs `--apply` AND
 * `--confirm-target=<hosts>/<database>` naming the database the URI points at,
 * so a run against the wrong cluster refuses instead of writing.
 */
export function unsentSubmittedRunOptions(
  argv: readonly string[],
  uri: string,
): { apply: boolean; target: string } {
  const apply = argv.includes('--apply');
  if (apply && argv.includes('--dry-run')) {
    throw new Error('Choose --apply or --dry-run, not both.');
  }
  const { hosts, database } = sanitizedMongoTarget(uri);
  const target = `${hosts}/${database ?? 'test'}`;
  if (!apply) return { apply, target };
  if (!database) {
    throw new Error(
      'Apply requires MONGO_URI to include an explicit database name; an implicit MongoDB default is not safe.',
    );
  }
  const confirmed = argv
    .find((value) => value.startsWith('--confirm-target='))
    ?.slice('--confirm-target='.length);
  if (confirmed !== target) {
    throw new Error(`Apply requires --confirm-target=${target}.`);
  }
  return { apply, target };
}
