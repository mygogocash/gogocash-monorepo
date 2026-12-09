import { Injectable, Optional, type Provider } from '@nestjs/common';
import {
  getConnectionToken,
  getModelToken,
  InjectConnection,
  InjectModel,
} from '@nestjs/mongoose';
import { Types, type Connection, type Model, type UpdateQuery } from 'mongoose';
import type { Pool } from 'pg';

import { escapeRegexLiteral } from 'src/common/escape-regex';
import { mongoSetUpdate } from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { PostgresAdminAccountsAdapter } from './admin-accounts.postgres.adapter';

import {
  AdminAccountsPort,
  type AdminAccountDelete,
  type AdminAccountId,
  type AdminAccountRow,
  type AdminAccountWithPasswordRow,
  type AdminLabelRow,
  type AdminPasswordChange,
  type AdminRosterPage,
  type AdminRosterPatch,
  type AdminRosterQuery,
  type AdminRosterRow,
  type AdminRosterTarget,
} from './admin-accounts.port';
import {
  adminRosterScopeFilter,
  SEA_ADMIN_REGION,
} from '../scope/admin-geo-scope';
import { UserAdmin } from './schemas/user-admin.schema';

/** The roster lock (#6402 Part 19): one record, taken first in every roster run. */
const ADMIN_SECURITY_LOCK_COLLECTION = 'admin_security_locks';
const ADMIN_ROSTER_LOCK_ID = 'superadmin-roster';

/**
 * The roster list's filter, as `AdminService.findAll` built it: the viewer's
 * scope clause and the search `$or`, joined by `$and` when both apply. Null
 * for an empty assignment, which reads nothing.
 */
function rosterFilter(query: AdminRosterQuery): object | null {
  const roster = adminRosterScopeFilter(query.countrySet, [SEA_ADMIN_REGION]);
  if (roster.kind === 'empty') return null;
  const { search } = query;
  const searchFilter = search
    ? {
        $or: [
          { username: { $regex: escapeRegexLiteral(search), $options: 'i' } },
          { email: { $regex: escapeRegexLiteral(search), $options: 'i' } },
        ],
      }
    : null;
  if (roster.kind === 'unrestricted') return searchFilter ?? {};
  return searchFilter ? { $and: [searchFilter, roster.filter] } : roster.filter;
}

/**
 * The roster write's identity, as `adminRosterIdentityFilter` built it.
 * Legacy rows predate `role` (schema default `'viewer'`), so a target read
 * with no role matches a stored absence, a null or an empty role, never the
 * default.
 */
