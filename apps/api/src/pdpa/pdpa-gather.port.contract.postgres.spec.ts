import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describePdpaGatherMongoIdContract,
  describePdpaGatherPortContract,
  StoredId,
  type PdpaGatherSection,
} from './pdpa-gather.port.contract';
import { PostgresPdpaGatherAdapter } from './pdpa-gather.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[pdpa gather postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Row = Record<string, unknown>;
let seedSeq = 1;

const SECTION_TABLES: Record<PdpaGatherSection, string> = {
  members: 'users',
  myCashbacks: 'user_mycashbacks',
  withdrawMethods: 'withdraw_methods',
  withdrawals: 'withdraws',
  favoriteOffers: 'favorite_offers',
  missingOrderClaims: 'mission_orders',
  points: 'points',
  socialRewards: 'social_rewards',
  deeplinks: 'deeplinks',
  affiliateMintReservations: 'affiliate_mint_reservations',
  offerActivations: 'gogosense_activation_events',
  gototrackSettings: 'gogosense_user_settings',
  termsAcceptances: 'terms_acceptances',
  termsDecisions: 'terms_decisions',
  goGoPassMemberships: 'memberships',
  goGoPassEnrollmentPermits: 'gogopass_enrollment_permits',
  spendWallets: 'spend_wallets',
  spendCategories: 'spend_categories',
  spendTransactions: 'spend_txs',
  commerceOrders: 'commerce_orders',
};

function defineOwn(target: Row, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function hexId(value: unknown): string {
  if (value instanceof StoredId) return value.text.toLowerCase();
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  if (typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value)) {
    return value.toLowerCase();
  }
  return new Types.ObjectId().toHexString();
}

function isObjectIdValue(value: unknown): boolean {
  if (value instanceof StoredId) return true;
  if (value instanceof Types.ObjectId) return true;
  if (value && typeof value === 'object') {
    const rec = value as { _bsontype?: unknown };
    return rec._bsontype === 'ObjectId';
  }
  return false;
}

function userKindOf(value: unknown): 'objectid' | 'string' {
  return isObjectIdValue(value) ? 'objectid' : 'string';
}

function userTextOf(value: unknown): string {
  if (value instanceof StoredId) return value.text.toLowerCase();
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  if (isObjectIdValue(value)) {
    return (value as { toHexString(): string }).toHexString().toLowerCase();
  }
  return String(value ?? '');
}

function toJsonRaw(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (value instanceof StoredId) {
    return { $oid: value.text.toLowerCase() };
  }
  if (isObjectIdValue(value)) {
    return {
      $oid: (value as { toHexString(): string }).toHexString().toLowerCase(),
    };
  }
  if (value instanceof Date) {
    return { $date: value.toISOString() };
  }
  if (Array.isArray(value)) {
    return value.map((item) => toJsonRaw(item));
  }
  if (typeof value === 'object') {
    const out: Row = {};
    for (const key of Object.keys(value as Row)) {
      defineOwn(out, key, toJsonRaw((value as Row)[key]));
    }
    return out;
  }
  return value;
}

function buildExtra(row: Row, exclude: ReadonlySet<string>): Row {
  const extra: Row = {};
  for (const key of Object.keys(row)) {
    if (exclude.has(key)) continue;
    defineOwn(extra, key, toJsonRaw(row[key]));
  }
  return extra;
}

async function createBrokenPdpaViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  for (const table of Object.values(SECTION_TABLES)) {
    await pool.query(`
      CREATE VIEW "${brokenSchema}"."${table}" AS
      SELECT * FROM "${schema}"."${table}" WHERE (1 / 0) = 0
      UNION ALL
      SELECT * FROM "${schema}"."${table}" WHERE false;
    `);
  }
}

