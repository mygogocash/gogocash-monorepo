import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { JwtService } from '@nestjs/jwt';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { RejectionReasonService } from 'src/involve/rejection-reason.service';

import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminActivityEvent } from '../activity/schemas/admin-activity-event.schema';
import { AdminModule } from '../admin.module';
import { AdminService } from '../admin.service';
import { RejectionReasonsAdminController } from '../rejection-reasons/rejection-reasons-admin.controller';
import { AdminRoleService } from '../roles/admin-role.service';
import { AdminScopeService } from '../scope/admin-scope.service';
import { AdminInviteState } from '../schemas/admin-invite-state.schema';
import { AdminToken } from '../schemas/admin-token.schema';
import { AdminRefreshChain } from '../session/schemas/admin-refresh-chain.schema';
import {
  ADMIN_ACCOUNTS_PORT_PROVIDER,
  MongoAdminAccountsAdapter,
} from './admin-accounts.mongo.adapter';
import { AdminAccountsPort } from './admin-accounts.port';
import { PostgresAdminAccountsAdapter } from './admin-accounts.postgres.adapter';
import { AdminLoginLockout } from './admin-login-lockout';
import { UserAdmin } from './schemas/user-admin.schema';
import { fakeAdminAccountsStore } from './testing/fake-admin-accounts-store';
import { UserAdminService } from './user-admin-service';

/**
 * #6402 Part 14: the admin accounts port is wired as production wires it.
 * `AdminModule` lists the port's provider beside the service and the
 * controller; the service and the controller take the port and inject no
 * model or connection; and the adapter holds the model of its own token:
 * every admin model has its own stand-in here, so an `@InjectModel` naming
 * another one gives the adapter the wrong stand-in, which the field check
 * below reads (#6925 M1: assert the adapter's own field, not the module's).
 */
const ADMIN = '14ac00000000000000000002';

const declaredDeps = (target: object) =>
  (
    (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, target) ?? []) as Array<{
      index: number;
      param: unknown;
    }>
  )
    .map((entry) => [entry.index, entry.param])
    .sort(([a], [b]) => (a as number) - (b as number));

