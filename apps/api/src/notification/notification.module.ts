import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RevenueCatConfigurationModule } from 'src/customer-billing/revenuecat-configuration.module';
import { EmailModule } from 'src/email/email.module';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { GoGoPassTrialReminderService } from './gogopass-trial-reminder.service';
import { NotificationActivityService } from './notification-activity.service';
import { NotificationController } from './notification.controller';
import { NotificationPreferenceService } from './notification-preference.service';
import { NotificationService } from './notification.service';
import { ExpoPushAdapter } from './expo-push.adapter';
import { ExpoReceiptReconcilerService } from './expo-receipt-reconciler.service';
import { PushDeviceService } from './push-device.service';
import { PushDispatcherService } from './push-dispatcher.service';
import { PushOutboxConsumerService } from './push-outbox-consumer.service';
import { WebPushAdapter } from './web-push.adapter';
import { PushOutbox, PushOutboxSchema } from './schemas/push-outbox.schema';
import {
  ExpoPushReceipt,
  ExpoPushReceiptSchema,
} from './schemas/expo-push-receipt.schema';
import {
  NotificationDelivery,
  NotificationDeliverySchema,
} from './schemas/notification-delivery.schema';
import { PushDevice, PushDeviceSchema } from './schemas/push-device.schema';
import {
  NotificationPreference,
  NotificationPreferenceSchema,
} from './schemas/notification-preference.schema';

@Module({
  imports: [
    // Reuses the single Resend transport (EmailService) — no second mailer.
    EmailModule,
    JwtModule.register({ secret: process.env.JWT_SECRET }),
    // REVENUECAT_OPTIONS only: the GoGoPass trial reminder needs the honoured
    // entitlement, products and environment. No billing service is pulled in.
    RevenueCatConfigurationModule,
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      // Read-only here (trial reminder). Membership has autoIndex off; its
      // indexes stay owned by the controlled GoGoPass index migration.
      { name: Membership.name, schema: MembershipSchema },
      {
        name: NotificationPreference.name,
        schema: NotificationPreferenceSchema,
      },
      { name: NotificationDelivery.name, schema: NotificationDeliverySchema },
      { name: PushDevice.name, schema: PushDeviceSchema },
      { name: PushOutbox.name, schema: PushOutboxSchema },
      { name: ExpoPushReceipt.name, schema: ExpoPushReceiptSchema },
    ]),
  ],
  controllers: [NotificationController],
  providers: [
    NotificationService,
    NotificationPreferenceService,
    // Read side of the same ledger NotificationService writes. Not exported:
    // only this module's controller serves the member's Activity list.
    NotificationActivityService,
    PushDeviceService,
    ExpoPushAdapter,
    ExpoReceiptReconcilerService,
    WebPushAdapter,
    PushDispatcherService,
    // Drains `push_outbox` on an @Interval. Gated by CRON_ENABLED (which stack
    // owns it) AND by PUSH_ENABLED (whether push happens at all).
    PushOutboxConsumerService,
    // Hourly GoGoPass trial reminder. Gated by CRON_ENABLED (which stack owns
    // it) AND by GOGOPASS_TRIAL_REMINDER_ENABLED (default OFF).
    GoGoPassTrialReminderService,
    FirebaseAuthGuard,
  ],
  // Exported so money paths (withdraw, cashback reconciliation) can dispatch.
  // `PushDeviceService` joins it so the dispatcher can read a member's devices
  // without a second model registration; `PushDispatcherService` is exported for
  // the campaign fan-out, which sends to one member at a time from its own
  // leased outbox job. `NotificationPreferenceService` is exported for the
  // support-chat wake push, which must honour the member's push opt-in.
  exports: [
    NotificationService,
    NotificationPreferenceService,
    PushDeviceService,
    PushDispatcherService,
  ],
})
export class NotificationModule {}
