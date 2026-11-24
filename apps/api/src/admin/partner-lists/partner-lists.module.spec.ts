import 'reflect-metadata';
import { MODULE_METADATA, PARAMTYPES_METADATA } from '@nestjs/common/constants';
import { JwtModule } from '@nestjs/jwt';
import { getModelToken } from '@nestjs/mongoose';

import { PartnerFeedBaseline } from 'src/affiliate/schemas/partner-feed-baseline.schema';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';

import { AdminActivityModule } from '../activity/admin-activity.module';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminModule } from '../admin.module';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { AdminRoleModule } from '../roles/admin-role.module';
import { RolesGuard } from '../roles.guard';
import { AdminScopeModule } from '../scope/admin-scope.module';
import { AdminScopeService } from '../scope/admin-scope.service';
import { PartnerListsController } from './partner-lists.controller';
import { PARTNER_LISTS_PORT_PROVIDER } from './partner-lists.mongo.adapter';
import { PartnerListsModule } from './partner-lists.module';
import { PartnerListsService } from './partner-lists.service';

const importsOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod) as unknown[]) ?? [];
const providersOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, mod) as unknown[]) ?? [];

// Mongoose model tokens are `<Name>Model` (getModelToken); the other
// providers a dynamic import brings (JWT options) are not models.
const featureModelTokens = (): unknown[] =>
  importsOf(PartnerListsModule)
    .flatMap((imported) =>
      (
        (imported as { providers?: Array<{ provide?: unknown }> }).providers ??
        []
      ).map((provider) => provider.provide),
    )
    .filter((token) => typeof token === 'string' && token.endsWith('Model'));

/**
 * Boot guard: a dependency the service injects but the module does not
 * provide is an UnknownDependenciesException at boot, which takes the whole
 * API down.
 */
describe('PartnerListsModule wiring (#3112 accept this list)', () => {
  it('is mounted by AdminModule', () => {
    expect(importsOf(AdminModule)).toContain(PartnerListsModule);
  });

  it('owns every dependency its guarded controller needs', () => {
    const imports = importsOf(PartnerListsModule);
    expect(
      imports.some(
        (entry) => (entry as { module?: unknown })?.module === JwtModule,
      ),
    ).toBe(true);
    expect(imports).toEqual(
      expect.arrayContaining([
        AdminActivityModule,
        AdminRoleModule,
        AdminScopeModule,
        // #6402 Part 31: the pool the transaction port's store choice reads.
        DataAccessModule,
      ]),
    );
    expect(providersOf(PartnerListsModule)).toEqual(
      expect.arrayContaining([
        PartnerListsService,
        AuthAdminGuard,
        RolesGuard,
        // #6402 Part 31: the baselines' port and the accept's transaction.
        PARTNER_LISTS_PORT_PROVIDER,
        TRANSACTION_PORT_PROVIDER,
      ]),
    );
    expect(
      Reflect.getMetadata(PARAMTYPES_METADATA, PartnerListsController),
    ).toEqual([PartnerListsService, AdminScopeService]);
    expect(
      (
        Reflect.getMetadata(PARAMTYPES_METADATA, PartnerListsService) as
          unknown[] | undefined
      )?.[1],
    ).toBe(AdminActivityService);
  });

  it('registers only the partner baseline model, so it cannot hide or show a programme', () => {
    expect(featureModelTokens()).toEqual([
      getModelToken(PartnerFeedBaseline.name),
    ]);
  });
});
