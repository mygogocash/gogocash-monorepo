import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { DataAccessModule } from 'src/data-access/data-access.module';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MEMBER_GUARD_ACCOUNTS_PORT_PROVIDER } from './member-guard-accounts.mongo.adapter';
import { MemberGuardAccountsPort } from './member-guard-accounts.port';

/**
 * #6399 Part 10: the member guard's port, provided once and GLOBAL. Eighteen
 * modules list `FirebaseAuthGuard` in their providers, and Nest builds the
 * guard in the module of every controller that uses it; before this Part each
 * of them supplied the `User` model. A global module gives all of them the
 * port with no change to any of them, as the admin guard's global accounts
 * module does for the admin guard (#6402 Part 15). `AppModule` imports it
 * once. It exports only the port; the `User` model it registers stays inside
 * the adapter.
 */
@Global()
@Module({
  imports: [
    DataAccessModule,
    MongooseModule.forFeature([{ name: User.name, schema: UserSchema }]),
  ],
  providers: [MEMBER_GUARD_ACCOUNTS_PORT_PROVIDER],
  exports: [MemberGuardAccountsPort],
})
export class MemberGuardAccountsModule {}
