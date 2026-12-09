import { Types } from 'mongoose';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
} from 'src/data-access/postgres/pg-sql';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeAdminMoneyPortContract,
  type AdminMoneyStore,
} from './admin-money.port.contract';
import { PostgresAdminMoneyAdapter } from './admin-money.postgres.adapter';
import { feeRateAsRead } from './testing/fake-admin-money-models';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-money postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Pool = ReturnType<TestPostgres['newPool']>;
type Row = Record<string, unknown>;

const UNIQUE_SYSTEM_INDEX = 'contract_only_unique_system';

const STORED_DECIMAL_FIELDS = new Set([
  'system',
  'max_cap',
  'referral_bonus_percent',
]);

const UNSTORED_DECIMAL_FIELDS = new Set([
  'store',
  'minimum_withdraw',
  'minimum_withdraw_thb',
  'minimum_withdraw_usd',
  'fee_withdraw_thb',
  'fee_withdraw_usd',
  'global_max_cap_percent',
  'global_max_cap_amount',
  'global_withdraw_fee',
  'global_minimum_withdraw',
]);

const DECLARED_FEE_RATE_KEYS = new Set([
  '_id',
  ...STORED_DECIMAL_FIELDS,
  ...UNSTORED_DECIMAL_FIELDS,
  'withdraw_regions',
  'global_max_cap_mode',
  'global_max_cap_currency',
  'global_withdraw_currency',
  'withdraw_processing_days_min',
  'withdraw_processing_days_max',
  'createdAt',
  'updatedAt',
]);

const BRAND_TERMS_DECLARED_KEYS = new Set([
  '_id',
  '__v',
  'scope',
  'effective_from',
  'before',
  'after',
  'actor_id',
  'actor_label',
  'actor_role',
  'fee_rate_id',
  'offer_ref',
  'offer_source',
  'offer_id',
  'recorded_at',
]);

function hexIdOf(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  return String(value).toLowerCase();
}

function serializeFeeRateRow(row: Row) {
  const columns: string[] = [];
  const values: ReturnType<typeof pgSql>[] = [];
  const pushCol = (col: string, frag: ReturnType<typeof pgSql>) => {
    columns.push(col);
    values.push(frag);
  };

  pushCol('id', pgSql`${hexIdOf(row._id)}`);

  for (const key of STORED_DECIMAL_FIELDS) {
    if (!(key in row) || row[key] === undefined) continue;
    const val = row[key];
    if (val === null) {
      pushCol(key, pgSql`NULL`);
      pushCol(`${key}_stored`, pgSql`${true}`);
      pushCol(`${key}_kind`, pgSql`${'null'}`);
      pushCol(`${key}_raw`, pgSql`NULL`);
    } else if (typeof val === 'number') {
      pushCol(key, pgSql`${String(val)}::numeric`);
      pushCol(`${key}_stored`, pgSql`${true}`);
      pushCol(`${key}_kind`, pgSql`${'number'}`);
      pushCol(`${key}_raw`, pgSql`NULL`);
    } else {
      pushCol(key, pgSql`NULL`);
      pushCol(`${key}_stored`, pgSql`${true}`);
      pushCol(`${key}_kind`, pgSql`${'text'}`);
      pushCol(`${key}_raw`, pgSql`${String(val)}`);
    }
  }

  for (const key of UNSTORED_DECIMAL_FIELDS) {
    if (!(key in row) || row[key] === undefined) continue;
    const val = row[key];
    if (val === null) {
      pushCol(key, pgSql`NULL`);
      pushCol(`${key}_kind`, pgSql`${'null'}`);
      pushCol(`${key}_raw`, pgSql`NULL`);
    } else if (typeof val === 'number') {
      pushCol(key, pgSql`${String(val)}::numeric`);
      pushCol(`${key}_kind`, pgSql`${'number'}`);
      pushCol(`${key}_raw`, pgSql`NULL`);
    } else {
      pushCol(key, pgSql`NULL`);
      pushCol(`${key}_kind`, pgSql`${'text'}`);
      pushCol(`${key}_raw`, pgSql`${String(val)}`);
    }
  }

  if (row.withdraw_regions !== undefined) {
    pushCol(
      'withdraw_regions',
      row.withdraw_regions === null
        ? pgSql`NULL`
        : pgSql`${JSON.stringify(row.withdraw_regions)}::jsonb`,
    );
  }
  if (row.global_max_cap_mode !== undefined) {
    pushCol(
      'global_max_cap_mode',
      pgSql`${row.global_max_cap_mode as string | null}`,
    );
  }
  if (row.global_max_cap_currency !== undefined) {
    pushCol(
      'global_max_cap_currency',
      pgSql`${row.global_max_cap_currency as string | null}`,
    );
  }
  if (row.global_withdraw_currency !== undefined) {
    pushCol(
      'global_withdraw_currency',
      pgSql`${row.global_withdraw_currency as string | null}`,
    );
  }
  if (row.withdraw_processing_days_min !== undefined) {
    pushCol(
      'withdraw_processing_days_min',
      pgSql`${row.withdraw_processing_days_min as number | null}::integer`,
    );
  }
  if (row.withdraw_processing_days_max !== undefined) {
    pushCol(
      'withdraw_processing_days_max',
      pgSql`${row.withdraw_processing_days_max as number | null}::integer`,
    );
  }
  if (row.createdAt instanceof Date) {
    pushCol('created_at', pgSql`${row.createdAt.toISOString()}::timestamptz`);
  }
  if (row.updatedAt instanceof Date) {
    pushCol('updated_at', pgSql`${row.updatedAt.toISOString()}::timestamptz`);
  }

  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (!DECLARED_FEE_RATE_KEYS.has(k) && v !== undefined) {
      extra[k] = v;
    }
  }
  pushCol('extra', pgSql`${JSON.stringify(extra)}::jsonb`);

  return { columns, values };
}

