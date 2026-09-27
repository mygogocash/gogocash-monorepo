import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { CampaignInboxMemberDataService } from './campaign-inbox-member-data.service';
import {
  CampaignInboxCursor,
  CampaignInboxCursorSchema,
} from './schemas/campaign-inbox-cursor.schema';
import {
  CampaignInboxItem,
  CampaignInboxItemSchema,
} from './schemas/campaign-inbox-item.schema';
import {
  NotificationCampaignDoc,
  NotificationCampaignSchema,
} from './schemas/notification-campaign.schema';

/**
 * PDPA access to the member's "GoGoCash updates" rows (export + erasure),
 * without the campaign fan-out graph. UserModule and PdpaModule import it;
 * it imports nothing but its own schemas, so it adds no cycle.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: CampaignInboxItem.name, schema: CampaignInboxItemSchema },
      { name: CampaignInboxCursor.name, schema: CampaignInboxCursorSchema },
      {
        name: NotificationCampaignDoc.name,
        schema: NotificationCampaignSchema,
      },
    ]),
  ],
  providers: [CampaignInboxMemberDataService],
  exports: [CampaignInboxMemberDataService],
})
export class CampaignInboxDataModule {}
