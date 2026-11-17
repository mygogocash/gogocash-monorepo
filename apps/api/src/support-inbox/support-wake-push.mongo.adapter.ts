import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';

import {
  SupportThread,
  type SupportThreadDocument,
} from './schemas/support-thread.schema';
import {
  SupportWakePushPort,
  type SupportPushSlotClaim,
} from './support-wake-push.port';

/**
 * `SupportWakePushPort` on MongoDB, the `support_threads` collection
 * (#6468 Part 2). The claim sends the update `SupportWakePushService` sent
 * before the move, call for call, and awaits it without `.exec()`. The id
 * crosses the port as hex; the driver still sees an `ObjectId`. A store
 * failure is left to throw.
 */
@Injectable()
export class MongoSupportWakePushAdapter extends SupportWakePushPort {
  constructor(
    @InjectModel(SupportThread.name)
    private readonly threads: Model<SupportThreadDocument>,
  ) {
    super();
  }

  async claimMemberPushSlot(claim: SupportPushSlotClaim): Promise<boolean> {
    const claimed = await this.threads.updateOne(
      {
        _id: new Types.ObjectId(claim.threadId),
        $or: [
          { last_member_push_at: null },
          { last_member_push_at: { $lte: claim.notAfter } },
        ],
      },
      { $set: { last_member_push_at: claim.at } },
    );
    return claimed.matchedCount > 0;
  }
}

/** The wake push port, on MongoDB, for the support-inbox module's providers. */
export const SUPPORT_WAKE_PUSH_PORT_PROVIDER: Provider = {
  provide: SupportWakePushPort,
  useClass: MongoSupportWakePushAdapter,
};