function decodeStoredDecimal(
  rawVal: string | null,
  kind: string | null,
  rawText: string | null,
  stored: boolean | null | undefined,
  hasStoredMarker: boolean,
): { present: boolean; value: unknown } {
  if (hasStoredMarker) {
    if (stored !== true) return { present: false, value: undefined };
    if (kind === 'text') return { present: true, value: rawText };
    if (kind === 'null') return { present: true, value: null };
    if (rawVal !== null) return { present: true, value: Number(rawVal) };
    return { present: true, value: null };
  }
  if (kind === 'text') return { present: true, value: rawText };
  if (kind === 'null') return { present: true, value: null };
  if (kind === 'number' || rawVal !== null) {
    return { present: true, value: Number(rawVal) };
  }
  return { present: false, value: undefined };
}

function decodeStoredFeeRate(row: Record<string, unknown>): Row {
  const out: Row = { _id: new Types.ObjectId(row.id as string) };
  for (const key of STORED_DECIMAL_FIELDS) {
    const decoded = decodeStoredDecimal(
      row[key] as string | null,
      row[`${key}_kind`] as string | null,
      row[`${key}_raw`] as string | null,
      row[`${key}_stored`] as boolean | null,
      true,
    );
    if (decoded.present) out[key] = decoded.value;
  }
  for (const key of UNSTORED_DECIMAL_FIELDS) {
    const decoded = decodeStoredDecimal(
      row[key] as string | null,
      row[`${key}_kind`] as string | null,
      row[`${key}_raw`] as string | null,
      undefined,
      false,
    );
    if (decoded.present) out[key] = decoded.value;
  }
  if (row.withdraw_regions !== null)
    out.withdraw_regions = row.withdraw_regions;
  if (row.global_max_cap_mode !== null) {
    out.global_max_cap_mode = row.global_max_cap_mode;
  }
  if (row.global_max_cap_currency !== null) {
    out.global_max_cap_currency = row.global_max_cap_currency;
  }
  if (row.global_withdraw_currency !== null) {
    out.global_withdraw_currency = row.global_withdraw_currency;
  }
  if (row.withdraw_processing_days_min !== null) {
    out.withdraw_processing_days_min = Number(row.withdraw_processing_days_min);
  }
  if (row.withdraw_processing_days_max !== null) {
    out.withdraw_processing_days_max = Number(row.withdraw_processing_days_max);
  }
  if (row.extra && typeof row.extra === 'object' && !Array.isArray(row.extra)) {
    for (const [k, v] of Object.entries(row.extra as Record<string, unknown>)) {
      out[k] = v;
    }
  }
  if (row.created_at_utc !== null) {
    out.createdAt = new Date(row.created_at_utc as string);
  }
  if (row.updated_at_utc !== null) {
    out.updatedAt = new Date(row.updated_at_utc as string);
  }
  return out;
}

