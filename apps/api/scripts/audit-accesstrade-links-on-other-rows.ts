/**
 * READ-ONLY audit for #3808: which rows that are not an AccessTrade programme
 * still hold an AccessTrade link. Only an AccessTrade programme may hold one,
 * because the other programmes cannot carry the member tag on it. The save
 * paths now refuse new ones, so each existing row needs a decision before
 * deploy.
 *
 * WHAT IT REPORTS: every row whose `source` is not 'accesstrade' (a row with no
 * source field counts as not AccessTrade) and whose `tracking_link` is an
 * AccessTrade link (`isAccesstradeTrackingLink`). Per row: `_id`, `offer_id`,
 * `source`, `disabled`, `status` and the link's host. Never the link itself,
 * because its path and query can carry a member's id.
 *
 * It writes nothing: the audit receives a read-only facade and has no apply
 * mode. It prints catalogue data only.
 *
 * Usage (production: a READ-ONLY user):
 *   MONGO_URI='<read-only uri>' npm run audit:accesstrade-links-on-other-rows
 *   npm run audit:accesstrade-links-on-other-rows -- --json
 */

import 'dotenv/config';

import { isAccesstradeTrackingLink } from '../src/affiliate/tracking-link-authority';
import {
  runReadOnlyAuditCli,
  type ReadOnlyAuditDb,
} from './read-only-audit-cli';

export type AccesstradeLinkRow = {
  _id?: unknown;
  offer_id?: unknown;
  source?: unknown;
  disabled?: unknown;
  status?: unknown;
  tracking_link?: unknown;
};

export type AccesstradeLinkOnOtherRow = {
  _id: string | null;
  offer_id: string | null;
  source: string;
  disabled: boolean;
  status: string | null;
  host: string;
};

export type AccesstradeLinkOnOtherRowsSummary = {
  count: number;
  rows: AccesstradeLinkOnOtherRow[];
};

const textOrNull = (value: unknown): string | null =>
  value === undefined || value === null ? null : String(value);

/** The rows that are not AccessTrade programmes but hold an AccessTrade link. */
export function selectAccesstradeLinksOnOtherRows(
  rows: readonly AccesstradeLinkRow[],
): AccesstradeLinkOnOtherRowsSummary {
  const found: AccesstradeLinkOnOtherRow[] = [];
  for (const row of rows) {
    if (row.source === 'accesstrade') continue;
    if (typeof row.tracking_link !== 'string') continue;
    if (!isAccesstradeTrackingLink(row.tracking_link)) continue;
    found.push({
      _id: textOrNull(row._id),
      offer_id: textOrNull(row.offer_id),
      source: textOrNull(row.source) ?? '(missing)',
      disabled: row.disabled === true,
      status: textOrNull(row.status),
      host: new URL(row.tracking_link.trim()).hostname,
    });
  }
  return { count: found.length, rows: found };
}

const PROJECTION = {
  _id: 1,
  source: 1,
  offer_id: 1,
  disabled: 1,
  status: 1,
  tracking_link: 1,
} as const;

export async function runAccesstradeLinksOnOtherRowsAudit(
  db: ReadOnlyAuditDb,
): Promise<AccesstradeLinkOnOtherRowsSummary> {
  const rows = await db
    .collection('offers')
    .find(
      {
        source: { $ne: 'accesstrade' },
        tracking_link: { $type: 'string' },
      },
      PROJECTION,
    )
    .toArray();
  return selectAccesstradeLinksOnOtherRows(rows);
}

export function formatAccesstradeLinksOnOtherRowsReport(
  summary: AccesstradeLinkOnOtherRowsSummary,
): string {
  const lines = [
    'AccessTrade links on rows that are not AccessTrade programmes (#3808) - read-only audit',
    '',
    `Rows: ${summary.count}`,
  ];
  for (const row of summary.rows) {
    lines.push(
      `  _id=${row._id ?? '(none)'} offer_id=${row.offer_id ?? '(none)'} source=${row.source} disabled=${row.disabled} status=${row.status ?? '(none)'} host=${row.host}`,
    );
  }
  lines.push('');
  if (summary.count === 0) {
    lines.push(
      '  Nothing to fix: no non-AccessTrade row holds an AccessTrade link.',
    );
  } else {
    lines.push(
      '  These rows hold an AccessTrade link but are not AccessTrade programmes.',
      '  Decide each row before deploy. NOT changed by this script.',
    );
  }
  return lines.join('\n');
}

const USAGE = `Usage: npm run audit:accesstrade-links-on-other-rows -- [--json]

Read-only audit for #3808. Lists rows that are not AccessTrade programmes but
hold an AccessTrade link: _id, offer_id, source, disabled, status and the link's
host only. Writes nothing.

Requires MONGO_URI (use a read-only user). Exit codes: 0 ok, 1 runtime error,
2 usage/config.`;

if (require.main === module) {
  void runReadOnlyAuditCli({
    name: 'audit-accesstrade-links-on-other-rows',
    argv: process.argv.slice(2),
    usage: USAGE,
    run: async (db, parsed) => {
      const summary = await runAccesstradeLinksOnOtherRowsAudit(db);
      return parsed.json
        ? JSON.stringify(
            { audit: 'accesstrade-links-on-other-rows', ...summary },
            null,
            2,
          )
        : formatAccesstradeLinksOnOtherRowsReport(summary);
    },
  });
}
