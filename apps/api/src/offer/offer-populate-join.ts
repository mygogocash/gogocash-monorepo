/**
 * The two halves of a `populate` that a read made of plain rows has to repeat
 * (#6463 Part 13): which ids a page of rows names (so the lookup is the command
 * `populate` sent), and what each row shows in place of its stored id.
 *
 * The rules are Mongoose's own for a path read as it is stored, without a cast:
 * the public coupon reads are lean, so `offer_id` is whatever the row stores.
 * They are the rules `missing-order-claim.mongo.adapter.ts` follows for the
 * claim's `Mixed` id paths (#6463 Part 12), written out again here so that
 * adapter, which a review has passed, stays as it is.
 *
 * One family joins differently from populate, and the differential fuzz of this
 * Part names it (`offer-coupon-read.populate-fuzz.mongo.spec.ts`): a stored
 * array whose first element is itself an array, or an object holding an `_id`,
 * is joined to one document or `null` where populate joins an array of
 * documents or that document. No coupon is written that way.
 */

type Row = Record<string, unknown>;

/**
 * The ids a page of rows names in `field`, as `populate` collected them:
 * - a key that is missing adds nothing, a stored `null` adds `null`;
 * - an object that holds an `_id` adds that `_id`;
 * - an array adds each of its elements, nested arrays included, and an empty
 *   array adds nothing;
 * - the list is made unique the way Mongoose makes it: text, numbers and `null`
 *   by value (so an id and the same id as text stay apart), ids by their hex,
 *   and every other value, objects included, each time it appears.
 * Mongoose casts the text to an id when it sends the query. When every value is
 * `null`, nothing is read.
 */
export function idsNamedBy(rows: readonly Row[], field: string): unknown[] {
  const seenValues = new Set<unknown>();
  const seenIds = new Set<string>();
  const ids: unknown[] = [];
  for (const id of rows.flatMap((row) => populatedIds(row[field]))) {
    if (typeof id === 'number' || typeof id === 'string' || id == null) {
      if (seenValues.has(id)) continue;
      seenValues.add(id);
    } else if (isObjectId(id)) {
      if (seenIds.has(id.toHexString())) continue;
      seenIds.add(id.toHexString());
    }
    ids.push(id);
  }
  return ids.every((id) => id === null) ? [] : ids;
}

/** What one stored value names: see `idsNamedBy`. */
function populatedIds(stored: unknown): unknown[] {
  if (stored === undefined) return [];
  const named = holdsId(stored) ? stored._id : stored;
  return Array.isArray(named) ? deepFlatten(named) : [named];
}

function deepFlatten(list: readonly unknown[]): unknown[] {
  return list.flatMap((item) =>
    Array.isArray(item) ? deepFlatten(item) : item === undefined ? [] : [item],
  );
}

/** An object other than an id that holds an `_id`, such as `{ _id: <id> }`. */
function holdsId(value: unknown): value is { _id: unknown } {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !isObjectId(value) &&
    (value as { _id?: unknown })._id != null
  );
}

function isObjectId(value: unknown): value is { toHexString(): string } {
  return (
    value !== null &&
    typeof value === 'object' &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId'
  );
}

/**
 * `{ [field]: what the row names }`: the stored value is replaced by the
 * document of the id it names, or by `null` when that id is not stored; a row
 * that stores no key keeps none, and an empty array stays as it is. A stored
 * array names its FIRST element, as populate joined it, except an array whose
 * first element is an array or an object holding an `_id`, which populate joins
 * differently (see the top of this file).
 */
export function joined(
  field: string,
  stored: unknown,
  byId: ReadonlyMap<string, Row>,
): Row {
  if (stored === undefined) return {};
  const named = holdsId(stored) ? stored._id : stored;
  if (Array.isArray(named)) {
    if (named.length === 0) return {};
    return { [field]: documentOf(named[0], byId) };
  }
  return { [field]: documentOf(named, byId) };
}

function documentOf(id: unknown, byId: ReadonlyMap<string, Row>) {
  return id === null ? null : (byId.get(String(id)) ?? null);
}
