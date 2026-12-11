import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { User } from 'src/user/schemas/user.schema';

import { PostgresTelegramMemberAdapter } from './telegram-member.postgres.adapter';

import {
  TelegramMemberPort,
  type TelegramLoginLookup,
  type TelegramLoginMember,
} from './telegram-member.port';

/**
 * #6399 Part 10: the Telegram login's `User` read on MongoDB, moved as it was
 * (`telegram-bot.service.ts:438` on main): `findOne` with the service's
 * filter, no projection, hydrated, so the schema's casts still apply. It
 * answers `toObject()`. A row that is plain already stays, as the unit
 * specs' model stand-ins answer (as in #6399 Part 5). There is no `catch`.
 */
@Injectable()
export class MongoTelegramMemberAdapter extends TelegramMemberPort {
  constructor(@InjectModel(User.name) private readonly userModel: Model<User>) {
    super();
  }

  async findMemberForLogin(
    lookup: TelegramLoginLookup,
  ): Promise<TelegramLoginMember | null> {
    const user = await this.userModel.findOne(lookup);
    if (!user) return null;
    return typeof (user as { toObject?: unknown }).toObject === 'function'
      ? (user.toObject() as TelegramLoginMember)
      : (user as unknown as TelegramLoginMember);
  }
}

/** The Telegram login's member port, switching on DATA_STORE and failing closed without POSTGRES_POOL. */
export const TELEGRAM_MEMBER_PORT_PROVIDER: Provider = {
  provide: TelegramMemberPort,
  useFactory: (
    pool?: Pool | null,
    userModel?: Model<User>,
  ): TelegramMemberPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresTelegramMemberAdapter(pool);
    }
    if (!userModel) {
      throw new Error('TelegramMemberPort requires User model on MongoDB.');
    }
    return new MongoTelegramMemberAdapter(userModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(User.name), optional: true },
  ],
};
