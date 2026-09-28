import { BadGatewayException, Logger } from '@nestjs/common';
import {
  type RateLimitHitStore,
  sharedRateLimitStore,
} from 'src/auth/rate-limit.store';

/**
 * Optimise's Kong gateway allows 5 requests per minute for the whole account:
 * every web replica and the worker draw on the same 5. The budget lives in
 * the shared Mongo sliding window (`rate_limit_hits`, #2068) under one key.
 */
const GATEWAY_KEY = 'optimise:gateway';
const GATEWAY_WINDOW_MS = 60_000;
const GATEWAY_LIMIT = 5;

/**
 * Budget split (#2881 intent: leave headroom for customers).
 *
 * Both priorities consume from the same key. An interactive call (Shop Now
 * mint, an admin single-offer lookup) may take any of the 5 slots. A
 * background call (catalogue sync, conversions pull, daily multi-link rate
 * refresh) may take a slot only while fewer than 2 hits are in the window, so
 * background work across all processes uses at most 2 requests a minute and
 * customers always keep at least 3. When background work is idle customers
 * get all 5.
 *
 * #2881 reserved 4 by pacing only the rate refresh to 1/min, on one process,
 * and did not count the catalogue sync or conversions pull at all. A ceiling
 * of 1 would starve every background job whenever a single customer tapped in
 * the last minute, so the shared ceiling is 2.
 */
const BACKGROUND_CEILING = 2;

/** Background waits start at 1s, double, and never exceed 30s per step. */
const BACKGROUND_BACKOFF_BASE_MS = 1_000;
const BACKGROUND_BACKOFF_MAX_MS = 30_000;
/** Background jitter spreads replicas that wake for the same freed slot. */
const BACKGROUND_JITTER_MS = 1_000;
/** A background caller gives up (retryable) after waiting this long. */
const BACKGROUND_MAX_WAIT_MS = 10 * 60_000;

/**
 * Per-process fallback used only when the shared store is missing or Mongo
 * fails: the pre-shared behaviour, one call every 12s from this process.
 */
const FALLBACK_MIN_CALL_INTERVAL_MS = 12_000;
const FALLBACK_LOG_INTERVAL_MS = 60_000;

export type OptimiseGatewayPriority = 'interactive' | 'background';

type ThrottleDeps = {
  store?: () => RateLimitHitStore | undefined;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
};

/**
 * The same error an upstream 429 already produces (httpGet maps it to a
 * credential-free 502 `OPTIMISE_UPSTREAM_ERROR`), so the mint path, the
 * rate refresh (`provider_request_failed`) and the app's retryable wall
 * handle an empty bucket exactly like a gateway rejection.
 */
function gatewayBusy(): BadGatewayException {
  return new BadGatewayException({
    code: 'OPTIMISE_UPSTREAM_ERROR',
    upstreamStatusCode: 429,
  });
}

/**
 * Account-wide token bucket for Optimise calls, shared across replicas.
 *
 * - `interactive` never sleeps on the shared store: an empty bucket throws
 *   the retryable 502 at once, so a request never waits inside its handler.
 * - `background` waits for a slot below {@link BACKGROUND_CEILING}, with
 *   exponential backoff and jitter, and gives up after 10 minutes.
 * - When the store is not installed or Mongo throws, both priorities fall
 *   back to the old per-process 12s pacing (including its sleep) and log it.
 */
export class OptimiseGatewayThrottle {
  private readonly logger = new Logger(OptimiseGatewayThrottle.name);
  private readonly store: () => RateLimitHitStore | undefined;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private lastLocalCallAt = 0;
  private lastFallbackLogAt = Number.NEGATIVE_INFINITY;

  constructor(deps: ThrottleDeps = {}) {
    this.store = deps.store ?? sharedRateLimitStore;
    this.now = deps.now ?? Date.now;
    this.sleep =
      deps.sleep ??
      ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    this.random = deps.random ?? Math.random;
  }

  async acquire(priority: OptimiseGatewayPriority): Promise<void> {
    const store = this.store();
    if (!store) {
      return this.paceLocally();
    }
    const max = priority === 'interactive' ? GATEWAY_LIMIT : BACKGROUND_CEILING;
    const startedAt = this.now();
    for (let attempt = 0; ; attempt += 1) {
      const now = this.now();
      let result: { allowed: boolean; recent: number[] };
      try {
        result = await store.tryConsume(
          GATEWAY_KEY,
          now,
          GATEWAY_WINDOW_MS,
          max,
        );
      } catch (error) {
        this.logFallback(error);
        return this.paceLocally();
      }
      if (result.allowed) return;
      if (priority === 'interactive') throw gatewayBusy();

      const delay = this.backgroundDelay(result.recent, now, attempt);
      if (now + delay - startedAt > BACKGROUND_MAX_WAIT_MS) throw gatewayBusy();
      await this.sleep(delay);
    }
  }

  /**
   * Wait until the oldest hit that keeps the window at the ceiling ages out,
   * but never less than the exponential backoff step.
   */
  private backgroundDelay(
    recent: number[],
    now: number,
    attempt: number,
  ): number {
    const sorted = [...recent].sort((a, b) => a - b);
    const blocking = sorted[sorted.length - BACKGROUND_CEILING];
    const untilFree =
      blocking === undefined ? 0 : blocking + GATEWAY_WINDOW_MS - now + 1;
    const backoff = Math.min(
      BACKGROUND_BACKOFF_BASE_MS * 2 ** attempt,
      BACKGROUND_BACKOFF_MAX_MS,
    );
    const jitter = Math.floor(this.random() * BACKGROUND_JITTER_MS);
    return Math.min(Math.max(untilFree, backoff), GATEWAY_WINDOW_MS) + jitter;
  }

  /** The pre-shared behaviour: space this process's calls 12s apart. */
  private async paceLocally(): Promise<void> {
    const wait =
      FALLBACK_MIN_CALL_INTERVAL_MS - (this.now() - this.lastLocalCallAt);
    if (wait > 0) await this.sleep(wait);
    this.lastLocalCallAt = this.now();
  }

  private logFallback(error: unknown): void {
    const now = this.now();
    if (now - this.lastFallbackLogAt < FALLBACK_LOG_INTERVAL_MS) return;
    this.lastFallbackLogAt = now;
    // Error name only: a driver message can carry a connection string.
    this.logger.warn(
      `Optimise gateway shared budget unavailable (${
        error instanceof Error ? error.name : 'unknown'
      }); falling back to per-process pacing`,
    );
  }
}
