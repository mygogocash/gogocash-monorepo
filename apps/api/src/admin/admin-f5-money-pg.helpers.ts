import { Module, type Provider, type Type } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { insertPgAdminActivityEvent } from 'src/admin/admin-f5-pg-recording-kit';
import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { AdminBannersPort } from 'src/admin/admin-banners.port';
import { PostgresAdminBannersAdapter } from 'src/admin/admin-banners.postgres.adapter';
import { AdminCategoryPort } from 'src/admin/admin-category.port';
import { PostgresAdminCategoryAdapter } from 'src/admin/admin-category.postgres.adapter';
import { AdminConversionPort } from 'src/admin/admin-conversion.port';
import { PostgresAdminConversionAdapter } from 'src/admin/admin-conversion.postgres.adapter';
import { AdminController } from 'src/admin/admin.controller';
import { AdminCuratedListsPort } from 'src/admin/admin-curated-lists.port';
import { PostgresAdminCuratedListsAdapter } from 'src/admin/admin-curated-lists.postgres.adapter';
import { AdminDeepLinkListPort } from 'src/admin/admin-deep-link-list.port';
import { PostgresAdminDeepLinkListAdapter } from 'src/admin/admin-deep-link-list.postgres.adapter';
import { AdminInviteService } from 'src/admin/admin-invite.service';
import { AdminMoneyPort } from 'src/admin/admin-money.port';
import { PostgresAdminMoneyAdapter } from 'src/admin/admin-money.postgres.adapter';
import { AdminMyCashbackUsersPort } from 'src/admin/admin-mycashback-users.port';
import { PostgresAdminMyCashbackUsersAdapter } from 'src/admin/admin-mycashback-users.postgres.adapter';
import { AdminOfferReviewPort } from 'src/admin/admin-offer-review.port';
import { PostgresAdminOfferReviewAdapter } from 'src/admin/admin-offer-review.postgres.adapter';
import { AdminOfferSavePort } from 'src/admin/admin-offer-save.port';
import { PostgresAdminOfferSaveAdapter } from 'src/admin/admin-offer-save.postgres.adapter';
import { AdminService } from 'src/admin/admin.service';
import { AdminTopBrandsPort } from 'src/admin/admin-top-brands.port';
import { PostgresAdminTopBrandsAdapter } from 'src/admin/admin-top-brands.postgres.adapter';
import { AdminWithdrawPort } from 'src/admin/admin-withdraw.port';
import { PostgresAdminWithdrawAdapter } from 'src/admin/admin-withdraw.postgres.adapter';
import { ClosedBetaInviteService } from 'src/admin/closed-beta-invite.service';
import { AdminMyCashbackClaimService } from 'src/admin/mycashback-claim/admin-mycashback-claim.service';
import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { AdminSessionService } from 'src/admin/session/admin-session.service';
import { AdminAccountsPort } from 'src/admin/user-admin/admin-accounts.port';
import { PostgresAdminAccountsAdapter } from 'src/admin/user-admin/admin-accounts.postgres.adapter';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { UserAdminService } from 'src/admin/user-admin/user-admin-service';
import { CountriesModule } from 'src/countries/countries.module';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { DirectPgTransactionAdapter } from 'src/data-access/postgres/pg-sql';
import { TransactionPort } from 'src/data-access/transaction.port';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { InvolveService } from 'src/involve/involve.service';
import { MediaModule } from 'src/media/media.module';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { CategoryIntegrityModule } from 'src/policy/category-integrity.module';
import { ProgrammeRulesPort } from 'src/programme-rules/programme-rules.port';
import { PostgresProgrammeRulesAdapter } from 'src/programme-rules/programme-rules.postgres.adapter';
import { ProgrammeRulesService } from 'src/programme-rules/programme-rules.service';
import { UserService } from 'src/user/user.service';
import { JobService } from 'src/withdraw/cronjob/job.service';

type Row = Record<string, unknown>;

const LIFECYCLE = new Set([
  'onModuleInit',
  'onApplicationBootstrap',
  'onModuleDestroy',
  'beforeApplicationShutdown',
  'onApplicationShutdown',
  'then',
  'constructor',
  'toJSON',
]);

function refusingPgStandIn(name: string): object {
  return new Proxy(
    {},
    {
      get(_target, key) {
        if (typeof key !== 'string' || LIFECYCLE.has(key)) return undefined;
        return () => {
          throw new Error(
            `${name}.${key} is a stand-in in this recorded spec: no route calls it`,
          );
        };
      },
    },
  );
}

const refusing = (token: Type<unknown>, name: string): Provider => ({
  provide: token,
  useValue: refusingPgStandIn(name),
});