function decodeStoredTerms(row: Record<string, unknown>): Row {
  const out: Row = { _id: new Types.ObjectId(row.id as string) };
  if (row.scope !== null) out.scope = row.scope;
  if (row.effective_from_kind === 'date' && row.effective_from_utc !== null) {
    out.effective_from = new Date(row.effective_from_utc as string);
  } else if (
    row.effective_from_kind === 'string' ||
    row.effective_from_kind === 'number'
  ) {
    out.effective_from = row.effective_from_raw;
  } else if (row.effective_from_kind === 'null') {
    out.effective_from = null;
  }
  if (row.before !== null) out.before = row.before;
  if (row.after !== null) out.after = row.after;
  if (row.actor_id_is_null === true) out.actor_id = null;
  else if (row.actor_id !== null) out.actor_id = row.actor_id;
  if (row.actor_label_text !== null) {
    out.actor_label = JSON.parse(row.actor_label_text as string);
  }
  if (row.actor_role_text !== null) {
    out.actor_role = JSON.parse(row.actor_role_text as string);
  }
  if (row.fee_rate_id !== null) out.fee_rate_id = row.fee_rate_id;
  if (row.offer_ref !== null) out.offer_ref = row.offer_ref;
  if (row.offer_source !== null) out.offer_source = row.offer_source;
  if (row.offer_id_kind === 'number' && row.offer_id !== null) {
    out.offer_id = Number(row.offer_id);
  } else if (row.offer_id_kind === 'string' && row.offer_id_text !== null) {
    out.offer_id = row.offer_id_text;
  } else if (row.offer_id_kind === 'null') {
    out.offer_id = null;
  }
  if (row.recorded_at_utc !== null) {
    out.recorded_at = new Date(row.recorded_at_utc as string);
  }
  if (row.version !== null) out.__v = Number(row.version);
  if (row.extra && typeof row.extra === 'object' && !Array.isArray(row.extra)) {
    for (const [k, v] of Object.entries(row.extra as Record<string, unknown>)) {
      out[k] = v;
    }
  }
  return out;
}

