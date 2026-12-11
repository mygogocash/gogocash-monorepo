import { Types } from 'mongoose';

import { asIsoOrNull } from 'src/customer-billing/postgres-billing.helpers';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgPoolConnection } from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import { plainRows } from 'src/offer/offer-plain-rows';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describeAdminMyCashbackUsersPortContract } from './admin-mycashback-users.port.contract';
import { PostgresAdminMyCashbackUsersAdapter } from './admin-mycashback-users.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-mycashback-users postgres spec] skipped: ${skipReason}`);
}

type Pool = ReturnType<TestPostgres['newPool']>;
type Row = Record<string, unknown>;

const OBJECT_ID_RE = /^[0-9a-f]{24}$/i;

function toHexId(val: unknown): string {
  return val instanceof Types.ObjectId ? val.toHexString() : String(val);
}

const KNOWN_ACCOUNT_KEYS = new Set([
  '_id',
  'buyerId',
  'buyerToken',
  'phoneNumber',
  'email',
  'publisherId',
  'balance',
  'binded',
  'firstName',
  'lastName',
  'facebookIdentity',
  'instagramIdentity',
  'twitterIdentity',
  'lineIdentity',
  'metadata',
  'rating',
  'address',
  'city',
  'zipCode',
  'banned',
  'bannedNote',
  'note',
  'gender',
  'creditScoreType',
  'isReSeller',
  'dateOfBirth',
  'emailVerified',
  'phoneNumberVerified',
  'flags',
  'pictureProfile',
  'withdrawalPassword',
  'createdAt',
  'updatedAt',
]);

