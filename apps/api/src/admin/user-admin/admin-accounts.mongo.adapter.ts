import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model, type UpdateQuery } from 'mongoose';

import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  AdminAccountsPort,
  type AdminAccountDelete,
  type AdminAccountId,
  type AdminAccountRow,
  type AdminAccountWithPasswordRow,
  type AdminLabelRow,
  type AdminPasswordChange,
} from './admin-accounts.port';
import { UserAdmin } from './schemas/user-admin.schema';

/**
 * A read's document as the plain value the service used: its `toObject()`,
 * which keeps the schema's defaults and casts, the ObjectIds and the Dates. A
 * unit spec's model stand-in answers a plain object, which is copied as it is,
 * as `UserAdminService.withoutPassword` let it before the move.
 */
function plain(doc: unknown): Record<string, unknown> {
  const value = doc as { toObject?: () => Record<string, unknown> };
  return typeof value.toObject === 'function'
    ? value.toObject()
    : { ...(doc as Record<string, unknown>) };
}

/**
 * #6402 Part 14: the admin accounts on MongoDB, the only holder of the
 * `UserAdmin` model for `UserAdminService` and the rejection-reason labels.
 * Each method sends the query its caller sent before the move, call for call:
 * the same filters, projections, options, session, hydrated or lean read and
 * `.exec()`. Ids reach it as the caller had them and are cast by the schema,
 * as before, so a text that is not an id rejects with Mongoose's cast error
 * before anything is sent.
 */
@Injectable()
export class MongoAdminAccountsAdapter extends AdminAccountsPort {
  constructor(
    @InjectModel(UserAdmin.name)
    private readonly userAdmin: Model<UserAdmin>,
  ) {
    super();
  }

  // `login`: `$eq` keeps the filter a literal match whatever the text holds.
  async findAdminForSignIn(
    email: string,
  ): Promise<AdminAccountWithPasswordRow | null> {
    const admin = await this.userAdmin
      .findOne({ email: { $eq: email } })
      .select('+password')
      .exec();
    return admin ? (plain(admin) as AdminAccountWithPasswordRow) : null;
  }

  // `findByEmail` (the MCP exchange).
  async findAdminByEmail(email: string): Promise<AdminAccountRow | null> {
    const admin = await this.userAdmin
      .findOne({ email: { $eq: email } })
      .select('-password')
      .exec();
    return admin ? (plain(admin) as AdminAccountRow) : null;
  }

  /**
   * `findById`, `findOne`, and the reads before `update` and
   * `updateOwnProfile`. Three of those four sent `findById(id)` and relied on
   * the schema's `select: false`, one added `.select('-password')`: the four
   * commands are the same (`projection: { password: 0 }`), as the recordings
   * show, and the explicit exclusion keeps the hash out whatever the schema
   * says.
   */
  async findAdminById(id: AdminAccountId): Promise<AdminAccountRow | null> {
    const admin = await this.userAdmin.findById(id).select('-password').exec();
    return admin ? (plain(admin) as AdminAccountRow) : null;
  }

  // `changeOwnPassword`, before its transaction.
  async findAdminWithPasswordById(
    id: string,
  ): Promise<AdminAccountWithPasswordRow | null> {
    const admin = await this.userAdmin.findById(id).select('+password').exec();
    return admin ? (plain(admin) as AdminAccountWithPasswordRow) : null;
  }

  // `findAll`.
  async listAdmins(): Promise<AdminAccountRow[]> {
    const admins = await this.userAdmin.find().exec();
    return admins.map((admin) => plain(admin) as AdminAccountRow);
  }

  // `register` and `create`. The created document holds the hash it was
  // given; the answer leaves it out, as both callers did.
  async createAdmin(fields: object): Promise<AdminAccountRow> {
    const created = await this.userAdmin.create(fields as Partial<UserAdmin>);
    const { password: _password, ...row } = plain(created);
    return row as AdminAccountRow;
  }

  // `update`: the patch as the caller gave it (the schema keeps what it knows).
  async updateAdmin(
    id: AdminAccountId,
    patch: object,
  ): Promise<AdminAccountRow | null> {
    const updated = await this.userAdmin
      .findByIdAndUpdate(id, patch as UpdateQuery<UserAdmin>, {
        returnDocument: 'after',
      })
      .exec();
    return updated ? (plain(updated) as AdminAccountRow) : null;
  }

  // `updateOwnProfile`.
  async renameAdmin(
    id: string,
    username: string,
  ): Promise<AdminAccountRow | null> {
    const updated = await this.userAdmin
      .findByIdAndUpdate(
        id,
        { $set: { username } },
        { returnDocument: 'after' },
      )
      .exec();
    return updated ? (plain(updated) as AdminAccountRow) : null;
  }

  // `remove`.
  async deleteAdmin(id: AdminAccountId): Promise<AdminAccountDelete> {
    const result = await this.userAdmin.deleteOne({ _id: id }).exec();
    return {
      acknowledged: result.acknowledged,
      deletedCount: result.deletedCount,
    };
  }

  // `changeOwnPassword`, in its transaction. A generation-zero legacy row may
  // omit the field entirely, so the compare-and-set matches both spellings.
  async changeAdminPassword(
    change: AdminPasswordChange,
    tx: TransactionToken,
  ): Promise<Readonly<{ matchedCount: number }>> {
    const versionFilter =
      change.sessionVersion === 0
        ? {
            $or: [
              { session_version: 0 },
              { session_version: { $exists: false } },
            ],
          }
        : { session_version: change.sessionVersion };
    const result = await this.userAdmin
      .updateOne(
        { _id: change.id, ...versionFilter },
        {
          $set: { password: change.passwordHash },
          $inc: { session_version: 1 },
        },
        { session: mongoSessionOf(tx) },
      )
      .exec();
    return { matchedCount: result.matchedCount };
  }

  // `RejectionReasonsAdminController.adminLabels`: a text that is an
  // ObjectId's also matches `_id`; the read is lean, three fields only.
  async findAdminLabels(texts: readonly string[]): Promise<AdminLabelRow[]> {
    const unique = [...texts];
    const objectIds = unique
      .filter((id) => Types.ObjectId.isValid(id))
      .map((id) => new Types.ObjectId(id));
    const rows = await this.userAdmin
      .find(
        objectIds.length > 0
          ? {
              $or: [
                { _id: { $in: objectIds } },
                { email: { $in: unique } },
                { username: { $in: unique } },
              ],
            }
          : {
              $or: [{ email: { $in: unique } }, { username: { $in: unique } }],
            },
        { email: 1, username: 1 },
      )
      .lean()
      .exec();
    return rows as AdminLabelRow[];
  }
}

/** The admin accounts port, as `AdminModule` provides it (#6402 Part 14). */
export const ADMIN_ACCOUNTS_PORT_PROVIDER: Provider = {
  provide: AdminAccountsPort,
  useClass: MongoAdminAccountsAdapter,
};
