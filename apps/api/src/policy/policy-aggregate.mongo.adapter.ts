import { Injectable, type Provider } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import {
  Types,
  type ClientSession,
  type Connection,
  type Model,
  type QueryFilter,
} from 'mongoose';

import { mongoEq } from 'src/common/mongo-query';
import {
  duplicateIn,
  isMongoDuplicateKey,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { plainRows } from 'src/offer/offer-plain-rows';
import { Category } from 'src/offer/schemas/category.schema';

import {
  PolicyAggregatePort,
  type PolicyAggregateAttemptClaim,
  type PolicyAggregateAttemptFence,
  type PolicyAggregateCommandRow,
  type PolicyAggregateCompensationClaim,
  type PolicyAggregateCompensationRenewal,
  type PolicyAggregateLegacyCategoryName,
  type PolicyAggregateNewCommand,
  type PolicyAggregateStoredRow,
} from './policy-aggregate.port';
import {
  inspectPolicyTransactionCapability,
  type PolicyTransactionCapability,
} from './policy-transaction-capability';
import { PolicyCategorySource } from './schemas/policy-category-source.schema';
import { PolicyLifecycleCommand } from './schemas/policy-lifecycle-command.schema';
import { Policy } from './schemas/policy.schema';

/**
 * An active category: `lifecycle_status` is `'active'`, or absent on a row
 * written before lifecycles. The filter `PolicyAggregateService` built before
 * the move, the extra clauses first.
 */
function activeCategoryFilter(
  extra: QueryFilter<Category>,
): QueryFilter<Category> {
  return {
    ...extra,
    $or: [
      { lifecycle_status: 'active' },
      { lifecycle_status: { $exists: false } },
    ],
  };
}

/** A lease at or before `now`, or none. */
function expiredLeaseFilter(now: Date) {
  return {
    $or: [
      { lease_expires_at: { $lte: now } },
      { lease_expires_at: { $exists: false } },
    ],
  };
}

/** The attempt a fenced write acts for. */
function fenceFilter(fence: PolicyAggregateAttemptFence) {
  return {
    request_key: fence.request_key,
    payload_hash: fence.payload_hash,
    attempt_token: fence.attempt_token,
  };
}

/** The session of the transaction, or none: `null` runs outside any. */
const sessionOf = (tx: TransactionToken | null): ClientSession | undefined =>
  tx ? mongoSessionOf(tx) : undefined;

const commandOf = (row: unknown): PolicyAggregateCommandRow | null =>
  row ? (plainRows([row])[0] as PolicyAggregateCommandRow) : null;

const rowOf = (row: unknown): PolicyAggregateStoredRow | null =>
  row ? plainRows([row])[0] : null;

/**
 * A read built now and sent when it is awaited, as the raw query it stands
 * for was in the service's `Promise.all` list, whose row is mapped once it
 * arrives: sent once, however often it is awaited. A read that could not be
 * built has already thrown. The form of `mappedWhenAwaited` in
 * `dashboard-engagement.mongo.adapter.ts` (#6402 Part 11b).
 */
function mappedWhenAwaited<T, R>(
  read: PromiseLike<T>,
  map: (row: T) => R,
): Promise<R> {
  let mapped: Promise<R> | undefined;
  const answer = () => (mapped ??= Promise.resolve(read.then(map)));
  return {
    then: (onFulfilled, onRejected) => answer().then(onFulfilled, onRejected),
    catch: (onRejected) => answer().catch(onRejected),
    finally: (onFinally) => answer().finally(onFinally),
    [Symbol.toStringTag]: 'Promise',
  } as Promise<R>;
}

/**
 * `PolicyAggregatePort` on MongoDB (#6462 Part 12): the
 * `policy_lifecycle_commands`, `categories`, `policies` and
 * `policy_category_sources` collections, and the `hello` probe. Each method
 * sends the call `PolicyAggregateService` sent before the move, call for
 * call: the same filter keys in the same order (built by the same
 * `fenceFilter`, `expiredLeaseFilter` and `activeCategoryFilter`), the same
 * `$set`, `$unset` and `$inc` bodies in the same order, the same options
 * (`returnDocument: 'after'`, then the session), the same chain (`.limit()`,
 * `.session()`, `.lean()`), and the session only where the service passed
 * one, which is now when it has a token. A category id is the text the
 * service made from its ObjectId, made an ObjectId here again. Rows leave as
 * plain rows, every ObjectId as its text (`offer-plain-rows.ts`).
 *
 * The new command's insert, inside a run, that the request key's unique
 * index refuses poisons the token (`duplicateIn`), so `TransactionPort.run`
 * ends at once with `DuplicateKeyError`. No other write here can meet a
 * unique key (none changes `request_key`), and every other error leaves as
 * the store threw it, as it did before the move.
 */
@Injectable()
export class MongoPolicyAggregateAdapter extends PolicyAggregatePort {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Category.name)
    private readonly categoryModel: Model<Category>,
    @InjectModel(Policy.name)
    private readonly policyModel: Model<Policy>,
    @InjectModel(PolicyLifecycleCommand.name)
    private readonly commandModel: Model<PolicyLifecycleCommand>,
    @InjectModel(PolicyCategorySource.name)
    private readonly sourceModel: Model<PolicyCategorySource>,
  ) {
    super();
  }

  inspectTransactionCapability(): Promise<PolicyTransactionCapability> {
    return inspectPolicyTransactionCapability(this.connection);
  }

  async expiredCommands(
    now: Date,
    limit: number,
  ): Promise<PolicyAggregateCommandRow[]> {
    const rows = await this.commandModel
      .find({
        status: { $in: ['processing', 'compensating'] },
        ...expiredLeaseFilter(now),
      })
      .limit(limit)
      .lean();
    return plainRows(rows) as PolicyAggregateCommandRow[];
  }

  async commandByRequestKey(
    requestKey: string,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateCommandRow | null> {
    const session = sessionOf(tx);
    let query = this.commandModel.findOne({ request_key: mongoEq(requestKey) });
    if (session) query = query.session(session);
    return commandOf(await query.lean());
  }

  async createCommand(
    command: PolicyAggregateNewCommand,
    tx: TransactionToken,
  ): Promise<void> {
    const session = mongoSessionOf(tx);
    try {
      await this.commandModel.create(
        [{ ...command, category_id: new Types.ObjectId(command.category_id) }],
        { session },
      );
    } catch (error) {
      if (isMongoDuplicateKey(error)) throw duplicateIn(tx, error);
      throw error;
    }
  }

  async failExpiredAttempt(
    fence: PolicyAggregateAttemptFence,
    now: Date,
    lastError: string,
    tx: TransactionToken,
  ): Promise<PolicyAggregateCommandRow | null> {
    const session = mongoSessionOf(tx);
    return commandOf(
      await this.commandModel
        .findOneAndUpdate(
          {
            ...fenceFilter(fence),
            status: 'processing',
            ...expiredLeaseFilter(now),
          },
          {
            $set: {
              status: 'failed',
              last_error: lastError,
            },
            $unset: { lease_expires_at: 1 },
          },
          { returnDocument: 'after', session },
        )
        .lean(),
    );
  }

  async reclaimExpiredAttempt(
    fence: PolicyAggregateAttemptFence,
    now: Date,
    claim: PolicyAggregateAttemptClaim,
    tx: TransactionToken,
  ): Promise<PolicyAggregateCommandRow | null> {
    const session = mongoSessionOf(tx);
    return commandOf(
      await this.commandModel
        .findOneAndUpdate(
          {
            ...fenceFilter(fence),
            status: 'processing',
            ...expiredLeaseFilter(now),
            'planned_asset.object_key': { $exists: false },
            upload_state: { $exists: false },
          },
          {
            $set: {
              attempt_token: claim.attempt_token,
              lease_expires_at: claim.lease_expires_at,
            },
            $unset: {
              compensation_token: 1,
              compensation_claimed_at: 1,
              last_error: 1,
            },
            $inc: { attempts: 1 },
          },
          { returnDocument: 'after', session },
        )
        .lean(),
    );
  }

  async reclaimFailedAttempt(
    fence: PolicyAggregateAttemptFence,
    claim: PolicyAggregateAttemptClaim,
    tx: TransactionToken,
  ): Promise<PolicyAggregateCommandRow | null> {
    const session = mongoSessionOf(tx);
    return commandOf(
      await this.commandModel
        .findOneAndUpdate(
          {
            ...fenceFilter(fence),
            status: 'failed',
            'planned_asset.object_key': { $exists: false },
            upload_state: { $exists: false },
          },
          {
            $set: {
              status: 'processing',
              attempt_token: claim.attempt_token,
              lease_expires_at: claim.lease_expires_at,
            },
            $unset: {
              compensation_token: 1,
              compensation_claimed_at: 1,
              last_error: 1,
            },
            $inc: { attempts: 1 },
          },
          { returnDocument: 'after', session },
        )
        .lean(),
    );
  }

  async beginCompensation(
    fence: PolicyAggregateAttemptFence,
    claim: PolicyAggregateCompensationClaim,
    tx: TransactionToken,
  ): Promise<PolicyAggregateCommandRow | null> {
    const session = mongoSessionOf(tx);
    return commandOf(
      await this.commandModel
        .findOneAndUpdate(
          { ...fenceFilter(fence), status: 'processing' },
          {
            $set: {
              status: 'compensating',
              compensation_token: claim.compensation_token,
              last_error: claim.last_error,
              lease_expires_at: claim.lease_expires_at,
            },
            $unset: { compensation_claimed_at: 1 },
          },
          { returnDocument: 'after', session },
        )
        .lean(),
    );
  }

  async moveExpiredToCompensation(
    fence: PolicyAggregateAttemptFence,
    now: Date,
    claim: PolicyAggregateCompensationClaim,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateCommandRow | null> {
    const session = sessionOf(tx);
    return commandOf(
      await this.commandModel
        .findOneAndUpdate(
          {
            ...fenceFilter(fence),
            status: 'processing',
            ...expiredLeaseFilter(now),
            $and: [
              {
                $or: [
                  { 'planned_asset.object_key': { $exists: true } },
                  { upload_state: { $exists: true } },
                ],
              },
            ],
          },
          {
            $set: {
              status: 'compensating',
              compensation_token: claim.compensation_token,
              last_error: claim.last_error,
              lease_expires_at: claim.lease_expires_at,
            },
            $unset: { compensation_claimed_at: 1 },
          },
          { returnDocument: 'after', ...(session ? { session } : {}) },
        )
        .lean(),
    );
  }

  async renewExpiredCompensation(
    fence: PolicyAggregateAttemptFence,
    compensationToken: string,
    now: Date,
    renewal: PolicyAggregateCompensationRenewal,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateCommandRow | null> {
    const session = sessionOf(tx);
    return commandOf(
      await this.commandModel
        .findOneAndUpdate(
          {
            ...fenceFilter(fence),
            status: 'compensating',
            compensation_token: compensationToken,
            ...expiredLeaseFilter(now),
          },
          {
            $set: {
              compensation_token: renewal.compensation_token,
              lease_expires_at: renewal.lease_expires_at,
            },
            $unset: { compensation_claimed_at: 1 },
          },
          { returnDocument: 'after', ...(session ? { session } : {}) },
        )
        .lean(),
    );
  }

  /**
   * Answered when awaited, not `async`: in the preflight's `Promise.all` list
   * main held this read raw, so `Promise.all` sent it after the
   * duplicate-name helper's first read, and so does this.
   */
  activeCategory(categoryId: string): Promise<PolicyAggregateStoredRow | null> {
    return mappedWhenAwaited(
      this.categoryModel
        .findOne(activeCategoryFilter({ _id: new Types.ObjectId(categoryId) }))
        .lean(),
      rowOf,
    );
  }

  /** Answered when awaited, as `activeCategory` is (the same list). */
  categoryPolicy(categoryId: string): Promise<PolicyAggregateStoredRow | null> {
    return mappedWhenAwaited(
      this.policyModel
        .findOne({ category_id: new Types.ObjectId(categoryId) })
        .lean(),
      rowOf,
    );
  }

  async tombstonedSource(
    sourceKey: string,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateStoredRow | null> {
    const session = sessionOf(tx);
    let query = this.sourceModel.findOne({
      source_key: sourceKey,
      tombstoned: true,
    });
    if (session) query = query.session(session);
    return rowOf(await query.lean());
  }

  async activeSourceOfAnotherCategory(
    sourceKey: string,
    categoryId: string | null,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateStoredRow | null> {
    const session = sessionOf(tx);
    let query = this.sourceModel.findOne({
      source_key: sourceKey,
      active: true,
      ...(categoryId
        ? { category_id: { $ne: new Types.ObjectId(categoryId) } }
        : {}),
    });
    if (session) query = query.session(session);
    return rowOf(await query.lean());
  }

  async activeCategoryNamed(
    nameNormalized: string,
    excludeId: string | null,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateStoredRow | null> {
    const session = sessionOf(tx);
    const exclude = excludeId
      ? { _id: { $ne: new Types.ObjectId(excludeId) } }
      : {};
    let query = this.categoryModel.findOne(
      activeCategoryFilter({ name_normalized: nameNormalized, ...exclude }),
    );
    if (session) query = query.session(session);
    return rowOf(await query.lean());
  }

  async activeLegacyCategoryNames(
    excludeId: string | null,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateLegacyCategoryName[]> {
    const session = sessionOf(tx);
    const exclude = excludeId
      ? { _id: { $ne: new Types.ObjectId(excludeId) } }
      : {};
    let query = this.categoryModel.find(
      activeCategoryFilter({
        name_normalized: { $exists: false },
        ...exclude,
      }),
      { _id: 1, name: 1 },
    );
    if (session) query = query.session(session);
    return plainRows(await query.lean()) as PolicyAggregateLegacyCategoryName[];
  }
}

export const POLICY_AGGREGATE_PORT_PROVIDER: Provider = {
  provide: PolicyAggregatePort,
  useExisting: MongoPolicyAggregateAdapter,
};