export function createAdminMoneyPgRecordedModule(
  extraImports: Array<Type<unknown>> = [],
  extraProviders: Provider[] = [],
): Type<unknown> {
  @Module({
    imports: [
      AdminGuardAccountsModule,
      AdminScopeModule,
      AdminActivityModule,
      AdminRoleModule,
      CategoryIntegrityModule,
      CountriesModule,
      MediaModule,
      ...extraImports,
    ],
    controllers: [AdminController],
    providers: [
      AdminService,
      {
        provide: AdminBannersPort,
        inject: [POSTGRES_POOL],
        useFactory: (pool: Pool) => new PostgresAdminBannersAdapter(pool),
      },
      {
        provide: AdminCategoryPort,
        inject: [POSTGRES_POOL],
        useFactory: (pool: Pool) => new PostgresAdminCategoryAdapter(pool),
      },
      {
        provide: AdminConversionPort,
        inject: [POSTGRES_POOL],
        useFactory: (pool: Pool) => new PostgresAdminConversionAdapter(pool),
      },
      {
        provide: AdminCuratedListsPort,
        inject: [POSTGRES_POOL],
        useFactory: (pool: Pool) => new PostgresAdminCuratedListsAdapter(pool),
      },
      {
        provide: AdminDeepLinkListPort,
        inject: [POSTGRES_POOL],
        useFactory: (pool: Pool) => new PostgresAdminDeepLinkListAdapter(pool),
      },
      {
        provide: AdminMoneyPort,
        inject: [POSTGRES_POOL],
        useFactory: (pool: Pool) => new PostgresAdminMoneyAdapter(pool),
      },
      {
        provide: AdminMyCashbackUsersPort,
        inject: [POSTGRES_POOL],
        useFactory: (pool: Pool) =>
          new PostgresAdminMyCashbackUsersAdapter(pool),
      },
      {
        provide: AdminOfferReviewPort,
        inject: [POSTGRES_POOL],
        useFactory: (pool: Pool) => new PostgresAdminOfferReviewAdapter(pool),
      },
      {
        provide: AdminOfferSavePort,
        inject: [POSTGRES_POOL],
        useFactory: (pool: Pool) => new PostgresAdminOfferSaveAdapter(pool),
      },
      {
        provide: AdminTopBrandsPort,
        inject: [POSTGRES_POOL],
        useFactory: (pool: Pool) => new PostgresAdminTopBrandsAdapter(pool),
      },
      {
        provide: AdminWithdrawPort,
        inject: [POSTGRES_POOL],
        useFactory: (pool: Pool) => new PostgresAdminWithdrawAdapter(pool),
      },
      {
        provide: AdminAccountsPort,
        inject: [POSTGRES_POOL],
        useFactory: (pool: Pool) => new PostgresAdminAccountsAdapter(pool),
      },
      {
        provide: TransactionPort,
        inject: [POSTGRES_POOL],
        useFactory: (pool: Pool) => new DirectPgTransactionAdapter(pool),
      },
      RolesGuard,
      ProgrammeRulesService,
      {
        provide: ProgrammeRulesPort,
        inject: [POSTGRES_POOL],
        useFactory: (pool: Pool) => new PostgresProgrammeRulesAdapter(pool),
      },
      refusing(OpsAlertService, 'OpsAlertService'),
      refusing(UserAdminService, 'UserAdminService'),
      refusing(AdminInviteService, 'AdminInviteService'),
      refusing(ClosedBetaInviteService, 'ClosedBetaInviteService'),
      refusing(AdminSessionService, 'AdminSessionService'),
      refusing(AdminMyCashbackClaimService, 'AdminMyCashbackClaimService'),
      refusing(InvolveService, 'InvolveService'),
      refusing(ConversionIngestService, 'ConversionIngestService'),
      refusing(UserService, 'UserService'),
      refusing(JobService, 'JobService'),
      ...extraProviders,
    ],
  })
  class AdminMoneyPgRecordedModule {}
  return AdminMoneyPgRecordedModule;
}

function hexOf(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  return String(value).toLowerCase();
}

function isoOrNull(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return null;
}

function encodeFeeField(
  row: Row,
  key: string,
): {
  val: string | null;
  stored: boolean | null;
  kind: string | null;
  raw: string | null;
} {
  if (!(key in row)) return { val: null, stored: null, kind: null, raw: null };
  const v = row[key];
  if (v === undefined)
    return { val: null, stored: null, kind: null, raw: null };
  if (v === null) return { val: null, stored: true, kind: 'null', raw: null };
  if (typeof v === 'number') {
    return {
      val: Number.isFinite(v) ? String(v) : null,
      stored: true,
      kind: 'number',
      raw: Number.isFinite(v) ? null : JSON.stringify(String(v)),
    };
  }
  if (typeof v === 'string') {
    return { val: null, stored: true, kind: 'text', raw: v };
  }
  return { val: null, stored: true, kind: 'json', raw: JSON.stringify(v) };
}

const FEE_KNOWN_KEYS = new Set([
  '_id',
  'system',
  'store',
  'minimum_withdraw',
  'minimum_withdraw_thb',
  'minimum_withdraw_usd',
  'fee_withdraw_thb',
  'fee_withdraw_usd',
  'max_cap',
  'withdraw_regions',
  'global_max_cap_mode',
  'global_max_cap_percent',
  'global_max_cap_amount',
  'global_max_cap_currency',
  'global_withdraw_fee',
  'global_minimum_withdraw',
  'global_withdraw_currency',
  'withdraw_processing_days_min',
  'withdraw_processing_days_max',
  'referral_bonus_percent',
  'createdAt',
  'updatedAt',
  '__v',
]);

