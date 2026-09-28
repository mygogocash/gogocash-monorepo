/**
 * READ-ONLY post-release check for #2877: did the partner syncs and the claims
 * one-time fix actually run in production?
 *
 * The crons run on the WORKER only (the API has CRON_ENABLED=false), and none
 * of these jobs writes a run log to the database. What they do write is on the
 * rows they touch, so this reads that evidence:
 *
 *   1. Claims one-time fix (#2833) - `missionorders` still matching the fix's
 *      own filter (Submitted, never sent). 0 means applied (or never needed).
 *   2. Daily 05:00 Bangkok multi-link refresh (#2834) - the same link set the
 *      job picks (`ACTIVE_OFFER_FILTER` partner offers through
 *      `multiLinkBrands`), with each link's `partner_last_sync_state`,
 *      `partner_last_synced_at` (success only) and `partner_last_sync_error`.
 *      A failure does not move `partner_last_synced_at`, so "touched" uses
 *      `updatedAt` too.
 *   3. Monthly catalogue sync (1st of the month, 12:00 server time) - per
 *      partner (Optimise, AccessTrade): rows, rows synced since the release,
 *      failures and their codes, new rows. AccessTrade's one live row is
 *      Lazada TH 520; Optimise has never had a row.
 *   4. #2850 - the category-integrity latch (`policy_integrity_states`,
 *      key `category-integrity`) must read `ready`.
 *
 * Env-only items (#2850 R2 keys, `R2_TRUSTED_EXTRA_ORIGINS` unset, the worker
 * log lines) cannot be read from the database; the runbook
 * docs/runbooks/post-release-partner-sync-check.md covers them.
 *
 * READ-ONLY: projected finds and counts through a facade, secondary reads,
 * write flags refused. Prints offer ids and names (catalogue data) and counts;
 * no member data.
 *
 * Usage:
 *   MONGO_URI='<read-only uri>' npm run check:post-release-partner-syncs -- \
 *     --since=2026-09-29T00:00:00Z [--json]
 */

import 'dotenv/config';

import { UNSENT_SUBMITTED_FILTER } from '../src/admin/missing-orders/missing-orders.unsent-submitted.migration';
import {
  multiLinkBrands,
  type MultiLinkCandidate,
} from '../src/affiliate/multi-link-brands';
import { ACTIVE_OFFER_FILTER } from '../src/offer/active-offer-filter';
import { CATEGORY_INTEGRITY_STATE_KEY } from '../src/policy/policy-integrity-fence.service';
import {
  ReadOnlyAuditUsageError,
  runReadOnlyAuditCli,
  type ReadOnlyAuditDb,
} from './read-only-audit-cli';

export type SyncOfferRow = MultiLinkCandidate & {
  partner_last_sync_state?: string;
  partner_last_synced_at?: Date | string | null;
  partner_last_sync_error?: string | null;
  updatedAt?: Date | string | null;
  createdAt?: Date | string | null;
};

export type CheckStatus = 'PASS' | 'FAIL' | 'NOT_YET';

type Section = { status: CheckStatus; detail: string };

export type MultiLinkSection = Section & {
  brands: number;
  links: number;
  touched: number;
  succeeded: number;
  failed: number;
  errors: Record<string, number>;
  last_success_at: string | null;
  next_run_at: string;
  per_link: Array<{
    source: string;
    offer_id: number;
    name: string;
    state: string;
    last_success_at: string | null;
    error: string | null;
  }>;
};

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
  claims: Section & { remaining: number };
  multiLink: MultiLinkSection;
  catalogue: CatalogueSection[];
  categoryIntegrity: Section;
};

/** Expected as of 26 Sep 2026 (#2877); a drift is shown, not failed. */
const EXPECTED_MULTI_LINK = { brands: 14, links: 21 };
const MONTHLY_SOURCES = ['optimise', 'accesstrade'] as const;
const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;

const ms = (value: unknown): number => {
  if (value === null || value === undefined || value === '') return Number.NaN;
  const t = new Date(value as string).getTime();
  return Number.isFinite(t) ? t : Number.NaN;
};
const iso = (value: number) =>
  Number.isFinite(value) ? new Date(value).toISOString() : null;

