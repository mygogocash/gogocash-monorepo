import {
  BadRequestException,
  Injectable,
  type FactoryProvider,
} from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { type HydratedDocument, type Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  mongoEq,
  mongoFilter,
  mongoIn,
  mongoUpdate,
  requirePlainString,
  requireValidDate,
} from 'src/common/mongo-query';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  isMongoDuplicateKey,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import { UNDELIVERABLE_MARK_UNSET } from 'src/email/email-undeliverable';

import { User } from './schemas/user.schema';
import {
  UserAccountPort,
  type UserAccountProjection,
  type UserAccountReadRow,
  type UserAccountWriteOptions,
} from './user-account.port';
import { PostgresUserAccountAdapter } from './user-account.postgres.adapter';

function rejectQueryObjectId(id: unknown): unknown {
  if (
    typeof id === 'object' &&
    id !== null &&
    !(id instanceof Types.ObjectId)
  ) {
    throw new BadRequestException('The user id you provided is not valid.');
  }
  return id;
}

/**
 * `UserAccountPort` on MongoDB, collection `users` (#6399 Part 7a).
 * Each method sends the filter, the update and the options the service
 * already built. A duplicate key (11000 or 11001) becomes
 * `DuplicateKeyError`. Anything else is rethrown unchanged.
 */
@Injectable()
export class MongoUserAccountAdapter extends UserAccountPort {
  constructor(
    @InjectModel(User.name)
    private readonly users: Model<User>,
  ) {
    super();
  }

  async findOne(
    filter: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null> {
    const doc = await this.users.findOne(filter);
    return this.plain(doc);
  }

  async findById(id: unknown): Promise<Record<string, unknown> | null> {
    const doc = await this.users.findById(rejectQueryObjectId(id));
    return this.plain(doc);
  }

  count(filter: Record<string, unknown>, limit: number): Promise<number> {
    return this.users.countDocuments(filter, { limit }).exec();
  }

  findByIdSelect(
    id: unknown,
    fields: string,
  ): Promise<Record<string, unknown> | null> {
    return this.users
      .findById(rejectQueryObjectId(id))
      .select(fields)
      .lean<Record<string, unknown> | null>()
      .exec();
  }

  findByIdProject(
    id: unknown,
    projection: UserAccountProjection,
  ): Promise<Record<string, unknown> | null> {
    return this.users
      .findById(rejectQueryObjectId(id), projection)
      .lean<Record<string, unknown> | null>()
      .exec();
  }

  findOneSelect(
    filter: Record<string, unknown>,
    fields: string,
  ): Promise<Record<string, unknown> | null> {
    return this.users
      .findOne(filter)
      .select(fields)
      .lean<Record<string, unknown> | null>()
      .exec();
  }

  async findPage(
    filter: Record<string, unknown>,
    projection: UserAccountProjection,
    skip: number,
    limit: number,
  ): Promise<Record<string, unknown>[]> {
    const rows = await this.users
      .find(filter)
      .select(projection)
      .skip(skip)
      .limit(limit)
      .exec();
    return rows.map((row) => this.plainRead(row));
  }

  countAll(filter: Record<string, unknown>): Promise<number> {
    return this.users.countDocuments(filter).exec();
  }

  async findFirst(
    filter: Record<string, unknown>,
  ): Promise<Record<string, unknown>[]> {
    const rows = await this.users.find(filter).limit(1).exec();
    return rows.map((row) => this.plainRead(row));
  }

  async findMany(
    filter: Record<string, unknown>,
    projection?: UserAccountProjection,
  ): Promise<UserAccountReadRow[]> {
    const rows = projection
      ? await this.users.find(filter, projection).exec()
      : await this.users.find(filter).exec();
    return rows.map((row) => this.plainRead(row) as UserAccountReadRow);
  }

  async findManyLean(
    filter: Record<string, unknown>,
    projection: UserAccountProjection,
  ): Promise<Record<string, unknown>[]> {
    return this.users.find(filter, projection, { lean: true }).exec();
  }

  async findByIdLean(
    id: unknown,
    projection: UserAccountProjection,
  ): Promise<Record<string, unknown> | null> {
    return this.users.findById(rejectQueryObjectId(id), projection, {
      lean: true,
    });
  }

  async updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: { strict: false },
  ): Promise<void> {
    if (options) await this.users.updateOne(filter, update, options);
    else await this.users.updateOne(filter, update);
  }

