import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { User } from 'src/user/schemas/user.schema';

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

/** The Telegram login's member port, as `TelegramBotModule` provides it. */
export const TELEGRAM_MEMBER_PORT_PROVIDER: Provider = {
  provide: TelegramMemberPort,
  useClass: MongoTelegramMemberAdapter,
};