function createHarness(
  getPool: () => Pool,
  getSchema: () => string,
  getBrokenSchema: () => string,
) {
  const exec = () => toPgExecutor(getPool());
  const feeRates = () => pgTable('fee_rates', getSchema());
  const brandTermsVersions = () => pgTable('brand_terms_versions', getSchema());

  const reset = async () => {
    await exec().execute(
      pgSql`DROP INDEX IF EXISTS ${pgRaw(`"${getSchema()}".${UNIQUE_SYSTEM_INDEX}`)}`,
    );
    await exec().execute(pgSql`DELETE FROM ${feeRates()}`);
    await exec().execute(pgSql`DELETE FROM ${brandTermsVersions()}`);
  };

  return {
    reset,
    harness: () => ({
      port: () =>
        new PostgresAdminMoneyAdapter(getPool(), { schema: getSchema() }),
      portWithoutTerms: () =>
        new PostgresAdminMoneyAdapter(getPool(), {
          hasTermsStore: false,
          schema: getSchema(),
        }),
      transactions: () => new PostgresTransactionAdapter(getPool()),
      reset,
      uniqueSystemKey: async () => {
        await exec().execute(
          pgSql`CREATE UNIQUE INDEX ${pgRaw(UNIQUE_SYSTEM_INDEX)} ON ${feeRates()} (system)`,
        );
      },
      store: async (kind: AdminMoneyStore, ...rows: Row[]) => {
        if (rows.length === 0) return;
        if (kind === 'feeRates') {
          for (const row of rows) {
            const { columns, values } = serializeFeeRateRow(row);
            await exec().execute(
              pgSql`INSERT INTO ${feeRates()} (${pgJoin(
                columns.map((c) => pgSql`${pgRaw(c)}`),
                ', ',
              )})
                    VALUES (${pgJoin(values, ', ')})`,
            );
          }
          return;
        }

        for (const row of rows) {
          const id = hexIdOf(row._id ?? new Types.ObjectId());
          const effective = row.effective_from;
          let effDate: string | null = null;
          let effKind: string | null = null;
          let effRaw: string | null = null;
          if (effective instanceof Date) {
            effDate = effective.toISOString();
            effKind = 'date';
          } else if (typeof effective === 'string') {
            effKind = 'string';
            effRaw = JSON.stringify(effective);
          } else if (typeof effective === 'number') {
            effKind = 'number';
            effRaw = JSON.stringify(effective);
          } else if (effective === null) {
            effKind = 'null';
          }

          const actorId =
            row.actor_id === undefined || row.actor_id === null
              ? null
              : String(row.actor_id);
          const actorIdIsNull = row.actor_id === null ? true : null;
          const actorLabel =
            'actor_label' in row && row.actor_label !== undefined
              ? JSON.stringify(row.actor_label)
              : null;
          const actorRole =
            'actor_role' in row && row.actor_role !== undefined
              ? JSON.stringify(row.actor_role)
              : null;
          const extraEntries = Object.entries(row).filter(
            ([k, v]) => !BRAND_TERMS_DECLARED_KEYS.has(k) && v !== undefined,
          );
          const extra =
            extraEntries.length > 0
              ? JSON.stringify(Object.fromEntries(extraEntries))
              : null;

          await exec().execute(
            pgSql`INSERT INTO ${brandTermsVersions()} (
                    id, scope,
                    effective_from, effective_from_kind, effective_from_raw,
                    before, after,
                    actor_id, actor_id_is_null, actor_label, actor_role,
                    fee_rate_id, offer_ref, offer_source,
                    offer_id, offer_id_kind, offer_id_text,
                    recorded_at, version, extra
                  ) VALUES (
                    ${id},
                    ${(row.scope as string | undefined) ?? null},
                    ${effDate}::timestamptz,
                    ${effKind},
                    ${effRaw}::jsonb,
                    ${row.before !== undefined ? JSON.stringify(row.before) : null}::jsonb,
                    ${row.after !== undefined ? JSON.stringify(row.after) : null}::jsonb,
                    ${actorId},
                    ${actorIdIsNull},
                    ${actorLabel}::jsonb,
                    ${actorRole}::jsonb,
                    ${(row.fee_rate_id as string | undefined) ?? null},
                    ${row.offer_ref !== undefined && row.offer_ref !== null ? hexIdOf(row.offer_ref) : null},
                    ${(row.offer_source as string | undefined) ?? null},
                    ${typeof row.offer_id === 'number' ? String(row.offer_id) : null}::numeric,
                    ${typeof row.offer_id === 'number' ? 'number' : row.offer_id === null ? 'null' : typeof row.offer_id === 'string' ? 'string' : null},
                    ${typeof row.offer_id === 'string' ? row.offer_id : null},
                    ${row.recorded_at instanceof Date ? row.recorded_at.toISOString() : null}::timestamptz,
                    ${typeof row.__v === 'number' ? row.__v : null}::integer,
                    ${extra}::jsonb
                  )`,
          );
        }
      },
      stored: async (kind: AdminMoneyStore) => {
        if (kind === 'feeRates') {
          const rows = await exec().query<Record<string, unknown>>(
            pgSql`SELECT id,
                         system::text AS system, system_stored, system_kind, system_raw,
                         store::text AS store, store_kind, store_raw,
                         minimum_withdraw::text AS minimum_withdraw, minimum_withdraw_kind, minimum_withdraw_raw,
                         minimum_withdraw_thb::text AS minimum_withdraw_thb, minimum_withdraw_thb_kind, minimum_withdraw_thb_raw,
                         minimum_withdraw_usd::text AS minimum_withdraw_usd, minimum_withdraw_usd_kind, minimum_withdraw_usd_raw,
                         fee_withdraw_thb::text AS fee_withdraw_thb, fee_withdraw_thb_kind, fee_withdraw_thb_raw,
                         fee_withdraw_usd::text AS fee_withdraw_usd, fee_withdraw_usd_kind, fee_withdraw_usd_raw,
                         max_cap::text AS max_cap, max_cap_stored, max_cap_kind, max_cap_raw,
                         withdraw_regions,
                         global_max_cap_mode,
                         global_max_cap_percent::text AS global_max_cap_percent, global_max_cap_percent_kind, global_max_cap_percent_raw,
                         global_max_cap_amount::text AS global_max_cap_amount, global_max_cap_amount_kind, global_max_cap_amount_raw,
                         global_max_cap_currency,
                         global_withdraw_fee::text AS global_withdraw_fee, global_withdraw_fee_kind, global_withdraw_fee_raw,
                         global_minimum_withdraw::text AS global_minimum_withdraw, global_minimum_withdraw_kind, global_minimum_withdraw_raw,
                         global_withdraw_currency,
                         withdraw_processing_days_min,
                         withdraw_processing_days_max,
                         referral_bonus_percent::text AS referral_bonus_percent, referral_bonus_percent_stored, referral_bonus_percent_kind, referral_bonus_percent_raw,
                         extra,
                         to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_utc,
                         to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_utc
                  FROM ${feeRates()}
                  ORDER BY row_id ASC`,
          );
          return rows.map(decodeStoredFeeRate);
        }

        const rows = await exec().query<Record<string, unknown>>(
          pgSql`SELECT id, scope,
                       to_char(effective_from AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS effective_from_utc,
                       effective_from_kind, effective_from_raw,
                       before, after,
                       actor_id, actor_id_is_null,
                       actor_label::text AS actor_label_text,
                       actor_role::text AS actor_role_text,
                       fee_rate_id, offer_ref, offer_source,
                       offer_id::text AS offer_id, offer_id_kind, offer_id_text,
                       to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS recorded_at_utc,
                       version, extra
                FROM ${brandTermsVersions()}
                ORDER BY id ASC`,
        );
        return rows.map(decodeStoredTerms);
      },
      asRead: (row: Row) => feeRateAsRead(row),
      brokenPort: () =>
        new PostgresAdminMoneyAdapter(getPool(), { schema: getBrokenSchema() }),
    }),
  };
}

