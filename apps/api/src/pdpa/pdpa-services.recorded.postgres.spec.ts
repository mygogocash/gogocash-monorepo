import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import type { AnalyticsService } from 'src/analytics/analytics.service';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { EmailDeliveryError } from 'src/email/email-delivery-error';
import type { EmailService } from 'src/email/email.service';
import type { R2ObjectStorageService } from 'src/media/r2-object-storage.service';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';

import { ConsentDecisionCacheService } from './consent-decision-cache.service';
import { accountLinkObjectId } from './account-link-identity';
import { PostgresPdpaConsentAdapter } from './pdpa-consent.postgres.adapter';
import { PdpaConsentService } from './pdpa-consent.service';
import { PostgresPdpaExportAdapter } from './pdpa-export.postgres.adapter';
import { PdpaExportService } from './pdpa-export.service';
import type { PdpaGatherService } from './pdpa-gather.service';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[pdpa-services recorded postgres spec] skipped: ${skipReason}`);
}

const g = globalThis as unknown as {
  __pdpaSvcPgIdCounter?: number;
  __pdpaSvcPgUuidCounter?: number;
};

jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomUUID: () => {
      const next = (g.__pdpaSvcPgUuidCounter ?? 0) + 1;
      g.__pdpaSvcPgUuidCounter = next;
      return `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`;
    },
    randomBytes: (size: number) => {
      if (size === 12) {
        const next = (g.__pdpaSvcPgIdCounter ?? 0) + 1;
        g.__pdpaSvcPgIdCounter = next;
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
      const next = (g.__pdpaSvcPgUuidCounter ?? 0) + 1;
      g.__pdpaSvcPgUuidCounter = next;
      return `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`;
    },
    randomBytes: (size: number) => {
      if (size === 12) {
        const next = (g.__pdpaSvcPgIdCounter ?? 0) + 1;
        g.__pdpaSvcPgIdCounter = next;
        const hex = `6af93c500903090903${next.toString(16).padStart(6, '0')}`;
        return Buffer.from(hex, 'hex');
      }
      return actual.randomBytes(size);
    },
  };
});

function resetPins(): void {
  g.__pdpaSvcPgIdCounter = 0;
  g.__pdpaSvcPgUuidCounter = 0;
}

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/pdpa-services',
);
const SCHEMA = 'public';
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const INSTALL = 'install-abc';
const USER = '665f0c0ffee0000000000001';
const ZIP = 64;
const BIG_ZIP = 25 * 1024 * 1024 + 1;

const DECISION = {
  consentId: INSTALL,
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
  locale: 'en' as const,
  policyVersion: 1,
};

type RowSnapshot = Map<string, string>;

function toComparableRow(value: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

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
     ORDER BY id COLLATE "C" ASC`,
  );
  const out = new Map<string, string>();
  for (const r of res.rows) {
    const doc: Record<string, unknown> = {
      consentId: r.consent_id,
      ...(r.user_id !== null ? { userId: { $oid: r.user_id } } : {}),
      method: r.method,
      purposes: r.purposes,
      ...(r.locale !== null ? { locale: r.locale } : {}),
      ...(r.policy_version !== null ? { policyVersion: r.policy_version } : {}),
      ...(r.created_at
        ? { createdAt: { $date: r.created_at.toISOString() } }
        : {}),
      ...(r.updated_at
        ? { updatedAt: { $date: r.updated_at.toISOString() } }
        : {}),
    };
    out.set(r.id, JSON.stringify(doc));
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
     ORDER BY id COLLATE "C" ASC`,
  );
  const out = new Map<string, string>();
  for (const r of res.rows) {
    const doc: Record<string, unknown> = {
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
    };
    out.set(r.id, JSON.stringify(doc));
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
     ORDER BY id COLLATE "C" ASC`,
  );
  const out = new Map<string, string>();
  for (const r of res.rows) {
    const doc: Record<string, unknown> = {
      _id: { $oid: r.id },
      claimedAt: { $date: r.claimed_at.toISOString() },
      token: r.token,
    };
    out.set(r.id, JSON.stringify(doc));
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
      const parsed = JSON.parse(json) as Record<string, unknown>;
      if (!('_id' in parsed)) {
        parsed._id = { $oid: id };
      }
      ops.push({ op: 'deleted', row: parsed });
    }
  }
  return ops;
}

