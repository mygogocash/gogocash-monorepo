import type { Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';
import { MongoPointAdapter } from 'src/point/point.mongo.adapter';

import { MongoDailyCheckinMemberAdapter } from '../daily-checkin-member.mongo.adapter';
import { MongoDailyCheckinAdapter } from '../daily-checkin.mongo.adapter';
import {
  DailyCheckinPort,
  type NewDailyCheckin,
  type StoredDailyCheckin,
} from '../daily-checkin.port';
import { DailyCheckinService } from '../daily-checkin.service';
import type { Harness } from './daily-checkin-mongo-harness';

/**
 * A barrier for forcing a race on a real replica set. Armed, the first
 * `expected` calls of `arrive` wait until `expected` calls have come, then all
 * go on. If they do not all come within `timeoutMs` the barrier lets the
 * waiting ones go anyway and sets `timedOut`, which a spec asserts to be false
 * (so the test FAILS instead of hanging). Unarmed, `arrive` returns at once.
 * Calls after the release (a re-run of a transaction) pass at once.
 */
export class Barrier {
  timedOut = false;
  /** Calls of `arrive` when the barrier opened by itself (null: never did). */
  arrivalsAtRelease: number | null = null;
  private armed = false;
  private arrivals = 0;
  private timer: NodeJS.Timeout | undefined;
  private open!: () => void;
  private gate: Promise<void> = Promise.resolve();

  constructor(
    readonly expected: number,
    private readonly timeoutMs: number,
  ) {}

  arm(): void {
    this.armed = true;
    this.arrivals = 0;
    this.timedOut = false;
    this.arrivalsAtRelease = null;
    this.gate = new Promise<void>((resolve) => {
      this.open = resolve;
    });
  }

  async arrive(): Promise<void> {
    if (!this.armed) return;
    this.arrivals += 1;
    if (this.arrivals === this.expected) {
      this.arrivalsAtRelease = this.arrivals;
      this.disarmTimer();
      this.open();
    } else if (this.arrivals < this.expected && !this.timer) {
      this.timer = setTimeout(() => {
        this.timedOut = true;
        this.open();
      }, this.timeoutMs);
      this.timer.unref();
    }
    await this.gate;
  }

  disarmTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
}

/**
 * The check-in rows port with a barrier on the read a claim makes INSIDE its
 * transaction (`findRecentForMember` with a token): the read happens, and then
 * the call waits at the barrier. So when the barrier opens, every transaction
 * is open, has taken its snapshot and has read the member's rows, and none has
 * written. Every other call passes through untouched and is counted.
 */
export class BarrierCheckins extends DailyCheckinPort {
  /** Calls that reached the inner port, by method name. */
  readonly calls: Record<string, number> = {};
  /** Every error a fence write threw, in order (before any re-run). */
  readonly fenceFailures: unknown[] = [];

  constructor(
    private readonly inner: DailyCheckinPort,
    private readonly barrier: Barrier,
  ) {
    super();
  }

  private count(name: string): void {
    this.calls[name] = (this.calls[name] ?? 0) + 1;
  }

  async findRecentForMember(
    userId: Types.ObjectId,
    options: { limit: number; throughDay?: string },
    tx?: TransactionToken,
  ): Promise<StoredDailyCheckin[]> {
    const rows = await this.inner.findRecentForMember(userId, options, tx);
    if (tx) await this.barrier.arrive();
    return rows;
  }

  insert(row: NewDailyCheckin, tx: TransactionToken): Promise<void> {
    this.count('insert');
    return this.inner.insert(row, tx);
  }

  recordSuccessor(
    id: Types.ObjectId,
    nextDayKey: string,
    tx: TransactionToken,
  ): Promise<void> {
    this.count('recordSuccessor');
    return this.inner.recordSuccessor(id, nextDayKey, tx);
  }

  fenceFirstClaim(userId: Types.ObjectId, tx: TransactionToken): Promise<void> {
    this.count('fenceFirstClaim');
    return this.inner.fenceFirstClaim(userId, tx).catch((error: unknown) => {
      // Kept for specs: what a fence write met (a WriteConflict is expected).
      this.fenceFailures.push(error);
      throw error;
    });
  }

  listForMember(userId: Types.ObjectId): Promise<StoredDailyCheckin[]> {
    return this.inner.listForMember(userId);
  }

  deleteForMember(userId: Types.ObjectId): Promise<number> {
    return this.inner.deleteForMember(userId);
  }

  ensureStorage(): Promise<void> {
    return this.inner.ensureStorage();
  }
}

/** A claim service over the harness's real stores, behind a barrier. */
export function makeBarrierService(
  h: Harness,
  barrier: Barrier,
): { service: DailyCheckinService; checkins: BarrierCheckins } {
  const checkins = new BarrierCheckins(
    new MongoDailyCheckinAdapter(
      h.checkinModel as never,
      h.fenceModel as never,
    ),
    barrier,
  );
  const service = new DailyCheckinService(
    checkins,
    new MongoDailyCheckinMemberAdapter(h.userModel as never),
    new MongoPointAdapter(h.pointModel as never),
    h.transactions,
    { capture: h.capture } as never,
    { dailyCheckinBoost: async () => null } as never,
  );
  return { service, checkins };
}
