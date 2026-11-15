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
/** A value that threw while being read (a getter, a Proxy, a toString). */
const SUMMARY_UNREADABLE = '(unreadable)';
/** Longest a value reads in a summary, in characters. */
const SUMMARY_VALUE_MAX = 120;
/** Longest one list entry or object field value reads. */
const SUMMARY_ITEM_MAX = 40;
/** Most list entries or object fields a summary names. */
const SUMMARY_PARTS_MAX = 5;

/**
 * One line (every run of whitespace becomes one space), cut at a code point
 * so an emoji is never split in half.
 */
function truncate(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').trim();
  const chars = Array.from(line);
  return chars.length <= max ? line : `${chars.slice(0, max - 1).join('')}…`;
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isMapOrSet(
  value: object,
): value is Map<unknown, unknown> | Set<unknown> {
  return value instanceof Map || value instanceof Set;
}

/** A hydrated Mongoose document or subdocument: read as its fields. */
function hasToObject(value: object): value is { toObject(): unknown } {
  return typeof (value as { toObject?: unknown }).toObject === 'function';
}

/** Text that is blank once whitespace is collapsed reads (none). */
function noneIfBlank(text: string): string {
  return text.trim() === '' ? SUMMARY_NONE : text;
}

/**
 * A value that is not a container: a primitive, a Date, or an instance that
 * prints itself (an ObjectId prints its hex, as `String()` did). Undefined for
 * lists, Maps, Sets, plain objects and Mongoose documents. May throw (a
 * getter, a Proxy, a toString): `readable` catches it.
 */
function scalarText(value: unknown): string | undefined {
  if (value === null || value === undefined) return SUMMARY_NONE;
  if (typeof value === 'string') return noneIfBlank(value);
  if (typeof value !== 'object') return String(value);
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
  }
  if (
    Array.isArray(value) ||
    isMapOrSet(value) ||
    isPlainObject(value) ||
    hasToObject(value)
  ) {
    return undefined;
  }
  return value.toString === Object.prototype.toString
    ? undefined
    : noneIfBlank(String(value));
}

function containerSize(value: object): number {
  if (Array.isArray(value)) return value.length;
  if (isMapOrSet(value)) return value.size;
  return Object.keys(value).length;
}

function isEmptyContainer(value: object): boolean {
  return containerSize(value) === 0;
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
  return Array.isArray(container) || isMapOrSet(container)
    ? countText(containerSize(container))
    : '{…}';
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
function summaryValue(input: unknown): string {
  const scalar = scalarText(input);
  if (scalar !== undefined) return truncate(scalar, SUMMARY_VALUE_MAX);
  const container = input as object;
  if (isEmptyContainer(container)) return SUMMARY_NONE;
  if (isMapOrSet(container)) return countText(container.size);
  if (!Array.isArray(container)) {
    // A Mongoose document prints its fields, not its internals or toString.
    const value = hasToObject(container) ? container.toObject() : container;
    if (value === null || typeof value !== 'object') {
      return truncate(scalarText(value) ?? SUMMARY_NONE, SUMMARY_VALUE_MAX);
    }
    const fields = Object.entries(value).map(
      ([key, field]) =>
        `${truncate(key, SUMMARY_ITEM_MAX)}: ${itemText(field)}`,
    );
    if (fields.length === 0) return SUMMARY_NONE;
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

/**
 * A summary is written beside a save that already happened, so it never
 * throws: a value that throws while being read (an own getter, a Proxy, a
 * throwing toString) reads (unreadable), and the error text is not printed.
 */
function readable(read: () => string): string {
  try {
    return read();
  } catch {
    return SUMMARY_UNREADABLE;
  }
}

export function summarizeActivityChanges(
  changes: readonly AdminActivityFieldChange[],
): string {
  if (changes.length === 0) return 'Updated';
  return changes
    .map((c) => {
      const field = readable(() => String(c.field));
      const from = readable(() => summaryValue(c.from));
      const to = readable(() => summaryValue(c.to));
      return `${field} ${from} → ${to}`;
    })
    .join('; ');
}
