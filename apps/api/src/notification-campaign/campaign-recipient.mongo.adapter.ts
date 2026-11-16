import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import {
  CampaignRecipientPort,
  type CampaignRecipientClaim,
  type CampaignRecipientDispatch,
  type CampaignRecipientWrite,
} from './campaign-recipient.port';
import {
  CampaignRecipient,
  type CampaignRecipientDocument,
} from './schemas/campaign-recipient.schema';

/** MongoDB's duplicate-key code, read here as the consumer read it. */
const DUPLICATE_KEY = 11000;

/**
 * `CampaignRecipientPort` on MongoDB, the `campaign_recipients` collection. The
 * claim and the dispatch-result write are the ones
 * `CampaignOutboxConsumerService` sent itself before the move, and the index
 * setup is the one `NotificationCampaignService` sent, argument for argument.
 * None is awaited through `.exec()`: a Mongoose query is awaited as it was. The
 * clock is never read here: the claim time comes in as an argument.
 */
@Injectable()
export class MongoCampaignRecipientAdapter extends CampaignRecipientPort {
  constructor(
    @InjectModel(CampaignRecipient.name)
    private readonly model: Model<CampaignRecipientDocument>,
  ) {
    super();
  }

  async ensureIndexes(): Promise<void> {
    await this.model.createIndexes();
  }

  async claimMember(
    claim: CampaignRecipientClaim,
  ): Promise<'claimed' | 'held'> {
    try {
      await this.model.create({
        campaign_id: claim.campaignId,
        user_id: claim.userId,
        send_token: claim.sendToken,
        claimed_at: claim.claimedAt,
      });
      return 'claimed';
    } catch (error) {
      // The consumer read exactly this code, and nothing else, as "someone
      // already holds it".
      if ((error as { code?: number })?.code === DUPLICATE_KEY) return 'held';
      throw error;
    }
  }

  async recordDispatch(
    campaignId: Types.ObjectId,
    userId: Types.ObjectId,
    dispatch: CampaignRecipientDispatch,
  ): Promise<CampaignRecipientWrite> {
    const result = await this.model.updateOne(
      { campaign_id: campaignId, user_id: userId },
      {
        $set: {
          dispatch_status: dispatch.status,
          ...(dispatch.pushStatus ? { push_status: dispatch.pushStatus } : {}),
          ...(dispatch.emailErrorKind
            ? { email_error_kind: dispatch.emailErrorKind }
            : {}),
        },
      },
    );
    return result?.matchedCount === 1 ? 'applied' : 'lost';
  }
}

/** The campaign recipient port, on MongoDB, for a module's providers. */
export const CAMPAIGN_RECIPIENT_PORT_PROVIDER: Provider = {
  provide: CampaignRecipientPort,
  useClass: MongoCampaignRecipientAdapter,
};
