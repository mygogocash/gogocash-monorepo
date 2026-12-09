import { randomBytes } from 'node:crypto';
import { Types } from 'mongoose';

import {
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import {
  parseIsoDateOrNull,
  utcCol,
} from 'src/involve/involve-deeplink.postgres';
import {
  QUEST_SELECT_COLUMNS,
  rowToQuest,
  type QuestPgRow,
} from 'src/point/quest-postgres.mapper';
import {
  buildReferralBonusHook,
  liveReferralBonusPercent,
} from 'src/point/referral-bonus-hook';
import type { CanonicalConversionAddress } from 'src/quest-task-engine/conversion-provider-identity';
import {
  tryLoadOfferMaxCapIndex,
  type ConversionCapIdentity,
  type OfferMaxCapIndex,
} from 'src/withdraw/conversion-offer-identity.util';
import { SYNTHETIC_PAYOUT_OFFER_NAMES } from 'src/withdraw/synthetic-payout-conversion';

import { awardReconciledPurchaseConversion } from './legacy-purchase-writer';
import { PostgresLegacyPurchaseAdapter } from './legacy-purchase.postgres.adapter';
import type { LegacyRewardManifest } from './legacy-reward-manifest';
import {
  CONVERSION_SELECT_COLUMNS,
  mapConversionSqlRow,
  normalizeObjectIdHex,
  toObjectId,
} from './tasks-conversion.postgres';
import {
  TasksPort,
  type ConversionRef,
  type ConversionTransition,
  type PartnerPaidWord,
  type PendingConversionId,
  type PurchasePointsCollaborators,
  type PurchasePointsOutcome,
  type ReferralBonusCallbacks,
  type ReferralBonusHook,
  type ReferralRewardSettingsReader,
  type SpecialPointManifestFence,
  type StoredConversion,
  type StoredQuest,
} from './tasks.port';

function randomObjectIdHex(): string {
  return randomBytes(12).toString('hex');
}

function asIsoString(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' || typeof value === 'number') {
    return new Date(value).toISOString();
  }
  return new Date().toISOString();
}

/**
 * `TasksPort` on PostgreSQL via direct `pg` (`pg-sql.ts`, #6401 Parts 10a and 10b).
 */
export class PostgresTasksAdapter extends TasksPort {
  private readonly db: PgPoolExecutor;
  private readonly legacyPurchases: PostgresLegacyPurchaseAdapter;
  private readonly conversionsTable: PgRawSql;
  private readonly transitionsTable: PgRawSql;
  private readonly offersTable: PgRawSql;
  private readonly questsTable: PgRawSql;
  private readonly manifestsTable: PgRawSql;
  private readonly usersTable: PgRawSql;
  private readonly feeRatesTable: PgRawSql;
  private readonly referralPayoutsTable: PgRawSql;

  constructor(pool: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgPoolExecutor(pool);
    this.legacyPurchases = new PostgresLegacyPurchaseAdapter(pool, schema);
    this.conversionsTable = pgTable('conversions', schema);
    this.transitionsTable = pgTable('quest_conversion_transitions', schema);
    this.offersTable = pgTable('offers', schema);
    this.questsTable = pgTable('quests', schema);
    this.manifestsTable = pgTable('legacy_reward_manifests', schema);
    this.usersTable = pgTable('users', schema);
    this.feeRatesTable = pgTable('fee_rates', schema);
    this.referralPayoutsTable = pgTable('referralpayouts', schema);
  }

  async nonCanonicalApprovedConversionIds(): Promise<ConversionRef[]> {
    const rows = await this.db.query<{ id: string }>(
      pgSql`SELECT id
            FROM ${this.conversionsTable}
            WHERE conversion_status_raw IS NULL
              AND NOT ('conversion_status' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND conversion_status ~* '^[[:space:]]*(approved|paid)[[:space:]]*$'
              AND conversion_status <> 'approved'`,
    );
    return rows.map((row) => ({ _id: toObjectId(row.id) }));
  }

