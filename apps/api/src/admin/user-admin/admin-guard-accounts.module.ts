import { Global, Module } from '@nestjs/common';

import { DataAccessModule } from 'src/data-access/data-access.module';

import { ADMIN_GUARD_ACCOUNTS_PORT_PROVIDER } from './admin-guard-accounts.mongo.adapter';
import { AdminGuardAccountsPort } from './admin-guard-accounts.port';

/**
 * #6402 Part 15: the admin auth guard's port, provided once and GLOBAL, as the
 * Plan asks. Thirty modules list `AuthAdminGuard` in their providers (two of
 * them are founder-locked), and Nest builds the guard in each of them; before
 * this Part each took the default connection, which `MongooseModule.forRoot`
 * makes global. A global module gives every one of them the port with no
 * change to any of the thirty. `AppModule` imports it once.
 *
 * It exports only `AdminGuardAccountsPort`, whose one read is the guard's.
 */
@Global()
@Module({
  imports: [DataAccessModule],
  providers: [ADMIN_GUARD_ACCOUNTS_PORT_PROVIDER],
  exports: [AdminGuardAccountsPort],
})
export class AdminGuardAccountsModule {}
