import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  MODULE_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import { AdminRegion } from './admin-region.schema';
import { AdminScopeModule } from './admin-scope.module';
import {
  ADMIN_SCOPE_PORT_PROVIDER,
  MongoAdminScopeAdapter,
} from './admin-scope.mongo.adapter';
import { AdminScopePort } from './admin-scope.port';
import { AdminScopeService } from './admin-scope.service';
import { fakeAdminScopeStore } from './testing/fake-admin-scope-store';

/**
 * #6402 Part 18b: the admin scope port is wired as production wires it.
 * `AdminScopeModule` lists the port's provider beside the service and still
 * exports the service and the two models (the countries adapter reads
 * AdminRegion); the service takes only the port and injects no model; and the
 * adapter holds each model by its own token, which the compiled module below
 * reads through.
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

describe("the admin scope port's wiring (#6402 Part 18b)", () => {
  it('lists the scope port beside the service in AdminScopeModule, and keeps its exports', () => {
    expect(
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AdminScopeModule),
    ).toEqual([AdminScopeService, ADMIN_SCOPE_PORT_PROVIDER]);
    expect(
      Reflect.getMetadata(MODULE_METADATA.EXPORTS, AdminScopeModule),
    ).toEqual([AdminScopeService, MongooseModule]);
    expect(ADMIN_SCOPE_PORT_PROVIDER).toMatchObject({
      provide: AdminScopePort,
    });
    expect('useFactory' in ADMIN_SCOPE_PORT_PROVIDER).toBe(true);
  });

  it('gives the service the scope port and no model', () => {
    expect(Reflect.getMetadata('design:paramtypes', AdminScopeService)).toEqual(
      [AdminScopePort],
    );
    expect(declaredDeps(AdminScopeService)).toEqual([]);
  });

  it('injects the region model and the admin model by their own tokens', () => {
    expect(declaredDeps(MongoAdminScopeAdapter)).toEqual([
      [0, getModelToken(AdminRegion.name)],
      [1, getModelToken(UserAdmin.name)],
    ]);
  });

  it('builds the service on the MongoDB adapter, which reads the regions and the stored admin through the models it holds', async () => {
    const store = fakeAdminScopeStore();
    const moduleRef = await Test.createTestingModule({
      providers: [
        AdminScopeService,
        ADMIN_SCOPE_PORT_PROVIDER,
        {
          provide: getModelToken(AdminRegion.name),
          useValue: store.regionModel,
        },
        {
          provide: getModelToken(UserAdmin.name),
          useValue: store.userAdminModel,
        },
      ],
    }).compile();
    expect(moduleRef.get(AdminScopePort)).toBeInstanceOf(
      MongoAdminScopeAdapter,
    );
    store.insertRegions([
      {
        _id: new Types.ObjectId('18b200000000000000000001'),
        slug: 'mekong',
        label: 'Mekong',
        countryCodes: ['VN', 'LA'],
      },
    ]);
    store.insertAccounts([
      {
        _id: new Types.ObjectId('18b200000000000000000101'),
        scope: { kind: 'region', regionIds: ['mekong'] },
      },
    ]);
    const access = await moduleRef
      .get(AdminScopeService)
      .resolveFromRequest({ user: { sub: '18b200000000000000000101' } });
    expect(access.countrySet).toEqual(['VN', 'LA']);
  });

  /**
   * The folder is on the data-access layer's lint list, so a model injected
   * into it again fails `lint:ci`; it has no named exception.
   */
  it("lists admin/scope on the data-access layer's lint list, with no named exception", () => {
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
    expect(entries).toContain('admin/scope');
    expect(lint).not.toContain("file: 'admin/scope/");
  });
});
