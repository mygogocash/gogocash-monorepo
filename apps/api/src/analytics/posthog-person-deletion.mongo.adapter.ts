import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import {
  PosthogPersonDeletionPort,
  type PosthogPersonDeletionClaim,
  type PosthogPersonDeletionRow,
  type PosthogPersonDeletionWrite,
} from './posthog-person-deletion.port';
import {
  PosthogPersonDeletion,
  type PosthogPersonDeletionDocument,
  type PosthogPersonDeletionVerification,
  type PosthogVendorReceipt,
} from './schemas/posthog-person-deletion.schema';

/**
 * `PosthogPersonDeletionPort` on MongoDB, the `posthog_person_deletions`
 * collection. Every method sends the query `PosthogPersonDeletionService` sent
 * itself before the move, argument for argument. None is awaited through
 * `.exec()`: a Mongoose query is awaited as it was.
 */
@Injectable()
export class MongoPosthogPersonDeletionAdapter extends PosthogPersonDeletionPort {
  constructor(
    @InjectModel(PosthogPersonDeletion.name)
    private readonly model: Model<PosthogPersonDeletionDocument>,
  ) {
    super();
  }

  async enqueue(input: {
    readonly distinctId: string;
    readonly userIdHash?: string;
    readonly now: Date;
  }): Promise<PosthogPersonDeletionRow> {
    const row = await this.model.findOneAndUpdate(
      { distinct_id: input.distinctId },
      {
        $setOnInsert: {
          distinct_id: input.distinctId,
          user_id_hash: input.userIdHash,
          status: 'pending',
          attempts: 0,
          available_at: input.now,
          requested_at: input.now,
        },
      },
      { upsert: true, returnDocument: 'after' },
    );
    return plain(row);
  }

  async suppress(
    distinctId: string,
    now: Date,
    reason?: string,
  ): Promise<PosthogPersonDeletionRow> {
    const row = await this.model.findOneAndUpdate(
      { distinct_id: distinctId },
      {
        $set: {
          status: 'suppressed',
          completed_at: now,
          ...(reason ? { last_error: reason } : {}),
        },
        $setOnInsert: {
          distinct_id: distinctId,
          attempts: 0,
          available_at: now,
          requested_at: now,
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
      { upsert: true, returnDocument: 'after' },
    );
    return plain(row);
  }

  async isSuppressed(distinctId: string): Promise<boolean> {
    const row = await this.model
      .findOne({
        distinct_id: distinctId,
        status: { $in: ['completed', 'suppressed'] },
      })
      .lean();
    return Boolean(row);
  }

  async countQueued(): Promise<number> {
    return this.model.countDocuments({
      status: { $in: ['pending', 'leased'] },
    });
  }

  async claimNext(
    claim: PosthogPersonDeletionClaim,
  ): Promise<PosthogPersonDeletionRow | null> {
    const leased = await this.model.findOneAndUpdate(
      {
        $or: [
          { status: 'pending', available_at: { $lte: claim.now } },
          { status: 'leased', lease_expires_at: { $lte: claim.now } },
          // A row a crashed process left with no expiry stays recoverable.
          { status: 'leased', lease_expires_at: null },
        ],
      },
      {
        $set: {
          status: 'leased',
          lease_token: claim.leaseToken,
          lease_expires_at: claim.leaseExpiresAt,
        },
        $inc: { attempts: 1 },
      },
      { returnDocument: 'after', sort: { requested_at: 1 } },
    );
    if (!leased) return null;
    return plain(leased);
  }

  async recordRequest(
    id: Types.ObjectId,
    leaseToken: string,
    request: {
      readonly vendorJobId: string;
      readonly personUuids: readonly string[];
      readonly personRequestedAt?: Date;
      readonly receipt: PosthogVendorReceipt;
    },
  ): Promise<PosthogPersonDeletionWrite> {
    const fields = {
      vendor_job_id: request.vendorJobId,
      vendor_person_uuids: [...request.personUuids],
      vendor_receipt: request.receipt,
    };
    // An update pipeline, so a time already stored is kept: `$ifNull` reads
    // the row as it is. `$literal` keeps the values from being read as
    // expressions.
    const filter = { _id: id, lease_token: leaseToken };
    const result = request.personRequestedAt
      ? await this.model.updateOne(
          filter,
          [
            {
              $set: {
                vendor_job_id: { $literal: fields.vendor_job_id },
                vendor_person_uuids: { $literal: fields.vendor_person_uuids },
                vendor_receipt: { $literal: fields.vendor_receipt },
                vendor_person_requested_at: {
                  $ifNull: [
                    '$vendor_person_requested_at',
                    { $literal: request.personRequestedAt },
                  ],
                },
              },
            },
          ],
          { updatePipeline: true },
        )
      : await this.model.updateOne(filter, { $set: fields });
    return applied(result);
  }

  async markPending(
    id: Types.ObjectId,
    leaseToken: string,
    availableAt: Date,
  ): Promise<PosthogPersonDeletionWrite> {
    const result = await this.model.updateOne(
      { _id: id, lease_token: leaseToken },
      {
        $set: {
          status: 'pending',
          available_at: availableAt,
          error_count: 0,
        },
        $unset: { lease_token: 1, lease_expires_at: 1, last_error: 1 },
      },
    );
    return applied(result);
  }

  async markRetry(
    id: Types.ObjectId,
    leaseToken: string,
    retry: { readonly availableAt: Date; readonly message: string },
  ): Promise<PosthogPersonDeletionWrite> {
    const result = await this.model.updateOne(
      { _id: id, lease_token: leaseToken },
      {
        $set: {
          status: 'pending',
          available_at: retry.availableAt,
          last_error: retry.message,
        },
        $inc: { error_count: 1 },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
    return applied(result);
  }

  async markVerified(
    id: Types.ObjectId,
    leaseToken: string,
    verified: {
      readonly at: Date;
      readonly verification: PosthogPersonDeletionVerification;
    },
  ): Promise<PosthogPersonDeletionWrite> {
    const result = await this.model.updateOne(
      { _id: id, lease_token: leaseToken },
      {
        $set: {
          status: 'suppressed',
          completed_at: verified.at,
          verified_at: verified.at,
          verification: verified.verification,
          error_count: 0,
        },
        $unset: {
          lease_token: 1,
          lease_expires_at: 1,
          last_error: 1,
          vendor_person_uuids: 1,
        },
      },
    );
    return applied(result);
  }
}

/**
 * The upserts and the claim answer a hydrated document (the schema's casts
 * apply). Its plain form is the row the service saw.
 */
function plain(
  document: PosthogPersonDeletionDocument | null,
): PosthogPersonDeletionRow {
  return (document as PosthogPersonDeletionDocument).toObject({
    minimize: false,
  }) as unknown as PosthogPersonDeletionRow;
}

function applied(result: {
  matchedCount?: number;
}): PosthogPersonDeletionWrite {
  return result.matchedCount === 1 ? 'applied' : 'lost';
}

/** The person-deletion port, on MongoDB, for a module's providers. */
export const POSTHOG_PERSON_DELETION_PORT_PROVIDER: Provider = {
  provide: PosthogPersonDeletionPort,
  useClass: MongoPosthogPersonDeletionAdapter,
};
