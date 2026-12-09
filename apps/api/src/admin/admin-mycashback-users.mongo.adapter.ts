import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';
import type { Pool } from 'pg';

import { escapeRegexLiteral } from 'src/common/escape-regex';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { buildMyCashbackLinkOwnerFilter } from 'src/user/mycashback-link';
import { User } from 'src/user/schemas/user.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';

import {
  AdminMyCashbackUsersPort,
  type MyCashbackLinkingMemberRow,
  type MyCashbackLinkOwnerRow,
  type MyCashbackMemberRow,
  type MyCashbackStoredRow,
  type MyCashbackUsersCriteria,
  type MyCashbackUsersListSort,
  type MyCashbackUsersPage,
} from './admin-mycashback-users.port';
import { PostgresAdminMyCashbackUsersAdapter } from './admin-mycashback-users.postgres.adapter';

/**
 * The accounts' filter for the criteria: main's
 * `AdminService.buildMyCashbackUsersQuery`, moved here as it was (#4361), so
 * the rows, the totals, the frame counts and the matched ids read one filter
 * and cannot drift. Its keys go in the order main set them (`$or`, then the
 * status's `banned` or `_id`, then the ban filter's `banned`, which keeps the
 * place of a `banned` the status set), and every id is an ObjectId built
 * from its text, as main's were.
 */
function myCashbackUsersQuery(
  criteria: MyCashbackUsersCriteria,
): Record<string, unknown> {
  const { search, status, bannedFilter, linkedIds } = criteria;
  const query: Record<string, unknown> = {};
  if (search) {
    const safe = escapeRegexLiteral(search);
    const or: Record<string, unknown>[] = [
      { email: { $regex: safe, $options: 'i' } },
      { phoneNumber: { $regex: safe, $options: 'i' } },
      { buyerId: { $regex: safe, $options: 'i' } },
      { firstName: { $regex: safe, $options: 'i' } },
      { lastName: { $regex: safe, $options: 'i' } },
    ];
    // Exactly 24 hexadecimal characters only: free text is never read as an
    // id.
    if (/^[0-9a-f]{24}$/i.test(search)) {
      const objectId = new Types.ObjectId(search);
      or.push({ _id: objectId }, { publisherId: objectId });
    }
    query.$or = or;
  }
  if (status === 'active') {
    // Treat missing `banned` as active (legacy rows).
    query.banned = { $ne: true };
  } else if (status === 'banned') {
    query.banned = true;
  } else if (status === 'linked') {
    // A missing set would silently match everything, so it is read as "no
    // links exist" rather than as "no filter".
    query._id = { $in: idsOf(linkedIds) };
  } else if (status === 'unlinked') {
    query._id = { $nin: idsOf(linkedIds) };
  }

  // Independent of `status`, and applied AFTER it so an explicit ban filter
  // wins over the legacy `status=active|banned` spelling of the same thing.
  // Ban state and link state are separate facts and compose with AND.
  if (bannedFilter === 'active') {
    // Treat missing `banned` as active (legacy rows).
    query.banned = { $ne: true };
  } else if (bannedFilter === 'banned') {
    query.banned = true;
  }
  return query;
}

function idsOf(ids: readonly string[] | undefined): Types.ObjectId[] {
  return (ids ?? []).map((id) => new Types.ObjectId(id));
}

/** The plain list's order: main's two sort maps, a fresh object per read. */
function listSortOf(sort: MyCashbackUsersListSort): Record<string, 1 | -1> {
  return sort === 'name'
    ? { firstName: 1, lastName: 1, email: 1 }
    : { createdAt: -1 };
}

