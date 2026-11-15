import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';

import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  Optional,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  isLegacyCronConfigured,
  isSchedulerLockEnabled,
  registerSchedulerLockHolder,
} from '../legacy-cron-gate';
import {
  type WriteFence,
  registerSchedulerFenceSource,
  schedulerLockFence,
} from './scheduler-fence';
import { SchedulerLock } from './scheduler-lock.schema';

export const SCHEDULER_LOCK_KEY = 'legacy-scheduler:v1';
const SCHEDULER_LOCK_TTL_MS = 60_000;
const SCHEDULER_LOCK_HEARTBEAT_MS = 15_000;
/** How long stop() waits for a beat in flight before it gives up on it. */
const SCHEDULER_LOCK_STOP_WAIT_MS = 5_000;
/** Server-side time limit on each database call the lock makes. */
const SCHEDULER_LOCK_CALL_MS = 5_000;
const SCHEDULER_LOCK_OPTIONS = Symbol('SCHEDULER_LOCK_OPTIONS');

export type SchedulerLockOptions = {
  lockKey?: string;
  ttlMs?: number;
  heartbeatMs?: number;
  stopWaitMs?: number;
  callTimeoutMs?: number;
};

/**
 * A lock for the scheduled jobs, with a fencing counter (#6357). One record,
 * one owner token per instance, and a counter that rises by one each time a
 * DIFFERENT owner takes the lock: the fencing token a later write can be
 * checked against. A same owner taking it again, even after its own expiry,
 * keeps the counter: nobody else wrote in between, or the token would differ.
 *
 * Every transition is a single compare-and-set on the record. Expiry is read
 * from the database clock (`$$NOW`) on every take, the first included, so two
 * hosts with skewed clocks cannot disagree on whether the lock is free. The
 * local deadline behind `isHeld()` runs on a monotonic clock, started before
 * the request, so a holder stops believing before the server frees the lock.
 *
 * What this does NOT do: stop a paused holder from writing. `isHeld()` and
 * `onLost` are advisory. A process that checks once and then stalls (a GC
 * pause, a blocked event loop, a long job) can still write for as long as the
 * stall lasts after another owner has taken over. Only a write that checks
 * `fencingToken` against the record closes that window: `scheduler-fence.ts`
 * (#6358) is that check, and a job is covered only once its transactions run
 * it first. Until then a stale process is stopped from STARTING work, not
 * from finishing it.
 *
 * It starts only when SCHEDULER_LOCK_ENABLED is exactly `1` and CRON_ENABLED
 * is not `false`; otherwise it never writes (#6357 part 2). While running it
 * tells the legacy cron gate whether this process holds the lock. Register it
 * in exactly one non-global module: a global module's shutdown hook is not
 * ordered before the Mongoose connection closes, and the release needs it.
 *
 * `maxTimeMS` caps what the SERVER spends on a call; it does not help when the
 * socket is open and silent. For that, `stop()` waits only `stopWaitMs` for a
 * beat in flight, and a beat that lands after that releases what it took.
 */
