import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { User } from 'src/user/schemas/user.schema';
import {
  CustomerBillingAccountPort,
  type CustomerBillingAccountRow,
} from './customer-billing-account.port';

/**
 * #6404 Part 1b: the MongoDB side of `CustomerBillingAccountPort`, and the
 * only part of `CustomerBillingService` that injects a model. The read is the
 * one the service sent before the move at both of its sites:
 * `findById(userId)` then `lean()`, awaited without `.exec()`, with no
 * projection and no time limit. Mongoose casts the id, so text that is not
 * 24 hex characters rejects before any command is sent.
 *
 * The answer keeps only the two fields the service reads, the id as its text
 * and the email exactly as stored. The method is `async`, so a read that
 * cannot even be built rejects too.
 */
@Injectable()
export class MongoCustomerBillingAccountAdapter extends CustomerBillingAccountPort {
  constructor(@InjectModel(User.name) private readonly userModel: Model<User>) {
    super();
  }

  async findAccount(userId: string): Promise<CustomerBillingAccountRow | null> {
    const user = (await this.userModel.findById(userId).lean()) as unknown as
      (Record<string, unknown> & { _id?: unknown }) | null;
    if (!user) return null;
    return {
      ...(user._id === undefined || user._id === null
        ? {}
        : { _id: String(user._id) }),
      ...('email' in user
        ? { email: user.email as CustomerBillingAccountRow['email'] }
        : {}),
    };
  }
}

/** The billing account port, on MongoDB, for `CustomerBillingModule`. */
export const CUSTOMER_BILLING_ACCOUNT_PORT_PROVIDER: Provider = {
  provide: CustomerBillingAccountPort,
  useClass: MongoCustomerBillingAccountAdapter,
};