function rosterIdentityFilter(target: AdminRosterTarget): object {
  const _id = new Types.ObjectId(target.id);
  if (target.role) return { _id, role: target.role };
  return {
    _id,
    $or: [{ role: { $exists: false } }, { role: null }, { role: '' }],
  };
}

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
 * `UserAdmin` model for `UserAdminService` and the rejection-reason labels,
 * and (#6402 Part 19) for the roster methods of `AdminService`, with the
 * connection for the roster lock's raw collection.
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
    // #6402 Part 19: the roster lock's raw collection. Optional so the
    // constructions that read and write accounts only keep compiling; the
    // lock refuses without it, so no roster change runs unlocked.
    @Optional()
    @InjectConnection()
    private readonly connection?: Connection,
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

  async findAdminsByEmailIgnoreCase(
    email: string,
    _tx?: TransactionToken | null,
  ): Promise<AdminAccountRow[]> {
    const normalized = String(email).trim().toLowerCase();
    if (!normalized) return [];
    // Reuse `listAdmins()` rather than adding a new `$regex` driver query to a
    // deprecated Mongo store; the admin roster is tiny (~dozens of rows).
    const admins = await this.listAdmins();
    return admins
      .filter(
        (admin) =>
          typeof admin.email === 'string' &&
          admin.email.trim().toLowerCase() === normalized,
      )
      .slice(0, 2);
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
  async createAdmin(
    fields: object,
    _tx?: TransactionToken | null,
  ): Promise<AdminAccountRow> {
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

  // `AdminService.findAll`: the page and the count share one filter.
  async findRosterPage(
    query: AdminRosterQuery,
    page: AdminRosterPage,
  ): Promise<AdminRosterRow[]> {
    const filter = rosterFilter(query);
    if (!filter) return [];
    const rows = await this.userAdmin
      .find(filter)
      .select('-password')
      .skip(page.skip)
      .limit(page.limit)
      .lean<AdminRosterRow[]>()
      .exec();
    return rows;
  }

  async countRoster(query: AdminRosterQuery): Promise<number> {
    const filter = rosterFilter(query);
    if (!filter) return 0;
    return this.userAdmin.countDocuments(filter).exec();
  }

  // `AdminService.withAdminRosterLock` took the lock on the raw collection,
  // first in every roster run.
  async takeRosterLock(tx: TransactionToken): Promise<void> {
    if (!this.connection) {
      throw new Error(
        'the roster lock needs the MongoDB connection; no roster change runs without it',
      );
    }
    await this.connection
      .collection<{ _id: string; sequence: number }>(
        ADMIN_SECURITY_LOCK_COLLECTION,
      )
      .findOneAndUpdate(
        { _id: ADMIN_ROSTER_LOCK_ID },
        { $inc: { sequence: 1 } },
        { upsert: true, session: mongoSessionOf(tx) },
      );
  }

  // `update` and `remove`, the read in the lock: lean, so a legacy row
  // without a role reads without one (the write's filter depends on it).
  async findRosterAccount(
    id: string,
    tx: TransactionToken,
  ): Promise<AdminRosterRow | null> {
    const row = await this.userAdmin
      .findById(new Types.ObjectId(id))
      .select('-password')
      .session(mongoSessionOf(tx))
      .lean<AdminRosterRow>()
      .exec();
    return row ?? null;
  }

  // `assertAnotherSuperadminExists`.
  async countAdminsWithRole(
    roles: readonly string[],
    tx: TransactionToken,
  ): Promise<number> {
    return this.userAdmin
      .countDocuments({ role: { $in: roles } })
      .session(mongoSessionOf(tx))
      .exec();
  }

  // `update`, the compare-and-set write.
  async updateRosterAccount(
    target: AdminRosterTarget,
    patch: AdminRosterPatch,
    tx: TransactionToken,
  ): Promise<AdminAccountRow | null> {
    const updated = await this.userAdmin
      .findOneAndUpdate(
        rosterIdentityFilter(target),
        mongoSetUpdate(patch as Record<string, unknown>),
        { returnDocument: 'after', session: mongoSessionOf(tx) },
      )
      .select('-password')
      .exec();
    return updated ? (plain(updated) as AdminAccountRow) : null;
  }

  // `remove`, the compare-and-set delete.
  async deleteRosterAccount(
    target: AdminRosterTarget,
    tx: TransactionToken,
  ): Promise<AdminAccountRow | null> {
    const deleted = await this.userAdmin
      .findOneAndDelete(rosterIdentityFilter(target), {
        session: mongoSessionOf(tx),
      })
      .select('-password')
      .exec();
    return deleted ? (plain(deleted) as AdminAccountRow) : null;
  }
}

/** The admin accounts port, as `AdminModule` provides it (#6402 Part 14). */
export const ADMIN_ACCOUNTS_PORT_PROVIDER: Provider = {
  provide: AdminAccountsPort,
  useFactory: (
    pool: Pool | null | undefined,
    userAdmin: Model<UserAdmin> | undefined,
    connection: Connection | undefined,
  ): AdminAccountsPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresAdminAccountsAdapter(pool);
    }
    if (!userAdmin) {
      throw new Error(
        'UserAdmin Mongoose model is required when DATA_STORE is mongo',
      );
    }
    return new MongoAdminAccountsAdapter(userAdmin, connection);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(UserAdmin.name), optional: true },
    { token: getConnectionToken(), optional: true },
  ],
};