async function seedAccount(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const id = toHexId(row._id).toLowerCase();
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (!KNOWN_ACCOUNT_KEYS.has(k)) {
      extra[k] = plainRows([v])[0];
    }
  }
  if (typeof row.buyerToken === 'string') {
    extra.buyerToken = row.buyerToken;
  }

  const hasBalance =
    Object.prototype.hasOwnProperty.call(row, 'balance') &&
    Array.isArray(row.balance);
  const hasBanned = Object.prototype.hasOwnProperty.call(row, 'banned');
  const metadata =
    row.metadata && typeof row.metadata === 'object'
      ? (row.metadata as Record<string, unknown>)
      : {};
  const flags =
    row.flags && typeof row.flags === 'object'
      ? (row.flags as Record<string, unknown>)
      : {};

  await pool.query(
    `INSERT INTO "${schema}".user_mycashbacks (
       id, buyer_id, buyer_token, phone_number, email, publisher_id,
       balance_stored, binded, first_name, last_name,
       facebook_identity, instagram_identity, twitter_identity, line_identity,
       metadata_current_language, metadata_first_time_bonus_amount,
       metadata_got_first_time_bonus, metadata_joined_stair_sequence_bonus,
       metadata_joined_stair_sequence_bonus_at, metadata_joined_vip_bonus,
       metadata_joined_vip_bonus_at, rating, address, city, zip_code,
       banned, banned_stored, banned_note, note, gender, credit_score_type,
       is_re_seller, date_of_birth, email_verified, phone_number_verified,
       flags_has_request_tngd_token, flags_is_redirected_from_browser,
       picture_profile, withdrawal_password, created_at, updated_at, extra
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8, $9, $10,
       $11, $12, $13, $14,
       $15, $16,
       $17, $18,
       $19::timestamptz, $20,
       $21::timestamptz, $22, $23, $24, $25,
       $26, $27, $28, $29, $30, $31,
       $32, $33::timestamptz, $34, $35,
       $36, $37,
       $38, $39, $40::timestamptz, $41::timestamptz, $42::jsonb
     )`,
    [
      id,
      typeof row.buyerId === 'string' && row.buyerId.length > 0
        ? row.buyerId
        : null,
      typeof row.buyerToken === 'string' ? row.buyerToken : null,
      typeof row.phoneNumber === 'string' ? row.phoneNumber : null,
      typeof row.email === 'string' ? row.email : null,
      row.publisherId !== undefined && row.publisherId !== null
        ? toHexId(row.publisherId).toLowerCase()
        : null,
      hasBalance,
      typeof row.binded === 'boolean' ? row.binded : null,
      typeof row.firstName === 'string' ? row.firstName : null,
      typeof row.lastName === 'string' ? row.lastName : null,
      typeof row.facebookIdentity === 'string' ? row.facebookIdentity : null,
      typeof row.instagramIdentity === 'string' ? row.instagramIdentity : null,
      typeof row.twitterIdentity === 'string' ? row.twitterIdentity : null,
      typeof row.lineIdentity === 'string' ? row.lineIdentity : null,
      typeof metadata.current_language === 'string'
        ? metadata.current_language
        : null,
      metadata.first_time_bonus_amount !== undefined &&
      metadata.first_time_bonus_amount !== null
        ? String(metadata.first_time_bonus_amount)
        : null,
      typeof metadata.got_first_time_bonus === 'boolean'
        ? metadata.got_first_time_bonus
        : null,
      typeof metadata.joined_stair_sequence_bonus === 'boolean'
        ? metadata.joined_stair_sequence_bonus
        : null,
      asIsoOrNull(metadata.joined_stair_sequence_bonus_at),
      typeof metadata.joined_vip_bonus === 'boolean'
        ? metadata.joined_vip_bonus
        : null,
      asIsoOrNull(metadata.joined_vip_bonus_at),
      row.rating !== undefined && row.rating !== null
        ? String(row.rating)
        : null,
      typeof row.address === 'string' ? row.address : null,
      typeof row.city === 'string' ? row.city : null,
      typeof row.zipCode === 'string' ? row.zipCode : null,
      typeof row.banned === 'boolean' ? row.banned : null,
      hasBanned,
      typeof row.bannedNote === 'string' ? row.bannedNote : null,
      typeof row.note === 'string' ? row.note : null,
      typeof row.gender === 'string' ? row.gender : null,
      row.creditScoreType !== undefined && row.creditScoreType !== null
        ? String(row.creditScoreType)
        : null,
      typeof row.isReSeller === 'boolean' ? row.isReSeller : null,
      asIsoOrNull(row.dateOfBirth),
      typeof row.emailVerified === 'boolean' ? row.emailVerified : null,
      typeof row.phoneNumberVerified === 'boolean'
        ? row.phoneNumberVerified
        : null,
      typeof flags.hasRequestTngdToken === 'boolean'
        ? flags.hasRequestTngdToken
        : null,
      typeof flags.isRedirectedFromBrowser === 'boolean'
        ? flags.isRedirectedFromBrowser
        : null,
      typeof row.pictureProfile === 'string' ? row.pictureProfile : null,
      typeof row.withdrawalPassword === 'string'
        ? row.withdrawalPassword
        : null,
      asIsoOrNull(row.createdAt),
      asIsoOrNull(row.updatedAt),
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
    ],
  );

  if (hasBalance) {
    const balance = row.balance as Row[];
    for (let i = 0; i < balance.length; i += 1) {
      const entry = balance[i];
      await pool.query(
        `INSERT INTO "${schema}".user_mycashback_balances (
           user_mycashback_id, balance_stored, array_index, entry_id,
           amount, currency, last_updated, created_at, updated_at
         ) VALUES (
           $1, true, $2, $3,
           $4, $5, $6::timestamptz, $7::timestamptz, $8::timestamptz
         )`,
        [
          id,
          i,
          entry._id !== undefined && entry._id !== null
            ? toHexId(entry._id).toLowerCase()
            : null,
          entry.amount !== undefined && entry.amount !== null
            ? String(entry.amount)
            : null,
          typeof entry.currency === 'string' ? entry.currency : null,
          asIsoOrNull(entry.lastUpdated ?? entry.last_updated),
          asIsoOrNull(entry.createdAt),
          asIsoOrNull(entry.updatedAt),
        ],
      );
    }
  }
}

const KNOWN_MEMBER_KEYS = new Set([
  '_id',
  'id_firebase',
  'email',
  'mobile',
  'market',
  'mycashback_linked_ids',
  'createdAt',
  'updatedAt',
]);

