import { Injectable } from '@nestjs/common';

/** TTL is the multi-replica consistency guarantee (API is 1-replica today). */
export const CONSENT_DECISION_CACHE_TTL_MS = 60_000;

/** Hard cap with insertion-order pruning — not LRU. */
export const CONSENT_DECISION_CACHE_MAX_ENTRIES = 10_000;

export type ConsentDecisionCacheKey = {
  consentId: string;
  userId: string;
  purposeCode: string;
};

type CacheEntry = {
  value: boolean;
  expiresAt: number;
};

/**
 * In-process cache for PDPA purpose-grant decisions used by analytics.
 *
 * Deliberately NOT `@nestjs/cache-manager`: that module is registered
 * independently in several places with no shared instance or invalidation
 * handle. `recordConsent` / `linkConsentToUser` own invalidation here.
 */
@Injectable()
export class ConsentDecisionCacheService {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly inflight = new Map<string, Promise<boolean>>();

  async getOrCompute(
    key: ConsentDecisionCacheKey,
    compute: () => Promise<boolean>,
  ): Promise<boolean> {
    const cacheKey = this.serializeKey(key);
    const hit = this.entries.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      return hit.value;
    }

    if (hit) {
      this.entries.delete(cacheKey);
    }

    const existing = this.inflight.get(cacheKey);
    if (existing) {
      return existing;
    }

    const flight = (async (): Promise<boolean> => {
      try {
        const value = await compute();
        // Skip write if invalidate() dropped this flight mid-request.
        if (this.inflight.get(cacheKey) === flight) {
          this.write(cacheKey, value);
        }
        return value;
      } finally {
        if (this.inflight.get(cacheKey) === flight) {
          this.inflight.delete(cacheKey);
        }
      }
    })();

    this.inflight.set(cacheKey, flight);
    return flight;
  }

  invalidate(input: { consentId?: string; userId?: string }): void {
    const consentId = input.consentId?.trim();
    const userId = input.userId?.trim();
    if (!consentId && !userId) {
      return;
    }

    for (const key of this.entries.keys()) {
      if (this.matches(key, consentId, userId)) {
        this.entries.delete(key);
      }
    }

    for (const key of this.inflight.keys()) {
      if (this.matches(key, consentId, userId)) {
        this.inflight.delete(key);
      }
    }
  }

  private write(cacheKey: string, value: boolean): void {
    if (!this.entries.has(cacheKey)) {
      while (this.entries.size >= CONSENT_DECISION_CACHE_MAX_ENTRIES) {
        const oldest = this.entries.keys().next().value;
        if (oldest === undefined) {
          break;
        }
        this.entries.delete(oldest);
      }
    }

    this.entries.set(cacheKey, {
      value,
      expiresAt: Date.now() + CONSENT_DECISION_CACHE_TTL_MS,
    });
  }

  private serializeKey(key: ConsentDecisionCacheKey): string {
    return `${key.consentId}\0${key.userId}\0${key.purposeCode}`;
  }

  private matches(
    cacheKey: string,
    consentId: string | undefined,
    userId: string | undefined,
  ): boolean {
    const [cachedConsentId = '', cachedUserId = ''] = cacheKey.split('\0');
    if (consentId && cachedConsentId === consentId) {
      return true;
    }
    if (userId && cachedUserId === userId) {
      return true;
    }
    return false;
  }
}
