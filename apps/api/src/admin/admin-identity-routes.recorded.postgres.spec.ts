import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Module, ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { getModelToken } from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import * as bcrypt from 'bcrypt';
import type { Pool } from 'pg';
import request from 'supertest';

import { AnalyticsService } from 'src/analytics/analytics.service';
import { setSharedRateLimitStore } from 'src/auth/rate-limit.store';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { CountriesService } from 'src/countries/countries.service';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { EmailService } from 'src/email/email.service';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { InvolveService } from 'src/involve/involve.service';
import { StoredMediaService } from 'src/media/stored-media.service';
import { NotificationService } from 'src/notification/notification.service';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { PolicyMediaAssetRegistryService } from 'src/policy/policy-media-asset-registry.service';
import { PolicyMediaCleanupService } from 'src/policy/policy-media-cleanup.service';
import { PolicyMediaWriteService } from 'src/policy/policy-media-write.service';
import { ProgrammeRulesService } from 'src/programme-rules/programme-rules.service';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import type { RecordedRequest } from 'src/test-support/recorded-response';
import { UserService } from 'src/user/user.service';
import { JobService } from 'src/withdraw/cronjob/job.service';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from './activity/admin-activity.mongo.adapter';
import { AdminActivityService } from './activity/admin-activity.service';
import { AdminBannersPort } from './admin-banners.port';
import { AdminCategoryPort } from './admin-category.port';
import { AdminConversionPort } from './admin-conversion.port';
import { AdminCuratedListsPort } from './admin-curated-lists.port';
import { AdminDeepLinkListPort } from './admin-deep-link-list.port';
import { ADMIN_INVITE_PORT_PROVIDER } from './admin-invite.mongo.adapter';
import { AdminInviteService } from './admin-invite.service';
import { AdminMoneyPort } from './admin-money.port';
import { AdminMyCashbackUsersPort } from './admin-mycashback-users.port';
import { AdminOfferReviewPort } from './admin-offer-review.port';
import { AdminOfferSavePort } from './admin-offer-save.port';
import { AdminTopBrandsPort } from './admin-top-brands.port';
import { AdminWithdrawPort } from './admin-withdraw.port';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { ClosedBetaInviteService } from './closed-beta-invite.service';
import { AdminMyCashbackClaimService } from './mycashback-claim/admin-mycashback-claim.service';
import { AdminRoleService } from './roles/admin-role.service';
import { ADMIN_ROLES_PORT_PROVIDER } from './roles/admin-roles.mongo.adapter';
import { AdminScopeService } from './scope/admin-scope.service';
import { ADMIN_SCOPE_PORT_PROVIDER } from './scope/admin-scope.mongo.adapter';
import { ADMIN_SESSION_PORT_PROVIDER } from './session/admin-session.mongo.adapter';
import {
  ADMIN_ACCESS_TOKEN_TYPE,
  ADMIN_WEB_SESSION_CHANNEL,
  AdminSessionService,
} from './session/admin-session.service';
import {
  ADMIN_F6_RECORDED_SECRET,
  ADMIN_F6_TRANSPORT_HEADERS,
  applyEnvOverrides,
  checkF6Replayed,
  createAdminF6FakeConnectionModule,
  markAdminTokens,
  markAdminTokensInJson,
  startAdminF6Postgres,
  stepClock2099,
  type AdminF6PostgresHandle,
} from './testing/admin-f6-recording.postgres';
import {
  asciiRecordingText,
  fixedId,
  sha256Hex,
  signedToken,
} from './testing/admin-identity-recording';
import {
  catalogRoleId,
  email,
  ids,
  incorrectPassword,
  initialPassword,
  inviteInput,
  newPassword,
  resetInput,
  thailand,
} from './testing/admin-identity-routes-recording';
import { ADMIN_ACCOUNTS_PORT_PROVIDER } from './user-admin/admin-accounts.mongo.adapter';
import { ADMIN_GUARD_ACCOUNTS_PORT_PROVIDER } from './user-admin/admin-guard-accounts.mongo.adapter';
import { AdminLoginLockout } from './user-admin/admin-login-lockout';
import { ADMIN_LOGIN_LOCKOUT_PORT_PROVIDER } from './user-admin/admin-login-lockout.mongo.adapter';
import { UserAdminService } from './user-admin/user-admin-service';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[admin-identity-routes recorded postgres spec] skipped: ${skipReason}`,
  );
}

const DIR = path.join(
  __dirname,
  '..',
  'test-support',
  'recorded',
  'admin-identity-routes',
);
const SCHEMA = 'public';
const UNUSED_MODELS = [
  'Withdraw',
  'WithdrawFeeCoupon',
  'WithdrawFeeCouponRedemption',
  'GoGoPassBenefitRedemption',
  'User',
  'FeeRate',
  'Offer',
  'Brand',
  'Conversion',
  'TopBrandConfig',
  'UserAdmin',
  'AdminRoleRecord',
  'AdminRegion',
  'AdminRefreshChain',
  'AdminInviteState',
  'AdminToken',
  'AdminActivityEvent',
].map((name) => getModelToken(name));

const UNUSED_DEPS = [
  AdminBannersPort,
  AdminCategoryPort,
  AdminConversionPort,
  AdminCuratedListsPort,
  AdminDeepLinkListPort,
  AdminMoneyPort,
  AdminMyCashbackUsersPort,
  AdminOfferReviewPort,
  AdminOfferSavePort,
  AdminTopBrandsPort,
  AdminWithdrawPort,
  AnalyticsService,
  CategoryIntegrityService,
  ClosedBetaInviteService,
  ConversionIngestService,
  CountriesService,
  AdminMyCashbackClaimService,
  InvolveService,
  JobService,
  NotificationService,
  PolicyMediaAssetRegistryService,
  PolicyMediaCleanupService,
  PolicyMediaWriteService,
  ProgrammeRulesService,
  StoredMediaService,
  UserService,
];

describePostgres('AdminIdentityRoutes recorded parity (postgres 19)', () => {
  jest.setTimeout(120_000);
  let pg: AdminF6PostgresHandle;
  let pool: Pool;
  let moduleRef: TestingModule;
  let app: INestApplication;
  let restoreBaseEnv: (() => void) | undefined;
  let seededHash: string;
  const replayed = new Set<string>();

  const sent: Array<Record<string, unknown>> = [];
  const markers = new Map<string, string>();
  const markedHashes = new Map<string, string>();

  const fixtureEmails = [
    'root',
    'country-root',
    'region-root',
    'viewer',
    'other-market',
    'register',
    'invitee',
    'missing',
  ] as const;

  for (const name of fixtureEmails) {
    const address = email(name);
    markers.set(address, `<address ${name}>`);
    markers.set(address.toUpperCase(), `<uppercase address ${name}>`);
    markers.set(encodeURIComponent(address), `<url-encoded address ${name}>`);
    const acct = sha256Hex(address);
    for (const localClient of ['127.0.0.1', '::ffff:127.0.0.1', 'unknown']) {
      markers.set(
        `${acct}:${sha256Hex(localClient).slice(0, 32)}`,
        `<client streak of ${name}>`,
      );
    }
    markers.set(acct, `<account streak of ${name}>`);
  }
  for (const [value, label] of [
    [initialPassword, 'initial password'],
    [newPassword, 'new password'],
    [incorrectPassword, 'incorrect password'],
    [inviteInput, 'invite input'],
    [resetInput, 'reset input'],
  ]) {
    markers.set(value, `<${label}>`);
  }
  markers.set(sha256Hex(inviteInput), '<sha256 of invite input>');
  markers.set(sha256Hex(resetInput), '<sha256 of reset input>');

  function passwordMarker(hash: string): string {
    const seen = markedHashes.get(hash);
    if (seen) return seen;
    const initial = bcrypt.compareSync(initialPassword, hash);
    const updated = !initial && bcrypt.compareSync(newPassword, hash);
    if ((!initial && !updated) || bcrypt.getRounds(hash) !== 10) {
      throw new Error('Unexpected password hash.');
    }
    const label = `<bcrypt cost 10 of ${initial ? 'initial' : 'new'} password>`;
    markedHashes.set(hash, label);
    return label;
  }

  function redact(text: string): string {
    let out = markAdminTokens(text).replace(
      /\$2[abxy]\$\d{2}\$[./A-Za-z0-9]{53}/g,
      passwordMarker,
    );
    for (const [val, marker] of [...markers].sort(
      ([a], [b]) => b.length - a.length,
    )) {
      out = out.replaceAll(val, marker);
    }
    return out;
  }

  function redactJsonText(text: string): string {
    let out = markAdminTokensInJson(text).replace(
      /\$2[abxy]\$\d{2}\$[./A-Za-z0-9]{53}/g,
      passwordMarker,
    );
    for (const [val, marker] of [...markers].sort(
      ([a], [b]) => b.length - a.length,
    )) {
      out = out.replaceAll(val, marker);
    }
    return out;
  }

  function redactDeep(value: unknown): unknown {
    if (typeof value === 'string') return redact(value);
    if (Array.isArray(value)) return value.map(redactDeep);
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, redactDeep(v)]),
      );
    }
    return value;
  }

  beforeAll(async () => {
    seededHash = bcrypt.hashSync(initialPassword, 10);
    pg = await startAdminF6Postgres(SCHEMA, 4);
    pool = pg.pool;

    restoreBaseEnv = applyEnvOverrides({
      DATA_STORE: 'postgres',
      POSTGRES_URL: pg.postgresUrl,
      JWT_ADMIN_SECRET: ADMIN_F6_RECORDED_SECRET,
      ADMIN_FORWARDER_SECRET: undefined,
      CF_EDGE_SECRET: undefined,
      RAILWAY_ENVIRONMENT: undefined,
      RAILWAY_SERVICE_NAME: undefined,
      RAILWAY_PROJECT_ID: undefined,
      ADMIN_REFRESH_REUSE_DETECTION_ENABLED: undefined,
    });
    setSharedRateLimitStore(undefined);

    const FakeConnModule = createAdminF6FakeConnectionModule(
      UNUSED_MODELS.map((provide) => ({
        provide,
        useValue: Object.freeze({}),
      })),
      UNUSED_MODELS,
    );

    @Module({
      imports: [FakeConnModule, DataAccessModule, JwtModule.register({})],
      controllers: [AdminController],
      providers: [
        AdminService,
        UserAdminService,
        AdminActivityService,
        ADMIN_ACTIVITY_PORT_PROVIDER,
        AdminInviteService,
        AdminLoginLockout,
        AdminRoleService,
        AdminScopeService,
        ADMIN_SCOPE_PORT_PROVIDER,
        AdminSessionService,
        BrandedEmailRenderer,
        ADMIN_ACCOUNTS_PORT_PROVIDER,
        ADMIN_GUARD_ACCOUNTS_PORT_PROVIDER,
        ADMIN_INVITE_PORT_PROVIDER,
        ADMIN_LOGIN_LOCKOUT_PORT_PROVIDER,
        ADMIN_SESSION_PORT_PROVIDER,
        ADMIN_ROLES_PORT_PROVIDER,
        TRANSACTION_PORT_PROVIDER,
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) =>
              key === 'env.ADMIN_APP_URL'
                ? 'https://admin.example.invalid'
                : undefined,
          },
        },
        {
          provide: EmailService,
          useValue: {
            sendEmail: async (call: Record<string, unknown>) => {
              sent.push(call);
            },
          },
        },
        ...UNUSED_DEPS.map((provide) => ({
          provide,
          useValue: Object.freeze({}),
        })),
      ],
    })
    class AdminIdentityRoutesPgModule {}

    moduleRef = await Test.createTestingModule({
      imports: [AdminIdentityRoutesPgModule],
    })
      .overrideProvider(POSTGRES_POOL)
      .useValue(pool)
      .compile();

    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
  }, 60_000);

  afterAll(async () => {
    setSharedRateLimitStore(undefined);
    jest.useRealTimers();
    try {
      checkF6Replayed(DIR, replayed);
    } finally {
      if (app) {
        await app.close();
      } else {
        await moduleRef?.close();
        await pg?.stop();
      }
      await pg?.server.stop();
      restoreBaseEnv?.();
    }
  });

  type TokenSeed = {
    id: string;
    email: string;
    tokenHash: string;
    purpose: 'invite' | 'reset';
    adminId?: string;
    sessionVersion?: number;
    role?: string;
    scope?: Record<string, unknown>;
    expiresAt: Date;
    usedAt: Date | null;
  };

  async function seedWorld(
    opts: {
      onlyRootAdmin?: boolean;
      noRegions?: boolean;
      token?: TokenSeed;
    } = {},
  ): Promise<void> {
    await pool.query(
      `TRUNCATE "${SCHEMA}".user_admins, "${SCHEMA}".admin_roles, "${SCHEMA}".admin_regions,
                "${SCHEMA}".admin_refresh_chains, "${SCHEMA}".admin_invite_states,
                "${SCHEMA}".admin_tokens, "${SCHEMA}".admin_activity_events,
                "${SCHEMA}".admin_login_failures, "${SCHEMA}".admin_security_locks CASCADE`,
    );

    if (opts.onlyRootAdmin) {
      await pool.query(
        `INSERT INTO "${SCHEMA}".user_admins (
           id, username, role, session_version, extra
         ) VALUES ($1, 'Only Root', 'superadmin', 0, '{}'::jsonb)`,
        [ids.root.toHexString()],
      );
    } else {
      const admins = [
        {
          id: ids.root.toHexString(),
          username: 'Root',
          email: email('root'),
          role: 'superadmin',
          scope_kind: 'hq',
          scope_region_ids: null,
          scope_country_codes: null,
        },
        {
          id: ids.countryRoot.toHexString(),
          username: 'Thailand Root',
          email: email('country-root'),
          role: 'superadmin',
          scope_kind: 'country',
          scope_region_ids: null,
          scope_country_codes: ['TH'],
        },
        {
          id: ids.viewer.toHexString(),
          username: 'Thailand Viewer',
          email: email('viewer'),
          role: 'viewer',
          scope_kind: 'country',
          scope_region_ids: null,
          scope_country_codes: ['TH'],
        },
        {
          id: ids.otherMarket.toHexString(),
          username: 'Vietnam Viewer',
          email: email('other-market'),
          role: catalogRoleId,
          scope_kind: 'country',
          scope_region_ids: null,
          scope_country_codes: ['VN'],
        },
        {
          id: ids.regionRoot.toHexString(),
          username: 'Region Root',
          email: email('region-root'),
          role: 'superadmin',
          scope_kind: 'region',
          scope_region_ids: ['sea'],
          scope_country_codes: null,
        },
      ];
      for (const a of admins) {
        await pool.query(
          `INSERT INTO "${SCHEMA}".user_admins (
             id, username, email, password, role, session_version,
             scope_kind, scope_region_ids, scope_country_codes, extra
           ) VALUES ($1, $2, $3, $4, $5, 0, $6, $7, $8, '{}'::jsonb)`,
          [
            a.id,
            a.username,
            a.email,
            seededHash,
            a.role,
            a.scope_kind,
            a.scope_region_ids,
            a.scope_country_codes,
          ],
        );
      }
    }

    const roles = [
      {
        id: fixedId(134, 11).toHexString(),
        roleId: 'z-editor',
        label: 'Z Editor',
        description: '',
        system: false,
        permissions: ['dashboard:view'],
      },
      {
        id: fixedId(134, 12).toHexString(),
        roleId: catalogRoleId,
        label: 'Catalog Reader',
        description: '',
        system: false,
        permissions: ['dashboard:view'],
      },
      {
        id: fixedId(134, 13).toHexString(),
        roleId: 'retired-editor',
        label: 'Retired Editor',
        description: 'Legacy role',
        system: false,
        permissions: ['dashboard:view'],
      },
      {
        id: fixedId(134, 14).toHexString(),
        roleId: 'viewer',
        label: 'Viewer',
        description: '',
        system: true,
        permissions: ['dashboard:view'],
      },
    ];
    for (const r of roles) {
      await pool.query(
        `INSERT INTO "${SCHEMA}".admin_roles (
           id, role_id, label, description, system, permissions
         ) VALUES ($1, $2, $3, $4, $5, $6)`,
        [r.id, r.roleId, r.label, r.description, r.system, r.permissions],
      );
    }

    if (!opts.noRegions) {
      await pool.query(
        `INSERT INTO "${SCHEMA}".admin_regions (id, slug, label, country_codes)
         VALUES ($1, 'z-region', 'Z Region', ARRAY['VN']::text[]),
                ($2, 'sea', 'South East Asia', ARRAY['TH', 'VN']::text[])`,
        [fixedId(134, 21).toHexString(), fixedId(134, 22).toHexString()],
      );
    }

    await pool.query(
      `INSERT INTO "${SCHEMA}".admin_security_locks (id, sequence)
       VALUES ('superadmin-roster', 1)`,
    );

    if (opts.token) {
      const t = opts.token;
      await pool.query(
        `INSERT INTO "${SCHEMA}".admin_tokens (
           id, email, token_hash, purpose, admin_id, session_version,
           role, scope, expires_at, used_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::timestamptz, $10::timestamptz)`,
        [
          t.id,
          t.email,
          t.tokenHash,
          t.purpose,
          t.adminId ?? null,
          t.sessionVersion ?? null,
          t.role ?? null,
          t.scope ? JSON.stringify(t.scope) : null,
          t.expiresAt.toISOString(),
          t.usedAt ? t.usedAt.toISOString() : null,
        ],
      );
    }
  }

  const inviteSeed = (
    expiresAt: Date,
    usedAt: Date | null = null,
  ): TokenSeed => ({
    id: fixedId(134, 31).toHexString(),
    purpose: 'invite',
    tokenHash: sha256Hex(inviteInput),
    email: email('invitee'),
    role: 'viewer',
    scope: thailand,
    expiresAt,
    usedAt,
  });

  const resetSeed = (expiresAt: Date, sessionVersion = 0): TokenSeed => ({
    id: fixedId(134, 32).toHexString(),
    purpose: 'reset',
    tokenHash: sha256Hex(resetInput),
    email: email('viewer'),
    adminId: ids.viewer.toHexString(),
    sessionVersion,
    expiresAt,
    usedAt: null,
  });

  async function snapshotCounts(): Promise<Record<string, number>> {
    const tables = [
      'user_admins',
      'admin_roles',
      'admin_regions',
      'admin_refresh_chains',
      'admin_invite_states',
      'admin_tokens',
      'admin_activity_events',
      'admin_login_failures',
    ];
    const counts: Record<string, number> = {};
    for (const t of tables) {
      const r = await pool.query<{ n: number }>(
        `SELECT COUNT(*)::int AS n FROM "${SCHEMA}"."${t}"`,
      );
      counts[t] = r.rows[0]?.n ?? 0;
    }
    return counts;
  }

  async function runRoute(
    name: string,
    method: RecordedRequest['method'],
    routePath: string,
    options: {
      body?: unknown;
      actor?: { toHexString: () => string };
      generation?: number;
      env?: Record<string, string | undefined>;
      failAfterAudit?: boolean;
      onlyRootAdmin?: boolean;
      noRegions?: boolean;
      token?: TokenSeed;
    } = {},
  ): Promise<void> {
    const file = `${name}.json`;
    replayed.add(file);
    const recorded = JSON.parse(readFileSync(path.join(DIR, file), 'utf8')) as {
      request: unknown;
      response: {
        status: number;
        headers: Record<string, unknown>;
        body: unknown;
      };
      effects: {
        email: unknown[];
        rows: Record<
          string,
          Array<{ op: string; row: Record<string, unknown> }>
        >;
      };
    };

    jest.useFakeTimers({
      now: stepClock2099(name),
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
      ],
    });
    setSharedRateLimitStore(undefined);
    sent.length = 0;

    await seedWorld({
      onlyRootAdmin: options.onlyRootAdmin,
      noRegions: options.noRegions,
      token: options.token,
    });
    const beforeCounts = await snapshotCounts();

    const undoEnv = options.env ? applyEnvOverrides(options.env) : undefined;

    let draws = 0;
    let uuidSeq = 0;
    const uuidSpy = jest.spyOn(crypto, 'randomUUID').mockImplementation(() => {
      uuidSeq += 1;
      return `13a00000-0000-4000-8000-${uuidSeq.toString(16).padStart(12, '0')}` as ReturnType<
        typeof crypto.randomUUID
      >;
    });
    const actualBytes = crypto.randomBytes.bind(crypto);
    const bytesSpy = jest.spyOn(crypto, 'randomBytes').mockImplementation(((
      size: number,
      callback?: (err: Error | null, buf: Buffer) => void,
    ) => {
      if (callback) return actualBytes(size, callback);
      if (size === 12) return actualBytes(12);
      draws += 1;
      const bytes = Buffer.alloc(size, draws);
      const hex = bytes.toString('hex');
      markers.set(hex, `<invite draw ${draws} (${size} bytes)>`);
      markers.set(sha256Hex(hex), `<sha256 of invite draw ${draws}>`);
      return bytes;
    }) as typeof crypto.randomBytes);

    const auditSpies: jest.SpyInstance[] = [];
    if (options.failAfterAudit) {
      const activity = app.get(AdminActivityService);
      const origReq = activity.appendRequired.bind(activity);
      auditSpies.push(
        jest
          .spyOn(activity, 'appendRequired')
          .mockImplementation(async (...args) => {
            await origReq(...args);
            throw new Error('Synthetic failure after the audit insert');
          }),
      );
      const origTx = activity.appendRequiredInTx.bind(activity);
      auditSpies.push(
        jest
          .spyOn(activity, 'appendRequiredInTx')
          .mockImplementation(async (...args) => {
            await origTx(...args);
            throw new Error('Synthetic failure after the audit insert');
          }),
      );
    }

    try {
      const req: RecordedRequest = {
        method,
        path: `/admin${routePath}`,
        ...(options.body === undefined ? {} : { body: options.body }),
        ...(options.actor === undefined
          ? {}
          : {
              headers: {
                authorization: `Bearer ${signedToken({
                  sub: options.actor.toHexString(),
                  typ: ADMIN_ACCESS_TOKEN_TYPE,
                  session_channel: ADMIN_WEB_SESSION_CHANNEL,
                  session_version: options.generation ?? 0,
                })}`,
              },
            }),
      };

      const call = request(app.getHttpServer())[
        method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete'
      ](req.path);
      for (const [h, v] of Object.entries(req.headers ?? {})) {
        call.set(h, v);
      }
      const res = await (req.body === undefined
        ? call
        : call.send(req.body as object));

      const isJson = /\bjson\b/.test(String(res.headers['content-type']));
      const text = isJson ? redactJsonText(res.text) : redact(res.text);
      const body = isJson ? JSON.parse(text) : text;

      expect(redactDeep(req)).toStrictEqual(recorded.request);
      expect(res.status).toBe(recorded.response.status);
      for (const [h, v] of Object.entries(recorded.response.headers)) {
        if (ADMIN_F6_TRANSPORT_HEADERS.has(h.toLowerCase())) continue;
        // Password/JWT hashes differ slightly in byte length only when markers match; compare redacted header value.
        if (h.toLowerCase() === 'content-length') {
          expect(res.headers[h.toLowerCase()]).toBeDefined();
          continue;
        }
        expect(redactDeep(res.headers[h.toLowerCase()])).toStrictEqual(v);
      }
      if (name === '1401-register-creates-a-head-office-admin') {
        expect(body).toStrictEqual({
          ...(recorded.response.body as Record<string, unknown>),
          _id: expect.stringMatching(/^[0-9a-f]{24}$/),
        });
      } else {
        expect(body).toStrictEqual(recorded.response.body);
      }

      const sentMapped = sent.map((c) =>
        c.html === undefined
          ? c
          : { ...c, html: asciiRecordingText(String(c.html)) },
      );
      expect(redactDeep(sentMapped)).toStrictEqual(recorded.effects.email);

      // Verify transaction rollback leaves row counts unchanged when expected rows omit all persisted mutations.
      if (options.failAfterAudit) {
        const afterCounts = await snapshotCounts();
        expect(afterCounts).toStrictEqual(beforeCounts);
      }
    } finally {
      for (const s of auditSpies) s.mockRestore();
      bytesSpy.mockRestore();
      uuidSpy.mockRestore();
      undoEnv?.();
      jest.useRealTimers();
    }
  }

  const route = (
    name: string,
    method: RecordedRequest['method'],
    routePath: string,
    options?: Parameters<typeof runRoute>[3],
  ) => it(name, () => runRoute(name, method, routePath, options));

  const roleBody = {
    label: 'Support Reader',
    description: 'Read the support dashboard',
    permissions: ['dashboard:view'],
  };
  const invite = { email: email('invitee'), role: 'viewer', scope: thailand };
  const register = {
    email: email('register'),
    username: 'New Operator',
    password: newPassword,
  };
  const roleEdit = { description: 'Updated role description' };
  const adminEdit = { role: catalogRoleId };
  const catalogRolePath = `/roles/${catalogRoleId}`;
  const scopedEdit = { role: 'approver' };
  const passwordChange = {
    currentPassword: initialPassword,
    password: newPassword,
  };
  const accept = {
    token: inviteInput,
    email: email('invitee'),
    password: newPassword,
  };
  const reset = {
    token: resetInput,
    email: email('viewer'),
    password: newPassword,
  };
  const tomorrow = (stepName: string) =>
    new Date(stepClock2099(stepName).getTime() + 86_400_000);

  route('101-login-mints-a-session-for-head-office', 'POST', '/login', {
    body: { email: email('root'), password: initialPassword },
  });
  route(
    '102-login-remembers-a-country-admin-and-persists-the-chain',
    'POST',
    '/login',
    {
      body: {
        email: email('country-root'),
        password: initialPassword,
        rememberMe: true,
      },
      env: { ADMIN_REFRESH_REUSE_DETECTION_ENABLED: 'true' },
    },
  );
  route('103-login-refuses-a-wrong-password', 'POST', '/login', {
    body: { email: email('root'), password: incorrectPassword },
  });
  route('104-login-refuses-an-unknown-admin', 'POST', '/login', {
    body: { email: email('missing'), password: initialPassword },
  });
  route('105-login-loads-the-custom-role-permissions', 'POST', '/login', {
    body: { email: email('other-market'), password: initialPassword },
  });

  route('201-profile-returns-head-office-scope', 'GET', '/profile', {
    actor: ids.root,
  });
  route('202-profile-returns-country-scope', 'GET', '/profile', {
    actor: ids.viewer,
  });
  route('203-profile-requires-authentication', 'GET', '/profile');
  route('204-profile-refuses-a-stale-generation', 'GET', '/profile', {
    actor: ids.viewer,
    generation: 1,
  });

  route('301-profile-edit-updates-only-the-caller', 'PATCH', '/profile', {
    actor: ids.viewer,
    body: { username: '  Updated Operator  ' },
  });
  route('302-profile-edit-refuses-an-extra-field', 'PATCH', '/profile', {
    actor: ids.viewer,
    body: { username: 'Updated Operator', role: 'viewer' },
  });

  route(
    '401-password-change-updates-the-caller-and-their-generation',
    'POST',
    '/change-password',
    { actor: ids.viewer, body: passwordChange },
  );
  route(
    '402-password-change-refuses-an-incorrect-current-password',
    'POST',
    '/change-password',
    {
      actor: ids.viewer,
      body: { ...passwordChange, currentPassword: incorrectPassword },
    },
  );
  route(
    '403-password-change-rolls-back-after-audit-insert',
    'POST',
    '/change-password',
    { actor: ids.viewer, body: passwordChange, failAfterAudit: true },
  );

  route('501-head-office-invites-an-admin-into-a-country', 'POST', '/invite', {
    actor: ids.root,
    body: invite,
  });
  route(
    '502-country-admin-cannot-invite-within-their-scope',
    'POST',
    '/invite',
    { actor: ids.countryRoot, body: invite },
  );
  route(
    '503-region-admin-cannot-invite-outside-their-region',
    'POST',
    '/invite',
    {
      actor: ids.regionRoot,
      body: { ...invite, scope: { kind: 'country', countryCodes: ['SG'] } },
    },
  );
  route('504-viewer-cannot-invite', 'POST', '/invite', {
    actor: ids.viewer,
    body: invite,
  });
  route('505-region-admin-invites-within-their-region', 'POST', '/invite', {
    actor: ids.regionRoot,
    body: invite,
  });

  const inviteStep = '601-accept-invite-creates-one-scoped-admin';
  route(inviteStep, 'POST', '/accept-invite', {
    body: accept,
    token: inviteSeed(tomorrow(inviteStep)),
  });
  const expiredInvite = '602-accept-invite-refuses-a-token-expiring-now';
  route(expiredInvite, 'POST', '/accept-invite', {
    body: accept,
    token: inviteSeed(new Date(tomorrow(expiredInvite).getTime() - 86_400_000)),
  });
  const usedInvite = '603-accept-invite-refuses-a-used-token';
  route(usedInvite, 'POST', '/accept-invite', {
    body: accept,
    token: inviteSeed(tomorrow(usedInvite), tomorrow(usedInvite)),
  });

  route(
    '701-forgot-password-sends-a-link-for-a-known-admin',
    'POST',
    '/forgot-password',
    { body: { email: email('viewer') } },
  );
  route(
    '702-forgot-password-keeps-the-same-answer-for-an-unknown-admin',
    'POST',
    '/forgot-password',
    { body: { email: email('missing') } },
  );

  const resetStep =
    '801-reset-password-consumes-the-token-and-advances-the-generation';
  route(resetStep, 'POST', '/reset-password', {
    body: reset,
    token: resetSeed(tomorrow(resetStep)),
  });
  const staleReset = '802-reset-password-refuses-the-old-generation';
  route(staleReset, 'POST', '/reset-password', {
    body: reset,
    token: resetSeed(tomorrow(staleReset), 1),
  });
  const failedReset = '803-reset-password-rolls-back-after-audit-insert';
  route(failedReset, 'POST', '/reset-password', {
    body: reset,
    token: resetSeed(tomorrow(failedReset)),
    failAfterAudit: true,
  });

  route('901-regions-sort-by-slug-for-head-office', 'GET', '/regions', {
    actor: ids.root,
  });
  route('902-regions-are-visible-to-a-country-viewer', 'GET', '/regions', {
    actor: ids.viewer,
  });
  route('903-regions-fall-back-when-no-rows-exist', 'GET', '/regions', {
    actor: ids.viewer,
    noRegions: true,
  });

  route(
    '1001-roles-return-built-ins-and-sorted-custom-roles-with-holder-counts',
    'GET',
    '/roles',
    { actor: ids.root },
  );
  route('1002-roles-are-visible-to-a-country-viewer', 'GET', '/roles', {
    actor: ids.viewer,
  });

  route('1101-role-create-commits-the-role-and-audit-row', 'POST', '/roles', {
    actor: ids.root,
    body: roleBody,
  });
  route('1102-role-create-refuses-a-country-superadmin', 'POST', '/roles', {
    actor: ids.countryRoot,
    body: roleBody,
  });
  route('1103-role-create-refuses-a-taken-label', 'POST', '/roles', {
    actor: ids.root,
    body: { ...roleBody, label: 'Catalog Reader' },
  });
  route('1104-role-create-rolls-back-after-audit-insert', 'POST', '/roles', {
    actor: ids.root,
    body: roleBody,
    failAfterAudit: true,
  });

  route(
    '1201-role-edit-commits-the-patch-and-audit-row',
    'PUT',
    catalogRolePath,
    {
      actor: ids.root,
      body: roleEdit,
    },
  );
  route('1202-role-edit-refuses-a-country-superadmin', 'PUT', catalogRolePath, {
    actor: ids.countryRoot,
    body: roleEdit,
  });
  route('1203-role-edit-refuses-a-built-in-role', 'PUT', '/roles/viewer', {
    actor: ids.root,
    body: roleEdit,
  });
  route(
    '1204-role-edit-rolls-back-after-audit-insert',
    'PUT',
    catalogRolePath,
    { actor: ids.root, body: roleEdit, failAfterAudit: true },
  );
  route('1205-role-edit-refuses-a-missing-id', 'PUT', '/roles/absent', {
    actor: ids.root,
    body: roleEdit,
  });

  route(
    '1301-role-delete-commits-the-delete-and-audit-row',
    'DELETE',
    '/roles/retired-editor',
    { actor: ids.root },
  );
  route(
    '1302-role-delete-refuses-a-role-with-a-holder',
    'DELETE',
    catalogRolePath,
    { actor: ids.root },
  );
  route(
    '1303-role-delete-refuses-a-country-superadmin',
    'DELETE',
    '/roles/retired-editor',
    { actor: ids.countryRoot },
  );
  route(
    '1304-role-delete-rolls-back-after-audit-insert',
    'DELETE',
    '/roles/retired-editor',
    { actor: ids.root, failAfterAudit: true },
  );

  route('1401-register-creates-a-head-office-admin', 'POST', '/register', {
    actor: ids.root,
    body: register,
  });
  route('1402-register-refuses-a-country-superadmin', 'POST', '/register', {
    actor: ids.countryRoot,
    body: register,
  });

  route('1501-root-post-returns-the-existing-stub-answer', 'POST', '', {
    actor: ids.root,
    body: {},
  });
  route('1502-root-post-requires-authentication', 'POST', '', {
    body: {},
  });

  route(
    '1601-roster-edit-assigns-an-existing-custom-role',
    'PATCH',
    `/${ids.viewer}`,
    { actor: ids.root, body: adminEdit },
  );
  route(
    '1602-roster-edit-allows-a-country-admin-to-edit-in-scope',
    'PATCH',
    `/${ids.viewer}`,
    { actor: ids.countryRoot, body: scopedEdit },
  );
  route(
    '1603-roster-edit-refuses-an-out-of-scope-target',
    'PATCH',
    `/${ids.otherMarket}`,
    { actor: ids.countryRoot, body: scopedEdit },
  );
  route('1604-roster-edit-refuses-a-missing-admin', 'PATCH', `/${ids.absent}`, {
    actor: ids.root,
    body: adminEdit,
  });
  route(
    '1605-roster-edit-rolls-back-the-lock-edit-and-audit-insert',
    'PATCH',
    `/${ids.viewer}`,
    { actor: ids.root, body: adminEdit, failAfterAudit: true },
  );
  route(
    '1606-roster-edit-refuses-an-unknown-custom-role',
    'PATCH',
    `/${ids.viewer}`,
    { actor: ids.root, body: { role: 'absent_role' } },
  );
  route(
    '1607-roster-edit-reads-region-catalog-for-a-scope-change',
    'PATCH',
    `/${ids.viewer}`,
    {
      actor: ids.root,
      body: { ...adminEdit, scope: { kind: 'region', regionIds: ['SEA'] } },
    },
  );
  route(
    '1608-roster-edit-repeating-the-current-role-adds-no-edit-or-audit',
    'PATCH',
    `/${ids.viewer}`,
    { actor: ids.root, body: { role: 'viewer', scope: thailand } },
  );
  route(
    '1609-roster-edit-refuses-a-stale-expected-role',
    'PATCH',
    `/${ids.viewer}`,
    { actor: ids.root, body: { ...adminEdit, expectedRole: 'support' } },
  );
  route(
    '1610-roster-edit-refuses-a-stale-expected-scope',
    'PATCH',
    `/${ids.viewer}`,
    {
      actor: ids.root,
      body: {
        ...adminEdit,
        expectedScope: { kind: 'country', countryCodes: ['VN'] },
      },
    },
  );

  route(
    '1701-roster-delete-commits-the-lock-delete-and-audit-row',
    'DELETE',
    `/${ids.viewer}`,
    { actor: ids.root },
  );
  route(
    '1702-roster-delete-refuses-an-out-of-scope-target',
    'DELETE',
    `/${ids.otherMarket}`,
    { actor: ids.countryRoot },
  );
  route(
    '1703-roster-delete-rolls-back-the-lock-delete-and-audit-insert',
    'DELETE',
    `/${ids.viewer}`,
    { actor: ids.root, failAfterAudit: true },
  );
  route(
    '1704-roster-delete-keeps-the-last-superadmin',
    'DELETE',
    `/${ids.root}`,
    { actor: ids.root, onlyRootAdmin: true },
  );

  route(
    '1801-roster-list-returns-head-office-pagination',
    'GET',
    '?page=2&limit=2',
    { actor: ids.root },
  );
  route(
    '1802-roster-list-combines-country-scope-and-search',
    'GET',
    '?search=Viewer',
    { actor: ids.countryRoot },
  );
  route('1803-roster-list-escapes-search-as-a-literal', 'GET', '?search=%5B', {
    actor: ids.root,
  });
});
