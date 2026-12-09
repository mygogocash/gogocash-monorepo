import { createConnection, mongo, type Collection, Types } from 'mongoose';

import {
  QuestProvisionalScoreLease,
  QuestProvisionalScoreLeaseSchema,
} from 'src/quest-provisional-score/schemas/quest-provisional-score-lease.schema';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

type Row = Record<string, unknown>;

export const BROKEN_LEASE_STORE_CODE = 2;

/** MongoDB's own duplicate-key code, as the server raises it. */
const DUPLICATE_KEY_CODE = 11000;

function copy(row: Row): Row {
  return mongo.BSON.deserialize(mongo.BSON.serialize(row));
}

/** True when two rows serialize to the same bytes, as MongoDB judges a change. */
function sameRow(a: Row, b: Row): boolean {
  return Buffer.from(mongo.BSON.serialize(a)).equals(
    Buffer.from(mongo.BSON.serialize(b)),
  );
}

function serverError(code: number, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function isOperatorObject(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === 'object' &&
    !(value instanceof Date) &&
    !(value instanceof Types.ObjectId) &&
    Object.keys(value).some((key) => key.startsWith('$'))
  );
}

/** The filter's top-level equalities, which an upsert stores. */
function equalities(filter: Row): Row {
  return Object.fromEntries(
    Object.entries(filter).filter(
      ([key, value]) => !key.startsWith('$') && !isOperatorObject(value),
    ),
  );
}

/**
 * `$set`, `$setOnInsert`, `$unset` and `$inc` of top-level paths; anything
 * else throws, so an update that grows an operator fails loudly.
 */
function apply(row: Row, update: Row, inserting: boolean): void {
  for (const [operator, fields] of Object.entries(update)) {
    if (operator === '$setOnInsert' && !inserting) continue;
    for (const [path, value] of Object.entries(fields as Row)) {
      if (path.includes('.')) {
        throw new Error(`stand-in does not write the path ${path}`);
      }
      switch (operator) {
        case '$set':
        case '$setOnInsert':
          row[path] = value;
          break;
        case '$unset':
          delete row[path];
          break;
        case '$inc':
          row[path] = Number(row[path] ?? 0) + Number(value);
          break;
        default:
          throw new Error(`stand-in does not apply ${operator}`);
      }
    }
  }
}

/**
 * A collection stand-in under the real Mongoose QuestProvisionalScoreLease
 * model: the adapter's commands are built and cast by Mongoose as on MongoDB
 * (its timestamps, version key and insert defaults included), and the rows
 * are kept here without any cast. It answers `findOneAndUpdate` (an
 * after-image, with upsert) and `updateOne`, reads filters with
 * `mongoFilterMatches`, and keeps the schema's one unique key, `lease_key`,
 * so a second insert of a key fails with MongoDB's duplicate-key code. A
 * broken stand-in refuses both with code 2.
 */
function standIn(collection: Collection, rows: Row[], broken: boolean): void {
  function write(
    filter: Row,
    update: Row,
    upsert: boolean,
  ): { before: Row | null; after: Row | null } {
    if (broken) {
      throw serverError(BROKEN_LEASE_STORE_CODE, 'fixture lease store refused');
    }
    const found = rows.find((row) => mongoFilterMatches(row, filter));
    if (found) {
      const before = copy(found);
      apply(found, copy(update), false);
      return { before, after: copy(found) };
    }
    if (!upsert) return { before: null, after: null };
    const inserted: Row = {
      _id: new Types.ObjectId(),
      ...copy(equalities(filter)),
    };
    apply(inserted, copy(update), true);
    if (rows.some((row) => row.lease_key === inserted.lease_key)) {
      throw serverError(
        DUPLICATE_KEY_CODE,
        `E11000 duplicate key error dup key: { lease_key: "${String(inserted.lease_key)}" }`,
      );
    }
    rows.push(inserted);
    return { before: null, after: copy(inserted) };
  }

  jest.spyOn(collection, 'findOneAndUpdate').mockImplementation((async (
    filter: Row,
    update: Row,
    options?: { returnDocument?: string; upsert?: boolean },
  ) => {
    if (options?.returnDocument !== 'after') {
      throw new Error('stand-in answers only an after-image');
    }
    return write(filter, update, Boolean(options?.upsert)).after;
  }) as never);
  jest.spyOn(collection, 'updateOne').mockImplementation((async (
    filter: Row,
    update: Row,
    options?: { upsert?: boolean },
  ) => {
    if (Array.isArray(update)) throw new Error('no pipeline updates');
    const { before, after } = write(filter, update, Boolean(options?.upsert));
    return {
      acknowledged: true,
      matchedCount: before ? 1 : 0,
      // As on the server, a row that matches but is left as it was (the same
      // fields, the same `updatedAt`) counts as matched and not modified.
      modifiedCount: before && after && !sameRow(before, after) ? 1 : 0,
      upsertedCount: 0,
      upsertedId: null,
    };
  }) as never);
}

/** The QuestProvisionalScoreLease model over an in-memory collection. */
export function fakeQuestProvisionalScoreLeaseStore(broken = false) {
  const connection = createConnection();
  const model = connection.model(
    QuestProvisionalScoreLease.name,
    QuestProvisionalScoreLeaseSchema,
  );
  const rows: Row[] = [];
  standIn(model.collection, rows, broken);

  return {
    model,
    close: () => connection.close(),
    async reset() {
      rows.length = 0;
    },
    async store(seed: Row[]) {
      rows.push(...seed.map(copy));
    },
    async stored() {
      return rows.map(copy);
    },
  };
}
