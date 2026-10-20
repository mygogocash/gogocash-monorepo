/**
 * READ-ONLY post-release check for #2877: did the partner syncs actually run
 * in production, and is the #2850 category-integrity latch in place?
 *
 * The crons run on the WORKER only (the API has CRON_ENABLED=false), and none
 * of these jobs writes a run log to the database. What they do write is on the
 * rows they touch, so this reads that evidence:
 *
 *   1. Claims one-time fix (#2833). NOT ON MAIN: the fix and its migration are
 *      only on the archive branch since the 16 Oct 2026 reset. This counts the
 *      `missionorders` it would move (Submitted, never sent to a partner) so
 *      the team can decide whether to port it. Status NOT_ON_MAIN.
 *   2. Daily 05:00 Bangkok multi-link refresh (#2834). NOT ON MAIN either; no
 *      read is made. Status NOT_ON_MAIN.
 *   3. Monthly catalogue sync (1st of the month, 12:00 server time,
 *      `offer/tasksService.ts`) - per partner (Optimise, AccessTrade): rows,
 *      rows synced since the release, failures and their codes, new rows.
 *      AccessTrade's one live row was Lazada TH 520; Optimise had no row.
 *   4. #2850 - the category-integrity latch (`policy_integrity_states`, key
 *      `category-integrity`) must read `ready` at the current migration
 *      version.
 *
 * Env-only items (R2 keys, `R2_TRUSTED_EXTRA_ORIGINS` unset, the worker log
 * lines) cannot be read from the database; the runbook
 * docs/runbooks/post-release-partner-sync-check.md covers them.
 *
 * READ-ONLY: projected finds and counts through a facade, secondary reads,
 * write flags refused. Prints offer ids and names (catalogue data) and counts;
 * no member data.
 *
 * Usage:
 *   MONGO_URI='<read-only uri>' npm run check:post-release-partner-syncs -- \
 *     --since=2026-10-01T00:00:00Z [--json]
 */

import 'dotenv/config';

import { isCashbackAllowedOffer } from '../src/offer/cashback-allowed';
import { MISSION_ORDER_COLLECTION } from '../src/offer/schemas/missing-order.schema';
import {
  CATEGORY_INTEGRITY_MIGRATION_VERSION,
  CATEGORY_INTEGRITY_STATE_KEY,
} from '../src/policy/policy-integrity-fence.service';
import {
  ReadOnlyAuditUsageError,
  runReadOnlyAuditCli,
  type ReadOnlyAuditDb,
} from './read-only-audit-cli';

export type SyncOfferRow = {
  _id?: unknown;
  source?: string;
  offer_id?: unknown;
  offer_name?: string;
  offer_name_display?: string;
  disabled?: unknown;
  status?: unknown;
  partner_availability?: unknown;
  cashback_allowed?: unknown;
  partner_last_sync_state?: string;
  partner_last_synced_at?: Date | string | null;
  partner_last_sync_error?: string | null;
  updatedAt?: Date | string | null;
  createdAt?: Date | string | null;
};

export type CheckStatus = 'PASS' | 'FAIL' | 'NOT_YET' | 'NOT_ON_MAIN';

type Section = { status: CheckStatus; detail: string };

export type CatalogueSection = Section & {
  source: string;
  rows: number;
  live: number;
  synced_since: number;
  failed: number;
  errors: Record<string, number>;
  created_since: number;
  last_success_at: string | null;
  has_lazada_th_520?: boolean;
};

export type PostReleaseSummary = {
  since: string;
  claims: Section & { would_move: number };
  multiLink: Section;
  catalogue: CatalogueSection[];
  categoryIntegrity: Section;
};

/**
 * The #2833 fix's own filter (PR #2833, archive branch): a claim that reads
 * Submitted but was never sent to a partner. Mirrored here, read-only, because
 * the fix itself is not on main.
 */
export const UNSENT_SUBMITTED_CLAIMS_FILTER = {
  status: { $in: ['under_review', 'investigating'] },
  partner_submitted_at: null,
};

const MONTHLY_SOURCES = ['optimise', 'accesstrade'] as const;

const ms = (value: unknown): number => {
  if (value === null || value === undefined || value === '') return Number.NaN;
  const t = new Date(value as string).getTime();
  return Number.isFinite(t) ? t : Number.NaN;
};
const iso = (value: number) =>
  Number.isFinite(value) ? new Date(value).toISOString() : null;

