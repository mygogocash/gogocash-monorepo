/**
 * READ-ONLY post-release check for #2877: did the partner syncs actually run
 * in production, and is the #2850 category-integrity latch in place?
 *
 * The crons run on the WORKER only (the API has CRON_ENABLED=false), and none
 * of these jobs writes a run log to the database. What they do write is on the
 * rows they touch, so this reads that evidence:
 *
 *   1. Claims one-time fix (#2833). Counts the `missionorders` the fix still
 *      has to move (Submitted, never sent to a partner), with the fix's own
 *      filter. PASS when none is left; NOT_YET while the fix (a human step,
 *      `migrate:missing-orders-unsent-to-new`) has not been applied.
 *   2. Daily 05:00 Bangkok multi-link refresh (#2834). Finds the links the
 *      job refreshes (grouped brands with two or more live partner links in a
 *      country, the same rule as the job) and counts how many were refreshed,
 *      or failed, since the release. The job is off until
 *      MULTI_LINK_RATE_REFRESH_ENABLED=1 is set on the worker.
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

import type { Pool } from 'pg';
import { UNSENT_SUBMITTED_FILTER } from '../src/admin/missing-orders/missing-orders.unsent-submitted.migration';
import {
  MULTI_LINK_PARTNER_SOURCES,
  multiLinkBrands,
  type MultiLinkCandidate,
} from '../src/affiliate/multi-link-brands';
import { isCashbackAllowedOffer } from '../src/offer/cashback-allowed';
import { MISSION_ORDER_COLLECTION } from '../src/offer/schemas/missing-order.schema';
import {
  CATEGORY_INTEGRITY_MIGRATION_VERSION,
  CATEGORY_INTEGRITY_STATE_KEY,
} from '../src/policy/policy-integrity-fence.service';
import {
  isPostgresScriptStore,
  openScriptPgPool,
  pgAsDate,
  pgAsNumber,
  pgReadOnlyCursor,
  pgScriptTable,
  redactPostgresSecrets,
} from './pg-script-pool';
import {
  ReadOnlyAuditUsageError,
  parseReadOnlyAuditArgs,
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

/** A grouped partner link, with the sync fields the daily refresh writes. */
export type MultiLinkOfferRow = MultiLinkCandidate & {
  partner_last_sync_state?: string;
  partner_last_synced_at?: Date | string | null;
  partner_last_sync_error?: string | null;
  updatedAt?: Date | string | null;
};

export type MultiLinkSection = Section & {
  pairs: number;
  links: number;
  refreshed_since: number;
  failed: number;
  errors: Record<string, number>;
};

export type PostReleaseSummary = {
  since: string;
  claims: Section & { would_move: number };
  multiLink: MultiLinkSection;
  catalogue: CatalogueSection[];
  categoryIntegrity: Section;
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

function countErrors(
  rows: Array<{ partner_last_sync_error?: string | null }>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const row of rows) {
    const code = String(row.partner_last_sync_error || 'unknown');
    out[code] = (out[code] ?? 0) + 1;
  }
  return out;
}

/**
 * #2834: the links the daily refresh owns, found with the job's own rule, and
 * what it wrote on them since the release. A success sets
 * `partner_last_synced_at`; a failure sets only the state and code, so a
 * failure is dated by `updatedAt`.
 */
export function summariseMultiLinkRefresh(
  offers: readonly MultiLinkOfferRow[],
  since: number,
): MultiLinkSection {
  const after = (value: unknown) => ms(value) >= since;
  const pairs = multiLinkBrands(offers);
  const links = [
    ...new Map(
      pairs
        .flatMap((pair) => pair.offers as MultiLinkOfferRow[])
        .map((o) => [String(o._id), o]),
    ).values(),
  ];
  const refreshed = links.filter(
    (o) =>
      o.partner_last_sync_state === 'succeeded' &&
      after(o.partner_last_synced_at),
  );
  const failedRows = links.filter(
    (o) => o.partner_last_sync_state === 'failed' && after(o.updatedAt),
  );
  const status: CheckStatus = failedRows.length
    ? 'FAIL'
    : links.length > 0 && refreshed.length === links.length
      ? 'PASS'
      : 'NOT_YET';
  const detail =
    links.length === 0
      ? 'no grouped brand has two live partner links in one country, so the job has nothing to refresh yet'
      : status === 'FAIL'
        ? `${failedRows.length} of ${links.length} link(s) failed their refresh since the release`
        : status === 'PASS'
          ? `all ${links.length} link(s) refreshed since the release; confirm with the worker log line "Multi-link rate refresh:" (the monthly sync writes the same fields)`
          : `${refreshed.length} of ${links.length} link(s) refreshed since the release; the job is off until MULTI_LINK_RATE_REFRESH_ENABLED=1 is set on the worker, then runs at 05:00 Bangkok`;
  return {
    status,
    detail,
    pairs: pairs.length,
    links: links.length,
    refreshed_since: refreshed.length,
    failed: failedRows.length,
    errors: countErrors(failedRows),
  };
}

