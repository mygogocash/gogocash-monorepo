import { createHash, randomBytes } from 'node:crypto';

import { encryptHoldPayload, decryptHoldPayload } from './crypto';
import { type HoldRoute, isHoldListedRoute } from './routes';
import {
  type HoldCapture,
  type InboundHoldStore,
  HOLD_MAX_AGE_MS,
} from './store';

/**
 * Inbound hold service (#3011 X5, plan §9.1, decision 14).
 *
 * When enabled, a hold-listed request is stored byte-exact and encrypted, and
 * the caller gets 200 without the live handler running. The drain replays
 * FIFO per provider through an injected handler (the unchanged Nest path),
 * deduplicated by capture id. PASS = held = ingested for every path.
 *
 * Switched OFF by default (`INBOUND_HOLD_ENABLED` unset). This module is
 * pure: Nest wiring and the Mongo/memory store sit outside.
 */

export type HoldRequest = {
  readonly method: string;
  readonly path: string;
  readonly rawBody: Uint8Array;
  readonly capturedAt?: Date;
};

export type HoldCaptureResult =
  | { readonly held: false }
  | {
      readonly held: true;
      readonly captureId: string;
      readonly provider: string;
      readonly routeKey: string;
      readonly status: 200;
    };

export type HoldDrainHandler = (input: {
  readonly routeKey: string;
  readonly method: string;
  readonly path: string;
  readonly rawBody: Uint8Array;
}) => Promise<void>;

export type HoldDrainReport = {
  readonly provider: string;
  readonly attempted: number;
  readonly ingested: number;
  readonly failed: number;
  readonly pending: number;
};

export type HoldCounts = {
  readonly held: number;
  readonly ingested: number;
  readonly pending: number;
};

export type InboundHoldErrorCode =
  | 'HOLD_DISABLED'
  | 'HOLD_ROUTE_UNKNOWN'
  | 'HOLD_DRAIN_FAILED'
  | 'HOLD_KEY_MISSING';

export class InboundHoldError extends Error {
  override name = 'InboundHoldError';

  constructor(
    readonly code: InboundHoldErrorCode,
    detail: string,
  ) {
    super(`${code}: ${detail}`);
  }
}

export type InboundHold = {
  capture(request: HoldRequest): Promise<HoldCaptureResult>;
  drain(options: {
    readonly provider: string;
    readonly handler: HoldDrainHandler;
    readonly now?: Date;
    readonly batchSize?: number;
  }): Promise<HoldDrainReport>;
  counts(): Promise<HoldCounts>;
  purge(now?: Date): Promise<{ deleted: number }>;
  /** Captures received in [since, until) — the monitor's postbacks.received. */
  countReceived(since: Date, until: Date): Promise<number>;
};

export function createInboundHold(options: {
  readonly enabled: boolean;
  readonly key: Buffer | null;
  readonly store: InboundHoldStore;
  readonly resolveRoute?: (method: string, path: string) => HoldRoute | null;
}): InboundHold {
  const resolve = options.resolveRoute ?? isHoldListedRoute;

  return {
    async capture(request) {
      if (!options.enabled) return { held: false };
      if (!options.key) {
        throw new InboundHoldError(
          'HOLD_KEY_MISSING',
          'INBOUND_HOLD_KEY_FILE is required when the hold is on.',
        );
      }
      const route = resolve(request.method, request.path);
      if (!route) return { held: false };

      const capturedAt = request.capturedAt ?? new Date();
      const captureId = mintCaptureId(
        route.provider,
        route.key,
        request.rawBody,
        capturedAt,
      );
      const ciphertext = encryptHoldPayload(options.key, request.rawBody);
      const capture: HoldCapture = {
        captureId,
        provider: route.provider,
        routeKey: route.key,
        method: route.method,
        path: route.path,
        capturedAt,
        ciphertext,
        ingestedAt: null,
      };
      await options.store.put(capture);
      return {
        held: true,
        captureId,
        provider: route.provider,
        routeKey: route.key,
        status: 200,
      };
    },

    async drain({ provider, handler, now = new Date(), batchSize = 100 }) {
      if (!options.enabled) {
        throw new InboundHoldError(
          'HOLD_DISABLED',
          'the hold must be on to drain.',
        );
      }
      if (!options.key) {
        throw new InboundHoldError(
          'HOLD_KEY_MISSING',
          'INBOUND_HOLD_KEY_FILE is required when the hold is on.',
        );
      }
      let attempted = 0;
      let ingested = 0;
      let failed = 0;
      // Drain until a batch is empty or a hard stop after many batches, so a
      // stuck handler cannot loop forever.
      for (let round = 0; round < 1_000; round += 1) {
        const pending = await options.store.listPending(provider, batchSize);
        if (pending.length === 0) break;
        for (const row of pending) {
          attempted += 1;
          try {
            const rawBody = decryptHoldPayload(options.key, row.ciphertext);
            await handler({
              routeKey: row.routeKey,
              method: row.method,
              path: row.path,
              rawBody,
            });
            const marked = await options.store.markIngested(row.captureId, now);
            if (marked) ingested += 1;
          } catch {
            failed += 1;
            // Stop the provider's FIFO on the first failure so order holds.
            return {
              provider,
              attempted,
              ingested,
              failed,
              pending: await options.store.countPending(),
            };
          }
        }
      }
      return {
        provider,
        attempted,
        ingested,
        failed,
        pending: await options.store.countPending(),
      };
    },

    async counts() {
      const pending = await options.store.countPending();
      const ingested = await options.store.countIngested();
      return { held: pending + ingested, ingested, pending };
    },

    async purge(now = new Date()) {
      return options.store.purge(now, HOLD_MAX_AGE_MS);
    },

    countReceived(since, until) {
      return options.store.countReceived(since, until);
    },
  };
}

/**
 * Capture id: keyed hash of provider, route, body and capture time, plus a
 * short random suffix so two identical postbacks in the same ms stay distinct
 * and the drain still dedups by the stored id.
 */
function mintCaptureId(
  provider: string,
  routeKey: string,
  rawBody: Uint8Array,
  capturedAt: Date,
): string {
  const digest = createHash('sha256')
    .update(provider)
    .update('\0')
    .update(routeKey)
    .update('\0')
    .update(Buffer.from(rawBody))
    .update('\0')
    .update(String(capturedAt.getTime()))
    .update('\0')
    .update(randomBytes(8))
    .digest('hex');
  return digest;
}