/**
 * `AdminMyCashbackUsersPort` on MongoDB (#6402 Part 12): the reads of
 * `usermycashbacks` and `users` that the MyCashback-user methods of
 * `AdminService` made. Each method sends the call the service sent before
 * the move, call for call (main's methods in `admin.service.ts`):
 * - `findMemberById`: `users.findById(ObjectId).lean()`, awaited as the query
 *   it is (`updateUser`; main built the id with `requireObjectId`);
 * - `findMyCashbackUserById`: `usermycashbacks.findById(id).select(
 *   '-withdrawalPassword').lean().exec()`, with the id as the service holds
 *   it (`getMyCashBackUser`);
 * - `findLinkOwnerMarket`: `users.findOne(buildMyCashbackLinkOwnerFilter(id))
 *   .select('market').lean()`, awaited as the query it is, and no read at all
 *   when the helper answers null (`getMyCashBackUser`, a country scope);
 * - `listMyCashbackUsersByBalance`: `usermycashbacks.aggregate([...]).exec()`,
 *   main's pipeline stage for stage (`listMyCashbackUsers`, sorted by balance);
 * - `listMyCashbackUsers`: `usermycashbacks.find(filter).select(
 *   '-withdrawalPassword -buyerToken').sort(map).skip(n).limit(n).lean()
 *   .exec()` (`listMyCashbackUsers`, sorted by name or newest);
 * - `countMyCashbackUsers`: `usermycashbacks.countDocuments(filter).exec()`,
 *   the one read both totals of the list sent (its two call sites were the
 *   same read);
 * - `countMyCashbackUsersWithin`: `usermycashbacks.countDocuments(filter)
 *   .maxTimeMS(ms).exec()` (`myCashbackUsersSummary`'s frame counts);
 * - `listLinkedMyCashbackIds`: `users.distinct('mycashback_linked_ids')`,
 *   `.maxTimeMS(ms)` only when a limit is given, `.exec()`
 *   (`allLinkedMyCashbackIds`);
 * - `findMembersLinkingAny`: `users.find({ mycashback_linked_ids: { $in:
 *   ObjectIds } }).select('mycashback_linked_ids').lean().exec()`
 *   (`withGoGoCashLinkStatus`);
 * - `listMatchedMyCashbackUserIds`: `usermycashbacks.find(filter).select(
 *   '_id').sort({ createdAt: -1, _id: -1 }).limit(n).maxTimeMS(ms).lean()
 *   .exec()` (`myCashbackUsersMatchedIds`), each id answered as its text.
 *
 * Every method calls its model before it awaits anything, so reads the
 * service starts together (in a `Promise.all`) start in the order they did.
 * A row leaves as the store answered it (lean, no cast, no default). Nothing
 * is caught: a store error reaches the service as the model threw it, and
 * each method is `async`, so a call that cannot even be built rejects.
 */
@Injectable()
export class MongoAdminMyCashbackUsersAdapter extends AdminMyCashbackUsersPort {
  constructor(
    @InjectModel(UserMyCashback.name)
    private readonly userMyCashbackModel: Model<UserMyCashback>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
  ) {
    super();
  }

  async findMemberById(memberId: string): Promise<MyCashbackMemberRow | null> {
    const user = await this.userModel
      .findById(new Types.ObjectId(memberId))
      .lean();
    return user as unknown as MyCashbackMemberRow | null;
  }

  async findMyCashbackUserById(
    mycashbackId: string,
  ): Promise<MyCashbackStoredRow | null> {
    const row = await this.userMyCashbackModel
      .findById(mycashbackId)
      // buyerToken is read only so toPublicMyCashbackRow can build the
      // preview; the service's sanitiser removes it before anything is
      // returned.
      .select('-withdrawalPassword')
      .lean()
      .exec();
    return row as unknown as MyCashbackStoredRow | null;
  }

  async findLinkOwnerMarket(
    mycashbackId: string,
  ): Promise<MyCashbackLinkOwnerRow | null> {
    const ownerFilter = buildMyCashbackLinkOwnerFilter(mycashbackId);
    const owner = ownerFilter
      ? await this.userModel.findOne(ownerFilter).select('market').lean()
      : null;
    return owner as unknown as MyCashbackLinkOwnerRow | null;
  }

