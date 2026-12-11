import { type INestApplication, type Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { AdminForwarderGuard } from 'src/auth/admin-forwarder.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { CountriesPort } from 'src/countries/countries.port';
import { PostgresCountriesAdapter } from 'src/countries/countries.postgres.adapter';
import { CountriesService } from 'src/countries/countries.service';
import { TransactionPort } from 'src/data-access/transaction.port';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { InvolveService } from 'src/involve/involve.service';
import { StoredMediaService } from 'src/media/stored-media.service';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { CategoryIntegrityPort } from 'src/policy/category-integrity.port';
import { PostgresCategoryIntegrityAdapter } from 'src/policy/category-integrity.postgres.adapter';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { CategoryIntegrityCallerSession } from 'src/policy/category-integrity.session';
import { PolicyIntegrityFencePort } from 'src/policy/policy-integrity-fence.port';
import { PostgresPolicyIntegrityFenceAdapter } from 'src/policy/policy-integrity-fence.postgres.adapter';
import { PolicyIntegrityFenceService } from 'src/policy/policy-integrity-fence.service';
import { PolicyFenceCallerSession } from 'src/policy/policy-integrity-fence.session';
import { PolicyMediaAssetRegistryPort } from 'src/policy/policy-media-asset-registry.port';
import { PostgresPolicyMediaAssetRegistryAdapter } from 'src/policy/policy-media-asset-registry.postgres.adapter';
import { PolicyMediaAssetRegistryService } from 'src/policy/policy-media-asset-registry.service';
import { PolicyMediaRegistryCallerSession } from 'src/policy/policy-media-asset-registry.session';
import { PolicyMediaCleanupPort } from 'src/policy/policy-media-cleanup.port';
import { PostgresPolicyMediaCleanupAdapter } from 'src/policy/policy-media-cleanup.postgres.adapter';
import { PolicyMediaCleanupService } from 'src/policy/policy-media-cleanup.service';
import { PolicyMediaCleanupCallerSession } from 'src/policy/policy-media-cleanup.session';
import { PolicyMediaWritePort } from 'src/policy/policy-media-write.port';
import { PostgresPolicyMediaWriteAdapter } from 'src/policy/policy-media-write.postgres.adapter';
import { PolicyMediaWriteService } from 'src/policy/policy-media-write.service';
import { ProgrammeRulesPort } from 'src/programme-rules/programme-rules.port';
import { PostgresProgrammeRulesAdapter } from 'src/programme-rules/programme-rules.postgres.adapter';
import { ProgrammeRulesService } from 'src/programme-rules/programme-rules.service';
import { UserService } from 'src/user/user.service';
import { JobService } from 'src/withdraw/cronjob/job.service';

import { AdminActivityPort } from './activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from './activity/admin-activity.postgres.adapter';
import { AdminActivityService } from './activity/admin-activity.service';
import { AdminBannersPort } from './admin-banners.port';
import { PostgresAdminBannersAdapter } from './admin-banners.postgres.adapter';
import { AdminCategoryPort } from './admin-category.port';
import { PostgresAdminCategoryAdapter } from './admin-category.postgres.adapter';
import { AdminController } from './admin.controller';
import { AdminConversionPort } from './admin-conversion.port';
import { AdminCuratedListsPort } from './admin-curated-lists.port';
import { PostgresAdminCuratedListsAdapter } from './admin-curated-lists.postgres.adapter';
import { AdminDeepLinkListPort } from './admin-deep-link-list.port';
import { PostgresAdminDeepLinkListAdapter } from './admin-deep-link-list.postgres.adapter';
import {
  installAdminF7AppGlobals,
  type AdminF7PgContext,
} from './admin-f7-pg.kit';
import { AdminInviteService } from './admin-invite.service';
import { AdminMoneyPort } from './admin-money.port';
import { AdminMyCashbackUsersPort } from './admin-mycashback-users.port';
import { AdminOfferReviewPort } from './admin-offer-review.port';
import { PostgresAdminOfferReviewAdapter } from './admin-offer-review.postgres.adapter';
import { AdminOfferSavePort } from './admin-offer-save.port';
import { PostgresAdminOfferSaveAdapter } from './admin-offer-save.postgres.adapter';
import { AdminService } from './admin.service';
import { AdminTopBrandsPort } from './admin-top-brands.port';
import { PostgresAdminTopBrandsAdapter } from './admin-top-brands.postgres.adapter';
import { AdminWithdrawPort } from './admin-withdraw.port';
import { ClosedBetaInviteService } from './closed-beta-invite.service';
import { AuthAdminGuard } from './jwt-auth-admin.guard';
import { AdminMyCashbackClaimService } from './mycashback-claim/admin-mycashback-claim.service';
import { AdminRoleService } from './roles/admin-role.service';
import { AdminRolesPort } from './roles/admin-roles.port';
import { PostgresAdminRolesAdapter } from './roles/admin-roles.postgres.adapter';
import { RolesGuard } from './roles.guard';
import { AdminScopePort } from './scope/admin-scope.port';
import { PostgresAdminScopeAdapter } from './scope/admin-scope.postgres.adapter';
import { AdminScopeService } from './scope/admin-scope.service';
import { AdminSessionService } from './session/admin-session.service';
import { AdminAccountsPort } from './user-admin/admin-accounts.port';
import { PostgresAdminAccountsAdapter } from './user-admin/admin-accounts.postgres.adapter';
import { UserAdminService } from './user-admin/user-admin-service';

function refusingProvider(token: Type, label: string) {
  return {
    provide: token,
    useValue: new Proxy(
      {},
      {
        get(_target, prop) {
          if (
            typeof prop === 'symbol' ||
            prop === 'then' ||
            String(prop).startsWith('on')
          ) {
            return undefined;
          }
          return () => {
            throw new Error(`Unexpected call to ${label}.${String(prop)}`);
          };
        },
      },
    ),
  };
}

export type AdminF7OfferRoutesPorts = {
  banners?: AdminBannersPort;
  adminCategory?: AdminCategoryPort;
  curatedLists?: AdminCuratedListsPort;
  deepLinkList?: AdminDeepLinkListPort;
  offerReview?: AdminOfferReviewPort;
  offerSave?: AdminOfferSavePort;
  topBrands?: AdminTopBrandsPort;
  adminActivity?: AdminActivityPort;
  countries?: CountriesPort;
  categoryIntegrity?: CategoryIntegrityPort;
  policyIntegrityFence?: PolicyIntegrityFencePort;
  policyMediaWrite?: PolicyMediaWritePort;
  policyMediaCleanup?: PolicyMediaCleanupPort;
  policyMediaRegistry?: PolicyMediaAssetRegistryPort;
  programmeRules?: ProgrammeRulesPort;
  storedMediaService?: unknown;
  getCaller: () => Record<string, unknown>;
  offerReviewOptions?: { withXtraShops?: boolean; withTerms?: boolean };
  offerSaveOptions?: { withTerms?: boolean };
};

export async function createAdminF7OfferRoutesApp(
  ctx: AdminF7PgContext,
  opts: AdminF7OfferRoutesPorts,
): Promise<INestApplication> {
  const passGuard = { canActivate: () => true };

  const testing = await Test.createTestingModule({
    controllers: [AdminController],
    providers: [
      AdminService,
      {
        provide: AdminAccountsPort,
        useValue: new PostgresAdminAccountsAdapter(ctx.pool, ctx.schema),
      },
      { provide: AdminWithdrawPort, useValue: {} },
      {
        provide: AdminCategoryPort,
        useValue:
          opts.adminCategory ??
          new PostgresAdminCategoryAdapter(ctx.pool, ctx.schema),
      },
      { provide: AdminConversionPort, useValue: {} },
      { provide: AdminMyCashbackUsersPort, useValue: {} },
      {
        provide: AdminBannersPort,
        useValue:
          opts.banners ?? new PostgresAdminBannersAdapter(ctx.pool, ctx.schema),
      },
      {
        provide: AdminCuratedListsPort,
        useValue:
          opts.curatedLists ??
          new PostgresAdminCuratedListsAdapter(ctx.pool, ctx.schema),
      },
      {
        provide: AdminDeepLinkListPort,
        useValue:
          opts.deepLinkList ??
          new PostgresAdminDeepLinkListAdapter(ctx.pool, ctx.schema),
      },
      { provide: AdminMoneyPort, useValue: {} },
      {
        provide: AdminOfferReviewPort,
        useValue:
          opts.offerReview ??
          new PostgresAdminOfferReviewAdapter(
            ctx.pool,
            ctx.schema,
            opts.offerReviewOptions,
          ),
      },
      {
        provide: AdminTopBrandsPort,
        useValue:
          opts.topBrands ??
          new PostgresAdminTopBrandsAdapter(ctx.pool, ctx.schema),
      },
      {
        provide: AdminOfferSavePort,
        useValue:
          opts.offerSave ??
          new PostgresAdminOfferSaveAdapter(
            ctx.pool,
            ctx.schema,
            opts.offerSaveOptions,
          ),
      },
      { provide: TransactionPort, useValue: ctx.tx },
      {
        provide: StoredMediaService,
        useValue: opts.storedMediaService ?? {},
      },
      AdminActivityService,
      {
        provide: AdminActivityPort,
        useValue:
          opts.adminActivity ??
          new PostgresAdminActivityAdapter(ctx.pool, ctx.schema),
      },
      CountriesService,
      {
        provide: CountriesPort,
        useValue:
          opts.countries ?? new PostgresCountriesAdapter(ctx.pool, ctx.schema),
      },
      ProgrammeRulesService,
      {
        provide: ProgrammeRulesPort,
        useValue:
          opts.programmeRules ??
          new PostgresProgrammeRulesAdapter(ctx.pool, ctx.schema),
      },
      AdminRoleService,
      {
        provide: AdminRolesPort,
        useValue: new PostgresAdminRolesAdapter(ctx.pool, ctx.schema),
      },
      AdminScopeService,
      {
        provide: AdminScopePort,
        useValue: new PostgresAdminScopeAdapter(ctx.pool, ctx.schema),
      },
      CategoryIntegrityService,
      {
        provide: CategoryIntegrityPort,
        useValue:
          opts.categoryIntegrity ??
          new PostgresCategoryIntegrityAdapter(ctx.pool, ctx.schema),
      },
      PolicyIntegrityFenceService,
      {
        provide: PolicyIntegrityFencePort,
        useValue:
          opts.policyIntegrityFence ??
          new PostgresPolicyIntegrityFenceAdapter(ctx.pool, ctx.schema),
      },
      PolicyMediaAssetRegistryService,
      {
        provide: PolicyMediaAssetRegistryPort,
        useValue:
          opts.policyMediaRegistry ??
          new PostgresPolicyMediaAssetRegistryAdapter(ctx.pool, ctx.schema),
      },
      PolicyMediaCleanupService,
      {
        provide: PolicyMediaCleanupPort,
        useValue:
          opts.policyMediaCleanup ??
          new PostgresPolicyMediaCleanupAdapter(ctx.pool, ctx.schema),
      },
      PolicyMediaWriteService,
      {
        provide: PolicyMediaWritePort,
        useValue:
          opts.policyMediaWrite ??
          new PostgresPolicyMediaWriteAdapter(ctx.pool, ctx.schema),
      },
      { provide: PolicyFenceCallerSession, useValue: {} },
      { provide: PolicyMediaRegistryCallerSession, useValue: {} },
      { provide: PolicyMediaCleanupCallerSession, useValue: {} },
      { provide: CategoryIntegrityCallerSession, useValue: {} },
      RolesGuard,
      refusingProvider(OpsAlertService, 'OpsAlertService'),
      refusingProvider(UserAdminService, 'UserAdminService'),
      refusingProvider(AdminInviteService, 'AdminInviteService'),
      refusingProvider(ClosedBetaInviteService, 'ClosedBetaInviteService'),
      refusingProvider(AdminSessionService, 'AdminSessionService'),
      refusingProvider(
        AdminMyCashbackClaimService,
        'AdminMyCashbackClaimService',
      ),
      refusingProvider(InvolveService, 'InvolveService'),
      refusingProvider(ConversionIngestService, 'ConversionIngestService'),
      refusingProvider(UserService, 'UserService'),
      refusingProvider(JobService, 'JobService'),
    ],
  })
    .overrideGuard(AuthAdminGuard)
    .useValue({
      canActivate: (execCtx: {
        switchToHttp: () => { getRequest: () => { user?: unknown } };
      }) => {
        execCtx.switchToHttp().getRequest().user = opts.getCaller();
        return true;
      },
    })
    .overrideGuard(AdminForwarderGuard)
    .useValue(passGuard)
    .overrideGuard(RateLimitGuard)
    .useValue(passGuard)
    .overrideGuard(WebMcpBudgetGuard)
    .useValue(passGuard)
    .compile();

  const app = testing.createNestApplication({ logger: false });
  installAdminF7AppGlobals(app);
  await app.init();
  return app;
}
