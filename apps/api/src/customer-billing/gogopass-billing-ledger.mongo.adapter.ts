import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';

import { User } from 'src/user/schemas/user.schema';
import {
  GoGoPassBillingLedgerPort,
  type GoGoPassBillingLedgerInsert,
  type GoGoPassBillingLedgerMember,
} from './gogopass-billing-ledger.port';
import type { GoGoPassIndexInfo } from './gogopass-index.contract';
import { GoGoPassBillingEvent } from './schemas/gogopass-billing-ledger.schema';

/** MongoDB's NamespaceNotFound: the collection does not exist. */
function namespaceMissing(error: unknown): boolean {
  const mongoError = error as { code?: unknown; codeName?: unknown };
  return (
    mongoError?.code === 26 || mongoError?.codeName === 'NamespaceNotFound'
  );
}

/**
 * #6404 Part 1b: the MongoDB side of `GoGoPassBillingLedgerPort`, and the
 * only part of the ledger writer that injects a model. Each call is the one
 * `GoGoPassBillingLedgerService` sent before the move:
 * - the index read: `ledgerModel.collection.indexes()`, with the writer's own
 *   NamespaceNotFound test (code 26, or that code name) answered as
 *   `'missing'`;
 * - the member read: `find({ revenuecat_app_user_id: { $in: ids } })`, the
 *   projection `'_id revenuecat_app_user_id deletion_requested_at
 *   anonymized_at'`, `limit(2)`, `lean()` and `exec()` (the `User` schema
 *   lower-cases and trims the ids it is asked for), and the writer's own
 *   test of each stored id (`isValidObjectId` on the value as stored);
 * - the insert: `ledgerModel.create(row)` with the member link as an
 *   ObjectId, as the writer built it, and the writer's own duplicate test:
 *   code 11000 only. Code 11001, or a duplicate reported only inside
 *   `writeErrors`, was a failed write before the move and still rejects.
 *
 * Every other error is rethrown as it came, so the writer's warning names the
 * same class. Each method is `async`, so a call that cannot even be built
 * rejects too.
 */
@Injectable()
export class MongoGoGoPassBillingLedgerAdapter extends GoGoPassBillingLedgerPort {
  constructor(
    @InjectModel(GoGoPassBillingEvent.name)
    private readonly ledgerModel: Model<GoGoPassBillingEvent>,
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
  ) {
    super();
  }

  async listLedgerIndexes(): Promise<GoGoPassIndexInfo[] | 'missing'> {
    try {
      return (await this.ledgerModel.collection.indexes()) as GoGoPassIndexInfo[];
    } catch (error) {
      if (namespaceMissing(error)) return 'missing';
      throw error;
    }
  }

  async findMembersByAppUserIds(
    appUserIds: readonly string[],
  ): Promise<GoGoPassBillingLedgerMember[]> {
    const users = (await this.userModel
      .find({ revenuecat_app_user_id: { $in: [...appUserIds] } })
      .select('_id revenuecat_app_user_id deletion_requested_at anonymized_at')
      .limit(2)
      .lean()
      .exec()) as unknown as Array<Record<string, unknown>>;
    // The writer's own test of the stored id, on the value as stored.
    return users.map(({ _id, ...fields }) => ({
      _id: isValidObjectId(_id)
        ? new Types.ObjectId(String(_id)).toHexString()
        : null,
      ...fields,
    }));
  }

  async insertEvent(
    row: GoGoPassBillingLedgerInsert,
  ): Promise<'inserted' | 'duplicate'> {
    // The link replaces the value of its own key, so the document keeps the
    // writer's key order: the parsed row's keys (app_user_id among them),
    // then user_id.
    const document =
      row.user_id === undefined
        ? row
        : { ...row, user_id: new Types.ObjectId(row.user_id) };
    try {
      await this.ledgerModel.create(document);
      return 'inserted';
    } catch (error) {
      if ((error as { code?: unknown })?.code !== 11000) throw error;
      return 'duplicate';
    }
  }
}

/** The ledger writer's port, on MongoDB, for `CustomerBillingModule`. */
export const GOGOPASS_BILLING_LEDGER_PORT_PROVIDER: Provider = {
  provide: GoGoPassBillingLedgerPort,
  useClass: MongoGoGoPassBillingLedgerAdapter,
};
