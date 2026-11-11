import { randomUUID } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Interval } from '@nestjs/schedule';
import mongoose, { Model, Types } from 'mongoose';

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import { ExpoPushAdapter } from './expo-push.adapter';
import { isPushEnabled } from './push-enabled';
import type {
  PushReceiptOutcome,
  PushSendResult,
  PushTarget,
} from './push-transport';
import {
  ExpoPushReceipt,
  ExpoPushReceiptDocument,
} from './schemas/expo-push-receipt.schema';
import { PushDevice } from './schemas/push-device.schema';

const RECEIPT_DELAY_MS = 15 * 60_000;
const RECEIPT_LEASE_MS = 60_000;
const RECEIPTS_PER_TICK = 100;
const RECEIPT_RETENTION_MS = 7 * 24 * 60 * 60_000;
const RECEIPT_BACKOFF_BASE_MS = 60_000;
const RECEIPT_BACKOFF_MAX_MS = 15 * 60_000;

export const EXPO_RECEIPT_MAX_ATTEMPTS = 5;

export function expoReceiptBackoffMs(attempts: number): number {
  const step = Math.min(6, Math.max(0, attempts - 1));
  return Math.min(RECEIPT_BACKOFF_MAX_MS, RECEIPT_BACKOFF_BASE_MS * 2 ** step);
}

type LeasedReceipt = {
  _id: Types.ObjectId;
  receipt_id?: string;
  device_id: Types.ObjectId;
  attempts?: number;
};

/**
 * Persists successful Expo ticket ids, then reconciles their delayed receipts.
 *
 * The unique index is created fail-closed before any Expo send. If index setup
 * conflicts or fails, native push stays dark rather than accepting tickets we
 * cannot safely reconcile. No migration auto-deletes or resolves conflicts.
 */
@Injectable()
export class ExpoReceiptReconcilerService {
  private readonly logger = new Logger(ExpoReceiptReconcilerService.name);
  private indexSetup?: Promise<void>;
  private draining = false;

  constructor(
    @InjectModel(ExpoPushReceipt.name)
    private readonly receiptModel: Model<ExpoPushReceiptDocument>,
    @InjectModel(PushDevice.name)
    private readonly deviceModel: Model<PushDevice>,
    private readonly expo: ExpoPushAdapter,
  ) {}

  async prepareForSend(): Promise<boolean> {
    try {
      this.indexSetup ??= this.receiptModel.createIndexes().then(
        () => undefined,
        (error: unknown) => {
          this.indexSetup = undefined;
          throw error;
        },
      );
      await this.indexSetup;
      return true;
    } catch (error) {
      this.logger.error(
        `Expo receipt index setup failed: ${
          error instanceof Error ? error.name : 'unknown error'
        }. Native push remains disabled.`,
      );
      return false;
    }
  }

  async recordTickets(
    targets: readonly PushTarget[],
    results: readonly PushSendResult[],
    now = new Date(),
  ): Promise<number> {
    if (!(await this.prepareForSend())) return 0;
    const devices = new Map(
      targets
        .filter((target) => Types.ObjectId.isValid(target.deviceId))
        .map((target) => [
          target.deviceId,
          new Types.ObjectId(target.deviceId),
        ]),
    );
    const rows = results.flatMap((result) => {
      const receiptId = String(result.receiptId ?? '').trim();
      const deviceId = devices.get(result.deviceId);
      return result.transport === 'expo' &&
        result.outcome === 'sent' &&
        receiptId &&
        deviceId
        ? [{ receiptId, deviceId }]
        : [];
    });
    if (rows.length === 0) return 0;

    try {
      await this.receiptModel.bulkWrite(
        rows.map(({ receiptId, deviceId }) => ({
          updateOne: {
            filter: { receipt_id: receiptId },
            update: mongoose.trusted({
              $setOnInsert: {
                receipt_id: receiptId,
                device_id: deviceId,
                status: 'pending',
                attempts: 0,
                available_at: new Date(now.getTime() + RECEIPT_DELAY_MS),
              },
            }),
            upsert: true,
          },
        })),
        { ordered: false },
      );
      return rows.length;
    } catch (error) {
      this.logger.error(
        `Could not persist ${rows.length} Expo receipt reference(s): ${
          error instanceof Error ? error.name : 'unknown error'
        }.`,
      );
      return 0;
    }
  }

  @Interval('expo-push-receipts', 60_000)
  async scheduledReconcile(now = new Date()): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    if (!isPushEnabled()) return;
    if (this.draining) return;
    if (!(await this.prepareForSend())) return;

