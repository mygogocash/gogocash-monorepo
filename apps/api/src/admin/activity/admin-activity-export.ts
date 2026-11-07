import type {
  AdminV2ActivityChange,
  AdminV2ActivityValue,
} from '@gogocash/contracts';
import { csvCell } from 'src/common/csv-cell';

import { isAdminReadVia } from './admin-activity-read';

/**
 * The most rows one Platform activity export returns (#3960). This is the same
 * ceiling as the transactions export. More matches are refused, never cut, so
 * the file is always the whole answer to the filters.
 */
export const ADMIN_ACTIVITY_EXPORT_MAX_ROWS = 10_000;

/** A spreadsheet cell holds 32,767 characters, so stay under that (#3960). */
const MAX_CELL_TEXT = 32_000;
const TRUNCATION_MARK = ' [truncated]';

const HEADER =
  'id,occurred_at,actor_type,actor_id,actor_label,action,access_kind,entity_type,entity_id,market,summary,changes,metadata,via';

/** One row as the service reads it, with `metadata` already redacted. */
export type ActivityExportRow = {
  _id?: unknown;
  occurred_at?: unknown;
  actor_type?: unknown;
  actor_id?: unknown;
  actor_label?: unknown;
  action?: unknown;
  access_kind?: unknown;
  /** #5706 S17: `webmcp` on a read the admin's in-page browser agent made. */
  via?: unknown;
  entity_type?: unknown;
  entity_id?: unknown;
  summary?: unknown;
  metadata: Record<string, unknown>;
};

/**
 * The Platform activity export as CSV text (#3960): a UTF-8 byte-order mark so
 * Thai text opens correctly in Excel, the fixed header, one line per row in the
 * order given (newest first from the service), and a trailing newline.
 */
export function renderActivityCsv(rows: readonly ActivityExportRow[]): string {
  return '\uFEFF' + [HEADER, ...rows.map(activityLine)].join('\n') + '\n';
}

/**
 * The structured "before → after" clauses for one activity row (#3960). Used by
 * `GET /admin/activity` (`changes[]`) and by the CSV export's changes column,
 * so the page and the file agree. Empty when the action stores only a summary.
 * A pair whose before and after values are equal is dropped (#4176 LOW).
 */
export function parseActivityChanges(
  metadata: Record<string, unknown>,
): AdminV2ActivityChange[] {
  const changes = metadata.changes;
  if (Array.isArray(changes)) {
    return changes.flatMap((entry) => {
      if (!isRecord(entry) || typeof entry.field !== 'string') return [];
      const change = asChange({
        field: entry.field,
        country: typeof entry.country === 'string' ? entry.country : null,
        before: activityValue(entry.from),
        after: activityValue(entry.to),
        before_unit: unitOf(entry.from_unit),
        after_unit: unitOf(entry.to_unit),
      });
      return change ? [change] : [];
    });
  }
  if ('from' in metadata || 'to' in metadata) {
    const change = asChange({
      field: null,
      country: null,
      before: activityValue(metadata.from),
      after: activityValue(metadata.to),
      before_unit: null,
      after_unit: null,
    });
    return change ? [change] : [];
  }
  return Object.keys(metadata).flatMap((key) => keyChanges(key, metadata));
}

function activityLine(row: ActivityExportRow): string {
  const metadata = row.metadata;
  return [
    row._id,
    timeText(row.occurred_at),
    row.actor_type,
    row.actor_id,
    row.actor_label,
    row.action,
    row.access_kind === 'read' ? 'read' : 'write',
    row.entity_type,
    row.entity_id,
    marketText(metadata),
    row.summary,
    capped(changesText(metadata)),
    capped(metadataText(metadata)),
    // #5706 review r1 L6: the exported access log tells the browser agent's
    // reads from the page's. Only a stored value the API knows is written.
    // Last, so every earlier column keeps its place for a reader that counts.
    isAdminReadVia(row.via) ? row.via : '',
  ]
    .map((value) => csvCell(value))
    .join(',');
}

function timeText(value: unknown): string {
  if (value instanceof Date) return dateText(value);
  return typeof value === 'string' ? value : '';
}

function dateText(value: Date): string {
  return Number.isNaN(value.getTime()) ? String(value) : value.toISOString();
}

function marketText(metadata: Record<string, unknown>): string {
  const market = metadata.market;
  if (typeof market === 'string') return market;
  if (Array.isArray(market)) {
    return market
      .filter((item): item is string => typeof item === 'string')
      .join(' ');
  }
  return '';
}

/**
 * The "before -> after" text (#3960). Built from {@link parseActivityChanges}
 * so the CSV and the list's `changes[]` stay in lockstep.
 */
