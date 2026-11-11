import { randomUUID } from 'node:crypto';

import {
  normalizeUserLocale,
  type PushNotificationPayload,
} from '@gogocash/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Interval } from '@nestjs/schedule';
import mongoose, { Model, Types } from 'mongoose';

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import { PushDispatcherService } from './push-dispatcher.service';
import { isPushEnabled } from './push-enabled';
import type { PushTarget } from './push-transport';
import { PushDevice } from './schemas/push-device.schema';
import { PushOutbox, PushOutboxDocument } from './schemas/push-outbox.schema';

const LEASE_MS = 30_000;
const BATCH_LIMIT_PER_TICK = 20;
const RETENTION_MS = 7 * 24 * 60 * 60_000;

/**
 * Bounded backoff ceiling.
 *
 * `attempts` counts the ORIGINAL inline send too, so this is five total
 * deliveries of one notification to one device. Bounded on purpose: a push a
 * member receives an hour after their withdrawal was paid is noise, and an
 * unbounded queue of them is an incident that outlives the outage that caused
 * it. Exhausted rows are `quarantined` — kept for an operator to read, never
 * retried.
 */
export const PUSH_RETRY_MAX_ATTEMPTS = 5;
const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 15 * 60_000;

export function pushRetryBackoffMs(attempts: number): number {
  const step = Math.min(6, Math.max(0, attempts - 1));
  return Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** step);
}

type DeviceRow = {
  _id: Types.ObjectId;
  transport?: string;
  token?: string;
  subscription?: PushTarget['subscription'];
  locale?: string;
};

function parsePushPayload(value: unknown): PushNotificationPayload | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  const title =
    typeof candidate.title === 'string' ? candidate.title.trim() : '';
  const body = typeof candidate.body === 'string' ? candidate.body.trim() : '';
  if (!title || !body) return null;

  const path = candidate.path;
  if (
    path !== undefined &&
    (typeof path !== 'string' || !/^\/(?!\/)/.test(path))
  ) {
    return null;
  }

  const tag = candidate.tag;
  if (
    tag !== undefined &&
    (typeof tag !== 'string' || tag.length === 0 || tag.length > 128)
  ) {
    return null;
  }

  const data = candidate.data;
  if (
    data !== undefined &&
    (!data ||
      typeof data !== 'object' ||
      Array.isArray(data) ||
      Object.values(data).some((entry) => typeof entry !== 'string'))
  ) {
    return null;
  }

  return {
    title,
    body,
    ...(typeof tag === 'string' ? { tag } : {}),
    ...(typeof path === 'string' ? { path } : {}),
    ...(data ? { data: data as Record<string, string> } : {}),
  };
}

/**
 * Drains `push_outbox`: the deferred half of push retry.
 *
 * There is no job queue in this repo (no BullMQ, no Redis), so this follows the
 * `analytics_outbox` shape exactly — a leased Mongo row, an `@Interval` drain,
 * and `CRON_ENABLED` deciding which stack owns it. Exactly one of
 * `gogocash-api` / `gogocash-worker` may run it; the lease keeps a
 * misconfiguration from double-sending, but the ownership rule still stands and
 * is what the runbook documents.
 *
 * `PUSH_ENABLED` is re-checked every tick, so pulling the kill switch stops
 * in-flight retries too, not just new sends.
 */
@Injectable()
export class PushOutboxConsumerService {
  private readonly logger = new Logger(PushOutboxConsumerService.name);

  private draining = false;

  constructor(
    @InjectModel(PushOutbox.name)
    private readonly outboxModel: Model<PushOutboxDocument>,
    @InjectModel(PushDevice.name)
    private readonly deviceModel: Model<PushDevice>,
    private readonly dispatcher: PushDispatcherService,
  ) {}

  @Interval('push-outbox', 15_000)
  async scheduledDrain(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    // The kill switch stops the retry drain as well: an operator pulling
    // PUSH_ENABLED mid-incident expects no further pushes, including replays.
    if (!isPushEnabled()) return;
    if (this.draining) return;

    this.draining = true;
    try {
      for (
        let processed = 0;
        processed < BATCH_LIMIT_PER_TICK;
        processed += 1
      ) {
        if (!(await this.drainOne())) break;
      }
      await this.pruneCompleted();
    } catch (error) {
      // A scheduled job must not crash the process. Push is best-effort by
      // design; leased rows are re-picked once their lease lapses.
      this.logger.error(
        `Push outbox drain failed: ${
          error instanceof Error ? error.name : 'unknown error'
        }`,
      );
    } finally {
      this.draining = false;
    }
  }

