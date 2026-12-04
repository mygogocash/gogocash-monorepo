import { isDeepStrictEqual } from 'node:util';
import { createConnection, mongo, Types, type Collection } from 'mongoose';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { projectFields } from 'src/test-support/project-fields';
import type { CatalogSeed } from '../quest-task-catalog.port.contract';
import { Quest, QuestSchema } from '../schemas/quest.schema';
import {
  QuestTaskActivity,
  QuestTaskActivitySchema,
} from '../schemas/quest-task-activity.schema';

type Row = Record<string, unknown>;

function copy(row: Row): Row {
  return mongo.BSON.deserialize(mongo.BSON.serialize(row));
}

/**
 * MongoDB's sort order across the BSON types this fake models: a missing field
 * sorts as null, then numbers, strings, ObjectIds and Dates. An ObjectId and
 * its hex string are two types, never equal (#7608 review, CR1).
 */
const SORT_RANK = { null: 1, number: 2, string: 3, objectId: 4, date: 5 };

function sortType(value: unknown): keyof typeof SORT_RANK {
  if (value == null) return 'null';
  if (value instanceof Types.ObjectId) return 'objectId';
  if (value instanceof Date) return 'date';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'string') return 'string';
  throw new Error('Unsupported stand-in sort values');
}

function compare(left: unknown, right: unknown): number {
  const leftType = sortType(left);
  const rightType = sortType(right);
  if (leftType !== rightType) return SORT_RANK[leftType] - SORT_RANK[rightType];
  if (leftType === 'null' || isDeepStrictEqual(left, right)) return 0;
  const a = left instanceof Types.ObjectId ? left.toHexString() : left;
  const b = right instanceof Types.ObjectId ? right.toHexString() : right;
  return (a as string) < (b as string) ? -1 : 1;
}

function standIn(collection: Collection, broken: boolean) {
  const rows: Row[] = [];
  let uniqueActor = false;
  function read(
    filter: Row,
    options?: { sort?: unknown; projection?: unknown; limit?: number },
  ) {
    if (broken)
      throw Object.assign(new Error('fixture read refused'), { code: 2 });
    let found = rows.filter((row) => mongoFilterMatches(row, filter));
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
    if (options?.limit) found = found.slice(0, options.limit);
    return found.map((row) =>
      copy(options?.projection ? projectFields(row, options.projection)! : row),
    );
  }

  jest
    .spyOn(collection, 'findOne')
    .mockImplementation(
      async (filter, options) => read(filter as Row, options)[0] ?? null,
    );
  jest.spyOn(collection, 'find').mockImplementation(
    (filter, options) =>
      ({
        toArray: async () => read(filter as Row, options),
      }) as never,
  );
  jest
    .spyOn(collection, 'updateOne')
    .mockImplementation(async (filter, update, options) => {
      if (broken)
        throw Object.assign(new Error('fixture write refused'), { code: 166 });

      const row = rows.find((candidate) =>
        mongoFilterMatches(candidate, filter as Row),
      );
      const { $set, $setOnInsert, $inc, $max, ...rest } = update as Record<
        string,
        Row
      >;
      if (Object.keys(rest).length)
        throw new Error('Unsupported stand-in update operator');
      if (!row && !options?.upsert)
        return {
          acknowledged: true,
          matchedCount: 0,
          modifiedCount: 0,
          upsertedCount: 0,
          upsertedId: null,
        };

      const next = row ?? {
        _id: new Types.ObjectId(),
        ...filter,
        ...$setOnInsert,
      };
      if (
        !row &&
        rows.some(
          (stored) =>
            stored.dedupe_key === next.dedupe_key ||
            (uniqueActor && stored.actor_key === next.actor_key),
        )
      )
        throw Object.assign(new Error('fixture unique key refused'), {
          code: 11000,
        });

      Object.assign(next, $set);
      for (const [key, value] of Object.entries($inc ?? {})) {
        const previous = next[key] ?? 0;
        if (typeof previous !== 'number' || typeof value !== 'number')
          throw new Error('Unsupported stand-in increment');
        next[key] = previous + value;
      }
      for (const [key, value] of Object.entries($max ?? {})) {
        if (compare(value, next[key]) > 0) next[key] = value;
      }
      if (!row) rows.push(next);
      return {
        acknowledged: true,
        matchedCount: Number(Boolean(row)),
        modifiedCount: Number(Boolean(row)),
        upsertedCount: Number(!row),
        upsertedId: row ? null : (next._id as Types.ObjectId),
      };
    });
  return {
    rows,
    setUniqueActor(value: boolean) {
      uniqueActor = value;
    },
  };
}

/** The adapter uses Mongoose queries and populate over in-memory collections. */
export function fakeQuestCatalogInsightsStore(broken = false) {
  const connection = createConnection();
  const quest = connection.model(Quest.name, QuestSchema);
  const offer = connection.model(Offer.name, OfferSchema);
  const brand = connection.model(Brand.name, BrandSchema);
  const activity = connection.model(
    QuestTaskActivity.name,
    QuestTaskActivitySchema,
  );
  const quests = standIn(quest.collection, broken).rows;
  const offers = standIn(offer.collection, broken).rows;
  const brands = standIn(brand.collection, broken).rows;
  const events = standIn(activity.collection, broken);

  return {
    models: { quest, offer, brand, activity },
    close: () => connection.close(),
    async reset() {
      for (const rows of [quests, offers, brands, events.rows]) rows.length = 0;
    },
    async seed(seed: CatalogSeed) {
      quests.push(...(seed.quests ?? []).map(copy));
      offers.push(...(seed.offers ?? []).map(copy));
      brands.push(...(seed.brands ?? []).map(copy));
    },
    async storedEvents() {
      return events.rows.map(copy);
    },
    async withActorUniqueness(work: () => Promise<void>) {
      events.setUniqueActor(true);
      try {
        await work();
      } finally {
        events.setUniqueActor(false);
      }
    },
  };
}
