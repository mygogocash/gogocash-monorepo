/**
 * Hold capture store (#3011 X5). Captures are encrypted byte-exact payloads
 * keyed by a capture id. The drain walks FIFO per provider. Retention is ≤ 14
 * days (plan §11.1); purge drops ingested and expired rows. Values never
 * appear in listings — only capture ids, providers, and counts.
 */

export const HOLD_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

export type HoldCapture = {
  readonly captureId: string;
  readonly provider: string;
  readonly routeKey: string;
  readonly method: string;
  readonly path: string;
  readonly capturedAt: Date;
  /** AES-GCM ciphertext of the exact request bytes. */
  readonly ciphertext: Uint8Array;
  readonly ingestedAt: Date | null;
};

export type HoldCaptureMeta = {
  readonly captureId: string;
  readonly provider: string;
  readonly routeKey: string;
  readonly capturedAt: Date;
  readonly ingestedAt: Date | null;
};

export interface InboundHoldStore {
  put(capture: HoldCapture): Promise<void>;
  /** Pending captures for one provider, oldest first. */
  listPending(provider: string, limit: number): Promise<readonly HoldCapture[]>;
  markIngested(captureId: string, at: Date): Promise<boolean>;
  /** Captures received (pending or ingested) whose capturedAt is in [since, until). */
  countReceived(since: Date, until: Date): Promise<number>;
  countPending(): Promise<number>;
  countIngested(): Promise<number>;
  /** Drop ingested rows and any capture older than maxAgeMs. */
  purge(now: Date, maxAgeMs?: number): Promise<{ deleted: number }>;
  /** Meta only — never ciphertext. */
  listMeta(limit: number): Promise<readonly HoldCaptureMeta[]>;
}

/** In-memory store for unit tests and local rehearsals. */
export function memoryHoldStore(): InboundHoldStore {
  const rows = new Map<string, HoldCapture>();
  return {
    async put(capture) {
      if (rows.has(capture.captureId)) return;
      rows.set(capture.captureId, capture);
    },
    async listPending(provider, limit) {
      return [...rows.values()]
        .filter((row) => row.provider === provider && row.ingestedAt === null)
        .sort((a, b) => a.capturedAt.getTime() - b.capturedAt.getTime())
        .slice(0, limit);
    },
    async markIngested(captureId, at) {
      const row = rows.get(captureId);
      if (!row || row.ingestedAt !== null) return false;
      rows.set(captureId, { ...row, ingestedAt: at });
      return true;
    },
    async countReceived(since, until) {
      const start = since.getTime();
      const end = until.getTime();
      let count = 0;
      for (const row of rows.values()) {
        const t = row.capturedAt.getTime();
        if (t >= start && t < end) count += 1;
      }
      return count;
    },
    async countPending() {
      let count = 0;
      for (const row of rows.values()) if (row.ingestedAt === null) count += 1;
      return count;
    },
    async countIngested() {
      let count = 0;
      for (const row of rows.values()) if (row.ingestedAt !== null) count += 1;
      return count;
    },
    async purge(now, maxAgeMs = HOLD_MAX_AGE_MS) {
      const cutoff = now.getTime() - maxAgeMs;
      let deleted = 0;
      for (const [id, row] of rows) {
        if (
          row.ingestedAt !== null ||
          row.capturedAt.getTime() < cutoff
        ) {
          rows.delete(id);
          deleted += 1;
        }
      }
      return { deleted };
    },
    async listMeta(limit) {
      return [...rows.values()]
        .sort((a, b) => a.capturedAt.getTime() - b.capturedAt.getTime())
        .slice(0, limit)
        .map(({ captureId, provider, routeKey, capturedAt, ingestedAt }) => ({
          captureId,
          provider,
          routeKey,
          capturedAt,
          ingestedAt,
        }));
    },
  };
}