describe("the admin accounts port's wiring (#6402 Part 14)", () => {
  it('lists the port beside the service and the controller in AdminModule', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminModule,
    ) as unknown[];
    expect(providers).toContain(UserAdminService);
    expect(providers).toContain(ADMIN_ACCOUNTS_PORT_PROVIDER);
    expect(
      Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AdminModule),
    ).toContain(RejectionReasonsAdminController);
  });

  it('gives the service the port and the transaction port, and no model or connection', () => {
    expect(Reflect.getMetadata('design:paramtypes', UserAdminService)).toEqual([
      AdminAccountsPort,
      JwtService,
      AdminActivityService,
      TransactionPort,
      AdminScopeService,
      AdminRoleService,
      AdminLoginLockout,
    ]);
    expect(declaredDeps(UserAdminService)).toEqual([]);
  });

  it('gives the controller the port, and no model', () => {
    expect(
      Reflect.getMetadata('design:paramtypes', RejectionReasonsAdminController),
    ).toEqual([
      RejectionReasonService,
      AdminScopeService,
      AdminActivityService,
      AdminAccountsPort,
    ]);
    expect(declaredDeps(RejectionReasonsAdminController)).toEqual([]);
  });

  it('refuses to boot the service or the controller without the port', async () => {
    const mocker = (token: unknown) =>
      token === AdminAccountsPort ? undefined : {};
    await expect(
      Test.createTestingModule({ providers: [UserAdminService] })
        .useMocker(mocker)
        .compile(),
    ).rejects.toThrow(AdminAccountsPort.name);
    await expect(
      Test.createTestingModule({
        controllers: [RejectionReasonsAdminController],
      })
        .useMocker(mocker)
        .compile(),
    ).rejects.toThrow(AdminAccountsPort.name);
  });

  it('injects the admin model by its own token, and the connection (optional) for the roster lock', () => {
    // #6402 Part 19: the roster lock is a raw collection write, so the
    // adapter takes the connection too; optional, so the modules that use
    // only the account reads need none, and the lock refuses without it.
    expect(declaredDeps(MongoAdminAccountsAdapter)).toEqual([
      [0, getModelToken(UserAdmin.name)],
      [1, getConnectionToken()],
    ]);
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, MongoAdminAccountsAdapter),
    ).toEqual([1]);
  });

  /**
   * #6402 Part 19: AdminService's roster methods read and write through the
   * port, in the UserAdmin model's place (index 0), and run their changes
   * in the transaction runner, appended last. Neither is optional, so a
   * module without either provider fails to boot.
   */
  it("gives AdminService the port in the UserAdmin model's place (index 0) and the transaction runner last, neither optional", () => {
    const params = Reflect.getMetadata(
      'design:paramtypes',
      AdminService,
    ) as unknown[];
    expect(params.indexOf(AdminAccountsPort)).toBe(0);
    expect(params.indexOf(TransactionPort)).toBe(params.length - 1);
    expect(params.length).toBe(29);
    expect(params.filter((param) => param === AdminAccountsPort)).toHaveLength(
      1,
    );
    expect(params.filter((param) => param === TransactionPort)).toHaveLength(1);
    const optional = (Reflect.getMetadata(
      OPTIONAL_DEPS_METADATA,
      AdminService,
    ) ?? []) as number[];
    expect(optional).not.toContain(0);
    expect(optional).not.toContain(params.length - 1);
    expect(
      declaredDeps(AdminService).filter(
        ([, token]) => token === getModelToken(UserAdmin.name),
      ),
    ).toEqual([]);
  });

  it.each([AdminAccountsPort, TransactionPort])(
    'refuses to build AdminService in a module without %p, naming it',
    async (missing) => {
      await expect(
        Test.createTestingModule({ providers: [AdminService] })
          .useMocker((token) => (token === missing ? undefined : {}))
          .compile(),
      ).rejects.toThrow(missing.name);
    },
  );

  it('provides the port by its MongoDB adapter, which holds the admin model and reads through it', async () => {
    const store = fakeAdminAccountsStore();
    const others = [
      AdminToken,
      AdminInviteState,
      AdminRefreshChain,
      AdminActivityEvent,
    ].map((model) => ({
      provide: getModelToken(model.name),
      useValue: { standInFor: model.name },
    }));
    const moduleRef = await Test.createTestingModule({
      providers: [
        ADMIN_ACCOUNTS_PORT_PROVIDER,
        { provide: getModelToken(UserAdmin.name), useValue: store.model },
        ...others,
      ],
    }).compile();
    const adapter = moduleRef.get(AdminAccountsPort);
    expect(adapter).toBeInstanceOf(MongoAdminAccountsAdapter);
    expect((adapter as unknown as { userAdmin: unknown }).userAdmin).toBe(
      store.model,
    );
    store.insert([
      {
        _id: new Types.ObjectId(ADMIN),
        username: 'Wired Synthetic Admin',
        email: 'wired@example.invalid',
        password: 'synthetic-hash-wired',
      },
    ]);
    const service = new UserAdminService(
      adapter,
      new JwtService({}),
      {} as AdminActivityService,
    );
    await expect(service.findById(ADMIN)).resolves.toMatchObject({
      email: 'wired@example.invalid',
    });
    expect(store.calls.map((call) => call.method)).toEqual(['findById']);
  });

  /**
   * The two folders are on the data-access layer's lint list, so a model
   * injected into either again fails `lint:ci`; the file entry the lockout
   * took until this Part is gone (a folder listed with an entry inside it is
   * a finding), and the service's one session hand-over is the named
   * exception. Read as the stage-1 audit reads the list.
   */
  it("lists admin/user-admin and admin/rejection-reasons on the data-access layer's lint list", () => {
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
    expect(entries).toContain('admin/rejection-reasons');
    expect(entries).not.toContain('admin/user-admin/admin-login-lockout.ts');
    expect(lint).not.toContain(
      "file: 'admin/user-admin/user-admin-service.ts',\n    call: 'mongoSessionOf(tx)',",
    );
  });

  it('switches AdminAccountsPort on DATA_STORE and fails closed without POSTGRES_POOL', async () => {
    const originalDataStore = process.env.DATA_STORE;
    const originalPostgresUrl = process.env.POSTGRES_URL;
    try {
      expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, AdminModule)).toEqual(
        expect.arrayContaining([DataAccessModule]),
      );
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
          ADMIN_ACCOUNTS_PORT_PROVIDER,
        ],
      }).compile();
      expect(pgRef.get(AdminAccountsPort)).toBeInstanceOf(
        PostgresAdminAccountsAdapter,
      );

      await expect(
        Test.createTestingModule({
          providers: [
            { provide: POSTGRES_POOL, useValue: null },
            ADMIN_ACCOUNTS_PORT_PROVIDER,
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
});
