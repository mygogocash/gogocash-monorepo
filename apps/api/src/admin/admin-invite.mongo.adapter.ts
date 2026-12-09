import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  AdminInvitePort,
  type AdminInviteAdminRow,
  type AdminInviteCreated,
  type AdminInviteLeaseHeld,
  type AdminInviteLeaseRequest,
  type AdminInviteStateRow,
  type AdminInviteTokenRow,
  type AdminPasswordWrite,
  type AdminResetTokenRow,
  type NewInviteToken,
  type NewInvitedAdmin,
  type NewResetToken,
} from './admin-invite.port';
import { PostgresAdminInviteAdapter } from './admin-invite.postgres.adapter';
import { AdminInviteState } from './schemas/admin-invite-state.schema';
import { AdminToken } from './schemas/admin-token.schema';
import { UserAdmin } from './user-admin/schemas/user-admin.schema';

/** A unique index refused the write (MongoDB's duplicate-key code). */
function isDuplicateKey(caught: unknown): boolean {
  return (
    typeof caught === 'object' &&
    caught !== null &&
    'code' in caught &&
    (caught as { code?: unknown }).code === 11000
  );
}

/** The invite state as the port answers it. */
function stateRow(state: AdminInviteState): AdminInviteStateRow {
  return {
    email: state.email,
    activeTokenHash: state.activeTokenHash ?? null,
    leaseOwner: state.leaseOwner ?? null,
    leaseExpiresAt: state.leaseExpiresAt ?? null,
  };
}

/**
 * #6402 Part 17: the admin invite and password-reset store on MongoDB, the
 * only holder of the `UserAdmin`, `AdminToken` and `AdminInviteState` models
 * for `AdminInviteService`. Each method sends the query the service sent
 * before the move, call for call: the same filters, updates, options,
 * collations, sessions, hydrated reads and `.exec()`. Ids reach it as text and
 * are cast by the schema, as the service's ObjectIds were.
 */
@Injectable()
export class MongoAdminInviteAdapter extends AdminInvitePort {
  constructor(
    @InjectModel(UserAdmin.name)
    private readonly userAdmin: Model<UserAdmin>,
    @InjectModel(AdminToken.name)
    private readonly token: Model<AdminToken>,
    @InjectModel(AdminInviteState.name)
    private readonly inviteState: Model<AdminInviteState>,
  ) {
    super();
  }

  async findAdminByEmail(email: string): Promise<AdminInviteAdminRow | null> {
    const admin = await this.userAdmin
      .findOne({ email })
      .collation({ locale: 'en', strength: 2 })
      .exec();
    if (!admin) return null;
    // Only a raw write stores a null generation, which the schema's default
    // never fills; it reads as 0, as the service read it before the move
    // (`session_version ?? 0`, #7093 review N2).
    return {
      _id: String(admin._id),
      session_version: admin.session_version ?? 0,
    };
  }

  async createAdmin(admin: NewInvitedAdmin): Promise<AdminInviteCreated> {
    const created = await this.userAdmin.create({
      username: admin.username,
      email: admin.email,
      password: admin.password,
      role: admin.role as string | undefined,
      scope: admin.scope,
    });
    return { _id: String(created._id) };
  }

  async resetAdminPassword(
    write: Readonly<{
      adminId: string;
      sessionVersion: number;
      passwordHash: string;
    }>,
    tx: TransactionToken,
  ): Promise<AdminPasswordWrite> {
    // A zero-version legacy row may omit the field entirely, so the
    // compare-and-set matches both representations.
    const versionFilter =
      write.sessionVersion === 0
        ? {
            $or: [
              { session_version: 0 },
              { session_version: { $exists: false } },
            ],
          }
        : { session_version: write.sessionVersion };
    const result = await this.userAdmin
      .updateOne(
        { _id: write.adminId, ...versionFilter },
        {
          $set: { password: write.passwordHash },
          $inc: { session_version: 1 },
        },
        { session: mongoSessionOf(tx) },
      )
      .exec();
    return { matchedCount: result.matchedCount };
  }

  async acquireInviteLease(
    request: AdminInviteLeaseRequest,
  ): Promise<AdminInviteStateRow | AdminInviteLeaseHeld | null> {
    try {
      const state = await this.inviteState
        .findOneAndUpdate(
          {
            email: request.email,
            $or: [
              { leaseOwner: null },
              { leaseExpiresAt: null },
              { leaseExpiresAt: { $lte: request.now } },
            ],
          },
          {
            $set: {
              leaseOwner: request.leaseOwner,
              leaseExpiresAt: request.leaseExpiresAt,
            },
            $setOnInsert: { email: request.email, activeTokenHash: null },
          },
          { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true },
        )
        .exec();
      return state ? stateRow(state) : null;
    } catch (caught) {
      // With the unique email index, a locked existing row cannot match the
      // update filter, so the attempted upsert loses with E11000.
      if (isDuplicateKey(caught)) return 'held';
      throw caught;
    }
  }

  async releaseInviteLease(email: string, leaseOwner: string): Promise<void> {
    await this.inviteState
      .updateOne(
        { email, leaseOwner },
        { $set: { leaseOwner: null, leaseExpiresAt: null } },
      )
      .exec();
  }