/** `ACTIVE_OFFER_FILTER` in memory, cashback guard included. */
function isLive(offer: SyncOfferRow): boolean {
  return (
    offer.disabled !== true &&
    offer.status !== 'pending_review' &&
    offer.status !== 'rejected' &&
    offer.partner_availability !== 'unavailable' &&
    isCashbackAllowedOffer(offer)
  );
}

function countErrors(rows: SyncOfferRow[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const row of rows) {
    const code = String(row.partner_last_sync_error || 'unknown');
    out[code] = (out[code] ?? 0) + 1;
  }
  return out;
}

export function summarisePostReleaseChecks(input: {
  since: Date;
  claimsUnsentSubmitted: number;
  catalogueOffers: SyncOfferRow[];
  integrityState: {
    status?: unknown;
    migration_version?: unknown;
    updatedAt?: unknown;
  } | null;
}): PostReleaseSummary {
  const since = input.since.getTime();
  const after = (value: unknown) => ms(value) >= since;

  const wouldMove = input.claimsUnsentSubmitted;
  const claims = {
    would_move: wouldMove,
    status: 'NOT_ON_MAIN' as CheckStatus,
    detail:
      'the #2833 one-time fix is not on main (archive only); ' +
      (wouldMove === 0
        ? 'no Submitted-but-unsent claim exists, so nothing waits on it'
        : `${wouldMove} claim(s) read Submitted but were never sent; they stay that way until #2833 is ported and applied`),
  };

  const multiLink: Section = {
    status: 'NOT_ON_MAIN',
    detail:
      'the #2834 daily multi-link refresh is not on main (archive only); nothing to check',
  };

  const catalogue: CatalogueSection[] = MONTHLY_SOURCES.map((source) => {
    const rows = input.catalogueOffers.filter((o) => o.source === source);
    const synced = rows.filter(
      (o) =>
        o.partner_last_sync_state === 'succeeded' &&
        after(o.partner_last_synced_at),
    );
    const failedRows = rows.filter(
      (o) =>
        o.partner_last_sync_state === 'failed' &&
        (after(o.updatedAt) || after(o.partner_last_synced_at)),
    );
    const status: CheckStatus = failedRows.length
      ? 'FAIL'
      : synced.length || rows.some((o) => after(o.createdAt))
        ? 'PASS'
        : 'NOT_YET';
    const last = Math.max(
      ...rows.map((o) => ms(o.partner_last_synced_at)).filter(Number.isFinite),
      Number.NaN,
    );
    return {
      source,
      status,
      detail:
        status === 'NOT_YET'
          ? rows.length === 0
            ? 'no offer rows for this partner yet; after the monthly run, check the worker log for this partner (e.g. "OPTIMISE_CONTACT_ID is not configured")'
            : 'no row synced since the release; the monthly run (1st, 12:00 server time) may not have happened yet'
          : status === 'FAIL'
            ? `${failedRows.length} row(s) failed since the release`
            : `${synced.length} row(s) synced since the release`,
      rows: rows.length,
      live: rows.filter(isLive).length,
      synced_since: synced.length,
      failed: failedRows.length,
      errors: countErrors(failedRows),
      created_since: rows.filter((o) => after(o.createdAt)).length,
      last_success_at: iso(last),
      ...(source === 'accesstrade'
        ? { has_lazada_th_520: rows.some((o) => Number(o.offer_id) === 520) }
        : {}),
    };
  });

  const state = input.integrityState;
  const ready =
    state?.status === 'ready' &&
    state?.migration_version === CATEGORY_INTEGRITY_MIGRATION_VERSION;
  return {
    since: input.since.toISOString(),
    claims,
    multiLink,
    catalogue,
    categoryIntegrity: {
      status: ready ? 'PASS' : 'FAIL',
      detail: state
        ? `category-integrity latch status=${String(state.status)} migration_version=${String(state.migration_version)} (need ready / ${CATEGORY_INTEGRITY_MIGRATION_VERSION})`
        : 'no category-integrity latch record found',
    },
  };
}

