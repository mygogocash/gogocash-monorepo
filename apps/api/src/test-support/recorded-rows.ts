import { isDeepStrictEqual } from 'node:util';

import type { Connection } from 'mongoose';

import type { EffectSource } from './recorded-response';

export type RecordedRowChange = {
  op: 'inserted' | 'updated' | 'deleted';
  row: Record<string, unknown>;
};

export type ChangedRowsOptions = {
  /** Omit `_id` on newly inserted rows (for collections with generated ObjectIds). */
  omitInsertedId?: boolean;
};

const OP_RANK: Record<RecordedRowChange['op'], number> = {
  inserted: 0,
  updated: 1,
  deleted: 2,
};

function isObjectId(value: unknown): value is { toHexString(): string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  );
}

/** Extended JSON so a Date, an ObjectId, a number and a string stay distinct. */
function normalizeValue(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (isObjectId(value)) return { $oid: value.toHexString() };
  if (Array.isArray(value)) return value.map(normalizeValue);
  if (value && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(
      value as Record<string, unknown>,
    )) {
      if (key === '__v') continue;
      out[key] = normalizeValue(inner);
    }
    return out;
  }
  return value;
}

function normalizeRow(doc: Record<string, unknown>): Record<string, unknown> {
  return normalizeValue(doc) as Record<string, unknown>;
}

function comparableId(id: unknown): string {
  if (id === undefined || id === null) return '';
  if (typeof id === 'string' || typeof id === 'number') return String(id);
  if (typeof id === 'object') {
    const tagged = id as { $oid?: unknown; $date?: unknown };
    if (typeof tagged.$oid === 'string') return tagged.$oid;
    if (typeof tagged.$date === 'string') return tagged.$date;
  }
  return String(id);
}

function compareChanges(a: RecordedRowChange, b: RecordedRowChange): number {
  const opDiff = OP_RANK[a.op] - OP_RANK[b.op];
  if (opDiff !== 0) return opDiff;
  const idA = comparableId(a.row._id);
  const idB = comparableId(b.row._id);
  if (idA !== idB) return idA < idB ? -1 : 1;
  const jsonA = JSON.stringify(a.row);
  const jsonB = JSON.stringify(b.row);
  return jsonA === jsonB ? 0 : jsonA < jsonB ? -1 : 1;
}

/**
 * Effect source for rows inserted, updated/replaced, or deleted in `collection`
 * during a recorded step. Unlike `newRowsIn` (which only sees newly inserted
 * rows), this tracks mutations to existing rows and deletions as well.
 */
export function changedRowsIn(
  connection: () => Connection,
  collection: string,
  options: ChangedRowsOptions = {},
): EffectSource {
  let before = new Map<string, Record<string, unknown>>();
  const readRows = () =>
    connection()
      .collection(collection)
      .find({}, { sort: { _id: 1 } })
      .toArray();

  return {
    begin: async () => {
      before = new Map<string, Record<string, unknown>>();
      for (const doc of await readRows()) {
        before.set(
          String(doc._id),
          normalizeRow(doc as Record<string, unknown>),
        );
      }
    },
    end: async (): Promise<RecordedRowChange[]> => {
      const seen = new Set<string>();
      const changes: RecordedRowChange[] = [];

      for (const raw of await readRows()) {
        const key = String(raw._id);
        seen.add(key);
        const after = normalizeRow(raw as Record<string, unknown>);
        const prev = before.get(key);
        if (!prev) {
          const row = { ...after };
          if (options.omitInsertedId) delete row._id;
          changes.push({ op: 'inserted', row });
        } else if (!isDeepStrictEqual(prev, after)) {
          changes.push({ op: 'updated', row: after });
        }
      }

      for (const [key, prev] of before) {
        if (!seen.has(key)) {
          changes.push({ op: 'deleted', row: prev });
        }
      }

      changes.sort(compareChanges);
      return changes;
    },
  };
}
