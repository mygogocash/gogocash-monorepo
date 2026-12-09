import path from 'node:path';

import { Module, type INestApplication } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { AdminForwarderGuard } from 'src/auth/admin-forwarder.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { EmailDeliveryError } from 'src/email/email-delivery-error';
import { EmailService } from 'src/email/email.service';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import {
  callLog,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { UserDataModule } from 'src/user/user-data.module';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from '../activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminInviteService } from '../admin-invite.service';
import { AdminController } from '../admin.controller';
import { AdminService } from '../admin.service';
import {
  RECORDING_ADMIN,
  type Row,
} from '../brand-grouping/testing/recorded-effects';
import {
  asCaller,
  setStepClock,
} from '../brand-grouping/testing/recording-kit';
import { ClosedBetaInviteService } from '../closed-beta-invite.service';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { AdminScopeModule } from '../scope/admin-scope.module';
import { without } from '../search/testing/search-recording-kit';
import { AdminSessionService } from '../session/admin-session.service';
import {
  applyEnvOverrides,
  checkF6Replayed,
  createAdminF6FakeConnectionModule,
  replayAdminF6HttpStep,
  startAdminF6HttpApp,
  startAdminF6Postgres,
  type AdminF6PostgresHandle,
  type PgQueryHook,
} from '../testing/admin-f6-recording.postgres';
import { AdminGuardAccountsPort } from '../user-admin/admin-guard-accounts.port';
import { UserAdminService } from '../user-admin/user-admin-service';
import { ADMIN_MYCASHBACK_CLAIM_PORT_PROVIDER } from './admin-mycashback-claim.mongo.adapter';
import { AdminMyCashbackClaimService } from './admin-mycashback-claim.service';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[admin-mycashback-claim.recorded.postgres.spec] skipped: ${skipReason}`,
  );
}

// The service imports bcrypt through a wildcard, which keeps the functions it
// had at load time, so `hash` is replaced before anything imports it.
jest.mock('bcrypt', () => {
  const real = jest.requireActual<typeof import('bcrypt')>('bcrypt');
  return { ...real, hash: jest.fn() };
});
// eslint-disable-next-line @typescript-eslint/no-require-imports
const bcrypt = require('bcrypt') as typeof import('bcrypt') & {
  hash: jest.Mock;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const nodeCrypto = require('node:crypto') as {
  randomInt: (min: number, max: number) => number;
};

const SCHEMA = 'public';
const DIR = path.resolve(
  __dirname,
  '../../test-support/recorded/admin-mycashback-claim',
);

const NOT_POSTGRES = new Set<string>([]);

const SEEDED_AT = new Date('2026-11-01T05:00:00.000Z');
const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');
const MINUTE = 60_000;

const CODE = '123456';
const WRONG_CODE = '654321';
const NEWER_CODE = '222222';
const CODE_HASH = bcrypt.hashSync(CODE, `$2b$04$${'.'.repeat(22)}`);
const NEWER_CODE_HASH = bcrypt.hashSync(NEWER_CODE, `$2b$04$${'/'.repeat(22)}`);
const HASH_MARKERS: Array<[string, string, string]> = [
  [CODE_HASH, CODE, `<bcrypt of the synthetic code ${CODE}>`],
  [NEWER_CODE_HASH, NEWER_CODE, `<bcrypt of the synthetic code ${NEWER_CODE}>`],
];

function fixedId(group: number, n: number): Types.ObjectId {
  return new Types.ObjectId(
    `6405${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(18, '0')}`,
  );
}
const memberId = (n: number) => fixedId(1, n);
const accountId = (n: number) => fixedId(2, n);
const codeId = (n: number) => fixedId(3, n);
const hex = (id: Types.ObjectId) => id.toHexString().toLowerCase();

const MEMBER = 1;
const OTHER_MEMBER = 2;

const ADDRESS = 'claim-one@example.invalid';
const OTHER_ADDRESS = 'claim-two@example.invalid';
const NATIONAL_PHONE = '0800000201';
const E164_PHONE = '+66800000201';

function memberRow(n: number, row: Row = {}): Row {
  return {
    _id: memberId(n),
    id_firebase: `synthetic-firebase-uid-${n}`,
    email: `member${n}@example.invalid`,
    market: 'TH',
    mycashback_linked_ids: [],
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

function accountRow(n: number, row: Row = {}): Row {
  return {
    _id: accountId(n),
    buyerId: `synthetic-buyer-${n}`,
    email: ADDRESS,
    phoneNumber: `0800000${(300 + n).toString()}`,
    firstName: 'Synthetic',
    lastName: `Buyer${n}`,
    banned: false,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

function codeRow(n: number, now: Date, row: Row = {}): Row {
  return {
    _id: codeId(n),
    userId: memberId(MEMBER),
    channel: 'email',
    target: ADDRESS,
    deliveryEmail: ADDRESS,
    otpHash: CODE_HASH,
    expiresAt: new Date(now.getTime() + 5 * MINUTE),
    attempts: 0,
    verified: false,
    linkedMyCashbackIds: [],
    conflictedMyCashbackIds: [],
    verifiedAt: null,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

type ClaimWorld = { members?: Row[]; accounts?: Row[]; codes?: Row[] };

function baseWorld(): ClaimWorld {
  return {
    members: [memberRow(MEMBER), memberRow(OTHER_MEMBER)],
    accounts: [
      accountRow(9, { email: 'claim-onf@example.invalid' }),
      accountRow(1),
    ],
    codes: [],
  };
}

type Send = 'sends' | 'not-delivered' | 'maybe-delivered' | 'render-fails';
type Around = (go: () => Promise<void>) => Promise<void>;

type StepContext = { hooks: PgQueryHook[] };
type PgAround = (ctx: StepContext) => Around;

type StepOptions = {
  world?: (now: Date) => ClaimWorld;
  as?: Row;
  send?: Send;
  around?: PgAround;
};

const caller: Row = structuredClone(RECORDING_ADMIN);
const APPROVER = { role: 'approver' };
const SUPPORT = { role: 'support' };
const CUSTOM = (permissions: string[]) => ({
  role: 'synthetic-custom-role',
  permissions,
});
const THAILAND = { scope: { kind: 'country', countryCodes: ['TH'] } };
const REGION = { scope: { kind: 'region', regionIds: ['sea'] } };
const NO_SUBJECT = { sub: '', username: '' };

const requestCode = (body: unknown): RecordedRequest => ({
  method: 'POST',
  path: '/admin/mycashback-claim/request',
  body,
});
const verifyCode = (body: unknown): RecordedRequest => ({
  method: 'POST',
  path: '/admin/mycashback-claim/verify',
  body,
});
const byEmail = (target = ADDRESS, member = MEMBER) => ({
  userId: hex(memberId(member)),
  channel: 'email',
  target,
});
const byPhone = (target = E164_PHONE, member = MEMBER) => ({
  userId: hex(memberId(member)),
  channel: 'phone',
  target,
});
const withCode = (body: Row, code = CODE) => ({ ...body, code });

const emails = callLog();
let send: Send = 'sends';
let beforeSendHook: (() => Promise<unknown>) | undefined;

const emailService = {
  sendMyCashbackLinkOtp: async (input: unknown) => {
    emails.record('sendMyCashbackLinkOtp', input);
    if (beforeSendHook) {
      await beforeSendHook();
    }
    if (send === 'not-delivered') throw new EmailDeliveryError('rejected');
    if (send === 'maybe-delivered') throw new EmailDeliveryError('network');
    if (send === 'render-fails') {
      throw new Error('synthetic template render failure');
    }
  },
};

function markHashes(value: unknown): unknown {
  if (typeof value === 'string') {
    let text = value;
    for (const [hash, , marker] of HASH_MARKERS) {
      text = text.split(hash).join(marker);
    }
    return text;
  }
  if (Array.isArray(value)) return value.map(markHashes);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Row).map(([key, inner]) => [
        key,
        markHashes(inner),
      ]),
    );
  }
  return value;
}

function sortedKeys(row: Row): Row {
  return Object.fromEntries(
    Object.keys(row)
      .sort()
      .map((key) => [key, row[key]]),
  );
}

function oidValue(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  return String(value).toLowerCase();
}

function isoOrNull(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

function jsonDate(value: string | Date | null): { $date: string } | null {
  if (value === null) return null;
  const iso = value instanceof Date ? value.toISOString() : value;
  return { $date: iso };
}

function jsonOid(hexId: string): { $oid: string } {
  return { $oid: hexId.toLowerCase() };
}

function canonicalStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalStringify).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.keys(value as Row)
      .sort()
      .map(
        (k) => `${JSON.stringify(k)}:${canonicalStringify((value as Row)[k])}`,
      );
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const utc = (col: string) =>
  `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${col}`;

const FakeConnModule = createAdminF6FakeConnectionModule();
const UNUSED_CONTROLLERS_DEPS = [
  AdminService,
  UserAdminService,
  AdminInviteService,
  ClosedBetaInviteService,
  AdminSessionService,
];

@Module({
  imports: [
    FakeConnModule,
    DataAccessModule,
    JwtModule.register({}),
    UserDataModule,
    AdminScopeModule,
  ],
  controllers: [AdminController],
  providers: [
    AdminMyCashbackClaimService,
    ADMIN_MYCASHBACK_CLAIM_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    TRANSACTION_PORT_PROVIDER,
    RolesGuard,
    { provide: AdminGuardAccountsPort, useValue: Object.freeze({}) },
    { provide: EmailService, useValue: emailService },
    ...UNUSED_CONTROLLERS_DEPS.map((provide) => ({
      provide,
      useValue: Object.freeze({}),
    })),
  ],
})
class ClaimRoutesPostgresModule {}

describePostgres('AdminMyCashbackClaim recorded parity (postgres 19)', () => {
  jest.setTimeout(120_000);
  let pg: AdminF6PostgresHandle;
  let pool: Pool;
  let app: INestApplication;
  let restoreEnv: (() => void) | undefined;
  const replayed = new Set<string>();

  async function snapshotClaimWorld(): Promise<{
    otps: Map<string, Row>;
    users: Map<string, Row>;
    accounts: Map<string, Row>;
  }> {
    const otpRes = await pool.query<{
      id: string;
      user_id: string;
      channel: string;
      target: string;
      delivery_email: string | null;
      otp_hash: string;
      expires_at: string;
      attempts: number;
      verified: boolean;
      linked_mycashback_ids: string[];
      conflicted_mycashback_ids: string[];
      verified_at: string | null;
      created_at: string | null;
      updated_at: string | null;
    }>(`
      SELECT id, user_id, channel, target, delivery_email, otp_hash,
             ${utc('expires_at')}, attempts, verified,
             linked_mycashback_ids, conflicted_mycashback_ids,
             ${utc('verified_at')}, ${utc('created_at')}, ${utc('updated_at')}
      FROM "${SCHEMA}".mycashback_claim_otps
      ORDER BY id COLLATE "C" ASC
    `);
    const otps = new Map<string, Row>();
    for (const r of otpRes.rows) {
      otps.set(
        r.id,
        sortedKeys({
          _id: jsonOid(r.id),
          userId: jsonOid(r.user_id),
          channel: r.channel,
          target: r.target,
          ...(r.delivery_email !== null
            ? { deliveryEmail: r.delivery_email }
            : {}),
          otpHash: r.otp_hash,
          expiresAt: jsonDate(r.expires_at),
          attempts: Number(r.attempts),
          verified: Boolean(r.verified),
          linkedMyCashbackIds: r.linked_mycashback_ids.map(jsonOid),
          conflictedMyCashbackIds: r.conflicted_mycashback_ids.map(jsonOid),
          verifiedAt: jsonDate(r.verified_at),
          ...(r.created_at !== null
            ? { createdAt: jsonDate(r.created_at) }
            : {}),
          ...(r.updated_at !== null
            ? { updatedAt: jsonDate(r.updated_at) }
            : {}),
        }),
      );
    }

    const linkRes = await pool.query<{
      user_id: string;
      mycashback_id: string;
    }>(`
      SELECT user_id, mycashback_id
      FROM "${SCHEMA}".user_mycashback_links
      ORDER BY user_id COLLATE "C" ASC, array_index ASC
    `);
    const linksByUser = new Map<string, Array<{ $oid: string }>>();
    for (const r of linkRes.rows) {
      const list = linksByUser.get(r.user_id) ?? [];
      list.push(jsonOid(r.mycashback_id));
      linksByUser.set(r.user_id, list);
    }

    const userRes = await pool.query<{
      id: string;
      id_firebase: string;
      email: string | null;
      market: string | null;
      disabled: boolean | null;
      anonymized_at: string | null;
      deletion_requested_at: string | null;
      mycashback_linked_at: string | null;
      mycashback_linked_by: string | null;
      mycashback_link_released_at: string | null;
      created_at: string | null;
      updated_at: string | null;
    }>(`
      SELECT id, id_firebase, email, market, disabled,
             ${utc('anonymized_at')}, ${utc('deletion_requested_at')},
             ${utc('mycashback_linked_at')}, mycashback_linked_by,
             ${utc('mycashback_link_released_at')},
             ${utc('created_at')}, ${utc('updated_at')}
      FROM "${SCHEMA}".users
      ORDER BY id COLLATE "C" ASC
    `);
    const users = new Map<string, Row>();
    for (const r of userRes.rows) {
      const row: Row = {
        _id: jsonOid(r.id),
        id_firebase: r.id_firebase,
        mycashback_linked_ids: linksByUser.get(r.id) ?? [],
      };
      if (r.email !== null) row.email = r.email;
      if (r.market !== null) row.market = r.market;
      if (r.disabled !== null) row.disabled = r.disabled;
      if (r.anonymized_at !== null)
        row.anonymized_at = jsonDate(r.anonymized_at);
      if (r.deletion_requested_at !== null) {
        row.deletion_requested_at = jsonDate(r.deletion_requested_at);
      }
      if (r.mycashback_linked_at !== null) {
        row.mycashback_linked_at = jsonDate(r.mycashback_linked_at);
      }
      if (r.mycashback_linked_by !== null) {
        row.mycashback_linked_by = r.mycashback_linked_by;
      }
      if (r.mycashback_link_released_at !== null) {
        row.mycashback_link_released_at = jsonDate(
          r.mycashback_link_released_at,
        );
      }
      if (r.created_at !== null) row.createdAt = jsonDate(r.created_at);
      if (r.updated_at !== null) row.updatedAt = jsonDate(r.updated_at);
      users.set(r.id, sortedKeys(row));
    }

    const acctRes = await pool.query<{
      id: string;
      buyer_id: string | null;
      phone_number: string | null;
      email: string | null;
      first_name: string | null;
      last_name: string | null;
      banned: boolean | null;
      banned_stored: boolean;
      created_at: string | null;
      updated_at: string | null;
    }>(`
      SELECT id, buyer_id, phone_number, email, first_name, last_name,
             banned, banned_stored, ${utc('created_at')}, ${utc('updated_at')}
      FROM "${SCHEMA}".user_mycashbacks
      ORDER BY id COLLATE "C" ASC
    `);
    const accounts = new Map<string, Row>();
    for (const r of acctRes.rows) {
      const row: Row = { _id: jsonOid(r.id) };
      if (r.buyer_id !== null) row.buyerId = r.buyer_id;
      if (r.phone_number !== null) row.phoneNumber = r.phone_number;
      if (r.email !== null) row.email = r.email;
      if (r.first_name !== null) row.firstName = r.first_name;
      if (r.last_name !== null) row.lastName = r.last_name;
      if (r.banned_stored) row.banned = r.banned;
      if (r.created_at !== null) row.createdAt = jsonDate(r.created_at);
      if (r.updated_at !== null) row.updatedAt = jsonDate(r.updated_at);
      accounts.set(r.id, sortedKeys(row));
    }

    return { otps, users, accounts };
  }

  function diffMap(
    before: Map<string, Row>,
    after: Map<string, Row>,
    opts: { omitInsertedId?: boolean } = {},
  ): Array<{ op: string; row: Row }> {
    const out: Array<{ op: string; row: Row }> = [];
    for (const [id, row] of after.entries()) {
      const prev = before.get(id);
      if (!prev) {
        out.push({
          op: 'inserted',
          row: opts.omitInsertedId ? sortedKeys(without(row, '_id')) : row,
        });
      } else if (canonicalStringify(prev) !== canonicalStringify(row)) {
        out.push({ op: 'updated', row });
      }
    }
    for (const [id, prev] of before.entries()) {
      if (!after.has(id)) {
        out.push({ op: 'deleted', row: prev });
      }
    }
    return out;
  }

  async function insertMembers(rows: readonly Row[]): Promise<void> {
    for (const row of rows) {
      const id = oidValue(row._id);
      await pool.query(
        `INSERT INTO "${SCHEMA}".users (
           id, id_firebase, email, market, disabled, anonymized_at,
           deletion_requested_at, mycashback_linked_at, mycashback_linked_by,
           mycashback_link_released_at, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6::timestamptz,
           $7::timestamptz, $8::timestamptz, $9,
           $10::timestamptz, $11::timestamptz, $12::timestamptz
         )`,
        [
          id,
          String(row.id_firebase),
          typeof row.email === 'string' ? row.email : null,
          typeof row.market === 'string' ? row.market : null,
          typeof row.disabled === 'boolean' ? row.disabled : null,
          isoOrNull(row.anonymized_at),
          isoOrNull(row.deletion_requested_at),
          isoOrNull(row.mycashback_linked_at),
          typeof row.mycashback_linked_by === 'string'
            ? row.mycashback_linked_by
            : null,
          isoOrNull(row.mycashback_link_released_at),
          isoOrNull(row.createdAt),
          isoOrNull(row.updatedAt),
        ],
      );
      if (Array.isArray(row.mycashback_linked_ids)) {
        for (let i = 0; i < row.mycashback_linked_ids.length; i += 1) {
          await pool.query(
            `INSERT INTO "${SCHEMA}".user_mycashback_links (user_id, array_index, mycashback_id)
             VALUES ($1, $2, $3)`,
            [id, i, oidValue(row.mycashback_linked_ids[i])],
          );
        }
      }
    }
  }

  async function seedWorld(world: ClaimWorld): Promise<void> {
    await pool.query(
      `TRUNCATE "${SCHEMA}".mycashback_claim_otps,
                "${SCHEMA}".user_mycashback_links,
                "${SCHEMA}".users,
                "${SCHEMA}".user_mycashbacks,
                "${SCHEMA}".admin_activity_events CASCADE`,
    );
    await insertMembers(world.members ?? []);
    for (const row of world.accounts ?? []) {
      const bannedStored = row.banned !== undefined;
      await pool.query(
        `INSERT INTO "${SCHEMA}".user_mycashbacks (
           id, buyer_id, buyer_token, phone_number, email,
           first_name, last_name, balance_stored, banned, banned_stored,
           created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, false, $8, $9,
           $10::timestamptz, $11::timestamptz
         )`,
        [
          oidValue(row._id),
          typeof row.buyerId === 'string' ? row.buyerId : null,
          typeof row.buyerToken === 'string' ? row.buyerToken : null,
          typeof row.phoneNumber === 'string' ? row.phoneNumber : null,
          typeof row.email === 'string' ? row.email : null,
          typeof row.firstName === 'string' ? row.firstName : null,
          typeof row.lastName === 'string' ? row.lastName : null,
          typeof row.banned === 'boolean' ? row.banned : null,
          bannedStored,
          isoOrNull(row.createdAt),
          isoOrNull(row.updatedAt),
        ],
      );
    }
    for (const row of world.codes ?? []) {
      const linked = Array.isArray(row.linkedMyCashbackIds)
        ? row.linkedMyCashbackIds.map(oidValue)
        : [];
      const conflicted = Array.isArray(row.conflictedMyCashbackIds)
        ? row.conflictedMyCashbackIds.map(oidValue)
        : [];
      await pool.query(
        `INSERT INTO "${SCHEMA}".mycashback_claim_otps (
           id, user_id, channel, target, delivery_email, otp_hash,
           expires_at, attempts, verified, linked_mycashback_ids,
           conflicted_mycashback_ids, verified_at, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7::timestamptz, $8, $9, $10::text[],
           $11::text[], $12::timestamptz, $13::timestamptz, $14::timestamptz
         )`,
        [
          oidValue(row._id),
          oidValue(row.userId),
          String(row.channel),
          String(row.target),
          typeof row.deliveryEmail === 'string' ? row.deliveryEmail : null,
          String(row.otpHash),
          isoOrNull(row.expiresAt),
          Number(row.attempts ?? 0),
          Boolean(row.verified ?? false),
          linked,
          conflicted,
          isoOrNull(row.verifiedAt),
          isoOrNull(row.createdAt),
          isoOrNull(row.updatedAt),
        ],
      );
    }
  }

  beforeAll(async () => {
    for (const [hash, code] of HASH_MARKERS) {
      if (!(await bcrypt.compare(code, hash))) {
        throw new Error(`The fixed hash is not a hash of ${code}.`);
      }
    }
    pg = await startAdminF6Postgres(SCHEMA, 8);
    pool = pg.pool;
    restoreEnv = applyEnvOverrides({
      DATA_STORE: 'postgres',
      POSTGRES_URL: pg.postgresUrl,
      JWT_ADMIN_SECRET: 'recorded-secret',
      RAILWAY_ENVIRONMENT_NAME: undefined,
      MAINTENANCE_WRITES_FROZEN_ENABLED: undefined,
    });
    const booted = await startAdminF6HttpApp({
      pool,
      modules: [ClaimRoutesPostgresModule],
      guards: [
        AuthAdminGuard,
        AdminForwarderGuard,
        RateLimitGuard,
        WebMcpBudgetGuard,
      ],
      user: caller,
    });
    app = booted.app;
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout'],
      now: STEP_BASE,
    });
  }, 60_000);

  afterAll(async () => {
    jest.useRealTimers();
    try {
      for (const name of NOT_POSTGRES) {
        replayed.add(name);
      }
      checkF6Replayed(DIR, replayed);
    } finally {
      await app?.close();
      await pg?.server.stop();
      restoreEnv?.();
    }
  });

  const failQuery =
    (
      match: PgQueryHook['match'],
      reason: unknown = new Error('mongo down'),
    ): PgAround =>
    (ctx) =>
    async (go) => {
      ctx.hooks.push({ match, call: 1, reject: reason });
      await go();
    };

  const refuseTableWrite =
    (
      table: 'mycashback_claim_otps' | 'users' | 'admin_activity_events',
      event: 'INSERT' | 'UPDATE' | 'INSERT OR UPDATE',
      whenCondition: string,
    ): PgAround =>
    () =>
    async (go) => {
      const fn = `f6_mcb_claim_refuse_${table}`;
      const trg = `${fn}_trg`;
      await pool.query(`
        CREATE OR REPLACE FUNCTION "${SCHEMA}".${fn}()
        RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF ${whenCondition} THEN
            RAISE EXCEPTION 'Document failed validation';
          END IF;
          RETURN NEW;
        END;
        $$;
        DROP TRIGGER IF EXISTS ${trg} ON "${SCHEMA}".${table};
        CREATE TRIGGER ${trg}
          BEFORE ${event} ON "${SCHEMA}".${table}
          FOR EACH ROW EXECUTE FUNCTION "${SCHEMA}".${fn}();
      `);
      try {
        await go();
      } finally {
        await pool.query(`
          DROP TRIGGER IF EXISTS ${trg} ON "${SCHEMA}".${table};
          DROP FUNCTION IF EXISTS "${SCHEMA}".${fn}();
        `);
      }
    };

  const atPgSeam =
    (match: PgQueryHook['match'], change: () => Promise<unknown>): PgAround =>
    (ctx) =>
    async (go) => {
      ctx.hooks.push({
        match,
        call: 1,
        instead: async (orig, sql, params) => {
          await change();
          return orig(sql, params);
        },
      });
      await go();
    };

  const duplicateCodeConflict = () =>
    Object.assign(
      new Error(
        'duplicate key value violates unique constraint "uniq_live_mycashback_claim_contact"',
      ),
      { code: '23505', constraint: 'uniq_live_mycashback_claim_contact' },
    );

  async function run(
    stepName: string,
    req: RecordedRequest,
    opts: StepOptions = {},
  ): Promise<void> {
    setStepClock(stepName, STEP_BASE);
    const world = (opts.world ?? baseWorld)(new Date());
    await seedWorld(world);
    send = opts.send ?? 'sends';
    beforeSendHook = undefined;
    const realRandomInt = nodeCrypto.randomInt;
    jest
      .spyOn(nodeCrypto, 'randomInt')
      .mockImplementation(((min: number, max?: number) =>
        min === 100000 && max === 1_000_000
          ? Number(CODE)
          : (realRandomInt as (...args: unknown[]) => number)(
              min,
              max,
            )) as never);
    bcrypt.hash.mockResolvedValue(CODE_HASH);

    const ctx: StepContext = { hooks: [] };
    let snapBefore: Awaited<ReturnType<typeof snapshotClaimWorld>> | undefined;
    const logs = everyLogEffect();

    const go = async () => {
      await replayAdminF6HttpStep({
        pool,
        httpServer: app.getHttpServer(),
        dir: DIR,
        name: stepName,
        req,
        replayed,
        schema: SCHEMA,
        hooks: ctx.hooks,
        includeActivityRows: false,
        beforeStep: async () => {
          snapBefore = await snapshotClaimWorld();
          await emails.source.begin();
          bcrypt.hash.mockClear();
          await logs.begin();
        },
        afterStep: async () => {
          const snapAfter = await snapshotClaimWorld();
          const rows: Row = {};
          const otpDiff = diffMap(snapBefore!.otps, snapAfter.otps, {
            omitInsertedId: true,
          });
          if (otpDiff.length > 0) rows.mycashbackclaimotps = otpDiff;
          const userDiff = diffMap(snapBefore!.users, snapAfter.users);
          if (userDiff.length > 0) rows.users = userDiff;
          const acctDiff = diffMap(snapBefore!.accounts, snapAfter.accounts);
          if (acctDiff.length > 0) rows.usermycashbacks = acctDiff;

          const activityRes = await pool.query<{
            occurred_at: string;
            actor_type: string;
            actor_id: string | null;
            actor_label: string | null;
            action: string;
            entity_type: string;
            entity_id: string | null;
            summary: string;
            metadata: unknown;
          }>(`
            SELECT ${utc('occurred_at')}, actor_type, actor_id, actor_label,
                   action, entity_type, entity_id, summary, metadata
            FROM "${SCHEMA}".admin_activity_events
            ORDER BY id COLLATE "C" ASC
          `);
          const activity = activityRes.rows.map((r) => ({
            occurred_at: r.occurred_at,
            actor_type: r.actor_type,
            ...(r.actor_id !== null ? { actor_id: r.actor_id } : {}),
            ...(r.actor_label !== null ? { actor_label: r.actor_label } : {}),
            action: r.action,
            ...(r.entity_type !== null ? { entity_type: r.entity_type } : {}),
            ...(r.entity_id !== null ? { entity_id: r.entity_id } : {}),
            summary: r.summary,
            ...(r.metadata !== null ? { metadata: r.metadata } : {}),
          }));

          return {
            rows: markHashes(rows),
            activity,
            emails: await emails.source.end(),
            codeHashes: bcrypt.hash.mock.calls.map((call) => call.slice()),
            logs: await logs.end(),
          };
        },
        normalizeLiveEffects: (live) => {
          if (Array.isArray(live.logs)) {
            live.logs = live.logs.map((entry) => {
              const e = entry as { via?: string; args?: unknown[] };
              if (
                e.via === 'Logger.prototype.error' &&
                Array.isArray(e.args) &&
                e.args.some(
                  (a) =>
                    typeof a === 'string' && a.includes('P0001 (class P0)'),
                )
              ) {
                return {
                  ...e,
                  args: e.args.map((a) =>
                    typeof a === 'string'
                      ? a
                          .replace(/(-> 500: ).*$/, '$1<db-write-refused>')
                          .replace(
                            /^Error: a statement on the test database failed: P0001 \(class P0\)$/,
                            '<db-write-refused-error>',
                          )
                      : a,
                  ),
                };
              }
              return entry;
            });
          }
        },
        normalizeRecorded: (rec) => {
          const eff = (rec.effects ?? {}) as Row;
          const nextLogs = Array.isArray(eff.logs)
            ? eff.logs.map((entry) => {
                const e = entry as { via?: string; args?: unknown[] };
                if (
                  e.via === 'Logger.prototype.error' &&
                  Array.isArray(e.args) &&
                  e.args.some(
                    (a) =>
                      typeof a === 'string' &&
                      a.includes('Document failed validation'),
                  )
                ) {
                  return {
                    ...e,
                    args: e.args.map((a) =>
                      typeof a === 'string'
                        ? a
                            .replace(/(-> 500: ).*$/, '$1<db-write-refused>')
                            .replace(
                              /^MongoServerError: .*Document failed validation$/,
                              '<db-write-refused-error>',
                            )
                        : a,
                    ),
                  };
                }
                return entry;
              })
            : [];
          if (rec.effects) {
            (rec.effects as Row).logs = nextLogs;
            delete (rec.effects as Row).commands;
            delete (rec.effects as Row).failures;
          }
          return rec;
        },
      });
    };

    try {
      await asCaller(caller, opts.as ?? {}, async () => {
        await (opts.around ? opts.around(ctx)(go) : go());
      });
    } finally {
      beforeSendHook = undefined;
      jest.mocked(nodeCrypto.randomInt).mockRestore();
    }
  }

  const numbers = new Set<number>();
  const step = (
    stepName: string,
    req: RecordedRequest,
    opts: StepOptions = {},
  ) => {
    const number = Number.parseInt(stepName, 10);
    if (Number.isNaN(number) || numbers.has(number)) {
      throw new Error(
        `Step "${stepName}" needs a number of its own: the number is its clock.`,
      );
    }
    numbers.add(number);
    it(stepName, () => run(stepName, req, opts));
  };

  const memberIs =
    (fields: Row, drop: string[] = []) =>
    (): ClaimWorld => ({
      ...baseWorld(),
      members: [
        without(memberRow(MEMBER, fields), ...drop),
        memberRow(OTHER_MEMBER),
      ],
    });

  const accounts =
    (...rows: Row[]) =>
    (): ClaimWorld => ({ ...baseWorld(), accounts: rows });

  const codes =
    (...rows: Array<(now: Date) => Row>) =>
    (now: Date): ClaimWorld => ({
      ...baseWorld(),
      codes: rows.map((row) => row(now)),
    });
  const code =
    (n: number, row: Row = {}) =>
    (now: Date) =>
      codeRow(n, now, row);
  const at = (now: Date, minutes: number, ms = 0) =>
    new Date(now.getTime() + minutes * MINUTE + ms);

  // ============================================================ request

  step(
    '100-email-request-sends-a-code-to-the-one-account',
    requestCode(byEmail()),
  );
  step(
    '101-padded-address-in-capitals-finds-an-account-stored-in-capitals',
    requestCode(byEmail('  Claim-One@Example.INVALID ')),
    {
      world: accounts(accountRow(1, { email: 'CLAIM-ONE@example.invalid' })),
    },
  );
  step('102-two-accounts-on-the-address-get-one-code', requestCode(byEmail()), {
    world: accounts(accountRow(1), accountRow(2)),
  });
  step(
    '103-banned-account-is-left-out-and-the-other-is-sent',
    requestCode(byEmail()),
    { world: accounts(accountRow(2, { banned: true }), accountRow(1)) },
  );
  step(
    '104-only-a-banned-account-is-accepted-and-sends-nothing',
    requestCode(byEmail()),
    { world: accounts(accountRow(2, { banned: true })) },
  );
  step(
    '105-no-account-is-accepted-and-sends-nothing',
    requestCode(byEmail(OTHER_ADDRESS)),
  );
  step(
    '106-twenty-one-accounts-on-the-address-are-refused',
    requestCode(byEmail()),
    {
      world: accounts(
        ...Array.from({ length: 21 }, (_, i) => accountRow(i + 1)),
      ),
    },
  );
  step(
    '107-twenty-accounts-on-the-address-get-a-code',
    requestCode(byEmail()),
    {
      world: accounts(
        ...Array.from({ length: 20 }, (_, i) => accountRow(i + 1)),
      ),
    },
  );
  step(
    '108-phone-request-finds-the-national-form-and-mails-its-address',
    requestCode(byPhone()),
    { world: accounts(accountRow(1, { phoneNumber: NATIONAL_PHONE })) },
  );
  step(
    '109-phone-request-finds-both-stored-forms',
    requestCode(byPhone(NATIONAL_PHONE)),
    {
      world: accounts(
        accountRow(1, { phoneNumber: NATIONAL_PHONE }),
        accountRow(2, { phoneNumber: E164_PHONE }),
        accountRow(3, { phoneNumber: '0800000202' }),
      ),
    },
  );
  step(
    '110-phone-accounts-with-two-addresses-are-refused',
    requestCode(byPhone()),
    {
      world: accounts(
        accountRow(1, { phoneNumber: NATIONAL_PHONE }),
        accountRow(2, { phoneNumber: E164_PHONE, email: OTHER_ADDRESS }),
      ),
    },
  );
  step('111-phone-account-with-no-address-is-refused', requestCode(byPhone()), {
    world: accounts(
      without(accountRow(1, { phoneNumber: NATIONAL_PHONE }), 'email'),
    ),
  });
  step(
    '112-phone-target-that-is-no-number-is-refused',
    requestCode(byPhone('0800-ABC')),
  );
  step(
    '113-email-target-that-is-no-address-is-refused',
    requestCode(byEmail('claim-one-at-example')),
  );
  step('114-members-own-live-code-is-replaced', requestCode(byEmail()), {
    world: codes(
      code(1, {
        otpHash: NEWER_CODE_HASH,
        attempts: 3,
        deliveryEmail: OTHER_ADDRESS,
      }),
    ),
  });
  step(
    '115-another-members-live-code-for-the-contact-is-refused',
    requestCode(byEmail()),
    { world: codes(code(2, { userId: memberId(OTHER_MEMBER) })) },
  );
  step(
    '116-another-members-expired-code-is-deleted-and-a-code-is-sent',
    requestCode(byEmail()),
    {
      world: codes((now) =>
        codeRow(2, now, {
          userId: memberId(OTHER_MEMBER),
          expiresAt: at(now, -1),
        }),
      ),
    },
  );
  step(
    '117-another-members-code-that-expires-now-is-deleted',
    requestCode(byEmail()),
    {
      world: codes((now) =>
        codeRow(2, now, {
          userId: memberId(OTHER_MEMBER),
          expiresAt: at(now, 0),
        }),
      ),
    },
  );
  step(
    '118-another-members-code-a-millisecond-from-expiry-is-refused',
    requestCode(byEmail()),
    {
      world: codes((now) =>
        codeRow(2, now, {
          userId: memberId(OTHER_MEMBER),
          expiresAt: at(now, 0, 1),
        }),
      ),
    },
  );
  step(
    '119-another-members-verified-code-does-not-block',
    requestCode(byEmail()),
    {
      world: codes(code(2, { userId: memberId(OTHER_MEMBER), verified: true })),
    },
  );
  step(
    '120-another-members-consumed-code-does-not-block',
    requestCode(byEmail()),
    {
      world: codes(
        code(2, { userId: memberId(OTHER_MEMBER), otpHash: 'consumed' }),
      ),
    },
  );
  step(
    '121-expired-verified-code-is-kept-and-codes-of-other-contacts-are-left',
    requestCode(byEmail()),
    {
      world: codes(
        (now) =>
          codeRow(2, now, {
            userId: memberId(OTHER_MEMBER),
            verified: true,
            expiresAt: at(now, -60),
          }),
        (now) =>
          codeRow(3, now, {
            userId: memberId(OTHER_MEMBER),
            target: OTHER_ADDRESS,
            deliveryEmail: OTHER_ADDRESS,
            expiresAt: at(now, -1),
          }),
        (now) =>
          codeRow(4, now, {
            userId: memberId(OTHER_MEMBER),
            channel: 'phone',
            expiresAt: at(now, -1),
          }),
      ),
    },
  );
  step(
    '122-send-certainly-not-delivered-gives-the-code-up',
    requestCode(byEmail()),
    { send: 'not-delivered' },
  );
  step(
    '123-send-failing-before-the-provider-gives-the-code-up',
    requestCode(byEmail()),
    { send: 'render-fails' },
  );
  step(
    '124-send-that-may-have-arrived-keeps-the-code-and-logs-it',
    requestCode(byEmail()),
    { send: 'maybe-delivered' },
  );
  step(
    '125-give-up-deletes-only-the-code-this-request-wrote',
    requestCode(byEmail()),
    {
      send: 'not-delivered',
      around: () => async (go) => {
        beforeSendHook = () =>
          pool.query(
            `UPDATE "${SCHEMA}".mycashback_claim_otps SET otp_hash = $1 WHERE user_id = $2`,
            [NEWER_CODE_HASH, hex(memberId(MEMBER))],
          );
        await go();
      },
    },
  );
  step(
    '126-code-write-refused-as-a-duplicate-answers-the-live-code-conflict',
    requestCode(byEmail()),
    {
      around: failQuery(
        (sql) => /INSERT INTO[\s\S]*"mycashback_claim_otps"/i.test(sql),
        duplicateCodeConflict(),
      ),
    },
  );
  step(
    '127-code-write-refused-by-the-store-answers-500-and-sends-nothing',
    requestCode(byEmail()),
    {
      around: refuseTableWrite(
        'mycashback_claim_otps',
        'INSERT OR UPDATE',
        `NEW.delivery_email IS NOT NULL`,
      ),
    },
  );
  step('128-failed-account-read-answers-500', requestCode(byEmail()), {
    around: failQuery((sql) => /FROM[\s\S]*"user_mycashbacks"/i.test(sql)),
  });
  step(
    '129-failed-audit-write-after-the-send-answers-500-and-keeps-the-code',
    requestCode(byEmail()),
    {
      around: refuseTableWrite(
        'admin_activity_events',
        'INSERT',
        `NEW.action = 'admin_user.mycashback_claim_requested'`,
      ),
    },
  );
  step('130-unknown-member-is-not-found', requestCode(byEmail(ADDRESS, 7)));
  step('131-disabled-member-is-refused', requestCode(byEmail()), {
    world: memberIs({ disabled: true }),
  });
  step('132-erased-member-is-refused', requestCode(byEmail()), {
    world: memberIs({ anonymized_at: SEEDED_AT }),
  });
  step('133-member-who-asked-for-deletion-is-refused', requestCode(byEmail()), {
    world: memberIs({ deletion_requested_at: SEEDED_AT }),
  });
  step(
    '134-member-of-another-market-is-sent-for-head-office',
    requestCode(byEmail()),
    { world: memberIs({ market: 'VN' }) },
  );
  step(
    '135-member-with-no-market-is-sent-for-head-office',
    requestCode(byEmail()),
    { world: memberIs({}, ['market']) },
  );
  step('136-country-team-is-refused-before-any-read', requestCode(byEmail()), {
    as: THAILAND,
  });
  step('137-region-team-is-refused-before-any-read', requestCode(byEmail()), {
    as: REGION,
  });
  step('138-approver-sends-a-code', requestCode(byEmail()), { as: APPROVER });
  step('139-support-is-refused-by-role', requestCode(byEmail()), {
    as: SUPPORT,
  });
  step(
    '140-custom-role-holding-withdraw-approve-sends-a-code',
    requestCode(byEmail()),
    { as: CUSTOM(['withdraw:approve']) },
  );
  step(
    '141-custom-role-without-withdraw-approve-is-refused',
    requestCode(byEmail()),
    { as: CUSTOM(['users:read']) },
  );
  step('142-missing-subject-is-refused', requestCode(byEmail()), {
    as: NO_SUBJECT,
  });
  step(
    '143-member-id-that-is-not-an-id-is-refused',
    requestCode({ ...byEmail(), userId: 'not-an-object-id' }),
  );
  step(
    '144-unknown-channel-is-refused',
    requestCode({ ...byEmail(), channel: 'sms' }),
  );
  step('145-empty-target-is-refused', requestCode(byEmail('')));
  step(
    '146-target-of-321-characters-is-refused',
    requestCode(byEmail(`${'a'.repeat(309)}@example.inv`)),
  );
  step(
    '147-unknown-field-is-refused',
    requestCode({ ...byEmail(), market: 'TH' }),
  );

  // ============================================================= verify

  const liveCode = codes(code(1));
  step('200-email-verify-links-the-account', verifyCode(withCode(byEmail())), {
    world: liveCode,
  });
  step(
    '201-links-new-keeps-own-and-refuses-taken-accounts',
    verifyCode(withCode(byEmail())),
    {
      world: (now) => ({
        members: [
          memberRow(MEMBER, { mycashback_linked_ids: [accountId(2)] }),
          memberRow(OTHER_MEMBER, { mycashback_linked_ids: [accountId(3)] }),
        ],
        accounts: [accountRow(1), accountRow(2), accountRow(3)],
        codes: [codeRow(1, now)],
      }),
    },
  );
  step(
    '202-members-other-links-are-kept-and-the-release-stamp-cleared',
    verifyCode(withCode(byEmail())),
    {
      world: (now) => ({
        ...baseWorld(),
        members: [
          memberRow(MEMBER, {
            mycashback_linked_ids: [accountId(8)],
            mycashback_link_released_at: SEEDED_AT,
            mycashback_linked_by: 'member',
          }),
          memberRow(OTHER_MEMBER),
        ],
        codes: [codeRow(1, now)],
      }),
    },
  );
  step(
    '203-phone-verify-links-both-stored-forms',
    verifyCode(withCode(byPhone())),
    {
      world: (now) => ({
        ...baseWorld(),
        accounts: [
          accountRow(2, { phoneNumber: E164_PHONE }),
          accountRow(1, { phoneNumber: NATIONAL_PHONE }),
        ],
        codes: [codeRow(1, now, { channel: 'phone', target: E164_PHONE })],
      }),
    },
  );
  step(
    '204-phone-account-whose-address-changed-is-no-active-code',
    verifyCode(withCode(byPhone())),
    {
      world: (now) => ({
        ...baseWorld(),
        accounts: [
          accountRow(1, {
            phoneNumber: NATIONAL_PHONE,
            email: OTHER_ADDRESS,
          }),
        ],
        codes: [codeRow(1, now, { channel: 'phone', target: E164_PHONE })],
      }),
    },
  );
  step(
    '205-email-code-mailed-to-another-address-is-no-active-code',
    verifyCode(withCode(byEmail())),
    { world: codes(code(1, { deliveryEmail: OTHER_ADDRESS })) },
  );
  step('206-no-code-is-no-active-code', verifyCode(withCode(byEmail())));
  step(
    '207-another-members-code-is-not-the-members',
    verifyCode(withCode(byEmail())),
    { world: codes(code(2, { userId: memberId(OTHER_MEMBER) })) },
  );
  step(
    '208-code-for-another-address-is-not-this-addresses',
    verifyCode(withCode(byEmail())),
    {
      world: codes(
        code(1, { target: OTHER_ADDRESS, deliveryEmail: OTHER_ADDRESS }),
      ),
    },
  );
  step(
    '209-code-stored-under-the-phone-channel-is-not-the-emails',
    verifyCode(withCode(byEmail())),
    { world: codes(code(1, { channel: 'phone' })) },
  );
  step('210-expired-code-is-no-active-code', verifyCode(withCode(byEmail())), {
    world: codes((now) => codeRow(1, now, { expiresAt: at(now, 0, -1) })),
  });
  step(
    '211-code-that-expires-at-this-very-moment-still-links',
    verifyCode(withCode(byEmail())),
    { world: codes((now) => codeRow(1, now, { expiresAt: at(now, 0) })) },
  );
  step('212-verified-code-is-no-active-code', verifyCode(withCode(byEmail())), {
    world: codes(code(1, { verified: true })),
  });
  step('213-consumed-code-is-no-active-code', verifyCode(withCode(byEmail())), {
    world: codes(code(1, { otpHash: 'consumed' })),
  });
  step(
    '214-code-at-the-attempt-limit-is-refused-and-not-counted',
    verifyCode(withCode(byEmail())),
    { world: codes(code(1, { attempts: 5 })) },
  );
  step(
    '215-wrong-code-counts-an-attempt',
    verifyCode(withCode(byEmail(), WRONG_CODE)),
    { world: liveCode },
  );
  step(
    '216-wrong-code-at-four-attempts-counts-the-fifth',
    verifyCode(withCode(byEmail(), WRONG_CODE)),
    { world: codes(code(1, { attempts: 4 })) },
  );
  step(
    '217-right-code-at-four-attempts-links',
    verifyCode(withCode(byEmail())),
    { world: codes(code(1, { attempts: 4 })) },
  );
  step(
    '218-no-account-left-to-link-spends-the-code',
    verifyCode(withCode(byEmail())),
    {
      world: (now) => ({
        ...baseWorld(),
        accounts: [accountRow(1, { banned: true })],
        codes: [codeRow(1, now)],
      }),
    },
  );
  step(
    '219-twenty-one-accounts-on-the-address-are-refused',
    verifyCode(withCode(byEmail())),
    {
      world: (now) => ({
        ...baseWorld(),
        accounts: Array.from({ length: 21 }, (_, i) => accountRow(i + 1)),
        codes: [codeRow(1, now)],
      }),
    },
  );
  step(
    '220-padded-address-in-capitals-links-the-account',
    verifyCode(withCode(byEmail(' CLAIM-ONE@example.invalid  '))),
    { world: liveCode },
  );
  step(
    '221-member-disabled-before-the-transaction-is-refused-and-the-code-kept',
    verifyCode(withCode(byEmail())),
    {
      world: liveCode,
      around: atPgSeam(
        (sql) => /BEGIN/i.test(sql),
        () =>
          pool.query(
            `UPDATE "${SCHEMA}".users SET disabled = true WHERE id = $1`,
            [hex(memberId(MEMBER))],
          ),
      ),
    },
  );
  step(
    '222-member-erased-before-the-transaction-is-refused-and-the-code-kept',
    verifyCode(withCode(byEmail())),
    {
      world: liveCode,
      around: atPgSeam(
        (sql) => /BEGIN/i.test(sql),
        () =>
          pool.query(
            `UPDATE "${SCHEMA}".users SET anonymized_at = $1::timestamptz WHERE id = $2`,
            [SEEDED_AT.toISOString(), hex(memberId(MEMBER))],
          ),
      ),
    },
  );
  step(
    '223-member-asking-for-deletion-before-the-transaction-is-refused',
    verifyCode(withCode(byEmail())),
    {
      world: liveCode,
      around: atPgSeam(
        (sql) => /BEGIN/i.test(sql),
        () =>
          pool.query(
            `UPDATE "${SCHEMA}".users SET deletion_requested_at = $1::timestamptz WHERE id = $2`,
            [SEEDED_AT.toISOString(), hex(memberId(MEMBER))],
          ),
      ),
    },
  );
  step(
    '224-rival-taking-the-account-at-the-link-write',
    verifyCode(withCode(byEmail())),
    {
      world: liveCode,
      around: atPgSeam(
        (sql) => /WITH target_user AS/i.test(sql),
        () =>
          insertMembers([
            memberRow(3, { mycashback_linked_ids: [accountId(1)] }),
          ]),
      ),
    },
  );
  step(
    '225-audit-write-refused-rolls-the-link-and-the-code-back',
    verifyCode(withCode(byEmail())),
    {
      world: liveCode,
      around: refuseTableWrite(
        'admin_activity_events',
        'INSERT',
        `NEW.action = 'admin_user.mycashback_linked'`,
      ),
    },
  );
  step(
    '226-link-write-refused-answers-500-and-keeps-the-code',
    verifyCode(withCode(byEmail())),
    {
      world: liveCode,
      around: refuseTableWrite(
        'users',
        'UPDATE',
        `NEW.mycashback_linked_by IS NOT NULL`,
      ),
    },
  );
  step(
    '227-code-spend-refused-rolls-the-link-back',
    verifyCode(withCode(byEmail())),
    {
      world: liveCode,
      around: refuseTableWrite(
        'mycashback_claim_otps',
        'UPDATE',
        `NEW.verified = true`,
      ),
    },
  );
  step(
    '228-attempt-count-refused-answers-500',
    verifyCode(withCode(byEmail(), WRONG_CODE)),
    {
      world: liveCode,
      around: refuseTableWrite(
        'mycashback_claim_otps',
        'UPDATE',
        `NEW.attempts > 0`,
      ),
    },
  );
  step(
    '229-failed-account-read-answers-500-and-keeps-the-code',
    verifyCode(withCode(byEmail())),
    {
      world: liveCode,
      around: failQuery((sql) => /FROM[\s\S]*"user_mycashbacks"/i.test(sql)),
    },
  );
  step(
    '230-unknown-member-is-not-found-before-the-code-is-read',
    verifyCode(withCode(byEmail(ADDRESS, 7))),
    { world: liveCode },
  );
  step(
    '231-disabled-member-is-refused-before-the-code-is-read',
    verifyCode(withCode(byEmail())),
    {
      world: (now) => ({
        ...memberIs({ disabled: true })(),
        codes: [codeRow(1, now)],
      }),
    },
  );
  step(
    '232-country-team-is-refused-before-any-read',
    verifyCode(withCode(byEmail())),
    { world: liveCode, as: THAILAND },
  );
  step('233-support-is-refused-by-role', verifyCode(withCode(byEmail())), {
    world: liveCode,
    as: SUPPORT,
  });
  step('234-approver-links-the-account', verifyCode(withCode(byEmail())), {
    world: liveCode,
    as: APPROVER,
  });
  step(
    '235-code-of-five-digits-is-refused',
    verifyCode(withCode(byEmail(), '12345')),
    { world: liveCode },
  );
  step(
    '236-code-with-a-letter-is-refused',
    verifyCode(withCode(byEmail(), '12345a')),
    { world: liveCode },
  );
  step('237-no-code-field-is-refused', verifyCode(byEmail()), {
    world: liveCode,
  });
  step(
    '238-email-target-that-is-no-address-is-refused-before-the-code-is-read',
    verifyCode(withCode(byEmail('claim-one-at-example'))),
    { world: liveCode },
  );
  step('239-missing-subject-is-refused', verifyCode(withCode(byEmail())), {
    world: liveCode,
    as: NO_SUBJECT,
  });
});