  async nonCanonicalApprovedConversion(
    id: unknown,
  ): Promise<StoredConversion | null> {
    const idHex = normalizeObjectIdHex(id);
    if (!idHex) return null;

    const selectCols = pgRaw(CONVERSION_SELECT_COLUMNS);
    const row = await this.db.queryOne<Record<string, unknown>>(
      pgSql`SELECT ${selectCols}
            FROM ${this.conversionsTable}
            WHERE id = ${idHex}
              AND conversion_status_raw IS NULL
              AND NOT ('conversion_status' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND conversion_status ~* '^[[:space:]]*(approved|paid)[[:space:]]*$'
              AND conversion_status <> 'approved'`,
    );
    return row ? mapConversionSqlRow(row) : null;
  }

  async keepPartnerPaidWord(
    id: unknown,
    statusAsRead: string,
    word: PartnerPaidWord,
  ): Promise<void> {
    const idHex = normalizeObjectIdHex(id);
    if (!idHex) return;

    const clearedKeys = ['partner_status', 'updatedAt'];
    await this.db.queryOne(
      pgSql`UPDATE ${this.conversionsTable}
            SET partner_status = ${word.partner_status},
                stored_absent_keys = NULLIF(
                  ARRAY(SELECT k FROM unnest(COALESCE(stored_absent_keys, ARRAY[]::text[])) AS k WHERE k <> ALL(${clearedKeys}::text[])),
                  ARRAY[]::text[]
                ),
                stored_null_keys = NULLIF(
                  ARRAY(SELECT k FROM unnest(COALESCE(stored_null_keys, ARRAY[]::text[])) AS k WHERE k <> ALL(${clearedKeys}::text[])),
                  ARRAY[]::text[]
                ),
                updated_at = NOW(),
                updated_at_kind = NULL,
                updated_at_raw = NULL
            WHERE id = ${idHex}
              AND conversion_status = ${statusAsRead}
              AND conversion_status_raw IS NULL
              AND NOT ('conversion_status' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))`,
    );
  }

  async conversionTransitions(
    address: CanonicalConversionAddress,
  ): Promise<ConversionTransition[]> {
    const rows = await this.db.query<{
      transition_version: number;
      to_status: string;
      quarantined: boolean;
    }>(
      pgSql`SELECT transition_version, to_status, quarantined
            FROM ${this.transitionsTable}
            WHERE source = ${address.source}
              AND provider_account = ${address.provider_account}
              AND provider_conversion_id = ${address.provider_conversion_id}`,
    );
    return rows.map((row) => ({
      transition_version: Number(row.transition_version),
      to_status: row.to_status,
      quarantined: row.quarantined,
    }));
  }

  async purchasesDueForPoints(
    from: Date,
    until: Date,
  ): Promise<StoredConversion[]> {
    const selectCols = pgRaw(CONVERSION_SELECT_COLUMNS);
    const fromIso = from.toISOString();
    const untilIso = until.toISOString();
    const syntheticNames = [...SYNTHETIC_PAYOUT_OFFER_NAMES];

    const rows = await this.db.query<Record<string, unknown>>(
      pgSql`SELECT ${selectCols}
            FROM ${this.conversionsTable}
            WHERE conversion_status IN ('approved', 'paid')
              AND conversion_status_raw IS NULL
              AND NOT ('conversion_status' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND add_point IS NOT TRUE
              AND add_point_raw IS NULL
              AND payout > 0
              AND (payout_kind IS NULL OR payout_kind = 'number')
              AND payout_raw IS NULL
              AND NOT ('payout' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND legacy_point_reconciliation_status = 'ready'
              AND NOT ('legacy_point_reconciliation_status' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND legacy_point_reconciliation_version = 1
              AND legacy_point_payout_key IS NOT NULL
              AND legacy_point_payout_key > ''
              AND NOT ('legacy_point_payout_key' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND NOT (COALESCE(extra, '{}'::jsonb) ? 'legacy_point_payout_key')
              AND quest_synthetic_reward IS NOT TRUE
              AND (
                'offer_name' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[]))
                OR offer_name <> ALL(${syntheticNames}::text[])
              )
              AND (
                (
                  user_id IS NOT NULL
                  AND (user_id_kind IS NULL OR user_id_kind <> 'null')
                  AND NOT ('user_id' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
                  AND NOT ('user_id' = ANY(COALESCE(stored_null_keys, ARRAY[]::text[])))
                )
                OR (
                  aff_sub1 ~ '^user_id:'
                  AND NOT ('aff_sub1' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
                )
              )
              AND (
                (
                  purchase_points_held_at IS NOT NULL
                  AND NOT ('purchase_points_held_at' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
                )
                OR (
                  datetime_conversion >= ${fromIso}::timestamptz
                  AND datetime_conversion < ${untilIso}::timestamptz
                  AND (datetime_conversion_kind IS NULL OR datetime_conversion_kind = 'date')
                  AND datetime_conversion_raw IS NULL
                  AND NOT ('datetime_conversion' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
                )
              )`,
    );
    return rows.map((row) => mapConversionSqlRow(row));
  }

