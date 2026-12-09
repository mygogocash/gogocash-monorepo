import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { Logger } from '@nestjs/common';
import mongoose, { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import {
  PostgresTransactionAdapter,
  postgresExecutorOf,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';

import {
  encodeConversionInsertColumns,
  PostgresConversionLifecycleAdapter,
  rawDbRowToStored,
} from './conversion-lifecycle.postgres.adapter';
import {
  conversionLifecyclePayloadHash,
  QuestConversionLifecycleService,
  type ConversionLifecycleOptions,
  type ConversionLifecycleOutcome,
} from './conversion-lifecycle.service';
import { canonicalConversionAddress } from './conversion-provider-identity';
import { MERCHANT_ORDER_CLAIMS_COLLECTION } from './merchant-order-claim';
import { PostgresQuestConfigFenceAdapter } from './quest-config-fence.postgres.adapter';
import { QuestRevisionFenceService } from './quest-revision-fence.service';
import {
  parseUtcDate,
  toObjectId,
  utcIsoSelect,
} from './quest-task-engine.postgres.helpers';
import { QUEST_TASK_V2_CANONICAL_FENCE_ID } from './quest-task-index.contract';

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[conversion-lifecycle-p9b recorded postgres spec] skipped: ${skipReason}`,
  );
}

const RECORDINGS = path.join(
  __dirname,
  '../test-support/recorded/conversion-lifecycle-p9b',
);
const NOW = new Date('2026-11-29T12:00:00.000Z');
const PURCHASE = new Date('2026-11-25T09:00:00.000Z');
const LATER = new Date('2026-11-26T09:00:00.000Z');
const LEGACY_ID = new Types.ObjectId('000000000000000000000641');
const QUEST_ID = new Types.ObjectId('000000000000000000000642');
const HOOKS = 'conversion_lifecycle_fixture_hooks';
const HOOK_ID = new Types.ObjectId('000000000000000000000644');
const FENCES = 'quest_source_config_fence';
const GUARD = 'CONVERSION_UPDATE_GUARD_ENABLED';
const WATCHED = [
  'conversions',
  'quest_conversion_transitions',
  'quest_conversion_quarantine',
  'quest_outbox',
  MERCHANT_ORDER_CLAIMS_COLLECTION,
  'quests',
  FENCES,
  HOOKS,
] as const;

const OBJECT_ID_JSON_KEYS = new Set([
  'user_id',
  'conversion_id',
  'merged_from_user_id',
  'tap_id',
  'activation_event_id',
]);
const ISO_UTC_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

function makeSchemaPool(
  rawPool: Pool,
  schema: string,
): PgConnection & Pick<Pool, 'connect'> {
  const setupSql = `SET search_path TO "${schema}";`;
  return {
    query: (async (text: string, values?: unknown[]) => {
      const client = await rawPool.connect();
      try {
        await client.query(setupSql);
        return await client.query(text, values);
      } finally {
        client.release();
      }
    }) as Pool['query'],
    connect: (async () => {
      const client = await rawPool.connect();
      try {
        await client.query(setupSql);
        return client;
      } catch (error) {
        client.release();
        throw error;
      }
    }) as Pool['connect'],
  };
}

function notice(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    conversion_id: 640301,
    source: 'involve',
    provider_account: 'default',
    provider_conversion_id: 'fixture-conversion',
    offer_id: 10,
    offer_name: 'Fixture shop',
    merchant_id: 77,
    aff_sub1: 'user_id:000000000000000000000643',
    conversion_status: 'approved',
    datetime_conversion: PURCHASE,
    currency: 'THB',
    sale_amount: 1000,
    payout: 12.34,
    ...extra,
  };
}

function quarantineKeys(): ReadonlyMap<string, string> {
  const entries = new Map<string, string>();
  const register = (
    label: string,
    input: Record<string, unknown>,
    version: number,
    tail: string[],
  ) => {
    const address = canonicalConversionAddress(input);
    const key = createHash('sha256')
      .update(
        [
          address.source,
          address.provider_account,
          address.provider_conversion_id,
          version,
          ...tail,
        ].join('\0'),
      )
      .digest('hex');
    entries.set(key, label);
  };
  const payload = (
    reason: string,
    input: Record<string, unknown>,
    version: number,
  ) =>
    register(reason, input, version, [
      reason,
      conversionLifecyclePayloadHash(input),
    ]);

  const corrected = notice({ payout: 20 });
  payload('provider_version_payload_conflict', corrected, 1);
  register('provider_order_ambiguous', corrected, 1, [
    conversionLifecyclePayloadHash(corrected),
  ]);
  payload(
    'immutable_datetime_conversion_conflict',
    notice({ datetime_conversion: LATER }),
    1,
  );
  payload(
    'missing_immutable_datetime_conversion',
    notice({ datetime_conversion: undefined }),
    0,
  );
  payload(
    'immutable_attribution_conflict',
    notice({ aff_sub1: 'user_id:000000000000000000000645' }),
    1,
  );
  payload(
    'merchant_order_identity_conflict',
    notice({
      adv_sub2: 'fixture-order-6403',
      conversion_id: 640302,
      provider_conversion_id: 'fixture-other-conversion',
    }),
    0,
  );
  for (const version of [0, 1]) {
    register(`status_regression_ignored_v${version}`, notice(), version, [
      'approved',
      'pending',
      'status_regression_ignored',
    ]);
  }
  register('legacy_lost_first_insert', notice(), 0, [
    'immutable_attribution_conflict',
    conversionLifecyclePayloadHash(notice()),
  ]);
  return entries;
}

const QUARANTINE_KEYS = quarantineKeys();

function quarantineKeyLabel(key: unknown): string {
  const label = typeof key === 'string' ? QUARANTINE_KEYS.get(key) : undefined;
  if (!label) throw new Error('Unknown fixture ambiguity_key');
  return label;
}

function reviveJsonbTypes(value: unknown, key?: string): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => reviveJsonbTypes(item));
  }
  if (typeof value === 'string') {
    if (key && OBJECT_ID_JSON_KEYS.has(key) && /^[a-f0-9]{24}$/.test(value)) {
      return new Types.ObjectId(value);
    }
    if (ISO_UTC_REGEX.test(value)) {
      return new Date(value);
    }
    return value;
  }
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([k, v]) => [
      k,
      reviveJsonbTypes(v, k),
    ]),
  );
}

function normalize(
  value: unknown,
  generatedIds: ReadonlyMap<string, string>,
): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => normalize(entry, generatedIds));
  }
  if (!value || typeof value !== 'object') return value;
  const row = value as Record<string, unknown>;
  const id =
    typeof row.$oid === 'string' ? generatedIds.get(row.$oid) : undefined;
  if (id) return { fixture_row: id };
  return Object.fromEntries(
    Object.entries(row).map(([key, entry]) => [
      key,
      key === 'ambiguity_key'
        ? { fixture_digest: quarantineKeyLabel(entry) }
        : normalize(entry, generatedIds),
    ]),
  );
}

function normalizeExpected(
  expectedRows: Record<string, unknown[]>,
): Record<string, unknown[]> {
  const expectedGenIds = new Map<string, string>();
  const registerList = (
    name:
      | 'quest_conversion_transitions'
      | 'quest_outbox'
      | 'conversion_lifecycle_fixture_hooks',
    keyFn: (row: Record<string, unknown>) => string | null,
  ) => {
    for (const entry of expectedRows[name] ?? []) {
      const row = entry as Record<string, unknown>;
      const oid = (row._id as { $oid?: string } | undefined)?.$oid;
      const key = keyFn(row);
      if (oid && key) expectedGenIds.set(oid, `${name}/${key}`);
    }
  };
  registerList('quest_conversion_transitions', (r) =>
    typeof r.transition_id === 'string' ? r.transition_id : null,
  );
  registerList('quest_outbox', (r) =>
    typeof r.source_event_id === 'string' ? r.source_event_id : null,
  );
  registerList('conversion_lifecycle_fixture_hooks', (r) => {
    const oid = (r._id as { $oid?: string } | undefined)?.$oid;
    if (!oid || oid === HOOK_ID.toHexString()) return null;
    return typeof r.phase === 'string' ? r.phase : null;
  });

  const replaceExpectedIds = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(replaceExpectedIds);
    if (!value || typeof value !== 'object') return value;
    const obj = value as Record<string, unknown>;
    const oid =
      typeof obj.$oid === 'string' ? expectedGenIds.get(obj.$oid) : undefined;
    if (oid) return { fixture_row: oid };
    return Object.fromEntries(
      Object.entries(obj).map(([k, v]) => [k, replaceExpectedIds(v)]),
    );
  };

  const normalized = replaceExpectedIds(expectedRows) as Record<
    string,
    unknown[]
  >;
  return Object.fromEntries(
    Object.entries(normalized).map(([table, list]) => [
      table,
      list.map((doc) => {
        if (!doc || typeof doc !== 'object') return doc;
        const row = { ...(doc as Record<string, unknown>) };
        const hasMongooseVersion = '__v' in row;
        delete row.__v;
        // Mongoose upsert:true sets schema defaults on insert whereas the PG
        // adapter records unpassed NOT NULL defaults in stored_absent_keys.
        if (table === 'conversions' && hasMongooseVersion) {
          for (const [k, defVal] of [
            ['base_payout', 0],
            ['bonus_payout', 0],
            ['flagged', false],
            ['quest_synthetic_reward', false],
            ['lifecycle_transition_version', 0],
          ] as const) {
            if (row[k] === defVal) delete row[k];
          }
        }
        // PG jsonb columns drop keys whose JS value is `undefined`, whereas
        // MongoDB/BSON persisted `{ datetime_conversion: undefined }` and
        // `{ adv_sub2: undefined }` as `null` inside quarantine payloads.
        if (
          table === 'quest_conversion_quarantine' &&
          row.payload &&
          typeof row.payload === 'object'
        ) {
          const payload = { ...(row.payload as Record<string, unknown>) };
          if (payload.datetime_conversion === null) {
            delete payload.datetime_conversion;
          }
          if (payload.adv_sub2 === null) {
            delete payload.adv_sub2;
          }
          row.payload = payload;
        }
        return row;
      }),
    ]),
  );
}

function toJsonComparable(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

describePostgres(
  'conversion lifecycle, recorded parity on PostgreSQL 19 (#6403 Part 9b / #6424)',
  () => {
    jest.setTimeout(120_000);
    const savedGuard = process.env[GUARD];
    const savedDataStore = process.env.DATA_STORE;
    const savedPostgresUrl = process.env.POSTGRES_URL;
    let server: TestPostgres;
    let schema: string;
    let pool: Pool;
    let schemaPool: PgConnection & Pick<Pool, 'connect'>;
    let adapter: PostgresConversionLifecycleAdapter;
    let service: QuestConversionLifecycleService;
    let durable: boolean;
    const generatedIds = new Map<string, string>();
    const replayed = new Set<string>();

    function readRecording(name: string): {
      output: unknown;
      effects: {
        rows: Record<string, unknown[]>;
        warnings: unknown[];
      };
    } {
      const file = `${name}.json`;
      replayed.add(file);
      return JSON.parse(readFileSync(path.join(RECORDINGS, file), 'utf8'));
    }

    function unreplayed(): string[] {
      if (!existsSync(RECORDINGS)) return [];
      return readdirSync(RECORDINGS)
        .filter((file) => file.endsWith('.json') && !replayed.has(file))
        .sort();
    }

    async function readRows(): Promise<
      Record<(typeof WATCHED)[number], Record<string, unknown>[]>
    > {
      const exec = toPgExecutor(pool);

      const convRaw = await exec.query<Record<string, unknown>>(pgSql`
        SELECT
          id, conversion_id::text AS conversion_id, provider_conversion_id, provider_account,
          offer_id::text AS offer_id, catalog_offer_id::text AS catalog_offer_id,
          catalog_offer_source, catalog_max_cap::text AS catalog_max_cap,
          catalog_currency, catalog_policy_version, offer_name, market,
          merchant_id::text AS merchant_id, source, network_account,
          aff_sub1, aff_sub2, aff_sub3, aff_sub4, aff_sub5,
          tap_id, ${utcIsoSelect('tap_occurred_at', 'tap_occurred_at')},
          tap_partner, tap_flow, tap_client_platform, tap_client_version,
          user_id, merged_from_user_id, attribution_source, activation_event_id,
          adv_sub1, adv_sub2, adv_sub3, adv_sub4, adv_sub5, order_number_keys,
          provider_shop_id, provider_shop_type, provider_same_shop,
          conversion_status, partner_status,
          ${utcIsoSelect('partner_paid_at', 'partner_paid_at')},
          ${utcIsoSelect('partner_approved_at', 'partner_approved_at')},
          ${utcIsoSelect('partner_reversal_open_at', 'partner_reversal_open_at')},
          partner_reversal_count,
          ${utcIsoSelect('datetime_conversion', 'datetime_conversion')},
          upsize_window_matched, upsize_max_cap_snapshot::text AS upsize_max_cap_snapshot,
          ${utcIsoSelect('upsize_snapshot_at', 'upsize_snapshot_at')},
          terms_fee_percent::text AS terms_fee_percent, terms_max_cap::text AS terms_max_cap,
          terms_member_rate::text AS terms_member_rate,
          ${utcIsoSelect('terms_snapshot_at', 'terms_snapshot_at')},
          locked_cashback::text AS locked_cashback, locked_payout::text AS locked_payout,
          ${utcIsoSelect('locked_at', 'locked_at')},
          affiliate_remarks, rejection_reason_type, currency,
          sale_amount::text AS sale_amount, payout::text AS payout,
          base_payout::text AS base_payout, bonus_payout::text AS bonus_payout,
          original_currency, original_sale_amount::text AS original_sale_amount,
          original_payout::text AS original_payout,
          original_base_payout::text AS original_base_payout,
          original_bonus_payout::text AS original_bonus_payout,
          ingest_fx_rate::text AS ingest_fx_rate,
          ${utcIsoSelect('ingest_fx_at', 'ingest_fx_at')},
          ingest_fx_pending, ingest_fx_source, ingest_fx_bot_day, ingest_fx_last_good,
          raw, add_point, flagged, flag_reason, admin_flag_reason, flag_source,
          admin_flag_reason_flagged, hold_release, hold_keep,
          ${utcIsoSelect('programme_cashback_held_at', 'programme_cashback_held_at')},
          ${utcIsoSelect('cap_currency_held_at', 'cap_currency_held_at')},
          lifecycle_transition_version::text AS lifecycle_transition_version,
          lifecycle_transition_id,
          ${utcIsoSelect('lifecycle_occurred_at', 'lifecycle_occurred_at')},
          lifecycle_ordering_key, lifecycle_payload_hash, quest_synthetic_reward,
          reward_idempotency_key, reward_idempotency_effect_hash,
          reward_idempotency_actor_id, admin_manual_effect_hash,
          quest_payout_key, referral_bonus_payout_key,
          referral_bonus_source_conversion_id::text AS referral_bonus_source_conversion_id,
          ${utcIsoSelect('referral_bonus_settled_at', 'referral_bonus_settled_at')},
          referral_bonus_void_reason,
          ${utcIsoSelect('referral_bonus_slot_freed_at', 'referral_bonus_slot_freed_at')},
          ${utcIsoSelect('referral_bonus_reversal_open_at', 'referral_bonus_reversal_open_at')},
          referral_bonus_reversal_count,
          ${utcIsoSelect('referral_bonus_reversal_final_at', 'referral_bonus_reversal_final_at')},
          referral_bonus_dispatch_status, referral_bonus_dispatch_outcome,
          ${utcIsoSelect('referral_bonus_dispatch_settled_at', 'referral_bonus_dispatch_settled_at')},
          referral_bonus_dispatch_attempts, referral_bonus_dispatch_last_error,
          ${utcIsoSelect('referral_bonus_dispatch_next_attempt_at', 'referral_bonus_dispatch_next_attempt_at')},
          referral_bonus_dispatch_percent::text AS referral_bonus_dispatch_percent,
          legacy_point_reconciliation_status, legacy_point_reconciliation_version,
          legacy_point_payout_key, legacy_point_amount::text AS legacy_point_amount,
          ${utcIsoSelect('legacy_point_reconciled_at', 'legacy_point_reconciled_at')},
          ${utcIsoSelect('legacy_point_completed_at', 'legacy_point_completed_at')},
          legacy_point_reversal_key,
          ${utcIsoSelect('legacy_point_reversed_at', 'legacy_point_reversed_at')},
          legacy_point_balance_only,
          ${utcIsoSelect('purchase_points_held_at', 'purchase_points_held_at')},
          purchase_points_hold_reason,
          ${utcIsoSelect('created_at', 'created_at')},
          ${utcIsoSelect('updated_at', 'updated_at')},
          conversion_id_kind, conversion_id_raw, offer_id_raw, merchant_id_raw,
          tap_id_raw, user_id_kind, user_id_raw, activation_event_id_kind,
          activation_event_id_raw, conversion_status_raw,
          datetime_conversion_kind, datetime_conversion_raw,
          locked_cashback_kind, locked_cashback_raw,
          sale_amount_kind, sale_amount_raw,
          payout_kind, payout_raw, add_point_raw,
          legacy_point_amount_is_null,
          created_at_kind, created_at_raw,
          version, stored_null_keys, stored_absent_keys, raw_key_order, extra
        FROM ${pgTable('conversions', schema)}
        ORDER BY id COLLATE "C" ASC
      `);
      const conversionsRows = convRaw.map((raw) => {
        const stored = rawDbRowToStored(raw);
        delete stored.__v;
        return stored;
      });

      const transRaw = await exec.query<Record<string, unknown>>(pgSql`
        SELECT id, transition_id, source, provider_account, provider_conversion_id,
               conversion_id, transition_version, from_status, to_status, event_type,
               ${utcIsoSelect('occurred_at', 'occurred_at')}, ordering_key, payload_hash,
               previous, "current", quarantined, quarantine_reason,
               ${utcIsoSelect('created_at', 'created_at')},
               ${utcIsoSelect('updated_at', 'updated_at')}
        FROM ${pgTable('quest_conversion_transitions', schema)}
        ORDER BY id COLLATE "C" ASC
      `);
      const transitionsRows = transRaw.map((r) => {
        const out: Record<string, unknown> = {
          _id: toObjectId(String(r.id)),
          transition_id: r.transition_id,
          source: r.source,
          provider_account: r.provider_account,
          provider_conversion_id: r.provider_conversion_id,
          transition_version: Number(r.transition_version),
          to_status: r.to_status,
          event_type: r.event_type,
          occurred_at: parseUtcDate(r.occurred_at)!,
          ordering_key: r.ordering_key,
          payload_hash: r.payload_hash,
          current: reviveJsonbTypes(r.current),
          quarantined: r.quarantined,
        };
        if (r.conversion_id)
          out.conversion_id = toObjectId(String(r.conversion_id));
        if (r.from_status !== null) out.from_status = r.from_status;
        if (r.previous !== null) out.previous = reviveJsonbTypes(r.previous);
        if (r.quarantine_reason !== null) {
          out.quarantine_reason = r.quarantine_reason;
        }
        const ca = parseUtcDate(r.created_at);
        if (ca) out.createdAt = ca;
        const ua = parseUtcDate(r.updated_at);
        if (ua) out.updatedAt = ua;
        return out;
      });

      const quarRaw = await exec.query<Record<string, unknown>>(pgSql`
        SELECT id, ambiguity_key, source, provider_account, provider_conversion_id,
               reason, observed_high_water_version, payload, authoritative_payload,
               ${utcIsoSelect('authoritative_verified_at', 'authoritative_verified_at')},
               authoritative_source, status,
               ${utcIsoSelect('resolved_at', 'resolved_at')},
               resolution_transition_id,
               ${utcIsoSelect('created_at', 'created_at')},
               ${utcIsoSelect('updated_at', 'updated_at')}
        FROM ${pgTable('quest_conversion_quarantine', schema)}
        ORDER BY id COLLATE "C" ASC
      `);
      const quarantineRows = quarRaw.map((r) => {
        const out: Record<string, unknown> = {
          _id: toObjectId(String(r.id)),
          ambiguity_key: r.ambiguity_key,
          source: r.source,
          provider_account: r.provider_account,
          provider_conversion_id: r.provider_conversion_id,
          reason: r.reason,
          observed_high_water_version: Number(r.observed_high_water_version),
          payload: reviveJsonbTypes(r.payload),
          status: r.status,
        };
        if (r.authoritative_payload !== null) {
          out.authoritative_payload = reviveJsonbTypes(r.authoritative_payload);
        }
        const ava = parseUtcDate(r.authoritative_verified_at);
        if (ava) out.authoritative_verified_at = ava;
        if (r.authoritative_source !== null) {
          out.authoritative_source = r.authoritative_source;
        }
        const ra = parseUtcDate(r.resolved_at);
        if (ra) out.resolved_at = ra;
        if (r.resolution_transition_id !== null) {
          out.resolution_transition_id = r.resolution_transition_id;
        }
        const ca = parseUtcDate(r.created_at);
        if (ca) out.createdAt = ca;
        const ua = parseUtcDate(r.updated_at);
        if (ua) out.updatedAt = ua;
        return out;
      });

      const outboxRaw = await exec.query<Record<string, unknown>>(pgSql`
        SELECT id, source_type, source_event_id, aggregate_id, event_type,
               transition_version, ${utcIsoSelect('occurred_at', 'occurred_at')},
               payload, status, attempts, ${utcIsoSelect('available_at', 'available_at')},
               ${utcIsoSelect('created_at', 'created_at')},
               ${utcIsoSelect('updated_at', 'updated_at')}
        FROM ${pgTable('quest_outbox', schema)}
        ORDER BY id COLLATE "C" ASC
      `);
      const outboxRows = outboxRaw.map((r) => {
        const out: Record<string, unknown> = {
          _id: toObjectId(String(r.id)),
          source_type: r.source_type,
          source_event_id: r.source_event_id,
          aggregate_id: r.aggregate_id,
          event_type: r.event_type,
          transition_version: Number(r.transition_version),
          occurred_at: parseUtcDate(r.occurred_at)!,
          payload: reviveJsonbTypes(r.payload),
          status: r.status,
          attempts: Number(r.attempts),
        };
        const aa = parseUtcDate(r.available_at);
        if (aa) out.available_at = aa;
        const ca = parseUtcDate(r.created_at);
        if (ca) out.createdAt = ca;
        const ua = parseUtcDate(r.updated_at);
        if (ua) out.updatedAt = ua;
        return out;
      });

      const claimRaw = await exec.query<Record<string, unknown>>(pgSql`
        SELECT id, canonical_identity, merchant_id::text AS merchant_id,
               source, provider_account, provider_conversion_id,
               normalized_order_id, line_item_key, strategy,
               ${utcIsoSelect('created_at', 'created_at')}
        FROM ${pgTable(MERCHANT_ORDER_CLAIMS_COLLECTION, schema)}
        ORDER BY id COLLATE "C" ASC
      `);
      const claimsRows = claimRaw.map((r) => {
        const out: Record<string, unknown> = {
          _id: r.id,
          canonical_identity: r.canonical_identity,
          merchant_id: Number(r.merchant_id),
          source: r.source,
          provider_account: r.provider_account,
          provider_conversion_id: r.provider_conversion_id,
          created_at: parseUtcDate(r.created_at)!,
        };
        if (r.normalized_order_id !== null) {
          out.normalized_order_id = r.normalized_order_id;
        }
        if (r.line_item_key !== null) out.line_item_key = r.line_item_key;
        if (r.strategy !== null) out.strategy = r.strategy;
        return out;
      });

      const questRaw = await exec.query<Record<string, unknown>>(pgSql`
        SELECT id, reward_model, publication_status, config_revision,
               ${utcIsoSelect('start_date', 'start_date')},
               ${utcIsoSelect('end_date', 'end_date')},
               ${utcIsoSelect('task_v2_state_frozen_at', 'task_v2_state_frozen_at')},
               task_v2_state_frozen_reason,
               task_v2_state_frozen_revision,
               ${utcIsoSelect('updated_at', 'updated_at')}
        FROM ${pgTable('quests', schema)}
        ORDER BY id COLLATE "C" ASC
      `);
      const questsRows = questRaw.map((r) => {
        const out: Record<string, unknown> = {
          _id: toObjectId(String(r.id)),
          reward_model: r.reward_model,
          publication_status: r.publication_status,
          config_revision: r.config_revision,
          start_date: parseUtcDate(r.start_date)!,
          end_date: parseUtcDate(r.end_date)!,
        };
        const fa = parseUtcDate(r.task_v2_state_frozen_at);
        if (fa) out.task_v2_state_frozen_at = fa;
        if (r.task_v2_state_frozen_reason !== null) {
          out.task_v2_state_frozen_reason = r.task_v2_state_frozen_reason;
        }
        if (r.task_v2_state_frozen_revision !== null) {
          out.task_v2_state_frozen_revision = r.task_v2_state_frozen_revision;
        }
        const ua = parseUtcDate(r.updated_at);
        if (ua) out.updatedAt = ua;
        return out;
      });

      const fenceRaw = await exec.query<Record<string, unknown>>(pgSql`
        SELECT id, fence_key, revision, ${utcIsoSelect('updated_at', 'updated_at')}
        FROM ${pgTable(FENCES, schema)}
        ORDER BY id COLLATE "C" ASC
      `);
      const fencesRows = fenceRaw.map((r) => {
        const out: Record<string, unknown> = {
          _id: r.id,
          fence_key: r.fence_key,
          revision: r.revision,
        };
        const ua = parseUtcDate(r.updated_at);
        if (ua) out.updatedAt = ua;
        return out;
      });

      const hookRaw = await exec.query<Record<string, unknown>>(pgSql`
        SELECT id, phase FROM ${pgTable(HOOKS, schema)} ORDER BY id COLLATE "C" ASC
      `);
      const hooksRows = hookRaw.map((r) => ({
        _id: toObjectId(String(r.id)),
        phase: r.phase,
      }));

      return {
        conversions: conversionsRows,
        quest_conversion_transitions: transitionsRows,
        quest_conversion_quarantine: quarantineRows,
        quest_outbox: outboxRows,
        conversion_merchant_order_claims: claimsRows,
        quests: questsRows,
        quest_source_config_fence: fencesRows,
        conversion_lifecycle_fixture_hooks: hooksRows,
      };
    }

    function labelGeneratedIds(
      snapshot: Awaited<ReturnType<typeof readRows>>,
    ): void {
      for (const name of [
        'conversions',
        'quest_conversion_quarantine',
        'quest_conversion_transitions',
        'quest_outbox',
        'conversion_lifecycle_fixture_hooks',
      ] as const) {
        for (const document of snapshot[name]) {
          const id = String(document._id);
          if (id === LEGACY_ID.toHexString() || id === HOOK_ID.toHexString()) {
            continue;
          }
          let key: string;
          if (name === 'conversions') {
            key = JSON.stringify([
              document.source,
              document.provider_account,
              document.provider_conversion_id,
              document.conversion_id,
            ]);
          } else if (name === 'quest_conversion_quarantine') {
            key = quarantineKeyLabel(document.ambiguity_key);
          } else if (name === 'quest_conversion_transitions') {
            key = String(document.transition_id);
          } else if (name === 'quest_outbox') {
            key = String(document.source_event_id);
          } else {
            key = String(document.phase);
          }
          generatedIds.set(id, `${name}/${key}`);
        }
      }
    }

    function normalizedRows(
      snapshot: Awaited<ReturnType<typeof readRows>>,
    ): unknown {
      labelGeneratedIds(snapshot);
      return normalize(
        mongoose.mongo.BSON.EJSON.serialize(snapshot),
        generatedIds,
      );
    }

    async function replay(
      name: string,
      run: () => Promise<unknown>,
      options: { checkOutput?: boolean } = {},
    ): Promise<void> {
      const expected = readRecording(name);
      const warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      let warnings: unknown[] = [];
      let out: unknown;
      try {
        out = await run();
        warnings = warnSpy.mock.calls.map((call) =>
          call.map((part) =>
            typeof part === 'string' ? part : JSON.stringify(part),
          ),
        );
      } finally {
        warnSpy.mockRestore();
      }
      if (options.checkOutput !== false) {
        expect(toJsonComparable(out)).toEqual(expected.output);
      }
      const snapshot = await readRows();
      expect(normalizedRows(snapshot)).toEqual(
        normalizeExpected(expected.effects.rows),
      );
      expect(warnings).toEqual(expected.effects.warnings);
    }

    beforeAll(async () => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgres://postgres:postgres@127.0.0.1:5432/recorded?sslmode=require';
      server = await startTestPostgres();
      schema = await server.createSchema('clp9brec');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      await pool.query(
        `CREATE TABLE "${schema}"."${HOOKS}" (
          id text PRIMARY KEY,
          phase text NOT NULL
        )`,
      );
      schemaPool = makeSchemaPool(pool, schema);
      adapter = new PostgresConversionLifecycleAdapter(schemaPool, schema);
      service = new QuestConversionLifecycleService(
        undefined,
        adapter,
        {
          durableJournalRequired: async () => durable,
          assertReady: async () => undefined,
        } as never,
        new QuestRevisionFenceService(
          new PostgresQuestConfigFenceAdapter(pool, schema),
        ),
        undefined,
        undefined,
        new PostgresTransactionAdapter(schemaPool as never),
      );
    });

    afterAll(async () => {
      try {
        checkEveryStepReplayed(unreplayed(), RECORDINGS, jestRunFilter());
      } finally {
        await server?.stop();
        if (savedDataStore === undefined) delete process.env.DATA_STORE;
        else process.env.DATA_STORE = savedDataStore;
        if (savedPostgresUrl === undefined) delete process.env.POSTGRES_URL;
        else process.env.POSTGRES_URL = savedPostgresUrl;
      }
    });

    beforeEach(async () => {
      process.env.DATA_STORE = 'postgres';
      jest.useFakeTimers({
        now: NOW,
        doNotFake: [
          'nextTick',
          'queueMicrotask',
          'setImmediate',
          'setInterval',
          'setTimeout',
          'clearImmediate',
          'clearInterval',
          'clearTimeout',
          'hrtime',
          'performance',
        ],
      });
      for (const constructor of new Set([
        Types.ObjectId,
        mongoose.mongo.ObjectId,
      ])) {
        const generator = constructor as unknown as {
          index: number;
          PROCESS_UNIQUE: Uint8Array;
        };
        generator.index = 0;
        generator.PROCESS_UNIQUE = Uint8Array.of(0x64, 3, 9, 0x0b, 0);
      }
      delete process.env[GUARD];
      durable = true;
      generatedIds.clear();
      await pool.query(
        `ALTER TABLE "${schema}".quest_outbox DROP CONSTRAINT IF EXISTS p9b_refuse_outbox`,
      );
      await pool.query(
        `DROP INDEX IF EXISTS "${schema}".p9b_fixture_unique_legacy_id`,
      );
      await pool.query(
        `TRUNCATE
          "${schema}".conversions,
          "${schema}".quest_conversion_transitions,
          "${schema}".quest_conversion_quarantine,
          "${schema}".quest_outbox,
          "${schema}".conversion_merchant_order_claims,
          "${schema}".quests,
          "${schema}".quest_source_config_fence,
          "${schema}"."${HOOKS}"
        RESTART IDENTITY CASCADE`,
      );
      await pool.query(
        `INSERT INTO "${schema}"."${FENCES}" (id, fence_key, revision, updated_at)
         VALUES ($1, $1, 0, NULL)`,
        [QUEST_TASK_V2_CANONICAL_FENCE_ID],
      );
      await pool.query(
        `INSERT INTO "${schema}".quests (
          id, name, reward_model, publication_status, status, config_revision,
          start_date, end_date, updated_at
        ) VALUES ($1, 'Fixture quest', 'task_v2', 'published', 'open', 7, $2::timestamptz, $3::timestamptz, NULL)`,
        [
          QUEST_ID.toHexString(),
          '2026-11-01T00:00:00.000Z',
          '2026-11-30T00:00:00.000Z',
        ],
      );
    });

    afterEach(() => {
      jest.restoreAllMocks();
      jest.useRealTimers();
      if (savedGuard === undefined) delete process.env[GUARD];
      else process.env[GUARD] = savedGuard;
    });

    const postback = { adapter: 'postback' } as const;
    const ordered = notice({ adv_sub2: 'fixture-order-6403' });
    const pending = notice({ conversion_status: 'pending' });
    const versionOne = { ...postback, provider_transition_version: 1 };
    const versionTwo = { ...postback, provider_transition_version: 2 };
    const seedPending = () => service.ingest(pending, versionOne);

    async function insertConversionDoc(
      doc: Record<string, unknown>,
    ): Promise<void> {
      const exec = toPgExecutor(pool);
      const { columns, values } = encodeConversionInsertColumns(doc, 0n, true);
      await exec.execute(pgSql`
        INSERT INTO ${pgTable('conversions', schema)} (${pgJoin(
          columns.map((c) => pgSql`${pgRaw(c)}`),
          ', ',
        )})
        VALUES (${pgJoin(values, ', ')})
      `);
    }

    const seedLegacy = () =>
      insertConversionDoc({
        ...pending,
        _id: LEGACY_ID,
        provider_account: undefined,
        provider_conversion_id: undefined,
      });

    function step(
      name: string,
      input: Record<string, unknown>,
      expectation: Partial<ConversionLifecycleOutcome>,
      options: ConversionLifecycleOptions = {},
      prepare?: () => Promise<unknown>,
    ) {
      it(name, async () => {
        await prepare?.();
        labelGeneratedIds(await readRows());
        await replay(name, async () => {
          const answer = await service.ingest(input, options);
          expect(answer).toMatchObject(expectation);
          return answer;
        });
      });
    }

    step(
      '01-durable-first-with-order-claim',
      ordered,
      {
        outcome: 'applied',
        high_water_version: 1,
      },
      versionOne,
    );
    step(
      '02-durable-adopts-legacy-row',
      notice(),
      {
        outcome: 'applied',
        high_water_version: 1,
      },
      versionOne,
      seedLegacy,
    );
    step(
      '03-durable-status-advance-with-matching-guard',
      notice(),
      {
        outcome: 'applied',
        from_status: 'pending',
        to_status: 'approved',
        high_water_version: 2,
      },
      { ...versionTwo, onlyIfStoredMatches: { conversion_status: 'pending' } },
      seedPending,
    );
    step(
      '04-durable-guard-refuses',
      notice(),
      {
        outcome: 'precondition_failed',
        high_water_version: 1,
      },
      { ...versionTwo, onlyIfStoredMatches: { conversion_status: 'rejected' } },
      seedPending,
    );
    step(
      '05-durable-same-key-replay',
      pending,
      {
        outcome: 'duplicate',
        high_water_version: 1,
      },
      versionOne,
      seedPending,
    );
    step(
      '06-durable-stale-version',
      notice({ payout: 20 }),
      {
        outcome: 'stale',
        high_water_version: 2,
      },
      versionOne,
      () => service.ingest(notice(), versionTwo),
    );
    step(
      '07-durable-same-version-changed-payout',
      notice({ payout: 20 }),
      {
        outcome: 'quarantined',
        high_water_version: 1,
      },
      versionOne,
      () => service.ingest(notice(), versionOne),
    );
    step(
      '08-durable-unordered-changed-payout',
      notice({ payout: 20 }),
      {
        outcome: 'quarantined',
        high_water_version: 1,
      },
      postback,
      () => service.ingest(notice(), versionOne),
    );
    step(
      '09-durable-immutable-date-conflict',
      notice({ datetime_conversion: LATER }),
      {
        outcome: 'quarantined',
        high_water_version: 1,
      },
      versionTwo,
      () => service.ingest(notice(), versionOne),
    );
    step(
      '10-durable-refuses-status-regression',
      pending,
      {
        outcome: 'ignored_regression',
        high_water_version: 1,
      },
      versionTwo,
      () => service.ingest(notice(), versionOne),
    );
    step(
      '11-durable-synthetic-skips-journal',
      notice({ quest_synthetic_reward: true }),
      {
        outcome: 'excluded_synthetic',
        high_water_version: 1,
      },
      versionOne,
    );
    step(
      '12-durable-other-identity-owns-order',
      {
        ...ordered,
        conversion_id: 640302,
        provider_conversion_id: 'fixture-other-conversion',
      },
      {
        outcome: 'quarantined',
        quarantine_reason: 'merchant_order_identity_conflict',
      },
      versionOne,
      () => service.ingest(ordered, versionOne),
    );
    step(
      '13-durable-rejected-order-does-not-claim',
      {
        ...ordered,
        conversion_status: 'rejected',
      },
      { outcome: 'applied', to_status: 'rejected' },
      versionOne,
    );
    step(
      '14-durable-missing-immutable-date',
      notice({ datetime_conversion: undefined }),
      {
        outcome: 'quarantined',
        high_water_version: 0,
      },
      versionOne,
    );
    step(
      '15-legacy-first-guard-off',
      notice(),
      { outcome: 'legacy_applied' },
      postback,
      async () => {
        durable = false;
      },
    );
    step(
      '16-legacy-first-guard-on',
      notice(),
      { outcome: 'legacy_applied' },
      postback,
      async () => {
        durable = false;
        process.env[GUARD] = '1';
      },
    );
    step(
      '17-legacy-update-guard-off',
      notice(),
      { outcome: 'legacy_applied' },
      postback,
      async () => {
        durable = false;
        await seedLegacy();
      },
    );
    step(
      '18-legacy-update-guard-on',
      notice(),
      { outcome: 'legacy_applied' },
      postback,
      async () => {
        durable = false;
        process.env[GUARD] = '1';
        await seedLegacy();
      },
    );
    step(
      '19-legacy-caller-guard-refuses',
      notice(),
      { outcome: 'precondition_failed' },
      { ...postback, onlyIfStoredMatches: { conversion_status: 'rejected' } },
      async () => {
        durable = false;
        process.env[GUARD] = '1';
        await seedLegacy();
      },
    );
    step(
      '20-legacy-other-identity-owns-order',
      {
        ...ordered,
        conversion_id: 640302,
        provider_conversion_id: 'fixture-other-conversion',
      },
      {
        outcome: 'quarantined',
        quarantine_reason: 'merchant_order_identity_conflict',
      },
      postback,
      async () => {
        durable = false;
        await service.ingest(ordered, postback);
      },
    );
    step(
      '21-legacy-status-regression',
      pending,
      { outcome: 'ignored_regression' },
      postback,
      async () => {
        durable = false;
        await service.ingest(notice(), postback);
      },
    );

    it('22-outbox-refusal-rolls-back-the-ingest', async () => {
      await pool.query(
        `ALTER TABLE "${schema}".quest_outbox ADD CONSTRAINT p9b_refuse_outbox CHECK (attempts > 0)`,
      );
      await replay(
        '22-outbox-refusal-rolls-back-the-ingest',
        async () => {
          const outcome = await service
            .ingest(ordered, {
              ...versionOne,
              beforeWriteInTransaction: async (session) => {
                const exec = postgresExecutorOf(
                  session as unknown as TransactionToken,
                );
                await exec.execute(pgSql`
                  INSERT INTO ${pgTable(HOOKS, schema)} (id, phase)
                  VALUES (${new Types.ObjectId().toHexString()}, 'before')
                `);
                return { refuseNotice: false };
              },
            })
            .catch((error: unknown) => error);
          expect(outcome).toMatchObject({
            code: '23514',
            constraint: 'p9b_refuse_outbox',
          });
          return outcome;
        },
        { checkOutput: false },
      );
      const snapshot = await readRows();
      expect(snapshot.conversions).toHaveLength(0);
      expect(snapshot.conversion_merchant_order_claims).toHaveLength(0);
      expect(snapshot.quest_conversion_transitions).toHaveLength(0);
      expect(snapshot.quest_outbox).toHaveLength(0);
      expect(snapshot[HOOKS]).toHaveLength(0);
      expect(snapshot[FENCES][0]).toMatchObject({ revision: 0 });
      expect(snapshot.quests[0]).not.toHaveProperty('task_v2_state_frozen_at');
    });

    it('23-after-apply-refusal-rolls-back-the-ingest', async () => {
      const failure = new Error('fixture audit refused');
      await replay('23-after-apply-refusal-rolls-back-the-ingest', async () => {
        const outcome = await service
          .ingest(ordered, {
            ...versionOne,
            afterApplyInTransaction: async (session, answer) => {
              expect(answer).toMatchObject({
                outcome: 'applied',
                transition_version: 1,
              });
              const exec = postgresExecutorOf(
                session as unknown as TransactionToken,
              );
              await exec.execute(pgSql`
                INSERT INTO ${pgTable(HOOKS, schema)} (id, phase)
                VALUES (${new Types.ObjectId().toHexString()}, 'after')
              `);
              throw failure;
            },
          })
          .catch((error: unknown) => error);
        expect(outcome).toBe(failure);
        return { name: failure.name, message: failure.message };
      });
      const snapshot = await readRows();
      expect(snapshot.quest_outbox).toHaveLength(0);
      expect(snapshot[HOOKS]).toHaveLength(0);
    });

    step(
      '24-legacy-duplicate-status',
      pending,
      { outcome: 'duplicate' },
      postback,
      async () => {
        durable = false;
        await seedLegacy();
      },
    );
    step(
      '25-durable-attribution-change',
      notice({
        aff_sub1: 'user_id:000000000000000000000645',
      }),
      { outcome: 'quarantined', high_water_version: 1 },
      versionTwo,
      seedPending,
    );
    step(
      '26-durable-authoritative-reuses-purchase-date',
      notice({
        datetime_conversion: LATER,
      }),
      { outcome: 'applied', high_water_version: 2, conversion_at: PURCHASE },
      { ...versionTwo, authoritative: true },
      seedPending,
    );

    it('27-legacy-caller-guard-loses-between-read-and-write', async () => {
      durable = false;
      await seedLegacy();
      const guard = { conversion_status: 'pending' };
      let checks = 0;
      const options: ConversionLifecycleOptions = {
        ...postback,
        onlyIfStoredMatches: guard,
        writeFence: {
          assertInSession: async () => {
            throw new Error('legacy asks for the standalone fence');
          },
          assertHeld: async () => {
            checks += 1;
            const res = await pool.query(
              `UPDATE "${schema}".conversions
               SET conversion_status = 'rejected',
                   payout = '0',
                   version = COALESCE(version, 0) + 1
               WHERE id = $1 AND conversion_status = 'pending'`,
              [LEGACY_ID.toHexString()],
            );
            expect(res.rowCount).toBe(1);
          },
        },
      };
      await replay(
        '27-legacy-caller-guard-loses-between-read-and-write',
        async () => {
          const result = await service.ingest(notice(), options);
          expect(result).toEqual({ outcome: 'precondition_failed' });
          expect(checks).toBe(1);
          return result;
        },
      );
      const snapshot = await readRows();
      expect(snapshot.conversions[0]).toMatchObject({
        conversion_status: 'rejected',
        payout: 0,
      });
    });

    it('28-legacy-update-guard-rereads-the-rival', async () => {
      durable = false;
      await seedLegacy();
      let checks = 0;
      const options: ConversionLifecycleOptions = {
        ...postback,
        writeFence: {
          assertInSession: async () => {
            throw new Error('legacy asks for the standalone fence');
          },
          assertHeld: async () => {
            checks += 1;
            const res = await pool.query(
              `UPDATE "${schema}".conversions
               SET conversion_status = 'approved',
                   payout = '35',
                   version = COALESCE(version, 0) + 1
               WHERE id = $1 AND conversion_status = 'pending'`,
              [LEGACY_ID.toHexString()],
            );
            expect(res.rowCount).toBe(1);
          },
        },
      };
      const input = notice({ conversion_status: 'pending' });
      await replay('28-legacy-update-guard-rereads-the-rival', async () => {
        const result = await service.ingest(input, options);
        expect(result).toMatchObject({ outcome: 'ignored_regression' });
        expect(checks).toBe(1);
        return result;
      });
      const snapshot = await readRows();
      expect(snapshot.conversions[0]).toMatchObject({
        conversion_status: 'approved',
        payout: 35,
      });
    });

    it('29-durable-before-hook-duplicate-retries-with-a-new-transaction', async () => {
      await pool.query(
        `INSERT INTO "${schema}"."${HOOKS}" (id, phase) VALUES ($1, 'already committed')`,
        [HOOK_ID.toHexString()],
      );
      let attempts = 0;
      await replay(
        '29-durable-before-hook-duplicate-retries-with-a-new-transaction',
        async () => {
          const result = await service.ingest(ordered, {
            ...versionOne,
            beforeWriteInTransaction: async (session) => {
              const exec = postgresExecutorOf(
                session as unknown as TransactionToken,
              );
              attempts += 1;
              if (attempts === 1) {
                await exec.execute(pgSql`
                  INSERT INTO ${pgTable(HOOKS, schema)} (id, phase)
                  VALUES (${HOOK_ID.toHexString()}, 'duplicate')
                `);
              }
              return { refuseNotice: false };
            },
          });
          expect(attempts).toBe(2);
          expect(result).toMatchObject({
            outcome: 'applied',
            high_water_version: 1,
          });
          return result;
        },
      );
      const snapshot = await readRows();
      expect(snapshot[HOOKS]).toEqual([
        { _id: HOOK_ID, phase: 'already committed' },
      ]);
      expect(snapshot.quest_outbox).toHaveLength(1);
    });

    it('30-legacy-unguarded-insert-rereads-and-retries-after-a-real-duplicate', async () => {
      durable = false;
      const index = 'p9b_fixture_unique_legacy_id';
      await pool.query(
        `CREATE UNIQUE INDEX ${index} ON "${schema}".conversions (conversion_id)`,
      );
      const original = adapter.findLegacyConversion.bind(adapter);
      const read = jest
        .spyOn(adapter, 'findLegacyConversion')
        .mockImplementationOnce(async (key) => {
          const found = await original(key);
          expect(found).toBeNull();
          await insertConversionDoc({
            ...pending,
            _id: LEGACY_ID,
            provider_conversion_id: undefined,
          });
          return found;
        });
      try {
        await replay(
          '30-legacy-unguarded-insert-rereads-and-retries-after-a-real-duplicate',
          async () => {
            const result = await service.ingest(notice(), postback);
            expect(result).toMatchObject({
              outcome: 'quarantined',
              high_water_version: 0,
            });
            return result;
          },
        );
        const snapshot = await readRows();
        expect(snapshot.conversions).toEqual([
          expect.objectContaining({
            _id: LEGACY_ID,
            conversion_status: 'pending',
          }),
        ]);
      } finally {
        read.mockRestore();
        await pool.query(`DROP INDEX IF EXISTS "${schema}".${index}`);
      }
    });

    it('31-durable-owned-order-retries-once-after-a-transition-duplicate', async () => {
      await service.ingest(ordered, versionOne);
      await pool.query(
        `TRUNCATE "${schema}".conversions, "${schema}".quest_outbox`,
      );
      await replay(
        '31-durable-owned-order-retries-once-after-a-transition-duplicate',
        async () => {
          const result = await service
            .ingest(ordered, versionOne)
            .catch((error: unknown) => error);
          expect(result).toMatchObject({ code: 11000 });
          return result;
        },
        { checkOutput: false },
      );
      const snapshot = await readRows();
      expect(snapshot.conversion_merchant_order_claims).toHaveLength(1);
      expect(snapshot.quest_conversion_transitions).toHaveLength(1);
      expect(snapshot.conversions).toHaveLength(0);
      expect(snapshot.quest_outbox).toHaveLength(0);
      expect(snapshot[FENCES][0]).toMatchObject({ revision: 1 });
    });

    step(
      '32-durable-raw-claim-is-owned-by-another-identity',
      {
        ...ordered,
        conversion_id: 640302,
        provider_conversion_id: 'fixture-other-conversion',
      },
      {
        outcome: 'quarantined',
        quarantine_reason: 'merchant_order_identity_conflict',
      },
      versionOne,
      async () => {
        await service.ingest(ordered, versionOne);
        await pool.query(
          `TRUNCATE "${schema}".conversions, "${schema}".quest_outbox`,
        );
      },
    );

    it('33-durable-commits-both-caller-hooks-with-the-journal', async () => {
      await replay(
        '33-durable-commits-both-caller-hooks-with-the-journal',
        async () => {
          const result = await service.ingest(ordered, {
            ...versionOne,
            beforeWriteInTransaction: async (session) => {
              const exec = postgresExecutorOf(
                session as unknown as TransactionToken,
              );
              await exec.execute(pgSql`
                INSERT INTO ${pgTable(HOOKS, schema)} (id, phase)
                VALUES (${new Types.ObjectId().toHexString()}, 'before')
              `);
              return { refuseNotice: false };
            },
            afterApplyInTransaction: async (session, outcome) => {
              expect(outcome).toMatchObject({
                outcome: 'applied',
                transition_version: 1,
              });
              const exec = postgresExecutorOf(
                session as unknown as TransactionToken,
              );
              const row = await exec.queryOne<{ cnt: string }>(pgSql`
                SELECT COUNT(*)::text AS cnt FROM ${pgTable('quest_outbox', schema)}
              `);
              expect(Number(row?.cnt ?? '0')).toBe(1);
              await exec.execute(pgSql`
                INSERT INTO ${pgTable(HOOKS, schema)} (id, phase)
                VALUES (${new Types.ObjectId().toHexString()}, 'after')
              `);
            },
          });
          expect(result).toMatchObject({ outcome: 'applied' });
          return result;
        },
      );
      const snapshot = await readRows();
      expect(snapshot[HOOKS]).toHaveLength(2);
      expect(snapshot.quest_outbox).toHaveLength(1);
    });

    it('concurrent same-key deliveries produce one durable transition and an idempotent replay', async () => {
      await seedPending();
      let arrivals = 0;
      let release!: () => void;
      const ready = new Promise<void>((resolve) => {
        release = resolve;
      });
      const options: ConversionLifecycleOptions = {
        ...versionTwo,
        beforeWriteInTransaction: async (session) => {
          const exec = postgresExecutorOf(
            session as unknown as TransactionToken,
          );
          const read = await exec.queryOne<{
            lifecycle_transition_version: number;
          }>(
            pgSql`
              SELECT lifecycle_transition_version::int AS lifecycle_transition_version
              FROM ${pgTable('conversions', schema)}
              WHERE conversion_id = 640301
              LIMIT 1
            `,
          );
          const entry = arrivals++;
          if (entry < 2) {
            expect(read).toMatchObject({ lifecycle_transition_version: 1 });
            if (entry === 1) release();
            await ready;
          }
          return { refuseNotice: false };
        },
      };
      const results = await Promise.all([
        service.ingest(notice(), options),
        service.ingest(notice(), options),
      ]);
      expect(results.map(({ outcome }) => outcome).sort()).toEqual([
        'applied',
        'duplicate',
      ]);
      expect(arrivals).toBeGreaterThanOrEqual(3);
      expect(await service.ingest(notice(), versionTwo)).toEqual({
        outcome: 'duplicate',
        high_water_version: 2,
      });
      const snapshot = await readRows();
      expect(snapshot.conversions).toEqual([
        expect.objectContaining({
          lifecycle_transition_version: 2,
          payout: 12.34,
        }),
      ]);
      expect(
        snapshot.quest_conversion_transitions.filter(
          (r) => r.transition_version === 2,
        ),
      ).toHaveLength(1);
      expect(
        snapshot.quest_outbox.filter((r) => r.transition_version === 2),
      ).toHaveLength(1);
      expect(snapshot[FENCES][0]).toMatchObject({ revision: 2 });
    });
  },
);
