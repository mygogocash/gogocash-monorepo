import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { HttpException } from '@nestjs/common';
import { Types } from 'mongoose';

import { PostgresUserReadAdapter } from 'src/user/user-read.postgres.adapter';
import { pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import { Lease, LeasePort } from 'src/data-access/lease.port';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import type { EffectSource } from 'src/test-support/recorded-response';

import { QuestPrizeConfirmationService } from './quest-prize-confirmation.service';
import { PostgresQuestProvisionalScoreBoardAdapter } from './quest-provisional-score.board.postgres.adapter';
import { QuestProvisionalScoreCoordinator } from './quest-provisional-score.coordinator';
import { PostgresQuestProvisionalScoreEngineAdapter } from './quest-provisional-score.engine.postgres.adapter';
import { TRACKED_PENDING_POLICY } from './quest-provisional-score.policy';
import { PostgresQuestProvisionalScoreQueueAdapter } from './quest-provisional-score.queue.postgres.adapter';
import { QuestProvisionalScoreReadService } from './quest-provisional-score.read.service';
import { QuestProvisionalScoreService } from './quest-provisional-score.service';
import { QuestProvisionalScoreWorker } from './quest-provisional-score.worker';
import {
  clearQuestScorePgTables,
  insertConversionRow,
  insertJobRow,
  insertLeaseRow,
  insertProjectionRow,
  insertQuestRow,
  insertStateRow,
  insertUserRow,
  listRecordedStepNames,
  loggerCaptureEffect,
  pgRowChanges,
  readRecordedStep,
  startQuestScorePg,
  type QuestScorePgContext,
} from './testing/quest-provisional-score.recorded.postgres.kit';

const UUID_KEY = '__questScoreP5ReadPgUuid';

jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomUUID: () => {
      const slot = globalThis as { [UUID_KEY]?: number };
      slot[UUID_KEY] = (slot[UUID_KEY] ?? 0) + 1;
      return `00000000-0000-4000-8000-${String(slot[UUID_KEY]).padStart(12, '0')}`;
    },
  };
});

jest.mock('crypto', () => {
  const actual = jest.requireActual<typeof import('crypto')>('crypto');
  return {
    ...actual,
    randomUUID: () => {
      const slot = globalThis as { [UUID_KEY]?: number };
      slot[UUID_KEY] = (slot[UUID_KEY] ?? 0) + 1;
      return `00000000-0000-4000-8000-${String(slot[UUID_KEY]).padStart(12, '0')}`;
    },
  };
});

const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const WINDOW_START = new Date('2026-11-01T00:00:00.000Z');
const WINDOW_END = new Date('2026-11-20T00:00:00.000Z');
const GRACE_END = new Date('2026-11-25T00:00:00.000Z');
const FROZEN_AT = new Date('2026-11-14T00:00:00.000Z');
const CONVERSION_AT = new Date('2026-11-10T05:00:00.000Z');
const HOUR = 3_600_000;

const Q = '6403a5010000000000000001';
const Q_OTHER = '6403a5010000000000000002';
const Q_UNKNOWN = '6403a5010000000000000063';
const GHOST = '6403a50200000000000000fe';

const GAP_SCAN_LEASE_KEY = 'quest-provisional-score:gap-scan:v1';
const POINT_GAP_SCAN_LEASE_KEY = 'quest-provisional-score:point-gap-scan:v1';
const RECONCILIATION_LEASE_KEY =
  'quest-provisional-score:authoritative-reconciliation:v1';
const OTHER_LEASE_KEY = 'quest-provisional-score:decoy-lease:v1';

const TRACKED_ENV_KEYS = [
  'QUEST_PROVISIONAL_SCORE_MODE',
  'QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED',
  'QUEST_PROVISIONAL_SCORE_QUEST_IDS',
] as const;

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/quest-provisional-score-p5-read',
);

const oid = (hex: string): Types.ObjectId => new Types.ObjectId(hex);
const hex24 = (group: number, n: number): string =>
  `6403a5${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(16, '0')}`;
const userHex = (n: number): string => hex24(2, n);
const conversionHex = (n: number): string => hex24(3, n);
const projectionId = (n: number): Types.ObjectId => oid(hex24(4, n));
const jobId = (n: number): Types.ObjectId => oid(hex24(5, n));
const leaseId = (n: number): Types.ObjectId => oid(hex24(6, n));
const stateId = (n: number): Types.ObjectId => oid(hex24(7, n));
const ago = (ms: number): Date => new Date(RECORDED_AT.getTime() - ms);
const later = (ms: number): Date => new Date(RECORDED_AT.getTime() + ms);

function resetUuids(): void {
  (globalThis as { [UUID_KEY]?: number })[UUID_KEY] = 0;
  if (!String(randomUUID()).startsWith('00000000-0000-4000-8000-')) {
    throw new Error('randomUUID is not pinned');
  }
  (globalThis as { [UUID_KEY]?: number })[UUID_KEY] = 0;
}

function setEnvKey(key: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}

function scoreEnv(options: {
  mode?: string;
  consumer?: boolean;
  ids?: readonly string[];
  rawIds?: string;
}): void {
  setEnvKey('QUEST_PROVISIONAL_SCORE_MODE', options.mode);
  setEnvKey(
    'QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED',
    options.consumer === undefined ? undefined : String(options.consumer),
  );
  setEnvKey(
    'QUEST_PROVISIONAL_SCORE_QUEST_IDS',
    options.rawIds ?? (options.ids ? options.ids.join(',') : undefined),
  );
}

function freezeClock(now: Date = RECORDED_AT): void {
  jest.useFakeTimers({
    now,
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
}

function wirePlain(value: unknown): unknown {
  if (value instanceof Types.ObjectId) {
    return { $oid: value.toHexString() };
  }
  if (value instanceof Date) {
    return { $date: value.toISOString() };
  }
  if (Array.isArray(value)) {
    return value.map(wirePlain);
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      if (val !== undefined) out[key] = wirePlain(val);
    }
    return out;
  }
  return value;
}

const HEX64_RE = /^[a-f0-9]{64}$/;

function maskSha256(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskSha256);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      out[key] = maskSha256(val);
    }
    return out;
  }
  if (typeof value === 'string' && HEX64_RE.test(value)) {
    return `<sha256 ${value.slice(0, 8)}>`;
  }
  return value;
}

class PgTestLeaseAdapter extends LeasePort {
  constructor(private readonly ctx: QuestScorePgContext) {
    super();
  }

  async acquire(key: string, ttlMs: number): Promise<Lease | null> {
    const table = pgTable('quest_provisional_score_leases', this.ctx.schema);
    const idHex = new Types.ObjectId().toHexString();
    const ownerToken = randomUUID();
    const ttlInterval = `${Math.max(1, Math.trunc(ttlMs))} milliseconds`;
    const nowIso = new Date().toISOString();
    const rows = await this.ctx.db.query<{ owner_token: string }>(pgSql`
      INSERT INTO ${table} (
        id, lease_key, owner_token,
        expires_at, expires_at_stored,
        last_completed_at_stored,
        created_at, updated_at
      ) VALUES (
        ${idHex}, ${key}, ${ownerToken},
        clock_timestamp() + ${ttlInterval}::interval, true,
        false,
        clock_timestamp(), ${nowIso}::timestamptz
      )
      ON CONFLICT (lease_key) DO UPDATE SET
        owner_token = EXCLUDED.owner_token,
        expires_at = clock_timestamp() + ${ttlInterval}::interval,
        expires_at_stored = true,
        created_at = clock_timestamp(),
        updated_at = ${nowIso}::timestamptz
      WHERE ${table}.expires_at <= clock_timestamp()
         OR ${table}.expires_at IS NULL
      RETURNING owner_token
    `);
    return rows.length > 0 ? new Lease(key, ownerToken, ttlMs) : null;
  }

