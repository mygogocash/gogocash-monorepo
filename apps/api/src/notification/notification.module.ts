import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { EmailModule } from 'src/email/email.module';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { NotificationActivityService } from './notification-activity.service';
import { NOTIFICATION_DELIVERY_PORT_PROVIDER } from './notification-delivery.mongo.adapter';
import { NOTIFICATION_MEMBER_READ_PORT_PROVIDER } from './notification-member-read.mongo.adapter';
import { NotificationController } from './notification.controller';
import { NOTIFICATION_PREFERENCE_PORT_PROVIDER } from './notification-preference.mongo.adapter';
import { NotificationPreferenceService } from './notification-preference.service';
import { NotificationSkipCounterModule } from './notification-skip-counter.module';
import { NotificationService } from './notification.service';
import { ExpoPushAdapter } from './expo-push.adapter';
import { EXPO_RECEIPT_PORT_PROVIDER } from './expo-receipt.mongo.adapter';
import { ExpoReceiptReconcilerService } from './expo-receipt-reconciler.service';
import { LineNotifyTransport } from './line-notify.transport';
import { PUSH_DEVICE_PORT_PROVIDER } from './push-device.mongo.adapter';
import { PushDeviceService } from './push-device.service';
import { PushDispatcherService } from './push-dispatcher.service';
import { PushOutboxConsumerService } from './push-outbox-consumer.service';
import { PUSH_OUTBOX_PORT_PROVIDER } from './push-outbox.mongo.adapter';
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
    DataAccessModule,
    // Reuses the single Resend transport (EmailService) — no second mailer.
    EmailModule,
    // #5813: counts the sends this module's service skips. `@Optional()` in
    // the service, so this import is load-bearing and its spec asserts it.
    NotificationSkipCounterModule,
    JwtModule.register({ secret: process.env.JWT_SECRET }),
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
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
    // #6400 Part 24a: the module's member reads (the `users` collection) go
    // through its own port, by the rule for records another module owns.
    NOTIFICATION_MEMBER_READ_PORT_PROVIDER,
    NotificationService,
    // #6400 Part 2: the preference service reaches its collection and the
    // member's devices through these ports.
    NOTIFICATION_PREFERENCE_PORT_PROVIDER,
    PUSH_DEVICE_PORT_PROVIDER,
    NotificationPreferenceService,
    // Read side of the same ledger NotificationService writes, through its
    // port (#6400 Part 4). Not exported: only this module's controller serves
    // the member's Activity list.
    NOTIFICATION_DELIVERY_PORT_PROVIDER,
    NotificationActivityService,
    PushDeviceService,
    ExpoPushAdapter,
    // #6400 Part 12: the reconciler claims and settles its tickets through this port.
    EXPO_RECEIPT_PORT_PROVIDER,
    ExpoReceiptReconcilerService,
    WebPushAdapter,
    PushDispatcherService,
    // Drains `push_outbox` on an @Interval. Gated by CRON_ENABLED (which stack
    // owns it) AND by PUSH_ENABLED (whether push happens at all).
    // #6400 Part 10: the consumer claims and settles its rows through this port.
    PUSH_OUTBOX_PORT_PROVIDER,
    PushOutboxConsumerService,
    // LINE Push for transactional events, behind LINE_NOTIFY_ENABLED. Not
    // exported on purpose: only NotificationService may send over LINE, so no
    // campaign or other module can reach it.
    LineNotifyTransport,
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
