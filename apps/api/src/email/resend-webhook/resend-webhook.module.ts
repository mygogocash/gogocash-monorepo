import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { DataAccessModule } from 'src/data-access/data-access.module';

import {
  NotificationDelivery,
  NotificationDeliverySchema,
} from '../../notification/schemas/notification-delivery.schema';
import {
  OpsAlertDelivery,
  OpsAlertDeliverySchema,
} from '../../ops-alert/schemas/ops-alert-delivery.schema';
import { RateLimitGuard } from '../../auth/rate-limit.guard';
import { User, UserSchema } from '../../user/schemas/user.schema';
import { EmailModule } from '../email.module';
import { ResendWebhookController } from './resend-webhook.controller';
import { RESEND_WEBHOOK_PORT_PROVIDER } from './resend-webhook.mongo.adapter';
import { ResendWebhookService } from './resend-webhook.service';
import {
  ResendWebhookEvent,
  ResendWebhookEventSchema,
} from './schemas/resend-webhook-event.schema';

/**
 * `POST /webhooks/resend` (#5724 slice 3.1), behind RESEND_WEBHOOK_ENABLED
 * (default off). Its own module so the email sender stays free of the ledger
 * models; it reuses EmailModule's Resend client for `webhooks.verify`.
 */
@Module({
  imports: [
    DataAccessModule,
    EmailModule,
    MongooseModule.forFeature([
      { name: NotificationDelivery.name, schema: NotificationDeliverySchema },
      { name: OpsAlertDelivery.name, schema: OpsAlertDeliverySchema },
      { name: ResendWebhookEvent.name, schema: ResendWebhookEventSchema },
      // #5724 slice 3.2: a hard bounce or complaint marks the member's
      // address, through the adapter since #6400 Part 25b.
      { name: User.name, schema: UserSchema },
    ]),
  ],
  controllers: [ResendWebhookController],
  providers: [
    ResendWebhookService,
    RESEND_WEBHOOK_PORT_PROVIDER,
    RateLimitGuard,
  ],
})
export class ResendWebhookModule {}