  private offerMaxCapModel() {
    return {
      find: (filter: Record<string, unknown>) => ({
        lean: async () => {
          const offerFilter = filter.offer_id as { $in?: number[] } | undefined;
          const ids = (offerFilter?.$in ?? []).map((n) => String(n));
          if (ids.length === 0) return [];

          const rows = await this.db.query<Record<string, unknown>>(
            pgSql`SELECT offer_id, source, max_cap,
                         upsize_start_date, upsize_end_date,
                         upsize_start_time, upsize_end_time,
                         upsize_special_commission, upsize_max_cap,
                         upsize_all_product_types, upsize_product_types,
                         stored_null_keys
                  FROM ${this.offersTable}
                  WHERE offer_id = ANY(${ids}::bigint[])
                  ORDER BY id ASC`,
          );

          return rows.map((row) => {
            const nullKeys = new Set(
              (row.stored_null_keys as string[] | null) ?? [],
            );
            const out: Record<string, unknown> = {};
            const assign = (
              key: string,
              transform: (v: unknown) => unknown = (v) => v,
            ) => {
              const val = row[key];
              if (val !== null && val !== undefined) out[key] = transform(val);
              else if (nullKeys.has(key)) out[key] = null;
            };
            assign('offer_id', Number);
            assign('source');
            assign('max_cap', Number);
            assign('upsize_start_date');
            assign('upsize_end_date');
            assign('upsize_start_time');
            assign('upsize_end_time');
            assign('upsize_special_commission', Number);
            assign('upsize_max_cap', Number);
            assign('upsize_all_product_types');
            assign('upsize_product_types');
            return out;
          });
        },
      }),
    };
  }

  async offerMaxCaps(
    conversions: readonly Record<string, unknown>[],
    warn: (message: string) => void,
  ): Promise<OfferMaxCapIndex | undefined> {
    return await tryLoadOfferMaxCapIndex(
      this.offerMaxCapModel() as never,
      conversions as readonly ConversionCapIdentity[],
      warn,
    );
  }

  private feeRateModelShim() {
    return {
      findOne: () => ({
        lean: async () => {
          const row = await this.db.queryOne<{
            system: string | null;
            system_stored: boolean | null;
            max_cap: string | null;
            max_cap_stored: boolean | null;
            referral_bonus_percent: string | null;
            referral_bonus_percent_stored: boolean | null;
          }>(
            pgSql`SELECT system, system_stored,
                         max_cap, max_cap_stored,
                         referral_bonus_percent, referral_bonus_percent_stored
                  FROM ${this.feeRatesTable}
                  ORDER BY row_id ASC
                  LIMIT 1`,
          );
          if (!row) return null;
          const out: Record<string, unknown> = {};
          if (row.system !== null) out.system = Number(row.system);
          else if (row.system_stored === true) out.system = null;
          if (row.max_cap !== null) out.max_cap = Number(row.max_cap);
          else if (row.max_cap_stored === true) out.max_cap = null;
          if (row.referral_bonus_percent !== null) {
            out.referral_bonus_percent = Number(row.referral_bonus_percent);
          } else if (row.referral_bonus_percent_stored === true) {
            out.referral_bonus_percent = null;
          }
          return out;
        },
      }),
    };
  }

