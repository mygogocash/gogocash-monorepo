import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';

import { MongoCampaignInboxCursorAdapter } from './campaign-inbox-cursor.mongo.adapter';
import { CampaignInboxCursorPort } from './campaign-inbox-cursor.port';
import { PostgresCampaignInboxCursorAdapter } from './campaign-inbox-cursor.postgres.adapter';
import { MongoCampaignInboxItemAdapter } from './campaign-inbox-item.mongo.adapter';
import { CampaignInboxItemPort } from './campaign-inbox-item.port';
import { PostgresCampaignInboxItemAdapter } from './campaign-inbox-item.postgres.adapter';
import { CampaignInboxMemberDataService } from './campaign-inbox-member-data.service';
import { MongoNotificationCampaignAdapter } from './notification-campaign.mongo.adapter';
import { NotificationCampaignPort } from './notification-campaign.port';
import { PostgresNotificationCampaignAdapter } from './notification-campaign.postgres.adapter';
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
    DataAccessModule,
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
    ...createStorePortProvider(
      CampaignInboxItemPort,
      MongoCampaignInboxItemAdapter,
      (pool) => new PostgresCampaignInboxItemAdapter(pool),
    ),
    ...createStorePortProvider(
      CampaignInboxCursorPort,
      MongoCampaignInboxCursorAdapter,
      (pool) => new PostgresCampaignInboxCursorAdapter(pool),
    ),
    ...createStorePortProvider(
      NotificationCampaignPort,
      MongoNotificationCampaignAdapter,
      (pool) => new PostgresNotificationCampaignAdapter(pool),
    ),
    CampaignInboxMemberDataService,
  ],
  exports: [CampaignInboxMemberDataService],
})
export class CampaignInboxDataModule {}