  async updateMany(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<void> {
    await this.users.updateMany(filter, update);
  }

  async clearMemberAddressUndeliverable(input: {
    addresses: readonly string[];
    fingerprint: string;
    clearedAt: Date;
  }): Promise<number> {
    if (!Array.isArray(input.addresses)) {
      throw new BadRequestException(
        'The addresses you provided are not valid.',
      );
    }
    const addresses = input.addresses.map((address) =>
      requirePlainString(address, 'email address'),
    );
    const fingerprint = requirePlainString(
      input.fingerprint,
      'undeliverable fingerprint',
    );
    const clearedAt = requireValidDate(input.clearedAt, 'cleared date');
    if (addresses.length === 0) return 0;
    const result = await this.users.updateMany(
      mongoFilter({
        email: mongoIn(addresses),
        email_undeliverable_fingerprint: mongoEq(fingerprint),
      }),
      mongoUpdate({
        $set: { email_undeliverable_cleared_at: clearedAt },
        $unset: { ...UNDELIVERABLE_MARK_UNSET },
      }),
    );
    return result.modifiedCount;
  }

  private plainRead(row: HydratedDocument<User>): Record<string, unknown> {
    return typeof row.toObject === 'function'
      ? row.toObject<Record<string, unknown>>()
      : (row as unknown as Record<string, unknown>);
  }

  async exists(
    filter: Record<string, unknown>,
    hint?: string,
  ): Promise<boolean> {
    const query = this.users.exists(filter);
    const found = hint ? await query.hint(hint) : await query;
    return Boolean(found);
  }

  modifyById(
    id: unknown,
    update: Record<string, unknown>,
    options: UserAccountWriteOptions,
  ): Promise<Record<string, unknown> | null> {
    const safeId = rejectQueryObjectId(id);
    return this.write(() => {
      const query = this.users.findByIdAndUpdate(
        safeId,
        update,
        this.writeOptions(options),
      );
      return options.lean ? query.lean().exec() : query;
    }, options.lean === true);
  }

  modifyOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: UserAccountWriteOptions,
  ): Promise<Record<string, unknown> | null> {
    return this.write(() => {
      const query = this.users.findOneAndUpdate(
        filter,
        update,
        this.writeOptions(options),
      );
      return options.lean ? query.lean().exec() : query;
    }, options.lean === true);
  }

  private writeOptions(
    options: UserAccountWriteOptions,
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (options.upsert !== undefined) out.upsert = options.upsert;
    if (options.returnDocument !== undefined) {
      out.returnDocument = options.returnDocument;
    }
    if (options.runValidators !== undefined) {
      out.runValidators = options.runValidators;
    }
    return out;
  }

  private async write(
    run: () => Promise<unknown>,
    lean: boolean,
  ): Promise<Record<string, unknown> | null> {
    try {
      const doc = await run();
      if (lean) return (doc as Record<string, unknown> | null) ?? null;
      return this.plain(doc);
    } catch (error) {
      if (isMongoDuplicateKey(error)) {
        throw new DuplicateKeyError('A unique key refused the write.', {
          cause: error,
        });
      }
      throw error;
    }
  }

  private plain(doc: unknown): Record<string, unknown> | null {
    if (!doc || typeof doc !== 'object') return null;
    const json = doc as { toJSON?: () => Record<string, unknown> };
    if (typeof json.toJSON === 'function') return json.toJSON();
    return doc as Record<string, unknown>;
  }
}

/** The account port for UserModule's providers. */
export const USER_ACCOUNT_PORT_PROVIDER: FactoryProvider<UserAccountPort> = {
  provide: UserAccountPort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(User.name), optional: true },
  ],
  useFactory: (
    pool: Pool | null | undefined,
    users: Model<User> | undefined,
  ): UserAccountPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresUserAccountAdapter(pool);
    }
    if (!users) {
      throw new Error('User model is missing for MongoDB user-account port.');
    }
    return new MongoUserAccountAdapter(users);
  },
};
