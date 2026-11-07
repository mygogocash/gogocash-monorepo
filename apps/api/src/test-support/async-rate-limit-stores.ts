import type { Connection } from 'mongoose';

import { MongoRateLimitHitStore } from 'src/auth/mongo-rate-limit.store';
import {
  MemoryRateLimitHitStore,
  type RateLimitHitStore,
} from 'src/auth/rate-limit.store';

/**
 * #5706 review r1 M1: production installs `MongoRateLimitHitStore`, whose
 * `tryConsume` answers with a Promise, while `MemoryRateLimitHitStore` (every
 * guard spec's default) answers at once. A spec that only ever meets the
 * in-memory store never runs a guard's async branch, so a guard that stopped
 * refusing in production would stay green. These two stores answer the way
 * production does: on a later turn of the event loop.
 */

/** Resolves on a later turn of the event loop, as a Mongo round trip does. */
function laterTick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** The in-memory budget, answered on a later tick. */
export function laterTickMemoryStore(): RateLimitHitStore {
  const inner = new MemoryRateLimitHitStore();
  return {
    async tryConsume(key, now, windowMs, max) {
      await laterTick();
      return inner.tryConsume(key, now, windowMs, max);
    },
  };
}

type HitDoc = { _id: string; hits: number[]; expiresAt: Date };

type WindowedHits = {
  $filter: {
    input: { $ifNull: ['$hits', []] };
    as: 'h';
    cond: { $gt: ['$$h', number] };
  };
};

type ConsumeFilter = {
  _id: string;
  $expr: { $lt: [{ $size: WindowedHits }, number] };
};

type ConsumePipeline = Array<{
  $set: { hits: { $concatArrays: [WindowedHits, [number]] }; expiresAt: Date };
}>;

function cutoffOf(windowed: WindowedHits): number {
  const cutoff = windowed?.$filter?.cond?.$gt?.[1];
  if (typeof cutoff !== 'number') {
    throw new Error('rate_limit_hits fake: unexpected windowed-hits shape');
  }
  return cutoff;
}

/**
 * The production store class over an in-memory `rate_limit_hits` collection.
 * Each call waits a tick, then applies its filter and update in one step, as
 * Mongo does for one document, so concurrent callers interleave between the
 * store's `findOneAndUpdate`, `findOne` and `insertOne` the way they do on a
 * real server (including the E11000 race on a key's first hit). Atlas's
 * refusal of `$expr` in an upsert predicate is kept (#2083).
 */
export function fakeMongoRateLimitStore(): RateLimitHitStore {
  const docs = new Map<string, HitDoc>();
  const collection = {
    async findOne({ _id }: { _id: string }) {
      await laterTick();
      const doc = docs.get(_id);
      return doc ? { ...doc, hits: [...doc.hits] } : null;
    },
    async insertOne(doc: HitDoc) {
      await laterTick();
      if (docs.has(doc._id)) {
        throw Object.assign(new Error('E11000 duplicate key'), {
          code: 11000,
        });
      }
      docs.set(doc._id, { ...doc, hits: [...doc.hits] });
      return { acknowledged: true };
    },
    async findOneAndUpdate(
      filter: ConsumeFilter,
      pipeline: ConsumePipeline,
      options?: { upsert?: boolean },
    ) {
      await laterTick();
      if (options?.upsert && filter.$expr) {
        throw Object.assign(
          new Error(
            '$expr is not allowed in the query predicate for an upsert',
          ),
          { name: 'MongoServerError' },
        );
      }
      const existing = docs.get(filter._id);
      if (!existing) return null;
      const [{ $size: counted }, max] = filter.$expr.$lt;
      const kept = existing.hits.filter((ts) => ts > cutoffOf(counted));
      if (kept.length >= max) return null;
      const [windowed, [now]] = pipeline[0].$set.hits.$concatArrays;
      const next: HitDoc = {
        _id: filter._id,
        hits: [...existing.hits.filter((ts) => ts > cutoffOf(windowed)), now],
        expiresAt: pipeline[0].$set.expiresAt,
      };
      docs.set(filter._id, next);
      return { ...next, hits: [...next.hits] };
    },
  };
  const connection = { collection: () => collection };
  return new MongoRateLimitHitStore(connection as unknown as Connection);
}