  private userModelShim() {
    return {
      findById: (id: unknown) => ({
        lean: async () => {
          const idHex = normalizeObjectIdHex(id);
          if (!idHex) return null;
          const createdAtCol = pgRaw(utcCol('created_at'));
          const row = await this.db.queryOne<{
            id: string;
            referred_by: string | null;
            referred_by_kind: string | null;
            referred_by_raw: unknown;
            created_at: string | null;
            created_at_kind: string | null;
            created_at_raw: unknown;
            referral_bonus_eligible: boolean | null;
            merged_into_user_id: string | null;
            merged_into_user_id_raw: unknown;
            stored_null_keys: string[] | null;
          }>(
            pgSql`SELECT id,
                         referred_by, referred_by_kind, referred_by_raw,
                         ${createdAtCol}, created_at_kind, created_at_raw,
                         referral_bonus_eligible,
                         merged_into_user_id, merged_into_user_id_raw,
                         stored_null_keys
                  FROM ${this.usersTable}
                  WHERE id = ${idHex}`,
          );
          if (!row) return null;
          const nullKeys = new Set(row.stored_null_keys ?? []);
          const out: Record<string, unknown> = { _id: toObjectId(row.id) };

          if (nullKeys.has('referred_by') || row.referred_by_kind === 'null') {
            out.referred_by = null;
          } else if (
            row.referred_by_raw !== null &&
            row.referred_by_raw !== undefined
          ) {
            out.referred_by = row.referred_by_raw;
          } else if (row.referred_by !== null) {
            out.referred_by = row.referred_by;
          }

          if (nullKeys.has('createdAt') || row.created_at_kind === 'null') {
            out.createdAt = null;
          } else if (
            row.created_at_raw !== null &&
            row.created_at_raw !== undefined
          ) {
            out.createdAt = row.created_at_raw;
          } else if (row.created_at !== null) {
            const parsed = parseIsoDateOrNull(row.created_at);
            if (parsed !== null) out.createdAt = parsed;
          }

          if (nullKeys.has('referral_bonus_eligible')) {
            out.referral_bonus_eligible = null;
          } else if (row.referral_bonus_eligible !== null) {
            out.referral_bonus_eligible = row.referral_bonus_eligible;
          }

          if (nullKeys.has('merged_into_user_id')) {
            out.merged_into_user_id = null;
          } else if (
            row.merged_into_user_id_raw !== null &&
            row.merged_into_user_id_raw !== undefined
          ) {
            out.merged_into_user_id = row.merged_into_user_id_raw;
          } else if (row.merged_into_user_id !== null) {
            out.merged_into_user_id = toObjectId(row.merged_into_user_id);
          }

          return out;
        },
      }),
    };
  }

