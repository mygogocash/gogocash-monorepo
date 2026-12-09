import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import {
  AdminSessionPort,
  type AdminChainAdoption,
  type AdminChainRotation,
  type AdminChainStart,
  type AdminChainTombstone,
  type AdminRefreshChainRow,
  type AdminSessionAdminRow,
  type AdminSessionVersionWrite,
} from './admin-session.port';
import { PostgresAdminSessionAdapter } from './admin-session.postgres.adapter';
import { AdminRefreshChain } from './schemas/admin-refresh-chain.schema';

/** A unique index refused the write (MongoDB's duplicate-key code). */
function isDuplicateKey(caught: unknown): boolean {
  return (
    typeof caught === 'object' &&
    caught !== null &&
    'code' in caught &&
    (caught as { code?: unknown }).code === 11000
  );
}

/**
 * #6402 Part 16: the admin session store on MongoDB, the only holder of the
 * `UserAdmin` and `AdminRefreshChain` models for `AdminSessionService`. Each
 * method sends the query the service sent before the move, call for call:
 * the same filters, updates, options, lean reads and `.exec()`. Admin ids are
 * cast to ObjectIds here; a text that is not one throws before anything is
 * sent.
 */
@Injectable()
export class MongoAdminSessionAdapter extends AdminSessionPort {
  constructor(
    @InjectModel(UserAdmin.name)
    private readonly userAdmin: Model<UserAdmin>,
    @InjectModel(AdminRefreshChain.name)
    private readonly refreshChain: Model<AdminRefreshChain>,
  ) {
    super();
  }

  async findAdminById(adminId: string): Promise<AdminSessionAdminRow | null> {
    const admin = await this.userAdmin
      .findOne({ _id: new Types.ObjectId(adminId) })
      .lean()
      .exec();
    if (!admin) return null;
    return {
      _id: String(admin._id),
      email: admin.email,
      username: admin.username,
      role: admin.role,
      session_version: admin.session_version,
    };
  }

  async bumpSessionVersion(
    adminId: string,
    presentedVersion: number,
  ): Promise<AdminSessionVersionWrite> {
    // A zero-version legacy row may omit the field entirely, so the
    // compare-and-set matches both representations.
    const versionFilter =
      presentedVersion === 0
        ? {
            $or: [
              { session_version: 0 },
              { session_version: { $exists: false } },
            ],
          }
        : { session_version: presentedVersion };
    const result = await this.userAdmin
      .updateOne(
        { _id: new Types.ObjectId(adminId), ...versionFilter },
        { $inc: { session_version: 1 } },
      )
      .exec();
    return {
      acknowledged: result.acknowledged,
      matchedCount: result.matchedCount,
      modifiedCount: result.modifiedCount,
    };
  }

  async startChain(chain: AdminChainStart): Promise<void> {
    await this.refreshChain.create({
      admin_id: new Types.ObjectId(chain.adminId),
      chain_id: chain.chainId,
      session_channel: chain.channel,
      current_jti: chain.currentJti,
      revoked_at: null,
      expires_at: chain.expiresAt,
    });
  }

  async adoptChain(chain: AdminChainStart): Promise<AdminChainAdoption> {
    try {
      const result = await this.refreshChain
        .updateOne(
          { chain_id: chain.chainId },
          {
            $setOnInsert: {
              admin_id: new Types.ObjectId(chain.adminId),
              chain_id: chain.chainId,
              session_channel: chain.channel,
              current_jti: chain.currentJti,
              revoked_at: null,
              expires_at: chain.expiresAt,
            },
          },
          { upsert: true },
        )
        .exec();
      return result.upsertedCount === 1 ? 'adopted' : 'already_exists';
    } catch (caught) {
      // Concurrent deterministic upserts can race on the unique chain_id. A
      // duplicate means the desired row exists; every other failure is the
      // caller's to judge, untouched.
      if (isDuplicateKey(caught)) return 'already_exists';
      throw caught;
    }
  }

  async rotateChain(
    rotation: AdminChainRotation,
  ): Promise<AdminRefreshChainRow | null> {
    const currentMatches = { $eq: ['$current_jti', rotation.presentedJti] };
    const previous = await this.refreshChain
      .findOneAndUpdate(
        {
          chain_id: rotation.chainId,
          admin_id: new Types.ObjectId(rotation.adminId),
          session_channel: rotation.channel,
          revoked_at: null,
        },
        [
          {
            $set: {
              current_jti: {
                $cond: [currentMatches, rotation.nextJti, '$current_jti'],
              },
              expires_at: {
                $cond: [currentMatches, rotation.nextExpiresAt, '$expires_at'],
              },
              revoked_at: {
                $cond: [currentMatches, '$revoked_at', rotation.revokedAt],
              },
            },
          },
        ],
        // Mongoose 9 refuses an array update unless updatePipeline is set;
        // without it every refresh answered 503 (#5604).
        { returnDocument: 'before', updatePipeline: true },
      )
      .lean()
      .exec();
    if (!previous) return null;
    return {
      admin_id: String(previous.admin_id),
      chain_id: previous.chain_id,
      session_channel: previous.session_channel,
      current_jti: previous.current_jti,
      revoked_at: previous.revoked_at ?? null,
      expires_at: previous.expires_at,
    };
  }

  async revokeChain(tombstone: AdminChainTombstone): Promise<void> {
    await this.refreshChain
      .updateOne(
        {
          chain_id: tombstone.chainId,
          admin_id: new Types.ObjectId(tombstone.adminId),
          session_channel: tombstone.channel,
        },
        {
          $setOnInsert: {
            admin_id: new Types.ObjectId(tombstone.adminId),
            chain_id: tombstone.chainId,
            session_channel: tombstone.channel,
            current_jti: tombstone.presentedJti,
            expires_at: tombstone.expiresAt,
          },
          $set: { revoked_at: tombstone.revokedAt },
        },
        { upsert: true },
      )
      .exec();
  }
}

/** The session port, as `AdminModule` provides it (#6402 Part 16). */
export const ADMIN_SESSION_PORT_PROVIDER: Provider = {
  provide: AdminSessionPort,
  useFactory: (
    pool: Pool | null | undefined,
    userAdmin: Model<UserAdmin> | undefined,
    refreshChain: Model<AdminRefreshChain> | undefined,
  ): AdminSessionPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresAdminSessionAdapter(pool);
    }
    if (!userAdmin || !refreshChain) {
      throw new Error(
        'UserAdmin and AdminRefreshChain Mongoose models are required when DATA_STORE is mongo',
      );
    }
    return new MongoAdminSessionAdapter(userAdmin, refreshChain);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(UserAdmin.name), optional: true },
    { token: getModelToken(AdminRefreshChain.name), optional: true },
  ],
};