export function summarisePostReleaseChecks(input: {
  since: Date;
  claimsUnsentSubmitted: number;
  catalogueOffers: SyncOfferRow[];
  multiLinkOffers: MultiLinkOfferRow[];
  integrityState: {
    status?: unknown;
    migration_version?: unknown;
    updatedAt?: unknown;
  } | null;
}): PostReleaseSummary {
  const since = input.since.getTime();
  const after = (value: unknown) => ms(value) >= since;

  const wouldMove = input.claimsUnsentSubmitted;
  // On main only Submit sets `under_review` (with `partner_submitted_at`), so
  // once the fix is applied this count stays at 0.
  const claims = {
    would_move: wouldMove,
    status: (wouldMove === 0 ? 'PASS' : 'NOT_YET') as CheckStatus,
    detail:
      wouldMove === 0
        ? 'no claim reads Submitted without a send record; the one-time fix has nothing left to move'
        : `${wouldMove} claim(s) read Submitted but were never sent; run migrate:missing-orders-unsent-to-new:dry, then apply it with --apply --confirm-target`,
  };

  const multiLink = summariseMultiLinkRefresh(input.multiLinkOffers, since);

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
    `Daily multi-link refresh (#2834): ${summary.multiLink.status} - ${summary.multiLink.detail}; pairs=${summary.multiLink.pairs}` +
      ` links=${summary.multiLink.links} refreshed_since=${summary.multiLink.refreshed_since} failed=${summary.multiLink.failed}` +
      ` errors: ${errors(summary.multiLink.errors)}`,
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

const MULTI_LINK_PROJECTION = {
  _id: 1,
  brand_id: 1,
  source: 1,
  offer_id: 1,
  offer_name: 1,
  offer_name_display: 1,
  countries: 1,
  countries_iso: 1,
  is_global: 1,
  disabled: 1,
  status: 1,
  partner_availability: 1,
  cashback_allowed: 1,
  partner_last_sync_state: 1,
  partner_last_synced_at: 1,
  partner_last_sync_error: 1,
  updatedAt: 1,
} as const;

export async function runPostReleaseChecks(
  db: ReadOnlyAuditDb,
  options: { since: Date },
): Promise<PostReleaseSummary> {
  const [claimsUnsentSubmitted, catalogueOffers, integrity, multiLinkOffers] =
    await Promise.all([
      db
        .collection(MISSION_ORDER_COLLECTION)
        .countDocuments({ ...UNSENT_SUBMITTED_FILTER }),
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
      // #2834: the job's own candidates; the live rule is applied in memory
      // by multiLinkBrands, the same rule the job applies.
      db
        .collection('offers')
        .find(
          {
            source: { $in: [...MULTI_LINK_PARTNER_SOURCES] },
            brand_id: { $ne: null },
          },
          MULTI_LINK_PROJECTION,
        )
        .toArray(),
    ]);
  return summarisePostReleaseChecks({
    since: options.since,
    claimsUnsentSubmitted,
    catalogueOffers: catalogueOffers as unknown as SyncOfferRow[],
    multiLinkOffers: multiLinkOffers as unknown as MultiLinkOfferRow[],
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

Read-only (#2877). Reports the #2833 claims one-time fix (claims it still has
to move), the #2834 daily multi-link refresh, the monthly Optimise/AccessTrade
catalogue sync and the #2850 category-integrity latch: status, counts, error
codes.

Requires MONGO_URI (use a read-only user). Exit codes: 0 ok, 1 runtime error,
2 usage/config.`;

export function createPostReleaseChecksPostgresDb(
  pool: Pool,
  schema?: string,
): ReadOnlyAuditDb {
  const missionOrdersTable = pgScriptTable('mission_orders', schema);
  const offersTable = pgScriptTable('offers', schema);
  const policyIntegrityStatesTable = pgScriptTable(
    'policy_integrity_states',
    schema,
  );

  return {
    collection(name: string) {
      return {
        find(filter: Record<string, unknown>) {
          return pgReadOnlyCursor(async () => {
            if (name === 'offers') {
              const sources = (
                (filter.source as { $in?: unknown[] } | undefined)?.$in ?? []
              ).map(String);
              const requireBrand = filter.brand_id !== undefined;
              const { rows } = await pool.query<Record<string, unknown>>(
                `SELECT id, brand_id, source, offer_id, offer_name, offer_name_display,
                        countries, countries_iso, is_global, disabled, status,
                        partner_availability, cashback_allowed,
                        partner_last_sync_state, partner_last_synced_at,
                        partner_last_sync_error, updated_at, created_at
                 FROM ${offersTable}
                 WHERE source = ANY($1::text[])
                   ${requireBrand ? 'AND brand_id IS NOT NULL' : ''}`,
                [sources],
              );
              return rows.map((row) => ({
                _id: row.id,
                brand_id: row.brand_id,
                source: row.source,
                offer_id: pgAsNumber(row.offer_id) ?? row.offer_id,
                offer_name: row.offer_name,
                offer_name_display: row.offer_name_display,
                countries: row.countries,
                countries_iso: row.countries_iso,
                is_global: row.is_global,
                disabled: row.disabled,
                status: row.status,
                partner_availability: row.partner_availability,
                cashback_allowed: row.cashback_allowed,
                partner_last_sync_state: row.partner_last_sync_state,
                partner_last_synced_at: pgAsDate(row.partner_last_synced_at),
                partner_last_sync_error: row.partner_last_sync_error,
                updatedAt: pgAsDate(row.updated_at),
                createdAt: pgAsDate(row.created_at),
              }));
            }
            if (name === 'policy_integrity_states') {
              const key = String(filter.key ?? CATEGORY_INTEGRITY_STATE_KEY);
              const { rows } = await pool.query<Record<string, unknown>>(
                `SELECT key, status, migration_version, updated_at
                 FROM ${policyIntegrityStatesTable}
                 WHERE key = $1
                 LIMIT 1`,
                [key],
              );
              return rows.map((row) => ({
                key: row.key,
                status: row.status,
                migration_version:
                  pgAsNumber(row.migration_version) ?? row.migration_version,
                updatedAt: pgAsDate(row.updated_at),
              }));
            }
            throw new Error(
              `Unsupported Postgres post-release check collection: "${name}"`,
            );
          });
        },
        async countDocuments() {
          if (name !== MISSION_ORDER_COLLECTION) {
            throw new Error(
              `Unsupported Postgres countDocuments collection: "${name}"`,
            );
          }
          const { rows } = await pool.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt
             FROM ${missionOrdersTable}
             WHERE status = ANY($1::text[])
               AND partner_submitted_at IS NULL`,
            [['under_review', 'investigating']],
          );
          return rows[0]?.cnt ?? 0;
        },
      };
    },
  };
}