  private referralPayoutModelShim() {
    return {
      countDocuments: async (filter: {
        referee_id: unknown;
        source_conversion_id?: { $ne?: number };
      }) => {
        const refereeHex = normalizeObjectIdHex(filter.referee_id);
        if (!refereeHex) return 0;
        const excludeId = filter.source_conversion_id?.$ne;
        const row = await this.db.queryOne<{ total: number | string }>(
          excludeId !== undefined
            ? pgSql`SELECT COUNT(*)::int AS total
                    FROM ${this.referralPayoutsTable}
                    WHERE referee_id = ${refereeHex}
                      AND source_conversion_id <> ${String(excludeId)}::bigint
                      AND voided_at IS NULL`
            : pgSql`SELECT COUNT(*)::int AS total
                    FROM ${this.referralPayoutsTable}
                    WHERE referee_id = ${refereeHex}
                      AND voided_at IS NULL`,
        );
        return Number(row?.total ?? 0);
      },
      updateOne: async (
        filter: { idempotency_key: string },
        update: { $setOnInsert: Record<string, unknown> },
      ) => {
        const insert = update.$setOnInsert ?? {};
        const idHex = randomObjectIdHex();
        const referrerHex =
          normalizeObjectIdHex(insert.referrer_id) ??
          String(insert.referrer_id).toLowerCase();
        const refereeHex =
          normalizeObjectIdHex(insert.referee_id) ??
          String(insert.referee_id).toLowerCase();
        const createdIso = asIsoString(insert.createdAt);
        const netCashback =
          insert.source_net_cashback !== undefined &&
          insert.source_net_cashback !== null
            ? String(insert.source_net_cashback)
            : null;

        const row = await this.db.queryOne<{ id: string }>(
          pgSql`INSERT INTO ${this.referralPayoutsTable} (
                  id, referrer_id, referee_id, source_conversion_id,
                  source_payout_key, source_amount, source_net_cashback,
                  percent, bonus_amount, idempotency_key, created_at, updated_at
                ) VALUES (
                  ${idHex}, ${referrerHex}, ${refereeHex}, ${String(insert.source_conversion_id)}::bigint,
                  ${String(insert.source_payout_key)}, ${String(insert.source_amount)}::numeric, ${netCashback}::numeric,
                  ${String(insert.percent)}::numeric, ${String(insert.bonus_amount)}::numeric,
                  ${filter.idempotency_key}, ${createdIso}::timestamptz, NOW()
                )
                ON CONFLICT (idempotency_key) DO NOTHING
                RETURNING id`,
        );
        return row
          ? { upsertedCount: 1, matchedCount: 0, modifiedCount: 0 }
          : { upsertedCount: 0, matchedCount: 1, modifiedCount: 0 };
      },
    };
  }

  private bonusConversionModelShim() {
    return {
      updateOne: async (
        filter: { referral_bonus_payout_key: string },
        update: { $setOnInsert: Record<string, unknown> },
      ) => {
        const insert = update.$setOnInsert ?? {};
        const idHex = randomObjectIdHex();
        const userHex =
          normalizeObjectIdHex(insert.user_id) ??
          String(insert.user_id).toLowerCase();
        const dtIso = asIsoString(insert.datetime_conversion);

        const row = await this.db.queryOne<{ id: string }>(
          pgSql`INSERT INTO ${this.conversionsTable} (
                  id, conversion_id, provider_conversion_id,
                  referral_bonus_payout_key, offer_id, offer_name, merchant_id,
                  user_id, aff_sub1, conversion_status, datetime_conversion,
                  currency, payout, sale_amount, base_payout, bonus_payout,
                  source, adv_sub1, referral_bonus_source_conversion_id,
                  created_at, updated_at
                ) VALUES (
                  ${idHex}, ${String(insert.conversion_id)}::bigint, ${String(insert.provider_conversion_id)},
                  ${filter.referral_bonus_payout_key}, ${String(insert.offer_id)}::bigint,
                  ${String(insert.offer_name)}, ${String(insert.merchant_id)}::bigint,
                  ${userHex}, ${String(insert.aff_sub1)},
                  ${String(insert.conversion_status)}, ${dtIso}::timestamptz,
                  ${String(insert.currency)}, ${String(insert.payout)}::numeric,
                  ${String(insert.sale_amount ?? 0)}::numeric,
                  ${String(insert.base_payout ?? 0)}::numeric,
                  ${String(insert.bonus_payout ?? 0)}::numeric,
                  ${String(insert.source)}, ${String(insert.adv_sub1)},
                  ${String(insert.referral_bonus_source_conversion_id)}::bigint,
                  NOW(), NOW()
                )
                ON CONFLICT (referral_bonus_payout_key)
                WHERE (referral_bonus_payout_key IS NOT NULL)
                DO NOTHING
                RETURNING id`,
        );
        return row
          ? { upsertedCount: 1, matchedCount: 0, modifiedCount: 0 }
          : { upsertedCount: 0, matchedCount: 1, modifiedCount: 0 };
      },
    };
  }

