import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { ClientSession, Model } from 'mongoose';

import { mongoEq } from 'src/common/mongo-query';
import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  AUTOMATIC_CLEANUP_REASONS,
  PolicyMediaCleanupPort,
  type PolicyLifecycleCompensation,
  type PolicyMediaCleanupFence,
  type PolicyMediaCleanupJournalEntry,
  type PolicyMediaCleanupOwnerProof,
  type PolicyMediaCleanupRow,
  type PolicyMediaWriteCompensation,
} from './policy-media-cleanup.port';
import { PolicyMediaCleanupCallerSession } from './policy-media-cleanup.session';
import { PolicyLifecycleCommand } from './schemas/policy-lifecycle-command.schema';
import { PolicyMediaCleanup } from './schemas/policy-media-cleanup.schema';
import { PolicyMediaWriteCommand } from './schemas/policy-media-write-command.schema';

const AUTOMATIC_REASONS: PolicyMediaCleanup['reason'][] = [
  ...AUTOMATIC_CLEANUP_REASONS,
];

/** The owner command statuses a proof accepts, as the filter sends them. */
function ownerStatus(proof: PolicyMediaCleanupOwnerProof) {
  return proof.owner === 'abandoned'
    ? { $in: ['compensating', 'failed'] }
    : 'committed';
}

/**
 * The row as the worker read it, still pending. A missing asset field stays
 * `undefined`; the driver sends it as `null`, which matches only a row
 * without that field.
 */
function rowFence(row: PolicyMediaCleanupFence) {
  return {
    _id: row._id,
    request_key: row.request_key,
    payload_hash: row.payload_hash,
    attempt_token: row.attempt_token,
    reason: row.reason,
    status: 'pending' as const,
    'asset.object_key': row.asset?.object_key,
    'asset.url': row.asset?.url,
    'asset.sha256': row.asset?.sha256,
  };
}

/**
 * The compensation a command is held under: compensating, with this token.
 * The read and the fail mark send the same filter.
 */
function compensationFence(requestKey: string, compensationToken: string) {
  return {
    request_key: requestKey,
    status: 'compensating',
    compensation_token: compensationToken,
  };
}

/**
 * `PolicyMediaCleanupPort` on MongoDB. Its queries are the ones
 * `PolicyMediaCleanupService` ran itself, call for call. Part 4 (#6462): the
 * journal upsert, the pending reads of one request and of the retry batch,
 * the two owner-proof reads, and the quarantine and release updates. Part 5:
 * the worker's pending check, its untracked hold, reference note, claim,
 * finish and failure release, and each compensation's read and fail mark.
 * The worker's claim and finish fence the object's physical delete,
 * `StoredMediaService.deleteCommandOwnedStrict`, which the service runs
 * between these transactions and never inside one.
 */
