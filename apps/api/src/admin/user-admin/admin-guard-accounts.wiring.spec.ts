import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { Global, Module } from '@nestjs/common';
import {
  GLOBAL_MODULE_METADATA,
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { AppModule } from 'src/app.module';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import {
  ADMIN_GUARD_ACCOUNTS_PORT_PROVIDER,
  MongoAdminGuardAccountsAdapter,
} from './admin-guard-accounts.mongo.adapter';
import { AdminGuardAccountsModule } from './admin-guard-accounts.module';
import { AdminGuardAccountsPort } from './admin-guard-accounts.port';
import { PostgresAdminGuardAccountsAdapter } from './admin-guard-accounts.postgres.adapter';
import { USER_ADMIN_COLLECTION } from './schemas/user-admin.schema';
import { fakeAdminGuardAccountsStore } from './testing/fake-admin-guard-accounts-store';

/**
 * #6402 Part 15: the admin auth guard's port is wired as production wires it.
 * The guard takes the port, required, and no connection; the adapter takes
 * the default connection; and a global module provides the port once, so a
 * module that lists the guard and imports nothing new still gets it.
 * `AppModule` imports that module, and no other module provides the port.
 */
const SRC = path.join(__dirname, '../..');
const importsOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod) as unknown[]) ?? [];
const declaredDeps = (target: object) =>
  (
    (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, target) ?? []) as Array<{
      index: number;
      param: unknown;
    }>
  ).map((entry) => [entry.index, entry.param]);

/** A module that lists the guard in its providers, as 29 production modules do. */
@Module({
  imports: [JwtModule.register({})],
  providers: [AuthAdminGuard],
})
class ListsTheGuardModule {}

/** The default connection, global, as `MongooseModule.forRoot` makes it. */
function globalConnection(connection: unknown) {
  @Global()
  @Module({
    providers: [{ provide: getConnectionToken(), useValue: connection }],
    exports: [getConnectionToken()],
  })
  class GlobalConnectionModule {}
  return GlobalConnectionModule;
}

