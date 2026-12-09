import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeConversionLifecyclePortContract,
  type ConversionLifecycleContractHarness,
  type JournalCollection,
} from './conversion-lifecycle.port.contract';
import {
  encodeConversionInsertColumns,
  PostgresConversionLifecycleAdapter,
  rawDbRowToStored,
} from './conversion-lifecycle.postgres.adapter';
import {
  newObjectIdHex,
  parseUtcDate,
  toObjectId,
  toObjectIdHex,
  utcDateBind,
  utcDateOrNullBind,
  utcIsoSelect,
} from './quest-task-engine.postgres.helpers';

const ZONE = 'America/New_York';
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[conversion-lifecycle postgres spec] skipped: ${skipReason}`);
}
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Row = Record<string, unknown>;

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".conversions AS
    SELECT (1 / 0)::text AS id,
           1::bigint AS conversion_id,
           (1 / 0)::text AS source,
           (1 / 0)::text AS provider_account,
           (1 / 0)::text AS provider_conversion_id,
           1::bigint AS seq
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".quest_conversion_transitions AS
    SELECT (1 / 0)::text AS id WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".quest_outbox AS
    SELECT (1 / 0)::text AS id WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".quest_conversion_quarantine AS
    SELECT (1 / 0)::text AS id WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".conversion_merchant_order_claims AS
    SELECT (1 / 0)::text AS id WHERE (1 / 0) = 0;
  `);
}