export function formatPostReleaseReport(summary: PostReleaseSummary): string {
  const errors = (e: Record<string, number>) =>
    Object.entries(e)
      .map(([code, n]) => `${code}=${n}`)
      .join(', ') || 'none';
  const lines = [
    `Post-release partner sync check (#2877) - read-only, since ${summary.since}`,
    '',
    `Claims one-time fix (#2833): ${summary.claims.status} - ${summary.claims.detail}`,
    '',
    `Daily multi-link refresh (#2834): ${summary.multiLink.status} - ${summary.multiLink.detail}`,
    '',
    'Monthly catalogue sync (1st of month, 12:00 server time):',
    ...summary.catalogue.map(
      (c) =>
        `  ${c.source}: ${c.status} - ${c.detail}; rows=${c.rows} live=${c.live} synced_since=${c.synced_since}` +
        ` failed=${c.failed} new=${c.created_since} errors: ${errors(c.errors)}; last success ${c.last_success_at ?? 'never'}` +
        (c.has_lazada_th_520 !== undefined
          ? `; Lazada TH 520 present=${c.has_lazada_th_520}`
          : ''),
    ),
    '',
    `#2850 category integrity: ${summary.categoryIntegrity.status} - ${summary.categoryIntegrity.detail}`,
    '',
    'Not checkable from the database (see the runbook): worker log lines, R2 keys, R2_TRUSTED_EXTRA_ORIGINS unset.',
  ];
  return lines.join('\n');
}

const OFFER_PROJECTION = {
  _id: 1,
  source: 1,
  offer_id: 1,
  offer_name: 1,
  offer_name_display: 1,
  disabled: 1,
  status: 1,
  partner_availability: 1,
  cashback_allowed: 1,
  partner_last_sync_state: 1,
  partner_last_synced_at: 1,
  partner_last_sync_error: 1,
  updatedAt: 1,
  createdAt: 1,
} as const;

export async function runPostReleaseChecks(
  db: ReadOnlyAuditDb,
  options: { since: Date },
): Promise<PostReleaseSummary> {
  const [claimsUnsentSubmitted, catalogueOffers, integrity] = await Promise.all(
    [
      db
        .collection(MISSION_ORDER_COLLECTION)
        .countDocuments({ ...UNSENT_SUBMITTED_CLAIMS_FILTER }),
      db
        .collection('offers')
        .find({ source: { $in: [...MONTHLY_SOURCES] } }, OFFER_PROJECTION)
        .toArray(),
      db
        .collection('policy_integrity_states')
        .find(
          { key: CATEGORY_INTEGRITY_STATE_KEY },
          { key: 1, status: 1, migration_version: 1, updatedAt: 1 },
          { limit: 1 },
        )
        .toArray(),
    ],
  );
  return summarisePostReleaseChecks({
    since: options.since,
    claimsUnsentSubmitted,
    catalogueOffers: catalogueOffers as unknown as SyncOfferRow[],
    integrityState: integrity[0] ?? null,
  });
}

export function parseSince(values: string[] | undefined): Date {
  const raw = values?.[0];
  if (!raw) {
    throw new ReadOnlyAuditUsageError(
      '--since=<ISO time of the production release> is required, e.g. --since=2026-10-01T00:00:00Z',
    );
  }
  const since = new Date(raw);
  if (!Number.isFinite(since.getTime())) {
    throw new ReadOnlyAuditUsageError(`--since is not a valid date: ${raw}`);
  }
  return since;
}

const USAGE = `Usage: npm run check:post-release-partner-syncs -- --since=<release ISO time> [--json]

Read-only (#2877). Reports the monthly Optimise/AccessTrade catalogue sync and
the #2850 category-integrity latch: status, counts, error codes. The #2833
claims fix and the #2834 multi-link refresh are not on main; they report
NOT_ON_MAIN (with the count of claims the #2833 fix would move).

Requires MONGO_URI (use a read-only user). Exit codes: 0 ok, 1 runtime error,
2 usage/config.`;

if (require.main === module) {
  void runReadOnlyAuditCli({
    name: 'check-post-release-partner-syncs',
    argv: process.argv.slice(2),
    usage: USAGE,
    valueOptions: ['since'],
    validate: (parsed) => void parseSince(parsed.values.since),
    run: async (db, parsed) => {
      const summary = await runPostReleaseChecks(db, {
        since: parseSince(parsed.values.since),
      });
      return parsed.json
        ? JSON.stringify(
            { check: 'post-release-partner-syncs', issue: 2877, ...summary },
            null,
            2,
          )
        : formatPostReleaseReport(summary);
    },
  });
}
