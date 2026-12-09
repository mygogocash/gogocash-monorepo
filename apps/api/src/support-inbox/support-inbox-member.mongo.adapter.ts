import { Injectable, type FactoryProvider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';
import type { Pool } from 'pg';

import { marketScopeFilter } from '../admin/scope/admin-geo-scope';
import { resolveDataStoreConfig } from '../config/data-store.config';
import { POSTGRES_POOL } from '../data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from '../data-access/transaction.mongo.adapter';
import {
  MERGED_LIST_PROJECTION,
  rawMergeLinkLoader,
  type MergedListRow,
  type MergeLinkRow,
} from '../user/merged-account';
import { User } from '../user/schemas/user.schema';

import {
  SupportInboxMemberPort,
  type SupportInboxScopedMemberQuery,
} from './support-inbox-member.port';
import { PostgresSupportInboxMemberAdapter } from './support-inbox-member.postgres.adapter';

/**
 * `SupportInboxMemberPort` on MongoDB, the `users` collection (#6468 Part
 * 10a). The only file in the support-inbox module that injects `User`
 * besides the list, thread and LINE auto-ack adapters, each for its own
 * reads. Every method sends the read the services sent before the move,
 * call for call: the same filter and key order, projection, `lean`, and
 * `findById` or `findOne` (a recorded store failure lands on the method by
 * name). No method writes, logs or opens a transaction; a store failure is
 * left to throw.
 */
@Injectable()
export class MongoSupportInboxMemberAdapter extends SupportInboxMemberPort {
  constructor(
    @InjectModel(User.name)
    private readonly users: Model<User>,
  ) {
    super();
  }

  readMergeLink(id: Types.ObjectId): Promise<MergeLinkRow | null> {
    // The user module's one raw merge-link read, on this module's model.
    return rawMergeLinkLoader(this.users)(id);
  }

  async isLiveMemberInMarkets(
    query: SupportInboxScopedMemberQuery,
  ): Promise<boolean> {
    const member = await this.users
      .findOne({
        _id: query.memberId,
        anonymized_at: null,
        ...(marketScopeFilter(query.countrySet) ?? {}),
      })
      .select({ _id: 1 })
      .lean();
    return Boolean(member);
  }

  async findLiveMemberInMarkets(
    query: SupportInboxScopedMemberQuery,
  ): Promise<{ merged_account_ids?: unknown } | null> {
    const member = (await this.users
      .findOne({
        _id: query.memberId,
        anonymized_at: null,
        ...(marketScopeFilter(query.countrySet) ?? {}),
      })
      .select({ _id: 1, merged_account_ids: 1 })
      .lean()) as { merged_account_ids?: unknown } | null;
    return member ? { merged_account_ids: member.merged_account_ids } : null;
  }

  async readClosedAccounts(ids: Types.ObjectId[]): Promise<MergedListRow[]> {
    return (await this.users.find(
      { _id: { $in: ids } },
      MERGED_LIST_PROJECTION,
      { lean: true },
    )) as unknown as MergedListRow[];
  }

  async findMemberCountry(memberId: string): Promise<unknown> {
    const user = (await this.users
      .findById(memberId)
      .select({ country: 1 })
      .lean()) as { country?: unknown } | null;
    return user?.country;
  }

  async findMemberIdByLineId(lineUserId: string): Promise<string | null> {
    const user = await this.users
      .findOne({ id_line: lineUserId })
      .select({ _id: 1 })
      .lean();
    return user ? String(user._id) : null;
  }

  async findMemberLocale(memberId: string): Promise<unknown> {
    const user = (await this.users
      .findById(new Types.ObjectId(memberId))
      .select({ locale: 1 })
      .lean()) as { locale?: unknown } | null;
    return user?.locale;
  }

  async findMemberMarket(
    memberId: string,
  ): Promise<{ market: unknown } | null> {
    const user = (await this.users
      .findById(new Types.ObjectId(memberId))
      .select({ market: 1 })
      .lean()) as { market?: unknown } | null;
    return user ? { market: user.market } : null;
  }
}

/** The member port for the support-inbox module's providers. */
export const SUPPORT_INBOX_MEMBER_PORT_PROVIDER: FactoryProvider<SupportInboxMemberPort> =
  {
    provide: SupportInboxMemberPort,
    inject: [
      { token: POSTGRES_POOL, optional: true },
      { token: getModelToken(User.name), optional: true },
    ],
    useFactory: (
      pool: Pool | null | undefined,
      users: Model<User> | undefined,
    ): SupportInboxMemberPort => {
      if (resolveDataStoreConfig(process.env).store === 'postgres') {
        if (!pool) {
          throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
        }
        return new PostgresSupportInboxMemberAdapter(pool);
      }
      if (!users) {
        throw new Error('User model is missing for MongoDB support-inbox.');
      }
      return new MongoSupportInboxMemberAdapter(users);
    },
  };
