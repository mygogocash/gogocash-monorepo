import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, UpdateQuery } from 'mongoose';

import {
  duplicateIn,
  isMongoDuplicateKey,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { User } from 'src/user/schemas/user.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { liveCompanionMongoFilter } from 'src/withdraw/withdraw-dual-payout';

import {
  AdminWithdrawPort,
  type AdminWithdrawPageRow,
  type AdminWithdrawRow,
  type CompanionFields,
  type MemberSearchPattern,
  type WithdrawFilter,
  type WithdrawPaging,
  type WithdrawUpdate,
} from './admin-withdraw.port';

/** A document as a plain row: its `toObject()`, a populated member included. */
function rowOf(found: unknown): AdminWithdrawPageRow {
  return (found as { toObject(): AdminWithdrawPageRow }).toObject();
}

/**
 * A write's failure inside the run: a duplicate key ends the run as
 * `DuplicateKeyError` and spoils its token (#6557); everything else leaves
 * as the store threw it.
 */
function writeFailure(error: unknown, tx: TransactionToken): unknown {
  return isMongoDuplicateKey(error) ? duplicateIn(tx, error) : error;
}

/**
 * `AdminWithdrawPort` on MongoDB (#6405 Part 32d, the list and summary
 * slice, and Part 32e1, the approval transaction's withdrawal calls): the
 * reads of `withdraws` and `users` that the operator withdrawal list and its
 * summary send (`admin.service.ts` at `e91a2fe4fa`), and the reads and writes
 * of `withdraws` that `updateRequestWithdraw` sends in its transaction
 * (`admin.service.ts` at `efd27a86d1`). Each method sends the call the
 * service sends, call for call:
 * - `withdrawerIds`: `withdrawModel.distinct('user_id', scope)`, awaited as
 *   the query it is (`buildWithdrawSearchClauses`);
 * - `matchingWithdrawers`: `userModel.find({ _id: { $in: ids }, $or: [{
 *   email }, { username }] }).select('_id').lean().exec()`
 *   (`buildWithdrawSearchClauses`), answering each row's `_id`;
 * - `withdrawPage`: `withdrawModel.find(filter).select('+return_reason
 *   +return_evidence_file').populate('user_id', 'username email address
 *   _id').skip(skip).limit(limit).sort({ createdAt }).exec()`, hydrated
 *   (`getWithdrawAll`);
 * - `countWithdraws`: `withdrawModel.countDocuments(filter).exec()`
 *   (`getWithdrawAll`);
 * - `liveCompanionsOf`: `withdrawModel.find(liveCompanionMongoFilter({ $in:
 *   parentIds }))`, then `.lean().exec()` for `'all'` (`getWithdrawAll`) or
 *   `.select('parent_withdraw_id amount_total status').lean().exec()` for
 *   `'summary'` (`getWithdrawSummary`);
 * - `withdrawSummaryParents`: `withdrawModel.find(filter).select('_id status
 *   method amount_total percent_fee withdraw_fee_final currency bank_name
 *   createdAt').lean().exec()` (`getWithdrawSummary`);
 * - `withdrawInRun`: `withdrawModel.findById(id).session(session).exec()`,
 *   hydrated (the approval's first read);
 * - `liveCompanionsInRun`: `withdrawModel.find(liveCompanionMongoFilter(
 *   parentId)).session(session).lean().exec()` (the companions the status
 *   move checks);
 * - `casWithdrawInRun`: `withdrawModel.findOneAndUpdate(cas, update, {
 *   returnDocument: 'after', session }).exec()`, hydrated (the status
 *   compare-and-set);
 * - `correctCompanionPayoutsInRun` and `moveCompanionStatusInRun`:
 *   `withdrawModel.updateMany({ ...liveCompanionMongoFilter(parentId),
 *   status }, update, { session }).exec()` (the re-ask's companion update,
 *   and the companion status move, which counts `matchedCount ??
 *   modifiedCount ?? 0`).
 *
 * A filter goes to Mongoose as the object the caller built, not a copy, as
 * main hands it (Mongoose casts a filter in place). A lean row leaves as the
 * store answered it. A page document leaves as `toObject()`, which is what
 * the service builds from it today: the populated member becomes a plain
 * object, or null when no member has the id. Populate stays here so the
 * commands match the ones the Part 31a recordings pin (a `withdraws` find,
 * then the `users` find Mongoose sends for the page's members). Each method
 * is `async`, so a call that cannot even be built rejects. A read catches
 * no failure. Each write catches a duplicate key only, to spoil the token
 * and end the run even when the caller swallows it (#7278); any other
 * failure leaves as the store threw it. An update goes to Mongoose as the
 * object the caller built, as main hands it (Mongoose stamps `updatedAt` on
 * its `$set`).
 */
@Injectable()
export class MongoAdminWithdrawAdapter extends AdminWithdrawPort {
  constructor(
    @InjectModel(Withdraw.name)
    private readonly withdrawModel: Model<Withdraw>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
  ) {
    super();
  }

  async withdrawerIds(scope: WithdrawFilter): Promise<unknown[]> {
    return this.withdrawModel.distinct('user_id', scope);
  }

  async matchingWithdrawers(
    ids: readonly unknown[],
    pattern: MemberSearchPattern,
  ): Promise<unknown[]> {
    const rows = await this.userModel
      .find({
        _id: { $in: ids },
        $or: [{ email: pattern }, { username: pattern }],
      })
      .select('_id')
      .lean()
      .exec();
    return rows.map((row) => row._id);
  }

  async withdrawPage(
    filter: WithdrawFilter,
    paging: WithdrawPaging,
  ): Promise<AdminWithdrawPageRow[]> {
    const documents = await this.withdrawModel
      .find(filter)
      // Admin-only, `select: false` on the schema (#3113): opted in here,
      // where the operator reviews a returned transfer.
      .select('+return_reason +return_evidence_file')
      .populate('user_id', 'username email address _id')
      .skip(paging.skip)
      .limit(paging.limit)
      .sort({ createdAt: paging.sortDirection })
      .exec();
    return documents.map((document) => rowOf(document));
  }

  async countWithdraws(filter: WithdrawFilter): Promise<number> {
    return this.withdrawModel.countDocuments(filter).exec();
  }

  async liveCompanionsOf(
    parentIds: readonly unknown[],
    fields: CompanionFields,
  ): Promise<AdminWithdrawRow[]> {
    const query = this.withdrawModel.find(
      liveCompanionMongoFilter({ $in: parentIds }),
    );
    const rows =
      fields === 'summary'
        ? await query
            .select('parent_withdraw_id amount_total status')
            .lean()
            .exec()
        : await query.lean().exec();
    return rows as unknown as AdminWithdrawRow[];
  }

  async withdrawSummaryParents(
    filter: WithdrawFilter,
  ): Promise<AdminWithdrawRow[]> {
    const rows = await this.withdrawModel
      .find(filter)
      .select(
        '_id status method amount_total percent_fee withdraw_fee_final currency bank_name createdAt',
      )
      .lean()
      .exec();
    return rows as unknown as AdminWithdrawRow[];
  }

  async withdrawInRun(
    tx: TransactionToken,
    id: unknown,
  ): Promise<AdminWithdrawRow | null> {
    const document = await this.withdrawModel
      .findById(id)
      .session(mongoSessionOf(tx))
      .exec();
    return document ? rowOf(document) : null;
  }

  async liveCompanionsInRun(
    tx: TransactionToken,
    parentId: unknown,
  ): Promise<AdminWithdrawRow[]> {
    const rows = await this.withdrawModel
      .find(liveCompanionMongoFilter(parentId))
      .session(mongoSessionOf(tx))
      .lean()
      .exec();
    return rows as unknown as AdminWithdrawRow[];
  }

  async casWithdrawInRun(
    tx: TransactionToken,
    cas: WithdrawFilter,
    update: WithdrawUpdate,
  ): Promise<AdminWithdrawRow | null> {
    try {
      const document = await this.withdrawModel
        .findOneAndUpdate(cas, update as UpdateQuery<Withdraw>, {
          returnDocument: 'after',
          session: mongoSessionOf(tx),
        })
        .exec();
      return document ? rowOf(document) : null;
    } catch (error) {
      throw writeFailure(error, tx);
    }
  }

  async correctCompanionPayoutsInRun(
    tx: TransactionToken,
    parentId: unknown,
    status: unknown,
    update: WithdrawUpdate,
  ): Promise<void> {
    await this.updateLiveCompanions(tx, parentId, status, update);
  }

  async moveCompanionStatusInRun(
    tx: TransactionToken,
    parentId: unknown,
    status: unknown,
    update: WithdrawUpdate,
  ): Promise<number> {
    const result = await this.updateLiveCompanions(
      tx,
      parentId,
      status,
      update,
    );
    return Number(result.matchedCount ?? result.modifiedCount ?? 0);
  }

  /** The companion `updateMany` both companion writes send. */
  private async updateLiveCompanions(
    tx: TransactionToken,
    parentId: unknown,
    status: unknown,
    update: WithdrawUpdate,
  ): Promise<{ matchedCount?: number; modifiedCount?: number }> {
    try {
      return await this.withdrawModel
        .updateMany(
          { ...liveCompanionMongoFilter(parentId), status },
          update as UpdateQuery<Withdraw>,
          { session: mongoSessionOf(tx) },
        )
        .exec();
    } catch (error) {
      throw writeFailure(error, tx);
    }
  }
}

export const ADMIN_WITHDRAW_PORT_PROVIDER: Provider = {
  provide: AdminWithdrawPort,
  useClass: MongoAdminWithdrawAdapter,
};