  async listMyCashbackUsersByBalance(
    criteria: MyCashbackUsersCriteria,
    page: MyCashbackUsersPage,
  ): Promise<MyCashbackStoredRow[]> {
    // Balance sort sums every currency row (not FX-normalized). Primary-row
    // sort would under-rank multi-wallet users; aggregation is required.
    const rows = await this.userMyCashbackModel
      .aggregate([
        { $match: myCashbackUsersQuery(criteria) },
        {
          $addFields: {
            _balanceTotal: {
              $sum: {
                $map: {
                  input: { $ifNull: ['$balance', []] },
                  as: 'b',
                  in: { $ifNull: ['$$b.amount', 0] },
                },
              },
            },
          },
        },
        { $sort: { _balanceTotal: -1, createdAt: -1 } },
        { $skip: page.skip },
        { $limit: page.limit },
        {
          $project: {
            withdrawalPassword: 0,
            buyerToken: 0,
            _balanceTotal: 0,
          },
        },
      ])
      .exec();
    return rows as MyCashbackStoredRow[];
  }

  async listMyCashbackUsers(
    criteria: MyCashbackUsersCriteria,
    sort: MyCashbackUsersListSort,
    page: MyCashbackUsersPage,
  ): Promise<MyCashbackStoredRow[]> {
    const rows = await this.userMyCashbackModel
      .find(myCashbackUsersQuery(criteria))
      .select('-withdrawalPassword -buyerToken')
      .sort(listSortOf(sort))
      .skip(page.skip)
      .limit(page.limit)
      .lean()
      .exec();
    return rows as unknown as MyCashbackStoredRow[];
  }

  async countMyCashbackUsers(
    criteria: MyCashbackUsersCriteria,
  ): Promise<number> {
    return this.userMyCashbackModel
      .countDocuments(myCashbackUsersQuery(criteria))
      .exec();
  }

  async countMyCashbackUsersWithin(
    criteria: MyCashbackUsersCriteria,
    maxTimeMS: number,
  ): Promise<number> {
    return this.userMyCashbackModel
      .countDocuments(myCashbackUsersQuery(criteria))
      .maxTimeMS(maxTimeMS)
      .exec();
  }

  async listLinkedMyCashbackIds(maxTimeMS?: number): Promise<string[]> {
    const read = this.userModel.distinct('mycashback_linked_ids');
    if (maxTimeMS !== undefined) read.maxTimeMS(maxTimeMS);
    const raw = await read.exec();
    const ids: string[] = [];
    for (const value of raw as unknown[]) {
      if (value === null || value === undefined) continue;
      ids.push(String(value));
    }
    return ids;
  }

  async findMembersLinkingAny(
    mycashbackIds: readonly string[],
  ): Promise<MyCashbackLinkingMemberRow[]> {
    const owners = await this.userModel
      .find({
        mycashback_linked_ids: {
          $in: mycashbackIds.map((id) => new Types.ObjectId(id)),
        },
      })
      .select('mycashback_linked_ids')
      .lean()
      .exec();
    return owners as unknown as MyCashbackLinkingMemberRow[];
  }

  async listMatchedMyCashbackUserIds(
    criteria: MyCashbackUsersCriteria,
    bounds: { readonly limit: number; readonly maxTimeMS: number },
  ): Promise<string[]> {
    const rows = await this.userMyCashbackModel
      .find(myCashbackUsersQuery(criteria))
      .select('_id')
      .sort({ createdAt: -1, _id: -1 })
      .limit(bounds.limit)
      .maxTimeMS(bounds.maxTimeMS)
      .lean()
      .exec();
    return rows.map((row) => String(row._id));
  }
}

export const ADMIN_MYCASHBACK_USERS_PORT_PROVIDER: Provider = {
  provide: AdminMyCashbackUsersPort,
  useFactory: (
    pool: Pool | null | undefined,
    userMyCashbackModel: Model<UserMyCashback> | undefined,
    userModel: Model<User> | undefined,
  ): AdminMyCashbackUsersPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresAdminMyCashbackUsersAdapter(pool);
    }
    if (!userMyCashbackModel || !userModel) {
      throw new Error(
        'UserMyCashback and User Mongoose models are required when DATA_STORE is mongo',
      );
    }
    return new MongoAdminMyCashbackUsersAdapter(userMyCashbackModel, userModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(UserMyCashback.name), optional: true },
    { token: getModelToken(User.name), optional: true },
  ],
};