export async function seedPgMoneyFeeRates(
  pool: Pool,
  schema: string,
  rows: readonly Row[],
): Promise<void> {
  await pool.query(`TRUNCATE "${schema}".fee_rates CASCADE`);
  for (const row of rows) {
    const sys = encodeFeeField(row, 'system');
    const str = encodeFeeField(row, 'store');
    const minW = encodeFeeField(row, 'minimum_withdraw');
    const minThb = encodeFeeField(row, 'minimum_withdraw_thb');
    const minUsd = encodeFeeField(row, 'minimum_withdraw_usd');
    const feeThb = encodeFeeField(row, 'fee_withdraw_thb');
    const feeUsd = encodeFeeField(row, 'fee_withdraw_usd');
    const maxCap = encodeFeeField(row, 'max_cap');
    const gCapPct = encodeFeeField(row, 'global_max_cap_percent');
    const gCapAmt = encodeFeeField(row, 'global_max_cap_amount');
    const gFee = encodeFeeField(row, 'global_withdraw_fee');
    const gMin = encodeFeeField(row, 'global_minimum_withdraw');
    const refPct = encodeFeeField(row, 'referral_bonus_percent');

    const extra: Row = {};
    for (const [k, v] of Object.entries(row)) {
      if (!FEE_KNOWN_KEYS.has(k) && v !== undefined) {
        extra[k] = v;
      }
    }
    if (
      typeof row.withdraw_processing_days_min === 'string' &&
      !/^\d+$/.test(row.withdraw_processing_days_min)
    ) {
      extra.withdraw_processing_days_min = row.withdraw_processing_days_min;
    }
    if (
      typeof row.withdraw_processing_days_max === 'string' &&
      !/^\d+$/.test(row.withdraw_processing_days_max)
    ) {
      extra.withdraw_processing_days_max = row.withdraw_processing_days_max;
    }

    await pool.query(
      `INSERT INTO "${schema}".fee_rates (
         id,
         system, system_stored, system_kind, system_raw,
         store, store_kind, store_raw,
         minimum_withdraw, minimum_withdraw_kind, minimum_withdraw_raw,
         minimum_withdraw_thb, minimum_withdraw_thb_kind, minimum_withdraw_thb_raw,
         minimum_withdraw_usd, minimum_withdraw_usd_kind, minimum_withdraw_usd_raw,
         fee_withdraw_thb, fee_withdraw_thb_kind, fee_withdraw_thb_raw,
         fee_withdraw_usd, fee_withdraw_usd_kind, fee_withdraw_usd_raw,
         max_cap, max_cap_stored, max_cap_kind, max_cap_raw,
         withdraw_regions,
         global_max_cap_mode,
         global_max_cap_percent, global_max_cap_percent_kind, global_max_cap_percent_raw,
         global_max_cap_amount, global_max_cap_amount_kind, global_max_cap_amount_raw,
         global_max_cap_currency,
         global_withdraw_fee, global_withdraw_fee_kind, global_withdraw_fee_raw,
         global_minimum_withdraw, global_minimum_withdraw_kind, global_minimum_withdraw_raw,
         global_withdraw_currency,
         withdraw_processing_days_min, withdraw_processing_days_max,
         referral_bonus_percent, referral_bonus_percent_stored, referral_bonus_percent_kind, referral_bonus_percent_raw,
         extra, created_at, updated_at
       ) VALUES (
         $1,
         $2::numeric, $3, $4, $5,
         $6::numeric, $7, $8,
         $9::numeric, $10, $11,
         $12::numeric, $13, $14,
         $15::numeric, $16, $17,
         $18::numeric, $19, $20,
         $21::numeric, $22, $23,
         $24::numeric, $25, $26, $27,
         $28::jsonb,
         $29,
         $30::numeric, $31, $32,
         $33::numeric, $34, $35,
         $36,
         $37::numeric, $38, $39,
         $40::numeric, $41, $42,
         $43,
         $44, $45,
         $46::numeric, $47, $48, $49,
         $50::jsonb, $51::timestamptz, $52::timestamptz
       )`,
      [
        hexOf(row._id),
        sys.val,
        sys.stored,
        sys.kind,
        sys.raw,
        str.val,
        str.kind,
        str.raw,
        minW.val,
        minW.kind,
        minW.raw,
        minThb.val,
        minThb.kind,
        minThb.raw,
        minUsd.val,
        minUsd.kind,
        minUsd.raw,
        feeThb.val,
        feeThb.kind,
        feeThb.raw,
        feeUsd.val,
        feeUsd.kind,
        feeUsd.raw,
        maxCap.val,
        maxCap.stored,
        maxCap.kind,
        maxCap.raw,
        row.withdraw_regions !== undefined
          ? JSON.stringify(row.withdraw_regions)
          : null,
        row.global_max_cap_mode ?? null,
        gCapPct.val,
        gCapPct.kind,
        gCapPct.raw,
        gCapAmt.val,
        gCapAmt.kind,
        gCapAmt.raw,
        row.global_max_cap_currency ?? null,
        gFee.val,
        gFee.kind,
        gFee.raw,
        gMin.val,
        gMin.kind,
        gMin.raw,
        row.global_withdraw_currency ?? null,
        typeof row.withdraw_processing_days_min === 'number'
          ? row.withdraw_processing_days_min
          : typeof row.withdraw_processing_days_min === 'string' &&
              /^\d+$/.test(row.withdraw_processing_days_min)
            ? Number(row.withdraw_processing_days_min)
            : null,
        typeof row.withdraw_processing_days_max === 'number'
          ? row.withdraw_processing_days_max
          : typeof row.withdraw_processing_days_max === 'string' &&
              /^\d+$/.test(row.withdraw_processing_days_max)
            ? Number(row.withdraw_processing_days_max)
            : null,
        refPct.val,
        refPct.stored,
        refPct.kind,
        refPct.raw,
        JSON.stringify(extra),
        isoOrNull(row.createdAt),
        isoOrNull(row.updatedAt),
      ],
    );
  }
}

