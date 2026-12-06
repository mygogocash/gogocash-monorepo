import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';
import { User } from 'src/user/schemas/user.schema';

import {
  type AccountClosureMember,
  AccountClosurePayoutPort,
  type AccountClosureSavedMethod,
} from './account-closure-payout.port';
import { Withdraw } from './schemas/withdraw.schema';
import { WithdrawMethod } from './schemas/withdrawMethod.schema';

@Injectable()
export class MongoAccountClosurePayoutAdapter extends AccountClosurePayoutPort {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(Withdraw.name)
    private readonly withdrawModel: Model<Withdraw>,
    @InjectModel(WithdrawMethod.name)
    private readonly withdrawMethodModel: Model<WithdrawMethod>,
  ) {
    super();
  }

  async closureMember(
    userId: Types.ObjectId,
  ): Promise<AccountClosureMember | null> {
    return (await this.userModel
      .findById(userId, {
        market: 1,
        wallet_frozen: 1,
        anonymized_at: 1,
        deletion_requested_at: 1,
      })
      .lean()) as AccountClosureMember | null;
  }

  async filedClosurePayout(
    ownerId: Types.ObjectId,
    idempotencyKey: string,
  ): Promise<{ _id: unknown } | null> {
    return (await this.withdrawModel
      .findOne(
        { user_id: ownerId, idempotency_key: idempotencyKey },
        { _id: 1 },
      )
      .lean()) as { _id: unknown } | null;
  }

  async savedMethods(
    ownerId: Types.ObjectId,
  ): Promise<AccountClosureSavedMethod[]> {
    return (await this.withdrawMethodModel
      .find({ user_id: ownerId })
      .lean()) as unknown as AccountClosureSavedMethod[];
  }
}

export const ACCOUNT_CLOSURE_PAYOUT_PORT_PROVIDER: Provider = {
  provide: AccountClosurePayoutPort,
  useClass: MongoAccountClosurePayoutAdapter,
};
