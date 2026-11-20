import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { User } from 'src/user/schemas/user.schema';
import { ClosedBetaInvitePort } from './closed-beta-invite.port';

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

export const CLOSED_BETA_INVITE_PORT_PROVIDER = {
  provide: ClosedBetaInvitePort,
  useClass: MongoClosedBetaInviteAdapter,
};
