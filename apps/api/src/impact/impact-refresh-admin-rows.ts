import mongoose from 'mongoose';
import { IMPACT_REFRESH_STORED_FILTER } from './impact-catalogue-refresh';

/**
 * #3111 (review of #4566): before IMPACT_CATALOGUE_REFRESH_ENABLED=1, how many
 * stored Impact programmes the refresh would rewrite although an admin
 * attached them by hand.
 *
 * The admin Impact attach (a pasted Impact click URL, one at a time or from
 * the bulk CSV, `attachImpactTrackingLinkInSession` in brand.service.ts)
 * stores its row with `sync_mode: 'manual'` and `commission_tracking:
 * 'impact'`, and no other path writes that `commission_tracking`. The refresh
 * leaves a manual row alone. But every apply of the Impact CSV seed
 * (`npm run ingest:impact-active:apply`, `impactSeedUpsert`) sets
 * `sync_mode: 'managed'` on each programme it matches by offer id, so a
 * hand-attached row the seed also lists turns managed, and the refresh would
 * replace any partner terms already stored on it (`commissions`).
 *
 * Read only: four counts, never a document, so the report carries no id,
 * name or rate. A database without `offers` is reported as not found, never
 * as zero, so a wrong database cannot pass as "none".
 */

const OFFERS = 'offers';
const COUNT_MAX_TIME_MS = 60_000;

/** The only database calls this count makes. Nothing here writes. */
export type ImpactRefreshAdminRowsDb = {
  listCollections(
    filter: Record<string, never>,
    options: { nameOnly: true },
  ): { toArray(): Promise<Array<{ name: string }>> };
  collection(name: string): {
    countDocuments(
      filter: Record<string, unknown>,
      options: { maxTimeMS: number },
    ): Promise<number>;
  };
};

export type ImpactRefreshAdminRowsReport =
  | { collection: string; found: false }
  | {
      collection: string;
      found: true;
      /** Every stored Impact programme. */
      impact: number;
      /** The programmes the refresh reads (not set to manual sync). */
      refreshed: number;
      /** Of those, programmes the admin attach made: the seed set them to managed. */
      admin_attached: number;
      /** Of those, programmes already holding partner terms (`commissions`). */
      admin_attached_with_terms: number;
    };

export async function countImpactRefreshAdminRows(
  db: ImpactRefreshAdminRowsDb,
): Promise<ImpactRefreshAdminRowsReport> {
  const names = (
    await db.listCollections({}, { nameOnly: true }).toArray()
  ).map((entry) => entry.name);
  if (!names.includes(OFFERS)) return { collection: OFFERS, found: false };

  const offers = db.collection(OFFERS);
  const count = (filter: Record<string, unknown>) =>
    offers.countDocuments(filter, { maxTimeMS: COUNT_MAX_TIME_MS });
  const adminAttached = {
    ...IMPACT_REFRESH_STORED_FILTER,
    commission_tracking: 'impact',
  };
  return {
    collection: OFFERS,
    found: true,
    impact: await count({ source: 'impact' }),
    refreshed: await count({ ...IMPACT_REFRESH_STORED_FILTER }),
    admin_attached: await count(adminAttached),
    admin_attached_with_terms: await count({
      ...adminAttached,
      'commissions.0': mongoose.trusted({ $exists: true }),
    }),
  };
}

/**
 * The one flag: `--confirm-target=<hosts>/<database>` (the script requires
 * it). Anything else, `--apply` and `--dry-run` included, is refused: this
 * count never writes.
 */
export function parseImpactRefreshAdminRowsArgs(argv: readonly string[]): {
  confirmTarget: string | null;
} {
  let confirmTarget: string | null = null;
  for (const arg of argv) {
    if (arg.startsWith('--confirm-target=')) {
      confirmTarget = arg.slice('--confirm-target='.length).trim();
    } else {
      throw new Error(
        `Unknown flag ${arg}. This count never writes, so it takes no --apply, --dry-run or other flag.`,
      );
    }
  }
  return { confirmTarget };
}
