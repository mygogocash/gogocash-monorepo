import * as crypto from 'node:crypto';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { HttpException, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import * as bcrypt from 'bcrypt';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { EmailDeliveryError } from 'src/email/email-delivery-error';
import { EmailService } from 'src/email/email.service';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from './activity/admin-activity.mongo.adapter';
import { AdminActivityService } from './activity/admin-activity.service';
import type { AdminActor } from './activity/admin-activity.actor';
import { ADMIN_INVITE_PORT_PROVIDER } from './admin-invite.mongo.adapter';
import { AdminInviteService } from './admin-invite.service';
import {
  HQ_ACCESS,
  resolveAccessFromUser,
  type AdminGeoAccess,
  type AdminGeoScope,
  type AdminRegionRecord,
} from './scope/admin-geo-scope';
import { AdminScopeService } from './scope/admin-scope.service';
import {
  applyEnvOverrides,
  checkF6Replayed,
  createAdminF6FakeConnectionModule,
  installPgQueryHooks,
  startAdminF6Postgres,
  stepClock2099,
  type AdminF6PostgresHandle,
  type PgQueryHook,
} from './testing/admin-f6-recording.postgres';
import { SEEDED_AT } from './testing/admin-identity-recording';
import { AdminLoginLockout } from './user-admin/admin-login-lockout';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-invite recorded postgres spec] skipped: ${skipReason}`);
}

const DIR = path.join(
  __dirname,
  '..',
  'test-support',
  'recorded',
  'admin-invite',
);
const SCHEMA = 'public';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ADMIN_URL = 'https://admin.example.invalid';

const INVITEE = 'new.admin@example.invalid';
const ACCEPTOR = 'accept.admin@example.invalid';
const RESETTER = 'reset.admin@example.invalid';

const SUPER: AdminActor = {
  id: 'synthetic-inviter-17',
  label: 'inviter@example.invalid',
  role: 'superadmin',
};
const APPROVER: AdminActor = {
  id: 'synthetic-approver-17',
  label: 'approver@example.invalid',
  role: 'approver',
};
const REGION_ACCESS: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['sea'] },
  countrySet: ['TH', 'VN'],
};
const COUNTRY_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const REGIONS: AdminRegionRecord[] = [
  { slug: 'north', label: 'North', countryCodes: ['TH'] },
  { slug: 'sea', label: 'South East Asia', countryCodes: ['TH', 'VN'] },
];

const PASSWORDS = {
  A: 'Synthetic-Pass-17-A',
  B: 'Synthetic-Pass-17-B',
} as const;

function fixedId(group: number, n: number): string {
  return `17a${group.toString(16).padStart(3, '0')}${n.toString(16).padStart(18, '0')}`;
}
const adminId = (n: number) => fixedId(1, n);
const tokenId = (n: number) => fixedId(2, n);
const stateId = (n: number) => fixedId(3, n);

const RAW = {
  invite: (n: number) => Buffer.alloc(32, 0xa0 + (n & 0x3f)).toString('hex'),
  reset: (n: number) => Buffer.alloc(32, 0x40 + (n & 0x3f)).toString('hex'),
};

function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

function pinRandomBytes(seedOffset: number): () => void {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const cjsCrypto = require('node:crypto') as typeof crypto;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const plainCrypto = require('crypto') as typeof crypto;
  const realRandomBytes = plainCrypto.randomBytes.bind(plainCrypto);
  let draw = 0;
  const impl = (...args: unknown[]) => {
    const size = args[0] as number;
    const cb = args[1] as
      ((err: Error | null, buf: Buffer) => void) | undefined;
    // Adapter ObjectId generation calls randomBytes(12); leave it untouched so
    // service byte draws (16, 32) keep exact draw indices across steps.
    if (size === 12 && typeof cb !== 'function') {
      return realRandomBytes(size) as unknown as never;
    }
    draw += 1;
    const buf = Buffer.alloc(size);
    for (let i = 0; i < size; i += 1) {
      buf[i] = (seedOffset * 31 + draw * 17 + i) & 0xff;
    }
    if (typeof cb === 'function') {
      cb(null, buf);
      return undefined as unknown as never;
    }
    return buf as unknown as never;
  };
  const spies = [
    jest.spyOn(plainCrypto, 'randomBytes').mockImplementation(impl as never),
    ...(cjsCrypto !== plainCrypto
      ? [jest.spyOn(cjsCrypto, 'randomBytes').mockImplementation(impl as never)]
      : []),
    ...(crypto !== plainCrypto && crypto !== cjsCrypto
      ? [jest.spyOn(crypto, 'randomBytes').mockImplementation(impl as never)]
      : []),
  ];
  return () => {
    for (const s of spies) s.mockRestore();
  };
}

/**
 * Steps gated by PostgreSQL DDL constraints in 0053_...sql that disallow raw
 * malformed BSON documents (nullable expires_at, fractional or negative session_version):
 * - 222 / 425: `admin_tokens.expires_at timestamptz NOT NULL`
 * - 408: `admin_tokens.session_version integer` (disallows 1.5)
 * - 409: `CHECK (session_version IS NULL OR session_version >= 0)` (disallows -1)
 */
const NOT_POSTGRES: Record<string, string> = {
  '222-an-invite-stored-without-an-expiry-field-is-refused':
    'admin_tokens.expires_at is NOT NULL in PG schema 0053',
  '408-a-token-with-a-fractional-generation-is-refused':
    'admin_tokens.session_version is integer in PG schema 0053',
  '409-a-token-with-a-negative-generation-is-refused':
    'admin_tokens has CHECK (session_version IS NULL OR session_version >= 0) in PG schema 0053',
  '425-a-reset-link-stored-without-an-expiry-field-is-refused-and-nothing-commits':
    'admin_tokens.expires_at is NOT NULL in PG schema 0053',
};

type Row = Record<string, unknown>;
type World = {
  admins?: Row[];
  states?: Row[];
  tokens?: Row[];
};
type SendPlan = {
  fail?: unknown;
  during?: () => Promise<void>;
};
type StepPlan = {
  world?: (at: Date) => World;
  adminUrl?: string | null;
  sends?: SendPlan[];
  clearFails?: unknown;
  hooks?: PgQueryHook[];
  driverErrorStep?: boolean;
};

function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const k of keys) delete copy[k];
  return copy;
}

function adminRow(n: number, email: string, more: Row = {}): Row {
  return {
    _id: adminId(n),
    username: `Synthetic Admin ${n}`,
    email,
    password: 'not-a-password-hash',
    role: 'superadmin',
    scope: { kind: 'hq' },
    session_version: 3,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...more,
  };
}

function stateRow(n: number, email: string, more: Row = {}): Row {
  return {
    _id: stateId(n),
    email,
    activeTokenHash: null,
    leaseOwner: null,
    leaseExpiresAt: null,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...more,
  };
}

function inviteTokenRow(
  n: number,
  email: string,
  at: Date,
  more: Row = {},
): Row {
  return {
    _id: tokenId(n),
    email,
    tokenHash: sha256Hex(RAW.invite(n)),
    purpose: 'invite',
    role: 'viewer',
    scope: { kind: 'hq' },
    expiresAt: new Date(at.getTime() + 6 * DAY),
    usedAt: null,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...more,
  };
}

function resetTokenRow(
  n: number,
  email: string,
  admin: string,
  at: Date,
  more: Row = {},
): Row {
  return {
    _id: tokenId(n),
    email,
    tokenHash: sha256Hex(RAW.reset(n)),
    purpose: 'reset',
    adminId: admin,
    sessionVersion: 3,
    role: null,
    expiresAt: new Date(at.getTime() + 30 * MINUTE),
    usedAt: null,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...more,
  };
}

function normScope(scope: unknown): unknown {
  if (!scope || typeof scope !== 'object') return scope;
  const s = scope as Record<string, unknown>;
  const out: Record<string, unknown> = { kind: s.kind };
  if (Array.isArray(s.regionIds) && s.regionIds.length > 0) {
    out.regionIds = s.regionIds;
  }
  if (Array.isArray(s.countryCodes) && s.countryCodes.length > 0) {
    out.countryCodes = s.countryCodes;
  }
  return out;
}

describePostgres('AdminInviteService recorded parity (postgres 19)', () => {
  let pg: AdminF6PostgresHandle;
  let pool: Pool;
  let moduleRef: TestingModule;
  let service: AdminInviteService;
  let renderer: BrandedEmailRenderer;
  let restoreEnv: (() => void) | undefined;

  let adminUrlValue: string | undefined = ADMIN_URL;
  let sendPlans: SendPlan[] = [];
  let clearFailure: unknown = undefined;
  let standInCalls: unknown[] = [];
  const replayed = new Set<string>();

  const randomHexMap = new Map<string, string>();
  const shaHexMap = new Map<string, string>();
  function registerStepPinnedBytes(seedOffset: number): void {
    shaHexMap.clear();
    for (const n of Array.from({ length: 63 }, (_, i) => i + 1)) {
      shaHexMap.set(sha256Hex(RAW.invite(n)), `<sha256 of invite token ${n}>`);
      shaHexMap.set(sha256Hex(RAW.reset(n)), `<sha256 of reset token ${n}>`);
    }
    for (const n of [65, 67, 68, 69, 70, 71, 72, 74, 76, 77, 78]) {
      if (
        (n === 65 && seedOffset === 420) ||
        (n === 67 && seedOffset === 422) ||
        (n === 69 && seedOffset === 423) ||
        (n === 70 && seedOffset === 212) ||
        (n === 71 && seedOffset === 416) ||
        (n === 72 && seedOffset === 221) ||
        (n === 74 && seedOffset === 424) ||
        (n === 76 && seedOffset === 223) ||
        (n === 77 && seedOffset === 224) ||
        (n === 78 && seedOffset === 426)
      ) {
        shaHexMap.set(
          sha256Hex(RAW.invite(n)),
          `<sha256 of invite token ${n}>`,
        );
        shaHexMap.set(sha256Hex(RAW.reset(n)), `<sha256 of reset token ${n}>`);
      }
    }
    shaHexMap.set(sha256Hex(''), `<sha256 of empty text>`);
    randomHexMap.clear();
    for (const size of [32, 16]) {
      for (let draw = 1; draw <= 4; draw += 1) {
        const buf = Buffer.alloc(size);
        for (let i = 0; i < size; i += 1) {
          buf[i] = (seedOffset * 31 + draw * 17 + i) & 0xff;
        }
        const raw = buf.toString('hex');
        const label = `random ${size} bytes ${draw} of the step`;
        randomHexMap.set(raw, `<${label}>`);
        shaHexMap.set(sha256Hex(raw), `<sha256 of ${label}>`);
      }
    }
  }

  function scrubText(text: string): string {
    let out = text;
    for (const [raw, label] of randomHexMap.entries()) {
      if (out.includes(raw)) out = out.split(raw).join(label);
    }
    for (const [hash, label] of shaHexMap.entries()) {
      if (out.includes(hash)) out = out.split(hash).join(label);
    }
    if (/^\$2[aby]\$\d+\$/.test(out)) {
      for (const [k, pw] of Object.entries(PASSWORDS)) {
        if (bcrypt.compareSync(pw, out)) {
          return `<bcrypt, cost 10, of password ${k}>`;
        }
      }
    }
    return out;
  }

  function scrubDeep(value: unknown): unknown {
    if (typeof value === 'string') return scrubText(value);
    if (value instanceof Date) return { $date: value.toISOString() };
    if (Array.isArray(value)) return value.map(scrubDeep);
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        out[k] = scrubDeep(v);
      }
      return out;
    }
    return value;
  }

  beforeAll(async () => {
    jest.useFakeTimers({
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
    pg = await startAdminF6Postgres();
    pool = pg.pool;
    restoreEnv = applyEnvOverrides({
      DATA_STORE: 'postgres',
      POSTGRES_URL: pg.postgresUrl,
    });

    const configStandIn = {
      get: <T = unknown>(key: string): T | undefined => {
        if (key === 'env.ADMIN_APP_URL') return adminUrlValue as T;
        if (key === 'env.EMAIL_LOGO_URL') return '' as T;
        return undefined;
      },
    };

    const emailStandIn = {
      async sendEmail(input: {
        to: string;
        subject: string;
        text?: string;
        html?: string;
        tags?: Record<string, string>;
      }): Promise<void> {
        const plan = sendPlans.shift() ?? {};
        let htmlMarker: string | undefined = input.html;
        if (typeof input.text === 'string' && typeof input.html === 'string') {
          const urlMatch = input.text.match(/https:\/\/\S+/);
          const roleMatch = input.text.match(/Admin as (\S+)\./);
          if (urlMatch && roleMatch) {
            const expected = await renderer.renderAdminInvite(
              roleMatch[1],
              urlMatch[0],
            );
            if (input.html === expected) {
              htmlMarker =
                '<the branded admin invite for the role and link in text>';
            }
          } else if (urlMatch) {
            const expected = await renderer.renderAdminReset(urlMatch[0]);
            if (input.html === expected) {
              htmlMarker =
                '<the branded admin password reset for the link in text>';
            }
          }
        }
        standInCalls.push(
          scrubDeep({
            standIn: 'EmailService.sendEmail',
            to: input.to,
            subject: input.subject,
            text: input.text,
            tags: input.tags,
            html: htmlMarker,
          }),
        );
        if (plan.during) {
          await plan.during();
        }
        if (plan.fail !== undefined) {
          throw plan.fail;
        }
      },
    };

    const lockoutStandIn = {
      async clearAccount(email: unknown): Promise<void> {
        standInCalls.push({
          standIn: 'AdminLoginLockout.clearAccount',
          email,
        });
        if (clearFailure !== undefined) throw clearFailure;
      },
    };

    const scopeStandIn = {
      async resolveFromUser(
        user: { scope?: unknown } | null | undefined,
      ): Promise<AdminGeoAccess> {
        standInCalls.push({
          standIn: 'AdminScopeService.resolveFromUser',
          user,
        });
        return resolveAccessFromUser(user, REGIONS);
      },
      async listRegions(): Promise<AdminRegionRecord[]> {
        standInCalls.push({ standIn: 'AdminScopeService.listRegions' });
        return REGIONS.map((r) => ({
          ...r,
          countryCodes: [...r.countryCodes],
        }));
      },
    };

    const FakeConnModule = createAdminF6FakeConnectionModule();

    @Module({
      imports: [FakeConnModule, DataAccessModule],
      providers: [
        AdminInviteService,
        ADMIN_INVITE_PORT_PROVIDER,
        TRANSACTION_PORT_PROVIDER,
        AdminActivityService,
        ADMIN_ACTIVITY_PORT_PROVIDER,
        BrandedEmailRenderer,
        { provide: ConfigService, useValue: configStandIn },
        { provide: EmailService, useValue: emailStandIn },
        { provide: AdminLoginLockout, useValue: lockoutStandIn },
        { provide: AdminScopeService, useValue: scopeStandIn },
      ],
    })
    class AdminInvitePgModule {}

    moduleRef = await Test.createTestingModule({
      imports: [AdminInvitePgModule],
    })
      .overrideProvider(POSTGRES_POOL)
      .useValue(pool)
      .compile();

    service = moduleRef.get(AdminInviteService);
    renderer = moduleRef.get(BrandedEmailRenderer);
  }, 60_000);

  afterAll(async () => {
    jest.useRealTimers();
    try {
      for (const key of Object.keys(NOT_POSTGRES)) {
        replayed.add(`${key}.json`);
      }
      checkF6Replayed(DIR, replayed);
    } finally {
      await moduleRef?.close();
      await pg?.server.stop();
      restoreEnv?.();
    }
  });

  async function seedWorld(world: World): Promise<{
    omittedStateFields: Map<string, Set<string>>;
  }> {
    await pool.query(
      `TRUNCATE "${SCHEMA}".user_admins, "${SCHEMA}".admin_tokens, "${SCHEMA}".admin_invite_states, "${SCHEMA}".admin_activity_events CASCADE`,
    );
    const omittedStateFields = new Map<string, Set<string>>();

    for (const r of world.admins ?? []) {
      const svNull = r.session_version === null ? true : null;
      const sv =
        typeof r.session_version === 'number' ? r.session_version : null;
      const scope = r.scope as AdminGeoScope | undefined;
      await pool.query(
        `INSERT INTO "${SCHEMA}".user_admins (
           id, username, email, password, role,
           session_version, session_version_stored_null,
           scope_kind, scope_region_ids, scope_country_codes,
           created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          r._id,
          r.username ?? null,
          r.email ?? null,
          r.password ?? null,
          r.role ?? null,
          sv,
          svNull,
          scope?.kind ?? null,
          scope?.regionIds ?? null,
          scope?.countryCodes ?? null,
          r.createdAt ?? SEEDED_AT,
          r.updatedAt ?? SEEDED_AT,
        ],
      );
    }

    for (const r of world.states ?? []) {
      const omitted = new Set<string>();
      for (const k of [
        'activeTokenHash',
        'leaseOwner',
        'leaseExpiresAt',
        'createdAt',
      ]) {
        if (!Object.prototype.hasOwnProperty.call(r, k)) {
          omitted.add(k);
        }
      }
      if (omitted.size > 0) omittedStateFields.set(String(r._id), omitted);
      await pool.query(
        `INSERT INTO "${SCHEMA}".admin_invite_states (
           id, email, active_token_hash, lease_owner, lease_expires_at, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [
          r._id,
          r.email,
          r.activeTokenHash ?? null,
          r.leaseOwner ?? null,
          r.leaseExpiresAt ?? null,
          Object.prototype.hasOwnProperty.call(r, 'createdAt')
            ? r.createdAt
            : null,
          r.updatedAt ?? SEEDED_AT,
        ],
      );
    }

    for (const r of world.tokens ?? []) {
      await pool.query(
        `INSERT INTO "${SCHEMA}".admin_tokens (
           id, email, token_hash, purpose, admin_id, session_version,
           role, scope, expires_at, used_at, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          r._id,
          r.email,
          r.tokenHash,
          r.purpose,
          r.adminId ?? null,
          r.sessionVersion ?? null,
          r.role ?? null,
          r.scope !== undefined ? JSON.stringify(r.scope) : null,
          r.expiresAt,
          r.usedAt ?? null,
          r.createdAt ?? SEEDED_AT,
          r.updatedAt ?? SEEDED_AT,
        ],
      );
    }
    return { omittedStateFields };
  }

  async function snapshotRows(omittedStateFields: Map<string, Set<string>>) {
    const adminsRes = await pool.query<{
      id: string;
      username: string | null;
      email: string | null;
      password: string | null;
      role: string | null;
      session_version: string | number | null;
      session_version_stored_null: boolean | null;
      scope_kind: string | null;
      scope_region_ids: string[] | null;
      scope_country_codes: string[] | null;
      created_at: Date | string | null;
      updated_at: Date | string | null;
    }>(`SELECT * FROM "${SCHEMA}".user_admins`);
    const useradmins = new Map<string, Record<string, unknown>>();
    for (const r of adminsRes.rows) {
      const sv =
        r.session_version !== null
          ? Number(r.session_version)
          : r.session_version_stored_null === true
            ? null
            : undefined;
      const scope =
        r.scope_kind !== null
          ? normScope({
              kind: r.scope_kind,
              regionIds: r.scope_region_ids,
              countryCodes: r.scope_country_codes,
            })
          : undefined;
      useradmins.set(r.id, {
        _id: { $oid: r.id },
        ...(r.created_at
          ? { createdAt: { $date: new Date(r.created_at).toISOString() } }
          : {}),
        ...(r.email !== null ? { email: r.email } : {}),
        ...(r.password !== null ? { password: scrubText(r.password) } : {}),
        ...(r.role !== null ? { role: r.role } : {}),
        ...(scope !== undefined ? { scope } : {}),
        ...(sv !== undefined ? { session_version: sv } : {}),
        ...(r.updated_at
          ? { updatedAt: { $date: new Date(r.updated_at).toISOString() } }
          : {}),
        ...(r.username !== null ? { username: r.username } : {}),
      });
    }

    const tokensRes = await pool.query<{
      id: string;
      email: string;
      token_hash: string;
      purpose: string;
      admin_id: string | null;
      session_version: number | null;
      role: string | null;
      scope: unknown;
      expires_at: Date | string;
      used_at: Date | string | null;
      created_at: Date | string | null;
      updated_at: Date | string | null;
    }>(`SELECT * FROM "${SCHEMA}".admin_tokens`);
    const admintokens = new Map<string, Record<string, unknown>>();
    for (const r of tokensRes.rows) {
      admintokens.set(r.id, {
        _id: { $oid: r.id },
        ...(r.admin_id !== null ? { adminId: { $oid: r.admin_id } } : {}),
        ...(r.created_at
          ? { createdAt: { $date: new Date(r.created_at).toISOString() } }
          : {}),
        email: r.email,
        expiresAt: { $date: new Date(r.expires_at).toISOString() },
        purpose: r.purpose,
        role: r.role,
        ...(r.scope !== null ? { scope: normScope(r.scope) } : {}),
        ...(r.session_version !== null
          ? { sessionVersion: Number(r.session_version) }
          : {}),
        tokenHash: scrubText(r.token_hash),
        ...(r.updated_at
          ? { updatedAt: { $date: new Date(r.updated_at).toISOString() } }
          : {}),
        usedAt: r.used_at ? { $date: new Date(r.used_at).toISOString() } : null,
      });
    }

    const statesRes = await pool.query<{
      id: string;
      email: string;
      active_token_hash: string | null;
      lease_owner: string | null;
      lease_expires_at: Date | string | null;
      created_at: Date | string | null;
      updated_at: Date | string | null;
    }>(`SELECT * FROM "${SCHEMA}".admin_invite_states`);
    const admin_invite_states = new Map<string, Record<string, unknown>>();
    for (const r of statesRes.rows) {
      const omitted = omittedStateFields.get(r.id);
      const keepActiveTokenHash = !(
        r.active_token_hash === null && omitted?.has('activeTokenHash')
      );
      admin_invite_states.set(r.email, {
        _id: { $oid: r.id },
        ...(keepActiveTokenHash
          ? {
              activeTokenHash:
                r.active_token_hash === null
                  ? null
                  : scrubText(r.active_token_hash),
            }
          : {}),
        ...(r.created_at
          ? { createdAt: { $date: new Date(r.created_at).toISOString() } }
          : {}),
        email: r.email,
        leaseExpiresAt: r.lease_expires_at
          ? { $date: new Date(r.lease_expires_at).toISOString() }
          : null,
        leaseOwner: r.lease_owner === null ? null : scrubText(r.lease_owner),
        ...(r.updated_at
          ? { updatedAt: { $date: new Date(r.updated_at).toISOString() } }
          : {}),
      });
    }

    const actRes = await pool.query<{
      id: string;
      action: string;
      actor_id: string | null;
      actor_label: string | null;
      actor_type: string;
      entity_id: string | null;
      entity_type: string;
      metadata: Record<string, unknown> | null;
      occurred_at: Date | string;
      summary: string;
    }>(`SELECT * FROM "${SCHEMA}".admin_activity_events`);
    const admin_activity_events = new Map<string, Record<string, unknown>>();
    for (const r of actRes.rows) {
      const meta =
        r.metadata && Object.keys(r.metadata).length > 0
          ? {
              ...r.metadata,
              ...(r.metadata.scope !== undefined
                ? { scope: normScope(r.metadata.scope) }
                : {}),
            }
          : undefined;
      admin_activity_events.set(r.id, {
        _id: { $oid: r.id },
        action: r.action,
        actor_id: r.actor_id,
        actor_label: r.actor_label,
        actor_type: r.actor_type,
        entity_id: r.entity_id,
        entity_type: r.entity_type,
        ...(meta !== undefined ? { metadata: scrubDeep(meta) } : {}),
        occurred_at: { $date: new Date(r.occurred_at).toISOString() },
        summary: r.summary,
      });
    }

    return {
      useradmins,
      admintokens,
      admin_invite_states,
      admin_activity_events,
    };
  }

  function diffMap(
    before: Map<string, Record<string, unknown>>,
    after: Map<string, Record<string, unknown>>,
  ) {
    const out: Array<{ op: string; row: Record<string, unknown> }> = [];
    for (const [id, b] of before.entries()) {
      const a = after.get(id);
      if (!a) out.push({ op: 'deleted', row: b });
      else if (JSON.stringify(a) !== JSON.stringify(b)) {
        out.push({ op: 'updated', row: a });
      }
    }
    for (const [id, a] of after.entries()) {
      if (!before.has(id)) out.push({ op: 'inserted', row: a });
    }
    return out;
  }

  function normalizeRowForCompare(
    collection: string,
    entry: { op: string; row: Record<string, unknown> },
  ) {
    const row = { ...entry.row };
    if (entry.op === 'inserted') {
      if (collection === 'admin_invite_states') {
        delete row._id;
      } else if (row._id !== undefined) {
        row._id = '<inserted id>';
      }
      if (collection === 'admin_activity_events') {
        if (
          typeof row.actor_id === 'string' &&
          !/^(17a|synthetic-)/.test(row.actor_id)
        ) {
          row.actor_id = '<inserted admin id>';
        }
        if (
          typeof row.entity_id === 'string' &&
          !/^(17a|synthetic-)/.test(row.entity_id) &&
          !row.entity_id.includes('@')
        ) {
          row.entity_id = '<inserted admin id>';
        }
      }
    }
    if (row.scope !== undefined) {
      row.scope = normScope(row.scope);
    }
    if (
      row.metadata &&
      typeof row.metadata === 'object' &&
      'scope' in (row.metadata as Record<string, unknown>)
    ) {
      row.metadata = {
        ...(row.metadata as Record<string, unknown>),
        scope: normScope((row.metadata as Record<string, unknown>).scope),
      };
    }
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(row).sort()) {
      sorted[k] = row[k];
    }
    return { op: entry.op, row: sorted };
  }

  function normalizeRowsRecord(
    rows: Record<string, Array<{ op: string; row: Record<string, unknown> }>>,
  ) {
    const out: Record<string, unknown[]> = {};
    for (const col of [
      'useradmins',
      'admintokens',
      'admin_invite_states',
      'admin_activity_events',
    ]) {
      const entries = (rows[col] ?? []).map((e) =>
        normalizeRowForCompare(col, e),
      );
      if (entries.length > 0) {
        entries.sort((a, b) =>
          JSON.stringify(a).localeCompare(JSON.stringify(b)),
        );
        out[col] = entries;
      }
    }
    return out;
  }

  async function outcome(run: () => Promise<unknown>): Promise<unknown> {
    try {
      const answer = await run();
      return JSON.parse(JSON.stringify({ answered: answer ?? null }));
    } catch (error) {
      if (error instanceof HttpException) {
        return {
          threw: error.constructor.name,
          status: error.getStatus(),
          response: error.getResponse(),
        };
      }
      const e = error as {
        constructor?: { name?: string };
        message?: unknown;
        code?: unknown;
      };
      return {
        threw: e?.constructor?.name ?? 'Error',
        message: typeof e?.message === 'string' ? e.message : String(error),
        ...(e?.code !== undefined ? { code: e.code } : {}),
      };
    }
  }

  async function runStep(
    name: string,
    run: () => Promise<unknown>,
    plan: StepPlan,
  ): Promise<void> {
    const file = `${name}.json`;
    replayed.add(file);
    const recorded = JSON.parse(readFileSync(path.join(DIR, file), 'utf8')) as {
      output: Record<string, unknown>;
      effects: {
        rows: Record<
          string,
          Array<{ op: string; row: Record<string, unknown> }>
        >;
        logs: unknown[];
        standIns: unknown[];
      };
    };

    const at = stepClock2099(name);
    jest.setSystemTime(at);
    const seedNum = Number.parseInt(name, 10);
    registerStepPinnedBytes(seedNum);

    adminUrlValue =
      plan.adminUrl === null ? undefined : (plan.adminUrl ?? ADMIN_URL);
    sendPlans = [...(plan.sends ?? [])];
    clearFailure = plan.clearFails;
    standInCalls = [];

    const world = plan.world ? plan.world(at) : {};
    const { omittedStateFields } = await seedWorld(world);
    const before = await snapshotRows(omittedStateFields);

    const logsEffect = everyLogEffect();
    logsEffect.begin();
    const restoreRandom = pinRandomBytes(seedNum);
    const restoreHooks = installPgQueryHooks(pool, plan.hooks ?? []);
    let out: unknown;
    let logs: unknown[] = [];
    try {
      out = await outcome(run);
    } finally {
      logs = logsEffect.end() as unknown[];
      restoreHooks();
      restoreRandom();
    }

    const after = await snapshotRows(omittedStateFields);
    const diff: Record<
      string,
      Array<{ op: string; row: Record<string, unknown> }>
    > = {};
    for (const col of [
      'useradmins',
      'admintokens',
      'admin_invite_states',
      'admin_activity_events',
    ] as const) {
      const entries = diffMap(before[col], after[col]);
      if (entries.length > 0) diff[col] = entries;
    }

    if (plan.driverErrorStep) {
      expect((out as Record<string, unknown>).threw).toBeDefined();
      expect(recorded.output.threw).toBeDefined();
    } else {
      expect(scrubDeep(out)).toEqual(recorded.output);
    }
    expect(normalizeRowsRecord(diff)).toEqual(
      normalizeRowsRecord(recorded.effects.rows),
    );
    expect(logs).toEqual(recorded.effects.logs);
    expect(standInCalls).toEqual(recorded.effects.standIns);
  }

  // --- invite ---

  const inviteWorld =
    (more: (at: Date) => World = () => ({})) =>
    (at: Date): World => {
      const extra = more(at);
      return {
        admins: [
          adminRow(1, 'decoy.admin@example.invalid'),
          adminRow(2, 'taken.admin@example.invalid'),
          ...(extra.admins ?? []),
        ],
        states: [
          stateRow(1, 'decoy.state@example.invalid', {
            activeTokenHash: sha256Hex(RAW.invite(1)),
          }),
          ...(extra.states ?? []),
        ],
        tokens: [
          inviteTokenRow(1, 'decoy.state@example.invalid', at),
          ...(extra.tokens ?? []),
        ],
      };
    };

  const inviteeState = (more: Row = {}) =>
    stateRow(3, INVITEE, {
      activeTokenHash: null,
      leaseOwner: null,
      leaseExpiresAt: null,
      ...more,
    });

  const invite = (
    name: string,
    input: {
      email?: string;
      role?: string;
      actor?: AdminActor;
      scope?: AdminGeoScope;
      access?: AdminGeoAccess;
    } = {},
    plan: StepPlan & { more?: (at: Date) => World } = {},
  ) => {
    const email = input.email ?? INVITEE;
    const role = input.role ?? 'editor';
    const actor = input.actor ?? SUPER;
    it(name, () =>
      runStep(
        name,
        () =>
          service.invite(
            email,
            role,
            actor,
            input.scope,
            input.access ?? HQ_ACCESS,
          ),
        { world: inviteWorld(plan.more), ...plan },
      ),
    );
  };

  describe('invite', () => {
    invite('101-an-hq-inviter-invites-a-new-email-with-no-scope');
    invite(
      '102-an-invite-retires-only-the-previous-active-token',
      {},
      {
        more: (at) => ({
          states: [inviteeState({ activeTokenHash: sha256Hex(RAW.invite(3)) })],
          tokens: [inviteTokenRow(3, INVITEE, at, { role: 'viewer' })],
        }),
      },
    );
    invite(
      '103-the-retire-leaves-a-reset-token-that-holds-the-previous-hash',
      {},
      {
        more: (at) => ({
          states: [inviteeState({ activeTokenHash: sha256Hex(RAW.reset(4)) })],
          tokens: [resetTokenRow(4, INVITEE, adminId(8), at)],
        }),
      },
    );
    invite(
      '104-the-retire-leaves-another-emails-token-that-holds-the-previous-hash',
      {},
      {
        more: (at) => ({
          states: [inviteeState({ activeTokenHash: sha256Hex(RAW.invite(5)) })],
          tokens: [inviteTokenRow(5, 'someone.else@example.invalid', at)],
        }),
      },
    );
    invite(
      '105-the-retire-removes-a-previous-token-stored-in-another-case',
      {},
      {
        more: (at) => ({
          states: [inviteeState({ activeTokenHash: sha256Hex(RAW.invite(6)) })],
          tokens: [inviteTokenRow(6, 'New.Admin@Example.Invalid', at)],
        }),
      },
    );
    invite(
      '106-a-previous-hash-stored-with-spaces-is-trimmed-and-retired',
      {},
      {
        more: (at) => ({
          states: [
            inviteeState({
              activeTokenHash: `  ${sha256Hex(RAW.invite(7))}  `,
            }),
          ],
          tokens: [inviteTokenRow(7, INVITEE, at)],
        }),
      },
    );
    invite(
      '107-a-blank-previous-hash-retires-nothing',
      {},
      {
        more: () => ({
          states: [inviteeState({ activeTokenHash: '   ' })],
        }),
      },
    );
    invite(
      '108-a-lease-that-expired-at-this-instant-is-taken',
      {},
      {
        more: (at) => ({
          states: [
            inviteeState({
              leaseOwner: 'synthetic-other-sender',
              leaseExpiresAt: at,
            }),
          ],
        }),
      },
    );
    invite(
      '109-a-lease-that-expires-a-millisecond-later-answers-in-flight',
      {},
      {
        more: (at) => ({
          states: [
            inviteeState({
              leaseOwner: 'synthetic-other-sender',
              leaseExpiresAt: new Date(at.getTime() + 1),
            }),
          ],
        }),
      },
    );
    invite(
      '110-a-lease-with-no-owner-is-taken',
      {},
      {
        more: (at) => ({
          states: [
            inviteeState({
              leaseOwner: null,
              leaseExpiresAt: new Date(at.getTime() + MINUTE),
            }),
          ],
        }),
      },
    );
    invite(
      '111-a-lease-with-no-expiry-is-taken',
      {},
      {
        more: () => ({
          states: [
            inviteeState({
              leaseOwner: 'synthetic-other-sender',
              leaseExpiresAt: null,
            }),
          ],
        }),
      },
    );
    invite(
      '112-a-lease-store-failure-is-rethrown-and-nothing-else-runs',
      {},
      {
        hooks: [
          {
            match: /INSERT INTO[\s\S]*admin_invite_states/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    invite(
      '113-a-lease-write-that-answers-no-row-is-in-flight',
      {},
      {
        hooks: [
          {
            match: /INSERT INTO[\s\S]*admin_invite_states/i,
            call: 1,
            resolve: {
              rows: [],
              rowCount: 0,
              command: 'INSERT',
              oid: 0,
              fields: [],
            },
          },
        ],
      },
    );
    invite('114-an-admin-stored-in-another-case-is-refused-before-any-lease', {
      email: ' TAKEN.ADMIN@example.invalid ',
    });
    invite('115-a-blank-email-is-refused-before-any-read', { email: '   ' });
    invite('116-a-role-above-the-inviter-is-refused-before-any-read', {
      role: 'super_admin',
      actor: APPROVER,
    });
    invite('117-an-accountant-from-an-approver-is-refused-before-any-read', {
      role: 'accountant',
      actor: APPROVER,
    });
    invite('118-a-region-lead-with-no-scope-is-refused-after-the-admin-read', {
      actor: APPROVER,
      access: REGION_ACCESS,
    });
    invite('119-a-region-lead-invites-a-country-admin-inside-the-region', {
      actor: APPROVER,
      scope: { kind: 'country', countryCodes: ['TH'] },
      access: REGION_ACCESS,
    });
    invite('120-a-region-named-in-upper-case-is-stored-in-lower-case', {
      scope: { kind: 'region', regionIds: ['SEA'] },
    });
    invite('121-an-unknown-region-is-refused-and-nothing-is-written', {
      scope: { kind: 'region', regionIds: ['nowhere'] },
    });
    invite('122-a-country-team-cannot-invite', {
      actor: APPROVER,
      scope: { kind: 'country', countryCodes: ['TH'] },
      access: COUNTRY_ACCESS,
    });
    invite(
      '123-a-send-that-may-have-delivered-promotes-and-answers-unconfirmed',
      {},
      {
        more: (at) => ({
          states: [inviteeState({ activeTokenHash: sha256Hex(RAW.invite(9)) })],
          tokens: [inviteTokenRow(9, INVITEE, at)],
        }),
        sends: [{ fail: new EmailDeliveryError('network') }],
      },
    );
    invite(
      '124-a-send-that-was-refused-deletes-the-candidate-and-releases-the-lease',
      {},
      {
        more: () => ({
          states: [
            inviteeState({ activeTokenHash: sha256Hex(RAW.invite(10)) }),
          ],
        }),
        sends: [{ fail: new EmailDeliveryError('rejected') }],
      },
    );
    invite(
      '125-a-candidate-write-failure-releases-the-lease-and-deletes-nothing',
      {},
      {
        hooks: [
          {
            match: /INSERT INTO[\s\S]*admin_tokens/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    invite(
      '126-a-candidate-delete-failure-is-logged-and-the-lease-is-still-released',
      {},
      {
        sends: [{ fail: new Error('render or send failed') }],
        hooks: [
          {
            match: /DELETE FROM[\s\S]*admin_tokens/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    invite(
      '127-a-lease-release-failure-is-logged-and-the-send-error-wins',
      {},
      {
        sends: [{ fail: new EmailDeliveryError('rejected') }],
        hooks: [
          {
            match: /^\s*UPDATE[\s\S]*admin_invite_states/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    invite(
      '128-a-rival-that-took-the-lease-during-the-send-supersedes-this-invite',
      {},
      {
        more: () => ({ states: [inviteeState({})] }),
        sends: [
          {
            during: async () => {
              await pool.query(
                `UPDATE "${SCHEMA}".admin_invite_states
                 SET lease_owner = 'synthetic-rival-sender',
                     lease_expires_at = $1,
                     updated_at = $2
                 WHERE email = $3`,
                [
                  new Date(stepClock2099('128').getTime() + 2 * MINUTE),
                  stepClock2099('128'),
                  INVITEE,
                ],
              );
            },
          },
        ],
      },
    );
    invite(
      '129-a-promotion-store-failure-deletes-the-candidate-and-releases-the-lease',
      {},
      {
        hooks: [
          {
            match: /^\s*UPDATE[\s\S]*admin_invite_states/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    invite(
      '130-a-retire-failure-is-logged-and-the-invite-still-succeeds',
      {},
      {
        more: (at) => ({
          states: [
            inviteeState({ activeTokenHash: sha256Hex(RAW.invite(11)) }),
          ],
          tokens: [inviteTokenRow(11, INVITEE, at)],
        }),
        hooks: [
          {
            match: /DELETE FROM[\s\S]*admin_tokens/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    invite(
      '131-an-audit-write-failure-after-the-promotion-rejects-the-invite',
      {},
      {
        hooks: [
          {
            match: /INSERT INTO[\s\S]*admin_activity_events/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    invite(
      '132-with-no-admin-url-configured-the-link-uses-the-production-origin',
      { email: 'plus+tag.admin@example.invalid' },
      { adminUrl: null },
    );
    invite(
      '133-a-second-invite-while-the-first-is-sending-answers-in-flight',
      {},
      {
        sends: [
          {
            during: async () => {
              standInCalls.push({
                secondInvite: await outcome(() =>
                  service.invite(INVITEE, 'viewer', SUPER),
                ),
              });
            },
          },
        ],
      },
    );
    invite(
      '134-a-lease-stored-without-an-owner-field-is-taken',
      {},
      {
        more: (at) => ({
          states: [
            without(
              inviteeState({
                leaseExpiresAt: new Date(at.getTime() + MINUTE),
              }),
              'leaseOwner',
            ),
          ],
        }),
      },
    );
    invite(
      '135-a-lease-stored-without-an-expiry-field-is-taken',
      {},
      {
        more: () => ({
          states: [
            without(
              inviteeState({ leaseOwner: 'synthetic-crashed-sender' }),
              'leaseExpiresAt',
            ),
          ],
        }),
      },
    );
    invite(
      '136-a-lease-taken-on-a-state-stored-without-a-pointer-or-creation-date-adds-neither',
      {},
      {
        sends: [{ fail: new EmailDeliveryError('rejected') }],
        more: () => ({
          states: [without(inviteeState({}), 'activeTokenHash', 'createdAt')],
        }),
      },
    );
  });

  // --- accept an invite ---

  const acceptWorld =
    (more: (at: Date) => World = () => ({})) =>
    (at: Date): World => {
      const extra = more(at);
      return {
        admins: [
          adminRow(1, 'decoy.admin@example.invalid'),
          ...(extra.admins ?? []),
        ],
        states: [
          stateRow(1, 'decoy.state@example.invalid', {
            activeTokenHash: sha256Hex(RAW.invite(90)),
          }),
          ...(extra.states ?? []),
        ],
        tokens: [
          inviteTokenRow(1, 'decoy.admin@example.invalid', at),
          ...(extra.tokens ?? []),
        ],
      };
    };

  const accept = (
    name: string,
    input: {
      token: number | string;
      tokenLabel?: string;
      email?: string;
      username?: string;
      password?: keyof typeof PASSWORDS;
    },
    plan: StepPlan & { more?: (at: Date) => World } = {},
  ) => {
    const email = input.email ?? ACCEPTOR;
    const password = input.password ?? 'A';
    const token =
      typeof input.token === 'number' ? RAW.invite(input.token) : input.token;
    it(name, () =>
      runStep(
        name,
        () =>
          service.acceptInvite({
            token,
            email,
            ...(input.username === undefined
              ? {}
              : { username: input.username }),
            password: PASSWORDS[password],
          }),
        { world: acceptWorld(plan.more), ...plan },
      ),
    );
  };

  const liveInvite =
    (n: number, row: Row = {}) =>
    (at: Date): World => ({
      states: [
        stateRow(3, ACCEPTOR, { activeTokenHash: sha256Hex(RAW.invite(n)) }),
      ],
      tokens: [
        inviteTokenRow(20, ACCEPTOR, at, { role: 'support' }),
        inviteTokenRow(n, ACCEPTOR, at, {
          role: 'editor',
          scope: { kind: 'country', countryCodes: ['TH'] },
          ...row,
        }),
      ],
    });

  const liveInviteWithout =
    (n: number, field: string) =>
    (at: Date): World => {
      const world = liveInvite(n)(at);
      return {
        ...world,
        tokens: world.tokens?.map((row) =>
          String(row._id) === String(tokenId(n)) ? without(row, field) : row,
        ),
      };
    };

  const liveInviteUnderState =
    (n: number, state: Row) =>
    (at: Date): World => ({ ...liveInvite(n)(at), states: [state] });

  describe('accept an invite', () => {
    accept(
      '201-a-live-invite-creates-the-admin-and-marks-the-token-used',
      { token: 21, email: ' Accept.Admin@Example.Invalid ' },
      { more: liveInvite(21) },
    );
    accept(
      '202-a-username-is-kept-trimmed',
      { token: 22, username: '  Synthetic Name 17  ' },
      { more: liveInvite(22) },
    );
    accept(
      '203-a-reset-token-presented-as-an-invite-is-refused',
      { token: RAW.reset(23), tokenLabel: '<reset token 23>' },
      {
        more: (at) => ({
          tokens: [
            resetTokenRow(23, ACCEPTOR, adminId(9), at, {
              role: 'editor',
              scope: { kind: 'hq' },
            }),
          ],
        }),
      },
    );
    accept(
      '204-a-used-invite-is-refused',
      { token: 24 },
      {
        more: liveInvite(24, {
          usedAt: new Date(stepClock2099('204').getTime() - HOUR),
        }),
      },
    );
    accept(
      '205-an-invite-that-expires-at-this-instant-is-refused',
      { token: 25 },
      { more: liveInvite(25, { expiresAt: stepClock2099('205') }) },
    );
    accept(
      '206-an-invite-that-expires-a-millisecond-later-is-accepted',
      { token: 26 },
      {
        more: liveInvite(26, {
          expiresAt: new Date(stepClock2099('206').getTime() + 1),
        }),
      },
    );
    accept(
      '207-an-invite-of-another-email-is-refused',
      { token: 27 },
      {
        more: (at) => ({
          tokens: [inviteTokenRow(27, 'someone.else@example.invalid', at)],
        }),
      },
    );
    accept(
      '208-an-invite-stored-with-the-email-in-another-case-is-accepted',
      { token: 28 },
      {
        more: (at) => ({
          tokens: [inviteTokenRow(28, 'Accept.Admin@Example.Invalid', at)],
        }),
      },
    );
    accept(
      '209-an-invite-the-state-no-longer-names-active-is-refused',
      { token: 29 },
      {
        more: (at) => ({
          states: [
            stateRow(3, ACCEPTOR, {
              activeTokenHash: sha256Hex(RAW.invite(30)),
            }),
          ],
          tokens: [
            inviteTokenRow(29, ACCEPTOR, at),
            inviteTokenRow(30, ACCEPTOR, at),
          ],
        }),
      },
    );
    accept(
      '210-an-invite-with-no-state-row-is-accepted',
      { token: 31 },
      { more: (at) => ({ tokens: [inviteTokenRow(31, ACCEPTOR, at)] }) },
    );
    accept(
      '211-an-email-whose-admin-exists-in-another-case-is-refused',
      { token: 32 },
      {
        more: (at) => ({
          admins: [adminRow(3, 'Accept.Admin@Example.Invalid')],
          tokens: [inviteTokenRow(32, ACCEPTOR, at)],
        }),
      },
    );
    accept(
      '212-a-blank-token-is-refused-before-any-read',
      { token: '   ' },
      {
        more: (at) => ({
          tokens: [
            inviteTokenRow(70, ACCEPTOR, at, { tokenHash: sha256Hex('') }),
          ],
        }),
      },
    );
    accept(
      '213-a-blank-email-is-refused-before-any-read',
      { token: 33, email: '   ' },
      { more: (at) => ({ tokens: [inviteTokenRow(33, '', at)] }) },
    );
    accept(
      '214-an-admin-created-by-a-rival-after-the-check-fails-the-create',
      { token: 34 },
      {
        more: liveInvite(34),
        driverErrorStep: true,
        hooks: [
          {
            match: /SELECT[\s\S]*FROM[\s\S]*user_admins/i,
            call: 1,
            after: async () => {
              await pool.query(
                `INSERT INTO "${SCHEMA}".user_admins (
                   id, username, email, password, role, session_version, created_at, updated_at
                 ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
                [
                  adminId(7),
                  'Synthetic Rival',
                  ACCEPTOR,
                  'not-a-password-hash',
                  'viewer',
                  0,
                  SEEDED_AT,
                  SEEDED_AT,
                ],
              );
            },
          },
        ],
      },
    );
    accept(
      '215-a-token-read-store-failure-rejects-with-no-write',
      { token: 35 },
      {
        more: liveInvite(35),
        hooks: [
          {
            match: /SELECT[\s\S]*FROM[\s\S]*admin_tokens/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    accept(
      '216-a-state-read-store-failure-rejects-with-no-write',
      { token: 36 },
      {
        more: liveInvite(36),
        hooks: [
          {
            match: /SELECT[\s\S]*FROM[\s\S]*admin_invite_states/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    accept(
      '217-an-admin-read-store-failure-rejects-with-no-write',
      { token: 37 },
      {
        more: liveInvite(37),
        hooks: [
          {
            match: /SELECT[\s\S]*FROM[\s\S]*user_admins/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    accept(
      '218-an-admin-create-failure-leaves-the-token-unused',
      { token: 38 },
      {
        more: liveInvite(38),
        hooks: [
          {
            match: /INSERT INTO[\s\S]*user_admins/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    accept(
      '219-a-mark-used-failure-rejects-after-the-admin-was-created',
      { token: 39 },
      {
        more: liveInvite(39),
        hooks: [
          {
            match: /UPDATE[\s\S]*admin_tokens/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    accept(
      '220-an-audit-write-failure-rejects-after-the-token-was-used',
      { token: 40 },
      {
        more: liveInvite(40),
        hooks: [
          {
            match: /INSERT INTO[\s\S]*admin_activity_events/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    accept(
      '221-a-live-invite-stored-without-a-used-at-field-is-accepted',
      { token: 72 },
      { more: liveInviteWithout(72, 'usedAt') },
    );
    accept(
      '223-an-invite-whose-state-row-names-no-active-token-is-refused',
      { token: 76 },
      {
        more: liveInviteUnderState(
          76,
          stateRow(3, ACCEPTOR, { activeTokenHash: null }),
        ),
      },
    );
    accept(
      '224-an-invite-whose-state-row-has-no-active-token-field-is-refused',
      { token: 77 },
      {
        more: liveInviteUnderState(
          77,
          without(stateRow(3, ACCEPTOR), 'activeTokenHash'),
        ),
      },
    );
  });

  // --- forgot password ---

  const forgotWorld =
    (more: (at: Date) => World = () => ({})) =>
    (at: Date): World => {
      const extra = more(at);
      return {
        admins: [
          adminRow(1, 'decoy.admin@example.invalid', { session_version: 7 }),
          adminRow(4, 'Reset.Admin@Example.Invalid'),
          ...(extra.admins ?? []),
        ],
        tokens: [
          resetTokenRow(41, 'decoy.admin@example.invalid', adminId(1), at),
          resetTokenRow(
            42,
            'old.reset.address@example.invalid',
            adminId(4),
            at,
          ),
          resetTokenRow(43, RESETTER, adminId(8), at),
          inviteTokenRow(44, RESETTER, at),
          resetTokenRow(45, 'Reset.Admin@Example.Invalid', adminId(8), at),
          ...(extra.tokens ?? []),
        ],
      };
    };

  const forgot = (
    name: string,
    email: string,
    plan: StepPlan & { more?: (at: Date) => World } = {},
  ) =>
    it(name, () =>
      runStep(name, () => service.forgotPassword(email), {
        world: forgotWorld(plan.more),
        ...plan,
      }),
    );

  describe('forgot password', () => {
    forgot(
      '301-a-known-email-in-another-case-clears-its-reset-tokens-and-mints-one',
      ' RESET.ADMIN@example.invalid ',
    );
    forgot(
      '302-an-unknown-email-answers-the-same-and-writes-nothing',
      'nobody.admin@example.invalid',
    );
    forgot(
      '303-an-admin-stored-with-no-generation-mints-a-generation-zero-token',
      'legacy.admin@example.invalid',
      {
        more: () => ({
          admins: [
            without(
              adminRow(5, 'legacy.admin@example.invalid'),
              'session_version',
            ),
          ],
        }),
      },
    );
    forgot(
      '304-a-reset-email-failure-is-logged-and-answers-the-same',
      RESETTER,
      { sends: [{ fail: new EmailDeliveryError('rate_limited') }] },
    );
    forgot('305-an-admin-read-store-failure-rejects', RESETTER, {
      hooks: [
        {
          match: /SELECT[\s\S]*FROM[\s\S]*user_admins/i,
          call: 1,
          reject: new Error('mongo down'),
        },
      ],
    });
    forgot(
      '306-a-clear-store-failure-rejects-before-a-token-is-minted',
      RESETTER,
      {
        hooks: [
          {
            match: /DELETE FROM[\s\S]*admin_tokens/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    forgot('307-a-mint-store-failure-rejects-and-sends-nothing', RESETTER, {
      hooks: [
        {
          match: /INSERT INTO[\s\S]*admin_tokens/i,
          call: 1,
          reject: new Error('mongo down'),
        },
      ],
    });
  });

  // --- reset password ---

  const resetWorld =
    (more: (at: Date) => World = () => ({}), version: number | null = 3) =>
    (at: Date): World => {
      const extra = more(at);
      const generation = (row: Row) =>
        version === null
          ? without(row, 'session_version')
          : { ...row, session_version: version };
      return {
        admins: [
          generation(adminRow(6, 'twin.admin@example.invalid')),
          generation(adminRow(4, RESETTER)),
          ...(extra.admins ?? []),
        ],
        tokens: [
          resetTokenRow(46, RESETTER, adminId(4), at, {
            sessionVersion: version ?? 0,
          }),
          ...(extra.tokens ?? []),
        ],
      };
    };

  const reset = (
    name: string,
    input: {
      token: number | string;
      email?: string;
      password?: 'A' | 'B';
    },
    plan: StepPlan & {
      more?: (at: Date) => World;
      version?: number | null;
    } = {},
  ) => {
    const email = input.email ?? RESETTER;
    const password = input.password ?? 'B';
    const token =
      typeof input.token === 'number' ? RAW.reset(input.token) : input.token;
    it(name, () =>
      runStep(
        name,
        () =>
          service.resetPassword({
            token,
            email,
            password: PASSWORDS[password],
          }),
        {
          world: resetWorld(
            plan.more,
            plan.version === undefined ? 3 : plan.version,
          ),
          ...plan,
        },
      ),
    );
  };

  const resetToken =
    (n: number, row: Row = {}) =>
    (at: Date): World => ({
      tokens: [resetTokenRow(n, RESETTER, adminId(4), at, row)],
    });

  const resetTokenWithout =
    (n: number, field: string) =>
    (at: Date): World => ({
      tokens: [without(resetTokenRow(n, RESETTER, adminId(4), at), field)],
    });

  const nullGenerationWorld =
    (more: (at: Date) => World) =>
    (at: Date): World => {
      const world = resetWorld(more, 0)(at);
      return {
        ...world,
        admins: world.admins?.map((row) => ({
          ...row,
          session_version: null,
        })),
      };
    };

  describe('reset password', () => {
    reset(
      '401-a-live-token-sets-the-password-and-moves-the-generation-on',
      {
        token: ` ${RAW.reset(47)} `,
        email: ' Reset.Admin@Example.Invalid ',
      },
      { more: resetToken(47) },
    );
    reset(
      '402-a-generation-zero-token-resets-an-admin-stored-at-zero',
      { token: 48 },
      { version: 0, more: resetToken(48, { sessionVersion: 0 }) },
    );
    reset(
      '403-a-generation-zero-token-resets-an-admin-stored-with-no-generation',
      { token: 49 },
      { version: null, more: resetToken(49, { sessionVersion: 0 }) },
    );
    reset(
      '404-a-token-whose-generation-the-admin-moved-past-is-refused-and-nothing-commits',
      { token: 50 },
      { version: 4, more: resetToken(50, { sessionVersion: 3 }) },
    );
    reset(
      '405-a-generation-zero-token-for-an-admin-at-one-is-refused',
      { token: 51 },
      { version: 1, more: resetToken(51, { sessionVersion: 0 }) },
    );
    // Note: in SQL 0019 user_admins.id is PRIMARY KEY NOT NULL, so no raw
    // null-_id decoy admin can exist; NULL admin_id on the token still rejects.
    reset(
      '406-a-token-with-no-admin-is-refused-and-nothing-commits',
      { token: 52 },
      {
        more: (at) => ({
          tokens: [
            without(resetTokenRow(52, RESETTER, adminId(4), at), 'adminId'),
          ],
        }),
      },
    );
    reset(
      '407-a-token-with-no-generation-is-refused-and-nothing-commits',
      { token: 53 },
      {
        more: (at) => ({
          tokens: [
            without(
              resetTokenRow(53, RESETTER, adminId(4), at),
              'sessionVersion',
            ),
          ],
        }),
      },
    );
    reset(
      '410-an-invite-token-presented-as-a-reset-is-refused',
      { token: RAW.invite(56) },
      {
        more: (at) => ({
          tokens: [
            inviteTokenRow(56, RESETTER, at, {
              adminId: adminId(4),
              sessionVersion: 3,
            }),
          ],
        }),
      },
    );
    reset(
      '411-a-used-token-is-refused',
      { token: 57 },
      {
        more: resetToken(57, {
          usedAt: new Date(stepClock2099('411').getTime() - MINUTE),
        }),
      },
    );
    reset(
      '412-a-token-that-expires-at-this-instant-is-refused',
      { token: 58 },
      { more: resetToken(58, { expiresAt: stepClock2099('412') }) },
    );
    reset(
      '413-a-token-that-expires-a-millisecond-later-resets',
      { token: 59 },
      {
        more: resetToken(59, {
          expiresAt: new Date(stepClock2099('413').getTime() + 1),
        }),
      },
    );
    reset(
      '414-a-token-stored-with-the-email-in-another-case-is-refused',
      { token: 60 },
      { more: resetToken(60, { email: 'Reset.Admin@Example.Invalid' }) },
    );
    reset(
      '415-a-token-of-another-email-is-refused',
      { token: 61 },
      { more: resetToken(61, { email: 'twin.admin@example.invalid' }) },
    );
    reset(
      '416-a-blank-token-is-refused-before-any-session',
      { token: '   ' },
      {
        more: (at) => ({
          tokens: [
            resetTokenRow(71, RESETTER, adminId(4), at, {
              tokenHash: sha256Hex(''),
            }),
          ],
        }),
      },
    );
    reset(
      '417-a-blank-email-is-refused-before-any-session',
      { token: 62, email: '   ' },
      {
        more: (at) => ({
          tokens: [resetTokenRow(62, '', adminId(4), at)],
        }),
      },
    );
    reset(
      '418-an-account-write-store-failure-rolls-the-consumed-token-back',
      { token: 63 },
      {
        more: resetToken(63),
        hooks: [
          {
            match: /UPDATE[\s\S]*user_admins/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    reset(
      '419-an-audit-row-written-and-then-failed-rolls-every-write-back',
      { token: 64 },
      {
        more: resetToken(64),
        hooks: [
          {
            match: /INSERT INTO[\s\S]*admin_activity_events/i,
            call: 1,
            after: () => {
              throw new Error('mongo down after the write');
            },
          },
        ],
      },
    );
    reset(
      '420-a-commit-that-fails-once-runs-the-reset-again-and-commits-it-once',
      { token: 65 },
      {
        more: resetToken(65),
        hooks: [
          {
            match: /^COMMIT\b/i,
            call: 1,
            instead: async (orig) => {
              await orig('ROLLBACK');
              throw Object.assign(new Error('serialization_failure'), {
                code: '40001',
              });
            },
          },
        ],
      },
    );
    reset(
      '421-a-token-read-store-failure-rejects-and-nothing-commits',
      { token: 66 },
      {
        more: resetToken(66),
        hooks: [
          {
            match: /UPDATE[\s\S]*admin_tokens/i,
            call: 1,
            reject: new Error('mongo down'),
          },
        ],
      },
    );
    reset(
      '422-a-lockout-clear-failure-is-logged-and-the-reset-still-succeeds',
      { token: 67 },
      {
        more: resetToken(67),
        clearFails: Object.assign(new Error('lockout store down'), {
          name: 'MongoServerError',
        }),
      },
    );
    reset(
      '423-a-lockout-clear-that-rejects-with-no-error-is-logged-as-unknown',
      { token: 69 },
      { more: resetToken(69), clearFails: 'lockout unreachable' },
    );
    reset(
      '424-a-live-reset-link-stored-without-a-used-at-field-resets',
      { token: 74 },
      { more: resetTokenWithout(74, 'usedAt') },
    );
    reset(
      '426-a-generation-zero-token-for-an-admin-stored-with-a-null-generation-is-refused',
      { token: 78 },
      { world: nullGenerationWorld(resetToken(78, { sessionVersion: 0 })) },
    );

    it('two resets that present one token at once: one resets, the other is refused, the account moves on once', async () => {
      const at = stepClock2099('500');
      jest.setSystemTime(at);
      const world = resetWorld(() => resetToken(68)(at))(at);
      await seedWorld(world);
      sendPlans = [];
      clearFailure = undefined;
      standInCalls = [];
      const restoreRandom = pinRandomBytes(500);
      let settled: PromiseSettledResult<unknown>[];
      try {
        settled = await Promise.allSettled([
          service.resetPassword({
            token: RAW.reset(68),
            email: RESETTER,
            password: PASSWORDS.A,
          }),
          service.resetPassword({
            token: RAW.reset(68),
            email: RESETTER,
            password: PASSWORDS.B,
          }),
        ]);
      } finally {
        restoreRandom();
      }
      const kinds = settled
        .map((result) =>
          result.status === 'fulfilled'
            ? 'reset'
            : `refused ${(result.reason as Error).name}: ${(result.reason as Error).message}`,
        )
        .sort();
      expect(kinds).toEqual([
        'refused BadRequestException: Invalid or expired reset link',
        'reset',
      ]);
      const target = await pool.query<{
        session_version: number;
        password: string;
      }>(
        `SELECT session_version, password FROM "${SCHEMA}".user_admins WHERE id = $1`,
        [adminId(4)],
      );
      expect(Number(target.rows[0].session_version)).toBe(4);
      const winners = Object.values(PASSWORDS).filter((pw) =>
        bcrypt.compareSync(pw, target.rows[0].password),
      );
      expect(winners).toHaveLength(1);
      const twin = await pool.query<{ session_version: number }>(
        `SELECT session_version FROM "${SCHEMA}".user_admins WHERE id = $1`,
        [adminId(6)],
      );
      expect(Number(twin.rows[0].session_version)).toBe(3);
      const tokenRow = await pool.query<{ used_at: Date | null }>(
        `SELECT used_at FROM "${SCHEMA}".admin_tokens WHERE id = $1`,
        [tokenId(68)],
      );
      expect(tokenRow.rows[0].used_at).toEqual(at);
      const decoy = await pool.query<{ used_at: Date | null }>(
        `SELECT used_at FROM "${SCHEMA}".admin_tokens WHERE id = $1`,
        [tokenId(46)],
      );
      expect(decoy.rows[0].used_at).toBeNull();
      const audit = await pool.query<{ action: string }>(
        `SELECT action FROM "${SCHEMA}".admin_activity_events`,
      );
      expect(audit.rows.map((r) => r.action)).toEqual([
        'admin_user.password_reset',
      ]);
    });
  });
});
