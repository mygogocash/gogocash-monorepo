import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { Global, Logger, Module, type Provider } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import pg, { type Pool } from 'pg';

import { ACCESSTRADE_PORT_PROVIDER } from 'src/accesstrade/accesstrade.mongo.adapter';
import { AccesstradePort } from 'src/accesstrade/accesstrade.port';
import { PostgresAccesstradeAdapter } from 'src/accesstrade/accesstrade.postgres.adapter';
import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityPort } from 'src/admin/activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from 'src/admin/activity/admin-activity.postgres.adapter';
import { ADMIN_BANNERS_PORT_PROVIDER } from 'src/admin/admin-banners.mongo.adapter';
import { AdminBannersPort } from 'src/admin/admin-banners.port';
import { PostgresAdminBannersAdapter } from 'src/admin/admin-banners.postgres.adapter';
import { ADMIN_CURATED_LISTS_PORT_PROVIDER } from 'src/admin/admin-curated-lists.mongo.adapter';
import { AdminCuratedListsPort } from 'src/admin/admin-curated-lists.port';
import { PostgresAdminCuratedListsAdapter } from 'src/admin/admin-curated-lists.postgres.adapter';
import { ADMIN_DEEP_LINK_LIST_PORT_PROVIDER } from 'src/admin/admin-deep-link-list.mongo.adapter';
import { AdminDeepLinkListPort } from 'src/admin/admin-deep-link-list.port';
import { PostgresAdminDeepLinkListAdapter } from 'src/admin/admin-deep-link-list.postgres.adapter';
import { ADMIN_MONEY_PORT_PROVIDER } from 'src/admin/admin-money.mongo.adapter';
import { AdminMoneyPort } from 'src/admin/admin-money.port';
import { PostgresAdminMoneyAdapter } from 'src/admin/admin-money.postgres.adapter';
import { ADMIN_MYCASHBACK_USERS_PORT_PROVIDER } from 'src/admin/admin-mycashback-users.mongo.adapter';
import { AdminMyCashbackUsersPort } from 'src/admin/admin-mycashback-users.port';
import { PostgresAdminMyCashbackUsersAdapter } from 'src/admin/admin-mycashback-users.postgres.adapter';
import { ADMIN_OFFER_REVIEW_PORT_PROVIDER } from 'src/admin/admin-offer-review.mongo.adapter';
import { AdminOfferReviewPort } from 'src/admin/admin-offer-review.port';
import { PostgresAdminOfferReviewAdapter } from 'src/admin/admin-offer-review.postgres.adapter';
import { ADMIN_OFFER_SAVE_PORT_PROVIDER } from 'src/admin/admin-offer-save.mongo.adapter';
import { AdminOfferSavePort } from 'src/admin/admin-offer-save.port';
import { PostgresAdminOfferSaveAdapter } from 'src/admin/admin-offer-save.postgres.adapter';
import { ADMIN_TOP_BRANDS_PORT_PROVIDER } from 'src/admin/admin-top-brands.mongo.adapter';
import { AdminTopBrandsPort } from 'src/admin/admin-top-brands.port';
import { PostgresAdminTopBrandsAdapter } from 'src/admin/admin-top-brands.postgres.adapter';
import { BRAND_GROUPING_PORT_PROVIDER } from 'src/admin/brand-grouping/brand-grouping.mongo.adapter';
import { BrandGroupingPort } from 'src/admin/brand-grouping/brand-grouping.port';
import { PostgresBrandGroupingAdapter } from 'src/admin/brand-grouping/brand-grouping.postgres.adapter';
import { BRAND_JOIN_PORT_PROVIDER } from 'src/admin/brand-grouping/brand-join.mongo.adapter';
import { BrandJoinPort } from 'src/admin/brand-grouping/brand-join.port';
import { PostgresBrandJoinAdapter } from 'src/admin/brand-grouping/brand-join.postgres.adapter';
import { CATEGORY_ORDER_PORT_PROVIDER } from 'src/admin/category-order/category-order.mongo.adapter';
import { CategoryOrderPort } from 'src/admin/category-order/category-order.port';
import { PostgresCategoryOrderAdapter } from 'src/admin/category-order/category-order.postgres.adapter';
import { COMMISSION_MANAGEMENT_PORT_PROVIDER } from 'src/admin/commission-management/commission-management.mongo.adapter';
import { CommissionManagementPort } from 'src/admin/commission-management/commission-management.port';
import { PostgresCommissionManagementAdapter } from 'src/admin/commission-management/commission-management.postgres.adapter';
import { FIND_CAMPAIGN_PORT_PROVIDER } from 'src/admin/find-campaign/find-campaign.mongo.adapter';
import { FindCampaignPort } from 'src/admin/find-campaign/find-campaign.port';
import { PostgresFindCampaignAdapter } from 'src/admin/find-campaign/find-campaign.postgres.adapter';
import { MEMBER_MESSAGES_PORT_PROVIDER } from 'src/admin/member-activity/member-messages.mongo.adapter';
import { MemberMessagesPort } from 'src/admin/member-activity/member-messages.port';
import { PostgresMemberMessagesAdapter } from 'src/admin/member-activity/member-messages.postgres.adapter';
import { MEMBERSHIP_SUMMARY_PORT_PROVIDER } from 'src/admin/membership/membership-summary.mongo.adapter';
import { MembershipSummaryPort } from 'src/admin/membership/membership-summary.port';
import { PostgresMembershipSummaryAdapter } from 'src/admin/membership/membership-summary.postgres.adapter';
import { ADMIN_MYCASHBACK_CLAIM_PORT_PROVIDER } from 'src/admin/mycashback-claim/admin-mycashback-claim.mongo.adapter';
import { AdminMyCashbackClaimPort } from 'src/admin/mycashback-claim/admin-mycashback-claim.port';
import { PostgresAdminMyCashbackClaimAdapter } from 'src/admin/mycashback-claim/admin-mycashback-claim.postgres.adapter';
import { ADMIN_ROLES_PORT_PROVIDER } from 'src/admin/roles/admin-roles.mongo.adapter';
import { AdminRolesPort } from 'src/admin/roles/admin-roles.port';
import { PostgresAdminRolesAdapter } from 'src/admin/roles/admin-roles.postgres.adapter';
import { ADMIN_SCOPE_PORT_PROVIDER } from 'src/admin/scope/admin-scope.mongo.adapter';
import { AdminScopePort } from 'src/admin/scope/admin-scope.port';
import { PostgresAdminScopeAdapter } from 'src/admin/scope/admin-scope.postgres.adapter';
import { TRACKING_LINKS_PORT_PROVIDER } from 'src/admin/tracking-links/tracking-links.mongo.adapter';
import { TrackingLinksPort } from 'src/admin/tracking-links/tracking-links.port';
import { PostgresTrackingLinksAdapter } from 'src/admin/tracking-links/tracking-links.postgres.adapter';
import { ADMIN_ACCOUNTS_PORT_PROVIDER } from 'src/admin/user-admin/admin-accounts.mongo.adapter';
import { AdminAccountsPort } from 'src/admin/user-admin/admin-accounts.port';
import { PostgresAdminAccountsAdapter } from 'src/admin/user-admin/admin-accounts.postgres.adapter';
import { ADMIN_GUARD_ACCOUNTS_PORT_PROVIDER } from 'src/admin/user-admin/admin-guard-accounts.mongo.adapter';
import { AdminGuardAccountsPort } from 'src/admin/user-admin/admin-guard-accounts.port';
import { PostgresAdminGuardAccountsAdapter } from 'src/admin/user-admin/admin-guard-accounts.postgres.adapter';
import { ADMIN_LOGIN_LOCKOUT_PORT_PROVIDER } from 'src/admin/user-admin/admin-login-lockout.mongo.adapter';
import { AdminLoginLockoutPort } from 'src/admin/user-admin/admin-login-lockout.port';
import { PostgresAdminLoginLockoutAdapter } from 'src/admin/user-admin/admin-login-lockout.postgres.adapter';
import { AppController } from 'src/app.controller';
import { AppService } from 'src/app.service';
import { BRAND_CATEGORY_LIST_PORT_PROVIDER } from 'src/brand/brand-category-list.mongo.adapter';
import { BrandCategoryListPort } from 'src/brand/brand-category-list.port';
import { PostgresBrandCategoryListAdapter } from 'src/brand/brand-category-list.postgres.adapter';
import { runBootstrapPreflight } from 'src/common/bootstrap-preflight';
import { SCHEDULER_LOCK_PORT_PROVIDER } from 'src/common/scheduler-lock/scheduler-lock.mongo.adapter';
import { SchedulerLockPort } from 'src/common/scheduler-lock/scheduler-lock.port';
import { PostgresSchedulerLockAdapter } from 'src/common/scheduler-lock/scheduler-lock.postgres.adapter';
import { ShutdownModule } from 'src/common/shutdown/shutdown.module';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { GoGoPassIndexReadinessPort } from 'src/customer-billing/gogopass-index-readiness.port';
import { PostgresGoGoPassIndexReadinessAdapter } from 'src/customer-billing/gogopass-index-readiness.postgres.adapter';
import { RevenueCatConfigurationModule } from 'src/customer-billing/revenuecat-configuration.module';
import { DAILY_CHECKIN_MEMBER_PORT_PROVIDER } from 'src/daily-checkin/daily-checkin-member.mongo.adapter';
import { DailyCheckinMemberPort } from 'src/daily-checkin/daily-checkin-member.port';
import { PostgresDailyCheckinMemberAdapter } from 'src/daily-checkin/daily-checkin-member.postgres.adapter';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { pgSql } from 'src/data-access/postgres/pg-sql';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import {
  PostgresTransactionAdapter,
  postgresExecutorOf,
  postgresTransactionClient,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  compileTransactionModules,
  TRANSACTION_MODULES,
} from 'src/data-access/transaction-store.testing';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { PostgresReferralReconcileAdapter } from 'src/user/referral-reconcile.postgres.adapter';
import { EmailModule } from 'src/email/email.module';
import { FX_PORT_PROVIDER } from 'src/fx/fx.mongo.adapter';
import { FxPort } from 'src/fx/fx.port';
import { PostgresFxAdapter } from 'src/fx/fx.postgres.adapter';
import { MEDIA_PORT_PROVIDER } from 'src/media/media.mongo.adapter';
import { MediaPort } from 'src/media/media.port';
import { PostgresMediaAdapter } from 'src/media/media.postgres.adapter';
import { EXPO_RECEIPT_PORT_PROVIDER } from 'src/notification/expo-receipt.mongo.adapter';
import { ExpoReceiptPort } from 'src/notification/expo-receipt.port';
import { PostgresExpoReceiptAdapter } from 'src/notification/expo-receipt.postgres.adapter';
import { NOTIFICATION_DELIVERY_PORT_PROVIDER } from 'src/notification/notification-delivery.mongo.adapter';
import { NotificationDeliveryPort } from 'src/notification/notification-delivery.port';
import { PostgresNotificationDeliveryAdapter } from 'src/notification/notification-delivery.postgres.adapter';
import { NOTIFICATION_MEMBER_READ_PORT_PROVIDER } from 'src/notification/notification-member-read.mongo.adapter';
import { NotificationMemberReadPort } from 'src/notification/notification-member-read.port';
import { PostgresNotificationMemberReadAdapter } from 'src/notification/notification-member-read.postgres.adapter';
import { NOTIFICATION_PREFERENCE_PORT_PROVIDER } from 'src/notification/notification-preference.mongo.adapter';
import { NotificationPreferencePort } from 'src/notification/notification-preference.port';
import { PostgresNotificationPreferenceAdapter } from 'src/notification/notification-preference.postgres.adapter';
import { NOTIFICATION_SKIP_COUNT_PORT_PROVIDER } from 'src/notification/notification-skip-count.mongo.adapter';
import { NotificationSkipCountPort } from 'src/notification/notification-skip-count.port';
import { PostgresNotificationSkipCountAdapter } from 'src/notification/notification-skip-count.postgres.adapter';
import { PUSH_DEVICE_PORT_PROVIDER } from 'src/notification/push-device.mongo.adapter';
import { PushDevicePort } from 'src/notification/push-device.port';
import { PostgresPushDeviceAdapter } from 'src/notification/push-device.postgres.adapter';
import { PUSH_OUTBOX_PORT_PROVIDER } from 'src/notification/push-outbox.mongo.adapter';
import { PushOutboxPort } from 'src/notification/push-outbox.port';
import { PostgresPushOutboxAdapter } from 'src/notification/push-outbox.postgres.adapter';
import { BRAND_NAME_LOOKUP_PORT_PROVIDER } from 'src/offer/brand-name-lookup.mongo.adapter';
import { BrandNameLookupPort } from 'src/offer/brand-name-lookup.port';
import { PostgresBrandNameLookupAdapter } from 'src/offer/brand-name-lookup.postgres.adapter';
import { ALERT_SWEEPS_PORT_PROVIDER } from 'src/ops-alert/alert-sweeps.mongo.adapter';
import { AlertSweepsPort } from 'src/ops-alert/alert-sweeps.port';
import { PostgresAlertSweepsAdapter } from 'src/ops-alert/alert-sweeps.postgres.adapter';
import { TAP_REPORTS_PORT_PROVIDER } from 'src/ops-alert/tap-reports.mongo.adapter';
import { TapReportsPort } from 'src/ops-alert/tap-reports.port';
import { PostgresTapReportsAdapter } from 'src/ops-alert/tap-reports.postgres.adapter';
import { OPTIMISE_PORT_PROVIDER } from 'src/optimise/optimise.mongo.adapter';
import { OptimisePort } from 'src/optimise/optimise.port';
import { PostgresOptimiseAdapter } from 'src/optimise/optimise.postgres.adapter';
import { PLAY_INTEGRITY_PORT_PROVIDER } from 'src/play-integrity/play-integrity.mongo.adapter';
import { PlayIntegrityPort } from 'src/play-integrity/play-integrity.port';
import { PostgresPlayIntegrityAdapter } from 'src/play-integrity/play-integrity.postgres.adapter';
import { PROBLEM_REPORT_PORT_PROVIDER } from 'src/problem-report/problem-report.mongo.adapter';
import { ProblemReportPort } from 'src/problem-report/problem-report.port';
import { PostgresProblemReportAdapter } from 'src/problem-report/problem-report.postgres.adapter';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { PG_EXPIRY_RULES } from './expiry-sweep/expiry-sweep.rules';
import { PostgresExpirySweepCron } from './expiry-sweep/postgres-expiry-sweep.cron';
import { PostgresExpirySweepModule } from './expiry-sweep/postgres-expiry-sweep.module';
import { PostgresExpirySweepService } from './expiry-sweep/postgres-expiry-sweep.service';