export async function seedPgMoneyBrandTermsVersions(
  pool: Pool,
  schema: string,
  rows: readonly Row[],
): Promise<void> {
  await pool.query(`TRUNCATE "${schema}".brand_terms_versions CASCADE`);
  for (const row of rows) {
    await pool.query(
      `INSERT INTO "${schema}".brand_terms_versions (
         id, scope, effective_from, effective_from_kind, before, after, recorded_at, version
       ) VALUES ($1, $2, $3::timestamptz, $4, $5::jsonb, $6::jsonb, $7::timestamptz, $8)`,
      [
        hexOf(row._id),
        row.scope,
        isoOrNull(row.effective_from),
        row.effective_from instanceof Date ? 'date' : null,
        JSON.stringify(row.before ?? {}),
        JSON.stringify(row.after ?? {}),
        isoOrNull(row.recorded_at ?? row.createdAt),
        typeof row.__v === 'number' ? row.__v : 0,
      ],
    );
  }
}

let moneyConvSeq = 0;

export async function insertPgMoneyConversionRow(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  moneyConvSeq += 1;
  const absent: string[] = [];
  const nullKeys: string[] = [];
  for (const key of [
    'conversion_id',
    'offer_id',
    'offer_name',
    'merchant_id',
    'sale_amount',
    'currency',
    'payout',
    'base_payout',
    'bonus_payout',
    'datetime_conversion',
    'conversion_status',
    'market',
    'source',
    'conversion_status',
  ]) {
    if (!(key in row) || row[key] === undefined) {
      absent.push(key);
    } else if (row[key] === null) {
      nullKeys.push(key);
    }
  }
  const convIdNumeric =
    typeof row.conversion_id === 'number'
      ? row.conversion_id
      : -20000 - moneyConvSeq;
  const convIdKind =
    row.conversion_id === undefined
      ? null
      : row.conversion_id === null
        ? 'null'
        : typeof row.conversion_id === 'number'
          ? 'number'
          : 'string';
  const convIdRaw =
    row.conversion_id !== undefined && typeof row.conversion_id !== 'number'
      ? JSON.stringify(row.conversion_id)
      : null;
  const dtIso = isoOrNull(row.datetime_conversion);
  const dtKind =
    row.datetime_conversion === undefined
      ? null
      : row.datetime_conversion === null
        ? 'null'
        : row.datetime_conversion instanceof Date
          ? 'date'
          : 'string';
  const dtRaw =
    row.datetime_conversion !== undefined &&
    !(row.datetime_conversion instanceof Date)
      ? JSON.stringify(row.datetime_conversion)
      : null;

  const extra: Row = {};
  for (const extraKey of [
    'payoutNew',
    'release_refused_reason',
    'original_conversion_status',
    'catalog_policy_resolved',
  ]) {
    if (extraKey in row && row[extraKey] !== undefined) {
      extra[extraKey] = row[extraKey];
    }
  }

  const payoutNumeric =
    typeof row.payout === 'number' && Number.isFinite(row.payout)
      ? String(row.payout)
      : '0';
  const payoutRaw =
    row.payout !== undefined &&
    !(typeof row.payout === 'number' && Number.isFinite(row.payout))
      ? JSON.stringify(row.payout)
      : null;
  const saleNumeric =
    typeof row.sale_amount === 'number' && Number.isFinite(row.sale_amount)
      ? String(row.sale_amount)
      : '0';
  const saleRaw =
    row.sale_amount !== undefined &&
    !(typeof row.sale_amount === 'number' && Number.isFinite(row.sale_amount))
      ? JSON.stringify(row.sale_amount)
      : null;
  const isValidHexUserId =
    row.user_id instanceof Types.ObjectId ||
    (typeof row.user_id === 'string' && /^[0-9a-f]{24}$/i.test(row.user_id));
  const userIdKind =
    row.user_id === undefined
      ? 'absent'
      : row.user_id === null
        ? 'null'
        : typeof row.user_id === 'string'
          ? 'string'
          : 'objectId';
  const userIdVal = isValidHexUserId ? hexOf(row.user_id) : null;
  const userIdRaw =
    row.user_id !== undefined && row.user_id !== null && !isValidHexUserId
      ? JSON.stringify(row.user_id)
      : null;

  await pool.query(
    `INSERT INTO "${schema}".conversions (
         id, conversion_id, conversion_id_kind, conversion_id_raw,
         provider_conversion_id, offer_id, catalog_offer_id, catalog_offer_source,
         catalog_max_cap, catalog_currency, catalog_policy_version,
         offer_name, merchant_id, user_id, user_id_kind, user_id_raw,
         adv_sub1, adv_sub2, adv_sub3, adv_sub4, adv_sub5,
         aff_sub1, aff_sub2, aff_sub3, aff_sub4, aff_sub5,
         conversion_status, partner_status, partner_paid_at, partner_approved_at,
         partner_reversal_open_at, partner_reversal_count,
         rejection_reason_type, source, market,
         datetime_conversion, datetime_conversion_kind, datetime_conversion_raw,
         currency, sale_amount, sale_amount_raw, payout, payout_raw, base_payout, bonus_payout,
         terms_fee_percent, terms_fee_percent_is_null, terms_max_cap, locked_cashback,
         upsize_window_matched, upsize_max_cap_snapshot,
         original_currency, original_sale_amount, original_payout,
         original_base_payout, original_bonus_payout,
         ingest_fx_rate, ingest_fx_at, ingest_fx_pending,
         ingest_fx_source, ingest_fx_bot_day, ingest_fx_last_good,
         flagged, flag_reason, hold_release, hold_keep,
         raw, created_at, updated_at,
         stored_absent_keys, stored_null_keys, extra
       ) VALUES (
         $1, $2, $3, $4::jsonb,
         $5, $6, $7, $8,
         $9::numeric, $10, $11,
         $12, $13, $14, $15, $16::jsonb,
         $17, $18, $19, $20, $21,
         $22, $23, $24, $25, $26,
         $27, $28, $29::timestamptz, $30::timestamptz,
         $31::timestamptz, $32,
         $33, $34, $35,
         $36::timestamptz, $37, $38::jsonb,
         $39, $40::numeric, $41::jsonb, $42::numeric, $43::jsonb, $44::numeric, $45::numeric,
         $46::numeric, $47, $48::numeric, $49::numeric,
         $50, $51::numeric,
         $52, $53::numeric, $54::numeric,
         $55::numeric, $56::numeric,
         $57::numeric, $58::timestamptz, $59,
         $60, $61, $62,
         $63, $64, $65::jsonb, $66::jsonb,
         $67::jsonb, $68::timestamptz, $69::timestamptz,
         $70::text[], $71::text[], $72::jsonb
       )`,
    [
      hexOf(row._id),
      convIdNumeric,
      convIdKind,
      convIdRaw,
      row.provider_conversion_id ?? null,
      typeof row.offer_id === 'number' ? row.offer_id : 1,
      typeof row.catalog_offer_id === 'number' ? row.catalog_offer_id : null,
      typeof row.catalog_offer_source === 'string'
        ? row.catalog_offer_source
        : null,
      row.catalog_max_cap != null ? String(row.catalog_max_cap) : null,
      typeof row.catalog_currency === 'string' ? row.catalog_currency : null,
      typeof row.catalog_policy_version === 'number'
        ? row.catalog_policy_version
        : null,
      typeof row.offer_name === 'string' ? row.offer_name : 'Offer',
      typeof row.merchant_id === 'number' ? row.merchant_id : 1,
      userIdVal,
      userIdKind,
      userIdRaw,
      row.adv_sub1 ?? null,
      row.adv_sub2 ?? null,
      row.adv_sub3 ?? null,
      row.adv_sub4 ?? null,
      row.adv_sub5 ?? null,
      row.aff_sub1 ?? null,
      row.aff_sub2 ?? null,
      row.aff_sub3 ?? null,
      row.aff_sub4 ?? null,
      row.aff_sub5 ?? null,
      typeof row.conversion_status === 'string' ? row.conversion_status : '',
      typeof row.partner_status === 'string' ? row.partner_status : null,
      isoOrNull(row.partner_paid_at),
      isoOrNull(row.partner_approved_at),
      isoOrNull(row.partner_reversal_open_at),
      typeof row.partner_reversal_count === 'number'
        ? row.partner_reversal_count
        : null,
      row.rejection_reason_type ?? null,
      row.source ?? null,
      row.market ?? null,
      dtIso ?? '1970-01-01T00:00:00.000Z',
      dtKind,
      dtRaw,
      typeof row.currency === 'string' ? row.currency : 'THB',
      saleNumeric,
      saleRaw,
      payoutNumeric,
      payoutRaw,
      typeof row.base_payout === 'number' ? String(row.base_payout) : null,
      typeof row.bonus_payout === 'number' ? String(row.bonus_payout) : null,
      typeof row.terms_fee_percent === 'number'
        ? String(row.terms_fee_percent)
        : null,
      row.terms_fee_percent === null ? true : null,
      typeof row.terms_max_cap === 'number' ? String(row.terms_max_cap) : null,
      typeof row.locked_cashback === 'number'
        ? String(row.locked_cashback)
        : null,
      typeof row.upsize_window_matched === 'boolean'
        ? row.upsize_window_matched
        : null,
      typeof row.upsize_max_cap_snapshot === 'number'
        ? String(row.upsize_max_cap_snapshot)
        : null,
      typeof row.original_currency === 'string' ? row.original_currency : null,
      typeof row.original_sale_amount === 'number'
        ? String(row.original_sale_amount)
        : null,
      typeof row.original_payout === 'number'
        ? String(row.original_payout)
        : null,
      typeof row.original_base_payout === 'number'
        ? String(row.original_base_payout)
        : null,
      typeof row.original_bonus_payout === 'number'
        ? String(row.original_bonus_payout)
        : null,
      typeof row.ingest_fx_rate === 'number'
        ? String(row.ingest_fx_rate)
        : null,
      isoOrNull(row.ingest_fx_at),
      typeof row.ingest_fx_pending === 'boolean' ? row.ingest_fx_pending : null,
      typeof row.ingest_fx_source === 'string' ? row.ingest_fx_source : null,
      typeof row.ingest_fx_bot_day === 'string' ? row.ingest_fx_bot_day : null,
      typeof row.ingest_fx_last_good === 'boolean'
        ? row.ingest_fx_last_good
        : null,
      typeof row.flagged === 'boolean' ? row.flagged : null,
      typeof row.flag_reason === 'string' ? row.flag_reason : null,
      row.hold_release !== undefined ? JSON.stringify(row.hold_release) : null,
      row.hold_keep !== undefined ? JSON.stringify(row.hold_keep) : null,
      row.raw !== undefined ? JSON.stringify(row.raw) : null,
      isoOrNull(row.createdAt),
      isoOrNull(row.updatedAt),
      absent,
      nullKeys,
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
    ],
  );
}

