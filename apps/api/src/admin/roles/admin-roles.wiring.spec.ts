import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { DataAccessModule } from 'src/data-access/data-access.module';
import {
  MongoTransactionAdapter,
  TRANSACTION_PORT_PROVIDER,
} from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';

import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import { AdminRoleModule } from './admin-role.module';
import { AdminRoleRecord } from './admin-role.schema';
import { AdminRoleService } from './admin-role.service';
import {
  ADMIN_ROLES_PORT_PROVIDER,
  MongoAdminRolesAdapter,
} from './admin-roles.mongo.adapter';
import { AdminRolesPort } from './admin-roles.port';
import { fakeAdminRolesStore } from './testing/fake-admin-roles-store';

/**
 * #6402 Part 18: the admin roles port is wired as production wires it.
 * `AdminRoleModule` lists the port's provider and the transaction port
 * beside the service; the service takes the two ports and injects no model
 * or connection; and the adapter holds each model by its own token, which
 * the compiled module below reads through.
 */
const declaredDeps = (target: object) =>
  (
    (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, target) ?? []) as Array<{
      index: number;
      param: unknown;
    }>
  )
    .map((entry) => [entry.index, entry.param])
    .sort(([a], [b]) => (a as number) - (b as number));

describe("the admin roles port's wiring (#6402 Part 18)", () => {
  it('lists the roles port and the transaction port beside the service in AdminRoleModule', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminRoleModule,
    ) as unknown[];
    expect(providers).toEqual([
      AdminRoleService,
      ADMIN_ROLES_PORT_PROVIDER,
      TRANSACTION_PORT_PROVIDER,
    ]);
    expect(
      Reflect.getMetadata(MODULE_METADATA.IMPORTS, AdminRoleModule),
    ).toContain(DataAccessModule);
    expect(ADMIN_ROLES_PORT_PROVIDER).toMatchObject({
      provide: AdminRolesPort,
    });
    expect('useFactory' in ADMIN_ROLES_PORT_PROVIDER).toBe(true);
  });

  it('gives the service the roles port (required) and the transaction port, and no model or connection', () => {
    expect(Reflect.getMetadata('design:paramtypes', AdminRoleService)).toEqual([
      AdminRolesPort,
      TransactionPort,
    ]);
    expect(declaredDeps(AdminRoleService)).toEqual([]);
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, AdminRoleService),
    ).toEqual([1]);
  });

  it('injects the catalog model and the admin model by their own tokens, the admin model optional', () => {
    expect(declaredDeps(MongoAdminRolesAdapter)).toEqual([
      [0, getModelToken(AdminRoleRecord.name)],
      [1, getModelToken(UserAdmin.name)],
    ]);
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, MongoAdminRolesAdapter),
    ).toEqual([1]);
  });

  it('builds the service on the MongoDB adapter, which reads the catalog and the holder counts through the models it holds', async () => {
    const store = fakeAdminRolesStore();
    const moduleRef = await Test.createTestingModule({
      providers: [
        AdminRoleService,
        ADMIN_ROLES_PORT_PROVIDER,
        {
          provide: TransactionPort,
          useValue: new MongoTransactionAdapter(store.connection as never),
        },
        {
          provide: getModelToken(AdminRoleRecord.name),
          useValue: store.roleModel,
        },
        {
          provide: getModelToken(UserAdmin.name),
          useValue: store.userAdminModel,
        },
      ],
    }).compile();
    expect(moduleRef.get(AdminRolesPort)).toBeInstanceOf(
      MongoAdminRolesAdapter,
    );
    store.insertRoles([
      {
        _id: new Types.ObjectId('18ac00000000000000000001'),
        roleId: 'ops_lead',
        label: 'Ops Lead',
        description: '',
        system: false,
        permissions: ['offers:edit'],
      },
    ]);
    store.insertAccounts([
      { _id: new Types.ObjectId('18ac00000000000000000101'), role: 'ops_lead' },
    ]);
    const roles = await moduleRef.get(AdminRoleService).list();
    expect(roles.find((role) => role.id === 'ops_lead')).toMatchObject({
      system: false,
      adminCount: 1,
    });
  });

  /**
   * The folder is on the data-access layer's lint list, so a model injected
   * into it again fails `lint:ci`; the service's one session hand-over to the
   * activity recorder is the named exception.
   */
  it("lists admin/roles on the data-access layer's lint list, with the recorder hand-over as its one exception", () => {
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
    expect(entries).toContain('admin/roles');
    expect(lint).toContain(
      "file: 'admin/roles/admin-role.service.ts',\n    call: 'mongoSessionOf(tx)',",
    );
  });
});