async function storeSectionRows(
  pool: Pool,
  schema: string,
  section: PdpaGatherSection,
  rows: readonly Row[],
): Promise<void> {
  for (const row of rows) {
    const idHex = hexId(row._id);

    switch (section) {
      case 'members': {
        const extra = buildExtra(row, new Set(['_id', 'id_firebase']));
        if (!isObjectIdValue(row._id)) {
          defineOwn(extra, 'id_kind', 'string');
        }
        const hasFirebase = Object.prototype.hasOwnProperty.call(
          row,
          'id_firebase',
        );
        if (!hasFirebase) {
          defineOwn(extra, '__absent_keys', ['id_firebase']);
        }
        await pool.query(
          `INSERT INTO "${schema}".users (id, id_firebase, extra) VALUES ($1, $2, $3::jsonb)`,
          [
            idHex,
            hasFirebase ? String(row.id_firebase) : `__absent__:${idHex}`,
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'myCashbacks': {
        const extra = buildExtra(row, new Set(['_id', 'buyer_id']));
        if (!isObjectIdValue(row._id)) {
          defineOwn(extra, 'id_kind', 'string');
        }
        const hasBuyerId = Object.prototype.hasOwnProperty.call(
          row,
          'buyer_id',
        );
        await pool.query(
          `
          INSERT INTO "${schema}".user_mycashbacks (
            id, buyer_id, balance_stored, banned_stored, stored_absent_keys, extra
          ) VALUES ($1, $2, false, false, $3::text[], $4::jsonb)
          `,
          [
            idHex,
            hasBuyerId ? String(row.buyer_id) : `__absent__:${idHex}`,
            hasBuyerId ? null : ['buyer_id'],
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'withdrawMethods': {
        const absents = [
          'account_no',
          'account_name',
          'bank_name',
          'bank_code',
        ].filter((k) => !Object.prototype.hasOwnProperty.call(row, k));
        const extra = buildExtra(
          row,
          new Set([
            '_id',
            'user_id',
            'account_no',
            'account_name',
            'bank_name',
            'bank_code',
          ]),
        );
        await pool.query(
          `
          INSERT INTO "${schema}".withdraw_methods (
            id, account_no, account_name, bank_name, bank_code,
            user_id, user_id_kind, stored_absent_keys, extra
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text[], $9::jsonb)
          `,
          [
            idHex,
            typeof row.account_no === 'string' ? row.account_no : '',
            typeof row.account_name === 'string' ? row.account_name : '',
            typeof row.bank_name === 'string' ? row.bank_name : '',
            typeof row.bank_code === 'string' ? row.bank_code : '',
            hexId(row.user_id),
            userKindOf(row.user_id),
            absents.length > 0 ? absents : null,
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'withdrawals': {
        const absents = [
          'amount_total',
          'amount_net',
          'percent_fee',
          'status',
          'method',
          'conversion_id',
          'currency',
        ].filter((k) => !Object.prototype.hasOwnProperty.call(row, k));
        const extra = buildExtra(
          row,
          new Set([
            '_id',
            'user_id',
            'amount_total',
            'amount_net',
            'percent_fee',
            'status',
            'method',
            'conversion_id',
            'currency',
            'return_reason',
            'return_evidence_file',
          ]),
        );
        await pool.query(
          `
          INSERT INTO "${schema}".withdraws (
            id, amount_total, amount_net, percent_fee, status, method,
            user_id, user_id_kind, conversion_id, currency,
            return_reason, return_evidence_file, stored_absent_keys, extra
          ) VALUES ($1, $2::numeric, $3::numeric, $4::numeric, $5, $6, $7, $8, $9::bigint[], $10, $11, $12, $13::text[], $14::jsonb)
          `,
          [
            idHex,
            typeof row.amount_total === 'number' ? row.amount_total : 0,
            typeof row.amount_net === 'number' ? row.amount_net : 0,
            typeof row.percent_fee === 'number' ? row.percent_fee : 0,
            typeof row.status === 'string' ? row.status : 'pending',
            typeof row.method === 'string' ? row.method : 'bank',
            hexId(row.user_id),
            userKindOf(row.user_id),
            Array.isArray(row.conversion_id) ? row.conversion_id : [],
            typeof row.currency === 'string' ? row.currency : 'THB',
            typeof row.return_reason === 'string' ? row.return_reason : null,
            typeof row.return_evidence_file === 'string'
              ? row.return_evidence_file
              : null,
            absents.length > 0 ? absents : null,
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'favoriteOffers': {
        const extra = buildExtra(row, new Set(['_id', 'user_id']));
        await pool.query(
          `INSERT INTO "${schema}".favorite_offers (id, user_id, user_id_kind, extra) VALUES ($1, $2, $3, $4::jsonb)`,
          [
            idHex,
            userTextOf(row.user_id),
            userKindOf(row.user_id),
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'missingOrderClaims': {
        const extra = buildExtra(row, new Set(['_id', 'user_id']));
        await pool.query(
          `INSERT INTO "${schema}".mission_orders (id, user_id, user_id_kind, extra) VALUES ($1, $2, $3, $4::jsonb)`,
          [
            idHex,
            userTextOf(row.user_id),
            userKindOf(row.user_id),
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'points': {
        const absents = ['point', 'type', 'action'].filter(
          (k) => !Object.prototype.hasOwnProperty.call(row, k),
        );
        const extra = buildExtra(
          row,
          new Set(['_id', 'user_id', 'point', 'type', 'action']),
        );
        await pool.query(
          `
          INSERT INTO "${schema}".points (
            id, user_id, user_id_kind, point, type, action, stored_absent_keys, extra
          ) VALUES ($1, $2, $3, $4::double precision, $5, $6, $7::text[], $8::jsonb)
          `,
          [
            idHex,
            userTextOf(row.user_id),
            userKindOf(row.user_id),
            typeof row.point === 'number' ? row.point : 0,
            typeof row.type === 'string' ? row.type : 'add',
            typeof row.action === 'string' ? row.action : 'purchase',
            absents.length > 0 ? absents : null,
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'socialRewards': {
        const extra = buildExtra(row, new Set(['_id', 'user_id']));
        await pool.query(
          `INSERT INTO "${schema}".social_rewards (id, user_id, user_id_kind, extra) VALUES ($1, $2, $3, $4::jsonb)`,
          [
            idHex,
            userTextOf(row.user_id),
            userKindOf(row.user_id),
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'deeplinks': {
        const extra = buildExtra(row, new Set(['_id', 'user_id']));
        await pool.query(
          `INSERT INTO "${schema}".deeplinks (id, user_id, user_id_kind, extra) VALUES ($1, $2, $3, $4::jsonb)`,
          [
            idHex,
            userTextOf(row.user_id),
            userKindOf(row.user_id),
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'affiliateMintReservations': {
        const extra = buildExtra(row, new Set(['_id', 'user_id']));
        if (userKindOf(row.user_id) === 'string') {
          defineOwn(extra, 'user_id_kind', 'string');
        }
        await pool.query(
          `INSERT INTO "${schema}".affiliate_mint_reservations (id, user_id, user_id_kind, extra) VALUES ($1, $2, 'value', $3::jsonb)`,
          [userTextOf(row._id), hexId(row.user_id), JSON.stringify(extra)],
        );
        break;
      }

      case 'offerActivations': {
        const extra = buildExtra(row, new Set(['_id', 'user_id', 'source']));
        await pool.query(
          `INSERT INTO "${schema}".gogosense_activation_events (id, user_id, user_id_kind, source, extra) VALUES ($1, $2, $3, $4, $5::jsonb)`,
          [
            idHex,
            userTextOf(row.user_id),
            userKindOf(row.user_id),
            typeof row.source === 'string' ? row.source : null,
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'gototrackSettings': {
        const extra = buildExtra(row, new Set(['_id', 'user_id']));
        await pool.query(
          `
          INSERT INTO "${schema}".gogosense_user_settings (
            id, user_id, user_id_kind,
            enabled_present, usage_stats_enabled_present,
            notification_listener_enabled_present, screenshot_recovery_enabled_present,
            background_prompts_enabled_present, extra
          ) VALUES ($1, $2, $3, false, false, false, false, false, $4::jsonb)
          `,
          [
            idHex,
            userTextOf(row.user_id),
            userKindOf(row.user_id),
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'termsAcceptances': {
        const extra = buildExtra(row, new Set(['_id', 'user_id']));
        await pool.query(
          `INSERT INTO "${schema}".terms_acceptances (id, user_id, user_id_kind, extra) VALUES ($1, $2, $3, $4::jsonb)`,
          [
            idHex,
            hexId(row.user_id),
            userKindOf(row.user_id),
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'termsDecisions': {
        const extra = buildExtra(row, new Set(['_id', 'user_id']));
        await pool.query(
          `INSERT INTO "${schema}".terms_decisions (id, user_id, user_id_kind, extra) VALUES ($1, $2, $3, $4::jsonb)`,
          [
            idHex,
            hexId(row.user_id),
            userKindOf(row.user_id),
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'goGoPassMemberships': {
        const extra = buildExtra(row, new Set(['_id', 'user_id']));
        if (userKindOf(row.user_id) === 'string') {
          defineOwn(extra, 'user_id_kind', 'string');
        }
        await pool.query(
          `INSERT INTO "${schema}".memberships (id, user_id, extra) VALUES ($1, $2, $3::jsonb)`,
          [idHex, hexId(row.user_id), JSON.stringify(extra)],
        );
        break;
      }

      case 'goGoPassEnrollmentPermits': {
        const hasSlot = Object.prototype.hasOwnProperty.call(row, 'slot');
        const extra = buildExtra(row, new Set(['_id', 'user_id', 'slot']));
        if (!hasSlot) {
          defineOwn(extra, '__absent_keys', ['slot']);
        }
        await pool.query(
          `
          INSERT INTO "${schema}".gogopass_enrollment_permits (
            id, user_id, user_id_kind, slot, extra_fields
          ) VALUES ($1, $2, $3, $4::numeric, $5::jsonb)
          `,
          [
            idHex,
            userTextOf(row.user_id),
            userKindOf(row.user_id),
            hasSlot ? (row.slot as number) : -seedSeq++,
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'spendWallets': {
        const extra = buildExtra(row, new Set(['_id', 'user_id']));
        await pool.query(
          `INSERT INTO "${schema}".spend_wallets (id, user_id, user_id_kind, extra) VALUES ($1, $2, $3, $4::jsonb)`,
          [
            idHex,
            userTextOf(row.user_id),
            userKindOf(row.user_id),
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'spendCategories': {
        const extra = buildExtra(row, new Set(['_id', 'user_id']));
        await pool.query(
          `INSERT INTO "${schema}".spend_categories (id, user_id, user_id_kind, extra) VALUES ($1, $2, $3, $4::jsonb)`,
          [
            idHex,
            userTextOf(row.user_id),
            userKindOf(row.user_id),
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'spendTransactions': {
        const extra = buildExtra(row, new Set(['_id', 'user_id']));
        await pool.query(
          `INSERT INTO "${schema}".spend_txs (id, user_id, user_id_kind, extra) VALUES ($1, $2, $3, $4::jsonb)`,
          [
            idHex,
            userTextOf(row.user_id),
            userKindOf(row.user_id),
            JSON.stringify(extra),
          ],
        );
        break;
      }

      case 'commerceOrders': {
        const extra = buildExtra(row, new Set(['_id', 'user_id']));
        if (userKindOf(row.user_id) === 'objectid') {
          defineOwn(extra, 'user_id_kind', 'objectid');
        }
        await pool.query(
          `INSERT INTO "${schema}".commerce_orders (id, user_id, extra) VALUES ($1, $2, $3::jsonb)`,
          [idHex, userTextOf(row.user_id), JSON.stringify(extra)],
        );
        break;
      }
    }
  }
}

describePostgres('PostgresPdpaGatherAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool(6);
    await applyAllMigrations(pool, schema);
    await createBrokenPdpaViews(pool, schema, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const harness = (getPool: () => Pool = () => pool) => ({
    port: () => new PostgresPdpaGatherAdapter(getPool(), schema),
    reset: async () => {
      const truncateTargets = Object.values(SECTION_TABLES)
        .map((t) => `"${schema}"."${t}"`)
        .join(', ');
      await getPool().query(`TRUNCATE ${truncateTargets} CASCADE`);
    },
    store: async (section: PdpaGatherSection, rows: readonly Row[]) =>
      storeSectionRows(getPool(), schema, section, rows),
    brokenPort: () => new PostgresPdpaGatherAdapter(getPool(), brokenSchema),
    isStoreFailure: (error: unknown) =>
      error instanceof Error &&
      typeof (error as { code?: unknown }).code === 'string',
  });

  describePdpaGatherPortContract('PostgreSQL', () => harness());
  describePdpaGatherMongoIdContract('PostgreSQL', () => harness());

  describeZones(`with database TimeZone=${ZONE}`, () => {
    let zonedPool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = (current.rows[0] as { name: string }).name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonedPool = server.newPool(6);
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describePdpaGatherPortContract(`PostgreSQL (${ZONE})`, () =>
      harness(() => zonedPool),
    );
    describePdpaGatherMongoIdContract(`PostgreSQL (${ZONE})`, () =>
      harness(() => zonedPool),
    );
  });
});