  async promoteInviteToken(
    promotion: Readonly<{
      email: string;
      leaseOwner: string;
      tokenHash: string;
    }>,
  ): Promise<AdminInviteStateRow | null> {
    const promoted = await this.inviteState
      .findOneAndUpdate(
        { email: promotion.email, leaseOwner: promotion.leaseOwner },
        {
          $set: {
            activeTokenHash: promotion.tokenHash,
            leaseOwner: null,
            leaseExpiresAt: null,
          },
        },
        { returnDocument: 'after' },
      )
      .exec();
    return promoted ? stateRow(promoted) : null;
  }

  async findInviteState(email: string): Promise<AdminInviteStateRow | null> {
    const state = await this.inviteState.findOne({ email }).exec();
    return state ? stateRow(state) : null;
  }

  async createInviteToken(token: NewInviteToken): Promise<AdminInviteCreated> {
    const candidate = await this.token.create({
      email: token.email,
      purpose: 'invite',
      role: token.role,
      scope: token.scope,
      tokenHash: token.tokenHash,
      expiresAt: token.expiresAt,
      usedAt: null,
    });
    return { _id: String(candidate._id) };
  }

  async deleteTokenById(id: string): Promise<void> {
    await this.token.deleteOne({ _id: id }).exec();
  }

  async retireInviteTokens(
    retire: Readonly<{ email: string; tokenHash: string }>,
  ): Promise<void> {
    await this.token
      .deleteMany({
        purpose: 'invite',
        email: retire.email,
        tokenHash: retire.tokenHash,
      })
      .collation({ locale: 'en', strength: 2 })
      .exec();
  }

  async findLiveInviteToken(
    lookup: Readonly<{ tokenHash: string; now: Date }>,
  ): Promise<AdminInviteTokenRow | null> {
    const rec = await this.token
      .findOne({
        tokenHash: lookup.tokenHash,
        purpose: 'invite',
        usedAt: null,
        expiresAt: { $gt: lookup.now },
      })
      .exec();
    if (!rec) return null;
    return {
      _id: String(rec._id),
      email: rec.email,
      role: rec.role,
      scope: rec.scope,
    };
  }

  async markTokenUsed(
    used: Readonly<{ id: string; usedAt: Date }>,
  ): Promise<void> {
    await this.token
      .updateOne({ _id: used.id }, { usedAt: used.usedAt })
      .exec();
  }

  async clearResetTokens(
    clear: Readonly<{ adminId: string; email: string }>,
  ): Promise<void> {
    await this.token
      .deleteMany({
        purpose: 'reset',
        $or: [{ adminId: clear.adminId }, { email: clear.email }],
      })
      .exec();
  }

  async createResetToken(token: NewResetToken): Promise<AdminInviteCreated> {
    const created = await this.token.create({
      email: token.email,
      purpose: 'reset',
      adminId: token.adminId,
      sessionVersion: token.sessionVersion,
      role: null,
      tokenHash: token.tokenHash,
      expiresAt: token.expiresAt,
      usedAt: null,
    });
    return { _id: String(created._id) };
  }

  async consumeResetToken(
    consume: Readonly<{
      tokenHash: string;
      email: string;
      notExpiredAt: Date;
      usedAt: Date;
    }>,
    tx: TransactionToken,
  ): Promise<AdminResetTokenRow | null> {
    const rec = await this.token
      .findOneAndUpdate(
        {
          tokenHash: consume.tokenHash,
          purpose: 'reset',
          email: consume.email,
          usedAt: null,
          expiresAt: { $gt: consume.notExpiredAt },
        },
        { $set: { usedAt: consume.usedAt } },
        { returnDocument: 'after', session: mongoSessionOf(tx) },
      )
      .exec();
    if (!rec) return null;
    return {
      _id: String(rec._id),
      email: rec.email,
      // A null id reads as none, as the service's truthiness check read it.
      adminId: rec.adminId == null ? undefined : String(rec.adminId),
      sessionVersion: rec.sessionVersion,
      usedAt: rec.usedAt ?? null,
    };
  }
}

/** The invite port, as `AdminModule` provides it (#6402 Part 17). */
export const ADMIN_INVITE_PORT_PROVIDER: Provider = {
  provide: AdminInvitePort,
  useFactory: (
    pool: Pool | null | undefined,
    userAdmin: Model<UserAdmin> | undefined,
    token: Model<AdminToken> | undefined,
    inviteState: Model<AdminInviteState> | undefined,
  ): AdminInvitePort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresAdminInviteAdapter(pool);
    }
    if (!userAdmin || !token || !inviteState) {
      throw new Error(
        'UserAdmin, AdminToken, and AdminInviteState Mongoose models are required when DATA_STORE is mongo',
      );
    }
    return new MongoAdminInviteAdapter(userAdmin, token, inviteState);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(UserAdmin.name), optional: true },
    { token: getModelToken(AdminToken.name), optional: true },
    { token: getModelToken(AdminInviteState.name), optional: true },
  ],
};
