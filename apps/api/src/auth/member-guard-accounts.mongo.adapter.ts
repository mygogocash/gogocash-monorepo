import { Injectable, type FactoryProvider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { User } from 'src/user/schemas/user.schema';

import {
  MemberGuardAccountsPort,
  type MemberLinkedSocialField,
  type MemberLoginRow,
  type MemberMergedLoginHopRow,
  type MemberSessionStateRow,
} from './member-guard-accounts.port';
import { PostgresMemberGuardAccountsAdapter } from './member-guard-accounts.postgres.adapter';

/**
 * The guard's login read projection (G3 and G4), in main's key order. A new
 * object for each read, as main built one per request.
 */
const loginProjection = () => ({
  _id: 1,
  id_firebase: 1,
  id_google: 1,
  id_facebook: 1,
  id_password: 1,
  retired_password_uids: 1,
  disabled: 1,
  sessions_revoked_at: 1,
  verified_phone_e164: 1,
  provider: 1,
  merged_into_user_id: 1,
});

/**
 * #6399 Part 10: `FirebaseAuthGuard`'s four `User` reads on MongoDB, moved as
 * they were, call for call: the same filter, the same projection object in
 * the same key order, and `.lean()` (with `.exec()` where main called it).
 * There is no `catch`: a store error, and the `CastError` of a subject that
 * is not an id, reach the guard's own `catch` unchanged.
 */
@Injectable()
export class MongoMemberGuardAccountsAdapter extends MemberGuardAccountsPort {
  constructor(@InjectModel(User.name) private readonly userModel: Model<User>) {
    super();
  }

  /** G1, `resolveSessionVersion` (`firebase-auth.guard.ts:140` on main). */
  async readSessionState(
    subject: string,
  ): Promise<MemberSessionStateRow | null> {
    return (await this.userModel
      .findOne(
        { _id: subject },
        { disabled: 1, session_version: 1, merged_into_user_id: 1 },
      )
      .lean()
      .exec()) as MemberSessionStateRow | null;
  }

  /** G2, the `forwardMergedLogin` loader (`:219` on main). */
  async readMergedLoginHop(
    id: Types.ObjectId,
  ): Promise<MemberMergedLoginHopRow | null> {
    return (await this.userModel
      .findOne(
        { _id: id },
        {
          _id: 1,
          merged_into_user_id: 1,
          disabled: 1,
          anonymized_at: 1,
          sessions_revoked_at: 1,
          verified_phone_e164: 1,
          id_firebase: 1,
          id_password: 1,
          id_google: 1,
          id_facebook: 1,
          provider: 1,
          retired_password_uids: 1,
        },
      )
      .lean()) as MemberMergedLoginHopRow | null;
  }

  /** G3, the login read by the token's uid (`:408` on main). */
  async findLoginByUid(
    uid: unknown,
    linkedSocialField: MemberLinkedSocialField | null,
  ): Promise<MemberLoginRow | null> {
    const linkedSocialFallback = linkedSocialField
      ? [{ [linkedSocialField]: uid }]
      : [];
    return (await this.userModel
      .findOne(
        { $or: [{ id_firebase: uid }, ...linkedSocialFallback] },
        loginProjection(),
      )
      .lean()) as MemberLoginRow | null;
  }

  /** G4, the verified-email fallback (`:416` on main). */
  async findLoginByVerifiedEmail(
    email: unknown,
  ): Promise<MemberLoginRow | null> {
    return (await this.userModel
      .findOne({ email, email_verified: true }, loginProjection())
      .lean()) as MemberLoginRow | null;
  }
}

/** The member guard's port, as `MemberGuardAccountsModule` provides it. */
export const MEMBER_GUARD_ACCOUNTS_PORT_PROVIDER: FactoryProvider<MemberGuardAccountsPort> =
  {
    provide: MemberGuardAccountsPort,
    inject: [
      { token: POSTGRES_POOL, optional: true },
      { token: getModelToken(User.name), optional: true },
    ],
    useFactory: (
      pool: Pool | null | undefined,
      userModel: Model<User> | undefined,
    ): MemberGuardAccountsPort => {
      if (resolveDataStoreConfig(process.env).store === 'postgres') {
        if (!pool) {
          throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
        }
        return new PostgresMemberGuardAccountsAdapter(pool);
      }
      if (!userModel) {
        throw new Error('User model is missing for MongoDB guard accounts.');
      }
      return new MongoMemberGuardAccountsAdapter(userModel);
    },
  };