function normalizeConsentRow(
  row: Record<string, unknown>,
): Record<string, unknown> {
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(row).sort()) {
    sorted[key] = row[key];
  }
  return sorted;
}

async function withBrokenTable<T>(
  pool: Pool,
  tableName: string,
  fn: () => Promise<T>,
): Promise<T> {
  const backup = `${tableName}__bak`;
  await pool.query(
    `ALTER TABLE "${SCHEMA}"."${tableName}" RENAME TO "${backup}"`,
  );
  await pool.query(
    `CREATE VIEW "${SCHEMA}"."${tableName}" AS
     SELECT * FROM "${SCHEMA}"."${backup}" WHERE (1 / 0) = 0
     UNION ALL
     SELECT * FROM "${SCHEMA}"."${backup}" WHERE false`,
  );
  try {
    return await fn();
  } finally {
    await pool.query(`DROP VIEW IF EXISTS "${SCHEMA}"."${tableName}"`);
    await pool.query(
      `ALTER TABLE "${SCHEMA}"."${backup}" RENAME TO "${tableName}"`,
    );
  }
}

async function settle(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    const value = await fn();
    return {
      resolved: JSON.parse(
        JSON.stringify(value, (_key, v) =>
          v instanceof Set ? [...v].sort() : v,
        ),
      ),
    };
  } catch (err) {
    const e = err as {
      name?: string;
      code?: unknown;
      getStatus?: () => number;
      getResponse?: () => unknown;
    };
    const rejected: Record<string, unknown> = { name: e.name ?? 'Error' };
    if (typeof e.getStatus === 'function') {
      rejected.status = e.getStatus();
      rejected.response = e.getResponse?.();
    } else if (e.code !== undefined) {
      rejected.code = e.code;
    }
    return { rejected };
  }
}

