import { Injectable, type Provider } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';

import { ADMIN_LOGIN_FAILURES_COLLECTION } from './admin-login-lockout';
import {
  AdminLoginLockoutPort,
  type AdminLoginStreak,
  type AdminLoginStreakInsert,
  type AdminLoginStreakState,
} from './admin-login-lockout.port';

/** A unique index refused the write (MongoDB's duplicate-key code). */
function isDuplicateKey(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code: unknown }).code === 11000
  );
}

/**
 * #6402 Part 16: the sign-in lockout's streaks on MongoDB, a raw collection
 * (`admin_login_failures`) with no schema. Each method sends the driver call
 * the lockout sent before the move, call for call, and asks the connection
 * for the collection on every call, as the lockout did.
 */
@Injectable()
export class MongoAdminLoginLockoutAdapter extends AdminLoginLockoutPort {
  constructor(@InjectConnection() private readonly connection: Connection) {
    super();
  }

  async ensureIndexes(): Promise<void> {
    await this.col().createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await this.col().createIndex({ account: 1 });
  }

  async findStreak(id: string): Promise<AdminLoginStreak | null> {
    return this.col().findOne({ _id: id });
  }

  async insertStreak(
    id: string,
    state: AdminLoginStreakState,
  ): Promise<AdminLoginStreakInsert> {
    try {
      await this.col().insertOne({ _id: id, ...state });
      return 'created';
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
      return 'duplicate';
    }
  }

  async swapStreak(
    id: string,
    expectedFailures: number,
    state: AdminLoginStreakState,
  ): Promise<boolean> {
    const swapped = await this.col().updateOne(
      { _id: id, failures: expectedFailures },
      { $set: state },
    );
    return swapped.matchedCount === 1;
  }

  async deleteStreak(id: string): Promise<void> {
    await this.col().deleteOne({ _id: id });
  }

  async deleteAccountStreaks(account: string): Promise<void> {
    await this.col().deleteMany({ account });
  }

  private col() {
    return this.connection.collection<AdminLoginStreak>(
      ADMIN_LOGIN_FAILURES_COLLECTION,
    );
  }
}

/** The sign-in lockout's port, as `AdminModule` provides it (#6402 Part 16). */
export const ADMIN_LOGIN_LOCKOUT_PORT_PROVIDER: Provider = {
  provide: AdminLoginLockoutPort,
  useClass: MongoAdminLoginLockoutAdapter,
};
