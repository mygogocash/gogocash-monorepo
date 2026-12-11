import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { User } from 'src/user/schemas/user.schema';
import { ClosedBetaInvitePort } from './closed-beta-invite.port';
import { PostgresClosedBetaInviteAdapter } from './closed-beta-invite.postgres.adapter';

/**
 * #6402 Part 8: the MongoDB side of `ClosedBetaInvitePort`, and the only part
 * of the closed-beta invite sender that injects a model. The query is the one
 * `ClosedBetaInviteService` sent before the move: `findOne` on the anchored,
 * case-insensitive, escaped email pattern, a lean read with no projection,
 * no time limit, and `.exec()`.
 *
 * The method is `async`, so a query that cannot even be built rejects, as it
 * did inside the service's own `async` method.
 */
@Injectable()
export class MongoClosedBetaInviteAdapter extends ClosedBetaInvitePort {
  constructor(@InjectModel(User.name) private readonly userModel: Model<User>) {
    super();
  }

  async findMemberIdByEmail(email: string): Promise<string | null> {
    const user = await this.userModel
      .findOne({ email: new RegExp(`^${escapeRegExp(email)}$`, 'i') })
      .lean()
      .exec();
    return user && user._id ? String(user._id) : null;
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Closed-beta invite member port, switching on DATA_STORE and failing closed without POSTGRES_POOL. */
export const CLOSED_BETA_INVITE_PORT_PROVIDER: Provider = {
  provide: ClosedBetaInvitePort,
  useFactory: (
    pool?: Pool | null,
    userModel?: Model<User>,
  ): ClosedBetaInvitePort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresClosedBetaInviteAdapter(pool);
    }
    if (!userModel) {
      throw new Error('ClosedBetaInvitePort requires User model on MongoDB.');
    }
    return new MongoClosedBetaInviteAdapter(userModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(User.name), optional: true },
  ],
};
