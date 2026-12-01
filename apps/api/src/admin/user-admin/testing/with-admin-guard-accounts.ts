import { Module, type Type } from '@nestjs/common';

import { AdminGuardAccountsModule } from '../admin-guard-accounts.module';

/**
 * #6402 Part 15: `module` beside the admin auth guard's port module, which is
 * global and which `AppModule` imports, for a recording app that boots one
 * module only (`useAdminSlice` takes exactly one). A module that lists
 * `AuthAdminGuard` in its providers builds the guard there with its port,
 * even when the spec stands the guard in on its routes: `overrideGuard`
 * replaces the route guard, not the provider.
 */
export function withAdminGuardAccounts(module: Type): Type {
  @Module({ imports: [AdminGuardAccountsModule, module] })
  class WithAdminGuardAccountsModule {}
  return WithAdminGuardAccountsModule;
}
