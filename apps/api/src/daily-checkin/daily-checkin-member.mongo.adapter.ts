import { Injectable, Optional, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { User } from 'src/user/schemas/user.schema';

import { DailyCheckinMemberPort } from './daily-checkin-member.port';

/**
 * `DailyCheckinMemberPort` on MongoDB, the `users` collection (#6403 Part 8r).
 * `memberExists` sends the query `DailyCheckinService.requireExistingMember`
 * sent before the move, call for call: `findById(id, { _id: 1 })`, lean,
 * `.exec()`, no session.
 */
@Injectable()
export class MongoDailyCheckinMemberAdapter extends DailyCheckinMemberPort {
  constructor(
    @Optional()
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
  ) {
    super();
  }

  async memberExists(userId: Types.ObjectId): Promise<boolean> {
    const user = await this.userModel
      .findById(userId, { _id: 1 })
      .lean()
      .exec();
    return user != null;
  }
}

/**
 * The check-in member port provider, switching on `DATA_STORE` while keeping the
 * Postgres adapter unloaded on MongoDB boots and failing closed when
 * `POSTGRES_POOL` is missing on Postgres boots.
 */
export const DAILY_CHECKIN_MEMBER_PORT_PROVIDER: Provider = {
  provide: DailyCheckinMemberPort,
  useFactory: (
    pool: Pool | null | undefined,
    userModel: Model<User>,
  ): DailyCheckinMemberPort => {
    if (resolveDataStoreConfig(process.env).store !== 'postgres') {
      return new MongoDailyCheckinMemberAdapter(userModel);
    }
    if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
    const { PostgresDailyCheckinMemberAdapter } =
      require('./daily-checkin-member.postgres.adapter') as typeof import('./daily-checkin-member.postgres.adapter');
    return new PostgresDailyCheckinMemberAdapter(pool);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(User.name), optional: true },
  ],
};
