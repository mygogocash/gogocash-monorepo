import 'reflect-metadata';
import { MODULE_METADATA, PARAMTYPES_METADATA } from '@nestjs/common/constants';
import { JwtModule } from '@nestjs/jwt';
import { getModelToken } from '@nestjs/mongoose';

import { BrandRoute } from 'src/brand/schemas/brand-route.schema';
import { Brand } from 'src/brand/schemas/brand.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { CategoryIntegrityModule } from 'src/policy/category-integrity.module';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { PolicyMediaAssetRegistryService } from 'src/policy/policy-media-asset-registry.service';

import { AdminActivityModule } from '../activity/admin-activity.module';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminModule } from '../admin.module';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { AdminRoleModule } from '../roles/admin-role.module';
import { RolesGuard } from '../roles.guard';
import { AdminScopeModule } from '../scope/admin-scope.module';
import { AdminScopeService } from '../scope/admin-scope.service';
import { BrandGroupingController } from './brand-grouping.controller';
import { BrandGroupingModule } from './brand-grouping.module';
import { BrandGrouping } from './brand-grouping.schema';
import { BrandGroupingService } from './brand-grouping.service';
import { BrandJoinController } from './brand-join.controller';
import { BrandJoin } from './brand-join.schema';
import { BrandJoinService } from './brand-join.service';

const importsOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod) as unknown[]) ?? [];
const controllersOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, mod) as unknown[]) ?? [];
const providersOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, mod) as unknown[]) ?? [];
const exportsOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.EXPORTS, mod) as unknown[]) ?? [];

const featureModelTokens = (): unknown[] =>
  importsOf(BrandGroupingModule).flatMap((imported) =>
    (
      (imported as { providers?: Array<{ provide?: unknown }> }).providers ?? []
    ).map((provider) => provider.provide),
  );

/**
 * Boot guard: a dependency the grouping service
 * injects but the module does not provide is an UnknownDependenciesException
 * at boot, which takes the whole API down.
 */
describe('BrandGroupingModule wiring (#2875)', () => {
  it('is mounted by AdminModule', () => {
    expect(importsOf(AdminModule)).toContain(BrandGroupingModule);
  });

  it('owns every dependency its guarded controller needs', () => {
    const imports = importsOf(BrandGroupingModule);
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
        CategoryIntegrityModule,
      ]),
    );
    expect(providersOf(BrandGroupingModule)).toEqual(
      expect.arrayContaining([
        BrandGroupingService,
        AuthAdminGuard,
        RolesGuard,
      ]),
    );
    expect(
      Reflect.getMetadata(PARAMTYPES_METADATA, BrandGroupingController),
    ).toEqual([BrandGroupingService, AdminScopeService]);
  });

  it('gets the integrity, media and activity services from the modules it imports', () => {
    const params = Reflect.getMetadata(
      PARAMTYPES_METADATA,
      BrandGroupingService,
    ) as unknown[];
    expect(params).toEqual(
      expect.arrayContaining([
        CategoryIntegrityService,
        PolicyMediaAssetRegistryService,
        AdminActivityService,
      ]),
    );
    expect(exportsOf(CategoryIntegrityModule)).toEqual(
      expect.arrayContaining([
        CategoryIntegrityService,
        PolicyMediaAssetRegistryService,
      ]),
    );
    expect(exportsOf(AdminActivityModule)).toContain(AdminActivityService);
  });

  it('registers every model the service reads and writes', () => {
    for (const name of [
      Offer.name,
      Brand.name,
      BrandRoute.name,
      BrandGrouping.name,
      BrandJoin.name,
    ]) {
      expect(featureModelTokens()).toContain(getModelToken(name));
    }
  });

  it('mounts the brand join (#5486 slice C) with what its service injects', () => {
    expect(controllersOf(BrandGroupingModule)).toEqual([
      BrandGroupingController,
      BrandJoinController,
    ]);
    expect(providersOf(BrandGroupingModule)).toContain(BrandJoinService);
    expect(
      Reflect.getMetadata(PARAMTYPES_METADATA, BrandJoinService) as unknown[],
    ).toEqual(
      expect.arrayContaining([CategoryIntegrityService, AdminActivityService]),
    );
  });
});