    this.draining = true;
    try {
      const leased: Array<{ row: LeasedReceipt; token: string }> = [];
      for (let index = 0; index < RECEIPTS_PER_TICK; index += 1) {
        const next = await this.leaseOne(now);
        if (!next) break;
        leased.push(next);
      }
      if (leased.length === 0) {
        await this.pruneCompleted(now);
        return;
      }
      if (!isPushEnabled()) {
        // The lease incremented `attempts`. Pulling the kill switch during the
        // tick must not spend retry budget on a receipt lookup we deliberately
        // skipped, so atomically hand each row back and undo that increment.
        const undos = await Promise.allSettled(
          leased.map(({ row, token }) =>
            this.receiptModel.updateOne(
              { _id: row._id, lease_token: token },
              {
                $set: { status: 'retryable' },
                $inc: { attempts: -1 },
                $unset: { lease_token: 1, lease_expires_at: 1 },
              },
            ),
          ),
        );
        for (const undo of undos) {
          if (undo.status === 'rejected') {
            this.logger.warn(
              `Could not release an Expo receipt lease after kill-switch: ${
                undo.reason instanceof Error
                  ? undo.reason.name
                  : 'unknown error'
              }`,
            );
          }
        }
        return;
      }

      const receiptIds = leased
        .map(({ row }) => String(row.receipt_id ?? '').trim())
        .filter(Boolean);
      const outcomes = await this.expo.readReceipts(receiptIds);
      const byReceipt = new Map(
        outcomes.map((outcome) => [outcome.receiptId, outcome]),
      );

      for (const leasedReceipt of leased) {
        await this.reconcileOne(leasedReceipt, byReceipt, now);
      }
      await this.pruneCompleted(now);
    } catch (error) {
      this.logger.error(
        `Expo receipt reconciliation failed: ${
          error instanceof Error ? error.name : 'unknown error'
        }.`,
      );
    } finally {
      this.draining = false;
    }
  }

  private async leaseOne(
    now: Date,
  ): Promise<{ row: LeasedReceipt; token: string } | null> {
    const token = randomUUID();
    const row = (await this.receiptModel.findOneAndUpdate(
      {
        $or: [
          { status: 'pending', available_at: mongoose.trusted({ $lte: now }) },
          {
            status: 'retryable',
            available_at: mongoose.trusted({ $lte: now }),
          },
          {
            status: 'leased',
            lease_expires_at: mongoose.trusted({ $lte: now }),
          },
        ],
      },
      {
        $set: {
          status: 'leased',
          lease_token: token,
          lease_expires_at: new Date(now.getTime() + RECEIPT_LEASE_MS),
        },
        $inc: { attempts: 1 },
      },
      { returnDocument: 'after', sort: { available_at: 1 } },
    )) as unknown as LeasedReceipt | null;
    return row ? { row, token } : null;
  }

  private async reconcileOne(
    leased: { row: LeasedReceipt; token: string },
    outcomes: ReadonlyMap<string, PushReceiptOutcome>,
    now: Date,
  ): Promise<void> {
    const receiptId = String(leased.row.receipt_id ?? '').trim();
    const outcome = receiptId ? outcomes.get(receiptId) : undefined;
    if (!outcome) {
      await this.retryOrQuarantine(leased, now, 'receipt_unavailable');
      return;
    }
    if (outcome.outcome === 'prune') {
      await this.deviceModel.deleteOne({ _id: leased.row.device_id });
      await this.settle(
        leased,
        'completed',
        outcome.reason ?? 'DeviceNotRegistered',
      );
      return;
    }
    if (outcome.outcome === 'sent') {
      await this.settle(leased, 'completed');
      return;
    }
    await this.retryOrQuarantine(
      leased,
      now,
      outcome.reason ?? 'receipt_retryable',
    );
  }

  private async retryOrQuarantine(
    leased: { row: LeasedReceipt; token: string },
    now: Date,
    errorClass: string,
  ): Promise<void> {
    const attempts = Math.max(1, Number(leased.row.attempts ?? 1));
    if (attempts >= EXPO_RECEIPT_MAX_ATTEMPTS) {
      await this.settle(leased, 'quarantined', errorClass);
      return;
    }
    await this.receiptModel.updateOne(
      { _id: leased.row._id, lease_token: leased.token },
      {
        $set: {
          status: 'retryable',
          error_class: errorClass,
          available_at: new Date(
            now.getTime() + expoReceiptBackoffMs(attempts),
          ),
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
  }

  private async settle(
    leased: { row: LeasedReceipt; token: string },
    status: 'completed' | 'quarantined',
    errorClass?: string,
  ): Promise<void> {
    await this.receiptModel.updateOne(
      { _id: leased.row._id, lease_token: leased.token },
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

  private async pruneCompleted(now: Date): Promise<void> {
    await this.receiptModel.deleteMany({
      status: 'completed',
      completed_at: mongoose.trusted({
        $lte: new Date(now.getTime() - RECEIPT_RETENTION_MS),
      }),
    });
  }
}