export async function seedPgMoneyConversions(
  pool: Pool,
  schema: string,
  rows: readonly Row[],
): Promise<void> {
  await pool.query(`TRUNCATE "${schema}".conversions CASCADE`);
  for (const row of rows) {
    await insertPgMoneyConversionRow(pool, schema, row);
  }
}

export async function seedPgMoneyMembers(
  pool: Pool,
  schema: string,
  rows: readonly Row[],
): Promise<void> {
  await pool.query(`TRUNCATE "${schema}".users CASCADE`);
  for (const row of rows) {
    const id = hexOf(row._id);
    await pool.query(
      `INSERT INTO "${schema}".users (
         id, id_firebase, email, username, phone, market,
         wallet_frozen, merged_into_user_id,
         credit_score, created_at, updated_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8,
         $9::numeric, $10::timestamptz, $11::timestamptz
       )`,
      [
        id,
        typeof row.id_firebase === 'string'
          ? row.id_firebase
          : `synthetic-firebase-${id}`,
        row.email ?? null,
        row.username ?? null,
        row.phone ?? null,
        'market' in row ? (row.market ?? null) : null,
        typeof row.wallet_frozen === 'boolean' ? row.wallet_frozen : null,
        row.merged_into_user_id != null ? hexOf(row.merged_into_user_id) : null,
        row.credit_score != null ? String(row.credit_score) : null,
        isoOrNull(row.createdAt),
        isoOrNull(row.updatedAt),
      ],
    );
  }
}