@Injectable()
export class SchedulerLockService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(SchedulerLockService.name);
  readonly ownerToken = randomUUID();
  private readonly lockKey: string;
  private readonly ttlMs: number;
  private readonly heartbeatMs: number;
  private readonly stopWaitMs: number;
  private readonly callTimeoutMs: number;
  private stopped = false;
  private unregisterHolder: (() => void) | null = null;
  private unregisterFenceSource: (() => void) | null = null;
  private counter: number | null = null;
  /** The record's `incarnation` when this process took it (#6358). */
  private incarnation: string | null = null;
  /** Monotonic ms (performance.now): a renew that failed to answer must not extend this. */
  private localExpiresAt = 0;
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<void> | null = null;
  private readonly lostListeners = new Set<() => void>();

  constructor(
    @InjectModel(SchedulerLock.name)
    private readonly lockModel: Model<SchedulerLock>,
    @Optional()
    @Inject(SCHEDULER_LOCK_OPTIONS)
    options?: SchedulerLockOptions,
  ) {
    this.lockKey = options?.lockKey ?? SCHEDULER_LOCK_KEY;
    this.ttlMs = options?.ttlMs ?? SCHEDULER_LOCK_TTL_MS;
    this.heartbeatMs = options?.heartbeatMs ?? SCHEDULER_LOCK_HEARTBEAT_MS;
    this.stopWaitMs = options?.stopWaitMs ?? SCHEDULER_LOCK_STOP_WAIT_MS;
    this.callTimeoutMs = options?.callTimeoutMs ?? SCHEDULER_LOCK_CALL_MS;
  }

  /** The counter this process took the lock with, or null when it holds none. */
  get fencingToken(): number | null {
    return this.isHeld() ? this.counter : null;
  }

  isHeld(): boolean {
    return this.counter !== null && performance.now() < this.localExpiresAt;
  }

  /** Called once each time a lock this process held is found lost. */
  onLost(listener: () => void): () => void {
    this.lostListeners.add(listener);
    return () => this.lostListeners.delete(listener);
  }

  /**
   * Take the lock when it is expired or already this owner's. A different
   * owner raises the counter by one; this owner taking it again does not.
   *
   * Step 1 is one compare-and-set on the database clock. A filter with `$expr`
   * cannot be an upsert, so when the record does not exist yet, step 2 creates
   * it (see below).
   */
  async tryAcquire(): Promise<boolean> {
    const askedAt = performance.now();
    const taken = await this.lockModel
      .findOneAndUpdate(
        {
          _id: this.lockKey,
          $or: [
            { owner_token: this.ownerToken },
            { $expr: { $lte: ['$expires_at', '$$NOW'] } },
          ],
        },
        this.takePipeline(),
        { returnDocument: 'after', lean: true, updatePipeline: true },
      )
      .maxTimeMS(this.callTimeoutMs)
      .exec();
    if (taken) return this.holdsAs(taken, askedAt);
    if (await this.recordExists()) return false;
    try {
      // The record is absent: create it with the same pipeline, so the first
      // expiry is `$$NOW + ttl` too. The filter matches only a record with no
      // owner, so an existing one cannot match; the upsert then tries to insert
      // the same `_id` and the loser gets E11000, which means "not taken".
      const created = await this.lockModel
        .findOneAndUpdate(
          { _id: this.lockKey, owner_token: { $exists: false } },
          this.takePipeline(),
          {
            upsert: true,
            returnDocument: 'after',
            lean: true,
            updatePipeline: true,
          },
        )
        .maxTimeMS(this.callTimeoutMs)
        .exec();
      return created ? this.holdsAs(created, askedAt) : false;
    } catch (error) {
      if ((error as { code?: number })?.code === 11000) return false;
      throw error;
    }
  }

  /**
   * Push the expiry out. Matches only while this owner's token is on the
   * record, so a takeover (which replaces the token) makes it match nothing:
   * the lock is lost and this says so at once.
   */
  async renew(): Promise<boolean> {
    const askedAt = performance.now();
    const renewed = await this.lockModel
      .updateOne(
        { _id: this.lockKey, owner_token: this.ownerToken },
        [{ $set: { expires_at: { $add: ['$$NOW', this.ttlMs] } } }],
        { updatePipeline: true },
      )
      .maxTimeMS(this.callTimeoutMs)
      .exec();
    if (renewed.matchedCount !== 1) {
      this.markLost();
      return false;
    }
    this.localExpiresAt = askedAt + this.ttlMs;
    return true;
  }

  /**
   * Hand the lock over without waiting for the expiry. The record stays, so
   * the counter keeps rising for the next owner. A stale owner matches nothing.
   */
  async release(): Promise<boolean> {
    const released = await this.lockModel
      .updateOne(
        { _id: this.lockKey, owner_token: this.ownerToken },
        { $set: { expires_at: new Date(0) } },
      )
      .maxTimeMS(this.callTimeoutMs)
      .exec();
    this.counter = null;
    this.localExpiresAt = 0;
    return released.matchedCount === 1;
  }

  /**
   * Take the lock and keep it: one beat every `heartbeatMs` renews it, or tries
   * to take it when this process does not hold it. A process whose crons are
   * disabled, or with the switch off, never touches the collection.
   */
  async start(): Promise<void> {
    if (this.timer || !isSchedulerLockEnabled() || !isLegacyCronConfigured()) {
      return;
    }
    this.stopped = false;
    this.unregisterHolder = registerSchedulerLockHolder(() => this.isHeld());
    this.unregisterFenceSource = registerSchedulerFenceSource(() =>
      this.heldFence(),
    );
    this.timer = setInterval(() => void this.beat(), this.heartbeatMs);
    this.timer.unref?.();
    await this.beat();
  }

  /** Starts the lock behind the switch; boot is not held up by the first beat. */
  onApplicationBootstrap(): void {
    void this.start();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.unregisterHolder?.();
    this.unregisterHolder = null;
    this.unregisterFenceSource?.();
    this.unregisterFenceSource = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    // A beat in flight may still take or renew the lock: let it land first, or
    // the process would end up holding it with no heartbeat and no release.
    // Not for ever: a beat on a silent socket must not hold up app.close(). One
    // that lands after this releases what it took (see runBeat).
    await this.waitForBeat();
    if (this.counter === null) return;
    try {
      await this.release();
    } catch (error) {
      this.logger.warn(
        `Scheduler lock release failed; it expires on its own: ${errorName(error)}`,
      );
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.stop();
  }

  private async waitForBeat(): Promise<void> {
    if (!this.inFlight) return;
    let timer: NodeJS.Timeout | undefined;
    const cap = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.stopWaitMs);
      timer.unref?.();
    });
    try {
      await Promise.race([this.inFlight, cap]);
    } finally {
      clearTimeout(timer);
    }
  }

  private beat(): Promise<void> {
    this.inFlight ??= this.runBeat().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  /** Never rejects: a failed beat is logged and the next one tries again. */
  private async runBeat(): Promise<void> {
    try {
      if (this.counter === null) {
        await this.tryAcquire();
      } else if (!this.isHeld()) {
        // No renew answered in time: the expiry may have passed on the server.
        this.markLost();
        await this.tryAcquire();
      } else {
        await this.renew();
      }
      // stop() gave up on this beat, which may have taken the lock or renewed
      // it after stop()'s own release. Release again, even when `counter` is
      // already null: it matches only this owner's token, so repeating is safe.
      if (this.stopped) await this.release();
    } catch (error) {
      this.logger.warn(`Scheduler lock beat failed: ${errorName(error)}`);
    }
  }

  /**
   * The fence of the counter held now, or null when none is held (#6358).
   * Its values are copied at this call, so a fence a run captured stays
   * bound to that counter even after this process loses and retakes the lock.
   */
  private heldFence(): WriteFence | null {
    const counter = this.fencingToken;
    if (counter === null || this.incarnation === null) return null;
    return schedulerLockFence(this.lockModel, {
      lockKey: this.lockKey,
      ownerToken: this.ownerToken,
      counter,
      incarnation: this.incarnation,
      callTimeoutMs: this.callTimeoutMs,
    });
  }

  /** Same owner keeps the counter; a different owner raises it by one. */
  private takePipeline() {
    return [
      {
        $set: {
          counter: {
            $cond: [
              { $eq: ['$owner_token', this.ownerToken] },
              '$counter',
              { $add: [{ $ifNull: ['$counter', 0] }, 1] },
            ],
          },
          owner_token: this.ownerToken,
          expires_at: { $add: ['$$NOW', this.ttlMs] },
          // Set once, when the record is made; every later take keeps it.
          incarnation: {
            $ifNull: ['$incarnation', { $literal: randomUUID() }],
          },
        },
      },
    ];
  }

  private async recordExists(): Promise<boolean> {
    return (
      (await this.lockModel
        .exists({ _id: this.lockKey })
        .maxTimeMS(this.callTimeoutMs)) !== null
    );
  }

  /** `askedAt` is performance.now() taken before the request was sent. */
  private holdsAs(record: SchedulerLock, askedAt: number): boolean {
    if (record.owner_token !== this.ownerToken) return false;
    this.counter = record.counter;
    this.incarnation = record.incarnation ?? null;
    this.localExpiresAt = askedAt + this.ttlMs;
    return true;
  }

  private markLost(): void {
    if (this.counter === null) return;
    this.counter = null;
    this.localExpiresAt = 0;
    this.logger.error('Scheduler lock lost: this process no longer holds it.');
    for (const listener of this.lostListeners) {
      try {
        listener();
      } catch (error) {
        this.logger.error(`A lost-lock listener threw: ${errorName(error)}`);
      }
    }
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown error';
}