async function seedMember(pool: Pool, schema: string, row: Row): Promise<void> {
  const id = toHexId(row._id).toLowerCase();
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (!KNOWN_MEMBER_KEYS.has(k)) {
      extra[k] = plainRows([v])[0];
    }
  }
  if (
    Object.prototype.hasOwnProperty.call(row, 'mobile') &&
    typeof row.mobile !== 'string'
  ) {
    extra.mobile = plainRows([row.mobile])[0];
  }
  if (
    Object.prototype.hasOwnProperty.call(row, 'market') &&
    row.market === null
  ) {
    extra._pg_market_is_null = true;
  }

  const hasLinked = Object.prototype.hasOwnProperty.call(
    row,
    'mycashback_linked_ids',
  );
  const rawLinked = row.mycashback_linked_ids;
  let linkTargets: string[] = [];
  if (hasLinked) {
    if (rawLinked === null) {
      extra._pg_mycashback_linked_ids_null = true;
    } else if (Array.isArray(rawLinked)) {
      const allValidHex = rawLinked.every(
        (item) =>
          item instanceof Types.ObjectId ||
          (typeof item === 'string' && OBJECT_ID_RE.test(item)),
      );
      if (allValidHex) {
        linkTargets = rawLinked.map((item) => toHexId(item).toLowerCase());
      } else {
        extra._pg_mycashback_linked_ids_raw = plainRows([rawLinked])[0];
      }
    }
  }

  await pool.query(
    `INSERT INTO "${schema}".users (
       id, id_firebase, email, mobile, market, created_at, updated_at, extra
     ) VALUES (
       $1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz, $8::jsonb
     )`,
    [
      id,
      typeof row.id_firebase === 'string' ? row.id_firebase : `fb-${id}`,
      typeof row.email === 'string' ? row.email : null,
      typeof row.mobile === 'string' ? row.mobile : null,
      typeof row.market === 'string' ? row.market : null,
      asIsoOrNull(row.createdAt),
      asIsoOrNull(row.updatedAt),
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
    ],
  );

  for (let i = 0; i < linkTargets.length; i += 1) {
    await pool.query(
      `INSERT INTO "${schema}".user_mycashback_links (
         user_id, array_index, mycashback_id
       ) VALUES ($1, $2, $3)`,
      [id, i, linkTargets[i]],
    );
  }
}

function makeSlowConnection(pool: Pool): PgPoolConnection {
  return {
    query: (async (text: string, values?: readonly unknown[]) => {
      await pool.query('SELECT pg_sleep(0.16)');
      return pool.query(text, values as unknown[]);
    }) as Pool['query'],
    connect: (async () => {
      const client = await pool.connect();
      let slept = false;
      const origQuery = client.query.bind(client);
      return {
        query: (async (text: string, values?: readonly unknown[]) => {
          const trimmed = text.trim().toUpperCase();
          const isControl =
            trimmed.startsWith('BEGIN') ||
            trimmed.startsWith('COMMIT') ||
            trimmed.startsWith('ROLLBACK') ||
            trimmed.startsWith('SELECT SET_CONFIG') ||
            trimmed.startsWith('SET LOCAL');
          if (!slept && !isControl) {
            slept = true;
            await origQuery('SELECT pg_sleep(0.16)');
          }
          return origQuery(text, values as unknown[]);
        }) as Pool['query'],
        release: () => client.release(),
      };
    }) as Pool['connect'],
  };
}

