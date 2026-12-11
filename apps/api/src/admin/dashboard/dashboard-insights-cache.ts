/**
 * Bounded in-process TTL + single-flight cache for admin dashboard insights.
 *
 * Kept separate from Nest's `CACHE_MANAGER` so existing `DashboardService`
 * unit specs (which mock `cacheManager.get` for `growth_truth` only) remain
 * isolated and deterministic.
 *
 * When `ttlMs <= 0` (the default under `NODE_ENV === 'test'`), every lookup
 * executes `compute()` directly with zero cross-call caching.
 */
export interface DashboardInsightsCacheOptions {
  /** Cache entry lifetime in milliseconds. `<= 0` disables caching. */
  ttlMs: number;
  /** Maximum distinct keys retained before oldest-insertion eviction. */
  maxEntries?: number;
  /** Clock hook for deterministic tests. */
  now?: () => number;
}

type CacheEntry<T> = {
  value: T;
  expiresAt: number;
};

const DEFAULT_MAX_ENTRIES = 64;

export class DashboardInsightsCache<T> {
  private readonly entries = new Map<string, CacheEntry<T>>();
  private readonly inFlight = new Map<string, Promise<T>>();
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(private readonly options: DashboardInsightsCacheOptions) {
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
    this.now = options.now ?? (() => Date.now());
  }

  get ttlMs(): number {
    return this.options.ttlMs;
  }

  getOrCompute(key: string, compute: () => Promise<T>): Promise<T> {
    if (this.options.ttlMs <= 0) {
      return compute();
    }

    const nowMs = this.now();
    const cached = this.entries.get(key);
    if (cached && cached.expiresAt > nowMs) {
      return Promise.resolve(cached.value);
    }
    if (cached) {
      this.entries.delete(key);
    }

    const existingFlight = this.inFlight.get(key);
    if (existingFlight) {
      return existingFlight;
    }

    const flight = compute().then(
      (value) => {
        if (this.inFlight.get(key) === flight) {
          this.inFlight.delete(key);
          this.set(key, value);
        }
        return value;
      },
      (error) => {
        if (this.inFlight.get(key) === flight) {
          this.inFlight.delete(key);
        }
        throw error;
      },
    );
    this.inFlight.set(key, flight);
    return flight;
  }

  clear(): void {
    this.entries.clear();
    this.inFlight.clear();
  }

  private set(key: string, value: T): void {
    const expiresAt = this.now() + this.options.ttlMs;
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }
    this.entries.set(key, { value, expiresAt });
  }
}

export const DASHBOARD_INSIGHTS_CACHE_TTL_MS = 30_000;
export const DASHBOARD_MYCASHBACK_CACHE_TTL_MS = 10 * 60 * 1000;

export function resolveDashboardCacheTtlMs(
  defaultTtlMs: number,
  env: NodeJS.ProcessEnv = process.env,
): number {
  if (env.NODE_ENV === 'test') {
    return 0;
  }
  return defaultTtlMs;
}
