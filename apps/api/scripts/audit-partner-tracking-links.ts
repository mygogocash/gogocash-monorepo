/**
 * READ-ONLY audit for #4938 (founder decision D12): which stored admin link
 * fields already hold a partner tracking link (Involve, AccessTrade, Optimise
 * or Impact). The save paths now refuse new ones. A row found here keeps
 * serving its link to members until an admin replaces it, and a save that
 * sends that field is refused until then. A value the save paths refuse unread
 * is listed too: one longer than 4096 characters, or with more than 16
 * distinct links inside it (#5143).
 *
 * WHAT IT REPORTS: first the hosts the rule checked, per network (hosts only);
 * then, per collection, how many rows hold one, and per row only its `_id` and
 * the field path (for example `popups[1].link`). Never a stored link or any
 * member data.
 *
 * It writes nothing: the audit receives a read-only facade and has no apply
 * mode.
 *
 * BEFORE RUNNING IT FOR PRODUCTION: the rule reads the ops settings
 * INVOLVE_TRACKING_HOSTS, ACCESSTRADE_TRACKING_HOSTS, IMPACT_TRACKING_HOSTS and
 * OPTIMISE_TRACKING_HOSTS on the machine that runs it (this shell, then
 * apps/api/.env), not production's. Export production's four values first
 * (hosts, not secrets), and an empty value for any that production does not
 * set; otherwise a row holding a host only production trusts is not counted.
 * Compare the printed hosts with production's before using the counts.
 *
 * Usage (production: a READ-ONLY user):
 *   MONGO_URI='<read-only uri>' npm run audit:partner-tracking-links
 *   npm run audit:partner-tracking-links -- --json
 */

import 'dotenv/config';

import { PARTNER_TRACKING_HOSTS } from '@gogocash/contracts';

import { isPartnerTrackingUrl } from '../src/affiliate/partner-tracking-url';
import { configuredTrackingHosts } from '../src/affiliate/tracking-link-authority';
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

/** The ops setting that adds hosts to each network's list (keys of PARTNER_TRACKING_HOSTS). */
const OPS_HOST_SETTINGS = [
  ['involve_asia', 'INVOLVE_TRACKING_HOSTS'],
  ['accesstrade', 'ACCESSTRADE_TRACKING_HOSTS'],
  ['optimise', 'OPTIMISE_TRACKING_HOSTS'],
  ['impact', 'IMPACT_TRACKING_HOSTS'],
] as const;

export type PartnerTrackingHostsInEffect = ReadonlyArray<{
  network: string;
  setting: string;
  builtIn: readonly string[];
  fromSetting: readonly string[];
}>;

/**
 * #4938: the hosts the rule checks on THIS machine, per network: the built-in
 * list and the hosts its ops setting adds, as hosts only (never the setting's
 * raw text). The settings come from `env` (this shell, then apps/api/.env),
 * not from production.
 */
export function partnerTrackingHostsInEffect(
  env: NodeJS.ProcessEnv = process.env,
): PartnerTrackingHostsInEffect {
  return OPS_HOST_SETTINGS.map(([network, setting]) => ({
    network,
    setting,
    builtIn: PARTNER_TRACKING_HOSTS[network],
    fromSetting: configuredTrackingHosts(env[setting]),
  }));
}

function formatPartnerTrackingHosts(
  hosts: PartnerTrackingHostsInEffect,
): string {
  const lines = [
    "Hosts checked, from this machine's *_TRACKING_HOSTS settings (export production's values first):",
  ];
  for (const entry of hosts) {
    const added =
      entry.fromSetting.length > 0 ? entry.fromSetting.join(', ') : '(none)';
    lines.push(
      `  ${entry.network}: ${entry.builtIn.join(', ')}`,
      `    + ${entry.setting}: ${added}`,
    );
  }
  lines.push("  Also refused on any host: our Impact account's click path.");
  return lines.join('\n');
}

/** What the command prints: the hosts checked, then the report; or both as JSON. */
export function partnerTrackingLinksAuditOutput(
  summary: PartnerLinkAuditSummary,
  hosts: PartnerTrackingHostsInEffect,
  json: boolean,
): string {
  return json
    ? JSON.stringify(
        { audit: 'partner-tracking-links', hosts, ...summary },
        null,
        2,
      )
    : `${formatPartnerTrackingHosts(hosts)}\n\n${formatPartnerTrackingLinksReport(summary)}`;
}

const USAGE = `Usage: npm run audit:partner-tracking-links -- [--json]

Read-only audit for #4938. Prints the hosts the rule checked, then lists the
stored admin link fields that already hold a partner tracking link: per
collection the count, per row only its _id and the field path. Writes nothing.

The rule reads INVOLVE_TRACKING_HOSTS, ACCESSTRADE_TRACKING_HOSTS,
IMPACT_TRACKING_HOSTS and OPTIMISE_TRACKING_HOSTS on this machine (this shell,
then apps/api/.env), not production's: export production's four values first,
and an empty value for any that production does not set.

Requires MONGO_URI (use a read-only user). Exit codes: 0 ok, 1 runtime error,
2 usage/config.`;

if (require.main === module) {
  void runReadOnlyAuditCli({
    name: 'audit-partner-tracking-links',
    argv: process.argv.slice(2),
    usage: USAGE,
    run: async (db, parsed) =>
      partnerTrackingLinksAuditOutput(
        await runPartnerTrackingLinksAudit(db),
        partnerTrackingHostsInEffect(),
        parsed.json,
      ),
  });
}