/** The next 05:00 Asia/Bangkok (no DST, UTC+7) strictly after `from`. */
export function nextBangkokFiveAm(from: Date): Date {
  const local = new Date(from.getTime() + BANGKOK_OFFSET_MS);
  const candidate = Date.UTC(
    local.getUTCFullYear(),
    local.getUTCMonth(),
    local.getUTCDate(),
    5,
  );
  const next =
    candidate > local.getTime() ? candidate : candidate + 24 * 60 * 60 * 1000;
  return new Date(next - BANGKOK_OFFSET_MS);
}

function isLive(offer: SyncOfferRow): boolean {
  return (
    offer.disabled !== true &&
    offer.status !== 'pending_review' &&
    offer.status !== 'rejected' &&
    offer.partner_availability !== 'unavailable' &&
    (offer as { cashback_allowed?: unknown }).cashback_allowed !== false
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
  partnerOffers: SyncOfferRow[];
  catalogueOffers: SyncOfferRow[];
  integrityState: { status?: unknown; updatedAt?: unknown } | null;
}): PostReleaseSummary {
  const since = input.since.getTime();
  const after = (value: unknown) => ms(value) >= since;

  const remaining = input.claimsUnsentSubmitted;
  const claims = {
    remaining,
    status: (remaining === 0 ? 'PASS' : 'FAIL') as CheckStatus,
    detail:
      remaining === 0
        ? 'no Submitted-but-unsent claims remain'
        : `${remaining} claim(s) still read Submitted but were never sent: run migrate:missing-orders-unsent-to-new:dry, then apply with --confirm-target`,
  };

  const brands = multiLinkBrands(input.partnerOffers);
  const links = [
    ...new Map(
      brands
        .flatMap((brand) => brand.offers as SyncOfferRow[])
        .map((offer) => [String(offer._id), offer]),
    ).values(),
  ];
  const touched = links.filter(
    (l) => after(l.updatedAt) || after(l.partner_last_synced_at),
  );
  const succeeded = touched.filter(
    (l) =>
      l.partner_last_sync_state === 'succeeded' &&
      after(l.partner_last_synced_at),
  );
  const failed = touched.filter((l) => l.partner_last_sync_state === 'failed');
  const lastSuccess = Math.max(
    ...links.map((l) => ms(l.partner_last_synced_at)).filter(Number.isFinite),
    Number.NaN,
  );
  const drift =
    brands.length !== EXPECTED_MULTI_LINK.brands ||
    links.length !== EXPECTED_MULTI_LINK.links
      ? ` (26 Sep expectation was ${EXPECTED_MULTI_LINK.brands} brand-country pairs / ${EXPECTED_MULTI_LINK.links} links; a catalogue change can move this)`
      : '';
  const multiStatus: CheckStatus =
    touched.length === 0 ? 'NOT_YET' : failed.length ? 'FAIL' : 'PASS';
  const multiLink: MultiLinkSection = {
    status: multiStatus,
    detail:
      (multiStatus === 'NOT_YET'
        ? 'no multi-link was touched since the release: the first 05:00 Bangkok run has not happened, the worker is not running crons, or MULTI_LINK_RATE_REFRESH_ENABLED=false'
        : multiStatus === 'FAIL'
          ? `${failed.length} link(s) failed since the release`
          : `${succeeded.length}/${links.length} link(s) refreshed since the release`) +
      drift,
    brands: brands.length,
    links: links.length,
    touched: touched.length,
    succeeded: succeeded.length,
    failed: failed.length,
    errors: countErrors(failed),
    last_success_at: iso(lastSuccess),
    next_run_at: nextBangkokFiveAm(input.since).toISOString(),
    per_link: links.map((l) => ({
      source: String(l.source),
      offer_id: Number(l.offer_id),
      name: String(l.offer_name_display || l.offer_name || ''),
      state:
        after(l.updatedAt) || after(l.partner_last_synced_at)
          ? String(l.partner_last_sync_state ?? 'unknown')
          : 'not_touched',
      last_success_at: iso(ms(l.partner_last_synced_at)),
      error: l.partner_last_sync_error ?? null,
    })),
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

  const ready = input.integrityState?.status === 'ready';
  return {
    since: input.since.toISOString(),
    claims,
    multiLink,
    catalogue,
    categoryIntegrity: {
      status: ready ? 'PASS' : 'FAIL',
      detail: input.integrityState
        ? `category-integrity latch status=${String(input.integrityState.status)}`
        : 'no category-integrity latch record found',
    },
  };
}

export function formatPostReleaseReport(summary: PostReleaseSummary): string {
  const m = summary.multiLink;
  const errors = (e: Record<string, number>) =>
    Object.entries(e)
      .map(([code, n]) => `${code}=${n}`)
      .join(', ') || 'none';
  const lines = [
    `Post-release partner sync check (#2877) - read-only, since ${summary.since}`,
    '',
    `Claims one-time fix (#2833): ${summary.claims.status} - ${summary.claims.detail}`,
    '',
    `Daily multi-link refresh (#2834): ${m.status} - ${m.detail}`,
    `  brands=${m.brands} links=${m.links} touched=${m.touched} succeeded=${m.succeeded} failed=${m.failed} errors: ${errors(m.errors)}`,
    `  last success on any link: ${m.last_success_at ?? 'never'}; first run due at ${m.next_run_at} (05:00 Asia/Bangkok)`,
    ...m.per_link.map(
      (l) =>
        `    ${l.source}:${l.offer_id} ${l.name} - ${l.state}${l.error ? ` (${l.error})` : ''}; last success ${l.last_success_at ?? 'never'}`,
    ),
    '',
    'Monthly catalogue sync (1st of month, 12:00 server time):',
    ...summary.catalogue.map(
      (c) =>
        `  ${c.source}: ${c.status} - ${c.detail}; rows=${c.rows} live=${c.live} synced_since=${c.synced_since} failed=${c.failed} new=${c.created_since} errors: ${errors(c.errors)}; last success ${c.last_success_at ?? 'never'}` +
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
  merchant_domains: 1,
  countries_iso: 1,
  countries: 1,
  is_global: 1,
  provider_offer_id: 1,
  provider_merchant_id: 1,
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
  const offers = db.collection('offers');
  const [claimsUnsentSubmitted, partnerOffers, catalogueOffers, integrity] =
    await Promise.all([
      db
        .collection('missionorders')
        .countDocuments({ ...UNSENT_SUBMITTED_FILTER }),
      offers
        .find(
          {
            ...ACTIVE_OFFER_FILTER,
            source: { $in: ['involve', 'optimise', 'accesstrade'] },
          },
          OFFER_PROJECTION,
        )
        .toArray(),
      offers
        .find({ source: { $in: [...MONTHLY_SOURCES] } }, OFFER_PROJECTION)
        .toArray(),
      db
        .collection('policy_integrity_states')
        .find(
          { key: CATEGORY_INTEGRITY_STATE_KEY },
          { key: 1, status: 1, updatedAt: 1 },
          { limit: 1 },
        )
        .toArray(),
    ]);
  return summarisePostReleaseChecks({
    since: options.since,
    claimsUnsentSubmitted,
    partnerOffers: partnerOffers as unknown as SyncOfferRow[],
    catalogueOffers: catalogueOffers as unknown as SyncOfferRow[],
    integrityState: integrity[0] ?? null,
  });
}

export function parseSince(values: string[] | undefined): Date {
  const raw = values?.[0];
  if (!raw) {
    throw new ReadOnlyAuditUsageError(
      '--since=<ISO time of the production release> is required, e.g. --since=2026-09-29T00:00:00Z',
    );
  }
  const since = new Date(raw);
  if (!Number.isFinite(since.getTime())) {
    throw new ReadOnlyAuditUsageError(`--since is not a valid date: ${raw}`);
  }
  return since;
}

const USAGE = `Usage: npm run check:post-release-partner-syncs -- --since=<release ISO time> [--json]

Read-only (#2877). Reports the claims one-time fix (#2833), the daily 05:00
Bangkok multi-link refresh (#2834), the monthly Optimise/AccessTrade catalogue
sync and the #2850 category-integrity latch: status, counts, error codes.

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
