import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeMemberActivityPortContract,
  type MemberActivityContractHarness,
  type StoreKind,
} from './member-activity.port.contract';
import { PostgresMemberActivityAdapter } from './member-activity.postgres.adapter';
import { PostgresMemberMessagesAdapter } from './member-messages.postgres.adapter';

const ZONE = 'America/New_York';
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePg = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[member-activity.postgres.spec] skipped: ${skipReason}`);
}
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

function toHexId(val: unknown, fallbackSeed: number): string {
  if (val instanceof Types.ObjectId) return val.toHexString();
  if (typeof val === 'string' && OBJECT_ID_HEX.test(val)) {
    return val.toLowerCase();
  }
  return `a799${fallbackSeed.toString(16).padStart(20, '0')}`;
}

function toIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  return new Date(String(val)).toISOString();
}

describePg('PostgresMemberActivityAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;
  let adapter: PostgresMemberActivityAdapter;
  let msgAdapter: PostgresMemberMessagesAdapter;
  let brokenAdapter: PostgresMemberActivityAdapter;
  let brokenMsgAdapter: PostgresMemberMessagesAdapter;
  let seedCounter = 1;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('memberactivity');
    brokenSchema = await server.createSchema('memberactivitybroken');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    const brokenViews = [
      `CREATE VIEW "${brokenSchema}".notification_deliveries AS SELECT NULL::text AS id, NULL::text AS user_id, NULL::text AS event_key, NULL::text AS channel, NULL::text AS idempotency_key, NULL::text AS status, NULL::text AS skip_reason, NULL::text AS undeliverable_reason, NULL::text AS provider_message_id, NULL::timestamptz AS sent_at, NULL::text AS provider_error_kind, NULL::jsonb AS vars, NULL::jsonb AS provider_outcome, NULL::timestamptz AS created_at, NULL::timestamptz AS updated_at, NULL::boolean AS provider_outcome_is_null WHERE (1 / 0) = 0`,
      `CREATE VIEW "${brokenSchema}".user_mycashbacks AS SELECT NULL::text AS id WHERE (1 / 0) = 0`,
      `CREATE VIEW "${brokenSchema}".fee_rates AS SELECT NULL::bigint AS row_id, NULL::text AS id, NULL::numeric AS system, NULL::boolean AS system_stored, NULL::text AS system_kind, NULL::text AS system_raw, NULL::numeric AS max_cap, NULL::boolean AS max_cap_stored, NULL::text AS max_cap_kind, NULL::text AS max_cap_raw WHERE (1 / 0) = 0`,
      `CREATE VIEW "${brokenSchema}".withdraws AS SELECT NULL::text AS id, NULL::text AS user_id, NULL::text AS user_id_kind, NULL::text AS status, NULL::jsonb AS status_raw, NULL::numeric AS amount_total, NULL::jsonb AS amount_total_raw, NULL::numeric AS amount_net, NULL::text AS amount_net_kind, NULL::jsonb AS amount_net_raw, NULL::text AS currency, NULL::text AS currency_kind, NULL::jsonb AS currency_raw, NULL::timestamptz AS created_at, NULL::text AS created_at_kind, NULL::jsonb AS created_at_raw, NULL::timestamptz AS updated_at, NULL::timestamptz AS approved_at, NULL::timestamptz AS paid_at, NULL::timestamptz AS returned_at, NULL::text[] AS stored_null_keys, NULL::text[] AS stored_absent_keys, NULL::jsonb AS extra WHERE (1 / 0) = 0`,
      `CREATE VIEW "${brokenSchema}".conversions AS SELECT NULL::text AS id, NULL::text AS user_id, NULL::text AS user_id_kind, NULL::text AS aff_sub1, NULL::bigint AS offer_id, NULL::text AS source, NULL::bigint AS catalog_offer_id, NULL::text AS catalog_offer_source, NULL::numeric AS catalog_max_cap, NULL::text AS attribution_source, NULL::text AS offer_name, NULL::boolean AS quest_synthetic_reward, NULL::text AS conversion_status, NULL::jsonb AS conversion_status_raw, NULL::text AS currency, NULL::numeric AS payout, NULL::text AS payout_kind, NULL::jsonb AS payout_raw, NULL::numeric AS terms_fee_percent, NULL::numeric AS terms_max_cap, NULL::numeric AS locked_cashback, NULL::text AS locked_cashback_kind, NULL::boolean AS upsize_window_matched, NULL::numeric AS upsize_max_cap_snapshot, NULL::timestamptz AS datetime_conversion, NULL::text AS datetime_conversion_kind, NULL::jsonb AS datetime_conversion_raw, NULL::timestamptz AS lifecycle_occurred_at, NULL::timestamptz AS referral_bonus_reversal_open_at, NULL::timestamptz AS referral_bonus_reversal_final_at, NULL::timestamptz AS created_at, NULL::text AS created_at_kind, NULL::jsonb AS created_at_raw, NULL::text[] AS stored_null_keys, NULL::text[] AS stored_absent_keys, NULL::jsonb AS extra WHERE (1 / 0) = 0`,
      `CREATE VIEW "${brokenSchema}".offers AS SELECT NULL::text AS id, NULL::bigint AS seq, NULL::bigint AS offer_id, NULL::text AS source, NULL::numeric AS max_cap, NULL::text AS max_cap_kind, NULL::text[] AS stored_null_keys, NULL::numeric AS upsize_max_cap, NULL::text AS upsize_max_cap_kind, NULL::text AS upsize_start_date, NULL::text AS upsize_end_date, NULL::text AS upsize_start_time, NULL::text AS upsize_end_time WHERE (1 / 0) = 0`,
      `CREATE VIEW "${brokenSchema}".wallet_adjustments AS SELECT NULL::text AS id, NULL::text AS user_id, NULL::text AS type, NULL::numeric AS amount, NULL::text AS currency, NULL::text AS reason, NULL::timestamptz AS created_at, NULL::text AS created_at_kind, NULL::jsonb AS created_at_raw, NULL::text AS partner_reversal_kind, NULL::text AS partner_reversal_subject, NULL::text[] AS stored_null_keys, NULL::text[] AS stored_absent_keys, NULL::jsonb AS extra WHERE (1 / 0) = 0`,
      `CREATE VIEW "${brokenSchema}".points AS SELECT NULL::text AS id, NULL::text AS user_id, NULL::text AS user_id_kind, NULL::text AS type, NULL::jsonb AS type_raw, NULL::double precision AS point, NULL::text AS point_kind, NULL::jsonb AS point_raw, NULL::text AS action, NULL::timestamptz AS created_at, NULL::text AS created_at_kind, NULL::jsonb AS created_at_raw, NULL::text[] AS stored_null_keys, NULL::text[] AS stored_absent_keys WHERE (1 / 0) = 0`,
      `CREATE VIEW "${brokenSchema}".users AS SELECT NULL::text AS id, NULL::text AS referred_by, NULL::text AS referred_by_kind, NULL::jsonb AS referred_by_raw, NULL::text AS market, NULL::timestamptz AS created_at, NULL::text AS created_at_kind, NULL::jsonb AS created_at_raw, NULL::text[] AS stored_null_keys WHERE (1 / 0) = 0`,
    ];
    for (const ddl of brokenViews) {
      await pool.query(ddl);
    }
    adapter = new PostgresMemberActivityAdapter(pool, schema);
    msgAdapter = new PostgresMemberMessagesAdapter(pool, schema);
    brokenAdapter = new PostgresMemberActivityAdapter(pool, brokenSchema);
    brokenMsgAdapter = new PostgresMemberMessagesAdapter(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const harnessFor = (
    poolOf: () => Pool,
    actOf: () => PostgresMemberActivityAdapter,
    msgOf: () => PostgresMemberMessagesAdapter,
  ): MemberActivityContractHarness => {
    const tbl = (name: string) => pgTable(name, schema);
    const reset = async () => {
      seedCounter = 1;
      await poolOf().query(
        `TRUNCATE TABLE "${schema}".notification_deliveries, "${schema}".user_mycashbacks, "${schema}".fee_rates, "${schema}".withdraws, "${schema}".conversions, "${schema}".offers, "${schema}".wallet_adjustments, "${schema}".points, "${schema}".users RESTART IDENTITY CASCADE`,
      );
    };

    const insertRow = async (kind: StoreKind, row: Record<string, unknown>) => {
      const seq = seedCounter++;
      const id = toHexId(row._id, seq);

      switch (kind) {
        case 'myCashback': {
          await poolOf().query(
            pgSql`INSERT INTO ${tbl('user_mycashbacks')} (id, buyer_id, buyer_token, balance_stored, banned_stored)
              VALUES (${id}, ${String(row.buyerId ?? `buyer-${seq}`)}, ${String(row.buyerToken ?? '')}, FALSE, FALSE)`.compile(),
          );
          break;
        }
        case 'feeRates': {
          const hasSys = Object.prototype.hasOwnProperty.call(row, 'system');
          const sysVal = hasSys ? row.system : undefined;
          const sysNull = hasSys && sysVal === null;
          const sysText =
            hasSys && sysVal !== null && typeof sysVal !== 'number';
          const sysNum = typeof sysVal === 'number' ? sysVal : null;

          const hasCap = Object.prototype.hasOwnProperty.call(row, 'max_cap');
          const capVal = hasCap ? row.max_cap : undefined;
          const capNull = hasCap && capVal === null;
          const capText =
            hasCap && capVal !== null && typeof capVal !== 'number';
          const capNum = typeof capVal === 'number' ? capVal : null;

          await poolOf().query(
            pgSql`INSERT INTO ${tbl('fee_rates')} (
                id, system, system_stored, system_kind, system_raw,
                max_cap, max_cap_stored, max_cap_kind, max_cap_raw, created_at
              ) VALUES (
                ${id},
                ${sysNum},
                ${hasSys ? true : null},
                ${sysNull ? 'null' : sysText ? 'text' : sysNum !== null ? 'number' : null},
                ${sysText ? String(sysVal) : null},
                ${capNum},
                ${hasCap ? true : null},
                ${capNull ? 'null' : capText ? 'text' : capNum !== null ? 'number' : null},
                ${capText ? String(capVal) : null},
                ${row.createdAt instanceof Date ? row.createdAt.toISOString() : null}::timestamptz
              )`.compile(),
          );
          break;
        }
        case 'users': {
          const hasCreated = Object.prototype.hasOwnProperty.call(
            row,
            'createdAt',
          );
          const createdIsText = typeof row.createdAt === 'string';
          const refVal = row.referred_by;
          const refKind =
            refVal instanceof Types.ObjectId
              ? 'objectid'
              : typeof refVal === 'string'
                ? 'string'
                : null;
          const refText =
            refVal instanceof Types.ObjectId
              ? refVal.toHexString()
              : typeof refVal === 'string'
                ? refVal
                : null;
          await poolOf().query(
            pgSql`INSERT INTO ${tbl('users')} (
                id, id_firebase, email, username, referred_by, referred_by_kind, market,
                created_at, created_at_kind, created_at_raw
              ) VALUES (
                ${id},
                ${String(row.id_firebase ?? `fb-${seq}`)},
                ${typeof row.email === 'string' ? row.email : null},
                ${typeof row.username === 'string' ? row.username : null},
                ${refText},
                ${refKind},
                ${typeof row.market === 'string' ? row.market : null},
                ${hasCreated && !createdIsText ? toIso(row.createdAt) : null}::timestamptz,
                ${createdIsText ? 'string' : hasCreated ? 'date' : null},
                ${createdIsText ? JSON.stringify(row.createdAt) : null}::jsonb
              )`.compile(),
          );
          break;
        }
        case 'withdraws': {
          const absentKeys: string[] = [];
          const nullKeys: string[] = [];
          const kinds: Record<string, string> = {};
          const readDateCol = (field: string, colName: string) => {
            if (!Object.prototype.hasOwnProperty.call(row, field)) {
              absentKeys.push(colName);
              return null;
            }
            const v = row[field];
            if (v === null) {
              nullKeys.push(colName);
              return null;
            }
            if (typeof v === 'string') {
              kinds[field] = 'string';
              return new Date('2026-01-01T00:00:00.000Z').toISOString();
            }
            return (v as Date).toISOString();
          };
          const createdIsText = typeof row.createdAt === 'string';
          if (!Object.prototype.hasOwnProperty.call(row, 'createdAt')) {
            absentKeys.push('created_at');
          } else if (row.createdAt === null) {
            nullKeys.push('created_at');
          }
          const updatedIso = readDateCol('updatedAt', 'updated_at');
          const approvedIso = readDateCol('approved_at', 'approved_at');
          const paidIso = readDateCol('paid_at', 'paid_at');
          const returnedIso = readDateCol('returned_at', 'returned_at');
          const extra =
            Object.keys(kinds).length > 0 ? { __kinds: kinds } : null;

          await poolOf().query(
            pgSql`INSERT INTO ${tbl('withdraws')} (
                id, user_id, user_id_kind, status, method, conversion_id,
                amount_total, amount_net, percent_fee, currency,
                account_number, idempotency_key,
                created_at, created_at_kind, created_at_raw,
                updated_at, approved_at, paid_at, returned_at,
                stored_absent_keys, stored_null_keys, extra
              ) VALUES (
                ${id},
                ${toHexId(row.user_id, seq)},
                ${row.user_id instanceof Types.ObjectId ? 'objectid' : 'string'},
                ${String(row.status ?? 'pending')},
                ${String(row.method ?? 'bank')},
                ${[] as number[]}::bigint[],
                ${Number(row.amount_total ?? 0)},
                ${Number(row.amount_net ?? 0)},
                ${Number(row.percent_fee ?? 0)},
                ${String(row.currency ?? 'THB')},
                ${typeof row.account_number === 'string' ? row.account_number : null},
                ${typeof row.idempotency_key === 'string' ? row.idempotency_key : `w-idem-${seq}`},
                ${Object.prototype.hasOwnProperty.call(row, 'createdAt') && !createdIsText && row.createdAt !== null ? toIso(row.createdAt) : null}::timestamptz,
                ${createdIsText ? 'string' : row.createdAt instanceof Date ? 'date' : null},
                ${createdIsText ? JSON.stringify(row.createdAt) : null}::jsonb,
                ${updatedIso}::timestamptz,
                ${approvedIso}::timestamptz,
                ${paidIso}::timestamptz,
                ${returnedIso}::timestamptz,
                ${absentKeys.length ? absentKeys : null}::text[],
                ${nullKeys.length ? nullKeys : null}::text[],
                ${extra ? JSON.stringify(extra) : null}::jsonb
              )`.compile(),
          );
          break;
        }
        case 'conversions': {
          const absentKeys: string[] = [];
          const nullKeys: string[] = [];
          const kinds: Record<string, string> = {};
          const hasDt = Object.prototype.hasOwnProperty.call(
            row,
            'datetime_conversion',
          );
          const dtIsText = typeof row.datetime_conversion === 'string';
          if (!hasDt) absentKeys.push('datetime_conversion');
          else if (row.datetime_conversion === null)
            nullKeys.push('datetime_conversion');

          const readOptDate = (field: string) => {
            if (!Object.prototype.hasOwnProperty.call(row, field)) {
              absentKeys.push(field);
              return null;
            }
            const v = row[field];
            if (v === null) {
              nullKeys.push(field);
              return null;
            }
            if (typeof v === 'string') {
              kinds[field] = 'string';
              return new Date('2026-01-01T00:00:00.000Z').toISOString();
            }
            return (v as Date).toISOString();
          };
          const lcIso = readOptDate('lifecycle_occurred_at');
          const rboIso = readOptDate('referral_bonus_reversal_open_at');
          const rbfIso = readOptDate('referral_bonus_reversal_final_at');

          const hasUserId = Object.prototype.hasOwnProperty.call(
            row,
            'user_id',
          );
          if (!hasUserId) absentKeys.push('user_id');
          else if (row.user_id === null) nullKeys.push('user_id');

          const hasQsr = Object.prototype.hasOwnProperty.call(
            row,
            'quest_synthetic_reward',
          );
          if (!hasQsr) absentKeys.push('quest_synthetic_reward');
          else if (row.quest_synthetic_reward === null)
            nullKeys.push('quest_synthetic_reward');

          const extra =
            Object.keys(kinds).length > 0 ? { __kinds: kinds } : null;

          await poolOf().query(
            pgSql`INSERT INTO ${tbl('conversions')} (
                id, conversion_id, offer_id, source, offer_name, merchant_id,
                user_id, user_id_kind, aff_sub1, market, conversion_status, currency,
                sale_amount, payout, quest_synthetic_reward,
                datetime_conversion, datetime_conversion_kind, datetime_conversion_raw,
                lifecycle_occurred_at, referral_bonus_reversal_open_at, referral_bonus_reversal_final_at,
                stored_absent_keys, stored_null_keys, extra
              ) VALUES (
                ${id},
                ${Number(row.conversion_id ?? 800_000 + seq)},
                ${Number(row.offer_id ?? 701)},
                ${typeof row.source === 'string' ? row.source : null},
                ${String(row.offer_name ?? 'Synthetic Shop')},
                ${Number(row.merchant_id ?? 1)},
                ${hasUserId && row.user_id !== null ? toHexId(row.user_id, seq) : null},
                ${row.user_id instanceof Types.ObjectId ? 'objectid' : typeof row.user_id === 'string' ? 'string' : null},
                ${typeof row.aff_sub1 === 'string' ? row.aff_sub1 : null},
                ${typeof row.market === 'string' ? row.market : null},
                ${String(row.conversion_status ?? 'pending')},
                ${String(row.currency ?? 'THB')},
                ${Number(row.sale_amount ?? 0)},
                ${Number(row.payout ?? 0)},
                ${hasQsr && typeof row.quest_synthetic_reward === 'boolean' ? row.quest_synthetic_reward : null},
                ${hasDt && !dtIsText && row.datetime_conversion !== null ? toIso(row.datetime_conversion) : new Date('2026-01-01T00:00:00.000Z').toISOString()}::timestamptz,
                ${dtIsText ? 'string' : hasDt && row.datetime_conversion instanceof Date ? 'date' : null},
                ${dtIsText ? JSON.stringify(row.datetime_conversion) : null}::jsonb,
                ${lcIso}::timestamptz,
                ${rboIso}::timestamptz,
                ${rbfIso}::timestamptz,
                ${absentKeys.length ? absentKeys : null}::text[],
                ${nullKeys.length ? nullKeys : null}::text[],
                ${extra ? JSON.stringify(extra) : null}::jsonb
              )`.compile(),
          );
          break;
        }
        case 'offers': {
          await poolOf().query(
            pgSql`INSERT INTO ${tbl('offers')} (
                id, offer_id, source, offer_name, max_cap, max_cap_kind, seq
              ) VALUES (
                ${id},
                ${typeof row.offer_id === 'number' ? row.offer_id : null},
                ${typeof row.source === 'string' ? row.source : null},
                ${typeof row.offer_name === 'string' ? row.offer_name : null},
                ${typeof row.max_cap === 'number' ? row.max_cap : null},
                ${typeof row.max_cap === 'number' ? 'number' : null},
                ${seq}
              )`.compile(),
          );
          break;
        }
        case 'adjustments': {
          const hasCreated = Object.prototype.hasOwnProperty.call(
            row,
            'createdAt',
          );
          const createdIsText = typeof row.createdAt === 'string';
          const pr = row.partner_reversal as
            Record<string, unknown> | undefined;
          await poolOf().query(
            pgSql`INSERT INTO ${tbl('wallet_adjustments')} (
                id, user_id, type, amount, currency, reason,
                admin_id, admin_name, idempotency_key, idempotency_effect_hash,
                partner_reversal_kind, partner_reversal_subject,
                created_at, created_at_kind, created_at_raw
              ) VALUES (
                ${id},
                ${toHexId(row.user_id, seq)},
                ${String(row.type ?? 'credit')},
                ${Number(row.amount ?? 0)},
                ${typeof row.currency === 'string' ? row.currency : null},
                ${String(row.reason ?? 'Synthetic note')},
                'admin-1',
                'Admin',
                ${typeof row.idempotency_key === 'string' ? row.idempotency_key : `adj-idem-${seq}`},
                ${`hash-${seq}`},
                ${typeof pr?.kind === 'string' ? pr.kind : null},
                ${typeof pr?.subject === 'string' ? pr.subject : null},
                ${hasCreated && !createdIsText ? toIso(row.createdAt) : null}::timestamptz,
                ${createdIsText ? 'string' : hasCreated ? 'date' : null},
                ${createdIsText ? JSON.stringify(row.createdAt) : null}::jsonb
              )`.compile(),
          );
          break;
        }
        case 'points': {
          const hasCreated = Object.prototype.hasOwnProperty.call(
            row,
            'createdAt',
          );
          const createdIsText = typeof row.createdAt === 'string';
          await poolOf().query(
            pgSql`INSERT INTO ${tbl('points')} (
                id, user_id, user_id_kind, point, type, action, idempotency_key,
                created_at, created_at_kind, created_at_raw
              ) VALUES (
                ${id},
                ${toHexId(row.user_id, seq)},
                ${row.user_id instanceof Types.ObjectId ? 'objectid' : 'string'},
                ${Number(row.point ?? 0)},
                ${String(row.type ?? 'add')},
                ${String(row.action ?? 'Synthetic quest')},
                ${typeof row.idempotency_key === 'string' ? row.idempotency_key : `pt-idem-${seq}`},
                ${hasCreated && !createdIsText ? toIso(row.createdAt) : null}::timestamptz,
                ${createdIsText ? 'string' : hasCreated ? 'date' : null},
                ${createdIsText ? JSON.stringify(row.createdAt) : null}::jsonb
              )`.compile(),
          );
          break;
        }
        case 'deliveries': {
          const hasCreated = Object.prototype.hasOwnProperty.call(
            row,
            'createdAt',
          );
          await poolOf().query(
            pgSql`INSERT INTO ${tbl('notification_deliveries')} (
                id, user_id, event_key, channel, idempotency_key, status,
                provider_message_id, sent_at, provider_error_kind, vars, provider_outcome, created_at, updated_at
              ) VALUES (
                ${id},
                ${toHexId(row.user_id, seq)},
                ${String(row.event_key ?? 'withdrawal.paid')},
                ${String(row.channel ?? 'email')},
                ${typeof row.idempotency_key === 'string' ? row.idempotency_key : `del-${seq}`},
                ${typeof row.status === 'string' ? row.status : null},
                ${typeof row.provider_message_id === 'string' ? row.provider_message_id : null},
                ${row.sent_at instanceof Date ? row.sent_at.toISOString() : null}::timestamptz,
                ${typeof row.provider_error_kind === 'string' ? row.provider_error_kind : null},
                ${row.vars !== undefined ? JSON.stringify(row.vars) : null}::jsonb,
                ${row.provider_outcome !== undefined ? JSON.stringify(row.provider_outcome) : null}::jsonb,
                ${hasCreated && row.createdAt instanceof Date ? row.createdAt.toISOString() : null}::timestamptz,
                now()
              )`.compile(),
          );
          break;
        }
      }
    };

    return {
      activity: actOf,
      messages: msgOf,
      brokenActivity: () => brokenAdapter,
      brokenMessages: () => brokenMsgAdapter,
      supportsTextUserId: false,
      supportsDuplicateOfferIdentity: false,
      reset,
      store: async (kind, ...rows) => {
        for (const row of rows) {
          await insertRow(kind, row);
        }
      },
    };
  };

  describeMemberActivityPortContract('PostgresMemberActivityAdapter', () =>
    harnessFor(
      () => pool,
      () => adapter,
      () => msgAdapter,
    ),
  );

  describeZones(`under database TimeZone=${ZONE}`, () => {
    let tzPool: Pool;
    let tzAdapter: PostgresMemberActivityAdapter;
    let tzMsgAdapter: PostgresMemberMessagesAdapter;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query<{ name: string }>(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = current.rows[0].name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      tzPool = server.newPool(4);
      tzAdapter = new PostgresMemberActivityAdapter(tzPool, schema);
      tzMsgAdapter = new PostgresMemberMessagesAdapter(tzPool, schema);
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      if (database) {
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      }
    });

    describeMemberActivityPortContract(
      `PostgresMemberActivityAdapter (${ZONE})`,
      () =>
        harnessFor(
          () => tzPool,
          () => tzAdapter,
          () => tzMsgAdapter,
        ),
    );
  });

  it('rejects on broken views rather than returning empty on member activity reads', async () => {
    const memberId = 'a70100000000000000000001';
    await expect(
      brokenAdapter.findMyCashbackAccount(memberId),
    ).rejects.toThrow();
    await expect(brokenAdapter.firstFeeRate()).rejects.toThrow();
    await expect(
      brokenAdapter.eventRows(
        {
          type: 'cashback_tracked',
          memberId,
          search: '',
          countrySet: 'all',
        },
        10,
        null,
      ),
    ).rejects.toThrow();
    await expect(
      brokenAdapter.countEvents({
        type: 'cashback_tracked',
        memberId,
        search: '',
        countrySet: 'all',
      }),
    ).rejects.toThrow();
  });
});