describePostgres('PostgresAdminMyCashbackUsersAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('mcbusers');
    brokenSchema = await server.createSchema('mcbusersbroken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);

    await pool.query(
      `CREATE VIEW "${brokenSchema}".user_mycashbacks AS
         SELECT ''::text AS id, ''::text AS buyer_id, ''::text AS buyer_token,
                ''::text AS phone_number, ''::text AS email, ''::text AS publisher_id,
                false AS balance_stored, false AS binded, ''::text AS first_name,
                ''::text AS last_name, ''::text AS facebook_identity,
                ''::text AS instagram_identity, ''::text AS twitter_identity,
                ''::text AS line_identity, ''::text AS metadata_current_language,
                0::numeric AS metadata_first_time_bonus_amount,
                false AS metadata_got_first_time_bonus,
                false AS metadata_joined_stair_sequence_bonus,
                now() AS metadata_joined_stair_sequence_bonus_at,
                false AS metadata_joined_vip_bonus,
                now() AS metadata_joined_vip_bonus_at,
                0::numeric AS rating, ''::text AS address, ''::text AS city,
                ''::text AS zip_code, false AS banned, false AS banned_stored,
                ''::text AS banned_note, ''::text AS note, ''::text AS gender,
                0::numeric AS credit_score_type, false AS is_re_seller,
                now() AS date_of_birth, false AS email_verified,
                false AS phone_number_verified,
                false AS flags_has_request_tngd_token,
                false AS flags_is_redirected_from_browser,
                ''::text AS picture_profile, now() AS created_at,
                now() AS updated_at, NULL::jsonb AS extra
         WHERE 1 / 0 = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".user_mycashback_balances AS
         SELECT ''::text AS user_mycashback_id, 0 AS array_index,
                ''::text AS entry_id, 0::numeric AS amount,
                ''::text AS currency, now() AS last_updated,
                now() AS created_at, now() AS updated_at
         WHERE 1 / 0 = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".users AS
         SELECT ''::text AS id, ''::text AS id_firebase, ''::text AS email,
                ''::text AS mobile, ''::text AS market,
                now() AS created_at, now() AS updated_at, NULL::jsonb AS extra
         WHERE 1 / 0 = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".user_mycashback_links AS
         SELECT ''::text AS user_id, 0 AS array_index, ''::text AS mycashback_id
         WHERE 1 / 0 = 0`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeAdminMyCashbackUsersPortContract('PostgreSQL', () => ({
    port: () => new PostgresAdminMyCashbackUsersAdapter(pool, schema),
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".user_mycashback_balances, "${schema}".user_mycashbacks, "${schema}".user_mycashback_links, "${schema}".users CASCADE`,
      );
    },
    storeAccounts: async (...rows) => {
      for (const row of rows) await seedAccount(pool, schema, row);
    },
    storeMembers: async (...rows) => {
      for (const row of rows) await seedMember(pool, schema, row);
    },
    idOf: (hex) => hex.toLowerCase(),
    brokenPort: () =>
      new PostgresAdminMyCashbackUsersAdapter(pool, brokenSchema),
    isStoreFailure: (error) => {
      const code = sqlStateOf(error);
      return code === '22012' || code === '55000';
    },
    slowPort: () =>
      new PostgresAdminMyCashbackUsersAdapter(makeSlowConnection(pool), schema),
    isTimeLimit: (error) => sqlStateOf(error) === '57014',
  }));

  it('preserves UTC timestamps under a non-UTC session TimeZone', async () => {
    const tzPool = server.newPool();
    await tzPool.query(`SET TimeZone = 'America/New_York'`);
    const tzAdapter = new PostgresAdminMyCashbackUsersAdapter(tzPool, schema);
    await pool.query(
      `TRUNCATE "${schema}".user_mycashback_balances, "${schema}".user_mycashbacks, "${schema}".user_mycashback_links, "${schema}".users CASCADE`,
    );
    const createdAt = new Date('2026-11-01T05:00:00.000Z');
    await seedAccount(pool, schema, {
      _id: '000000000000000000000001',
      buyerId: 'tmn.tz',
      createdAt,
      updatedAt: createdAt,
      balance: [
        {
          _id: '000000000000000000000002',
          amount: 10,
          currency: 'THB',
          lastUpdated: createdAt,
        },
      ],
    });
    const found = await tzAdapter.findMyCashbackUserById(
      '000000000000000000000001',
    );
    if (!found) throw new Error('expected found row');
    expect((found.createdAt as Date).toISOString()).toBe(
      createdAt.toISOString(),
    );
    expect(
      ((found.balance as Row[])[0].lastUpdated as Date).toISOString(),
    ).toBe(createdAt.toISOString());
    await tzPool.end();
  });

  it('refuses an unsafe schema identifier', () => {
    expect(
      () =>
        new PostgresAdminMyCashbackUsersAdapter(
          {} as PgPoolConnection,
          'Bad-Schema',
        ),
    ).toThrow(/schema/);
  });
});
