/** One field an operator moved, as stored in `metadata.changes`. */
export type AdminActivityFieldChange = {
  field: string;
  from: unknown;
  to: unknown;
};

/** Dates and missing values normalize for stable audit diffs. */
export function auditActivityValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  return value ?? null;
}

function valuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
}

/**
 * Diff selected keys between two plain records. Only keys whose audited values
 * differ are returned.
 */
export function diffActivityFields(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  fields: readonly string[],
): AdminActivityFieldChange[] {
  const changes: AdminActivityFieldChange[] = [];
  for (const field of fields) {
    const from = auditActivityValue(before[field]);
    const to = auditActivityValue(after[field]);
    if (!valuesEqual(from, to)) {
      changes.push({ field, from, to });
    }
  }
  return changes;
}

/** Union of keys from both sides; useful for banner slot payloads. */
export function diffActivityRecord(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): AdminActivityFieldChange[] {
  const keys = [
    ...new Set([...Object.keys(before), ...Object.keys(after)]),
  ].sort();
  return diffActivityFields(before, after, keys);
}

/** A missing, blank or empty value in a summary. */
const SUMMARY_NONE = '(none)';
/** Longest a value reads in a summary, in characters. */
const SUMMARY_VALUE_MAX = 120;
/** Longest one list entry or object field value reads. */
const SUMMARY_ITEM_MAX = 40;
/** Most list entries or object fields a summary names. */
const SUMMARY_PARTS_MAX = 5;

/** Cuts at a code point, so an emoji is never split in half. */
function truncate(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * A value that is not a container: a primitive, a Date, or an instance that
 * prints itself (an ObjectId prints its hex, as `String()` did). Undefined for
 * lists and plain objects.
 */
function scalarText(value: unknown): string | undefined {
  if (value === null || value === undefined) return SUMMARY_NONE;
  if (typeof value === 'string') {
    const text = value.replace(/\s+/g, ' ').trim();
    return text === '' ? SUMMARY_NONE : text;
  }
  if (typeof value !== 'object') return String(value);
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
  }
  if (Array.isArray(value) || isPlainObject(value)) return undefined;
  return value.toString === Object.prototype.toString
    ? undefined
    : String(value);
}

function isEmptyContainer(value: object): boolean {
  return Array.isArray(value)
    ? value.length === 0
    : Object.keys(value).length === 0;
}

function countText(count: number): string {
  return `${count} ${count === 1 ? 'item' : 'items'}`;
}

/** One list entry or object field value: never more than one level deep. */
function itemText(value: unknown): string {
  const scalar = scalarText(value);
  if (scalar !== undefined) return truncate(scalar, SUMMARY_ITEM_MAX);
  const container = value as object;
  if (isEmptyContainer(container)) return SUMMARY_NONE;
  return Array.isArray(container) ? countText(container.length) : '{…}';
}

/**
 * `open` + as many parts as fit in SUMMARY_VALUE_MAX (at most
 * SUMMARY_PARTS_MAX, at least one) + `+N more` + `close`. A part is left out
 * whole, never cut.
 */
function boundedList(parts: string[], open: string, close: string): string {
  const render = (shown: number): string => {
    const hidden = parts.length - shown;
    const listed = parts.slice(0, shown);
    if (hidden > 0) listed.push(`+${hidden} more`);
    return `${open}${listed.join(', ')}${close}`;
  };
  let shown = Math.min(parts.length, SUMMARY_PARTS_MAX);
  while (shown > 1 && render(shown).length > SUMMARY_VALUE_MAX) shown -= 1;
  return render(shown);
}

/** An entry's own id, when it has one that prints plainly. */
function entryId(entry: unknown): string | undefined {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
    return undefined;
  }
  const row = entry as { id?: unknown; _id?: unknown };
  const id = row.id ?? row._id;
  const text = id === null || id === undefined ? undefined : scalarText(id);
  return text === undefined || text === SUMMARY_NONE
    ? undefined
    : truncate(text, SUMMARY_ITEM_MAX);
}

/**
 * #6493: one value as a summary reads it. A list of primitives prints its
 * entries; a list of objects (popups, rows) prints a count and, when every
 * entry has one, their ids; an object prints its fields one level deep. Whole
 * objects, their image URLs and links stay out of the summary: the full
 * values are in `metadata.changes`.
 */
function summaryValue(value: unknown): string {
  const scalar = scalarText(value);
  if (scalar !== undefined) return truncate(scalar, SUMMARY_VALUE_MAX);
  const container = value as object;
  if (isEmptyContainer(container)) return SUMMARY_NONE;
  if (!Array.isArray(container)) {
    const fields = Object.entries(container).map(
      ([key, field]) => `${key}: ${itemText(field)}`,
    );
    return truncate(boundedList(fields, '{', '}'), SUMMARY_VALUE_MAX);
  }
  const entries: unknown[] = container;
  const scalars = entries.map(scalarText);
  if (scalars.every((text): text is string => text !== undefined)) {
    return truncate(
      boundedList(
        scalars.map((text) => truncate(text, SUMMARY_ITEM_MAX)),
        '[',
        ']',
      ),
      SUMMARY_VALUE_MAX,
    );
  }
  const count = countText(entries.length);
  const ids = entries.map(entryId);
  if (!ids.every((id): id is string => id !== undefined)) return count;
  return truncate(boundedList(ids, `${count} (`, ')'), SUMMARY_VALUE_MAX);
}

export function summarizeActivityChanges(
  changes: readonly AdminActivityFieldChange[],
): string {
  if (changes.length === 0) return 'Updated';
  return changes
    .map((c) => `${c.field} ${summaryValue(c.from)} → ${summaryValue(c.to)}`)
    .join('; ');
}