export async function seedPgMoneyWithdrawMethods(
  pool: Pool,
  schema: string,
  rows: readonly Row[],
): Promise<void> {
  await pool.query(`TRUNCATE "${schema}".withdraw_methods CASCADE`);
  for (const row of rows) {
    await pool.query(
      `INSERT INTO "${schema}".withdraw_methods (
         id, user_id, user_id_kind, account_no, bank_name, bank_code, account_name,
         created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $9::timestamptz)`,
      [
        hexOf(row._id),
        row.user_id != null ? hexOf(row.user_id) : null,
        row.user_id != null
          ? row.user_id instanceof Types.ObjectId
            ? 'objectid'
            : 'string'
          : null,
        typeof row.account_no === 'string' ? row.account_no : '',
        typeof row.bank_name === 'string' ? row.bank_name : '',
        typeof row.bank_code === 'string' ? row.bank_code : '',
        typeof row.account_name === 'string' ? row.account_name : '',
        isoOrNull(row.createdAt),
        isoOrNull(row.updatedAt),
      ],
    );
  }
}

export async function seedPgMoneyWithdraws(
  pool: Pool,
  schema: string,
  rows: readonly Row[],
): Promise<void> {
  await pool.query(`TRUNCATE "${schema}".withdraws CASCADE`);
  const KNOWN_WITHDRAW_KEYS = new Set([
    '_id',
    'address',
    'account_number',
    'account_name',
    'bank_name',
    'amount_total',
    'amount_net',
    'percent_fee',
    'status',
    'method',
    'tx_hash',
    'user_id',
    'conversion_id',
    'currency',
    'slip_file',
    'market',
    'mycashback_id',
    'mycashback_voided_at',
    'mycashback_void_reason',
    'parent_withdraw_id',
    'mycashback_companion_amount',
    'rate',
    'chain_record_attempts',
    'flagged',
    'rejection_reason',
    'payout_correction_fields',
    'payout_correction_note',
    'payout_correction_requested_at',
    'payout_correction_requested_by',
    'payout_correction_expires_at',
    'payout_correction_noticed_at',
    'payout_correction_reminded_at',
    'rejection_code',
    'withdraw_mode',
    'approved_by',
    'approved_at',
    'withdraw_fee_final',
    'coupon_id',
    'coupon_code',
    'returned_at',
    'returned_by',
    'return_reason',
    'return_evidence_file',
    'createdAt',
    'updatedAt',
    '__v',
  ]);

  for (const row of rows) {
    const nullKeys: string[] = [];
    const absentKeys: string[] = [];
    for (const key of KNOWN_WITHDRAW_KEYS) {
      if (key === '_id' || key === '__v') continue;
      if (!(key in row) || row[key] === undefined) {
        absentKeys.push(key);
      } else if (row[key] === null) {
        nullKeys.push(key);
      }
    }

    const userId = row.user_id;
    const userHex =
      userId instanceof Types.ObjectId
        ? userId.toHexString().toLowerCase()
        : typeof userId === 'string' && /^[0-9a-f]{24}$/i.test(userId)
          ? userId.toLowerCase()
          : null;
    const userKind =
      userId === undefined
        ? null
        : userId === null
          ? 'null'
          : userId instanceof Types.ObjectId
            ? 'objectid'
            : typeof userId === 'string'
              ? 'string'
              : 'json';
    const userRaw =
      userId !== undefined && !(userId instanceof Types.ObjectId)
        ? JSON.stringify(userId)
        : null;

    const parentId = row.parent_withdraw_id;
    const parentHex =
      parentId instanceof Types.ObjectId
        ? parentId.toHexString().toLowerCase()
        : typeof parentId === 'string' && /^[0-9a-f]{24}$/i.test(parentId)
          ? parentId.toLowerCase()
          : null;
    const parentKind =
      parentId === undefined
        ? null
        : parentId === null
          ? 'null'
          : parentId instanceof Types.ObjectId
            ? 'objectid'
            : typeof parentId === 'string'
              ? 'string'
              : 'json';
    const parentRaw =
      parentId !== undefined && !(parentId instanceof Types.ObjectId)
        ? JSON.stringify(parentId)
        : null;

    const extra: Row = {};
    for (const [k, v] of Object.entries(row)) {
      if (!KNOWN_WITHDRAW_KEYS.has(k) && v !== undefined) {
        extra[k] = v;
      }
    }

    await pool.query(
      `INSERT INTO "${schema}".withdraws (
         id, address, account_number, account_name, bank_name,
         amount_total, amount_total_raw,
         amount_net, amount_net_kind, amount_net_raw,
         percent_fee, percent_fee_raw,
         status, status_kind, status_raw,
         method, tx_hash,
         user_id, user_id_kind, user_id_raw,
         conversion_id, currency, slip_file, market, market_is_null,
         mycashback_id, mycashback_voided_at, mycashback_void_reason,
         parent_withdraw_id, parent_withdraw_id_kind, parent_withdraw_id_raw,
         mycashback_companion_amount, rate,
         chain_record_attempts, flagged,
         rejection_reason, payout_correction_fields, payout_correction_note,
         payout_correction_requested_at, payout_correction_requested_by,
         payout_correction_expires_at, payout_correction_noticed_at,
         payout_correction_reminded_at, rejection_code,
         withdraw_mode, approved_by, approved_at,
         withdraw_fee_final, coupon_id, coupon_code,
         returned_at, returned_by, return_reason, return_evidence_file,
         created_at, created_at_kind, updated_at,
         version, stored_null_keys, stored_absent_keys, extra
       ) VALUES (
         $1, $2, $3, $4, $5,
         $6::numeric, $7::jsonb,
         $8::numeric, $9, $10::jsonb,
         $11::numeric, $12::jsonb,
         $13, $14, $15::jsonb,
         $16, $17,
         $18, $19, $20::jsonb,
         $21::bigint[], $22, $23, $24, $25,
         $26::text[], $27::timestamptz, $28,
         $29, $30, $31::jsonb,
         $32::numeric, $33::numeric,
         $34, $35,
         $36, $37::text[], $38,
         $39::timestamptz, $40,
         $41::timestamptz, $42::timestamptz,
         $43::timestamptz, $44,
         $45, $46, $47::timestamptz,
         $48::numeric, $49, $50,
         $51::timestamptz, $52, $53, $54,
         $55::timestamptz, $56, $57::timestamptz,
         $58, $59::text[], $60::text[], $61::jsonb
       )`,
      [
        hexOf(row._id),
        typeof row.address === 'string' ? row.address : null,
        typeof row.account_number === 'string' ? row.account_number : null,
        typeof row.account_name === 'string' ? row.account_name : null,
        typeof row.bank_name === 'string' ? row.bank_name : null,
        typeof row.amount_total === 'number' ? String(row.amount_total) : '0',
        row.amount_total !== undefined && typeof row.amount_total !== 'number'
          ? JSON.stringify(row.amount_total)
          : null,
        typeof row.amount_net === 'number' ? String(row.amount_net) : null,
        row.amount_net === undefined
          ? null
          : row.amount_net === null
            ? 'null'
            : typeof row.amount_net === 'number'
              ? 'number'
              : 'json',
        row.amount_net !== undefined && typeof row.amount_net !== 'number'
          ? JSON.stringify(row.amount_net)
          : null,
        typeof row.percent_fee === 'number' ? String(row.percent_fee) : '0',
        row.percent_fee !== undefined && typeof row.percent_fee !== 'number'
          ? JSON.stringify(row.percent_fee)
          : null,
        typeof row.status === 'string' ? row.status : '',
        row.status === null ? 'null' : null,
        row.status !== undefined && typeof row.status !== 'string'
          ? JSON.stringify(row.status)
          : null,
        typeof row.method === 'string' ? row.method : '',
        typeof row.tx_hash === 'string' ? row.tx_hash : null,
        userHex,
        userKind,
        userRaw,
        Array.isArray(row.conversion_id) ? row.conversion_id.map(Number) : [],
        typeof row.currency === 'string' ? row.currency : 'THB',
        typeof row.slip_file === 'string' ? row.slip_file : null,
        typeof row.market === 'string' ? row.market : null,
        row.market === null ? true : null,
        Array.isArray(row.mycashback_id) ? row.mycashback_id.map(String) : null,
        isoOrNull(row.mycashback_voided_at),
        typeof row.mycashback_void_reason === 'string'
          ? row.mycashback_void_reason
          : null,
        parentHex,
        parentKind,
        parentRaw,
        typeof row.mycashback_companion_amount === 'number'
          ? String(row.mycashback_companion_amount)
          : null,
        typeof row.rate === 'number' ? String(row.rate) : null,
        typeof row.chain_record_attempts === 'number'
          ? row.chain_record_attempts
          : null,
        typeof row.flagged === 'boolean' ? row.flagged : null,
        typeof row.rejection_reason === 'string' ? row.rejection_reason : null,
        Array.isArray(row.payout_correction_fields)
          ? row.payout_correction_fields.map(String)
          : null,
        typeof row.payout_correction_note === 'string'
          ? row.payout_correction_note
          : null,
        isoOrNull(row.payout_correction_requested_at),
        typeof row.payout_correction_requested_by === 'string'
          ? row.payout_correction_requested_by
          : null,
        isoOrNull(row.payout_correction_expires_at),
        isoOrNull(row.payout_correction_noticed_at),
        isoOrNull(row.payout_correction_reminded_at),
        typeof row.rejection_code === 'string' ? row.rejection_code : null,
        typeof row.withdraw_mode === 'string' ? row.withdraw_mode : null,
        typeof row.approved_by === 'string' ? row.approved_by : null,
        isoOrNull(row.approved_at),
        typeof row.withdraw_fee_final === 'number'
          ? String(row.withdraw_fee_final)
          : null,
        row.coupon_id != null ? hexOf(row.coupon_id) : null,
        typeof row.coupon_code === 'string' ? row.coupon_code : null,
        isoOrNull(row.returned_at),
        typeof row.returned_by === 'string' ? row.returned_by : null,
        typeof row.return_reason === 'string' ? row.return_reason : null,
        typeof row.return_evidence_file === 'string'
          ? row.return_evidence_file
          : null,
        isoOrNull(row.createdAt),
        row.createdAt instanceof Date ? 'date' : null,
        isoOrNull(row.updatedAt),
        typeof row.__v === 'number' ? row.__v : null,
        nullKeys,
        absentKeys,
        Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
      ],
    );
  }
}