  async renew(lease: Lease, ttlMs: number): Promise<boolean> {
    const table = pgTable('quest_provisional_score_leases', this.ctx.schema);
    const ttlInterval = `${Math.max(1, Math.trunc(ttlMs))} milliseconds`;
    const nowIso = new Date().toISOString();
    const count = await this.ctx.db.execute(pgSql`
      UPDATE ${table}
      SET expires_at = clock_timestamp() + ${ttlInterval}::interval,
          expires_at_stored = true,
          updated_at = ${nowIso}::timestamptz
      WHERE lease_key = ${lease.key} AND owner_token = ${lease.ownerToken}
    `);
    return count > 0;
  }

  async release(lease: Lease): Promise<boolean> {
    const table = pgTable('quest_provisional_score_leases', this.ctx.schema);
    const nowIso = new Date().toISOString();
    const count = await this.ctx.db.execute(pgSql`
      UPDATE ${table}
      SET expires_at = clock_timestamp(),
          expires_at_stored = true,
          updated_at = ${nowIso}::timestamptz
      WHERE lease_key = ${lease.key} AND owner_token = ${lease.ownerToken}
    `);
    return count > 0;
  }

  async assertHeld(): Promise<void> {}
  async assertInRun(): Promise<void> {}
  async storageReady(): Promise<boolean> {
    return true;
  }
}

type Row = Record<string, unknown>;

const suite = postgresTestSkipReason() ? describe.skip : describe;

