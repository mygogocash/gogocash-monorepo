import { isDeepStrictEqual } from 'node:util';
import { createConnection, mongo, Types, type Collection } from 'mongoose';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { projectFields } from 'src/test-support/project-fields';
import type { CatalogSeed } from '../quest-task-catalog.port.contract';
import { Quest, QuestSchema } from '../schemas/quest.schema';

type Row = Record<string, unknown>;

function copy(row: Row): Row {
  return mongo.BSON.deserialize(mongo.BSON.serialize(row));
}

function isOperand(value: unknown): value is Row {
  return (
    value !== null &&
    typeof value === 'object' &&
    !(value instanceof Types.ObjectId) &&
    !(value instanceof Date) &&
    !Array.isArray(value)
  );
}

/** `{ field: { $eq: value } }` reads as `{ field: value }`, as MongoDB reads it. */
function withoutEq(filter: Row): Row {
  return Object.fromEntries(
    Object.entries(filter).map(([field, condition]) =>
      isOperand(condition) &&
      Object.keys(condition).length === 1 &&
      '$eq' in condition
        ? [field, condition.$eq]
        : [field, condition],
    ),
  );
}

function matches(row: Row, filter: Row): boolean {
  return mongoFilterMatches(row, withoutEq(filter));
}

/** A missing field and a stored null sort and index as the same key. */
function keyValue(value: unknown): unknown {
  return value === undefined ? null : value;
}

function sameKey(left: unknown, right: unknown): boolean {
  const a = keyValue(left);
  const b = keyValue(right);
  if (a instanceof Types.ObjectId || b instanceof Types.ObjectId) {
    return (
      a instanceof Types.ObjectId && b instanceof Types.ObjectId && a.equals(b)
    );
  }
  return isDeepStrictEqual(a, b);
}

/**
 * The quests collection's unique indexes (`QuestSchema`): `_id`, the two
 * sparse request keys and the sparse lineage pair. A sparse index leaves out
 * a row that has none of its fields.
 */
const UNIQUE_INDEXES: Array<{ name: string; fields: string[] }> = [
  { name: '_id_', fields: ['_id'] },
  { name: 'revision_request_key_1', fields: ['revision_request_key'] },
  { name: 'publish_request_key_1', fields: ['publish_request_key'] },
  {
    name: 'revision_of_1_revision_number_1',
    fields: ['revision_of', 'revision_number'],
  },
];

function duplicateOf(rows: Row[], candidate: Row, self?: Row): Error | null {
  for (const { name, fields } of UNIQUE_INDEXES) {
    if (fields.every((field) => candidate[field] === undefined)) continue;
    const taken = rows.some(
      (row) =>
        row !== self &&
        fields.some((field) => row[field] !== undefined) &&
        fields.every((field) => sameKey(row[field], candidate[field])),
    );
    if (taken) {
      return Object.assign(
        new Error(`E11000 duplicate key error: ${name} (fixture)`),
        { code: 11000 },
      );
    }
  }
  return null;
}

/** One update as MongoDB applies it: `$set` and, on insert, `$setOnInsert`. */
function applyUpdate(row: Row, update: Row, inserting: boolean): Row {
  const next = copy(row);
  for (const [operator, fields] of Object.entries(update)) {
    if (operator !== '$set' && operator !== '$setOnInsert') {
      throw new Error(`stand-in does not apply ${operator}`);
    }
    if (operator === '$setOnInsert' && !inserting) continue;
    for (const [path, value] of Object.entries(fields as Row)) {
      if (path.includes('.')) throw new Error('stand-in sets top-level paths');
      next[path] = value;
    }
  }
  return next;
}

/** The equality fields of an upsert's filter, which MongoDB copies into the new row. */
function upsertSeed(filter: Row): Row {
  const seed: Row = {};
  for (const [path, value] of Object.entries(withoutEq(filter))) {
    if (!path.startsWith('$') && !isOperand(value)) seed[path] = value;
  }
  return seed;
}

const SORT_RANK = { null: 1, number: 2, objectId: 3 };

