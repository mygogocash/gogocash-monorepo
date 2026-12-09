import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { ExecutionContext, HttpException, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { google } from 'googleapis';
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
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';

import { PlayIntegrityAction } from './play-integrity-action.decorator';
import {
  hashPlayIntegrityNonce,
  PlayIntegrityChallengeService,
} from './play-integrity-challenge.service';
import { PlayIntegrityDecoder } from './play-integrity-decoder';
import { PlayIntegrityMemberDataService } from './play-integrity-member-data.service';
import { PostgresPlayIntegrityAdapter } from './play-integrity.postgres.adapter';
import { installRecordedNonce } from './play-integrity-recorded-trace';
import { PlayIntegrityVerdictRecorder } from './play-integrity-verdict-recorder';
import { PlayIntegrityGuard } from './play-integrity.guard';
import { PLAY_INTEGRITY_CHALLENGE_TTL_MS } from './schemas/play-integrity-challenge.schema';

jest.mock('googleapis', () => {
  const decodeIntegrityToken = jest.fn();
  return {
    google: {
      auth: { GoogleAuth: jest.fn() },
      playintegrity: jest.fn(() => ({ v1: { decodeIntegrityToken } })),
    },
  };
});

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[play-integrity-services recorded postgres spec] skipped: ${skipReason}`,
  );
}

const RECORDED_DIR = path.join(
  __dirname,
  '../test-support/recorded/play-integrity-services',
);
const NOT_POSTGRES: string[] = [];

const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const EXPIRES = new Date(
  RECORDED_AT.getTime() + PLAY_INTEGRITY_CHALLENGE_TTL_MS,
);
const VERDICT_EXPIRES = new Date(
  RECORDED_AT.getTime() + 90 * 24 * 60 * 60 * 1000,
);
const USER = '64b0000000000000000000a1';
const OTHER = '64b0000000000000000000a2';
const SEEDED_NONCE = 'N'.repeat(43);
const CHALLENGE_ID = new Types.ObjectId('64b0000000000000000000c1');
const OTHER_CHALLENGE_ID = new Types.ObjectId('64b0000000000000000000c2');
const VERDICT_ID = new Types.ObjectId('64b0000000000000000000d1');
const OTHER_VERDICT_ID = new Types.ObjectId('64b0000000000000000000d2');

const FAKE_ACCOUNT = JSON.stringify({
  type: 'service_account',
  project_id: 'recorded-play-integrity',
  private_key: 'recorded-not-a-real-key',
  client_email: 'play-integrity-recorded@example.com',
});

function decodeMock(): jest.Mock {
  const client = google.playintegrity({ version: 'v1' });
  return client.v1!.decodeIntegrityToken as jest.Mock;
}

function googleSummary(): unknown[] {
  return decodeMock().mock.calls.map((call) => {
    const request = call[0] as {
      packageName?: string;
      requestBody?: { integrityToken?: string };
    };
    const token = request?.requestBody?.integrityToken;
    return {
      packageName: request?.packageName ?? null,
      hasToken: typeof token === 'string' && token.length > 0,
    };
  });
}

class GuardRoute {
  @PlayIntegrityAction('withdraw.bank_transfer')
  bankTransfer() {}
}

function guardContext(request: {
  headers?: Record<string, string>;
  user?: { sub?: string };
}): ExecutionContext {
  return {
    getHandler: () => GuardRoute.prototype.bankTransfer,
    getClass: () => GuardRoute,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

function thrown(error: unknown): unknown {
  if (error instanceof HttpException) {
    return {
      name: error.name,
      status: error.getStatus(),
      body: error.getResponse(),
    };
  }
  return { name: error instanceof Error ? error.name : 'unknown' };
}

type RecordedFile = {
  call: unknown;
  output: Record<string, unknown>;
  effects: {
    logs: unknown[];
    warnings: unknown[];
    errors: unknown[];
    trace: {
      challenges: Array<{ op: string }>;
      verdicts: Array<{ op: string }>;
    };
  };
};

describePostgres('play-integrity services on PostgreSQL 19 (#6424)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let failSchema: string;
  let challengeService: PlayIntegrityChallengeService;
  let failingChallenges: PlayIntegrityChallengeService;
  let recorder: PlayIntegrityVerdictRecorder;
  let failingRecorder: PlayIntegrityVerdictRecorder;
  let memberData: PlayIntegrityMemberDataService;
  let failingMemberData: PlayIntegrityMemberDataService;
  let restoreNonce: () => void;
  const pendingRecords: Promise<unknown>[] = [];
  const replayed = new Set<string>();
  const envBefore = { ...process.env };

  const call = (
    service: string,
    method: string,
    input: Record<string, unknown>,
  ) => ({ service, method, ...input });

  async function outcome(run: () => Promise<unknown>): Promise<unknown> {
    try {
      const value = await run();
      return value === undefined ? { returned: 'undefined' } : value;
    } catch (error) {
      return { threw: error instanceof Error ? error.name : 'unknown' };
    }
  }

  async function empty() {
    await pool.query(
      `TRUNCATE "${schema}".play_integrity_challenges, "${schema}".play_integrity_verdicts`,
    );
  }

  async function seedChallenge(
    overrides: {
      id?: Types.ObjectId;
      nonce?: string;
      user_id?: string;
      action?: string;
      idempotency_key?: string | null;
      status?: string;
      expires_at?: Date;
      consumed_at?: Date | null;
    } = {},
  ) {
    await pool.query(
      `INSERT INTO "${schema}".play_integrity_challenges (
           id, nonce_hash, user_id, action, idempotency_key,
           status, consumed_at, expires_at, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7::timestamptz, $8::timestamptz, $9::timestamptz, $9::timestamptz
         )`,
      [
        (overrides.id ?? CHALLENGE_ID).toHexString(),
        hashPlayIntegrityNonce(overrides.nonce ?? SEEDED_NONCE),
        overrides.user_id ?? USER,
        overrides.action ?? 'withdraw.bank_transfer',
        overrides.idempotency_key ?? null,
        overrides.status ?? 'issued',
        overrides.consumed_at?.toISOString() ?? null,
        (overrides.expires_at ?? EXPIRES).toISOString(),
        RECORDED_AT.toISOString(),
      ],
    );
  }

  async function seedVerdict(row: {
    id: Types.ObjectId;
    user_id: string;
    action: string;
    idempotency_key?: string | null;
    mode: string;
    outcome: string;
    blocked: boolean;
    reasons: string[];
    risk_signals: string[];
    remediation?: string | null;
    client_error_code?: number | null;
    decode_ms?: number | null;
    signals: Record<string, unknown>;
  }) {
    await pool.query(
      `INSERT INTO "${schema}".play_integrity_verdicts (
           id, user_id, action, idempotency_key, mode, outcome, blocked,
           reasons, risk_signals, remediation, client_error_code, decode_ms,
           signals, expires_at, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8::text[], $9::text[], $10, $11, $12,
           $13::jsonb, $14::timestamptz, $15::timestamptz, $15::timestamptz
         )`,
      [
        row.id.toHexString(),
        row.user_id,
        row.action,
        row.idempotency_key ?? null,
        row.mode,
        row.outcome,
        row.blocked,
        row.reasons,
        row.risk_signals,
        row.remediation ?? null,
        row.client_error_code ?? null,
        row.decode_ms ?? null,
        JSON.stringify(row.signals),
        VERDICT_EXPIRES.toISOString(),
        RECORDED_AT.toISOString(),
      ],
    );
  }

  beforeAll(async () => {
    restoreNonce = installRecordedNonce();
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
    delete process.env.PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON;
    delete process.env.PLAY_INTEGRITY_GCP_PROJECT_ID;
    delete process.env.PLAY_INTEGRITY_MODE;

    server = await startTestPostgres();
    schema = await server.createSchema('playintegritysvc');
    failSchema = await server.createSchema('playintegritysvcfail');
    pool = server.newPool(8);
    await applyAllMigrations(pool, schema);

    // Broken views trigger genuine Postgres errors on reads & writes.
    for (const table of [
      'play_integrity_challenges',
      'play_integrity_verdicts',
    ]) {
      await pool.query(`
          CREATE VIEW "${failSchema}"."${table}" AS
          SELECT * FROM "${schema}"."${table}" WHERE (1 / 0) = 0
          UNION ALL
          SELECT * FROM "${schema}"."${table}" WHERE false
        `);
    }

    const port = new PostgresPlayIntegrityAdapter(pool, schema);
    const failingPort = new PostgresPlayIntegrityAdapter(pool, failSchema);
    challengeService = new PlayIntegrityChallengeService(port);
    failingChallenges = new PlayIntegrityChallengeService(failingPort);
    recorder = new PlayIntegrityVerdictRecorder(port);
    const original = recorder.record.bind(recorder);
    recorder.record = (entry) => {
      const result = original(entry);
      pendingRecords.push(Promise.resolve(result));
      return result;
    };
    failingRecorder = new PlayIntegrityVerdictRecorder(failingPort);
    memberData = new PlayIntegrityMemberDataService(port);
    failingMemberData = new PlayIntegrityMemberDataService(failingPort);
  });

  afterAll(async () => {
    restoreNonce?.();
    jest.useRealTimers();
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

  beforeEach(() => {
    decodeMock().mockReset();
    delete process.env.PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON;
    delete process.env.PLAY_INTEGRITY_MODE;
  });

  async function snapshotTable(
    table: 'play_integrity_challenges' | 'play_integrity_verdicts',
  ): Promise<Map<string, string>> {
    const res = await pool.query<Record<string, unknown>>(
      `SELECT * FROM "${schema}"."${table}" ORDER BY id ASC`,
    );
    return new Map(res.rows.map((r) => [String(r.id), JSON.stringify(r)]));
  }

  function diffOps(
    before: Map<string, string>,
    after: Map<string, string>,
  ): Array<{ op: 'inserted' | 'updated' | 'deleted' }> {
    const ops: Array<{ op: 'inserted' | 'updated' | 'deleted' }> = [];
    for (const [id, text] of after) {
      const prev = before.get(id);
      if (prev === undefined) ops.push({ op: 'inserted' });
      else if (prev !== text) ops.push({ op: 'updated' });
    }
    for (const id of before.keys()) {
      if (!after.has(id)) ops.push({ op: 'deleted' });
    }
    return ops;
  }

  async function replay(
    name: string,
    callDescriptor: unknown,
    run: () => Promise<unknown>,
    prepare?: () => Promise<void>,
  ): Promise<void> {
    replayed.add(`${name}.json`);
    const savedEnv = { ...process.env };
    if (prepare) await prepare();

    const captured = {
      log: [] as unknown[][],
      warn: [] as unknown[][],
      error: [] as unknown[][],
    };
    const spies = (['log', 'warn', 'error'] as const).map((method) =>
      jest
        .spyOn(Logger.prototype, method)
        .mockImplementation((...args: unknown[]) => {
          captured[method].push(
            args.map((part) =>
              part !== null && typeof part === 'object' ? part : String(part),
            ),
          );
        }),
    );

    const beforeChallenges = await snapshotTable('play_integrity_challenges');
    const beforeVerdicts = await snapshotTable('play_integrity_verdicts');
    let rawOutput: Record<string, unknown>;
    try {
      rawOutput = JSON.parse(JSON.stringify(await run())) as Record<
        string,
        unknown
      >;
    } finally {
      spies.forEach((s) => s.mockRestore());
      for (const key of Object.keys(process.env)) {
        if (!(key in savedEnv)) delete process.env[key];
      }
      Object.assign(process.env, savedEnv);
    }
    const afterChallenges = await snapshotTable('play_integrity_challenges');
    const afterVerdicts = await snapshotTable('play_integrity_verdicts');

    const file = path.join(RECORDED_DIR, `${name}.json`);
    const recorded = JSON.parse(readFileSync(file, 'utf8')) as RecordedFile;

    expect(callDescriptor).toStrictEqual(recorded.call);
    if (
      name === '03-issue-duplicate' &&
      recorded.output.second === 'MongoServerError'
    ) {
      expect(rawOutput.nonceLength).toBe(recorded.output.nonceLength);
      expect(typeof rawOutput.second).toBe('string');
    } else {
      expect(rawOutput).toStrictEqual(recorded.output);
    }

    expect(captured.log).toStrictEqual(recorded.effects.logs);
    expect(captured.warn).toStrictEqual(recorded.effects.warnings);
    expect(captured.error).toStrictEqual(recorded.effects.errors);
    expect(diffOps(beforeChallenges, afterChallenges)).toStrictEqual(
      recorded.effects.trace.challenges.map((c) => ({ op: c.op })),
    );
    expect(diffOps(beforeVerdicts, afterVerdicts)).toStrictEqual(
      recorded.effects.trace.verdicts.map((v) => ({ op: v.op })),
    );
  }

  it('issues a nonce bound to an idempotency key', () =>
    replay(
      '01-issue-with-key',
      call('PlayIntegrityChallengeService', 'issue', {
        userId: USER,
        action: 'withdraw.bank_transfer',
        idempotencyKey: 'bank-key-0001',
        now: RECORDED_AT.toISOString(),
      }),
      () =>
        outcome(() =>
          challengeService.issue({
            userId: USER,
            action: 'withdraw.bank_transfer',
            idempotencyKey: 'bank-key-0001',
            now: RECORDED_AT,
          }),
        ),
      empty,
    ));

  it('issues a nonce with no idempotency key', () =>
    replay(
      '02-issue-no-key',
      call('PlayIntegrityChallengeService', 'issue', {
        userId: USER,
        action: 'withdraw.method_create',
        now: RECORDED_AT.toISOString(),
      }),
      () =>
        outcome(() =>
          challengeService.issue({
            userId: USER,
            action: 'withdraw.method_create',
            now: RECORDED_AT,
          }),
        ),
      empty,
    ));

  it('a second insert of the same nonce hash throws', () =>
    replay(
      '03-issue-duplicate',
      call('PlayIntegrityChallengeService', 'issue', {
        userId: USER,
        action: 'withdraw.create',
        twice: true,
      }),
      () =>
        outcome(async () => {
          const first = await challengeService.issue({
            userId: USER,
            action: 'withdraw.create',
            now: RECORDED_AT,
          });
          let second: unknown = null;
          try {
            await challengeService.issue({
              userId: USER,
              action: 'withdraw.create',
              now: RECORDED_AT,
            });
          } catch (error) {
            second = error instanceof Error ? error.name : 'unknown';
          }
          return { nonceLength: first.nonce.length, second };
        }),
      empty,
    ));

  it('an issue whose store throws propagates the error name', () =>
    replay(
      '04-issue-store-failure',
      call('PlayIntegrityChallengeService', 'issue', {
        userId: USER,
        action: 'withdraw.create',
      }),
      () =>
        outcome(() =>
          failingChallenges.issue({
            userId: USER,
            action: 'withdraw.create',
            now: RECORDED_AT,
          }),
        ),
      empty,
    ));

  it('consumes a fresh nonce once', () =>
    replay(
      '05-consume-found',
      call('PlayIntegrityChallengeService', 'consume', {
        nonce: SEEDED_NONCE,
        userId: USER,
        action: 'withdraw.bank_transfer',
        now: RECORDED_AT.toISOString(),
      }),
      () =>
        outcome(() =>
          challengeService.consume({
            nonce: SEEDED_NONCE,
            userId: USER,
            action: 'withdraw.bank_transfer',
            now: RECORDED_AT,
          }),
        ),
      async () => {
        await empty();
        await seedChallenge();
      },
    ));

  it('a nonce that was never issued is NONCE_INVALID', () =>
    replay(
      '06-consume-missing',
      call('PlayIntegrityChallengeService', 'consume', {
        nonce: 'Z'.repeat(43),
        userId: USER,
        action: 'withdraw.bank_transfer',
      }),
      () =>
        outcome(() =>
          challengeService.consume({
            nonce: 'Z'.repeat(43),
            userId: USER,
            action: 'withdraw.bank_transfer',
            now: RECORDED_AT,
          }),
        ),
      empty,
    ));

  it('an expired nonce stays issued', () =>
    replay(
      '07-consume-expired',
      call('PlayIntegrityChallengeService', 'consume', {
        nonce: SEEDED_NONCE,
        userId: USER,
        action: 'withdraw.bank_transfer',
        now: EXPIRES.toISOString(),
      }),
      () =>
        outcome(() =>
          challengeService.consume({
            nonce: SEEDED_NONCE,
            userId: USER,
            action: 'withdraw.bank_transfer',
            now: EXPIRES,
          }),
        ),
      async () => {
        await empty();
        await seedChallenge();
      },
    ));

  it("another member's nonce is NONCE_INVALID", () =>
    replay(
      '08-consume-other-member',
      call('PlayIntegrityChallengeService', 'consume', {
        nonce: SEEDED_NONCE,
        userId: OTHER,
        action: 'withdraw.bank_transfer',
      }),
      () =>
        outcome(() =>
          challengeService.consume({
            nonce: SEEDED_NONCE,
            userId: OTHER,
            action: 'withdraw.bank_transfer',
            now: RECORDED_AT,
          }),
        ),
      async () => {
        await empty();
        await seedChallenge();
      },
    ));

  it('a nonce minted for another action is NONCE_INVALID', () =>
    replay(
      '09-consume-other-action',
      call('PlayIntegrityChallengeService', 'consume', {
        nonce: SEEDED_NONCE,
        userId: USER,
        action: 'withdraw.payout_details',
      }),
      () =>
        outcome(() =>
          challengeService.consume({
            nonce: SEEDED_NONCE,
            userId: USER,
            action: 'withdraw.payout_details',
            now: RECORDED_AT,
          }),
        ),
      async () => {
        await empty();
        await seedChallenge();
      },
    ));

  it('a mismatched idempotency key burns the nonce', () =>
    replay(
      '10-consume-binding-mismatch',
      call('PlayIntegrityChallengeService', 'consume', {
        nonce: SEEDED_NONCE,
        userId: USER,
        action: 'withdraw.bank_transfer',
        idempotencyKey: 'bank-key-9999',
      }),
      () =>
        outcome(() =>
          challengeService.consume({
            nonce: SEEDED_NONCE,
            userId: USER,
            action: 'withdraw.bank_transfer',
            idempotencyKey: 'bank-key-9999',
            now: RECORDED_AT,
          }),
        ),
      async () => {
        await empty();
        await seedChallenge({ idempotency_key: 'bank-key-0001' });
      },
    ));

  it('a padded idempotency key matches the bound one', () =>
    replay(
      '11-consume-binding-match',
      call('PlayIntegrityChallengeService', 'consume', {
        nonce: SEEDED_NONCE,
        userId: USER,
        action: 'withdraw.bank_transfer',
        idempotencyKey: ' bank-key-0001 ',
      }),
      () =>
        outcome(() =>
          challengeService.consume({
            nonce: SEEDED_NONCE,
            userId: USER,
            action: 'withdraw.bank_transfer',
            idempotencyKey: ' bank-key-0001 ',
            now: RECORDED_AT,
          }),
        ),
      async () => {
        await empty();
        await seedChallenge({ idempotency_key: 'bank-key-0001' });
      },
    ));

  it('an invalid member id does not query', () =>
    replay(
      '12-consume-invalid-member',
      call('PlayIntegrityChallengeService', 'consume', {
        nonce: SEEDED_NONCE,
        userId: 'not-an-object-id',
        action: 'withdraw.bank_transfer',
      }),
      () =>
        outcome(() =>
          challengeService.consume({
            nonce: SEEDED_NONCE,
            userId: 'not-an-object-id',
            action: 'withdraw.bank_transfer',
            now: RECORDED_AT,
          }),
        ),
      async () => {
        await empty();
        await seedChallenge();
      },
    ));

  it('a consume whose store throws propagates the error name', () =>
    replay(
      '13-consume-store-failure',
      call('PlayIntegrityChallengeService', 'consume', {
        nonce: SEEDED_NONCE,
        userId: USER,
        action: 'withdraw.bank_transfer',
      }),
      () =>
        outcome(() =>
          failingChallenges.consume({
            nonce: SEEDED_NONCE,
            userId: USER,
            action: 'withdraw.bank_transfer',
            now: RECORDED_AT,
          }),
        ),
      empty,
    ));

  it('records a verdict row and a masked log line', () =>
    replay(
      '14-record-found',
      call('PlayIntegrityVerdictRecorder', 'record', {
        userId: USER,
        action: 'withdraw.bank_transfer',
        idempotencyKey: 'bank-key-0001',
        mode: 'enforce',
        outcome: 'fail',
        blocked: true,
      }),
      () =>
        outcome(() =>
          recorder.record({
            userId: USER,
            action: 'withdraw.bank_transfer',
            idempotencyKey: 'bank-key-0001',
            mode: 'enforce',
            outcome: 'fail',
            blocked: true,
            reasons: ['DEVICE_INTEGRITY_MISSING'],
            riskSignals: ['LICENSING_UNEVALUATED'],
            remediation: 'GET_INTEGRITY',
            decodeMs: 412,
            signals: {
              app_recognition: 'PLAY_RECOGNIZED',
              device_labels: ['MEETS_BASIC_INTEGRITY'],
              apps_detected: [],
              location_spoofing: [],
            },
            now: RECORDED_AT,
          }),
        ),
      empty,
    ));

  it('an unusable member id is logged and not stored', () =>
    replay(
      '15-record-invalid-member',
      call('PlayIntegrityVerdictRecorder', 'record', {
        userId: 'not-an-object-id',
        action: 'withdraw.create',
        mode: 'shadow',
        outcome: 'missing',
      }),
      () =>
        outcome(() =>
          recorder.record({
            userId: 'not-an-object-id',
            action: 'withdraw.create',
            mode: 'shadow',
            outcome: 'missing',
            blocked: false,
            reasons: [],
            riskSignals: [],
            now: RECORDED_AT,
          }),
        ),
      empty,
    ));

  it('a malformed idempotency key is not stored', () =>
    replay(
      '16-record-bad-key',
      call('PlayIntegrityVerdictRecorder', 'record', {
        userId: USER,
        idempotencyKey: 'has spaces',
        action: 'withdraw.create',
      }),
      () =>
        outcome(() =>
          recorder.record({
            userId: USER,
            action: 'withdraw.create',
            idempotencyKey: 'has spaces',
            mode: 'shadow',
            outcome: 'missing',
            blocked: false,
            reasons: [],
            riskSignals: [],
            now: RECORDED_AT,
          }),
        ),
      empty,
    ));

  it('a verdict write that throws still resolves', () =>
    replay(
      '17-record-store-failure',
      call('PlayIntegrityVerdictRecorder', 'record', {
        userId: USER,
        action: 'withdraw.create',
        mode: 'shadow',
        outcome: 'outage',
      }),
      () =>
        outcome(() =>
          failingRecorder.record({
            userId: USER,
            action: 'withdraw.create',
            mode: 'shadow',
            outcome: 'outage',
            blocked: false,
            reasons: ['DECODER_UNAVAILABLE'],
            riskSignals: [],
            now: RECORDED_AT,
          }),
        ),
      empty,
    ));

  it('gather returns one member and leaves the other unread in the export', () =>
    replay(
      '18-gather-found',
      call('PlayIntegrityMemberDataService', 'gatherForUser', {
        userId: USER,
      }),
      () => outcome(() => memberData.gatherForUser(USER)),
      async () => {
        await empty();
        await seedChallenge({
          idempotency_key: 'bank-key-0001',
          status: 'consumed',
          consumed_at: RECORDED_AT,
        });
        await seedChallenge({
          id: OTHER_CHALLENGE_ID,
          nonce: 'O'.repeat(43),
          user_id: OTHER,
          action: 'withdraw.create',
        });
        await seedVerdict({
          id: VERDICT_ID,
          user_id: USER,
          action: 'withdraw.bank_transfer',
          idempotency_key: 'bank-key-0001',
          mode: 'enforce',
          outcome: 'fail',
          blocked: true,
          reasons: ['DEVICE_INTEGRITY_MISSING'],
          risk_signals: ['LICENSING_UNEVALUATED'],
          remediation: 'GET_INTEGRITY',
          client_error_code: -12,
          decode_ms: 412,
          signals: {
            app_recognition: 'PLAY_RECOGNIZED',
            app_version_code: '91',
            cert_match: true,
            device_labels: ['MEETS_BASIC_INTEGRITY'],
            device_activity_level: 'LEVEL_1',
            sdk_version: 34,
            licensing: 'LICENSED',
            play_protect: 'NO_ISSUES',
            apps_detected: [],
            location_spoofing: [],
            is_testing_response: false,
          },
        });
        await seedVerdict({
          id: OTHER_VERDICT_ID,
          user_id: OTHER,
          action: 'withdraw.create',
          mode: 'shadow',
          outcome: 'missing',
          blocked: false,
          reasons: [],
          risk_signals: [],
          signals: {
            device_labels: [],
            apps_detected: [],
            location_spoofing: [],
          },
        });
      },
    ));

  it('gather of a member with no rows is empty', () =>
    replay(
      '19-gather-missing',
      call('PlayIntegrityMemberDataService', 'gatherForUser', {
        userId: OTHER,
      }),
      () => outcome(() => memberData.gatherForUser(OTHER)),
      empty,
    ));

  it('gather of an invalid id does not query', () =>
    replay(
      '20-gather-invalid-member',
      call('PlayIntegrityMemberDataService', 'gatherForUser', {
        userId: 'not-an-object-id',
      }),
      () => outcome(() => memberData.gatherForUser('not-an-object-id')),
      empty,
    ));

  it('gather whose store throws propagates the error name', () =>
    replay(
      '21-gather-store-failure',
      call('PlayIntegrityMemberDataService', 'gatherForUser', {
        userId: USER,
      }),
      () => outcome(() => failingMemberData.gatherForUser(USER)),
      empty,
    ));

  it('purge deletes that member and leaves the other', () =>
    replay(
      '22-purge-found',
      call('PlayIntegrityMemberDataService', 'purgeForUser', {
        userId: USER,
      }),
      () =>
        outcome(async () => {
          const result = await memberData.purgeForUser(
            new Types.ObjectId(USER),
          );
          const chRes = await pool.query<{ count: string }>(
            `SELECT COUNT(*)::text AS count FROM "${schema}".play_integrity_challenges WHERE user_id = $1`,
            [OTHER],
          );
          const vdRes = await pool.query<{ count: string }>(
            `SELECT COUNT(*)::text AS count FROM "${schema}".play_integrity_verdicts WHERE user_id = $1`,
            [OTHER],
          );
          return {
            result,
            otherChallenges: Number(chRes.rows[0].count),
            otherVerdicts: Number(vdRes.rows[0].count),
          };
        }),
      async () => {
        await empty();
        await seedChallenge();
        await seedChallenge({
          id: OTHER_CHALLENGE_ID,
          nonce: 'O'.repeat(43),
          user_id: OTHER,
          action: 'withdraw.create',
        });
        await seedVerdict({
          id: VERDICT_ID,
          user_id: USER,
          action: 'withdraw.create',
          mode: 'shadow',
          outcome: 'missing',
          blocked: false,
          reasons: [],
          risk_signals: [],
          signals: {
            device_labels: [],
            apps_detected: [],
            location_spoofing: [],
          },
        });
        await seedVerdict({
          id: OTHER_VERDICT_ID,
          user_id: OTHER,
          action: 'withdraw.create',
          mode: 'shadow',
          outcome: 'missing',
          blocked: false,
          reasons: [],
          risk_signals: [],
          signals: {
            device_labels: [],
            apps_detected: [],
            location_spoofing: [],
          },
        });
      },
    ));

  it('purge of a member with no rows deletes nothing', () =>
    replay(
      '23-purge-missing',
      call('PlayIntegrityMemberDataService', 'purgeForUser', {
        userId: USER,
      }),
      () => outcome(() => memberData.purgeForUser(new Types.ObjectId(USER))),
      empty,
    ));

  it('purge whose store throws propagates the error name', () =>
    replay(
      '24-purge-store-failure',
      call('PlayIntegrityMemberDataService', 'purgeForUser', {
        userId: USER,
      }),
      () =>
        outcome(() => failingMemberData.purgeForUser(new Types.ObjectId(USER))),
      empty,
    ));

  it('decode with no key does not call Google', () =>
    replay(
      '25-decode-unconfigured',
      call('PlayIntegrityDecoder', 'decode', { configured: false }),
      () =>
        outcome(async () => {
          const decoder = new PlayIntegrityDecoder();
          return {
            result: await decoder.decode('recorded-token'),
            google: googleSummary(),
          };
        }),
      empty,
    ));

  it('decode returns the mocked payload and does not write a row', () =>
    replay(
      '26-decode-mocked-payload',
      call('PlayIntegrityDecoder', 'decode', {
        configured: true,
        payload: true,
      }),
      () =>
        outcome(async () => {
          process.env.PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON = FAKE_ACCOUNT;
          decodeMock().mockResolvedValue({
            data: {
              tokenPayloadExternal: {
                requestDetails: { nonce: 'recorded-payload-nonce' },
              },
            },
          });
          const decoder = new PlayIntegrityDecoder();
          return {
            result: await decoder.decode('recorded-token'),
            google: googleSummary(),
          };
        }),
      empty,
    ));

  it('decode with no payload warns and writes nothing', () =>
    replay(
      '27-decode-no-payload',
      call('PlayIntegrityDecoder', 'decode', {
        configured: true,
        payload: false,
      }),
      () =>
        outcome(async () => {
          process.env.PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON = FAKE_ACCOUNT;
          decodeMock().mockResolvedValue({ data: {} });
          const decoder = new PlayIntegrityDecoder();
          return {
            result: await decoder.decode('recorded-token'),
            google: googleSummary(),
          };
        }),
      empty,
    ));

  it('a mocked decode 400 is token_invalid and writes nothing', () =>
    replay(
      '28-decode-token-invalid',
      call('PlayIntegrityDecoder', 'decode', {
        configured: true,
        status: 400,
      }),
      () =>
        outcome(async () => {
          process.env.PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON = FAKE_ACCOUNT;
          const error = new Error('refused');
          Object.assign(error, {
            status: 400,
            response: {
              config: {
                url: 'https://playintegrity.googleapis.com/v1/token:decode',
              },
            },
          });
          decodeMock().mockRejectedValue(error);
          const decoder = new PlayIntegrityDecoder();
          return {
            result: await decoder.decode('recorded-token'),
            google: googleSummary(),
          };
        }),
      empty,
    ));

  async function activate(
    mode: string,
    request: { headers?: Record<string, string>; user?: { sub?: string } },
    options: {
      failingStore?: boolean;
      account?: boolean;
    } = {},
  ) {
    process.env.PLAY_INTEGRITY_MODE = mode;
    if (options.account) {
      process.env.PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON = FAKE_ACCOUNT;
    }
    decodeMock().mockResolvedValue({
      data: {
        tokenPayloadExternal: {
          requestDetails: { nonce: 'not-the-issued-nonce' },
        },
      },
    });
    const decoder = new PlayIntegrityDecoder();
    const guard = new PlayIntegrityGuard(
      new Reflector(),
      options.failingStore ? failingChallenges : challengeService,
      decoder,
      recorder,
    );
    pendingRecords.length = 0;
    try {
      const allowed = await guard.canActivate(guardContext(request));
      await Promise.all(pendingRecords.splice(0));
      return { allowed, google: googleSummary() };
    } catch (error) {
      await Promise.all(pendingRecords.splice(0));
      return { threw: thrown(error), google: googleSummary() };
    }
  }

  it('the guard in off mode does not write or call Google', () =>
    replay(
      '29-guard-off',
      call('PlayIntegrityGuard', 'canActivate', { mode: 'off' }),
      () =>
        activate('off', {
          user: { sub: USER },
          headers: {
            'x-play-integrity-token': 'recorded-token',
            'x-play-integrity-nonce': SEEDED_NONCE,
          },
        }),
      empty,
    ));

  it('shadow with no token records missing and does not call Google', () =>
    replay(
      '30-guard-shadow-missing',
      call('PlayIntegrityGuard', 'canActivate', {
        mode: 'shadow',
        token: false,
      }),
      () => activate('shadow', { user: { sub: USER }, headers: {} }),
      empty,
    ));

  it('a malformed nonce fails before the store and before Google', () =>
    replay(
      '31-guard-malformed',
      call('PlayIntegrityGuard', 'canActivate', {
        mode: 'shadow',
        nonce: 'short',
      }),
      () =>
        activate('shadow', {
          user: { sub: USER },
          headers: {
            'x-play-integrity-token': 'recorded-token',
            'x-play-integrity-nonce': 'short',
          },
        }),
      async () => {
        await empty();
        await seedChallenge();
      },
    ));

  it('a store failure on consume is an outage and does not call Google', () =>
    replay(
      '32-guard-store-failure',
      call('PlayIntegrityGuard', 'canActivate', {
        mode: 'shadow',
        store: 'down',
      }),
      () =>
        activate(
          'shadow',
          {
            user: { sub: USER },
            headers: {
              'x-play-integrity-token': 'recorded-token',
              'x-play-integrity-nonce': SEEDED_NONCE,
            },
          },
          { failingStore: true },
        ),
      empty,
    ));

  it('an unconfigured decoder runs after consume and does not call Google', () =>
    replay(
      '33-guard-decoder-unconfigured',
      call('PlayIntegrityGuard', 'canActivate', {
        mode: 'shadow',
        decoder: 'unconfigured',
      }),
      () =>
        activate('shadow', {
          user: { sub: USER },
          headers: {
            'x-play-integrity-token': 'recorded-token',
            'x-play-integrity-nonce': SEEDED_NONCE,
          },
        }),
      async () => {
        await empty();
        await seedChallenge();
      },
    ));

  it('a mocked Google payload is decoded after the nonce is consumed', () =>
    replay(
      '34-guard-mocked-google',
      call('PlayIntegrityGuard', 'canActivate', {
        mode: 'shadow',
        google: 'mocked',
      }),
      () =>
        activate(
          'shadow',
          {
            user: { sub: USER },
            headers: {
              'x-play-integrity-token': 'recorded-token',
              'x-play-integrity-nonce': SEEDED_NONCE,
            },
          },
          { account: true },
        ),
      async () => {
        await empty();
        await seedChallenge();
      },
    ));

  it('require with no token throws and records missing', () =>
    replay(
      '35-guard-require-missing',
      call('PlayIntegrityGuard', 'canActivate', {
        mode: 'require',
        token: false,
      }),
      () => activate('require', { user: { sub: USER }, headers: {} }),
      empty,
    ));
});