export async function seedPgMoneyWithdrawFeeCoupons(
  pool: Pool,
  schema: string,
  rows: readonly Row[],
): Promise<void> {
  await pool.query(`TRUNCATE "${schema}".withdraw_fee_coupons CASCADE`);
  for (const row of rows) {
    await pool.query(
      `INSERT INTO "${schema}".withdraw_fee_coupons (
         id, code, name, description, discount_mode, discount_value, currency,
         start_at, end_at, quantity, quantity_used, usage_per_user,
         created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6::numeric, $7, $8::timestamptz, $9::timestamptz, $10, $11, $12, $13::timestamptz, $14::timestamptz)`,
      [
        hexOf(row._id),
        typeof row.code === 'string' ? row.code : '',
        typeof row.name === 'string' ? row.name : 'Synthetic Coupon',
        typeof row.description === 'string' ? row.description : null,
        typeof row.discount_mode === 'string' ? row.discount_mode : 'fixed',
        row.discount_value != null ? String(row.discount_value) : '0',
        typeof row.currency === 'string' ? row.currency : 'THB',
        isoOrNull(row.start_at) ?? '2026-01-01T00:00:00.000Z',
        isoOrNull(row.end_at) ?? '2027-01-01T00:00:00.000Z',
        typeof row.quantity === 'number' ? row.quantity : 0,
        typeof row.quantity_used === 'number' ? row.quantity_used : 0,
        typeof row.usage_per_user === 'number' ? row.usage_per_user : 1,
        isoOrNull(row.createdAt),
        isoOrNull(row.updatedAt),
      ],
    );
  }
}

