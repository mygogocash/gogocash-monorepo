import { Injectable, type Provider } from '@nestjs/common';
import { getConnectionToken, InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import {
  AdminGuardAccountsPort,
  type AdminGuardAccountRow,
} from './admin-guard-accounts.port';
import { PostgresAdminGuardAccountsAdapter } from './admin-guard-accounts.postgres.adapter';
import { USER_ADMIN_COLLECTION } from './schemas/user-admin.schema';

/** A stored account as the driver reads it: no schema applies to the values. */
type StoredAdminAccount = {
  _id: Types.ObjectId;
  email?: unknown;
  username?: unknown;
  role?: unknown;
  session_version?: unknown;
  scope?: unknown;
};

/**
 * #6402 Part 15: the admin auth guard's read of the admin accounts on
 * MongoDB, the only holder of the connection for `AuthAdminGuard`. It sends
 * the raw driver read the guard sent before the move, call for call: the same
 * collection, filter and projection, through the default connection. It asks
 * the connection for the collection on every call, as the guard did, so a
 * recorded failure hook on `connection.collection` still reaches it.
 */
@Injectable()
export class MongoAdminGuardAccountsAdapter extends AdminGuardAccountsPort {
  constructor(@InjectConnection() private readonly connection: Connection) {
    super();
  }

  async findAdminForRequest(id: string): Promise<AdminGuardAccountRow | null> {
    return this.connection
      .collection<StoredAdminAccount>(USER_ADMIN_COLLECTION)
      .findOne(
        { _id: new Types.ObjectId(id) },
        {
          projection: {
            email: 1,
            username: 1,
            role: 1,
            session_version: 1,
            scope: 1,
          },
        },
      );
  }
}

/** The admin auth guard's port, as `AdminGuardAccountsModule` provides it. */
export const ADMIN_GUARD_ACCOUNTS_PORT_PROVIDER: Provider = {
  provide: AdminGuardAccountsPort,
  useFactory: (
    pool: Pool | null | undefined,
    connection: Connection | undefined,
  ): AdminGuardAccountsPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresAdminGuardAccountsAdapter(pool);
    }
    if (!connection) {
      throw new Error(
        'MongoDB connection is required when DATA_STORE is mongo',
      );
    }
    return new MongoAdminGuardAccountsAdapter(connection);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getConnectionToken(), optional: true },
  ],
};
