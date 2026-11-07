import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import {
  NotificationDelivery,
  NotificationDeliverySchema,
} from '../../notification/schemas/notification-delivery.schema';
import {
  OpsAlertDelivery,
  OpsAlertDeliverySchema,
} from '../../ops-alert/schemas/ops-alert-delivery.schema';
import { EmailModule } from '../email.module';
import { ResendWebhookController } from './resend-webhook.controller';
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
    EmailModule,
    MongooseModule.forFeature([
      { name: NotificationDelivery.name, schema: NotificationDeliverySchema },
      { name: OpsAlertDelivery.name, schema: OpsAlertDeliverySchema },
      { name: ResendWebhookEvent.name, schema: ResendWebhookEventSchema },
    ]),
  ],
  controllers: [ResendWebhookController],
  providers: [ResendWebhookService],
})
export class ResendWebhookModule {}
