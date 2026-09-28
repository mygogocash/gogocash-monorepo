import 'reflect-metadata';
import { MODULE_METADATA, PARAMTYPES_METADATA } from '@nestjs/common/constants';
import { JwtModule } from '@nestjs/jwt';
import { getModelToken } from '@nestjs/mongoose';

import { Membership } from 'src/admin/membership/schemas/membership.schema';
import { GoGoPassBillingEvent } from 'src/customer-billing/schemas/gogopass-billing-ledger.schema';
import { RevenueCatWebhookInbox } from 'src/customer-billing/schemas/revenuecat-webhook-inbox.schema';
import { User } from 'src/user/schemas/user.schema';
import { GoGoPassBenefitRedemption } from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';

import { AdminActivityModule } from '../activity/admin-activity.module';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminModule } from '../admin.module';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { AdminRoleModule } from '../roles/admin-role.module';
import { RolesGuard } from '../roles.guard';
import { AdminScopeModule } from '../scope/admin-scope.module';
import { AdminScopeService } from '../scope/admin-scope.service';
import { AdminGoGoPassController } from './admin-gogopass.controller';
import { AdminGoGoPassModule } from './admin-gogopass.module';
import { AdminGoGoPassService } from './admin-gogopass.service';

const importsOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod) as unknown[]) ?? [];
const providersOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, mod) as unknown[]) ?? [];

const featureModelTokens = (): unknown[] =>
  importsOf(AdminGoGoPassModule).flatMap((imported) =>
    (
      (imported as { providers?: Array<{ provide?: unknown }> }).providers ?? []
    ).map((provider) => provider.provide),
  );

/**
 * Boot guard. A model the console service injects but the module does not
 * register is an UnknownDependenciesException at Railway boot, which takes the
 * whole API down rather than just this page.
 */
describe('AdminGoGoPassModule wiring', () => {
  it('is mounted by AdminModule', () => {
    expect(importsOf(AdminModule)).toContain(AdminGoGoPassModule);
  });

  it('owns every dependency its guarded controller needs', () => {
    const imports = importsOf(AdminGoGoPassModule);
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
      ]),
    );
    expect(providersOf(AdminGoGoPassModule)).toEqual(
      expect.arrayContaining([
        AdminGoGoPassService,
        AuthAdminGuard,
        RolesGuard,
      ]),
    );
    expect(
      Reflect.getMetadata(PARAMTYPES_METADATA, AdminGoGoPassController),
    ).toEqual([AdminGoGoPassService, AdminActivityService, AdminScopeService]);
  });

  it('registers every model the console service reads', () => {
    for (const name of [
      Membership.name,
      User.name,
      GoGoPassBillingEvent.name,
      RevenueCatWebhookInbox.name,
      GoGoPassBenefitRedemption.name,
    ]) {
      expect(featureModelTokens()).toContain(getModelToken(name));
    }
  });
});