suite(
  '#6403 Part 5: QuestProvisionalScoreReadService + Board PG19 recorded parity suite',
  () => {
    jest.setTimeout(180_000);

    let ctx: QuestScorePgContext;
    let board: PostgresQuestProvisionalScoreBoardAdapter;
    let queue: PostgresQuestProvisionalScoreQueueAdapter;
    let engine: PostgresQuestProvisionalScoreEngineAdapter;
    let leases: PgTestLeaseAdapter;
    let read: QuestProvisionalScoreReadService;
    let prize: QuestPrizeConfirmationService;
    let coordinator: QuestProvisionalScoreCoordinator;
    let scoreService: QuestProvisionalScoreService;
    let worker: QuestProvisionalScoreWorker;

    const savedEnv = new Map<string, string | undefined>();
    const replayedNames = new Set<string>();

    const fxProvider = {
      async quoteToThb(currency: string, at: Date) {
        const upper = currency.trim().toUpperCase();
        if (upper === 'THB') {
          return { rate: 1, as_of: at, source: 'identity:THB' };
        }
        if (upper === 'USD') {
          return { rate: 35, as_of: at, source: 'stub:fx' };
        }
        return null;
      },
    };

    let effects: Record<string, EffectSource>;

    beforeAll(async () => {
      for (const key of TRACKED_ENV_KEYS) {
        savedEnv.set(key, process.env[key]);
        delete process.env[key];
      }
      ctx = await startQuestScorePg('qpsp5read');
      board = new PostgresQuestProvisionalScoreBoardAdapter(
        ctx.pool,
        ctx.schema,
      );
      queue = new PostgresQuestProvisionalScoreQueueAdapter(ctx.pool, {
        schema: ctx.schema,
      });
      engine = new PostgresQuestProvisionalScoreEngineAdapter(
        ctx.pool,
        ctx.schema,
      );
      const users = new PostgresUserReadAdapter(ctx.pool, ctx.schema);
      leases = new PgTestLeaseAdapter(ctx);
      read = new QuestProvisionalScoreReadService(board);
      prize = new QuestPrizeConfirmationService(read, queue);
      coordinator = new QuestProvisionalScoreCoordinator(
        queue,
        undefined,
        undefined,
        undefined,
        undefined,
        leases,
      );
      scoreService = new QuestProvisionalScoreService(
        engine,
        ctx.tx,
        fxProvider,
        coordinator,
        users,
      );
      worker = new QuestProvisionalScoreWorker(
        queue,
        ctx.tx,
        scoreService,
        coordinator,
      );

      const maskedChanges = (
        tableName: string,
        options: { omitVersion?: boolean } = {},
      ): EffectSource => {
        const inner = pgRowChanges(ctx, tableName, {
          omitInsertedId: true,
          omitVersion: options.omitVersion,
        });
        return {
          begin: () => inner.begin(),
          end: async () => maskSha256(await inner.end()),
        };
      };

      effects = {
        logs: loggerCaptureEffect({ format: 'text' }),
        jobs: maskedChanges('quest_provisional_score_jobs', {
          omitVersion: true,
        }),
        states: maskedChanges('quest_conversion_score_states'),
        events: maskedChanges('quest_conversion_score_events'),
        projections: maskedChanges('quest_user_score_projections'),
      };
    });

    beforeEach(() => {
      jest.restoreAllMocks();
      freezeClock(RECORDED_AT);
      resetUuids();
    });

    afterAll(async () => {
      jest.useRealTimers();
      for (const key of TRACKED_ENV_KEYS) {
        setEnvKey(key, savedEnv.get(key));
      }
      await ctx.close();
      const expected = listRecordedStepNames(RECORDINGS_DIR);
      expect([...replayedNames].sort()).toEqual(expected);
    });

    async function fresh(): Promise<void> {
      await clearQuestScorePgTables(ctx);
      for (const key of TRACKED_ENV_KEYS) delete process.env[key];
    }

    async function outcome(run: () => Promise<unknown>): Promise<unknown> {
      try {
        const value = await run();
        return {
          answered:
            value === undefined ? { $undefined: true } : wirePlain(value),
        };
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        return {
          thrown: {
            name: err.name,
            message: err.message,
            ...(error instanceof HttpException
              ? { status: error.getStatus() }
              : {}),
          },
        };
      }
    }

    function scoring(overrides: Row = {}): Row {
      return {
        policy: TRACKED_PENDING_POLICY,
        state: 'live',
        projection_version: 2,
        window_start_at: WINDOW_START,
        window_end_exclusive_at: WINDOW_END,
        arrival_grace_end_at: GRACE_END,
        frozen_at: null,
        ...overrides,
      };
    }

    function questDoc(hex: string, provisional: Row | null = scoring()): Row {
      return {
        _id: oid(hex),
        title: `Quest ${hex.slice(-4)}`,
        ...(provisional ? { provisional_scoring: provisional } : {}),
      };
    }

    function questWithout(
      hex: string,
      field: string,
      overrides: Row = {},
    ): Row {
      const provisional = scoring(overrides);
      delete provisional[field];
      return questDoc(hex, provisional);
    }

    function userDoc(
      hex: string,
      fields: Row = { username: `member-${hex.slice(-2)}` },
    ): Row {
      return {
        _id: oid(hex),
        id_firebase: `fb-${hex}`,
        country: 'TH',
        ...fields,
      };
    }

    function projectionDoc(n: number, fields: Row): Row {
      return {
        _id: projectionId(n),
        quest_id: oid(Q),
        projection_version: 2,
        conversion_points: 10 * n,
        merchant_bonus_points: n,
        threshold_bonus_points: 2 * n,
        referral_points: 3 * n,
        social_points: 4 * n,
        score: 100,
        active_merchant_ids: [77],
        source_high_water: `src-${n}`,
        point_source_high_water: `pt-${n}`,
        projected_at: ago(n * 60_000),
        createdAt: ago(HOUR),
        updatedAt: ago(HOUR),
        ...fields,
      };
    }

    function projectionWithout(n: number, field: string, fields: Row): Row {
      const row = projectionDoc(n, fields);
      delete row[field];
      return row;
    }

    function jobDoc(n: number, fields: Row): Row {
      return {
        _id: jobId(n),
        job_key: `job-${n}`,
        quest_id: oid(Q),
        conversion_id: oid(conversionHex(n)),
        source_payload_hash: `payload-${n}`,
        observed_at: CONVERSION_AT,
        source_authoritative: false,
        status: 'pending',
        attempts: 0,
        available_at: CONVERSION_AT,
        createdAt: ago(n * 60_000),
        updatedAt: ago(n * 60_000),
        ...fields,
      };
    }

    function jobWithout(n: number, field: string, fields: Row): Row {
      const row = jobDoc(n, fields);
      delete row[field];
      return row;
    }

    function leaseDoc(n: number, leaseKey: string, fields: Row = {}): Row {
      return {
        _id: leaseId(n),
        lease_key: leaseKey,
        owner_token: `owner-${n}`,
        expires_at: ago(HOUR),
        createdAt: ago(2 * HOUR),
        updatedAt: ago(2 * HOUR),
        ...fields,
      };
    }

    function conversionDoc(hex: string, fields: Row = {}): Row {
      return {
        _id: oid(hex),
        conversion_id: 9000 + Number.parseInt(hex.slice(-4), 16),
        source: 'involve',
        provider_account: 'default',
        provider_conversion_id: `prov-${hex.slice(-4)}`,
        offer_id: 1,
        merchant_id: 77,
        user_id: oid(userHex(1)),
        conversion_status: 'approved',
        datetime_conversion: CONVERSION_AT,
        currency: 'THB',
        sale_amount: 300,
        payout: 15,
        createdAt: CONVERSION_AT,
        updatedAt: CONVERSION_AT,
        ...fields,
      };
    }

    function stateDoc(n: number, fields: Row): Row {
      return {
        _id: stateId(n),
        quest_id: oid(Q),
        conversion_id: oid(conversionHex(n)),
        canonical_provider_identity: `involve:default:prov-${n}`,
        user_id: oid(userHex(3)),
        projection_version: 2,
        status: 'approved',
        classification: 'scored',
        reason: 'scored',
        score_active: true,
        frozen_score: 300,
        fx_currency: 'THB',
        fx_rate_to_thb: 1,
        fx_source: 'identity:THB',
        fx_as_of: CONVERSION_AT,
        source_payload_hash: `payload-${n}`,
        createdAt: ago(HOUR),
        updatedAt: ago(HOUR),
        ...fields,
      };
    }

    function stateWithout(n: number, field: string, fields: Row): Row {
      const row = stateDoc(n, fields);
      delete row[field];
      return row;
    }

    async function seedUsers(rows: Row[]): Promise<void> {
      for (const r of rows) await insertUserRow(ctx, r);
    }

    async function seedQuests(rows: Row[]): Promise<void> {
      for (const r of rows) {
        // PG quests.provisional_scoring_* timestamps are timestamptz; non-Date values
        // (string/number in liveScoring invalid-type tests) are stored as null.
        const scoringObj = r.provisional_scoring as Row | undefined;
        if (scoringObj) {
          const cleaned: Row = { ...scoringObj };
          for (const k of [
            'window_start_at',
            'window_end_exclusive_at',
            'arrival_grace_end_at',
            'frozen_at',
          ]) {
            if (
              k in cleaned &&
              cleaned[k] !== null &&
              cleaned[k] !== undefined &&
              !(cleaned[k] instanceof Date)
            ) {
              cleaned[k] = null;
            }
          }
          await insertQuestRow(ctx, { ...r, provisional_scoring: cleaned });
        } else {
          await insertQuestRow(ctx, r);
        }
      }
    }

    async function seedProjections(rows: Row[]): Promise<void> {
      for (const r of rows) {
        // PG score column is numeric; skip non-numeric text-score decoy row
        // (it is excluded by leaderboard/board queries in both stores).
        if (typeof r.score === 'string') continue;
        await insertProjectionRow(ctx, r);
      }
    }

    async function seedJobs(rows: Row[]): Promise<void> {
      for (const r of rows) await insertJobRow(ctx, r);
    }

    async function seedLeases(rows: Row[]): Promise<void> {
      for (const r of rows) await insertLeaseRow(ctx, r);
    }

    async function seedStates(rows: Row[]): Promise<void> {
      for (const r of rows) await insertStateRow(ctx, r);
    }

    async function seedConversions(rows: Row[]): Promise<void> {
      for (const r of rows) await insertConversionRow(ctx, r);
    }

    async function seedBoard(): Promise<void> {
      await seedUsers([
        userDoc(userHex(1)),
        userDoc(userHex(2)),
        userDoc(userHex(3)),
        userDoc(userHex(4)),
        userDoc(userHex(5)),
        userDoc(userHex(6), {}),
        userDoc(userHex(7), { username: null }),
        userDoc(userHex(8)),
        userDoc(userHex(10)),
        userDoc(userHex(11)),
      ]);
      await seedProjections([
        projectionDoc(1, {
          quest_id: oid(Q_OTHER),
          score: 900,
          user_id: oid(userHex(1)),
        }),
        projectionDoc(2, {
          projection_version: 1,
          score: 800,
          user_id: oid(userHex(1)),
        }),
        projectionDoc(3, { score: 0, user_id: oid(userHex(2)) }),
        projectionDoc(4, { score: '500', user_id: oid(userHex(10)) }),
        projectionWithout(5, 'score', { user_id: oid(userHex(11)) }),
        projectionWithout(6, 'projection_version', {
          score: 700,
          user_id: oid(userHex(3)),
        }),
        projectionWithout(7, 'quest_id', {
          score: 650,
          user_id: oid(userHex(3)),
        }),
        projectionDoc(8, { score: 600, user_id: oid(GHOST) }),
        projectionDoc(9, { score: 100, user_id: oid(userHex(4)) }),
        projectionDoc(10, { score: 100, user_id: oid(userHex(3)) }),
        projectionDoc(11, { score: 300, user_id: oid(userHex(5)) }),
        projectionDoc(12, { score: 50, user_id: oid(userHex(6)) }),
        projectionDoc(13, { score: 40, user_id: oid(userHex(7)) }),
        projectionWithout(14, 'merchant_bonus_points', {
          score: 30,
          user_id: oid(userHex(8)),
        }),
      ]);
    }

    function statusJobs(): Row[] {
      return [
        jobDoc(1, {
          quest_id: oid(Q_OTHER),
          status: 'pending',
          createdAt: ago(10 * HOUR),
        }),
        jobWithout(2, 'quest_id', {
          status: 'pending',
          createdAt: ago(9 * HOUR),
        }),
        jobDoc(4, {
          status: 'quarantined',
          createdAt: ago(7 * HOUR),
          completed_at: ago(30 * 60_000),
        }),
        jobDoc(5, {
          status: 'superseded',
          createdAt: ago(6 * HOUR),
          completed_at: ago(5 * HOUR),
        }),
        jobDoc(6, {
          quest_id: oid(Q_OTHER),
          status: 'completed',
          createdAt: ago(5 * HOUR),
          completed_at: ago(10 * 60_000),
        }),
        jobDoc(7, { status: 'pending', createdAt: ago(2 * HOUR) }),
        jobDoc(8, { status: 'retryable', createdAt: ago(3 * HOUR) }),
        jobDoc(9, { status: 'leased', createdAt: ago(4 * HOUR) }),
        jobDoc(10, {
          status: 'completed',
          createdAt: ago(4.5 * HOUR),
          completed_at: ago(3 * HOUR),
        }),
        jobDoc(11, { status: 'completed', createdAt: ago(4.6 * HOUR) }),
        jobDoc(12, {
          status: 'quarantined',
          createdAt: ago(4.7 * HOUR),
          completed_at: ago(4 * HOUR),
        }),
        jobDoc(3, {
          status: 'completed',
          createdAt: ago(8 * HOUR),
          completed_at: ago(HOUR),
        }),
      ];
    }

    function statusLeases(): Row[] {
      return [
        leaseDoc(1, OTHER_LEASE_KEY, {
          expires_at: later(HOUR),
          last_completed_at: ago(9 * HOUR),
          point_scan_completed_at: ago(9 * HOUR),
          last_completed_id: oid(conversionHex(91)),
          reconciliation_high_water_id: oid(conversionHex(92)),
          last_reconciliation_at: ago(9 * HOUR),
          backoff_until: later(9 * HOUR),
          backoff_attempts: 9,
          last_error_code: 'decoy_error',
        }),
        leaseDoc(2, RECONCILIATION_LEASE_KEY, {
          reconciliation_high_water_id: oid(conversionHex(42)),
          last_reconciliation_at: ago(2 * HOUR),
          backoff_until: later(5 * 60_000),
          backoff_attempts: 3,
          last_error_code: 'reconciliation_partner_down',
        }),
        leaseDoc(3, POINT_GAP_SCAN_LEASE_KEY, {
          expires_at: later(20_000),
          point_scan_completed_at: ago(30_000),
          last_completed_at: ago(40_000),
          last_completed_id: oid(conversionHex(43)),
          last_error_code: 'point_scan_slow',
        }),
        leaseDoc(4, GAP_SCAN_LEASE_KEY, { last_completed_at: ago(45_000) }),
      ];
    }

    async function seedStatusPicture(): Promise<void> {
      await seedBoard();
      const projTbl = pgTable('quest_user_score_projections', ctx.schema);
      await ctx.db.execute(pgSql`
      UPDATE ${projTbl}
      SET projected_at = NULL
      WHERE id = ${projectionId(12).toHexString()}
    `);
      await seedJobs(statusJobs());
      await seedLeases(statusLeases());
    }

    async function seedPointScan(fields: Row): Promise<void> {
      await seedQuests([questDoc(Q)]);
      await seedLeases([leaseDoc(3, POINT_GAP_SCAN_LEASE_KEY, fields)]);
    }

    async function seedPrize(
      holderStates: Row[],
      conversions: Row[],
    ): Promise<void> {
      await seedUsers([userDoc(userHex(3)), userDoc(userHex(5))]);
      await seedProjections([
        projectionDoc(8, { score: 600, user_id: oid(GHOST) }),
        projectionDoc(10, { score: 100, user_id: oid(userHex(3)) }),
        projectionDoc(11, { score: 300, user_id: oid(userHex(5)) }),
      ]);
      await seedStates([
        stateDoc(31, { quest_id: oid(Q_OTHER) }),
        stateDoc(32, { projection_version: 1 }),
        stateDoc(33, { user_id: oid(userHex(5)) }),
        stateDoc(34, { score_active: false }),
        stateWithout(35, 'score_active', {}),
        stateWithout(36, 'projection_version', {}),
        stateWithout(37, 'quest_id', {}),
        stateWithout(38, 'user_id', {}),
        ...holderStates,
      ]);
      await seedConversions([
        ...[31, 32, 33, 34, 35, 36, 37, 38].map((n) =>
          conversionDoc(conversionHex(n), { conversion_status: 'pending' }),
        ),
        ...conversions,
      ]);
    }

    const frozenQuest = () =>
      questDoc(Q, scoring({ state: 'frozen', frozen_at: FROZEN_AT }));

    function claimableJob(
      n: number,
      questHexId: string,
      conversion: Row,
      fields: Row = {},
    ): Row {
      return jobDoc(n, {
        quest_id: oid(questHexId),
        conversion_id: conversion._id,
        source_payload_hash: coordinator.sourcePayloadHash(conversion),
        createdAt: CONVERSION_AT,
        updatedAt: CONVERSION_AT,
        ...fields,
      });
    }

    async function seedScoring(
      conversion: Row,
      questRow: Row = questDoc(Q),
    ): Promise<void> {
      await seedQuests([questRow]);
      await seedUsers([userDoc(userHex(1))]);
      await seedConversions([conversion]);
    }

    type Step = {
      name: string;
      ignoreErrorMessage?: boolean;
      prepare?: () => Promise<void>;
      run: () => Promise<unknown>;
    };

    function liveScoringSteps(): Step[] {
      const live = (
        name: string,
        quest: Row,
        env: Parameters<typeof scoreEnv>[0] = { mode: 'live', ids: [Q] },
      ): Step => ({
        name,
        prepare: async () => {
          await fresh();
          scoreEnv(env);
          await seedQuests([questDoc(Q_OTHER, null), quest]);
        },
        run: () => outcome(async () => read.liveScoring(Q)),
      });
      return [
        live('20-live-configured-quest-in-live-mode-is-live', questDoc(Q)),
        live(
          '21-live-configured-quest-in-shadow-mode-is-not-live',
          questDoc(Q),
          {
            mode: 'shadow',
            ids: [Q],
          },
        ),
        live(
          '22-live-unconfigured-quest-in-live-mode-is-not-live',
          questDoc(Q, null),
        ),
        {
          name: '23-live-refuses-an-invalid-quest-id-before-any-read',
          prepare: async () => {
            await fresh();
            scoreEnv({ mode: 'live', ids: [Q] });
            await seedQuests([questDoc(Q)]);
          },
          run: () => outcome(async () => read.liveScoring('not-an-object-id')),
        },
        {
          name: '24-live-of-an-unknown-quest-is-not-found',
          prepare: async () => {
            await fresh();
            scoreEnv({ mode: 'live', ids: [Q_UNKNOWN] });
            await seedQuests([questDoc(Q)]);
          },
          run: () => outcome(async () => read.liveScoring(Q_UNKNOWN)),
        },
        live(
          '25-live-policy-other-than-tracked-pending-is-unconfigured',
          questDoc(Q, scoring({ policy: 'tracked_pending_v2' })),
        ),
        live('26-live-quest-off-the-allowlist-is-unconfigured', questDoc(Q), {
          mode: 'live',
          ids: [Q_OTHER],
        }),
        live(
          '27-live-allowlist-in-capitals-still-names-the-quest',
          questDoc(Q),
          {
            mode: 'live',
            rawIds: ` ${Q.toUpperCase()} `,
          },
        ),
        live(
          '28-live-projection-version-zero-is-unconfigured',
          questDoc(Q, scoring({ projection_version: 0 })),
        ),
        live(
          '29-live-projection-version-one-is-configured',
          questDoc(Q, scoring({ projection_version: 1 })),
        ),
        live(
          '30-live-window-start-stored-as-text-is-unconfigured',
          questDoc(Q, scoring({ window_start_at: WINDOW_START.toISOString() })),
        ),
        live(
          '31-live-window-end-stored-as-text-is-unconfigured',
          questDoc(
            Q,
            scoring({ window_end_exclusive_at: WINDOW_END.toISOString() }),
          ),
        ),
        live(
          '32-live-grace-end-missing-is-unconfigured',
          questWithout(Q, 'arrival_grace_end_at'),
        ),
        live(
          '32b-live-window-start-stored-as-a-number-is-unconfigured',
          questDoc(Q, scoring({ window_start_at: WINDOW_START.getTime() })),
        ),
        live(
          '32c-live-window-end-stored-as-a-number-is-unconfigured',
          questDoc(
            Q,
            scoring({ window_end_exclusive_at: WINDOW_END.getTime() }),
          ),
        ),
        live(
          '32d-live-grace-end-stored-as-a-number-is-unconfigured',
          questDoc(Q, scoring({ arrival_grace_end_at: GRACE_END.getTime() })),
        ),
        live(
          '33-live-window-start-equal-to-its-end-is-unconfigured',
          questDoc(Q, scoring({ window_start_at: WINDOW_END })),
        ),
        live(
          '34-live-window-start-one-ms-before-its-end-is-configured',
          questDoc(
            Q,
            scoring({ window_start_at: new Date(WINDOW_END.getTime() - 1) }),
          ),
        ),
        live(
          '35-live-window-start-after-its-end-is-unconfigured',
          questDoc(
            Q,
            scoring({ window_start_at: new Date(WINDOW_END.getTime() + 1) }),
          ),
        ),
        live(
          '36-live-window-end-equal-to-the-grace-end-is-unconfigured',
          questDoc(Q, scoring({ window_end_exclusive_at: GRACE_END })),
        ),
        live(
          '37-live-window-end-one-ms-before-the-grace-end-is-configured',
          questDoc(
            Q,
            scoring({
              window_end_exclusive_at: new Date(GRACE_END.getTime() - 1),
            }),
          ),
        ),
        live(
          '38-live-window-end-after-the-grace-end-is-unconfigured',
          questDoc(
            Q,
            scoring({
              window_end_exclusive_at: new Date(GRACE_END.getTime() + 1),
            }),
          ),
        ),
        live(
          '39-live-frozen-state-without-a-freeze-time-is-unconfigured',
          questDoc(Q, scoring({ state: 'frozen', frozen_at: null })),
        ),
        live(
          '40-live-live-state-with-a-freeze-time-is-unconfigured',
          questDoc(Q, scoring({ frozen_at: FROZEN_AT })),
        ),
        live(
          '41-live-frozen-state-with-a-freeze-time-is-configured',
          questDoc(Q, scoring({ state: 'frozen', frozen_at: FROZEN_AT })),
        ),
        live(
          '42-live-freeze-time-stored-as-text-is-unconfigured',
          questDoc(
            Q,
            scoring({ state: 'frozen', frozen_at: FROZEN_AT.toISOString() }),
          ),
        ),
        live(
          '43-live-quest-in-the-shadow-state-still-reads-configured-and-live',
          questDoc(Q, scoring({ state: 'shadow' })),
        ),
        {
          name: '44-live-quest-store-down-rejects',
          ignoreErrorMessage: true,
          prepare: async () => {
            await fresh();
            scoreEnv({ mode: 'live', ids: [Q] });
            jest
              .spyOn(board, 'findQuestById')
              .mockRejectedValueOnce(new Error('quest store down'));
          },
          run: () => outcome(async () => read.liveScoring(Q)),
        },
      ];
    }

    function wireSteps(): Step[] {
      const shadowConsumer = {
        mode: 'shadow',
        consumer: true,
        ids: [Q],
      } as const;
      return [
        {
          name: '91-wire-enqueue-persisted-involve-conversion-with-its-legacy-id',
          prepare: async () => {
            await fresh();
            scoreEnv(shadowConsumer);
            await seedQuests([questDoc(Q, scoring({ state: 'shadow' }))]);
            await seedConversions([
              conversionDoc(conversionHex(1), {
                conversion_id: 9001,
                provider_conversion_id: '9001',
              }),
            ]);
            await seedStates([
              stateDoc(1, {
                quest_id: oid(Q),
                conversion_id: oid(conversionHex(1)),
              }),
            ]);
          },
          run: () =>
            outcome(async () =>
              coordinator.enqueuePersistedConversion(
                {
                  source: 'involve',
                  provider_account: 'default',
                  provider_conversion_id: '9001',
                  conversion_id: 9001,
                },
                RECORDED_AT,
                { authoritative: true, transitionVersion: 4 },
              ),
            ),
        },
        {
          name: '92-wire-enqueue-persisted-conversion-of-another-source',
          prepare: async () => {
            await fresh();
            scoreEnv(shadowConsumer);
            await seedQuests([questDoc(Q, scoring({ state: 'shadow' }))]);
            await seedConversions([
              conversionDoc(conversionHex(2), {
                source: 'accesstrade',
                provider_account: 'at-1',
                provider_conversion_id: 'AT-2',
              }),
            ]);
          },
          run: () =>
            outcome(async () =>
              coordinator.enqueuePersistedConversion({
                source: 'accesstrade',
                provider_account: 'at-1',
                provider_conversion_id: 'AT-2',
              }),
            ),
        },
        {
          name: '93-wire-gap-scan-full-page-checkpoints-its-cursor',
          prepare: async () => {
            await fresh();
            scoreEnv({ mode: 'shadow', consumer: true, ids: [] });
            await seedConversions(
              Array.from({ length: 500 }, (_, index) =>
                conversionDoc(conversionHex(100 + index), {
                  updatedAt: new Date(ago(60_000).getTime() + index),
                }),
              ),
            );
          },
          run: () => outcome(async () => coordinator.scheduledGapScan()),
        },
        {
          name: '94-wire-gap-scan-from-a-cursor-resets-it-after-a-short-page',
          prepare: async () => {
            await fresh();
            scoreEnv({ mode: 'shadow', consumer: true, ids: [] });
            await seedLeases([
              leaseDoc(1, GAP_SCAN_LEASE_KEY, {
                expires_at: ago(60_000),
                last_completed_at: ago(90_000),
                last_completed_id: oid(conversionHex(2)),
              }),
            ]);
            await seedConversions([
              conversionDoc(conversionHex(1), { updatedAt: ago(90_000) }),
              conversionDoc(conversionHex(3), { updatedAt: ago(90_000) }),
              conversionDoc(conversionHex(4), { updatedAt: ago(30_000) }),
            ]);
          },
          run: () => outcome(async () => coordinator.scheduledGapScan()),
        },
        {
          name: '95-wire-gap-scan-failure-stamps-the-lease-and-releases-it',
          ignoreErrorMessage: true,
          prepare: async () => {
            await fresh();
            scoreEnv({ mode: 'shadow', consumer: true, ids: [] });
            jest
              .spyOn(queue, 'findGapScanConversions')
              .mockRejectedValueOnce(new Error('conversions store down'));
          },
          run: () => outcome(async () => coordinator.scheduledGapScan()),
        },
        {
          name: '96-wire-drain-applies-a-job-in-one-transaction',
          prepare: async () => {
            await fresh();
            scoreEnv(shadowConsumer);
            const conversion = conversionDoc(conversionHex(1), {
              conversion_status: 'pending',
            });
            await seedScoring(conversion);
            await seedJobs([claimableJob(1, Q, conversion)]);
          },
          run: () => outcome(async () => worker.drainOne(RECORDED_AT)),
        },
        {
          name: '97-wire-drain-supersedes-a-job-whose-order-changed',
          prepare: async () => {
            await fresh();
            scoreEnv(shadowConsumer);
            const conversion = conversionDoc(conversionHex(1), {
              conversion_status: 'pending',
              lifecycle_transition_version: 3,
            });
            await seedScoring(conversion);
            await seedJobs([
              claimableJob(1, Q, conversion, {
                source_payload_hash: 'an-older-snapshot',
              }),
            ]);
          },
          run: () => outcome(async () => worker.drainOne(RECORDED_AT)),
        },
        {
          name: '98-wire-drain-quarantines-a-job-whose-quest-is-gone',
          prepare: async () => {
            await fresh();
            scoreEnv(shadowConsumer);
            const conversion = conversionDoc(conversionHex(1), {
              conversion_status: 'pending',
            });
            await seedUsers([userDoc(userHex(1))]);
            await seedConversions([conversion]);
            await seedJobs([claimableJob(1, Q_UNKNOWN, conversion)]);
          },
          run: () => outcome(async () => worker.drainOne(RECORDED_AT)),
        },
        {
          name: '99-wire-drain-retries-a-job-after-a-store-error',
          prepare: async () => {
            await fresh();
            scoreEnv(shadowConsumer);
            const conversion = conversionDoc(conversionHex(1), {
              conversion_status: 'pending',
            });
            await seedScoring(conversion);
            await seedJobs([claimableJob(1, Q, conversion, { attempts: 2 })]);
            jest
              .spyOn(engine, 'findConversionById')
              .mockRejectedValueOnce(new Error('conversions store down'));
          },
          run: () => outcome(async () => worker.drainOne(RECORDED_AT)),
        },
        {
          name: '100-wire-drain-completes-a-duplicate-outside-a-transaction',
          prepare: async () => {
            await fresh();
            scoreEnv(shadowConsumer);
            const conversion = conversionDoc(conversionHex(1), {
              conversion_status: 'pending',
            });
            await seedScoring(conversion);
            await seedStates([
              stateDoc(1, {
                conversion_id: conversion._id,
                user_id: oid(userHex(1)),
                source_payload_hash: coordinator.sourcePayloadHash(conversion),
              }),
            ]);
            await seedJobs([claimableJob(1, Q, conversion)]);
          },
          run: () => outcome(async () => worker.drainOne(RECORDED_AT)),
        },
        {
          name: '101-wire-drain-completes-a-frozen-observation-with-its-code',
          prepare: async () => {
            await fresh();
            scoreEnv(shadowConsumer);
            const conversion = conversionDoc(conversionHex(1), {
              conversion_status: 'pending',
            });
            await seedScoring(conversion, frozenQuest());
            await seedJobs([claimableJob(1, Q, conversion)]);
          },
          run: () => outcome(async () => worker.drainOne(RECORDED_AT)),
        },
        {
          name: '102-wire-drain-aborts-the-transaction-when-the-lease-is-lost',
          prepare: async () => {
            await fresh();
            scoreEnv(shadowConsumer);
            const conversion = conversionDoc(conversionHex(1), {
              conversion_status: 'pending',
            });
            await seedScoring(conversion);
            await seedJobs([claimableJob(1, Q, conversion)]);
            const prepareJob = scoreService.prepare.bind(scoreService);
            jest
              .spyOn(scoreService, 'prepare')
              .mockImplementationOnce(async (job) => {
                const prepared = await prepareJob(job);
                const jobsTbl = pgTable(
                  'quest_provisional_score_jobs',
                  ctx.schema,
                );
                await ctx.db.execute(pgSql`
                UPDATE ${jobsTbl}
                SET lease_token = 'taken-by-a-rival'
                WHERE id = ${jobId(1).toHexString()}
              `);
                return prepared;
              });
          },
          run: () => outcome(async () => worker.drainOne(RECORDED_AT)),
        },
      ];
    }

    const steps: Step[] = [
      // B: the board (leaderboard)
      {
        name: '01-board-ranks-by-score-then-member-and-skips-every-decoy',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedBoard();
        },
        run: () =>
          outcome(async () =>
            read.leaderboard({
              _id: Q,
              provisional_scoring: scoring(),
            } as never),
          ),
      },
      {
        name: '02-board-for-one-member-skips-other-members-and-a-row-without-a-member',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedUsers([userDoc(userHex(3)), userDoc(userHex(4))]);
          await seedProjections([
            projectionWithout(1, 'user_id', { score: 900 }),
            projectionDoc(2, { score: 500, user_id: oid(userHex(4)) }),
            projectionDoc(3, { score: 100, user_id: oid(userHex(3)) }),
          ]);
        },
        run: () =>
          outcome(async () =>
            read.leaderboard(
              { _id: Q, provisional_scoring: scoring() } as never,
              userHex(3),
            ),
          ),
      },
      {
        name: '03-board-for-a-member-without-a-row-answers-empty',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedBoard();
        },
        run: () =>
          outcome(async () =>
            read.leaderboard(
              { _id: Q, provisional_scoring: scoring() } as never,
              userHex(20),
            ),
          ),
      },
      {
        name: '04-board-refuses-an-invalid-member-id-before-any-read',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedBoard();
        },
        run: () =>
          outcome(async () =>
            read.leaderboard(
              { _id: Q, provisional_scoring: scoring() } as never,
              'not-an-object-id',
            ),
          ),
      },
      {
        name: '05-board-not-readable-answers-before-the-invalid-member-id',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'shadow', ids: [Q] });
          await seedBoard();
        },
        run: () =>
          outcome(async () =>
            read.leaderboard(
              { _id: Q, provisional_scoring: scoring() } as never,
              'not-an-object-id',
            ),
          ),
      },
      {
        name: '06-board-member-id-of-twelve-characters-is-refused-as-invalid',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedBoard();
        },
        run: () =>
          outcome(async () =>
            read.leaderboard(
              { _id: Q, provisional_scoring: scoring() } as never,
              'abcdefghijkl',
            ),
          ),
      },
      {
        name: '07-board-in-shadow-mode-is-not-readable',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'shadow', ids: [Q] });
          await seedBoard();
        },
        run: () =>
          outcome(async () =>
            read.leaderboard({
              _id: Q,
              provisional_scoring: scoring(),
            } as never),
          ),
      },
      {
        name: '08-board-of-a-quest-without-scoring-is-not-readable',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedBoard();
        },
        run: () => outcome(async () => read.leaderboard({ _id: Q } as never)),
      },
      {
        name: '09-board-in-the-shadow-state-is-not-readable',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedBoard();
        },
        run: () =>
          outcome(async () =>
            read.leaderboard({
              _id: Q,
              provisional_scoring: scoring({ state: 'shadow' }),
            } as never),
          ),
      },
      {
        name: '10-board-in-the-frozen-state-is-readable',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedBoard();
        },
        run: () =>
          outcome(async () =>
            read.leaderboard({
              _id: Q,
              provisional_scoring: scoring({
                state: 'frozen',
                frozen_at: FROZEN_AT,
              }),
            } as never),
          ),
      },
      {
        name: '11-board-of-a-quest-off-the-allowlist-is-not-readable',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q_OTHER] });
          await seedBoard();
        },
        run: () =>
          outcome(async () =>
            read.leaderboard({
              _id: Q,
              provisional_scoring: scoring(),
            } as never),
          ),
      },
      {
        name: '12-board-store-down-rejects',
        ignoreErrorMessage: true,
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedBoard();
          jest
            .spyOn(board, 'boardRows')
            .mockRejectedValueOnce(new Error('projections store down'));
        },
        run: () =>
          outcome(async () =>
            read.leaderboard({
              _id: Q,
              provisional_scoring: scoring(),
            } as never),
          ),
      },

      // L: live scoring
      ...liveScoringSteps(),

      // A: admin status
      {
        name: '50-status-refuses-an-invalid-quest-id-before-any-read',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedQuests([questDoc(Q)]);
        },
        run: () => outcome(async () => read.adminStatus('not-an-object-id')),
      },
      {
        name: '51-status-of-an-unknown-quest-is-not-found',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q_UNKNOWN] });
          await seedQuests([questDoc(Q)]);
        },
        run: () => outcome(async () => read.adminStatus(Q_UNKNOWN)),
      },
      {
        name: '52-status-of-an-unconfigured-quest-answers-the-mode-alone',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedQuests([
            questDoc(Q_OTHER),
            questDoc(Q, scoring({ policy: 'not_tracked' })),
          ]);
          await seedJobs(statusJobs());
          await seedLeases(statusLeases());
        },
        run: () => outcome(async () => read.adminStatus(Q)),
      },
      {
        name: '53-status-full-picture-after-every-decoy',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q, Q_OTHER] });
          await seedQuests([
            questDoc(Q_OTHER, scoring({ projection_version: 1 })),
            questDoc(Q),
          ]);
          await seedStatusPicture();
        },
        run: () => outcome(async () => read.adminStatus(Q)),
      },
      {
        name: '54-status-answers-while-the-switch-is-off',
        prepare: async () => {
          await fresh();
          scoreEnv({ ids: [Q] });
          await seedQuests([questDoc(Q)]);
          await seedStatusPicture();
        },
        run: () => outcome(async () => read.adminStatus(Q)),
      },
      ...[
        ['55-status-oldest-queued-job-is-leased', 'leased'],
        ['56-status-oldest-queued-job-is-retryable', 'retryable'],
        ['57-status-oldest-queued-job-is-pending', 'pending'],
      ].map(([name, status]): Step => ({
        name,
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedQuests([questDoc(Q)]);
          await seedJobs([
            jobDoc(1, {
              status: 'completed',
              createdAt: ago(9 * HOUR),
              completed_at: ago(8 * HOUR),
            }),
            jobDoc(2, {
              status: 'quarantined',
              createdAt: ago(8 * HOUR),
              completed_at: ago(7 * HOUR),
            }),
            jobDoc(3, {
              status: 'superseded',
              createdAt: ago(7 * HOUR),
              completed_at: ago(6 * HOUR),
            }),
            jobDoc(4, { status, createdAt: ago(90 * 60_000) }),
          ]);
        },
        run: () => outcome(async () => read.adminStatus(Q)),
      })),
      {
        name: '57b-status-oldest-queued-job-is-pending-behind-a-newer-leased-job',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedQuests([questDoc(Q)]);
          await seedJobs([
            jobDoc(1, { status: 'leased', createdAt: ago(HOUR) }),
            jobDoc(2, { status: 'retryable', createdAt: ago(2 * HOUR) }),
            jobDoc(3, { status: 'pending', createdAt: ago(3 * HOUR) }),
          ]);
        },
        run: () => outcome(async () => read.adminStatus(Q)),
      },
      {
        name: '57c-status-newest-completion-belongs-to-a-job-created-later',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedQuests([questDoc(Q)]);
          await seedJobs([
            jobDoc(1, {
              status: 'completed',
              createdAt: ago(5 * HOUR),
              completed_at: ago(3 * HOUR),
            }),
            jobDoc(2, {
              status: 'completed',
              createdAt: ago(2 * HOUR),
              completed_at: ago(30 * 60_000),
            }),
          ]);
        },
        run: () => outcome(async () => read.adminStatus(Q)),
      },
      {
        name: '58-status-queued-job-without-a-created-time-sorts-first-and-reads-no-lag',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedQuests([questDoc(Q)]);
          await seedJobs([
            jobDoc(1, { status: 'pending', createdAt: ago(2 * HOUR) }),
            jobWithout(2, 'createdAt', { status: 'pending' }),
          ]);
        },
        run: () => outcome(async () => read.adminStatus(Q)),
      },
      {
        name: '59-status-queued-job-created-in-the-future-reads-zero-lag',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedQuests([questDoc(Q)]);
          await seedJobs([
            jobDoc(1, { status: 'pending', createdAt: later(60_000) }),
          ]);
        },
        run: () => outcome(async () => read.adminStatus(Q)),
      },
      ...[
        [
          '60-status-point-scan-finished-now-is-fresh-at-age-zero',
          { point_scan_completed_at: RECORDED_AT },
        ],
        [
          '61-status-point-scan-finished-in-the-future-has-no-age',
          { point_scan_completed_at: later(1) },
        ],
        [
          '62-status-point-scan-at-the-freshness-limit-is-fresh',
          { point_scan_completed_at: ago(60_000) },
        ],
        [
          '63-status-point-scan-one-past-the-freshness-limit-is-stale',
          { point_scan_completed_at: ago(60_001) },
        ],
        [
          '64-status-point-scan-lease-expiring-now-is-not-in-progress',
          { expires_at: RECORDED_AT },
        ],
        [
          '65-status-point-scan-lease-expiring-after-now-is-in-progress',
          { expires_at: later(1) },
        ],
        [
          '66-status-point-scan-without-a-cursor-is-caught-up',
          { last_completed_at: ago(HOUR) },
        ],
      ].map(([name, fields]): Step => ({
        name: name as string,
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedPointScan(fields as Row);
        },
        run: () => outcome(async () => read.adminStatus(Q)),
      })),
      {
        name: '67-status-with-no-job-projection-or-lease',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedQuests([questDoc(Q)]);
        },
        run: () => outcome(async () => read.adminStatus(Q)),
      },
      {
        name: '68-status-counts-a-job-without-a-status-under-null',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedQuests([questDoc(Q)]);
          await seedJobs([
            jobDoc(1, { status: 'pending' }),
            jobWithout(2, 'status', {}),
            jobWithout(3, 'status', { quest_id: oid(Q_OTHER) }),
          ]);
        },
        run: () => outcome(async () => read.adminStatus(Q)),
      },
      ...(
        [
          ['70-status-quest-store-down-rejects', 'findQuestById'],
          ['71-status-job-store-down-rejects', 'countJobsByStatus'],
          ['72-status-projection-store-down-rejects', 'adminProjectionRows'],
          ['73-status-lease-store-down-rejects', 'findGapScanLeaseStatus'],
        ] as const
      ).map(([name, method]): Step => ({
        name,
        ignoreErrorMessage: true,
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedQuests([questDoc(Q)]);
          await seedStatusPicture();
          jest
            .spyOn(board, method)
            .mockRejectedValueOnce(new Error(`${method} store down`));
        },
        run: () => outcome(async () => read.adminStatus(Q)),
      })),

      // P: prize check
      {
        name: '80-prize-confirmed-when-every-active-order-of-the-holder-is-approved',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedQuests([frozenQuest()]);
          await seedPrize(
            [stateDoc(1, {}), stateDoc(2, {}), stateDoc(3, {})],
            [
              conversionDoc(conversionHex(1), {
                conversion_status: 'approved',
              }),
              conversionDoc(conversionHex(2), { conversion_status: 'paid' }),
              conversionDoc(conversionHex(3), {
                conversion_status: ' Approved ',
              }),
            ],
          );
        },
        run: async () =>
          outcome(async () =>
            prize.check((await board.findQuestById(Q)) as never, 2, userHex(3)),
          ),
      },
      {
        name: '81-prize-counts-every-active-order-not-yet-approved',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedQuests([frozenQuest()]);
          await seedPrize(
            [
              stateDoc(1, {}),
              stateDoc(2, {}),
              stateDoc(3, {}),
              stateDoc(4, {}),
              stateDoc(5, {}),
            ],
            [
              conversionDoc(conversionHex(1), {
                conversion_status: 'approved',
              }),
              conversionDoc(conversionHex(2), { conversion_status: 'pending' }),
              conversionDoc(conversionHex(3), {
                conversion_status: 'rejected',
              }),
              conversionDoc(conversionHex(5), { conversion_status: undefined }),
            ],
          );
        },
        run: async () =>
          outcome(async () =>
            prize.check((await board.findQuestById(Q)) as never, 2, userHex(3)),
          ),
      },
      {
        name: '82-prize-holder-without-an-active-order-is-confirmed',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedQuests([frozenQuest()]);
          await seedPrize([], []);
        },
        run: async () =>
          outcome(async () =>
            prize.check((await board.findQuestById(Q)) as never, 2, userHex(3)),
          ),
      },
      {
        name: '83-prize-rank-held-by-another-member-is-holder-changed',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedQuests([frozenQuest()]);
          await seedPrize([stateDoc(1, {})], [conversionDoc(conversionHex(1))]);
        },
        run: async () =>
          outcome(async () =>
            prize.check((await board.findQuestById(Q)) as never, 1, userHex(3)),
          ),
      },
      {
        name: '84-prize-rank-past-the-board-is-holder-changed',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedQuests([frozenQuest()]);
          await seedPrize([stateDoc(1, {})], [conversionDoc(conversionHex(1))]);
        },
        run: async () =>
          outcome(async () =>
            prize.check((await board.findQuestById(Q)) as never, 3, userHex(3)),
          ),
      },
      {
        name: '85-prize-rank-zero-is-holder-changed',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedQuests([frozenQuest()]);
          await seedPrize([stateDoc(1, {})], [conversionDoc(conversionHex(1))]);
        },
        run: async () =>
          outcome(async () =>
            prize.check((await board.findQuestById(Q)) as never, 0, userHex(5)),
          ),
      },
      {
        name: '86-prize-on-a-live-board-is-not-frozen',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedQuests([questDoc(Q)]);
          await seedPrize([stateDoc(1, {})], [conversionDoc(conversionHex(1))]);
        },
        run: async () =>
          outcome(async () =>
            prize.check((await board.findQuestById(Q)) as never, 2, userHex(3)),
          ),
      },
      {
        name: '87-prize-unserved-and-not-frozen-answers-unserved-first',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'shadow', ids: [Q] });
          await seedQuests([questDoc(Q)]);
          await seedPrize([stateDoc(1, {})], [conversionDoc(conversionHex(1))]);
        },
        run: async () =>
          outcome(async () =>
            prize.check((await board.findQuestById(Q)) as never, 2, userHex(3)),
          ),
      },
      {
        name: '88-prize-holder-of-a-deleted-member-is-dropped-from-the-board',
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedQuests([frozenQuest()]);
          await seedPrize(
            [stateDoc(1, { user_id: oid(GHOST) })],
            [conversionDoc(conversionHex(1))],
          );
        },
        run: async () =>
          outcome(async () =>
            prize.check((await board.findQuestById(Q)) as never, 1, GHOST),
          ),
      },
      {
        name: '89-prize-state-store-down-rejects',
        ignoreErrorMessage: true,
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedQuests([frozenQuest()]);
          await seedPrize([stateDoc(1, {})], [conversionDoc(conversionHex(1))]);
          jest
            .spyOn(queue, 'findActiveScoreStates')
            .mockRejectedValueOnce(new Error('states store down'));
        },
        run: async () =>
          outcome(async () =>
            prize.check((await board.findQuestById(Q)) as never, 2, userHex(3)),
          ),
      },
      {
        name: '90-prize-order-store-down-rejects',
        ignoreErrorMessage: true,
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedQuests([frozenQuest()]);
          await seedPrize([stateDoc(1, {})], [conversionDoc(conversionHex(1))]);
          jest
            .spyOn(queue, 'findConversionStatuses')
            .mockRejectedValueOnce(new Error('conversions store down'));
        },
        run: async () =>
          outcome(async () =>
            prize.check((await board.findQuestById(Q)) as never, 2, userHex(3)),
          ),
      },

      // W: wire steps
      ...wireSteps(),
    ];

    it.each(steps)('$name', async (step) => {
      replayedNames.add(step.name);
      await step.prepare?.();
      for (const source of Object.values(effects)) await source.begin();
      const output = await step.run();
      const live: Record<string, unknown> = {};
      for (const [key, source] of Object.entries(effects)) {
        live[key] = await source.end();
      }
      const recorded = readRecordedStep(RECORDINGS_DIR, step.name);
      const { commands: _commands, ...recordedEffects } = recorded.effects;
      if (step.ignoreErrorMessage) {
        const liveOut = output as { thrown?: { name: string } };
        const recOut = recorded.output as { thrown?: { name: string } };
        expect(Boolean(liveOut.thrown)).toBe(Boolean(recOut.thrown));
        expect(JSON.parse(JSON.stringify(live))).toStrictEqual(recordedEffects);
      } else {
        expect({
          output: JSON.parse(JSON.stringify(maskSha256(output))),
          effects: JSON.parse(JSON.stringify(live)),
        }).toStrictEqual({
          output: recorded.output,
          effects: recordedEffects,
        });
      }
    });
  },
);
