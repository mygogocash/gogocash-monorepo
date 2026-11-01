/**
 * READ-ONLY audit for #4938 (founder decision D12): which stored admin link
 * fields already hold a partner tracking link (Involve, AccessTrade, Optimise
 * or Impact). The save paths now refuse new ones. A row found here keeps
 * serving its link to members until an admin replaces it, and a save that
 * sends that field is refused until then.
 *
 * WHAT IT REPORTS: per collection, how many rows hold one, and per row only
 * its `_id` and the field path (for example `popups[1].link`). Never the link,
 * its host, or any member data.
 *
 * It writes nothing: the audit receives a read-only facade and has no apply
 * mode.
 *
 * Usage (production: a READ-ONLY user):
 *   MONGO_URI='<read-only uri>' npm run audit:partner-tracking-links
 *   npm run audit:partner-tracking-links -- --json
 */

import 'dotenv/config';

import { isPartnerTrackingUrl } from '../src/affiliate/partner-tracking-url';
import {
  runReadOnlyAuditCli,
  type ReadOnlyAuditDb,
} from './read-only-audit-cli';

export type PartnerLinkAuditRow = { _id: string | null; fields: string[] };

export type PartnerLinkAuditCollection = {
  collection: string;
  count: number;
  rows: PartnerLinkAuditRow[];
};

export type PartnerLinkAuditSummary = {
  total: number;
  collections: PartnerLinkAuditCollection[];
};

const BANNER_LINKS = ['link_1', 'link_2', 'link_3', 'link_4', 'link_5'];

/** Every stored admin link field the save paths check. `list[].key` reads a list of objects. */
export const PARTNER_LINK_FIELDS: ReadonlyArray<{
  collection: string;
  fields: readonly string[];
}> = [
  { collection: 'banners', fields: BANNER_LINKS },
  { collection: 'all_brand_banners', fields: BANNER_LINKS },
  { collection: 'specific_page_banners', fields: BANNER_LINKS },
  { collection: 'landingrailconfigs', fields: ['link'] },
  { collection: 'catalog_banners', fields: ['cta_value'] },
  { collection: 'app_open_popup_sets', fields: ['popups[].link'] },
  { collection: 'floating_widget_sets', fields: ['widgets[].link'] },
  { collection: 'brands', fields: ['support_url'] },
  { collection: 'sponsored_missions', fields: ['destination_url'] },
];

/** `popups[].link` gives ['popups', 'link']; a plain field gives null. */
function listField(field: string): [string, string] | null {
  const match = /^([a-z_]+)\[\]\.([a-z_]+)$/.exec(field);
  return match ? [match[1], match[2]] : null;
}

/** The paths of the fields in `row` that hold a partner tracking link. */
export function flaggedPartnerLinkFields(
  row: Record<string, unknown>,
  fields: readonly string[],
): string[] {
  const flagged: string[] = [];
  for (const field of fields) {
    const list = listField(field);
    if (!list) {
      if (isPartnerTrackingUrl(row[field])) flagged.push(field);
      continue;
    }
    const [listKey, itemKey] = list;
    const items = row[listKey];
    if (!Array.isArray(items)) continue;
    items.forEach((item, index) => {
      if (
        item !== null &&
        typeof item === 'object' &&
        isPartnerTrackingUrl((item as Record<string, unknown>)[itemKey])
      ) {
        flagged.push(`${listKey}[${index}].${itemKey}`);
      }
    });
  }
  return flagged;
}

function projectionOf(fields: readonly string[]): Record<string, 1> {
  const projection: Record<string, 1> = { _id: 1 };
  for (const field of fields) {
    const list = listField(field);
    projection[list ? `${list[0]}.${list[1]}` : field] = 1;
  }
  return projection;
}

export async function runPartnerTrackingLinksAudit(
  db: ReadOnlyAuditDb,
): Promise<PartnerLinkAuditSummary> {
  const collections: PartnerLinkAuditCollection[] = [];
  for (const { collection, fields } of PARTNER_LINK_FIELDS) {
    const found = await db
      .collection(collection)
      .find({}, projectionOf(fields))
      .toArray();
    const rows: PartnerLinkAuditRow[] = [];
    for (const row of found) {
      const flagged = flaggedPartnerLinkFields(row, fields);
      if (flagged.length > 0) {
        rows.push({
          _id:
            row._id === undefined || row._id === null ? null : String(row._id),
          fields: flagged,
        });
      }
    }
    collections.push({ collection, count: rows.length, rows });
  }
  let total = 0;
  for (const entry of collections) total += entry.count;
  return { total, collections };
}

export function formatPartnerTrackingLinksReport(
  summary: PartnerLinkAuditSummary,
): string {
  const lines = [
    'Partner tracking links in admin link fields (#4938, D12) - read-only audit',
    '',
    `Rows: ${summary.total}`,
  ];
  for (const entry of summary.collections) {
    lines.push(`  ${entry.collection}: ${entry.count}`);
    for (const row of entry.rows) {
      lines.push(
        `    _id=${row._id ?? '(none)'} fields=${row.fields.join(',')}`,
      );
    }
  }
  lines.push('');
  if (summary.total === 0) {
    lines.push(
      '  Nothing to fix: no stored admin link field holds a partner tracking link.',
    );
  } else {
    lines.push(
      '  These links still reach members. Replace each one in admin; a save that sends the field is refused until then.',
      '  NOT changed by this script.',
    );
  }
  return lines.join('\n');
}

const USAGE = `Usage: npm run audit:partner-tracking-links -- [--json]

Read-only audit for #4938. Lists the stored admin link fields that already hold
a partner tracking link: per collection the count, per row only its _id and
the field path. Writes nothing.

Requires MONGO_URI (use a read-only user). Exit codes: 0 ok, 1 runtime error,
2 usage/config.`;

if (require.main === module) {
  void runReadOnlyAuditCli({
    name: 'audit-partner-tracking-links',
    argv: process.argv.slice(2),
    usage: USAGE,
    run: async (db, parsed) => {
      const summary = await runPartnerTrackingLinksAudit(db);
      return parsed.json
        ? JSON.stringify(
            { audit: 'partner-tracking-links', ...summary },
            null,
            2,
          )
        : formatPartnerTrackingLinksReport(summary);
    },
  });
}