describe("the admin auth guard's port wiring (#6402 Part 15)", () => {
  it('gives the guard the port, required, and no connection', () => {
    expect(Reflect.getMetadata('design:paramtypes', AuthAdminGuard)).toEqual([
      JwtService,
      Reflector,
      AdminGuardAccountsPort,
    ]);
    expect(declaredDeps(AuthAdminGuard)).toEqual([]);
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, AuthAdminGuard) ?? [],
    ).toEqual([]);
  });

  it('refuses to build the guard without the port', async () => {
    const boot = Test.createTestingModule({ providers: [AuthAdminGuard] })
      .useMocker((token) => (token === AdminGuardAccountsPort ? undefined : {}))
      .compile();
    await expect(boot).rejects.toThrow(AdminGuardAccountsPort.name);
  });

  it('injects the connection of the default token into the adapter', () => {
    expect(declaredDeps(MongoAdminGuardAccountsAdapter)).toEqual([
      [0, getConnectionToken()],
    ]);
  });

  it('provides the port from a global module that only exports it, and AppModule imports that module', () => {
    expect(
      Reflect.getMetadata(GLOBAL_MODULE_METADATA, AdminGuardAccountsModule),
    ).toBe(true);
    expect(
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AdminGuardAccountsModule),
    ).toEqual([ADMIN_GUARD_ACCOUNTS_PORT_PROVIDER]);
    expect(
      Reflect.getMetadata(MODULE_METADATA.EXPORTS, AdminGuardAccountsModule),
    ).toEqual([AdminGuardAccountsPort]);
    expect(importsOf(AdminGuardAccountsModule)).toEqual([DataAccessModule]);
    expect(importsOf(AppModule)).toContain(AdminGuardAccountsModule);
  });

  it('switches AdminGuardAccountsPort on DATA_STORE and fails closed without POSTGRES_POOL', async () => {
    const originalDataStore = process.env.DATA_STORE;
    const originalPostgresUrl = process.env.POSTGRES_URL;
    try {
      const fakePool = {
        query: jest.fn(),
        connect: jest.fn(),
        end: jest.fn(),
      } as unknown as Pool;
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://user:pass@localhost:5432/gogocash_test?sslmode=require';

      const pgRef = await Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: fakePool },
          ADMIN_GUARD_ACCOUNTS_PORT_PROVIDER,
        ],
      }).compile();
      expect(pgRef.get(AdminGuardAccountsPort)).toBeInstanceOf(
        PostgresAdminGuardAccountsAdapter,
      );

      await expect(
        Test.createTestingModule({
          providers: [
            { provide: POSTGRES_POOL, useValue: null },
            ADMIN_GUARD_ACCOUNTS_PORT_PROVIDER,
          ],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (originalDataStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = originalDataStore;
      if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = originalPostgresUrl;
    }
  });

  it('provides the port once: no other module lists its provider or imports its module', () => {
    const modules = (readdirSync(SRC, { recursive: true }) as string[])
      .filter((file) => file.endsWith('.module.ts'))
      .map((file) => file.split(path.sep).join('/'));
    const naming = (text: string) =>
      modules
        .filter((file) =>
          readFileSync(path.join(SRC, file), 'utf8').includes(text),
        )
        .sort();
    expect(naming('ADMIN_GUARD_ACCOUNTS_PORT_PROVIDER')).toEqual([
      'admin/user-admin/admin-guard-accounts.module.ts',
    ]);
    expect(naming('AdminGuardAccountsModule')).toEqual([
      'admin/user-admin/admin-guard-accounts.module.ts',
      'app.module.ts',
    ]);
  });

  it('gives a module that lists the guard, and imports nothing new, the global adapter, which reads useradmins on every call', async () => {
    const store = fakeAdminGuardAccountsStore();
    const hex = '15ac00000000000000000002';
    store.insert(USER_ADMIN_COLLECTION, [
      {
        _id: new Types.ObjectId(hex),
        email: 'wired@example.invalid',
        role: 'viewer',
      },
    ]);
    const moduleRef = await Test.createTestingModule({
      imports: [
        globalConnection(store.connection),
        AdminGuardAccountsModule,
        ListsTheGuardModule,
      ],
    }).compile();
    const guard = moduleRef.get(AuthAdminGuard, { strict: false });
    const port = (guard as unknown as { accounts: unknown }).accounts;
    expect(port).toBeInstanceOf(MongoAdminGuardAccountsAdapter);
    expect(port).toBe(moduleRef.get(AdminGuardAccountsPort, { strict: false }));

    const adapter = port as AdminGuardAccountsPort;
    await expect(adapter.findAdminForRequest(hex)).resolves.toEqual({
      _id: new Types.ObjectId(hex),
      email: 'wired@example.invalid',
      role: 'viewer',
    });
    await adapter.findAdminForRequest(hex);
    expect(store.collectionCalls).toEqual([
      USER_ADMIN_COLLECTION,
      USER_ADMIN_COLLECTION,
    ]);
  });

  /**
   * The guard's file is on the data-access layer's lint list, so a connection
   * or a model injected into the guard again fails `lint:ci`. Read as the
   * stage-1 audit reads the list.
   */
  it("lists the guard's file on the data-access layer's lint list, and the file reaches no store itself", () => {
    const lint = readFileSync(
      path.join(SRC, '../../../scripts/lint-model-injection.mjs'),
      'utf8',
    );
    const list =
      /MODULES_BEHIND_THE_LAYER\s*=\s*Object\.freeze\(\[([^\]]*)\]/.exec(
        lint,
      )?.[1] ?? '';
    const entries = [
      ...list.replace(/\/\/.*$/gm, '').matchAll(/'([^']+)'/g),
    ].map((match) => match[1]);
    expect(entries).toContain('admin/jwt-auth-admin.guard.ts');
    const guard = readFileSync(
      path.join(SRC, 'admin/jwt-auth-admin.guard.ts'),
      'utf8',
    );
    expect(guard).not.toMatch(
      /InjectConnection|InjectModel|getConnectionToken|getModelToken|\.collection\(/,
    );
  });
});
