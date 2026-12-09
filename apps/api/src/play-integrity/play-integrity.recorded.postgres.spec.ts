import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import {
  Global,
  Module,
  ValidationPipe,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import request from 'supertest';

import { MemberGuardAccountsPort } from 'src/auth/member-guard-accounts.port';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { LegalDocumentService } from 'src/legal-documents/legal-document.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import { installRecordedNonce } from './play-integrity-recorded-trace';
import { PlayIntegrityModule } from './play-integrity.module';
import { PlayIntegrityPort } from './play-integrity.port';
import { PostgresPlayIntegrityAdapter } from './play-integrity.postgres.adapter';

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[play-integrity recorded postgres spec] skipped: ${skipReason}`,
  );
}

@Global()
@Module({
  providers: [
    {
      provide: getConnectionToken(),
      useValue: { models: {}, model: () => ({}) },
    },
    {
      provide: MemberGuardAccountsPort,
      useValue: {},
    },
  ],
  exports: [getConnectionToken(), MemberGuardAccountsPort],
})
class FakeConnectionModule {}

const RECORDED_DIR = path.join(
  __dirname,
  '../test-support/recorded/play-integrity',
);
const NOT_POSTGRES: string[] = [];
const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);
const RECORDED_NOW = new Date('2026-11-15T05:00:00.000Z');
const USER = '64b0000000000000000000a1';

type PgChallengeRow = {
  id: string;
  nonce_hash: string;
  user_id: string;
  action: string;
  idempotency_key: string | null;
  status: string;
  consumed_at: Date | null;
  expires_at: Date;
};

type PgVerdictRow = {
  id: string;
};

type RecordedHttp = {
  request: RecordedRequest;
  response: { status: number; headers: Record<string, unknown>; body: unknown };
  effects: {
    trace: {
      challenges: Array<{ op: string; row: Record<string, unknown> }>;
      verdicts: Array<{ op: string; row: Record<string, unknown> }>;
    };
  };
};

function ejsonDate(value: Date): { $date: string } {
  return { $date: value.toISOString() };
}

function normalizeRecordedChallengeRow(
  row: Record<string, unknown>,
): Record<string, unknown> {
  const copy = { ...row };
  delete copy.createdAt;
  delete copy.updatedAt;
  return copy;
}

function pgChallengeToEjson(row: PgChallengeRow): Record<string, unknown> {
  return {
    nonce_hash: row.nonce_hash,
    user_id: { $oid: row.user_id },
    action: row.action,
    ...(row.idempotency_key !== null
      ? { idempotency_key: row.idempotency_key }
      : {}),
    status: row.status,
    ...(row.consumed_at ? { consumed_at: ejsonDate(row.consumed_at) } : {}),
    expires_at: ejsonDate(row.expires_at),
  };
}

async function withBrokenChallengesView<T>(
  pool: Pool,
  schema: string,
  fn: () => Promise<T>,
): Promise<T> {
  await pool.query(
    `ALTER TABLE "${schema}".play_integrity_challenges RENAME TO play_integrity_challenges__bak`,
  );
  await pool.query(`
    CREATE VIEW "${schema}".play_integrity_challenges AS
    SELECT * FROM "${schema}".play_integrity_challenges__bak
    UNION ALL
    SELECT * FROM "${schema}".play_integrity_challenges__bak WHERE false
  `);
  try {
    return await fn();
  } finally {
    await pool.query(
      `DROP VIEW IF EXISTS "${schema}".play_integrity_challenges`,
    );
    await pool.query(
      `ALTER TABLE "${schema}".play_integrity_challenges__bak RENAME TO play_integrity_challenges`,
    );
  }
}

describePostgres(
  'play-integrity challenge route on PostgreSQL 19 (#6424)',
  () => {
    jest.setTimeout(120_000);
    const caller = { sub: USER };
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let app: INestApplication;
    let restoreNonce: () => void;
    const replayed = new Set<string>();
    const envBefore = { ...process.env };

    beforeAll(async () => {
      jest.useFakeTimers({
        now: RECORDED_NOW,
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
      restoreNonce = installRecordedNonce();

      server = await startTestPostgres();
      schema = await server.createSchema('playintegrityhttp');
      pool = server.newPool(8);
      await applyAllMigrations(pool, schema);

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_SCHEMA = schema;
      for (const key of [
        'PLAY_INTEGRITY_MODE',
        'PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER',
        'PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON',
        'PLAY_INTEGRITY_GCP_PROJECT_ID',
        'PLAY_INTEGRITY_CERT_SHA256',
      ]) {
        delete process.env[key];
      }

      const letIn: CanActivate = {
        canActivate: (context: ExecutionContext) => {
          context.switchToHttp().getRequest().user = { ...caller };
          return true;
        },
      };

      const moduleRef = await Test.createTestingModule({
        imports: [FakeConnectionModule, PlayIntegrityModule],
      })
        .overrideProvider(POSTGRES_POOL)
        .useValue(pool)
        .overrideProvider(PlayIntegrityPort)
        .useFactory({
          factory: () => new PostgresPlayIntegrityAdapter(pool, schema),
        })
        .overrideProvider(LegalDocumentService)
        .useValue({})
        .overrideGuard(FirebaseAuthGuard)
        .useValue(letIn)
        .overrideGuard(TermsAcceptanceGuard)
        .useValue(letIn)
        .overrideGuard(RateLimitGuard)
        .useValue(letIn)
        .compile();

      app = moduleRef.createNestApplication({ logger: false });
      app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
      app.useGlobalFilters(new SanitisedExceptionFilter());
      await app.init();
    });

    beforeEach(async () => {
      await pool.query(
        `TRUNCATE "${schema}".play_integrity_challenges, "${schema}".play_integrity_verdicts`,
      );
    });

    afterAll(async () => {
      restoreNonce?.();
      jest.useRealTimers();
      await app?.close();
      for (const key of Object.keys(process.env)) {
        if (!(key in envBefore)) delete process.env[key];
      }
      Object.assign(process.env, envBefore);

      try {
        const excluded = new Set(NOT_POSTGRES);
        const files = existsSync(RECORDED_DIR)
          ? readdirSync(RECORDED_DIR)
              .filter((file) => file.endsWith('.json'))
              .sort()
          : [];
        const orphans = files.filter(
          (file) => !replayed.has(file) && !excluded.has(file),
        );
        checkEveryStepReplayed(orphans, RECORDED_DIR, jestRunFilter());
      } finally {
        await server?.stop();
      }
    });

    function configure(mode: string | undefined, cloud?: string) {
      if (mode === undefined) delete process.env.PLAY_INTEGRITY_MODE;
      else process.env.PLAY_INTEGRITY_MODE = mode;
      if (cloud === undefined) {
        delete process.env.PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER;
      } else {
        process.env.PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER = cloud;
      }
    }

    async function snapshotChallenges(): Promise<Map<string, string>> {
      const res = await pool.query<PgChallengeRow>(
        `SELECT id, nonce_hash, user_id, action, idempotency_key, status, consumed_at, expires_at
         FROM "${schema}".play_integrity_challenges ORDER BY id ASC`,
      );
      return new Map(
        res.rows.map((r) => [r.id, JSON.stringify(pgChallengeToEjson(r))]),
      );
    }

    async function snapshotVerdicts(): Promise<Map<string, string>> {
      const res = await pool.query<PgVerdictRow>(
        `SELECT id FROM "${schema}".play_integrity_verdicts ORDER BY id ASC`,
      );
      return new Map(res.rows.map((r) => [r.id, JSON.stringify(r)]));
    }

    async function replay(name: string, req: RecordedRequest): Promise<void> {
      replayed.add(`${name}.json`);
      const beforeChallenges = await snapshotChallenges();
      const beforeVerdicts = await snapshotVerdicts();

      const res = await request(app.getHttpServer())
        .post(req.path)
        .send(req.body as object);
      const isJson = /\bjson\b/.test(String(res.headers['content-type']));
      const liveResponse = {
        status: res.status,
        headers: Object.fromEntries(
          Object.keys(res.headers)
            .filter((header) => !TRANSPORT_HEADERS.has(header))
            .sort()
            .map((header) => [header, res.headers[header]]),
        ),
        body: isJson ? JSON.parse(res.text) : res.text,
      };

      const afterChallenges = await snapshotChallenges();
      const afterVerdicts = await snapshotVerdicts();

      const liveChallenges: Array<{
        op: string;
        row: Record<string, unknown>;
      }> = [];
      for (const [id, text] of afterChallenges) {
        if (!beforeChallenges.has(id)) {
          liveChallenges.push({ op: 'inserted', row: JSON.parse(text) });
        } else if (beforeChallenges.get(id) !== text) {
          liveChallenges.push({ op: 'updated', row: JSON.parse(text) });
        }
      }
      const liveVerdicts: Array<{ op: string }> = [];
      for (const [id] of afterVerdicts) {
        if (!beforeVerdicts.has(id)) liveVerdicts.push({ op: 'inserted' });
      }

      const file = path.join(RECORDED_DIR, `${name}.json`);
      const recorded = JSON.parse(readFileSync(file, 'utf8')) as RecordedHttp;

      expect(req).toStrictEqual(recorded.request);
      expect(liveResponse).toStrictEqual(recorded.response);
      expect(res.text).toBe(
        isJson
          ? JSON.stringify(recorded.response.body)
          : recorded.response.body,
      );
      expect(liveChallenges).toStrictEqual(
        recorded.effects.trace.challenges.map((c) => ({
          op: c.op,
          row: normalizeRecordedChallengeRow(c.row),
        })),
      );
      expect(liveVerdicts).toStrictEqual(
        recorded.effects.trace.verdicts.map((v) => ({ op: v.op })),
      );
    }

    const post = (body: unknown): RecordedRequest => ({
      method: 'POST',
      path: '/play-integrity/challenge',
      body,
    });

    it('mode off answers enabled false and writes nothing', () => {
      configure(undefined);
      return replay('01-mode-off', post({ action: 'withdraw.bank_transfer' }));
    });

    it('shadow mints a nonce bound to the idempotency key', () => {
      configure('shadow');
      return replay(
        '02-shadow-with-key',
        post({
          action: 'withdraw.bank_transfer',
          idempotency_key: 'bank-key-0001',
        }),
      );
    });

    it('shadow without a key omits the cloud project number when it is not digits', () => {
      configure('shadow', 'not-a-project');
      return replay(
        '03-shadow-no-key',
        post({ action: 'withdraw.method_create' }),
      );
    });

    it('a digits-only cloud project number is returned with the nonce', () => {
      configure('enforce', '123456789012');
      return replay(
        '04-cloud-project-number',
        post({ action: 'withdraw.create' }),
      );
    });

    it('an unrecognized mode still mints, the same as shadow', () => {
      configure('unrecognized-value');
      return replay(
        '05-unrecognized-mode',
        post({ action: 'withdraw.manual' }),
      );
    });

    it('an unknown action is a 400', () => {
      configure('shadow');
      return replay(
        '06-invalid-action',
        post({ action: 'withdraw.everything' }),
      );
    });

    it('a missing action is a 400', () => {
      configure('shadow');
      return replay('07-missing-action', post({}));
    });

    it('a short idempotency key is a 400', () => {
      configure('shadow');
      return replay(
        '08-invalid-idempotency-key',
        post({ action: 'withdraw.create', idempotency_key: 'short' }),
      );
    });

    it('an unknown field is a 400', () => {
      configure('shadow');
      return replay(
        '09-unknown-field',
        post({ action: 'withdraw.create', integrity_token: 'x' }),
      );
    });

    it('a member id that is not an ObjectId is a 401 and writes nothing', async () => {
      configure('shadow');
      const previous = caller.sub;
      caller.sub = 'not-an-object-id';
      try {
        await replay('10-invalid-member', post({ action: 'withdraw.create' }));
      } finally {
        caller.sub = previous;
      }
    });

    it('a blank member id is a 401', async () => {
      configure('shadow');
      const previous = caller.sub;
      caller.sub = '   ';
      try {
        await replay('11-blank-member', post({ action: 'withdraw.create' }));
      } finally {
        caller.sub = previous;
      }
    });

    it('a store that refuses the insert answers 500', async () => {
      configure('require');
      await withBrokenChallengesView(pool, schema, () =>
        replay('12-store-failure', post({ action: 'withdraw.bank_transfer' })),
      );
    });
  },
);