export async function seedPgMoneyGoGoPassBenefitRedemptions(
  pool: Pool,
  schema: string,
  rows: readonly Row[],
): Promise<void> {
  await pool.query(`TRUNCATE "${schema}".gogopass_benefit_redemptions CASCADE`);
  for (const row of rows) {
    await pool.query(
      `INSERT INTO "${schema}".gogopass_benefit_redemptions (
         id, user_id, membership_id, withdraw_id, benefit_key,
         period_start, period_end, slot, base_fee, discount_amount, final_fee, policy_version,
         created_at, updated_at
       ) VALUES (
         $1, $2, $3, $4, $5,
         $6::timestamptz, $7::timestamptz, $8, $9::numeric, $10::numeric, $11::numeric, $12,
         $13::timestamptz, $14::timestamptz
       )`,
      [
        hexOf(row._id),
        row.user_id != null ? hexOf(row.user_id) : null,
        row.membership_id != null ? hexOf(row.membership_id) : null,
        row.withdraw_id != null ? hexOf(row.withdraw_id) : null,
        row.benefit_key ?? 'withdraw_fee_waiver',
        isoOrNull(row.period_start),
        isoOrNull(row.period_end),
        typeof row.slot === 'number' ? row.slot : 1,
        row.base_fee != null ? String(row.base_fee) : '0',
        row.discount_amount != null ? String(row.discount_amount) : '0',
        row.final_fee != null ? String(row.final_fee) : '0',
        typeof row.policy_version === 'string' ? row.policy_version : 'v1',
        isoOrNull(row.createdAt),
        isoOrNull(row.updatedAt),
      ],
    );
  }
}

export async function seedPgMoneyOffers(
  pool: Pool,
  schema: string,
  rows: readonly Row[],
): Promise<void> {
  await pool.query(`TRUNCATE "${schema}".offers CASCADE`);
  for (const row of rows) {
    await pool.query(
      `INSERT INTO "${schema}".offers (
         id, offer_id, source, offer_name, offer_name_display,
         provider_offer_id, merchant_id, currency, brand_id, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz, $11::timestamptz)`,
      [
        hexOf(row._id),
        typeof row.offer_id === 'number' ? row.offer_id : null,
        row.source ?? null,
        row.offer_name ?? null,
        row.offer_name_display ?? null,
        typeof row.provider_offer_id === 'number'
          ? row.provider_offer_id
          : null,
        typeof row.merchant_id === 'number' ? row.merchant_id : null,
        row.currency ?? null,
        row.brand_id != null ? hexOf(row.brand_id) : null,
        isoOrNull(row.createdAt),
        isoOrNull(row.updatedAt),
      ],
    );
  }
}

export async function seedPgMoneyActivityEvents(
  pool: Pool,
  schema: string,
  rows: readonly Row[],
): Promise<void> {
  await pool.query(`TRUNCATE "${schema}".admin_activity_events CASCADE`);
  for (const row of rows) {
    await insertPgAdminActivityEvent(pool, schema, row);
  }
}
