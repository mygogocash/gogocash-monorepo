import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { EmailModule } from 'src/email/email.module';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { NotificationController } from './notification.controller';
import { NotificationPreferenceService } from './notification-preference.service';
import { NotificationService } from './notification.service';
import {
  NotificationDelivery,
  NotificationDeliverySchema,
} from './schemas/notification-delivery.schema';
import {
  NotificationPreference,
  NotificationPreferenceSchema,
} from './schemas/notification-preference.schema';

@Module({
  imports: [
    // Reuses the single Resend transport (EmailService) — no second mailer.
    EmailModule,
    JwtModule.register({ secret: process.env.JWT_SECRET }),
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      {
        name: NotificationPreference.name,
        schema: NotificationPreferenceSchema,
      },
      { name: NotificationDelivery.name, schema: NotificationDeliverySchema },
    ]),
  ],
  controllers: [NotificationController],
  providers: [
    NotificationService,
    NotificationPreferenceService,
    FirebaseAuthGuard,
  ],
  // Exported so money paths (withdraw, cashback reconciliation) can dispatch.
  exports: [NotificationService],
})
export class NotificationModule {}