@Injectable()
export class MongoPolicyMediaCleanupAdapter
  extends PolicyMediaCleanupPort
  implements PolicyMediaCleanupCallerSession
{
  constructor(
    @InjectModel(PolicyMediaCleanup.name)
    private readonly cleanupModel: Model<PolicyMediaCleanup>,
    @InjectModel(PolicyLifecycleCommand.name)
    private readonly lifecycleCommandModel: Model<PolicyLifecycleCommand>,
    @InjectModel(PolicyMediaWriteCommand.name)
    private readonly writeCommandModel: Model<PolicyMediaWriteCommand>,
  ) {
    super();
  }

  journalOnce(
    entry: PolicyMediaCleanupJournalEntry,
    tx: TransactionToken | null,
  ): Promise<PolicyMediaCleanupRow | null> {
    return this.journal(entry, tx ? mongoSessionOf(tx) : undefined);
  }

  journalOnceInSession(
    entry: PolicyMediaCleanupJournalEntry,
    session: ClientSession | undefined,
  ): Promise<PolicyMediaCleanupRow | null> {
    return this.journal(entry, session);
  }

  async pendingForRequest(
    requestKey: string,
  ): Promise<PolicyMediaCleanupRow[]> {
    const rows = await this.cleanupModel
      .find({
        request_key: mongoEq(requestKey),
        status: 'pending',
        reconciliation_required: { $ne: true },
        reason: { $in: AUTOMATIC_REASONS },
      })
      .lean();
    return rows as unknown as PolicyMediaCleanupRow[];
  }

  async pendingBatch(limit: number): Promise<PolicyMediaCleanupRow[]> {
    const rows = await this.cleanupModel
      .find({
        status: 'pending',
        reconciliation_required: { $ne: true },
        reason: { $in: AUTOMATIC_REASONS },
      })
      .limit(limit)
      .lean();
    return rows as unknown as PolicyMediaCleanupRow[];
  }

  async lifecycleCommandOwns(
    proof: PolicyMediaCleanupOwnerProof,
  ): Promise<boolean> {
    const lifecycle = await this.lifecycleCommandModel
      .findOne({
        request_key: proof.owner_key,
        attempt_token: proof.owner_attempt_token,
        status: ownerStatus(proof),
        'planned_asset.owner_key': proof.owner_key,
        'planned_asset.owner_attempt_token': proof.owner_attempt_token,
        'planned_asset.object_key': proof.object_key,
        'planned_asset.url': proof.url,
        'planned_asset.sha256': proof.sha256,
      } as never)
      .lean();
    return Boolean(lifecycle);
  }

  async mediaWriteCommandOwns(
    proof: PolicyMediaCleanupOwnerProof,
  ): Promise<boolean> {
    const mediaWrite = await this.writeCommandModel
      .findOne({
        status: ownerStatus(proof),
        planned_assets: {
          $elemMatch: {
            'asset.owner_key': proof.owner_key,
            'asset.owner_attempt_token': proof.owner_attempt_token,
            'asset.object_key': proof.object_key,
            'asset.url': proof.url,
            'asset.sha256': proof.sha256,
          },
        },
      } as never)
      .lean();
    return Boolean(mediaWrite);
  }

  async quarantine(
    row: PolicyMediaCleanupFence,
    lastError: string,
    tx: TransactionToken,
  ): Promise<boolean> {
    const updated = await this.cleanupModel.findOneAndUpdate(
      rowFence(row) as never,
      {
        $set: { reconciliation_required: true, last_error: lastError },
        $inc: { attempts: 1 },
        $unset: { worker_token: 1, lease_expires_at: 1 },
      },
      { returnDocument: 'after', session: mongoSessionOf(tx) },
    );
    return Boolean(updated);
  }

  async release(
    row: PolicyMediaCleanupFence,
    lastError: string,
    tx: TransactionToken,
  ): Promise<boolean> {
    const updated = await this.cleanupModel.findOneAndUpdate(
      rowFence(row) as never,
      {
        $set: { last_error: lastError },
        $inc: { attempts: 1 },
        $unset: { worker_token: 1, lease_expires_at: 1 },
      },
      { returnDocument: 'after', session: mongoSessionOf(tx) },
    );
    return Boolean(updated);
  }

  async stillPending(
    row: PolicyMediaCleanupFence,
    tx: TransactionToken,
  ): Promise<boolean> {
    const current = await this.cleanupModel
      .findOne(rowFence(row) as never)
      .session(mongoSessionOf(tx))
      .lean();
    return Boolean(current);
  }

  async holdUntracked(
    row: PolicyMediaCleanupFence,
    lastError: string,
    tx: TransactionToken,
  ): Promise<boolean> {
    const before = await this.cleanupModel.findOneAndUpdate(
      rowFence(row) as never,
      {
        $set: { reconciliation_required: true, last_error: lastError },
        $inc: { attempts: 1 },
      },
      { session: mongoSessionOf(tx) },
    );
    return Boolean(before);
  }

  async noteReferenced(
    row: PolicyMediaCleanupFence,
    lastError: string,
    tx: TransactionToken,
  ): Promise<boolean> {
    const before = await this.cleanupModel.findOneAndUpdate(
      rowFence(row) as never,
      {
        $set: { last_error: lastError },
        $inc: { attempts: 1 },
      },
      { session: mongoSessionOf(tx) },
    );
    return Boolean(before);
  }

  async claimWorker(
    row: PolicyMediaCleanupFence,
    workerToken: string,
    tx: TransactionToken,
  ): Promise<boolean> {
    const owned = await this.cleanupModel.findOneAndUpdate(
      rowFence(row) as never,
      { $set: { worker_token: workerToken }, $inc: { attempts: 1 } },
      { returnDocument: 'after', session: mongoSessionOf(tx) },
    );
    return Boolean(owned);
  }

  async completeDeleted(
    row: PolicyMediaCleanupFence,
    workerToken: string,
    deletedAt: Date,
    tx: TransactionToken,
  ): Promise<boolean> {
    const completed = await this.cleanupModel.findOneAndUpdate(
      { ...rowFence(row), worker_token: workerToken } as never,
      {
        $set: {
          status: 'deleted',
          deleted_at: deletedAt,
          reconciliation_required: false,
        },
        $unset: { worker_token: 1, lease_expires_at: 1, last_error: 1 },
      },
      { returnDocument: 'after', session: mongoSessionOf(tx) },
    );
    return Boolean(completed);
  }

  async releaseWorker(
    row: PolicyMediaCleanupFence,
    workerToken: string,
    lastError: string,
    tx: TransactionToken,
  ): Promise<boolean> {
    const pending = await this.cleanupModel.findOneAndUpdate(
      { ...rowFence(row), worker_token: workerToken } as never,
      {
        $set: { last_error: lastError },
        $unset: { worker_token: 1, lease_expires_at: 1 },
      },
      { returnDocument: 'after', session: mongoSessionOf(tx) },
    );
    return Boolean(pending);
  }

  async compensatingMediaWrite(
    requestKey: string,
    compensationToken: string,
    tx: TransactionToken,
  ): Promise<PolicyMediaWriteCompensation | null> {
    const command = await this.writeCommandModel
      .findOne(compensationFence(requestKey, compensationToken) as never)
      .session(mongoSessionOf(tx))
      .lean();
    return command
      ? (command as unknown as PolicyMediaWriteCompensation)
      : null;
  }

  async failMediaWrite(
    requestKey: string,
    compensationToken: string,
    tx: TransactionToken,
  ): Promise<boolean> {
    const failed = await this.writeCommandModel
      .findOneAndUpdate(
        compensationFence(requestKey, compensationToken) as never,
        {
          $set: { status: 'failed' },
          $unset: { compensation_token: 1, lease_expires_at: 1 },
        },
        { returnDocument: 'after', session: mongoSessionOf(tx) },
      )
      .lean();
    return Boolean(failed);
  }

  async compensatingLifecycle(
    requestKey: string,
    compensationToken: string,
    tx: TransactionToken,
  ): Promise<PolicyLifecycleCompensation | null> {
    const command = await this.lifecycleCommandModel
      .findOne(compensationFence(requestKey, compensationToken) as never)
      .session(mongoSessionOf(tx))
      .lean();
    return command ? (command as unknown as PolicyLifecycleCompensation) : null;
  }

  async failLifecycle(
    requestKey: string,
    compensationToken: string,
    tx: TransactionToken,
  ): Promise<boolean> {
    const failed = await this.lifecycleCommandModel
      .findOneAndUpdate(
        compensationFence(requestKey, compensationToken) as never,
        {
          $set: { status: 'failed' },
          $unset: {
            planned_asset: 1,
            upload_state: 1,
            compensation_token: 1,
            compensation_claimed_at: 1,
            lease_expires_at: 1,
          },
        },
        { returnDocument: 'after', session: mongoSessionOf(tx) },
      )
      .lean();
    return Boolean(failed);
  }

  /** The one journal upsert both entry points send. */
  private async journal(
    entry: PolicyMediaCleanupJournalEntry,
    session: ClientSession | undefined,
  ): Promise<PolicyMediaCleanupRow | null> {
    const row = await this.cleanupModel
      .findOneAndUpdate(
        {
          request_key: mongoEq(entry.request_key),
          payload_hash: mongoEq(entry.payload_hash),
          attempt_token: mongoEq(entry.attempt_token),
          reason: mongoEq(entry.reason),
          'asset.object_key': mongoEq(entry.asset.object_key),
        },
        {
          $setOnInsert: {
            owner_type: entry.owner_type,
            owner_id: entry.owner_id,
            ...(entry.owner_type === 'category'
              ? { category_id: entry.owner_id }
              : {}),
            request_key: entry.request_key,
            payload_hash: entry.payload_hash,
            attempt_token: entry.attempt_token,
            reason: entry.reason,
            asset: entry.asset,
            status: 'pending',
            attempts: 0,
            reconciliation_required: entry.reconciliation_required,
            ...(entry.last_error !== undefined
              ? { last_error: entry.last_error }
              : {}),
          },
        } as never,
        {
          upsert: true,
          returnDocument: 'after',
          ...(session ? { session } : {}),
        },
      )
      .lean();
    return row ? (row as unknown as PolicyMediaCleanupRow) : null;
  }
}

export const POLICY_MEDIA_CLEANUP_PORT_PROVIDER: Provider = {
  provide: PolicyMediaCleanupPort,
  useExisting: MongoPolicyMediaCleanupAdapter,
};

export const POLICY_MEDIA_CLEANUP_CALLER_SESSION_PROVIDER: Provider = {
  provide: PolicyMediaCleanupCallerSession,
  useExisting: MongoPolicyMediaCleanupAdapter,
};
