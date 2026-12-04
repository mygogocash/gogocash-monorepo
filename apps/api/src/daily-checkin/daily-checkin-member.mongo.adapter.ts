import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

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

/** The check-in member port, on MongoDB, for a module's providers. */
export const DAILY_CHECKIN_MEMBER_PORT_PROVIDER: Provider = {
  provide: DailyCheckinMemberPort,
  useClass: MongoDailyCheckinMemberAdapter,
};