function makeSchemaPool(
  rawPool: Pool,
  schema: string,
  timeZone?: string,
): PgConnection & Pick<Pool, 'connect'> {
  const setupSql = timeZone
    ? `SET search_path TO "${schema}"; SET TIME ZONE '${timeZone}';`
    : `SET search_path TO "${schema}";`;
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

describePostgres(
  'PostgresConversionLifecycleAdapter on real PostgreSQL 19',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let schema: string;
    let brokenSchema: string;
    let pool: Pool;
    let schemaPool: PgConnection & Pick<Pool, 'connect'>;
    let brokenPool: PgConnection;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('convlifecycle');
      brokenSchema = await server.createSchema('convlifecyclebroken');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, brokenSchema);
      schemaPool = makeSchemaPool(pool, schema);
      brokenPool = makeSchemaPool(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    const makeHarness = (
      txPortFactory: (
        conn: PgConnection & Pick<Pool, 'connect'>,
      ) => TransactionPort = (conn) =>
        new PostgresTransactionAdapter(conn as never),
      getConn: () => PgConnection & Pick<Pool, 'connect'> = () => schemaPool,
    ): ConversionLifecycleContractHarness => {
      let syntheticSeq = -2_000_000_000_000n;
      return {
        port: () => new PostgresConversionLifecycleAdapter(getConn(), schema),
        brokenPort: () =>
          new PostgresConversionLifecycleAdapter(brokenPool, brokenSchema),
        reset: async () => {
          syntheticSeq = -2_000_000_000_000n;
          await pool.query(
            `TRUNCATE "${schema}".conversions,
                    "${schema}".quest_conversion_transitions,
                    "${schema}".quest_outbox,
                    "${schema}".quest_conversion_quarantine,
                    "${schema}".conversion_merchant_order_claims CASCADE`,
          );
        },
        store: async (...rows: Row[]) => {
          const exec = toPgExecutor(pool);
          const table = pgTable('conversions', schema);
          for (const row of rows) {
            syntheticSeq -= 1n;
            const { columns, values } = encodeConversionInsertColumns(
              row,
              syntheticSeq,
              true,
            );
            await exec.execute(pgSql`
            INSERT INTO ${table} (${pgJoin(
              columns.map((c) => pgSql`${pgRaw(c)}`),
              ', ',
            )})
            VALUES (${pgJoin(values, ', ')})
          `);
          }
        },
        stored: async () => {
          const rows = await toPgExecutor(pool).query<
            Record<string, unknown>
          >(pgSql`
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
          return rows.map(rawDbRowToStored);
        },
        run: <T>(fn: (tx: TransactionToken) => Promise<T>) =>
          txPortFactory(getConn()).run(fn),
        storeIn: async (collection: JournalCollection, ...rows: Row[]) => {
          const exec = toPgExecutor(pool);
          const now = new Date();
          for (const row of rows) {
            if (collection === 'transitions') {
              await exec.execute(pgSql`
              INSERT INTO ${pgTable('quest_conversion_transitions', schema)} (
                id, transition_id, source, provider_account, provider_conversion_id,
                conversion_id, transition_version, from_status, to_status, event_type,
                occurred_at, ordering_key, payload_hash, previous, "current",
                quarantined, quarantine_reason, created_at, updated_at
              ) VALUES (
                ${toObjectIdHex(row._id ?? newObjectIdHex())},
                ${String(row.transition_id)},
                ${String(row.source)},
                ${String(row.provider_account)},
                ${String(row.provider_conversion_id)},
                ${row.conversion_id ? toObjectIdHex(row.conversion_id) : null},
                ${Number(row.transition_version)}::integer,
                ${typeof row.from_status === 'string' ? row.from_status : null},
                ${String(row.to_status)},
                ${String(row.event_type)},
                ${utcDateBind(row.occurred_at as Date)},
                ${String(row.ordering_key)},
                ${String(row.payload_hash)},
                ${row.previous ? JSON.stringify(row.previous) : null}::jsonb,
                ${JSON.stringify(row.current)}::jsonb,
                ${Boolean(row.quarantined ?? false)}::boolean,
                ${typeof row.quarantine_reason === 'string' ? row.quarantine_reason : null},
                ${utcDateBind((row.createdAt as Date) ?? now)},
                ${utcDateBind((row.updatedAt as Date) ?? now)}
              )
            `);
            } else if (collection === 'outbox') {
              await exec.execute(pgSql`
              INSERT INTO ${pgTable('quest_outbox', schema)} (
                id, source_type, source_event_id, aggregate_id, event_type,
                transition_version, occurred_at, payload, status, attempts,
                available_at, created_at, updated_at
              ) VALUES (
                ${toObjectIdHex(row._id ?? newObjectIdHex())},
                ${String(row.source_type)},
                ${String(row.source_event_id)},
                ${String(row.aggregate_id)},
                ${String(row.event_type)},
                ${Number(row.transition_version)}::integer,
                ${utcDateBind(row.occurred_at as Date)},
                ${JSON.stringify(row.payload)}::jsonb,
                ${String(row.status)},
                ${Number(row.attempts ?? 0)}::integer,
                ${utcDateOrNullBind((row.available_at as Date | undefined) ?? null)},
                ${utcDateBind((row.createdAt as Date) ?? now)},
                ${utcDateBind((row.updatedAt as Date) ?? now)}
              )
            `);
            } else if (collection === 'quarantines') {
              await exec.execute(pgSql`
              INSERT INTO ${pgTable('quest_conversion_quarantine', schema)} (
                id, ambiguity_key, source, provider_account, provider_conversion_id,
                reason, observed_high_water_version, payload, status,
                created_at, updated_at
              ) VALUES (
                ${toObjectIdHex(row._id ?? newObjectIdHex())},
                ${String(row.ambiguity_key)},
                ${String(row.source)},
                ${String(row.provider_account)},
                ${String(row.provider_conversion_id)},
                ${String(row.reason)},
                ${Number(row.observed_high_water_version)}::integer,
                ${JSON.stringify(row.payload)}::jsonb,
                ${String(row.status ?? 'pending')},
                ${utcDateBind((row.createdAt as Date) ?? now)},
                ${utcDateBind((row.updatedAt as Date) ?? now)}
              )
            `);
            } else {
              await exec.execute(pgSql`
              INSERT INTO ${pgTable('conversion_merchant_order_claims', schema)} (
                id, canonical_identity, merchant_id, source, provider_account,
                provider_conversion_id, normalized_order_id, line_item_key,
                strategy, created_at
              ) VALUES (
                ${String(row._id)},
                ${String(row.canonical_identity)},
                ${Number(row.merchant_id)}::bigint,
                ${String(row.source)},
                ${String(row.provider_account)},
                ${String(row.provider_conversion_id)},
                ${typeof row.normalized_order_id === 'string' ? row.normalized_order_id : null},
                ${typeof row.line_item_key === 'string' ? row.line_item_key : null},
                ${typeof row.strategy === 'string' ? row.strategy : null},
                ${utcDateBind(row.created_at as Date)}
              )
            `);
            }
          }
        },
        storedIn: async (collection: JournalCollection) => {
          const exec = toPgExecutor(pool);
          if (collection === 'transitions') {
            const rows = await exec.query<Record<string, unknown>>(pgSql`
            SELECT id, transition_id, source, provider_account, provider_conversion_id,
                   conversion_id, transition_version, from_status, to_status, event_type,
                   ${utcIsoSelect('occurred_at', 'occurred_at')}, ordering_key, payload_hash,
                   previous, "current", quarantined, quarantine_reason,
                   ${utcIsoSelect('created_at', 'created_at')},
                   ${utcIsoSelect('updated_at', 'updated_at')}
            FROM ${pgTable('quest_conversion_transitions', schema)}
            ORDER BY id COLLATE "C" ASC
          `);
            return rows.map((r) => {
              const out: Row = {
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
                current: r.current,
                quarantined: r.quarantined,
              };
              if (r.conversion_id)
                out.conversion_id = toObjectId(String(r.conversion_id));
              if (r.from_status !== null) out.from_status = r.from_status;
              if (r.previous !== null) out.previous = r.previous;
              if (r.quarantine_reason !== null)
                out.quarantine_reason = r.quarantine_reason;
              const ca = parseUtcDate(r.created_at);
              if (ca) out.createdAt = ca;
              const ua = parseUtcDate(r.updated_at);
              if (ua) out.updatedAt = ua;
              return out;
            });
          }
          if (collection === 'outbox') {
            const rows = await exec.query<Record<string, unknown>>(pgSql`
            SELECT id, source_type, source_event_id, aggregate_id, event_type,
                   transition_version, ${utcIsoSelect('occurred_at', 'occurred_at')},
                   payload, status, attempts, ${utcIsoSelect('available_at', 'available_at')},
                   ${utcIsoSelect('created_at', 'created_at')},
                   ${utcIsoSelect('updated_at', 'updated_at')}
            FROM ${pgTable('quest_outbox', schema)}
            ORDER BY id COLLATE "C" ASC
          `);
            return rows.map((r) => {
              const out: Row = {
                _id: toObjectId(String(r.id)),
                source_type: r.source_type,
                source_event_id: r.source_event_id,
                aggregate_id: r.aggregate_id,
                event_type: r.event_type,
                transition_version: Number(r.transition_version),
                occurred_at: parseUtcDate(r.occurred_at)!,
                payload: r.payload,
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
          }
          if (collection === 'quarantines') {
            const rows = await exec.query<Record<string, unknown>>(pgSql`
            SELECT id, ambiguity_key, source, provider_account, provider_conversion_id,
                   reason, observed_high_water_version, payload, status,
                   ${utcIsoSelect('resolved_at', 'resolved_at')},
                   ${utcIsoSelect('created_at', 'created_at')},
                   ${utcIsoSelect('updated_at', 'updated_at')}
            FROM ${pgTable('quest_conversion_quarantine', schema)}
            ORDER BY id COLLATE "C" ASC
          `);
            return rows.map((r) => {
              const out: Row = {
                _id: toObjectId(String(r.id)),
                ambiguity_key: r.ambiguity_key,
                source: r.source,
                provider_account: r.provider_account,
                provider_conversion_id: r.provider_conversion_id,
                reason: r.reason,
                observed_high_water_version: Number(
                  r.observed_high_water_version,
                ),
                payload: r.payload,
                status: r.status,
              };
              const ra = parseUtcDate(r.resolved_at);
              if (ra) out.resolved_at = ra;
              const ca = parseUtcDate(r.created_at);
              if (ca) out.createdAt = ca;
              const ua = parseUtcDate(r.updated_at);
              if (ua) out.updatedAt = ua;
              return out;
            });
          }
          const rows = await exec.query<Record<string, unknown>>(pgSql`
          SELECT id, canonical_identity, merchant_id::text AS merchant_id,
                 source, provider_account, provider_conversion_id,
                 normalized_order_id, line_item_key, strategy,
                 ${utcIsoSelect('created_at', 'created_at')}
          FROM ${pgTable('conversion_merchant_order_claims', schema)}
          ORDER BY id COLLATE "C" ASC
        `);
          return rows.map((r) => {
            const out: Row = {
              _id: r.id,
              canonical_identity: r.canonical_identity,
              merchant_id: Number(r.merchant_id),
              source: r.source,
              provider_account: r.provider_account,
              provider_conversion_id: r.provider_conversion_id,
              created_at: parseUtcDate(r.created_at)!,
            };
            if (r.normalized_order_id !== null)
              out.normalized_order_id = r.normalized_order_id;
            if (r.line_item_key !== null) out.line_item_key = r.line_item_key;
            if (r.strategy !== null) out.strategy = r.strategy;
            return out;
          });
        },
      };
    };

    describeConversionLifecyclePortContract(
      'PostgresConversionLifecycleAdapter (PostgresTransactionAdapter, PostgreSQL 19)',
      () =>
        makeHarness((conn) => new PostgresTransactionAdapter(conn as never)),
    );

    describeConversionLifecyclePortContract(
      'PostgresConversionLifecycleAdapter (DirectPgTransactionAdapter, PostgreSQL 19)',
      () => makeHarness((conn) => new DirectPgTransactionAdapter(conn)),
    );

    describeZones(`when session TimeZone is ${ZONE}`, () => {
      describeConversionLifecyclePortContract(
        `PostgresConversionLifecycleAdapter (${ZONE})`,
        () =>
          makeHarness(
            (conn) => new PostgresTransactionAdapter(conn as never),
            () => makeSchemaPool(pool, schema, ZONE),
          ),
      );
    });
  },
);
