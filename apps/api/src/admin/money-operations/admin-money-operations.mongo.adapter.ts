import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import {
  AdminMoneyOperationsPort,
  type MoneyOperationOutcome,
  type MoneyOperationPreviewRow,
  type MoneyOperationRunRow,
  type NewMoneyOperationPreview,
  type NewMoneyOperationRun,
} from './admin-money-operations.port';
import {
  AdminMoneyOperation,
  AdminMoneyOperationPreview,
} from './schemas/admin-money-operation.schema';

/**
 * Main's own duplicate test (`isDuplicateKeyError` in
 * `admin-money-operations.service.ts`): exactly code 11000.
 */
function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  );
}

/**
 * #6405 Part 3: `AdminMoneyOperationsPort` on MongoDB, the only file that
 * holds the run journal and preview models. Each method sends the call
 * `AdminMoneyOperationsService` sends on main, with the same filter, update
 * and read mode; the service moves onto it in Part 4.
 */
@Injectable()
export class MongoAdminMoneyOperationsAdapter extends AdminMoneyOperationsPort {
  constructor(
    @InjectModel(AdminMoneyOperation.name)
    private readonly operationModel: Model<AdminMoneyOperation>,
    @InjectModel(AdminMoneyOperationPreview.name)
    private readonly previewModel: Model<AdminMoneyOperationPreview>,
  ) {
    super();
  }

  /** Main: `ensureIndexReady`. */
  async ensureIndexes(): Promise<void> {
    await Promise.all([
      this.operationModel.createIndexes(),
      this.previewModel.createIndexes(),
    ]);
  }

  /** Main: `savePreview`. */
  async insertPreview(row: NewMoneyOperationPreview): Promise<void> {
    await this.previewModel.create({
      token: row.token,
      kind: row.kind,
      actor_id: row.actor_id,
      params_key: row.params_key,
      state_hash: row.state_hash,
      summary: row.summary,
      expires_at: row.expires_at,
    });
  }

  /** Main: `requirePreview`. */
  async findPreview(token: string): Promise<MoneyOperationPreviewRow | null> {
    return (await this.previewModel
      .findOne({ token } as never)
      .lean()
      .exec()) as unknown as MoneyOperationPreviewRow | null;
  }

  /** Main: `runApply` (the replay lookup and the raced re-read) and `replay`. */
  async findRun(idempotencyKey: string): Promise<MoneyOperationRunRow | null> {
    return (await this.operationModel
      .findOne({ idempotency_key: idempotencyKey } as never)
      .lean()
      .exec()) as unknown as MoneyOperationRunRow | null;
  }

  /** Main: `abandonStaleLock`. */
  async findRunningRun(lockKey: string): Promise<MoneyOperationRunRow | null> {
    return (await this.operationModel
      .findOne({ lock_key: lockKey, status: 'running' } as never)
      .lean()
      .exec()) as unknown as MoneyOperationRunRow | null;
  }

  /** Main: `runApply`, the create and its duplicate catch. */
  async startRun(row: NewMoneyOperationRun): Promise<'started' | 'duplicate'> {
    try {
      await this.operationModel.create({
        idempotency_key: row.idempotency_key,
        operation: row.operation,
        lock_key: row.lock_key,
        status: 'running',
        actor_id: row.actor_id,
        actor_label: row.actor_label,
        reason: row.reason,
        params_key: row.params_key,
        preview_token: row.preview_token,
        started_at: row.started_at,
      });
      return 'started';
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
      return 'duplicate';
    }
  }

  /** Main: `rereadInvolveIds`. */
  async pushRunProgress(
    idempotencyKey: string,
    entry: Record<string, unknown>,
  ): Promise<void> {
    await this.operationModel
      .updateOne({ idempotency_key: idempotencyKey } as never, {
        $push: { progress: entry },
      })
      .exec();
  }

  /** Main: `finishRun`, the first update. */
  async finishRun(
    idempotencyKey: string,
    outcome: MoneyOperationOutcome,
  ): Promise<'finished' | 'not_running'> {
    const finished = await this.operationModel
      .updateOne(
        { idempotency_key: idempotencyKey, status: 'running' } as never,
        { $set: outcome },
      )
      .exec();
    return finished.matchedCount !== 0 ? 'finished' : 'not_running';
  }

  /** Main: `finishRun`, the second update. */
  async recordLateOutcome(
    idempotencyKey: string,
    outcome: MoneyOperationOutcome,
  ): Promise<void> {
    await this.operationModel
      .updateOne(
        { idempotency_key: idempotencyKey, status: 'abandoned' } as never,
        { $set: { late_outcome: outcome } },
      )
      .exec();
  }

  /** Main: `abandonStaleRuns`. */
  async abandonStaleRun(
    idempotencyKey: string,
    startedBefore: Date,
    now: Date,
  ): Promise<void> {
    await this.operationModel
      .updateMany(
        {
          idempotency_key: idempotencyKey,
          status: 'running',
          started_at: { $lt: startedBefore },
        } as never,
        {
          $set: {
            status: 'abandoned',
            finished_at: now,
            error: 'lock expired',
          },
        },
      )
      .exec();
  }
}

export const ADMIN_MONEY_OPERATIONS_PORT_PROVIDER: Provider = {
  provide: AdminMoneyOperationsPort,
  useClass: MongoAdminMoneyOperationsAdapter,
};
