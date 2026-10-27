import { csvCell } from 'src/common/csv-cell';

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
  'id,occurred_at,actor_type,actor_id,actor_label,action,access_kind,entity_type,entity_id,market,summary,changes,metadata';

/** One row as the service reads it, with `metadata` already redacted. */
export type ActivityExportRow = {
  _id?: unknown;
  occurred_at?: unknown;
  actor_type?: unknown;
  actor_id?: unknown;
  actor_label?: unknown;
  action?: unknown;
  access_kind?: unknown;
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
 * The "before -> after" text (#3960). A `changes` array (fee and referral
 * changes) is one clause per entry; a bare `from` and `to` (status changes) is
 * one clause; a `previous` record is one clause per field it shares with the
 * row (see `previousClauses`); any other before and after pair that an action
 * stores under its own key names is one clause per pair (see `pairClause`).
 */
function changesText(metadata: Record<string, unknown>): string {
  const changes = metadata.changes;
  if (Array.isArray(changes)) {
    return changes
      .filter(
        (entry): entry is Record<string, unknown> =>
          isRecord(entry) && typeof entry.field === 'string',
      )
      .map((entry) => {
        const country = entry.country ? ` (${String(entry.country)})` : '';
        const before = valueText(entry.from, entry.from_unit);
        const after = valueText(entry.to, entry.to_unit);
        return `${String(entry.field)}${country}: ${before} -> ${after}`;
      })
      .join('; ');
  }
  if ('from' in metadata || 'to' in metadata) {
    return `${valueText(metadata.from)} -> ${valueText(metadata.to)}`;
  }
  return Object.keys(metadata)
    .flatMap((key) => keyClauses(key, metadata))
    .join('; ');
}

/**
 * The clauses one key of a row gives (#3960). `previous` is read as a whole
 * record; every other key gives at most one pair clause.
 */
function keyClauses(key: string, metadata: Record<string, unknown>): string[] {
  if (key === 'previous') return previousClauses(metadata);
  const clause = pairClause(key, metadata);
  return clause === undefined ? [] : [clause];
}

/**
 * One clause per field that a `previous` record shares with the row (#3960):
 * the before value from the record, the after value from the row. This is the
 * flash sale window, kept beside the new values. A field the row lacks gives no
 * clause. `market` is skipped, because activityGeoMetadata rewrites the row's
 * market.
 */
function previousClauses(metadata: Record<string, unknown>): string[] {
  const previous = metadata.previous;
  if (!isRecord(previous)) return [];
  return Object.keys(previous)
    .filter((field) => field !== 'market' && hasKey(metadata, field))
    .map((field) => {
      const before = valueText(previous[field]);
      const after = valueText(metadata[field]);
      return `${field}: ${before} -> ${after}`;
    });
}

/**
 * One clause for a before and after pair under the action's own keys (#3960):
 * `before` with `after`, or a `previous_<f>`, `from_<f>` or `<f>_before` key
 * with the field's after value (see `afterKey`). A key with no partner gives no
 * clause, so a one-sided field never reads as a change.
 */
function pairClause(
  key: string,
  metadata: Record<string, unknown>,
): string | undefined {
  if (key === 'before') {
    return hasKey(metadata, 'after')
      ? `${valueText(metadata.before)} -> ${valueText(metadata.after)}`
      : undefined;
  }
  const field = beforeField(key);
  if (field === undefined) return undefined;
  const after = afterKey(field, metadata);
  if (after === undefined) return undefined;
  return `${field}: ${valueText(metadata[key])} -> ${valueText(metadata[after])}`;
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

function valueText(value: unknown, unit?: unknown): string {
  if (value === null || value === undefined) return '(none)';
  if (value === '') return '(empty)';
  if (value instanceof Date) return dateText(value);
  if (typeof value === 'string' || typeof value === 'boolean') {
    return String(value);
  }
  if (typeof value === 'number') {
    if (typeof unit !== 'string' || unit === '') return String(value);
    return unit === '%' ? `${value}%` : `${value} ${unit}`;
  }
  return JSON.stringify(value);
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