function changesText(metadata: Record<string, unknown>): string {
  return parseActivityChanges(metadata)
    .map((change) => {
      const field = change.field ?? '';
      const country = change.country ? ` (${change.country})` : '';
      const prefix = field ? `${field}${country}: ` : '';
      return `${prefix}${valueText(change.before, change.before_unit)} -> ${valueText(change.after, change.after_unit)}`;
    })
    .join('; ');
}

/**
 * The clauses one key of a row gives (#3960). `previous` is read as a whole
 * record; every other key gives at most one pair clause.
 */
function keyChanges(
  key: string,
  metadata: Record<string, unknown>,
): AdminV2ActivityChange[] {
  if (key === 'previous') return previousChanges(metadata);
  const change = pairChange(key, metadata);
  return change ? [change] : [];
}

/**
 * One clause per field that a `previous` record shares with the row (#3960):
 * the before value from the record, the after value from the row. This is the
 * flash sale window, kept beside the new values. A field the row lacks gives no
 * clause. `market` is skipped, because activityGeoMetadata rewrites the row's
 * market. Equal sides are dropped (#4176 LOW).
 */
function previousChanges(
  metadata: Record<string, unknown>,
): AdminV2ActivityChange[] {
  const previous = metadata.previous;
  if (!isRecord(previous)) return [];
  return Object.keys(previous)
    .filter((field) => field !== 'market' && hasKey(metadata, field))
    .flatMap((field) => {
      const change = asChange({
        field,
        country: null,
        before: activityValue(previous[field]),
        after: activityValue(metadata[field]),
        before_unit: null,
        after_unit: null,
      });
      return change ? [change] : [];
    });
}

/**
 * One clause for a before and after pair under the action's own keys (#3960):
 * `before` with `after`, or a `previous_<f>`, `from_<f>` or `<f>_before` key
 * with the field's after value (see `afterKey`). A key with no partner gives no
 * clause, so a one-sided field never reads as a change. Equal sides are
 * dropped (#4176 LOW).
 */
function pairChange(
  key: string,
  metadata: Record<string, unknown>,
): AdminV2ActivityChange | undefined {
  if (key === 'before') {
    if (!hasKey(metadata, 'after')) return undefined;
    return asChange({
      field: null,
      country: null,
      before: activityValue(metadata.before),
      after: activityValue(metadata.after),
      before_unit: null,
      after_unit: null,
    });
  }
  const field = beforeField(key);
  if (field === undefined) return undefined;
  const after = afterKey(field, metadata);
  if (after === undefined) return undefined;
  return asChange({
    field,
    country: null,
    before: activityValue(metadata[key]),
    after: activityValue(metadata[after]),
    before_unit: null,
    after_unit: null,
  });
}

/**
 * The field a `previous_<f>`, `from_<f>` or `<f>_before` key is the before
 * value of (#3960).
 */
function beforeField(key: string): string | undefined {
  let field = '';
  if (key.startsWith('previous_')) field = key.slice('previous_'.length);
  else if (key.startsWith('from_')) field = key.slice('from_'.length);
  else if (key.endsWith('_before')) field = key.slice(0, -'_before'.length);
  return field === '' ? undefined : field;
}

/**
 * The key that holds a field's after value (#3960): the first of `next_<f>`,
 * `new_<f>`, `to_<f>`, `<f>_after` and `<f>` that the row has.
 */
function afterKey(
  field: string,
  metadata: Record<string, unknown>,
): string | undefined {
  return [
    `next_${field}`,
    `new_${field}`,
    `to_${field}`,
    `${field}_after`,
    field,
  ].find((key) => hasKey(metadata, key));
}

function hasKey(metadata: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(metadata, key);
}

function asChange(
  change: AdminV2ActivityChange,
): AdminV2ActivityChange | undefined {
  if (sameActivityValue(change.before, change.after)) return undefined;
  return change;
}

function sameActivityValue(
  before: AdminV2ActivityValue,
  after: AdminV2ActivityValue,
): boolean {
  return Object.is(before, after);
}

/**
 * A stored value as the contract's `AdminV2ActivityValue`: objects and lists
 * arrive as their JSON text (#3960).
 */
function activityValue(value: unknown): AdminV2ActivityValue {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return dateText(value);
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  return JSON.stringify(value);
}

function unitOf(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function valueText(value: AdminV2ActivityValue, unit?: string | null): string {
  if (value === null) return '(none)';
  if (value === '') return '(empty)';
  if (typeof value === 'string' || typeof value === 'boolean') {
    return String(value);
  }
  if (typeof value === 'number') {
    if (typeof unit !== 'string' || unit === '') return String(value);
    return unit === '%' ? `${value}%` : `${value} ${unit}`;
  }
  return String(value);
}

function metadataText(metadata: Record<string, unknown>): string {
  return Object.keys(metadata).length > 0 ? JSON.stringify(metadata) : '';
}

function capped(text: string): string {
  return text.length > MAX_CELL_TEXT
    ? `${text.slice(0, MAX_CELL_TEXT)}${TRUNCATION_MARK}`
    : text;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
