import { MODULE_METADATA } from '@nestjs/common/constants';

import { AdminModule } from 'src/admin/admin.module';
import { UserModule } from 'src/user/user.module';
import { UserService } from 'src/user/user.service';

const importsOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod) as unknown[]) ?? [];

const providersOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, mod) as unknown[]) ?? [];

/**
 * Boot guard. AdminModule used to re-provide UserService without registering
 * every model UserService injects. Adding QuestTaskActivity to UserService
 * then crashed Railway bootstrap with UnknownDependenciesException in
 * AdminModule — the previous SUCCESS deploy stayed online while promote failed.
 */
describe('AdminModule UserService wiring', () => {
  it('imports UserModule instead of re-providing UserService', () => {
    expect(importsOf(AdminModule)).toContain(UserModule);
    expect(providersOf(AdminModule)).not.toContain(UserService);
  });
});
