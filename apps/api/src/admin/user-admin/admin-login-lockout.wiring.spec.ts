import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { AdminModule } from '../admin.module';
import {
  ADMIN_LOGIN_FAILURES_COLLECTION,
  AdminLoginLockout,
} from './admin-login-lockout';
import {
  ADMIN_LOGIN_LOCKOUT_PORT_PROVIDER,
  MongoAdminLoginLockoutAdapter,
} from './admin-login-lockout.mongo.adapter';
import { AdminLoginLockoutPort } from './admin-login-lockout.port';
import { fakeAdminLoginLockoutStore } from './testing/fake-admin-login-lockout-store';

/**
 * #6402 Part 16: the sign-in lockout's port is wired as production wires it.
 * `AdminModule` lists the port's provider beside the lockout (which
 * `UserAdminService` and `AdminInviteService` still inject as a class, see
 * `admin.module.spec.ts`); the lockout takes the port, required, and no
 * connection; and the adapter takes the connection of the default token.
 */
describe("the sign-in lockout port's wiring (#6402 Part 16)", () => {
  it('lists the lockout and its port in AdminModule', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminModule,
    ) as unknown[];
    expect(providers).toContain(AdminLoginLockout);
    expect(providers).toContain(ADMIN_LOGIN_LOCKOUT_PORT_PROVIDER);
  });

  it('gives the lockout the port, required, and no connection', () => {
    expect(Reflect.getMetadata('design:paramtypes', AdminLoginLockout)).toEqual(
      [AdminLoginLockoutPort],
    );
    expect(
      Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, AdminLoginLockout) ?? [],
    ).toEqual([]);
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, AdminLoginLockout) ?? [],
    ).toEqual([]);
  });

  it('refuses to boot a module without the port', async () => {
    const boot = Test.createTestingModule({ providers: [AdminLoginLockout] })
      .useMocker((token) => (token === AdminLoginLockoutPort ? undefined : {}))
      .compile();
    await expect(boot).rejects.toThrow(AdminLoginLockoutPort.name);
  });

  it('injects the connection of the default token into the adapter', () => {
    const declared = (
      (Reflect.getMetadata(
        SELF_DECLARED_DEPS_METADATA,
        MongoAdminLoginLockoutAdapter,
      ) ?? []) as Array<{ index: number; param: unknown }>
    ).map((entry) => [entry.index, entry.param]);
    expect(declared).toEqual([[0, getConnectionToken()]]);
  });

  it('provides the port by its MongoDB adapter, which counts streaks through the connection of that token', async () => {
    const store = fakeAdminLoginLockoutStore();
    const moduleRef = await Test.createTestingModule({
      providers: [
        AdminLoginLockout,
        ADMIN_LOGIN_LOCKOUT_PORT_PROVIDER,
        { provide: getConnectionToken(), useValue: store.connection },
      ],
    }).compile();
    expect(moduleRef.get(AdminLoginLockoutPort)).toBeInstanceOf(
      MongoAdminLoginLockoutAdapter,
    );
    await moduleRef
      .get(AdminLoginLockout)
      .reserveAttempt(
        'admin-1@example.invalid',
        '203.0.113.10',
        Date.parse('2099-11-23T05:00:00.000Z'),
      );
    expect(store.stored(ADMIN_LOGIN_FAILURES_COLLECTION)).toHaveLength(2);
    expect([...new Set(store.collectionCalls)]).toEqual([
      ADMIN_LOGIN_FAILURES_COLLECTION,
    ]);
  });

  /**
   * The lockout's folder is on the data-access layer's lint list (#6402
   * Part 14 moved `user-admin-service.ts` and listed the folder in place of
   * this file's own entry, which is gone: a folder listed with an entry inside
   * it is a finding), so a connection injected into the lockout again fails
   * `lint:ci`. Read as the stage-1 audit reads the list
   * (`audit/stage-1-modules.ts`).
   */
  it("lists the lockout's folder on the data-access layer's lint list", () => {
    const lint = readFileSync(
      path.join(__dirname, '../../../../../scripts/lint-model-injection.mjs'),
      'utf8',
    );
    const list =
      /MODULES_BEHIND_THE_LAYER\s*=\s*Object\.freeze\(\[([^\]]*)\]/.exec(
        lint,
      )?.[1] ?? '';
    const entries = [
      ...list.replace(/\/\/.*$/gm, '').matchAll(/'([^']+)'/g),
    ].map((match) => match[1]);
    expect(entries).toContain('admin/user-admin');
    expect(entries).not.toContain('admin/user-admin/admin-login-lockout.ts');
  });
});
