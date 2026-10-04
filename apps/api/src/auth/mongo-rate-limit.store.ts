import { Injectable, Logger } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';

import {
  RATE_LIMIT_HITS_COLLECTION,
  RATE_LIMIT_HITS_TTL_INDEX,
} from './rate-limit-hits.indexes';
import {
  RATE_LIMIT_MAX_TRACKED_WINDOW_MS,
  RateLimitConsumeResult,
  RateLimitHitStore,
} from './rate-limit.store';

export { RATE_LIMIT_HITS_COLLECTION };

type RateLimitHitDoc = {
  _id: string;
  hits: number[];
  expiresAt: Date;
};

function isDuplicateKey(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code: unknown }).code === 11000
  );
}

function filteredHits(cutoff: number) {
  return {
    $filter: {
      input: { $ifNull: ['$hits', []] },
      as: 'h',
      cond: { $gt: ['$$h', cutoff] },
    },
  };
}

/**
 * #2068 — shared sliding-window store for API replicas.
 *
 * Consume is `$expr: size < max` plus a pipeline `$concatArrays` append, with
 * no upsert. Atlas rejects `$expr` in an upsert predicate (`$expr is not
 * allowed in the query predicate for an upsert`) — that 500'd every
 * first-bucket hit on production after #2068 (#2083: consent, register,
 * refresh, tracking-link). A missing doc is `insertOne`; an E11000 race
 * retries the `$expr` update. Concurrent callers still serialize on the
 * document. That is not × replica count and not last-write-wins.
 *
 * Mongo errors propagate: rate-limited routes already need Mongo for the
 * handler (login, mint, postback), so a 500 here is fail-closed vs an
 * unbounded in-memory fallback.
 */
@Injectable()
export class MongoRateLimitHitStore implements RateLimitHitStore {
  private readonly logger = new Logger(MongoRateLimitHitStore.name);

  constructor(@InjectConnection() private readonly connection: Connection) {}

  async tryConsume(
    key: string,
    now: number,
    windowMs: number,
    max: number,
  ): Promise<RateLimitConsumeResult> {
    const cutoff = now - windowMs;
    const windowed = filteredHits(cutoff);
    const filter = {
      _id: key,
      $expr: { $lt: [{ $size: windowed }, max] },
    };
    const pipeline = [
      {
        $set: {
          hits: { $concatArrays: [windowed, [now]] },
          expiresAt: new Date(now + RATE_LIMIT_MAX_TRACKED_WINDOW_MS),
        },
      },
    ];

    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const updated = await this.col().findOneAndUpdate(filter, pipeline, {
          returnDocument: 'after',
        });
        if (updated) {
          return { allowed: true, recent: updated.hits ?? [] };
        }
        const existing = await this.col().findOne({ _id: key });
        if (!existing) {
          try {
            await this.col().insertOne({
              _id: key,
              hits: [now],
              expiresAt: new Date(now + RATE_LIMIT_MAX_TRACKED_WINDOW_MS),
            });
            return { allowed: true, recent: [now] };
          } catch (error) {
            if (!isDuplicateKey(error)) throw error;
            continue;
          }
        }
        const recent = (existing.hits ?? []).filter((ts) => ts > cutoff);
        if (recent.length >= max) {
          return { allowed: false, recent };
        }
      } catch (error) {
        if (!isDuplicateKey(error)) throw error;
      }
    }
    return { allowed: false, recent: await this.peek(key, now, windowMs) };
  }

  async ensureIndexes(): Promise<void> {
    try {
      await this.connection
        .collection(RATE_LIMIT_HITS_COLLECTION)
        .createIndex(
          { ...RATE_LIMIT_HITS_TTL_INDEX.key },
          { expireAfterSeconds: RATE_LIMIT_HITS_TTL_INDEX.expireAfterSeconds },
        );
    } catch (error) {
      this.logger.warn(
        `rate-limit TTL index skipped: ${
          error instanceof Error ? error.name : 'unknown'
        }`,
      );
    }
  }

  private async peek(
    key: string,
    now: number,
    windowMs: number,
  ): Promise<number[]> {
    const cutoff = now - windowMs;
    const current = await this.col().findOne({ _id: key });
    return (current?.hits ?? []).filter((ts) => ts > cutoff);
  }

  private col() {
    return this.connection.collection<RateLimitHitDoc>(
      RATE_LIMIT_HITS_COLLECTION,
    );
  }
}