  /** Lease and process one row. Returns false when there was nothing to do. */
  async drainOne(now = new Date()): Promise<boolean> {
    const leaseToken = randomUUID();
    const leased = await this.outboxModel.findOneAndUpdate(
      {
        $or: [
          {
            status: 'retryable',
            available_at: mongoose.trusted({ $lte: now }),
          },
          // A row whose lease expired: the previous drain died mid-flight. Safe
          // to re-lease, because the worst case is one duplicate push to one
          // device and the alternative is a permanently stuck row.
          {
            status: 'leased',
            lease_expires_at: mongoose.trusted({ $lte: now }),
          },
        ],
      },
      {
        $set: {
          status: 'leased',
          lease_token: leaseToken,
          lease_expires_at: new Date(now.getTime() + LEASE_MS),
        },
        $inc: { attempts: 1 },
      },
      { returnDocument: 'after', sort: { available_at: 1 } },
    );
    if (!leased) return false;

    const attempts = Math.max(1, Number(leased.attempts ?? 1));
    const payload = parsePushPayload(leased.payload);
    if (!payload) {
      await this.settle(
        leased._id,
        leaseToken,
        'quarantined',
        'malformed_payload',
      );
      return true;
    }

    const device = (await this.deviceModel
      .findById(leased.device_id)
      .lean()) as unknown as DeviceRow | null;

    if (!device || !String(device.token ?? '').trim()) {
      // The device was unregistered or pruned since the failure. Nothing to
      // retry, and re-creating the address would be wrong.
      await this.settle(leased._id, leaseToken, 'completed', 'device_pruned');
      return true;
    }

    const target: PushTarget = {
      deviceId: String(device._id),
      transport: device.transport === 'web' ? 'web' : 'expo',
      token: String(device.token),
      ...(device.subscription ? { subscription: device.subscription } : {}),
      locale: normalizeUserLocale(leased.locale ?? device.locale),
    };

    // Replayed verbatim: the payload was rendered at the original send, in this
    // device's locale. Re-rendering here could quietly change what the member
    // reads between the first attempt and the retry.
    const [result] = await this.dispatcher.deliverToTargets([target], payload);

    if (!result || result.outcome === 'sent') {
      await this.settle(leased._id, leaseToken, 'completed');
      return true;
    }

    if (result.outcome === 'prune') {
      // The dispatcher already deleted the device row.
      await this.settle(
        leased._id,
        leaseToken,
        'completed',
        result.reason ?? 'device_pruned',
      );
      return true;
    }

    if (result.outcome === 'permanent' || attempts >= PUSH_RETRY_MAX_ATTEMPTS) {
      this.logger.warn(
        `Push retry given up after ${attempts} attempt(s) (${
          result.reason ?? 'unknown'
        }); device left registered.`,
      );
      await this.settle(leased._id, leaseToken, 'quarantined', result.reason);
      return true;
    }

    await this.outboxModel.updateOne(
      { _id: leased._id, lease_token: leaseToken },
      {
        $set: {
          status: 'retryable',
          available_at: new Date(now.getTime() + pushRetryBackoffMs(attempts)),
          ...(result.reason ? { error_class: result.reason } : {}),
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
    return true;
  }

  private async settle(
    id: unknown,
    leaseToken: string,
    status: 'completed' | 'quarantined',
    errorClass?: string,
  ): Promise<void> {
    await this.outboxModel.updateOne(
      { _id: id, lease_token: leaseToken },
      {
        $set: {
          status,
          completed_at: new Date(),
          ...(errorClass ? { error_class: errorClass } : {}),
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
  }

  /**
   * Drop settled rows after the retention window.
   *
   * `quarantined` rows are NOT pruned: they are the operational signal that a
   * device stopped accepting pushes, and deleting them deletes the evidence.
   */
  private async pruneCompleted(): Promise<void> {
    await this.outboxModel.deleteMany({
      status: 'completed',
      completed_at: mongoose.trusted({
        $lte: new Date(Date.now() - RETENTION_MS),
      }),
    });
  }
}