describePostgres('PDPA services recorded parity (postgres 19)', () => {
  let server: TestPostgres;
  let pool: Pool;
  let consentAdapter: PostgresPdpaConsentAdapter;
  let exportAdapter: PostgresPdpaExportAdapter;
  const replayed = new Set<string>();

  const analyticsCalls: unknown[][] = [];
  const emailCalls: unknown[][] = [];
  const storageCalls: unknown[][] = [];

  const mockAnalytics = {
    capture: jest.fn(async (...args: unknown[]) => {
      analyticsCalls.push(args);
    }),
  } as unknown as AnalyticsService;

  beforeAll(async () => {
    jest.useFakeTimers({
      now: RECORDED_AT,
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
    server = await startTestPostgres();
    pool = server.newPool(4);
    await applyAllMigrations(pool, SCHEMA);
    consentAdapter = new PostgresPdpaConsentAdapter(pool);
    exportAdapter = new PostgresPdpaExportAdapter(pool);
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
      await pool?.end();
      await server?.stop();
    }
  });

  function consentService(): PdpaConsentService {
    return new PdpaConsentService(
      consentAdapter,
      new ConsentDecisionCacheService(),
      mockAnalytics as never,
    );
  }

  function exportService(
    opts: {
      email?: string;
      zipBytes?: number;
      sendError?: Error;
    } = {},
  ): PdpaExportService {
    const email = opts.email === undefined ? 'seeker@example.com' : opts.email;
    const gather = {
      gatherForUser: jest.fn(async () => ({
        profile: email ? { email } : {},
      })),
    } as unknown as PdpaGatherService;
    const emailService = {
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
        if (opts.sendError) throw opts.sendError;
      }),
    } as unknown as EmailService;
    const r2 = {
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
    } as unknown as R2ObjectStorageService;
    const branded = {
      renderPdpaExport: jest.fn(async () => '<html>rendered</html>'),
    } as unknown as BrandedEmailRenderer;

    const svc = new PdpaExportService(
      exportAdapter,
      gather,
      emailService,
      r2,
      branded,
      mockAnalytics,
    );
    jest
      .spyOn(
        svc as unknown as {
          buildZipArchive: () => Promise<Buffer>;
        },
        'buildZipArchive',
      )
      .mockResolvedValue(Buffer.alloc(opts.zipBytes ?? ZIP));
    return svc;
  }

  async function insertConsent(doc: {
    _id: Types.ObjectId | string;
    consentId: string;
    userId?: string;
    method: string;
    purposes: unknown[];
  }): Promise<void> {
    const idHex = typeof doc._id === 'string' ? doc._id : doc._id.toHexString();
    await pool.query(
      `INSERT INTO "${SCHEMA}".pdpa_consents (
         id, consent_id, user_id, method, purposes, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5::jsonb, $6::timestamptz, $6::timestamptz)`,
      [
        idHex.toLowerCase(),
        doc.consentId,
        doc.userId ?? null,
        doc.method,
        JSON.stringify(doc.purposes),
        RECORDED_AT.toISOString(),
      ],
    );
  }

  async function insertRequest(doc: {
    status: string;
    delivery?: string;
    sizeBytes: number;
    mayHaveBeenDelivered?: boolean;
  }): Promise<void> {
    const idHex = new Types.ObjectId().toHexString();
    await pool.query(
      `INSERT INTO "${SCHEMA}".data_export_requests (
         id, user_id, requested_at, delivery, status, size_bytes,
         may_have_been_delivered, created_at, updated_at
       ) VALUES ($1, $2, $3::timestamptz, $4, $5, $6, $7, $3::timestamptz, $3::timestamptz)`,
      [
        idHex,
        USER,
        RECORDED_AT.toISOString(),
        doc.delivery ?? null,
        doc.status,
        doc.sizeBytes,
        doc.mayHaveBeenDelivered ?? null,
      ],
    );
  }

  async function safeSnapshot(
    fn: () => Promise<RowSnapshot>,
  ): Promise<RowSnapshot | null> {
    try {
      return await fn();
    } catch {
      return null;
    }
  }

  function step(
    name: string,
    call: unknown,
    run: () => Promise<unknown>,
    prepare?: () => Promise<void>,
  ): void {
    it(name, async () => {
      const fileName = `${name}.json`;
      replayed.add(fileName);

      await pool.query(
        `TRUNCATE "${SCHEMA}".pdpa_consents, "${SCHEMA}".data_export_requests, "${SCHEMA}".data_export_claims`,
      );
      if (prepare) await prepare();
      resetPins();
      analyticsCalls.length = 0;
      emailCalls.length = 0;
      storageCalls.length = 0;

      const warnLines: string[][] = [];
      const errLines: string[][] = [];
      const warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation((...args: unknown[]) => {
          warnLines.push(args.map((a) => String(a)));
        });
      const errSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation((...args: unknown[]) => {
          errLines.push(args.map((a) => String(a)));
        });

      const beforeConsents = await safeSnapshot(() => snapshotConsents(pool));
      const beforeRequests = await safeSnapshot(() => snapshotRequests(pool));
      const beforeClaims = await safeSnapshot(() => snapshotClaims(pool));

      let liveOutput: Record<string, unknown>;
      try {
        liveOutput = (await settle(run)) as Record<string, unknown>;
      } finally {
        warnSpy.mockRestore();
        errSpy.mockRestore();
      }

      const afterConsents = beforeConsents
        ? await safeSnapshot(() => snapshotConsents(pool))
        : null;
      const afterRequests = beforeRequests
        ? await safeSnapshot(() => snapshotRequests(pool))
        : null;
      const afterClaims = beforeClaims
        ? await safeSnapshot(() => snapshotClaims(pool))
        : null;

      const consentOps =
        beforeConsents && afterConsents
          ? diffTableOps(beforeConsents, afterConsents).map((o) => ({
              op: o.op,
              row: normalizeConsentRow(o.row),
            }))
          : [];
      const requestOps =
        beforeRequests && afterRequests
          ? diffTableOps(beforeRequests, afterRequests).map((o) => ({
              op: o.op,
              row: normalizeConsentRow(o.row),
            }))
          : [];
      const claimOps =
        beforeClaims && afterClaims
          ? diffTableOps(beforeClaims, afterClaims).map((o) => ({
              op: o.op,
              row: normalizeConsentRow(o.row),
            }))
          : [];

      const recorded = JSON.parse(
        readFileSync(path.join(RECORDINGS_DIR, fileName), 'utf8'),
      ) as {
        call: unknown;
        output: Record<string, unknown>;
        effects: {
          warnings: string[][];
          errors: string[][];
          consent: Array<{ op: string; row: Record<string, unknown> }>;
          requests: Array<{ op: string; row: Record<string, unknown> }>;
          claims: Array<{ op: string; row: Record<string, unknown> }>;
          analytics: unknown[];
          email: unknown[];
          storage: unknown[];
        };
      };

      expect(toComparableRow(call)).toStrictEqual(recorded.call);
      const recRejected = recorded.output.rejected as
        { name?: string; code?: unknown } | undefined;
      if (recRejected?.name === 'MongoServerError') {
        expect(liveOutput).toHaveProperty('rejected');
        if (recRejected.code === 11000) {
          expect((liveOutput.rejected as { code?: unknown }).code).toBe(
            '23505',
          );
        }
      } else {
        expect(liveOutput).toStrictEqual(recorded.output);
      }

      const normalizeWarnings = (entries: string[][]) =>
        entries.map((entry) =>
          entry.map((part) =>
            part.startsWith(
              'Data export slot was not given back; it frees itself in 15 minutes: ',
            )
              ? 'Data export slot was not given back; it frees itself in 15 minutes: <StoreError>'
              : part,
          ),
        );

      expect(normalizeWarnings(warnLines)).toStrictEqual(
        normalizeWarnings(recorded.effects.warnings),
      );
      expect(errLines).toStrictEqual(recorded.effects.errors);
      expect(consentOps).toStrictEqual(
        recorded.effects.consent.map((c) => ({
          op: c.op,
          row: normalizeConsentRow(c.row),
        })),
      );
      expect(requestOps).toStrictEqual(
        recorded.effects.requests.map((r) => ({
          op: r.op,
          row: normalizeConsentRow(r.row),
        })),
      );
      expect(claimOps).toStrictEqual(
        recorded.effects.claims.map((c) => ({
          op: c.op,
          row: normalizeConsentRow(c.row),
        })),
      );
      expect(toComparableRow(analyticsCalls)).toStrictEqual(
        recorded.effects.analytics,
      );
      expect(toComparableRow(emailCalls)).toStrictEqual(recorded.effects.email);
      expect(toComparableRow(storageCalls)).toStrictEqual(
        recorded.effects.storage,
      );
    });
  }

  step('01-record-anonymous', { method: 'recordConsent', user: null }, () =>
    consentService().recordConsent(DECISION),
  );

  step('02-record-with-user', { method: 'recordConsent', user: USER }, () =>
    consentService().recordConsent(DECISION, USER),
  );

  step(
    '03-record-invalid-user',
    { method: 'recordConsent', user: 'not-an-objectid' },
    () => consentService().recordConsent(DECISION, 'not-an-objectid'),
  );

  step(
    '04-record-reserved-method',
    { method: 'recordConsent', user: USER, reserved: true },
    () =>
      consentService().recordConsent(
        { ...DECISION, method: 'ACCOUNT_LINK' },
        USER,
      ),
  );

  step(
    '05-record-store-failure',
    { method: 'recordConsent', store: 'down' },
    () =>
      withBrokenTable(pool, 'pdpa_consents', () =>
        consentService().recordConsent(DECISION),
      ),
  );

  step('06-link-new', { method: 'linkConsentToUser' }, () =>
    consentService().linkConsentToUser(INSTALL, USER),
  );

  step(
    '07-link-blank',
    { method: 'linkConsentToUser', consentId: 'blank' },
    () => consentService().linkConsentToUser('   ', USER),
  );

  step(
    '08-link-oversized',
    { method: 'linkConsentToUser', consentId: 'oversized' },
    () => consentService().linkConsentToUser('c'.repeat(201), USER),
  );

  step(
    '09-link-bad-user',
    { method: 'linkConsentToUser', user: 'not-an-objectid' },
    () => consentService().linkConsentToUser(INSTALL, 'not-an-objectid'),
  );

  step(
    '10-link-duplicate-exact',
    { method: 'linkConsentToUser', duplicate: 'exact' },
    () => consentService().linkConsentToUser(INSTALL, USER),
    () =>
      insertConsent({
        _id: accountLinkObjectId(INSTALL, USER),
        consentId: INSTALL,
        userId: USER,
        method: 'ACCOUNT_LINK',
        purposes: [{ purposeCode: 'ACCOUNT_LINK', granted: true }],
      }),
  );

  step(
    '11-link-duplicate-collision',
    { method: 'linkConsentToUser', duplicate: 'other-tuple' },
    () => consentService().linkConsentToUser(INSTALL, USER),
    () =>
      insertConsent({
        _id: accountLinkObjectId(INSTALL, USER),
        consentId: 'someone-else',
        userId: USER,
        method: 'ACCOUNT_LINK',
        purposes: [{ purposeCode: 'ACCOUNT_LINK', granted: true }],
      }),
  );

  step(
    '12-link-store-failure',
    { method: 'linkConsentToUser', store: 'down' },
    () =>
      withBrokenTable(pool, 'pdpa_consents', () =>
        consentService().linkConsentToUser(INSTALL, USER),
      ),
  );

  step(
    '13-has-granted-found',
    { method: 'hasGrantedPurpose', purpose: 'product_analytics' },
    () =>
      consentService().hasGrantedPurpose({
        consentId: INSTALL,
        purposeCode: 'product_analytics',
      }),
    () =>
      insertConsent({
        _id: '665f0c0ffee00000000000b1',
        consentId: INSTALL,
        method: 'banner accept (web)',
        purposes: [{ purposeCode: 'ANALYTICS_TRACKING', granted: true }],
      }),
  );

  step(
    '14-has-granted-missing',
    {
      method: 'hasGrantedPurpose',
      purpose: 'product_analytics',
      row: 'missing',
    },
    () =>
      consentService().hasGrantedPurpose({
        consentId: INSTALL,
        purposeCode: 'product_analytics',
      }),
  );

  step(
    '15-has-granted-unknown-purpose',
    { method: 'hasGrantedPurpose', purpose: 'TRACKING_EVERYTHING' },
    () =>
      consentService().hasGrantedPurpose({
        consentId: INSTALL,
        purposeCode: 'TRACKING_EVERYTHING',
      }),
  );

  step(
    '16-has-granted-store-failure',
    { method: 'hasGrantedPurpose', store: 'down' },
    () =>
      withBrokenTable(pool, 'pdpa_consents', () =>
        consentService().hasGrantedPurpose({
          consentId: INSTALL,
          purposeCode: 'product_analytics',
        }),
      ),
  );

  step('17-granted-set-missing-id', { method: 'getGrantedPurposes' }, () =>
    consentService().getGrantedPurposes({}),
  );

  step(
    '18-granted-set-missing-decision',
    { method: 'getGrantedPurposes', consentId: INSTALL },
    () => consentService().getGrantedPurposes({ consentId: INSTALL }),
  );

  step(
    '19-granted-set-found',
    { method: 'getGrantedPurposes', consentId: INSTALL, row: 'found' },
    () => consentService().getGrantedPurposes({ consentId: INSTALL }),
    () =>
      insertConsent({
        _id: '665f0c0ffee00000000000b2',
        consentId: INSTALL,
        method: 'banner accept (web)',
        purposes: [
          { purposeCode: 'ANALYTICS_TRACKING', granted: true },
          { purposeCode: 'essential', granted: true },
        ],
      }),
  );

  step(
    '20-granted-set-via-link',
    { method: 'getGrantedPurposes', user: USER },
    () => consentService().getGrantedPurposes({ userId: USER }),
    async () => {
      await insertConsent({
        _id: accountLinkObjectId(INSTALL, USER),
        consentId: INSTALL,
        userId: USER,
        method: 'ACCOUNT_LINK',
        purposes: [{ purposeCode: 'ACCOUNT_LINK', granted: true }],
      });
      await insertConsent({
        _id: '665f0c0ffee00000000000b3',
        consentId: INSTALL,
        method: 'banner accept (web)',
        purposes: [{ purposeCode: 'product_analytics', granted: true }],
      });
    },
  );

  step(
    '21-granted-set-missing-link',
    { method: 'getGrantedPurposes', user: USER, link: 'missing' },
    () => consentService().getGrantedPurposes({ userId: USER }),
  );

  step(
    '22-granted-set-store-failure',
    { method: 'getGrantedPurposes', store: 'down' },
    () =>
      withBrokenTable(pool, 'pdpa_consents', () =>
        consentService().getGrantedPurposes({ consentId: INSTALL }),
      ),
  );

  step(
    '23-detach',
    { method: 'detachUserOnAccountDeletion' },
    () => consentService().detachUserOnAccountDeletion(USER),
    () =>
      insertConsent({
        _id: accountLinkObjectId(INSTALL, USER),
        consentId: INSTALL,
        userId: USER,
        method: 'ACCOUNT_LINK',
        purposes: [{ purposeCode: 'ACCOUNT_LINK', granted: true }],
      }),
  );

  step(
    '24-detach-invalid',
    { method: 'detachUserOnAccountDeletion', user: 'not-an-objectid' },
    () => consentService().detachUserOnAccountDeletion('not-an-objectid'),
  );

  step(
    '25-detach-store-failure',
    { method: 'detachUserOnAccountDeletion', store: 'down' },
    () =>
      withBrokenTable(pool, 'pdpa_consents', () =>
        consentService().detachUserOnAccountDeletion(USER),
      ),
  );

  step(
    '26-export-attachment',
    { method: 'requestDataExport', delivery: 'attachment' },
    () => exportService().requestDataExport(USER, 'en'),
  );

  step(
    '27-export-link',
    { method: 'requestDataExport', delivery: 'link' },
    () => exportService({ zipBytes: BIG_ZIP }).requestDataExport(USER, 'en'),
  );

  step(
    '28-export-no-email',
    { method: 'requestDataExport', email: 'missing' },
    () => exportService({ email: '' }).requestDataExport(USER, 'en'),
  );

  step(
    '29-export-already-requested',
    { method: 'requestDataExport', limit: 'sent' },
    () => exportService().requestDataExport(USER, 'en'),
    () =>
      insertRequest({
        status: 'sent',
        delivery: 'attachment',
        sizeBytes: ZIP,
      }),
  );

  step(
    '30-export-email-unconfirmed',
    { method: 'requestDataExport', email: 'network' },
    () =>
      exportService({
        sendError: new EmailDeliveryError('network'),
      }).requestDataExport(USER, 'en'),
  );

  step(
    '31-export-unconfirmed-refused',
    { method: 'requestDataExport', limit: 'unconfirmed' },
    () => exportService().requestDataExport(USER, 'en'),
    () =>
      insertRequest({
        status: 'failed',
        sizeBytes: ZIP,
        mayHaveBeenDelivered: true,
      }),
  );

  step(
    '32-export-email-rejected',
    { method: 'requestDataExport', email: 'rejected' },
    () =>
      exportService({
        sendError: new EmailDeliveryError('rejected'),
      }).requestDataExport(USER, 'en'),
  );

  step(
    '33-export-after-rejected-failure',
    { method: 'requestDataExport', limit: 'not-counted' },
    () => exportService().requestDataExport(USER, 'en'),
    () =>
      insertRequest({
        status: 'failed',
        sizeBytes: ZIP,
        mayHaveBeenDelivered: false,
      }),
  );

  step(
    '34-export-old-failed-row',
    { method: 'requestDataExport', limit: 'legacy-failed' },
    () => exportService().requestDataExport(USER, 'en'),
    () => insertRequest({ status: 'failed', sizeBytes: ZIP }),
  );

  step(
    '35-export-slot-held',
    { method: 'requestDataExport', slot: 'held' },
    () => exportService().requestDataExport(USER, 'en'),
    async () => {
      await pool.query(
        `INSERT INTO "${SCHEMA}".data_export_claims (id, claimed_at, token)
         VALUES ($1, $2::timestamptz, $3)`,
        [USER, RECORDED_AT.toISOString(), 'held-token'],
      );
    },
  );

  step(
    '36-export-stale-slot',
    { method: 'requestDataExport', slot: 'stale' },
    () => exportService().requestDataExport(USER, 'en'),
    async () => {
      await pool.query(
        `INSERT INTO "${SCHEMA}".data_export_claims (id, claimed_at, token)
         VALUES ($1, $2::timestamptz, $3)`,
        [
          USER,
          new Date(RECORDED_AT.getTime() - 16 * 60 * 1000).toISOString(),
          'crashed',
        ],
      );
    },
  );

  step(
    '37-export-claim-store-failure',
    { method: 'requestDataExport', store: 'claim-down' },
    () =>
      withBrokenTable(pool, 'data_export_claims', () =>
        exportService().requestDataExport(USER, 'en'),
      ),
  );

  step(
    '38-export-read-store-failure',
    { method: 'requestDataExport', store: 'request-down' },
    () =>
      withBrokenTable(pool, 'data_export_requests', () =>
        exportService().requestDataExport(USER, 'en'),
      ),
  );

  step(
    '39-export-release-failure',
    { method: 'requestDataExport', release: 'down' },
    async () => {
      const spy = jest
        .spyOn(exportAdapter, 'releaseSlot')
        .mockRejectedValueOnce(new Error('timed out'));
      try {
        return await exportService().requestDataExport(USER, 'en');
      } finally {
        spy.mockRestore();
      }
    },
  );
});