function sortType(value: unknown): keyof typeof SORT_RANK {
  if (value == null) return 'null';
  if (value instanceof Types.ObjectId) return 'objectId';
  if (typeof value === 'number') return 'number';
  throw new Error('Unsupported stand-in sort values');
}

function compare(left: unknown, right: unknown): number {
  const leftType = sortType(left);
  const rightType = sortType(right);
  if (leftType !== rightType) return SORT_RANK[leftType] - SORT_RANK[rightType];
  if (leftType === 'null') return 0;
  if (leftType === 'number') return (left as number) - (right as number);
  return (left as Types.ObjectId)
    .toHexString()
    .localeCompare((right as Types.ObjectId).toHexString());
}

function standIn(collection: Collection, broken: boolean) {
  const rows: Row[] = [];
  const readRefused = () =>
    Object.assign(new Error('fixture read refused'), { code: 2 });
  function read(
    filter: Row,
    options?: { sort?: unknown; projection?: unknown },
  ): Row[] {
    if (broken) throw readRefused();
    const found = rows.filter((row) => matches(row, filter));
    const sort = Object.entries(options?.sort ?? {});
    if (sort.length) {
      found.sort((a, b) => {
        for (const [key, direction] of sort) {
          if (direction !== 1 && direction !== -1)
            throw new Error('Unsupported stand-in sort direction');
          const order = compare(a[key], b[key]);
          if (order) return direction * order;
        }
        return 0;
      });
    }
    return found.map((row) =>
      copy(options?.projection ? projectFields(row, options.projection)! : row),
    );
  }

  jest
    .spyOn(collection, 'findOne')
    .mockImplementation(
      async (filter, options) =>
        (read(filter as Row, options)[0] ?? null) as never,
    );
  jest.spyOn(collection, 'find').mockImplementation(
    (filter, options) =>
      ({
        toArray: async () => read(filter as Row, options),
      }) as never,
  );
  jest
    .spyOn(collection, 'findOneAndUpdate')
    // The driver's overloads hide the options argument Mongoose passes.
    .mockImplementation((async (
      filter: Row,
      update: Row,
      options?: { upsert?: boolean; returnDocument?: string },
    ) => {
      if (broken) {
        throw Object.assign(new Error('fixture write refused'), { code: 166 });
      }
      if (options?.returnDocument !== 'after') {
        throw new Error('stand-in answers returnDocument after only');
      }
      const index = rows.findIndex((row) => matches(row, filter));
      if (index >= 0) {
        const next = applyUpdate(rows[index], update, false);
        const duplicate = duplicateOf(rows, next, rows[index]);
        if (duplicate) throw duplicate;
        rows[index] = next;
        return copy(next);
      }
      if (!options?.upsert) return null;
      const inserted = applyUpdate(upsertSeed(filter), update, true);
      inserted._id ??= new Types.ObjectId();
      const duplicate = duplicateOf(rows, inserted);
      if (duplicate) throw duplicate;
      rows.push(inserted);
      return copy(inserted);
    }) as never);
  return rows;
}

/**
 * #6403 Part 13b-2: the quests and offers of the revision workflow on
 * in-memory collections. The adapter runs its Mongoose queries unchanged;
 * the stand-in answers the driver calls they make, refuses what the quests'
 * unique indexes refuse, and, when broken, fails every read (code 2) and
 * refuses every write (code 166), as the failing view on MongoDB does.
 */
export function fakeQuestRevisionStore(broken = false) {
  const connection = createConnection();
  const quest = connection.model(Quest.name, QuestSchema);
  const offer = connection.model(Offer.name, OfferSchema);
  const quests = standIn(quest.collection, broken);
  const offers = standIn(offer.collection, broken);

  return {
    models: { quest, offer },
    close: () => connection.close(),
    async reset() {
      quests.length = 0;
      offers.length = 0;
    },
    async seed(seed: CatalogSeed) {
      // As an ordered `insertMany`: the rows before a clash stay, then it rejects.
      for (const row of (seed.quests ?? []).map(copy)) {
        const clash = duplicateOf(quests, row);
        if (clash) throw clash;
        quests.push(row);
      }
      offers.push(...(seed.offers ?? []).map(copy));
    },
    async storedQuests() {
      return quests.map(copy);
    },
  };
}
