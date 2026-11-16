import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { CAMPAIGN_INBOX_CURSOR_PORT_PROVIDER } from './campaign-inbox-cursor.mongo.adapter';
import { CAMPAIGN_INBOX_ITEM_PORT_PROVIDER } from './campaign-inbox-item.mongo.adapter';
import { CampaignInboxMemberDataService } from './campaign-inbox-member-data.service';
import { NOTIFICATION_CAMPAIGN_PORT_PROVIDER } from './notification-campaign.mongo.adapter';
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
  providers: [
    CAMPAIGN_INBOX_ITEM_PORT_PROVIDER,
    CAMPAIGN_INBOX_CURSOR_PORT_PROVIDER,
    NOTIFICATION_CAMPAIGN_PORT_PROVIDER,
    CampaignInboxMemberDataService,
  ],
  exports: [CampaignInboxMemberDataService],
})
export class CampaignInboxDataModule {}