describePostgres('AdminMoneyPort on PostgreSQL (#6405 Part 32)', () => {
  jest.setTimeout(60_000);
  let pg: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;
  const h = createHarness(
    () => pool,
    () => schema,
    () => brokenSchema,
  );

  beforeAll(async () => {
    pg = await startTestPostgres();
    pool = pg.newPool();
    schema = await pg.createSchema('admmoney');
    brokenSchema = await pg.createSchema('admmoneybroken');
    await applyAllMigrations(pool, schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".fee_rates AS
       SELECT * FROM "${schema}".fee_rates WHERE (1 / 0) = 1
       UNION ALL
       SELECT * FROM "${schema}".fee_rates WHERE FALSE`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".brand_terms_versions AS
       SELECT * FROM "${schema}".brand_terms_versions WHERE (1 / 0) = 1
       UNION ALL
       SELECT * FROM "${schema}".brand_terms_versions WHERE FALSE`,
    );
  });

  afterAll(async () => {
    await pg?.stop();
  });

  describeAdminMoneyPortContract('PostgreSQL', () => h.harness());

  describeZones(`with TimeZone=${ZONE}`, () => {
    let zonePool: Pool;
    let database: string;
    const previousTz = process.env.TZ;
    const zh = createHarness(
      () => zonePool,
      () => schema,
      () => brokenSchema,
    );

    beforeAll(async () => {
      const current = await pool.query(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = (current.rows[0] as { name: string }).name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonePool = pg.newPool();
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      if (database) {
        await pg.newPool(1).query(`ALTER DATABASE ${database} RESET TimeZone`);
      }
    });

    describeAdminMoneyPortContract(`PostgreSQL (TimeZone=${ZONE})`, () =>
      zh.harness(),
    );
  });
});