/**
 * Stage 2 exit boot & readiness smoke suite (#6424):
 * - Verifies `DataAccessModule`, `runBootstrapPreflight`, `PostgresExpirySweepModule`,
 *   `RevenueCatConfigurationModule`, `ShutdownModule`, `EmailModule`, `/health`,
 *   all zero-Mongoose-token `FactoryProvider` port bindings, and `TRANSACTION_MODULES`
 *   against a live migrated PG19 instance (`0001..0052`).
 * - Measures and reports which modules are 100% pure Postgres-ready today vs
 *   dual-store (`[+DataAccess]` + `MongooseModule.forFeature`) vs Mongo-only.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[stage2 boot smoke] skipped: ${skipReason}`);
}

const TOUCHED_ENV = [
  'DATA_STORE',
  'POSTGRES_URL',
  'POSTGRES_PRODUCTION_ENABLED',
  'NODE_TLS_REJECT_UNAUTHORIZED',
  'NODE_ENV',
  'RAILWAY_ENVIRONMENT',
  'RAILWAY_ENVIRONMENT_NAME',
  'RAILWAY_SERVICE_NAME',
  'RAILWAY_PROJECT_ID',
  'ADMIN_FORWARDER_SECRET',
  'CRON_ENABLED',
  'MONGO_URI',
  'PGOPTIONS',
  'PGREPLICATION',
  'PGBINARY',
  'PGCLIENT_ENCODING',
  'PGSSLNEGOTIATION',
] as const;

type EnvSnapshot = Record<(typeof TOUCHED_ENV)[number], string | undefined>;

function snapshotEnv(): EnvSnapshot {
  return Object.fromEntries(
    TOUCHED_ENV.map((key) => [key, process.env[key]]),
  ) as EnvSnapshot;
}

function restoreEnv(saved: EnvSnapshot): void {
  for (const key of TOUCHED_ENV) {
    const value = saved[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function checkedUrl(pool: Pool): string {
  const hostedUrl = process.env.POSTGRES_TEST_URL?.trim();
  if (hostedUrl) {
    return hostedUrl;
  }
  const raw = (pool as unknown as { options?: { connectionString?: string } })
    .options?.connectionString;
  if (!raw) throw new Error('the throwaway server has no connection string');
  const parsed = new URL(raw);
  const user = decodeURIComponent(parsed.username);
  const password = decodeURIComponent(parsed.password);
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!user || !password || !database || !parsed.hostname || !parsed.port) {
    throw new Error('the throwaway server URL is incomplete');
  }
  return `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${parsed.hostname}:${parsed.port}/${encodeURIComponent(database)}?sslmode=require&channel_binding=require`;
}

type OptionalFactorySpec = {
  readonly label: string;
  readonly port: abstract new (...args: never[]) => unknown;
  readonly provider: Provider;
  readonly postgresAdapter: new (...args: never[]) => unknown;
};

const ZERO_MONGOOSE_FACTORY_PROVIDERS: readonly OptionalFactorySpec[] = [
  {
    label: 'AccesstradePort',
    port: AccesstradePort,
    provider: ACCESSTRADE_PORT_PROVIDER,
    postgresAdapter: PostgresAccesstradeAdapter,
  },
  {
    label: 'AdminActivityPort',
    port: AdminActivityPort,
    provider: ADMIN_ACTIVITY_PORT_PROVIDER,
    postgresAdapter: PostgresAdminActivityAdapter,
  },
  {
    label: 'AdminBannersPort',
    port: AdminBannersPort,
    provider: ADMIN_BANNERS_PORT_PROVIDER,
    postgresAdapter: PostgresAdminBannersAdapter,
  },
  {
    label: 'AdminCuratedListsPort',
    port: AdminCuratedListsPort,
    provider: ADMIN_CURATED_LISTS_PORT_PROVIDER,
    postgresAdapter: PostgresAdminCuratedListsAdapter,
  },
  {
    label: 'AdminDeepLinkListPort',
    port: AdminDeepLinkListPort,
    provider: ADMIN_DEEP_LINK_LIST_PORT_PROVIDER,
    postgresAdapter: PostgresAdminDeepLinkListAdapter,
  },
  {
    label: 'AdminMoneyPort',
    port: AdminMoneyPort,
    provider: ADMIN_MONEY_PORT_PROVIDER,
    postgresAdapter: PostgresAdminMoneyAdapter,
  },
  {
    label: 'AdminMyCashbackUsersPort',
    port: AdminMyCashbackUsersPort,
    provider: ADMIN_MYCASHBACK_USERS_PORT_PROVIDER,
    postgresAdapter: PostgresAdminMyCashbackUsersAdapter,
  },
  {
    label: 'AdminOfferReviewPort',
    port: AdminOfferReviewPort,
    provider: ADMIN_OFFER_REVIEW_PORT_PROVIDER,
    postgresAdapter: PostgresAdminOfferReviewAdapter,
  },
  {
    label: 'AdminOfferSavePort',
    port: AdminOfferSavePort,
    provider: ADMIN_OFFER_SAVE_PORT_PROVIDER,
    postgresAdapter: PostgresAdminOfferSaveAdapter,
  },
  {
    label: 'AdminTopBrandsPort',
    port: AdminTopBrandsPort,
    provider: ADMIN_TOP_BRANDS_PORT_PROVIDER,
    postgresAdapter: PostgresAdminTopBrandsAdapter,
  },
  {
    label: 'BrandGroupingPort',
    port: BrandGroupingPort,
    provider: BRAND_GROUPING_PORT_PROVIDER,
    postgresAdapter: PostgresBrandGroupingAdapter,
  },
  {
    label: 'BrandJoinPort',
    port: BrandJoinPort,
    provider: BRAND_JOIN_PORT_PROVIDER,
    postgresAdapter: PostgresBrandJoinAdapter,
  },
  {
    label: 'CategoryOrderPort',
    port: CategoryOrderPort,
    provider: CATEGORY_ORDER_PORT_PROVIDER,
    postgresAdapter: PostgresCategoryOrderAdapter,
  },
  {
    label: 'CommissionManagementPort',
    port: CommissionManagementPort,
    provider: COMMISSION_MANAGEMENT_PORT_PROVIDER,
    postgresAdapter: PostgresCommissionManagementAdapter,
  },
  {
    label: 'FindCampaignPort',
    port: FindCampaignPort,
    provider: FIND_CAMPAIGN_PORT_PROVIDER,
    postgresAdapter: PostgresFindCampaignAdapter,
  },
  {
    label: 'MemberMessagesPort',
    port: MemberMessagesPort,
    provider: MEMBER_MESSAGES_PORT_PROVIDER,
    postgresAdapter: PostgresMemberMessagesAdapter,
  },
  {
    label: 'MembershipSummaryPort',
    port: MembershipSummaryPort,
    provider: MEMBERSHIP_SUMMARY_PORT_PROVIDER,
    postgresAdapter: PostgresMembershipSummaryAdapter,
  },
  {
    label: 'AdminMyCashbackClaimPort',
    port: AdminMyCashbackClaimPort,
    provider: ADMIN_MYCASHBACK_CLAIM_PORT_PROVIDER,
    postgresAdapter: PostgresAdminMyCashbackClaimAdapter,
  },
  {
    label: 'AdminRolesPort',
    port: AdminRolesPort,
    provider: ADMIN_ROLES_PORT_PROVIDER,
    postgresAdapter: PostgresAdminRolesAdapter,
  },
  {
    label: 'AdminScopePort',
    port: AdminScopePort,
    provider: ADMIN_SCOPE_PORT_PROVIDER,
    postgresAdapter: PostgresAdminScopeAdapter,
  },
  {
    label: 'TrackingLinksPort',
    port: TrackingLinksPort,
    provider: TRACKING_LINKS_PORT_PROVIDER,
    postgresAdapter: PostgresTrackingLinksAdapter,
  },
  {
    label: 'AdminAccountsPort',
    port: AdminAccountsPort,
    provider: ADMIN_ACCOUNTS_PORT_PROVIDER,
    postgresAdapter: PostgresAdminAccountsAdapter,
  },
  {
    label: 'AdminGuardAccountsPort',
    port: AdminGuardAccountsPort,
    provider: ADMIN_GUARD_ACCOUNTS_PORT_PROVIDER,
    postgresAdapter: PostgresAdminGuardAccountsAdapter,
  },
  {
    label: 'AdminLoginLockoutPort',
    port: AdminLoginLockoutPort,
    provider: ADMIN_LOGIN_LOCKOUT_PORT_PROVIDER,
    postgresAdapter: PostgresAdminLoginLockoutAdapter,
  },
  {
    label: 'BrandCategoryListPort',
    port: BrandCategoryListPort,
    provider: BRAND_CATEGORY_LIST_PORT_PROVIDER,
    postgresAdapter: PostgresBrandCategoryListAdapter,
  },
  {
    label: 'SchedulerLockPort',
    port: SchedulerLockPort,
    provider: SCHEDULER_LOCK_PORT_PROVIDER,
    postgresAdapter: PostgresSchedulerLockAdapter,
  },
  {
    label: 'DailyCheckinMemberPort',
    port: DailyCheckinMemberPort,
    provider: DAILY_CHECKIN_MEMBER_PORT_PROVIDER,
    postgresAdapter: PostgresDailyCheckinMemberAdapter,
  },
  {
    label: 'FxPort',
    port: FxPort,
    provider: FX_PORT_PROVIDER,
    postgresAdapter: PostgresFxAdapter,
  },
  {
    label: 'MediaPort',
    port: MediaPort,
    provider: MEDIA_PORT_PROVIDER,
    postgresAdapter: PostgresMediaAdapter,
  },
  {
    label: 'ExpoReceiptPort',
    port: ExpoReceiptPort,
    provider: EXPO_RECEIPT_PORT_PROVIDER,
    postgresAdapter: PostgresExpoReceiptAdapter,
  },
  {
    label: 'NotificationDeliveryPort',
    port: NotificationDeliveryPort,
    provider: NOTIFICATION_DELIVERY_PORT_PROVIDER,
    postgresAdapter: PostgresNotificationDeliveryAdapter,
  },
  {
    label: 'NotificationMemberReadPort',
    port: NotificationMemberReadPort,
    provider: NOTIFICATION_MEMBER_READ_PORT_PROVIDER,
    postgresAdapter: PostgresNotificationMemberReadAdapter,
  },
  {
    label: 'NotificationPreferencePort',
    port: NotificationPreferencePort,
    provider: NOTIFICATION_PREFERENCE_PORT_PROVIDER,
    postgresAdapter: PostgresNotificationPreferenceAdapter,
  },
  {
    label: 'NotificationSkipCountPort',
    port: NotificationSkipCountPort,
    provider: NOTIFICATION_SKIP_COUNT_PORT_PROVIDER,
    postgresAdapter: PostgresNotificationSkipCountAdapter,
  },
  {
    label: 'PushDevicePort',
    port: PushDevicePort,
    provider: PUSH_DEVICE_PORT_PROVIDER,
    postgresAdapter: PostgresPushDeviceAdapter,
  },
  {
    label: 'PushOutboxPort',
    port: PushOutboxPort,
    provider: PUSH_OUTBOX_PORT_PROVIDER,
    postgresAdapter: PostgresPushOutboxAdapter,
  },
  {
    label: 'BrandNameLookupPort',
    port: BrandNameLookupPort,
    provider: BRAND_NAME_LOOKUP_PORT_PROVIDER,
    postgresAdapter: PostgresBrandNameLookupAdapter,
  },
  {
    label: 'AlertSweepsPort',
    port: AlertSweepsPort,
    provider: ALERT_SWEEPS_PORT_PROVIDER,
    postgresAdapter: PostgresAlertSweepsAdapter,
  },
  {
    label: 'TapReportsPort',
    port: TapReportsPort,
    provider: TAP_REPORTS_PORT_PROVIDER,
    postgresAdapter: PostgresTapReportsAdapter,
  },
  {
    label: 'OptimisePort',
    port: OptimisePort,
    provider: OPTIMISE_PORT_PROVIDER,
    postgresAdapter: PostgresOptimiseAdapter,
  },
  {
    label: 'PlayIntegrityPort',
    port: PlayIntegrityPort,
    provider: PLAY_INTEGRITY_PORT_PROVIDER,
    postgresAdapter: PostgresPlayIntegrityAdapter,
  },
  {
    label: 'ProblemReportPort',
    port: ProblemReportPort,
    provider: PROBLEM_REPORT_PORT_PROVIDER,
    postgresAdapter: PostgresProblemReportAdapter,
  },
];

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkTsFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

function stripTsComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/([^:])\/\/.*$/gm, '$1');
}

type DiscoveredPortProvider = {
  readonly exportName: string;
  readonly relPath: string;
  readonly provider: {
    provide: unknown;
    useFactory: (...args: unknown[]) => unknown;
    inject: ReadonlyArray<{ token?: unknown; optional?: boolean } | unknown>;
  };
};

function isOptionalOnlyPortFactory(
  value: unknown,
): value is DiscoveredPortProvider['provider'] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.provide !== 'function' ||
    typeof candidate.useFactory !== 'function' ||
    !Array.isArray(candidate.inject)
  ) {
    return false;
  }
  let hasPool = false;
  for (const dep of candidate.inject) {
    if (
      typeof dep !== 'object' ||
      dep === null ||
      (dep as { optional?: unknown }).optional !== true
    ) {
      return false;
    }
    if ((dep as { token?: unknown }).token === POSTGRES_POOL) {
      hasPool = true;
    }
  }
  return hasPool;
}

function discoverAllOptionalPortProviders(
  srcRoot: string,
): DiscoveredPortProvider[] {
  const files = walkTsFiles(srcRoot)
    .filter(
      (file) =>
        !file.endsWith('.spec.ts') &&
        !file.endsWith('.testing.ts') &&
        !file.replace(/\\/g, '/').includes('/testing/'),
    )
    .sort();
  const discovered: DiscoveredPortProvider[] = [];

  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    if (!/_PORT_PROVIDER\b/.test(text)) continue;
    const mod = require(file) as Record<string, unknown>;
    const relPath = path.relative(srcRoot, file).replace(/\\/g, '/');
    for (const [exportName, value] of Object.entries(mod)) {
      if (!exportName.endsWith('_PORT_PROVIDER')) continue;
      if (!isOptionalOnlyPortFactory(value)) continue;
      discovered.push({ exportName, relPath, provider: value });
    }
  }

  return discovered;
}

@Global()
@Module({
  providers: [{ provide: getConnectionToken(), useValue: {} }],
  exports: [getConnectionToken()],
})
class FakeConnectionModule {}

abstract class SmokeStorePort {
  abstract ok(): boolean;
}
class FakeMongoSmokeStore extends SmokeStorePort {
  ok(): boolean {
    return false;
  }
}
class FakePgSmokeStore extends SmokeStorePort {
  constructor(readonly pool: Pool) {
    super();
  }
  ok(): boolean {
    return true;
  }
}

describeLive(
  'Stage 2 exit boot & readiness smoke on PostgreSQL 19 (#6424)',
  () => {
    jest.setTimeout(180_000);
    let server: TestPostgres;
    let schemaPool: Pool;
    let schema: string;
    let postgresUrl = '';
    let saved: EnvSnapshot;

    beforeAll(async () => {
      saved = snapshotEnv();
      server = await startTestPostgres();
      schema = await server.createSchema('stage2boot');
      schemaPool = server.newPool(6);
      await applyAllMigrations(schemaPool, schema);

      const probe = server.newPool(1);
      try {
        postgresUrl = checkedUrl(probe);
      } finally {
        await probe.end().catch(() => undefined);
      }
    });

    afterAll(async () => {
      restoreEnv(saved);
      await server?.stop();
    });

    beforeEach(() => {
      restoreEnv(saved);
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = postgresUrl;
      process.env.NODE_ENV = 'test';
      delete process.env.RAILWAY_ENVIRONMENT;
      delete process.env.RAILWAY_ENVIRONMENT_NAME;
      delete process.env.POSTGRES_PRODUCTION_ENABLED;
      delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      delete process.env.PGOPTIONS;
      delete process.env.PGREPLICATION;
      delete process.env.PGBINARY;
      delete process.env.PGCLIENT_ENCODING;
      delete process.env.PGSSLNEGOTIATION;
    });

    afterEach(() => {
      restoreEnv(saved);
      jest.restoreAllMocks();
    });

    it('boots DataAccessModule + bootstrap preflight on DATA_STORE=postgres, pings PG19, enforces Stage 4 gate, and shuts down cleanly', async () => {
      jest.spyOn(Logger, 'log').mockImplementation(() => undefined);
      jest.spyOn(Logger, 'warn').mockImplementation(() => undefined);

      expect(() => runBootstrapPreflight()).not.toThrow();

      process.env.NODE_ENV = 'production';
      expect(() => resolveDataStoreConfig(process.env)).toThrow(
        /POSTGRES_PRODUCTION_ENABLED/,
      );
      process.env.POSTGRES_PRODUCTION_ENABLED = '1';
      expect(resolveDataStoreConfig(process.env).store).toBe('postgres');
      process.env.NODE_ENV = 'test';
      delete process.env.POSTGRES_PRODUCTION_ENABLED;

      const constructed: pg.Pool[] = [];
      const Actual = pg.Pool;
      jest.spyOn(pg, 'Pool').mockImplementation((config?: pg.PoolConfig) => {
        const pool = new Actual(config);
        constructed.push(pool);
        return pool;
      });

      const pgRef = await Test.createTestingModule({
        imports: [DataAccessModule],
      }).compile();
      const pgPool = pgRef.get<Pool | null>(POSTGRES_POOL);
      expect(pgPool).not.toBeNull();
      expect(constructed).toEqual([pgPool]);
      const endSpy = jest.spyOn(pgPool!, 'end');
      await pgRef.close();
      expect(endSpy).toHaveBeenCalledTimes(1);

      const ping = await schemaPool.query<{ ok: number }>('SELECT 1 AS ok');
      expect(ping.rows).toEqual([{ ok: 1 }]);

      const tables = await schemaPool.query<{ count: string }>(
        `SELECT count(*)::text AS count
       FROM information_schema.tables
       WHERE table_schema = $1 AND table_type = 'BASE TABLE'`,
        [schema],
      );
      expect(Number(tables.rows[0].count)).toBeGreaterThanOrEqual(50);

      process.env.DATA_STORE = 'mongo';
      delete process.env.POSTGRES_URL;
      const mongoRef = await Test.createTestingModule({
        imports: [DataAccessModule],
      }).compile();
      expect(mongoRef.get<Pool | null>(POSTGRES_POOL)).toBeNull();
      await expect(mongoRef.close()).resolves.toBeUndefined();
    });

    it('boots all pure non-Mongoose runtime modules without MONGO_URI, sweeps migrated PG19 TTL tables, and fails closed without POSTGRES_POOL', async () => {
      delete process.env.MONGO_URI;

      const sweepRef = await Test.createTestingModule({
        imports: [PostgresExpirySweepModule, ShutdownModule, EmailModule],
      }).compile();
      try {
        const sweepService = sweepRef.get(PostgresExpirySweepService);
        const sweepCron = sweepRef.get(PostgresExpirySweepCron);
        expect(sweepService).toBeInstanceOf(PostgresExpirySweepService);
        expect(sweepCron).toBeInstanceOf(PostgresExpirySweepCron);

        await schemaPool.query(
          `INSERT INTO "${schema}".tracking_taps (id, expires_at)
         VALUES ('642400000000000000000001', '2026-01-01T00:00:00.000Z'::timestamptz),
                ('642400000000000000000002', '2099-01-01T00:00:00.000Z'::timestamptz)`,
        );
        const summary = await sweepService.sweepAll(
          schemaPool,
          new Date('2026-12-07T12:00:00.000Z'),
          { schema },
        );
        expect(summary.failedRules).toBe(0);
        expect(summary.results).toHaveLength(PG_EXPIRY_RULES.length);
        expect(summary.totalDeleted).toBe(1);

        const remaining = await schemaPool.query<{ id: string }>(
          `SELECT id FROM "${schema}".tracking_taps ORDER BY id`,
        );
        expect(remaining.rows.map((r) => r.id)).toEqual([
          '642400000000000000000002',
        ]);

        process.env.CRON_ENABLED = 'false';
        await expect(sweepCron.run()).resolves.toBeUndefined();
      } finally {
        await sweepRef.close();
      }

      // RevenueCatConfigurationModule has no MongooseModule.forFeature, yet
      // createStorePortProvider eagerly injects MongoGoGoPassIndexReadinessAdapter
      // (@InjectConnection), so Stage 2 still requires DatabaseConnection in DI.
      const rcPool = server.newPool(2);
      const rcRef = await Test.createTestingModule({
        imports: [FakeConnectionModule, RevenueCatConfigurationModule],
      })
        .overrideProvider(POSTGRES_POOL)
        .useValue(rcPool)
        .compile();
      try {
        expect(rcRef.get(GoGoPassIndexReadinessPort)).toBeInstanceOf(
          PostgresGoGoPassIndexReadinessAdapter,
        );
      } finally {
        await rcRef.close();
      }

      await expect(
        Test.createTestingModule({
          imports: [FakeConnectionModule, RevenueCatConfigurationModule],
        })
          .overrideProvider(POSTGRES_POOL)
          .useValue(null)
          .compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    });

    it('keeps /health pure liveness under DATA_STORE=postgres and preserves fail-closed readiness behavior', async () => {
      const controllerRef = await Test.createTestingModule({
        controllers: [AppController],
        providers: [
          AppService,
          {
            provide: getConnectionToken(),
            useValue: { db: undefined },
          },
        ],
      }).compile();
      try {
        const controller = controllerRef.get(AppController);
        expect(controller.getHealth()).toEqual({ status: 'ok' });
        await expect(controller.getReadiness()).rejects.toThrow();
      } finally {
        await controllerRef.close();
      }
    });

    it('boots every zero-Mongoose FactoryProvider port under DATA_STORE=postgres, fails closed without POSTGRES_POOL, and executes live PG19 queries', async () => {
      delete process.env.MONGO_URI;

      const moduleRef = await Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: schemaPool },
          ...ZERO_MONGOOSE_FACTORY_PROVIDERS.map((entry) => entry.provider),
        ],
      }).compile();
      try {
        for (const entry of ZERO_MONGOOSE_FACTORY_PROVIDERS) {
          expect(moduleRef.get(entry.port)).toBeInstanceOf(
            entry.postgresAdapter,
          );
        }
      } finally {
        await moduleRef.close();
      }

      for (const entry of ZERO_MONGOOSE_FACTORY_PROVIDERS) {
        await expect(
          Test.createTestingModule({
            providers: [
              { provide: POSTGRES_POOL, useValue: null },
              entry.provider,
            ],
          }).compile(),
        ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
      }

      // Live queries across migrated 0001..0052 tables through concrete PG adapters
      const indexReadiness = new PostgresGoGoPassIndexReadinessAdapter(
        schemaPool,
        schema,
      );
      const userIndexes = await indexReadiness.listIndexes('users');
      expect(userIndexes).not.toBe('missing');
      expect(
        (userIndexes as Array<{ name: string }>).some(
          (idx) => idx.name === 'uniq_user_revenuecat_app_user_id',
        ),
      ).toBe(true);

      const schedulerLock = new PostgresSchedulerLockAdapter(
        schemaPool,
        schema,
      );
      await expect(
        schedulerLock.recordExists('stage2-boot-probe', 2_000),
      ).resolves.toBe(false);

      const categories = new PostgresBrandCategoryListAdapter(
        schemaPool,
        schema,
      );
      await expect(categories.findListedCategories()).resolves.toEqual([]);

      const adminClaim = new PostgresAdminMyCashbackClaimAdapter(
        schemaPool,
        schema,
      );
      await expect(
        adminClaim.findAccountsByPhone(['+66800000001'], 5),
      ).resolves.toEqual([]);

      const txPort = new PostgresTransactionAdapter(schemaPool);
      const txResult = await txPort.run((tx) =>
        postgresExecutorOf(tx).query<{ ok: number }>(pgSql`SELECT 1 AS ok`),
      );
      expect(txResult).toEqual([{ ok: 1 }]);

      const referralReconcileClient =
        await postgresTransactionClient.open(schemaPool);
      const referralReconcile = new PostgresReferralReconcileAdapter(
        referralReconcileClient,
        schema,
      );
      await expect(
        referralReconcile.findConvertedVisitsWithReferralCode(5),
      ).resolves.toEqual([]);
    });

    it('boots ALL discovered optional-inject *_PORT_PROVIDER FactoryProviders across apps/api/src without MONGO_URI and fails closed on missing POSTGRES_POOL', async () => {
      delete process.env.MONGO_URI;
      const srcRoot = path.resolve(__dirname, '../..');
      const discovered = discoverAllOptionalPortProviders(srcRoot);
      expect(discovered.length).toBeGreaterThanOrEqual(130);

      const moduleRef = await Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: schemaPool },
          ...discovered.map((entry) => entry.provider as Provider),
        ],
      }).compile();
      try {
        for (const entry of discovered) {
          const resolved = moduleRef.get(entry.provider.provide as never);
          expect(resolved).toBeDefined();
          const ctorName =
            (resolved as { constructor?: { name?: string } })?.constructor
              ?.name ?? '';
          expect(ctorName).toMatch(/Postgres/);
          expect(ctorName).not.toMatch(/Mongo/);
        }
      } finally {
        await moduleRef.close();
      }

      for (const entry of discovered) {
        await expect(
          Test.createTestingModule({
            providers: [
              { provide: POSTGRES_POOL, useValue: null },
              entry.provider as Provider,
            ],
          }).compile(),
        ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
      }
    });

    it('boots TRANSACTION_MODULES and createStorePortProvider fail-closed under DATA_STORE=postgres', async () => {
      const txRef = await compileTransactionModules();
      try {
        const ports = TRANSACTION_MODULES.map((mod) =>
          txRef.select(mod).get(TransactionPort),
        );
        for (const port of ports) {
          expect(port).toBeInstanceOf(PostgresTransactionAdapter);
        }
      } finally {
        await txRef.close();
      }

      await expect(
        compileTransactionModules((builder) =>
          builder.overrideProvider(POSTGRES_POOL).useValue(null),
        ),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);

      const storeProviders = createStorePortProvider(
        SmokeStorePort,
        FakeMongoSmokeStore,
        (pool) => new FakePgSmokeStore(pool),
      );
      const okRef = await Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: schemaPool },
          ...storeProviders,
        ],
      }).compile();
      expect(okRef.get(SmokeStorePort).ok()).toBe(true);
      await okRef.close();

      await expect(
        Test.createTestingModule({
          providers: [
            { provide: POSTGRES_POOL, useValue: null },
            ...storeProviders,
          ],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    });

    it('measures and reports Stage 2 DI Postgres readiness across every module in apps/api/src', () => {
      const srcRoot = path.resolve(__dirname, '../..');
      const allTs = walkTsFiles(srcRoot);
      const moduleFiles = allTs
        .filter((file) => file.endsWith('.module.ts'))
        .sort();
      const adapterFiles = allTs.filter((file) =>
        file.endsWith('.postgres.adapter.ts'),
      );
      const optionalPortProviders = discoverAllOptionalPortProviders(srcRoot);

      const pureZeroMongoose: string[] = [];
      const noForFeatureYetMongoDeps: string[] = [];
      const dualStore: string[] = [];
      const mongoOnly: string[] = [];
      const testHelperModules: string[] = [];
      let createStoreBindings = 0;

      const TRANSITIVE_MONGO_DEP_MODULES = new Set([
        'auth/rate-limit-shared.module.ts',
        'customer-billing/revenuecat-configuration.module.ts',
        'google-drive/google-drive.module.ts',
        'notification/welcome-email.module.ts',
        'withdraw/payout-shadow-histogram.module.ts',
      ]);

      for (const file of moduleFiles) {
        const rawText = readFileSync(file, 'utf8');
        const text = stripTsComments(rawText);
        const rel = path.relative(srcRoot, file).replace(/\\/g, '/');
        if (rel.includes('/testing/')) {
          testHelperModules.push(rel);
          continue;
        }
        const usesMongoose =
          text.includes('MongooseModule.forFeature') ||
          text.includes('MongooseModule.forRoot') ||
          text.includes('InjectConnection');
        const usesDataAccess =
          text.includes('DataAccessModule') ||
          text.includes('createStorePortProvider') ||
          /_PORT_PROVIDER\b/.test(text);

        createStoreBindings += (text.match(/createStorePortProvider\(/g) ?? [])
          .length;

        if (!usesMongoose) {
          if (TRANSITIVE_MONGO_DEP_MODULES.has(rel)) {
            noForFeatureYetMongoDeps.push(rel);
          } else {
            pureZeroMongoose.push(rel);
          }
        } else if (usesDataAccess) {
          dualStore.push(rel);
        } else {
          mongoOnly.push(rel);
        }
      }

      const report = {
        totalModules: moduleFiles.length,
        pureZeroMongooseModules: pureZeroMongoose,
        noForFeatureYetMongoDeps,
        dualStoreWithForFeatureCount: dualStore.length,
        mongoOnlyModules: mongoOnly,
        testHelperModules,
        postgresAdapterCount: adapterFiles.length,
        createStorePortProviderBindings: createStoreBindings,
        zeroMongooseFactoryProvidersTested: optionalPortProviders.length,
        note: 'Stage 2 complete on dual-store wiring (100% of active feature modules behind data-access ports); AppModule is now dual-store (DataAccessModule, Postgres /health/ready, and a dormant zero-socket Mongoose connection in Postgres mode) while MongooseModule.forFeature stays until Stage 4 cleanup.',
      };
      console.info(
        '[stage2-boot-smoke] readiness summary:',
        JSON.stringify(report),
      );

      expect(pureZeroMongoose).toEqual(
        expect.arrayContaining([
          'data-access/data-access.module.ts',
          'data-access/postgres/expiry-sweep/postgres-expiry-sweep.module.ts',
          'common/shutdown/shutdown.module.ts',
          'email/email.module.ts',
        ]),
      );
      expect(pureZeroMongoose.length).toBeGreaterThanOrEqual(4);
      expect(dualStore.length).toBeGreaterThanOrEqual(75);
      expect(adapterFiles.length).toBeGreaterThanOrEqual(260);
      expect(optionalPortProviders.length).toBeGreaterThanOrEqual(130);
      expect(mongoOnly).toEqual([]);
    });
  },
);
