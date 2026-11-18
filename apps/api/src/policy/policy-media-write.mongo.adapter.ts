import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import {
  duplicateIn,
  isMongoDuplicateKey,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  FAILED_ATTEMPT_CLAIMABLE_STATUSES,
  PolicyMediaWritePort,
  RECOVERABLE_MEDIA_WRITE_STATUSES,
  type PolicyMediaWriteCommandRow,
  type PolicyMediaWriteCompensationClaim,
  type PolicyMediaWriteJournalEntry,
  type PolicyMediaWriteRecoveryFence,
} from './policy-media-write.port';
import { PolicyMediaWriteCommand } from './schemas/policy-media-write-command.schema';

/** A lease that ran out at `now`, or none at all. */
function expiredLeaseFilter(now: Date) {
  return {
    $or: [
      { lease_expires_at: { $lte: now } },
      { lease_expires_at: { $exists: false } },
    ],
  };
}

/** The compensation mark both claims send. */
function compensationMark(claim: PolicyMediaWriteCompensationClaim) {
  return {
    $set: {
      status: 'compensating',
      compensation_token: claim.compensation_token,
      lease_expires_at: claim.lease_expires_at,
      last_error: claim.last_error,
    },
  };
}

/**
 * `PolicyMediaWritePort` on MongoDB (#6462 Part 6). Its queries are the ones
 * `PolicyMediaWriteService` ran itself, call for call: the replay read, the
 * stale list, the owned read, the journal's command insert, and the two
 * compensation claims. The confirm, committing and commit writes stay on
 * the service until Part 7.
 */
@Injectable()
export class MongoPolicyMediaWriteAdapter extends PolicyMediaWritePort {
  constructor(
    @InjectModel(PolicyMediaWriteCommand.name)
    private readonly commandModel: Model<PolicyMediaWriteCommand>,
  ) {
    super();
  }

  async commandFor(
    requestKey: string,
    tx?: TransactionToken,
  ): Promise<PolicyMediaWriteCommandRow | null> {
    const query = this.commandModel
      .findOne({ request_key: requestKey })
      .read('primary');
    if (tx) query.session(mongoSessionOf(tx));
    const command = await query.lean();
    return command ? (command as unknown as PolicyMediaWriteCommandRow) : null;
  }

  async expiredCommands(
    now: Date,
    limit: number,
    tx?: TransactionToken,
  ): Promise<PolicyMediaWriteCommandRow[]> {
    const query = this.commandModel
      .find({
        status: { $in: [...RECOVERABLE_MEDIA_WRITE_STATUSES] },
        ...expiredLeaseFilter(now),
      })
      .limit(limit);
    if (tx) query.session(mongoSessionOf(tx));
    const rows = await query.lean();
    return rows as unknown as PolicyMediaWriteCommandRow[];
  }

  async attemptCommand(
    requestKey: string,
    payloadHash: string,
    attemptToken: string,
    tx?: TransactionToken,
  ): Promise<PolicyMediaWriteCommandRow | null> {
    const query = this.commandModel
      .findOne({
        request_key: requestKey,
        payload_hash: payloadHash,
        attempt_token: attemptToken,
      })
      .read('primary');
    if (tx) query.session(mongoSessionOf(tx));
    const command = await query.lean();
    return command ? (command as unknown as PolicyMediaWriteCommandRow) : null;
  }

  async journalUploading(
    entry: PolicyMediaWriteJournalEntry,
    tx: TransactionToken,
  ): Promise<void> {
    const session = mongoSessionOf(tx);
    try {
      // An array, so `create` uses the session (the transaction port's rule).
      await this.commandModel.create(
        [
          {
            request_key: entry.request_key,
            payload_hash: entry.payload_hash,
            owner_type: entry.owner_type,
            owner_id: entry.owner_id,
            operation: entry.operation,
            status: 'uploading',
            attempt_token: entry.attempt_token,
            lease_expires_at: entry.lease_expires_at,
            attempts: 1,
            planned_assets: entry.planned_assets.map((plan) => ({
              role: plan.role,
              folder: plan.folder,
              asset: plan.asset,
              upload_state: 'planned',
            })),
          },
        ] as unknown as PolicyMediaWriteCommand[],
        { session },
      );
    } catch (error) {
      if (isMongoDuplicateKey(error)) throw duplicateIn(tx, error);
      throw error;
    }
  }

  async claimExpired(
    listed: PolicyMediaWriteRecoveryFence,
    now: Date,
    claim: PolicyMediaWriteCompensationClaim,
    tx: TransactionToken,
  ): Promise<boolean> {
    const claimed = await this.commandModel
      .findOneAndUpdate(
        {
          request_key: listed.request_key,
          payload_hash: listed.payload_hash,
          attempt_token: listed.attempt_token,
          status: listed.status,
          ...(listed.status === 'compensating'
            ? listed.compensation_token
              ? { compensation_token: listed.compensation_token }
              : { compensation_token: { $exists: false } }
            : {}),
          ...expiredLeaseFilter(now),
        },
        compensationMark(claim),
        { returnDocument: 'after', session: mongoSessionOf(tx) },
      )
      .lean();
    return Boolean(claimed);
  }

  async claimFailedAttempt(
    requestKey: string,
    payloadHash: string,
    attemptToken: string,
    claim: PolicyMediaWriteCompensationClaim,
    tx: TransactionToken,
  ): Promise<boolean> {
    const claimed = await this.commandModel
      .findOneAndUpdate(
        {
          request_key: requestKey,
          payload_hash: payloadHash,
          attempt_token: attemptToken,
          status: { $in: [...FAILED_ATTEMPT_CLAIMABLE_STATUSES] },
        },
        compensationMark(claim),
        { returnDocument: 'after', session: mongoSessionOf(tx) },
      )
      .lean();
    return Boolean(claimed);
  }
}

export const POLICY_MEDIA_WRITE_PORT_PROVIDER: Provider = {
  provide: PolicyMediaWritePort,
  useExisting: MongoPolicyMediaWriteAdapter,
};
