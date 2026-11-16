import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';

import {
  UserReadPort,
  type UserEmailVerifiedRow,
  type UserMarketRow,
} from './user-read.port';
import { User, type UserDocument } from './schemas/user.schema';

/**
 * The same 2 seconds ProductAccessGate puts on its switch read. The member
 * read used this bound before the move (`GATE_READ_MAX_TIME_MS`).
 */
const USER_MARKET_READ_MAX_TIME_MS = 2_000;

/**
 * `UserReadPort` on MongoDB, the `users` collection (#6399 Part 0). Each
 * method sends the command the caller sent before the move:
 * - `existsById`: `exists({ _id: ObjectId })`, which is a find of `_id`
 *   only, limit 1.
 * - `findMarketById`: `findById(id).select({ market: 1 }).maxTimeMS(2000).lean()`.
 * - `findEmailVerifiedById`: `findById(id).select({ email_verified: 1 }).lean()`.
 *
 * The lean rows are returned as the driver sent them. A projection is not
 * widened, and `_id` stays because `{ field: 1 }` keeps it.
 */
@Injectable()
export class MongoUserReadAdapter extends UserReadPort {
  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
  ) {
    super();
  }

  async existsById(id: string): Promise<boolean> {
    const found = await this.userModel.exists({
      _id: new Types.ObjectId(id),
    });
    return found != null;
  }

  async findMarketById(id: string): Promise<UserMarketRow | null> {
    const row = await this.userModel
      .findById(id)
      .select({ market: 1 })
      .maxTimeMS(USER_MARKET_READ_MAX_TIME_MS)
      .lean();
    return row as UserMarketRow | null;
  }

  async findEmailVerifiedById(
    id: string,
  ): Promise<UserEmailVerifiedRow | null> {
    const row = await this.userModel
      .findById(id)
      .select({ email_verified: 1 })
      .lean();
    return row as UserEmailVerifiedRow | null;
  }
}

/** The User read port, on MongoDB, for a module's providers. */
export const USER_READ_PORT_PROVIDER: Provider = {
  provide: UserReadPort,
  useClass: MongoUserReadAdapter,
};
