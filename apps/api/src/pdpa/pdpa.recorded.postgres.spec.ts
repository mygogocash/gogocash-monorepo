import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  Global,
  Logger,
  Module,
  ValidationPipe,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import request from 'supertest';

import { AnalyticsService } from 'src/analytics/analytics.service';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';
import { OptionalFirebaseAuthGuard } from 'src/auth/optional-firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { EmailService } from 'src/email/email.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { R2ObjectStorageService } from 'src/media/r2-object-storage.service';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import { PdpaExportService } from './pdpa-export.service';
import { PdpaGatherService } from './pdpa-gather.service';
import { PdpaModule } from './pdpa.module';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[pdpa recorded postgres spec] skipped: ${skipReason}`);
}

const g = globalThis as unknown as {
  __pdpaHttpPgIdCounter?: number;
  __pdpaHttpPgUuidCounter?: number;
};

jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomUUID: () => {
      const next = (g.__pdpaHttpPgUuidCounter ?? 0) + 1;
      g.__pdpaHttpPgUuidCounter = next;
      return `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`;
    },
    randomBytes: (size: number) => {
      if (size === 12) {
        const next = (g.__pdpaHttpPgIdCounter ?? 0) + 1;
        g.__pdpaHttpPgIdCounter = next;
        const hex = `6af93c500903090903${next.toString(16).padStart(6, '0')}`;
        return Buffer.from(hex, 'hex');
      }
      return actual.randomBytes(size);
    },
  };
});

jest.mock('crypto', () => {
  const actual = jest.requireActual<typeof import('crypto')>('crypto');
  return {
    ...actual,
    randomUUID: () => {
      const next = (g.__pdpaHttpPgUuidCounter ?? 0) + 1;
      g.__pdpaHttpPgUuidCounter = next;
      return `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`;
    },
    randomBytes: (size: number) => {
      if (size === 12) {
        const next = (g.__pdpaHttpPgIdCounter ?? 0) + 1;
        g.__pdpaHttpPgIdCounter = next;
        const hex = `6af93c500903090903${next.toString(16).padStart(6, '0')}`;
        return Buffer.from(hex, 'hex');
      }
      return actual.randomBytes(size);
    },
  };
});

const RECORDINGS_DIR = path.join(__dirname, '../test-support/recorded/pdpa');
const SCHEMA = 'public';
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const USER_ID = '665f1c2e9b3a7d0012345678';
const NO_EMAIL_USER_ID = '665f1c2e9b3a7d0012345679';
const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);

const analyticsCalls: unknown[][] = [];

const analyticsStandIn = {
  capture: jest.fn(async (...args: unknown[]) => {
    analyticsCalls.push(args);
  }),
};

@Global()
@Module({
  providers: [
    {
      provide: getConnectionToken(),
      useValue: { models: {}, model: () => ({}) },
    },
    {
      provide: AnalyticsService,
      useValue: analyticsStandIn,
    },
  ],
  exports: [getConnectionToken(), AnalyticsService],
})
class FakeConnectionModule {}

type RowSnapshot = Map<string, string>;

async function snapshotConsents(pool: Pool): Promise<RowSnapshot> {
  const res = await pool.query<{
    id: string;
    consent_id: string;
    user_id: string | null;
    method: string;
    purposes: unknown;
    locale: string | null;
    policy_version: number | null;
    created_at: Date | null;
    updated_at: Date | null;
  }>(
    `SELECT id, consent_id, user_id, method, purposes, locale, policy_version,
            created_at, updated_at
     FROM "${SCHEMA}".pdpa_consents
     ORDER BY ctid ASC`,
  );
  const out = new Map<string, string>();
  for (const r of res.rows) {
    out.set(
      r.id,
      JSON.stringify({
        consentId: r.consent_id,
        ...(r.user_id !== null ? { userId: { $oid: r.user_id } } : {}),
        method: r.method,
        purposes: r.purposes,
        ...(r.locale !== null ? { locale: r.locale } : {}),
        ...(r.policy_version !== null
          ? { policyVersion: r.policy_version }
          : {}),
        ...(r.created_at
          ? { createdAt: { $date: r.created_at.toISOString() } }
          : {}),
        ...(r.updated_at
          ? { updatedAt: { $date: r.updated_at.toISOString() } }
          : {}),
      }),
    );
  }
  return out;
}

async function snapshotRequests(pool: Pool): Promise<RowSnapshot> {
  const res = await pool.query<{
    id: string;
    user_id: string;
    requested_at: Date;
    delivery: string | null;
    status: string;
    size_bytes: string | null;
    may_have_been_delivered: boolean | null;
    created_at: Date | null;
    updated_at: Date | null;
  }>(
    `SELECT id, user_id, requested_at, delivery, status, size_bytes,
            may_have_been_delivered, created_at, updated_at
     FROM "${SCHEMA}".data_export_requests
     ORDER BY ctid ASC`,
  );
  const out = new Map<string, string>();
  for (const r of res.rows) {
    out.set(
      r.id,
      JSON.stringify({
        userId: { $oid: r.user_id },
        requestedAt: { $date: r.requested_at.toISOString() },
        ...(r.delivery !== null ? { delivery: r.delivery } : {}),
        status: r.status,
        ...(r.size_bytes !== null ? { sizeBytes: Number(r.size_bytes) } : {}),
        ...(r.may_have_been_delivered !== null
          ? { mayHaveBeenDelivered: r.may_have_been_delivered }
          : {}),
        ...(r.created_at
          ? { createdAt: { $date: r.created_at.toISOString() } }
          : {}),
        ...(r.updated_at
          ? { updatedAt: { $date: r.updated_at.toISOString() } }
          : {}),
      }),
    );
  }
  return out;
}

async function snapshotClaims(pool: Pool): Promise<RowSnapshot> {
  const res = await pool.query<{
    id: string;
    claimed_at: Date;
    token: string;
  }>(
    `SELECT id, claimed_at, token
     FROM "${SCHEMA}".data_export_claims
     ORDER BY ctid ASC`,
  );
  const out = new Map<string, string>();
  for (const r of res.rows) {
    out.set(
      r.id,
      JSON.stringify({
        _id: { $oid: r.id },
        claimedAt: { $date: r.claimed_at.toISOString() },
        token: r.token,
      }),
    );
  }
  return out;
}

function diffTableOps(
  before: RowSnapshot,
  after: RowSnapshot,
): Array<{
  op: 'inserted' | 'updated' | 'deleted';
  row: Record<string, unknown>;
}> {
  const ops: Array<{
    op: 'inserted' | 'updated' | 'deleted';
    row: Record<string, unknown>;
  }> = [];
  for (const [id, json] of after.entries()) {
    const prev = before.get(id);
    if (prev === undefined) {
      ops.push({
        op: 'inserted',
        row: JSON.parse(json) as Record<string, unknown>,
      });
    } else if (prev !== json) {
      ops.push({
        op: 'updated',
        row: JSON.parse(json) as Record<string, unknown>,
      });
    }
  }
  for (const [id, json] of before.entries()) {
    if (!after.has(id)) {
      ops.push({
        op: 'deleted',
        row: JSON.parse(json) as Record<string, unknown>,
      });
    }
  }
  return ops;
}

function encode(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

describePostgres('PDPA recorded parity (postgres 19)', () => {
  let server: TestPostgres;
  let pool: Pool;
  let moduleRef: TestingModule;
  let app: INestApplication;
  const replayed = new Set<string>();
  const savedEnv = new Map<string, string | undefined>();

  const emailCalls: unknown[][] = [];
  const storageCalls: unknown[][] = [];

  beforeAll(async () => {
    g.__pdpaHttpPgIdCounter = 0;
    g.__pdpaHttpPgUuidCounter = 0;

    server = await startTestPostgres();
    pool = server.newPool(4);
    await applyAllMigrations(pool, SCHEMA);

    const rawUrl =
      (pool as unknown as { options?: { connectionString?: string } }).options
        ?.connectionString ?? 'postgresql://localhost:5432/postgres';
    const parsed = new URL(rawUrl);
    parsed.search = '?sslmode=require';

    for (const [k, v] of [
      ['DATA_STORE', 'postgres'],
      ['POSTGRES_URL', parsed.toString()],
    ] as const) {
      savedEnv.set(k, process.env[k]);
      process.env[k] = v;
    }

    const allowGuard: CanActivate = {
      canActivate(context: ExecutionContext): boolean {
        const req = context.switchToHttp().getRequest<{
          headers: Record<string, string | string[] | undefined>;
          user?: unknown;
        }>();
        const sub = req.headers['x-recorded-sub'];
        if (typeof sub === 'string' && sub.length > 0) {
          req.user = { sub };
        }
        return true;
      },
    };

    const gatherStandIn = {
      gatherForUser: jest.fn(async (id: string) => ({
        profile: id === USER_ID ? { email: 'seeker@example.com' } : {},
      })),
    };
    const emailStandIn = {
      sendEmail: jest.fn(async (payload: Record<string, unknown>) => {
        const attachments = Array.isArray(payload.attachments)
          ? (payload.attachments as Array<{
              filename: string;
              contentType: string;
              content: Buffer;
            }>)
          : [];
        const first = attachments[0];
        emailCalls.push([
          {
            to: payload.to,
            subject: payload.subject,
            text: payload.text,
            tags: payload.tags,
            attachment: first
              ? {
                  filename: first.filename,
                  contentType: first.contentType,
                  bytes: first.content.length,
                }
              : null,
          },
        ]);
      }),
    };
    const r2StandIn = {
      uploadBuffer: jest.fn(
        async (objectKey: string, buf: Buffer, contentType: string) => {
          storageCalls.push([
            { op: 'upload', objectKey, bytes: buf.length, contentType },
          ]);
        },
      ),
      getSignedDownloadUrl: jest.fn(async (objectKey: string, ttl: number) => {
        storageCalls.push([{ op: 'sign', objectKey, ttl }]);
        return 'https://signed.example/export.zip?sig=recorded';
      }),
    };
    const brandedStandIn = {
      renderPdpaExport: jest.fn(async () => '<html>rendered</html>'),
    };

    moduleRef = await Test.createTestingModule({
      imports: [
        FakeConnectionModule,
        AdminGuardAccountsModule,
        MemberGuardAccountsModule,
        PdpaModule,
      ],
    })
      .overrideProvider(POSTGRES_POOL)
      .useValue(pool)
      .overrideProvider(PdpaGatherService)
      .useValue(gatherStandIn)
      .overrideProvider(EmailService)
      .useValue(emailStandIn)
      .overrideProvider(R2ObjectStorageService)
      .useValue(r2StandIn)
      .overrideProvider(BrandedEmailRenderer)
      .useValue(brandedStandIn)
      .overrideGuard(OptionalFirebaseAuthGuard)
      .useValue(allowGuard)
      .overrideGuard(FirebaseAuthGuard)
      .useValue(allowGuard)
      .overrideGuard(TermsAcceptanceGuard)
      .useValue(allowGuard)
      .overrideGuard(RateLimitGuard)
      .useValue(allowGuard)
      .compile();

    const exportSvc = moduleRef.get(PdpaExportService);
    jest
      .spyOn(
        exportSvc as unknown as {
          buildZipArchive: () => Promise<Buffer>;
        },
        'buildZipArchive',
      )
      .mockResolvedValue(Buffer.alloc(64));

    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();

    jest.useFakeTimers({
      now: RECORDED_AT,
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
      ],
    });
  }, 60_000);

  afterAll(async () => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    try {
      const missing = existsSync(RECORDINGS_DIR)
        ? readdirSync(RECORDINGS_DIR)
            .filter((file) => file.endsWith('.json') && !replayed.has(file))
            .sort()
        : [];
      checkEveryStepReplayed(missing, RECORDINGS_DIR, jestRunFilter());
    } finally {
      if (app) {
        await app.close();
      } else {
        await moduleRef?.close();
        await pool?.end();
      }
      await server?.stop();
      for (const [key, value] of savedEnv.entries()) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  async function replay(name: string, req: RecordedRequest): Promise<void> {
    const fileName = `${name}.json`;
    replayed.add(fileName);

    analyticsCalls.length = 0;
    emailCalls.length = 0;
    storageCalls.length = 0;
    const warnings: string[][] = [];
    const warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation((...args: unknown[]) => {
        warnings.push(args.map((a) => String(a)));
      });

    const beforeConsents = await snapshotConsents(pool);
    const beforeRequests = await snapshotRequests(pool);
    const beforeClaims = await snapshotClaims(pool);

    let res: request.Response;
    try {
      const method = req.method.toLowerCase() as
        'get' | 'post' | 'put' | 'patch' | 'delete';
      const call = request(app.getHttpServer())[method](req.path);
      for (const [header, value] of Object.entries(req.headers ?? {})) {
        call.set(header, value);
      }
      res = await (req.body === undefined
        ? call
        : call.send(req.body as object));
    } finally {
      warnSpy.mockRestore();
    }

    const afterConsents = await snapshotConsents(pool);
    const afterRequests = await snapshotRequests(pool);
    const afterClaims = await snapshotClaims(pool);

    const json = /\bjson\b/.test(String(res.headers['content-type']));
    const liveResponse = {
      status: res.status,
      headers: Object.fromEntries(
        Object.keys(res.headers)
          .filter((header) => !TRANSPORT_HEADERS.has(header))
          .sort()
          .map((header) => [header, res.headers[header]]),
      ),
      body: json ? JSON.parse(res.text) : res.text,
    };

    const recorded = JSON.parse(
      readFileSync(path.join(RECORDINGS_DIR, fileName), 'utf8'),
    ) as {
      request: RecordedRequest;
      response: {
        status: number;
        headers: Record<string, unknown>;
        body: unknown;
      };
      effects: {
        warnings: string[][];
        consent: unknown[];
        requests: unknown[];
        claims: unknown[];
        email: unknown[];
        storage: unknown[];
        analytics: unknown[];
      };
    };

    expect(req).toStrictEqual(recorded.request);
    expect(liveResponse).toStrictEqual(recorded.response);
    expect(res.text).toBe(
      json ? JSON.stringify(recorded.response.body) : recorded.response.body,
    );

    expect(warnings).toStrictEqual(recorded.effects.warnings);
    expect(diffTableOps(beforeConsents, afterConsents)).toStrictEqual(
      recorded.effects.consent,
    );
    expect(diffTableOps(beforeRequests, afterRequests)).toStrictEqual(
      recorded.effects.requests,
    );
    expect(diffTableOps(beforeClaims, afterClaims)).toStrictEqual(
      recorded.effects.claims,
    );
    expect(encode(emailCalls)).toStrictEqual(recorded.effects.email);
    expect(encode(storageCalls)).toStrictEqual(recorded.effects.storage);
    expect(encode(analyticsCalls)).toStrictEqual(recorded.effects.analytics);
  }

  const CONSENT_BODY = {
    consentId: 'install-recorded',
    method: 'banner accept (web)',
    purposes: [
      {
        purposeCode: 'product_analytics',
        granted: true,
        consentText: 'Allow analytics',
      },
      {
        purposeCode: 'essential',
        granted: true,
        consentText: 'Essential',
      },
    ],
    locale: 'en',
    policyVersion: 1,
  };

  it('01 POST /pdpa/consent anonymous', async () => {
    await replay('01-consent-anonymous', {
      method: 'POST',
      path: '/pdpa/consent',
      body: CONSENT_BODY,
    });
  });

  it('02 POST /pdpa/consent invalid body', async () => {
    await replay('02-consent-invalid-body', {
      method: 'POST',
      path: '/pdpa/consent',
      body: { consentId: 'only-an-id' },
    });
  });

  it('03 POST /pdpa/consent ACCOUNT_LINK method refused', async () => {
    await replay('03-consent-account-link-method-refused', {
      method: 'POST',
      path: '/pdpa/consent',
      headers: { 'x-recorded-sub': USER_ID },
      body: { ...CONSENT_BODY, method: 'ACCOUNT_LINK' },
    });
  });

  it('04 POST /pdpa/consent authenticated', async () => {
    await replay('04-consent-authenticated', {
      method: 'POST',
      path: '/pdpa/consent',
      headers: { 'x-recorded-sub': USER_ID },
      body: { ...CONSENT_BODY, consentId: 'install-recorded-auth' },
    });
  });

  it('05 POST /pdpa/consent/account-link no header', async () => {
    await replay('05-account-link-no-header', {
      method: 'POST',
      path: '/pdpa/consent/account-link',
      headers: { 'x-recorded-sub': USER_ID },
    });
  });

  it('06 POST /pdpa/consent/account-link with header', async () => {
    await replay('06-account-link-with-header', {
      method: 'POST',
      path: '/pdpa/consent/account-link',
      headers: {
        'x-recorded-sub': USER_ID,
        'x-pdpa-consent-id': 'install-recorded-link',
      },
    });
  });

  it('07 POST /pdpa/consent/account-link no session', async () => {
    await replay('07-account-link-no-session', {
      method: 'POST',
      path: '/pdpa/consent/account-link',
    });
  });

  it('08 POST /pdpa/data-export no email', async () => {
    await replay('08-export-no-email', {
      method: 'POST',
      path: '/pdpa/data-export',
      headers: { 'x-recorded-sub': NO_EMAIL_USER_ID },
      body: { locale: 'en' },
    });
  });

  it('09 POST /pdpa/data-export sent', async () => {
    await replay('09-export-sent', {
      method: 'POST',
      path: '/pdpa/data-export',
      headers: { 'x-recorded-sub': USER_ID },
      body: { locale: 'en' },
    });
  });

  it('10 POST /pdpa/data-export slot held', async () => {
    await pool.query(
      `INSERT INTO "${SCHEMA}".data_export_claims (id, claimed_at, token)
       VALUES ($1, $2::timestamptz, $3)`,
      [USER_ID, RECORDED_AT.toISOString(), 'held-token'],
    );
    await replay('10-export-slot-held', {
      method: 'POST',
      path: '/pdpa/data-export',
      headers: { 'x-recorded-sub': USER_ID },
      body: { locale: 'en' },
    });
  });

  it('11 POST /pdpa/data-export already requested', async () => {
    await pool.query(`DELETE FROM "${SCHEMA}".data_export_claims`);
    await replay('11-export-already-requested', {
      method: 'POST',
      path: '/pdpa/data-export',
      headers: { 'x-recorded-sub': USER_ID },
      body: { locale: 'en' },
    });
  });

  it('12 POST /pdpa/data-export no session', async () => {
    // Allow through FirebaseAuthGuard-like guard? No, guard is overridden with allowGuard on data-export in controller unless FirebaseAuthGuard is active; let's verify:
    // Actually controller uses FirebaseAuthGuard + TermsAcceptanceGuard + RateLimitGuard, and in Mongo spec data-export without x-recorded-sub hit 500 or controller check?
    await replay('12-export-no-session', {
      method: 'POST',
      path: '/pdpa/data-export',
      body: { locale: 'en' },
    });
  });
});