  referralBonusHook(callbacks: ReferralBonusCallbacks): ReferralBonusHook {
    return buildReferralBonusHook({
      userModel: this.userModelShim() as never,
      feeRateModel: this.feeRateModelShim() as never,
      referralPayoutModel: this.referralPayoutModelShim() as never,
      conversionModel: this.bonusConversionModelShim() as never,
      rewardSettings: callbacks.rewardSettings,
      notify: callbacks.notify,
      onAttributed: callbacks.onAttributed,
    });
  }

  referralBonusPercent(
    rewardSettings: ReferralRewardSettingsReader,
  ): () => Promise<number> {
    return liveReferralBonusPercent({
      feeRateModel: this.feeRateModelShim() as never,
      rewardSettings,
    });
  }

  async awardPurchasePoints(
    conversion: StoredConversion,
    collaborators: PurchasePointsCollaborators,
  ): Promise<PurchasePointsOutcome> {
    return await awardReconciledPurchaseConversion(conversion as never, {
      purchases: this.legacyPurchases,
      pointService: collaborators.pointService,
      thbPerUsd: collaborators.thbPerUsd,
      referralBonus: collaborators.referralBonus,
      referralBonusPercent: collaborators.referralBonusPercent,
      offerMaxCaps: collaborators.offerMaxCaps,
    });
  }

  async pendingPartnerConversionIds(): Promise<PendingConversionId[]> {
    const rows = await this.db.query<{ conversion_id: string | number }>(
      pgSql`SELECT conversion_id
            FROM ${this.conversionsTable}
            WHERE conversion_status = 'pending'
              AND conversion_status_raw IS NULL
              AND NOT ('conversion_status' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))
              AND (
                source = 'involve'
                OR source IS NULL
                OR 'source' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[]))
              )
              AND conversion_id > 0
              AND (conversion_id_kind IS NULL OR conversion_id_kind = 'number')
              AND conversion_id_raw IS NULL
              AND NOT ('conversion_id' = ANY(COALESCE(stored_absent_keys, ARRAY[]::text[])))`,
    );
    return rows.map((row) => ({ conversion_id: Number(row.conversion_id) }));
  }

  async dueSpecialPointQuest(now: Date): Promise<StoredQuest | null> {
    const nowIso = now.toISOString();
    const row = await this.db.queryOne<QuestPgRow>(
      pgSql`SELECT ${QUEST_SELECT_COLUMNS}
            FROM ${this.questsTable}
            WHERE status = 'close'
              AND legacy_payout_reconciliation_status = 'ready'
              AND legacy_payout_reconciliation_version = 1
              AND legacy_special_point_completed_at IS NULL
              AND legacy_special_point_completed_at_is_null IS NOT TRUE
              AND (quest_type IS NULL OR quest_type = 'ggq')
              AND (reward_model IS NULL OR reward_model = 'legacy_v1')
              AND (
                reward_distribution_mode IS NULL
                OR reward_distribution_mode = 'campaign_end'
                OR (
                  reward_distribution_mode = 'after_days'
                  AND reward_distribution_scheduled_at IS NOT NULL
                  AND reward_distribution_scheduled_at <= ${nowIso}::timestamptz
                )
              )
            LIMIT 1`,
    );
    return row ? (rowToQuest(row) as unknown as StoredQuest) : null;
  }