export async function runPostReleaseChecksPostgres(
  pool: Pool,
  options: { since: Date },
  schema?: string,
): Promise<PostReleaseSummary> {
  return runPostReleaseChecks(
    createPostReleaseChecksPostgresDb(pool, schema),
    options,
  );
}

export async function runPostReleaseChecksCli(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  let usePostgres = false;
  try {
    usePostgres = isPostgresScriptStore(env);
  } catch (error) {
    console.error(
      redactPostgresSecrets(
        error instanceof Error ? error.message : String(error),
        env.POSTGRES_URL,
      ),
    );
    return 2;
  }

  if (!usePostgres) {
    let code = 0;
    const prevExit = process.exitCode;
    await runReadOnlyAuditCli({
      name: 'check-post-release-partner-syncs',
      argv: [...argv],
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
    if (typeof process.exitCode === 'number') code = process.exitCode;
    process.exitCode = prevExit;
    return code;
  }

  let parsed: ReturnType<typeof parseReadOnlyAuditArgs>;
  let since: Date;
  try {
    parsed = parseReadOnlyAuditArgs(argv, ['since']);
    if (!parsed.help) since = parseSince(parsed.values.since);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
  if (parsed.help) {
    console.log(USAGE);
    return 0;
  }

  let opened: ReturnType<typeof openScriptPgPool>;
  try {
    opened = openScriptPgPool(env);
  } catch (error) {
    console.error(
      redactPostgresSecrets(
        error instanceof Error ? error.message : String(error),
        env.POSTGRES_URL,
      ),
    );
    return 2;
  }
  console.error(
    `check-post-release-partner-syncs: target ${opened.target.label} (read-only)`,
  );
  try {
    const summary = await runPostReleaseChecksPostgres(opened.pool, {
      since: since!,
    });
    console.log(
      parsed.json
        ? JSON.stringify(
            { check: 'post-release-partner-syncs', issue: 2877, ...summary },
            null,
            2,
          )
        : formatPostReleaseReport(summary),
    );
    return 0;
  } catch (error) {
    console.error(
      `check-post-release-partner-syncs failed: ${redactPostgresSecrets(
        error instanceof Error ? error.message : String(error),
        opened.url,
      )}`,
    );
    return 1;
  } finally {
    await opened.pool.end().catch(() => undefined);
  }
}

if (require.main === module) {
  void runPostReleaseChecksCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
