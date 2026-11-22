import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { isMongoDuplicateKey } from 'src/data-access/transaction.mongo.adapter';

import { User } from './schemas/user.schema';
import {
  UserAccountPort,
  type UserAccountWriteOptions,
} from './user-account.port';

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
    const doc = await this.users.findById(id);
    return this.plain(doc);
  }

  count(filter: Record<string, unknown>, limit: number): Promise<number> {
    return this.users.countDocuments(filter, { limit }).exec();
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
    return this.write(() => {
      const query = this.users.findByIdAndUpdate(
        id,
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

/** The account port, on MongoDB, for UserModule's providers. */
export const USER_ACCOUNT_PORT_PROVIDER: Provider = {
  provide: UserAccountPort,
  useClass: MongoUserAccountAdapter,
};