  async specialPointManifest(
    manifestKey: string,
  ): Promise<LegacyRewardManifest | null> {
    const completedAtCol = pgRaw(utcCol('completed_at'));
    const createdAtCol = pgRaw(utcCol('created_at'));
    const updatedAtCol = pgRaw(utcCol('updated_at'));

    const row = await this.db.queryOne<{
      id: string;
      manifest_key: string;
      quest_id: string;
      reward_type: string;
      reconciliation_version: number;
      status: string;
      recipients: unknown;
      manifest_hash: string;
      quest_config_checksum: string;
      completed_at: string | null;
      reviewed_by: string | null;
      review_reference: string | null;
      resolution_evidence_checksum: string | null;
      no_recipient_reason: string | null;
      created_at: string | null;
      updated_at: string | null;
    }>(
      pgSql`SELECT id, manifest_key, quest_id, reward_type,
                   reconciliation_version, status, recipients,
                   manifest_hash, quest_config_checksum,
                   ${completedAtCol}, reviewed_by, review_reference,
                   resolution_evidence_checksum, no_recipient_reason,
                   ${createdAtCol}, ${updatedAtCol}
            FROM ${this.manifestsTable}
            WHERE manifest_key = ${manifestKey}`,
    );
    if (!row) return null;

    const out: Record<string, unknown> = {
      _id: toObjectId(row.id),
      manifest_key: row.manifest_key,
      quest_id: new Types.ObjectId(row.quest_id),
      reward_type: row.reward_type,
      reconciliation_version: Number(row.reconciliation_version),
      status: row.status,
      recipients: row.recipients,
      manifest_hash: row.manifest_hash,
      quest_config_checksum: row.quest_config_checksum,
    };
    const completedAt = parseIsoDateOrNull(row.completed_at);
    if (completedAt !== null) out.completed_at = completedAt;
    if (row.reviewed_by !== null) out.reviewed_by = row.reviewed_by;
    if (row.review_reference !== null)
      out.review_reference = row.review_reference;
    if (row.resolution_evidence_checksum !== null) {
      out.resolution_evidence_checksum = row.resolution_evidence_checksum;
    }
    if (row.no_recipient_reason !== null) {
      out.no_recipient_reason = row.no_recipient_reason;
    }
    const createdAt = parseIsoDateOrNull(row.created_at);
    if (createdAt !== null) out.createdAt = createdAt;
    const updatedAt = parseIsoDateOrNull(row.updated_at);
    if (updatedAt !== null) out.updatedAt = updatedAt;

    return out as unknown as LegacyRewardManifest;
  }

  async completeSpecialPointManifest(
    fence: SpecialPointManifestFence,
    completedAt: Date,
  ): Promise<'completed' | 'fence_lost'> {
    const completedIso = completedAt.toISOString();
    const row = await this.db.queryOne<{ id: string }>(
      pgSql`UPDATE ${this.manifestsTable}
            SET status = 'completed',
                completed_at = ${completedIso}::timestamptz
            WHERE manifest_key = ${fence.manifest_key}
              AND manifest_hash = ${fence.manifest_hash}
              AND quest_config_checksum = ${fence.quest_config_checksum}
              AND status IN ('ready', 'completed')
            RETURNING id`,
    );
    return row ? 'completed' : 'fence_lost';
  }

  async markSpecialPointsPaid(
    questId: unknown,
    configChecksum: string,
    paidAt: Date,
  ): Promise<void> {
    const idHex = normalizeObjectIdHex(questId);
    if (!idHex) return;

    const paidIso = paidAt.toISOString();
    await this.db.queryOne(
      pgSql`UPDATE ${this.questsTable}
            SET legacy_special_point_completed_at = ${paidIso}::timestamptz,
                legacy_special_point_completed_at_is_null = NULL,
                updated_at = NOW()
            WHERE id = ${idHex}
              AND legacy_payout_reconciliation_status = 'ready'
              AND legacy_payout_reconciliation_version = 1
              AND legacy_payout_config_checksum = ${configChecksum}
              AND legacy_special_point_completed_at IS NULL
              AND legacy_special_point_completed_at_is_null IS NOT TRUE`,
    );
  }
}
