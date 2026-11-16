import { randomUUID } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Interval } from '@nestjs/schedule';
import { Model, Types } from 'mongoose';

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import { ExpoPushAdapter } from './expo-push.adapter';
import { ExpoReceiptPort, type ExpoReceiptRow } from './expo-receipt.port';
import { isPushEnabled } from './push-enabled';
import type {
  PushReceiptOutcome,
  PushSendResult,
  PushTarget,
} from './push-transport';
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

type LeasedReceipt = Pick<
  ExpoReceiptRow,
  '_id' | 'receipt_id' | 'device_id' | 'attempts'
>;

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
    private readonly receipts: ExpoReceiptPort,
    // Still the model: the push device collection is owned by the device
    // service, and its port gains this delete in a later Part of #6400.
    @InjectModel(PushDevice.name)
    private readonly deviceModel: Model<PushDevice>,
    private readonly expo: ExpoPushAdapter,
  ) {}

  async prepareForSend(): Promise<boolean> {
    try {
      this.indexSetup ??= this.receipts.ensureIndexes().then(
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
      await this.receipts.recordTickets(
        rows,
        new Date(now.getTime() + RECEIPT_DELAY_MS),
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
            this.receipts.releaseUnspent(row._id, token),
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
    const row = await this.receipts.claimNext({
      leaseToken: token,
      now,
      leaseExpiresAt: new Date(now.getTime() + RECEIPT_LEASE_MS),
    });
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
    await this.receipts.markRetryable(leased.row._id, leased.token, {
      errorClass,
      availableAt: new Date(now.getTime() + expoReceiptBackoffMs(attempts)),
    });
  }

  private async settle(
    leased: { row: LeasedReceipt; token: string },
    status: 'completed' | 'quarantined',
    errorClass?: string,
  ): Promise<void> {
    const settle = { at: new Date(), errorClass };
    if (status === 'completed') {
      await this.receipts.markCompleted(leased.row._id, leased.token, settle);
    } else {
      await this.receipts.markQuarantined(leased.row._id, leased.token, settle);
    }
  }

  private async pruneCompleted(now: Date): Promise<void> {
    await this.receipts.deleteCompletedUpTo(
      new Date(now.getTime() - RECEIPT_RETENTION_MS),
    );
  }
}
