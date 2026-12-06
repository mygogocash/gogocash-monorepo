import { Global, Module, type Type } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import {
  Test,
  type TestingModule,
  type TestingModuleBuilder,
} from '@nestjs/testing';

import { AdminActivityEvent } from 'src/admin/activity/schemas/admin-activity-event.schema';
import { AdminRoleRecord } from 'src/admin/roles/admin-role.schema';
import { AdminRegion } from 'src/admin/scope/admin-region.schema';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { UserAdmin } from 'src/admin/user-admin/schemas/user-admin.schema';
import { RewardedAdPermit } from 'src/ads/schemas/rewarded-ad-permit.schema';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';
import { AuthProviderAvailabilityModule } from 'src/auth-provider-availability/auth-provider-availability.module';
import { AuthProviderAvailabilityEntry } from 'src/auth-provider-availability/schemas/auth-provider-availability.schema';
import { Brand } from 'src/brand/schemas/brand.schema';
import { CountryEntry } from 'src/countries/schemas/country.schema';
import { DailyCheckinModule } from 'src/daily-checkin/daily-checkin.module';
import { LegalDocumentService } from 'src/legal-documents/legal-document.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { DailyCheckinFence } from 'src/daily-checkin/schemas/daily-checkin-fence.schema';
import { DailyCheckin } from 'src/daily-checkin/schemas/daily-checkin.schema';
import { FloatingWidgetModule } from 'src/floating-widget/floating-widget.module';
import { FloatingWidgetSet } from 'src/floating-widget/schemas/floating-widget-set.schema';
import { MediaOriginalArchive } from 'src/media/schemas/media-original-archive.schema';
import { Category } from 'src/offer/schemas/category.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Point } from 'src/point/schemas/point.schema';
import { CategoryIntegrityModule } from 'src/policy/category-integrity.module';
import { PolicyCategorySource } from 'src/policy/schemas/policy-category-source.schema';
import { PolicyIntegrityState } from 'src/policy/schemas/policy-integrity-state.schema';
import { PolicyLifecycleCommand } from 'src/policy/schemas/policy-lifecycle-command.schema';
import { PolicyMediaAssetRegistry } from 'src/policy/schemas/policy-media-asset-registry.schema';
import { PolicyMediaCleanup } from 'src/policy/schemas/policy-media-cleanup.schema';
import { PolicyMediaWriteCommand } from 'src/policy/schemas/policy-media-write-command.schema';
import { Policy } from 'src/policy/schemas/policy.schema';
import { User } from 'src/user/schemas/user.schema';

/** The four modules that register the transaction port. */
export const TRANSACTION_MODULES = [
  DailyCheckinModule,
  AuthProviderAvailabilityModule,
  FloatingWidgetModule,
  CategoryIntegrityModule,
] as const;

const MODELS = [
  AdminActivityEvent,
  AdminRoleRecord,
  AdminRegion,
  UserAdmin,
  RewardedAdPermit,
  AuthProviderAvailabilityEntry,
  Brand,
  CountryEntry,
  DailyCheckin,
  DailyCheckinFence,
  FloatingWidgetSet,
  MediaOriginalArchive,
  Category,
  Offer,
  Point,
  Policy,
  PolicyCategorySource,
  PolicyIntegrityState,
  PolicyLifecycleCommand,
  PolicyMediaAssetRegistry,
  PolicyMediaCleanup,
  PolicyMediaWriteCommand,
  User,
];

/** A model stand-in. Method chains resolve, so boot hooks do not wait on Mongo. */
function fakeModel(): object {
  const chain: object = new Proxy(function fakeQuery() {}, {
    get(_target, prop) {
      if (prop === 'then') return undefined;
      return () => chain;
    },
    apply() {
      return chain;
    },
  });
  return new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === 'then') return undefined;
        return () => chain;
      },
    },
  );
}

@Global()
@Module({
  providers: [{ provide: getConnectionToken(), useValue: {} }],
  exports: [getConnectionToken()],
})
class FakeConnectionModule {}

@Global()
@Module({
  providers: [{ provide: AnalyticsService, useValue: {} }],
  exports: [AnalyticsService],
})
class FakeAnalyticsModule {}

@Global()
@Module({
  providers: [
    TermsAcceptanceGuard,
    { provide: LegalDocumentService, useValue: {} },
  ],
  exports: [TermsAcceptanceGuard, LegalDocumentService],
})
class FakeLegalModule {}

/**
 * Boots the four transaction modules together, with Mongo models and the
 * connection stood in. `adjust` can replace the pool provider. `modules`
 * boots some of them only (the check-in claim boots its own module).
 */
export function compileTransactionModules(
  adjust?: (builder: TestingModuleBuilder) => TestingModuleBuilder,
  modules: readonly Type<unknown>[] = TRANSACTION_MODULES,
): Promise<TestingModule> {
  let builder = Test.createTestingModule({
    imports: [
      FakeConnectionModule,
      FakeAnalyticsModule,
      FakeLegalModule,
      // #6402 Part 15: the admin auth guard's port, global as AppModule has it.
      AdminGuardAccountsModule,
      // #6399 Part 10: the member guard's port, global as AppModule has it.
      MemberGuardAccountsModule,
      ...modules,
    ],
  });
  for (const model of MODELS) {
    builder = builder
      .overrideProvider(getModelToken(model.name))
      .useValue(fakeModel());
  }
  if (adjust) builder = adjust(builder);
  return builder.compile();
}
