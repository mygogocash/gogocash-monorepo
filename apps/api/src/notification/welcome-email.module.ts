import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { User, UserSchema } from 'src/user/schemas/user.schema';
import { NotificationModule } from './notification.module';
import { WelcomeEmailService } from './welcome-email.service';

/**
 * The welcome email (#5726 slice 5.6), in a module of its own and GLOBAL, for
 * the same reason `AnalyticsModule` is: it is a fire-and-forget side effect that
 * two controllers start (the email link in auth, the language sync in user), and
 * both take it as an `@Optional()` argument.
 *
 * It is not in `NotificationModule` because `UserModule` deliberately does not
 * import that module (the erasure code registers the ledger models itself, and
 * several module specs compile `UserModule` without the notification
 * collections). Importing it there would put every one of those specs on the
 * hook for the push and LINE models. A global module gives `UserController` the
 * service in the running API, and a spec that does not include this module
 * gets `undefined` and no welcome, which is what its tests want.
 *
 * It only exports `WelcomeEmailService`, which sends through `NotificationService`
 * (so it shares the ledger and every gate) and does nothing unless
 * `WELCOME_EMAIL_ENABLED` is `1`. `welcome-email.module.spec.ts` pins that a
 * module that does not import this one still receives it.
 */
@Global()
@Module({
  imports: [
    NotificationModule,
    MongooseModule.forFeature([{ name: User.name, schema: UserSchema }]),
  ],
  providers: [WelcomeEmailService],
  exports: [WelcomeEmailService],
})
export class WelcomeEmailModule {}
