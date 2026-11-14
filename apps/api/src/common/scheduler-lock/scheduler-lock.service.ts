import { randomUUID } from 'node:crypto';

import {
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
  Optional,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { isLegacyCronEnabled } from '../legacy-cron-gate';
import { SchedulerLock } from './scheduler-lock.schema';

export const SCHEDULER_LOCK_KEY = 'legacy-scheduler:v1';
const SCHEDULER_LOCK_TTL_MS = 60_000;
const SCHEDULER_LOCK_HEARTBEAT_MS = 15_000;
const SCHEDULER_LOCK_OPTIONS = Symbol('SCHEDULER_LOCK_OPTIONS');

export type SchedulerLockOptions = {
  lockKey?: string;
  ttlMs?: number;
  heartbeatMs?: number;
};

/**
 * A lock for the scheduled jobs that a stale process cannot write through
 * (#6357). One record, one owner token per instance, and a counter that rises
 * by one each time a DIFFERENT owner takes the lock: the fencing token a
 * later write can be checked against.
 *
 * Every transition is a single compare-and-set on the record. Expiry is read
 * from the database clock (`$$NOW`), so two hosts with skewed clocks cannot
 * disagree on whether the lock is free. This slice stands alone: nothing in
 * the API starts it yet, and it reads `CRON_ENABLED` only to stay out of the
 * way of a process that does not run jobs.
 */
@Injectable()
export class SchedulerLockService implements OnApplicationShutdown {
  private readonly logger = new Logger(SchedulerLockService.name);
  readonly ownerToken = randomUUID();
  private readonly lockKey: string;
  private readonly ttlMs: number;
  private readonly heartbeatMs: number;
  private counter: number | null = null;
  /** Local clock: a renew that failed to answer must not extend this. */
  private localExpiresAt = 0;
  private timer: NodeJS.Timeout | null = null;
  private beating = false;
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
  }

  /** The counter this process took the lock with, or null when it holds none. */
  get fencingToken(): number | null {
    return this.isHeld() ? this.counter : null;
  }

  isHeld(): boolean {
    return this.counter !== null && Date.now() < this.localExpiresAt;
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
   * Step 1 is one compare-and-set on the database clock. When the record does
   * not exist yet, step 2 creates it: `_id` is the key, so two creators collide
   * on the primary key and the loser gets E11000, which means "not taken". (A
   * filter with `$expr` cannot be an upsert, hence two steps. The first expiry
   * is stamped from this host's clock and the first beat replaces it.)
   */
  async tryAcquire(): Promise<boolean> {
    const askedAt = Date.now();
    const taken = await this.lockModel
      .findOneAndUpdate(
        {
          _id: this.lockKey,
          $or: [
            { owner_token: this.ownerToken },
            { $expr: { $lte: ['$expires_at', '$$NOW'] } },
          ],
        },
        [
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
            },
          },
        ],
        { returnDocument: 'after', lean: true, updatePipeline: true },
      )
      .exec();
    if (taken) return this.holdsAs(taken, askedAt);
    if (await this.recordExists()) return false;
    try {
      const created = await this.lockModel.create({
        _id: this.lockKey,
        owner_token: this.ownerToken,
        counter: 1,
        expires_at: new Date(askedAt + this.ttlMs),
      });
      return this.holdsAs(created, askedAt);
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
    const askedAt = Date.now();
    const renewed = await this.lockModel
      .updateOne(
        { _id: this.lockKey, owner_token: this.ownerToken },
        [{ $set: { expires_at: { $add: ['$$NOW', this.ttlMs] } } }],
        { updatePipeline: true },
      )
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
      .exec();
    this.counter = null;
    this.localExpiresAt = 0;
    return released.matchedCount === 1;
  }

  /**
   * Take the lock and keep it: one beat every `heartbeatMs` renews it, or tries
   * to take it when this process does not hold it. A process whose crons are
   * disabled never touches the collection.
   */
  async start(): Promise<void> {
    if (this.timer || !isLegacyCronEnabled()) return;
    this.timer = setInterval(() => void this.beat(), this.heartbeatMs);
    this.timer.unref?.();
    await this.beat();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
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

  private async beat(): Promise<void> {
    if (this.beating) return;
    this.beating = true;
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
    } catch (error) {
      this.logger.warn(`Scheduler lock beat failed: ${errorName(error)}`);
    } finally {
      this.beating = false;
    }
  }

  private async recordExists(): Promise<boolean> {
    return (await this.lockModel.exists({ _id: this.lockKey })) !== null;
  }

  private holdsAs(record: SchedulerLock, askedAt: number): boolean {
    if (record.owner_token !== this.ownerToken) return false;
    this.counter = record.counter;
    this.localExpiresAt = askedAt + this.ttlMs;
    return true;
  }

  private markLost(): void {
    if (this.counter === null) return;
    this.counter = null;
    this.localExpiresAt = 0;
    this.logger.error('Scheduler lock lost: this process no longer holds it.');
    for (const listener of this.lostListeners) listener();
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown error';
}
