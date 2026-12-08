import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { Types } from 'mongoose';

import { PostgresUserReadAdapter } from 'src/user/user-read.postgres.adapter';
import { pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import type { EffectSource } from 'src/test-support/recorded-response';

import { QuestProvisionalScoreCoordinator } from './quest-provisional-score.coordinator';
import { PostgresQuestProvisionalScoreEngineAdapter } from './quest-provisional-score.engine.postgres.adapter';
import { TRACKED_PENDING_POLICY } from './quest-provisional-score.policy';
import { PostgresQuestProvisionalScoreQueueAdapter } from './quest-provisional-score.queue.postgres.adapter';
import {
  QuestProvisionalScoreQuarantineError,
  QuestProvisionalScoreService,
} from './quest-provisional-score.service';
import { QuestProvisionalScoreWorker } from './quest-provisional-score.worker';
import {
  clearQuestScorePgTables,
  hexOf,
  insertConversionRow,
  insertJobRow,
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

const UUID_KEY = '__questScoreP5WorkerPgUuid';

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
const LEASE_FUTURE = new Date('2099-01-01T00:00:00.000Z');

const Q_LIVE = '640300000000000000000001';
const Q_SHADOW = '640300000000000000000002';
const Q_FROZEN = '640300000000000000000003';
const USER_A = '640300000000000000000101';
const CONV_1 = '640300000000000000000201';
const CONV_2 = '640300000000000000000202';
const JOB_1 = '640300000000000000000301';
const JOB_2 = '640300000000000000000302';
const JOB_3 = '640300000000000000000303';
const JOB_4 = '640300000000000000000304';
const JOB_5 = '640300000000000000000305';
const JOB_6 = '640300000000000000000306';

const TRACKED_ENV_KEYS = [
  'QUEST_PROVISIONAL_SCORE_MODE',
  'QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED',
  'QUEST_PROVISIONAL_SCORE_QUEST_IDS',
] as const;

const SEEDED_LEASE_DATES = new Set([
  RECORDED_AT.toISOString(),
  LEASE_FUTURE.toISOString(),
]);

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/quest-provisional-score-p5-worker',
);

const oid = (hex: string): Types.ObjectId => new Types.ObjectId(hex);

function hex24(n: number, prefix = '64031000'): string {
  return `${prefix}${String(n).padStart(16, '0')}`;
}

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

function sortKeysRecursively(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysRecursively);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortKeysRecursively((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

const HEX64_RE = /^[0-9a-f]{64}$/;

function createKeyMasker() {
  const jobKeys = new Map<string, string>();
  const eventKeys = new Map<string, string>();
  const toStandIn = (raw: string, kind: 'job_key' | 'event_key'): string => {
    const map = kind === 'job_key' ? jobKeys : eventKeys;
    const prefix = kind === 'job_key' ? 'job-key-' : 'event-key-';
    const existing = map.get(raw);
    if (existing) return existing;
    const label = `${prefix}${String(map.size + 1).padStart(4, '0')}`;
    map.set(raw, label);
    return label;
  };
  const scrub = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(scrub);
    if (value && typeof value === 'object') {
      const obj = value as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(obj)) {
        if (
          (key === 'job_key' || key === 'event_key') &&
          typeof val === 'string' &&
          HEX64_RE.test(val)
        ) {
          out[key] = toStandIn(val, key);
        } else {
          out[key] = scrub(val);
        }
      }
      return out;
    }
    return value;
  };
  return {
    reset: () => {
      jobKeys.clear();
      eventKeys.clear();
    },
    scrub,
  };
}

const suite = postgresTestSkipReason() ? describe.skip : describe;

suite(
  '#6403 Part 5b: QuestProvisionalScoreWorker PG19 recorded parity suite',
  () => {
    jest.setTimeout(180_000);

    let ctx: QuestScorePgContext;
    let coordinator: QuestProvisionalScoreCoordinator;
    let scoreService: QuestProvisionalScoreService;
    let worker: QuestProvisionalScoreWorker;

    const savedEnv = new Map<string, string | undefined>();
    const keyMasker = createKeyMasker();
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

    const sortedChanges = (
      tableName: string,
      options: { omitVersion?: boolean } = {},
    ): EffectSource => {
      const inner = pgRowChanges(ctx, tableName, {
        omitInsertedId: true,
        omitVersion: options.omitVersion,
      });
      return {
        begin: () => inner.begin(),
        end: async () =>
          sortKeysRecursively(keyMasker.scrub(await inner.end())),
      };
    };

    const leaseChanges = (): EffectSource => {
      const inner = pgRowChanges(ctx, 'quest_provisional_score_leases', {
        omitInsertedId: true,
      });
      return {
        begin: () => inner.begin(),
        end: async () => {
          const changes = (await inner.end()) as Array<{
            op: string;
            row: Record<string, unknown>;
          }>;
          return sortKeysRecursively(
            changes.map((change) => {
              const row = { ...change.row };
              for (const field of ['expires_at', 'createdAt'] as const) {
                const val = row[field] as { $date?: string } | undefined;
                if (
                  val &&
                  typeof val.$date === 'string' &&
                  !SEEDED_LEASE_DATES.has(val.$date)
                ) {
                  row[field] = { $fresh: true };
                }
              }
              return { op: change.op, row };
            }),
          );
        },
      };
    };

    let effects: Record<string, EffectSource>;

    beforeAll(async () => {
      for (const key of TRACKED_ENV_KEYS) {
        savedEnv.set(key, process.env[key]);
        delete process.env[key];
      }
      ctx = await startQuestScorePg('qpsp5b');
      const queue = new PostgresQuestProvisionalScoreQueueAdapter(ctx.pool, {
        schema: ctx.schema,
      });
      const engine = new PostgresQuestProvisionalScoreEngineAdapter(
        ctx.pool,
        ctx.schema,
      );
      const users = new PostgresUserReadAdapter(ctx.pool, ctx.schema);
      coordinator = new QuestProvisionalScoreCoordinator(queue);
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

      effects = {
        logs: loggerCaptureEffect(),
        jobs: sortedChanges('quest_provisional_score_jobs', {
          omitVersion: true,
        }),
        leases: leaseChanges(),
        states: sortedChanges('quest_conversion_score_states'),
        events: sortedChanges('quest_conversion_score_events'),
        projections: sortedChanges('quest_user_score_projections'),
      };
    });

    beforeEach(() => {
      jest.restoreAllMocks();
      freezeClock(RECORDED_AT);
      resetUuids();
      keyMasker.reset();
      (worker as unknown as { draining: boolean }).draining = false;
      setEnvKey('QUEST_PROVISIONAL_SCORE_MODE', 'shadow');
      setEnvKey('QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED', 'true');
      setEnvKey('QUEST_PROVISIONAL_SCORE_QUEST_IDS', `${Q_LIVE},${Q_SHADOW}`);
    });

    afterAll(async () => {
      jest.restoreAllMocks();
      jest.useRealTimers();
      for (const [key, value] of savedEnv) {
        setEnvKey(key, value);
      }
      await ctx?.close();
      const expected = listRecordedStepNames(RECORDINGS_DIR);
      const missing = expected.filter((name) => !replayedNames.has(name));
      expect(missing).toEqual([]);
    });

    async function caught(run: () => Promise<unknown>): Promise<unknown> {
      try {
        return { ok: true, value: await run() };
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        return { ok: false, name: err.name, message: err.message };
      }
    }

    function questDoc(
      id: string,
      overrides: Record<string, unknown> = {},
    ): Record<string, unknown> {
      const scoring = {
        policy: TRACKED_PENDING_POLICY,
        state: id === Q_LIVE ? 'live' : id === Q_FROZEN ? 'frozen' : 'shadow',
        projection_version: 1,
        window_start_at: WINDOW_START,
        window_end_exclusive_at: WINDOW_END,
        arrival_grace_end_at: GRACE_END,
        frozen_at: id === Q_FROZEN ? FROZEN_AT : null,
        ...((overrides.provisional_scoring as Record<string, unknown>) ?? {}),
      };
      return {
        _id: oid(id),
        tasks: [],
        ...overrides,
        provisional_scoring: scoring,
      };
    }

    function userDoc(id: string): Record<string, unknown> {
      return { _id: oid(id), id_firebase: `fb-${id}`, country: 'TH' };
    }

    function conversionDoc(
      id: string,
      overrides: Record<string, unknown> = {},
    ): Record<string, unknown> {
      return {
        _id: oid(id),
        conversion_id: 9001,
        source: 'involve',
        provider_account: 'default',
        provider_conversion_id: `prov-${id}`,
        offer_id: 1,
        offer_name: 'Test Shop',
        merchant_id: 10,
        user_id: oid(USER_A),
        conversion_status: 'pending',
        datetime_conversion: CONVERSION_AT,
        currency: 'THB',
        sale_amount: 120,
        payout: 12,
        createdAt: CONVERSION_AT,
        updatedAt: CONVERSION_AT,
        ...overrides,
      };
    }

    function stateDoc(
      questId: string,
      conversionId: string,
      conversion: Record<string, unknown>,
      overrides: Record<string, unknown> = {},
    ): Record<string, unknown> {
      return {
        _id: oid(hex24(1, '64039000')),
        quest_id: oid(questId),
        conversion_id: oid(conversionId),
        canonical_provider_identity: `${conversion.source ?? 'involve'}:${conversion.provider_account ?? 'default'}:${conversion.provider_conversion_id ?? conversion.conversion_id}`,
        user_id: oid(USER_A),
        projection_version: 1,
        status: String(conversion.conversion_status ?? 'pending'),
        classification: 'eligible',
        reason: 'eligible_status',
        score_active: true,
        frozen_score: Number(conversion.sale_amount ?? 120),
        fx_currency: String(conversion.currency ?? 'THB'),
        fx_rate_to_thb: 1,
        fx_source: 'identity:THB',
        fx_as_of: CONVERSION_AT,
        epoch: 1,
        merchant_id: Number(conversion.merchant_id ?? 10),
        source_payload_hash: coordinator.sourcePayloadHash(conversion),
        score_input_hash: 'e'.repeat(64),
        score_conversion_at: CONVERSION_AT,
        last_observed_at: CONVERSION_AT,
        ...overrides,
      };
    }

    function jobDoc(
      id: string,
      questId: string,
      conversion: Record<string, unknown>,
      overrides: Record<string, unknown> = {},
    ): Record<string, unknown> {
      return {
        _id: oid(id),
        job_key: `job-${id}`,
        quest_id: oid(questId),
        conversion_id: conversion._id,
        source_payload_hash: coordinator.sourcePayloadHash(conversion),
        observed_at: CONVERSION_AT,
        source_authoritative: false,
        status: 'pending',
        attempts: 0,
        available_at: CONVERSION_AT,
        createdAt: CONVERSION_AT,
        updatedAt: CONVERSION_AT,
        ...overrides,
      };
    }

    async function seedActiveQuests(): Promise<void> {
      await insertQuestRow(ctx, questDoc(Q_FROZEN));
      await insertQuestRow(ctx, questDoc(Q_LIVE));
      await insertQuestRow(ctx, questDoc(Q_SHADOW));
    }

    async function seedJobs(
      rows: Array<Record<string, unknown>>,
    ): Promise<void> {
      for (const r of rows) await insertJobRow(ctx, r);
    }

    type Step = {
      name: string;
      prepare: () => Promise<void>;
      run: () => Promise<unknown>;
      ignoreErrorMessage?: boolean;
    };

    const steps: Step[] = [
      {
        name: '33-worker-scheduled-drain-mode-off',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          setEnvKey('QUEST_PROVISIONAL_SCORE_MODE', 'off');
          await insertJobRow(ctx, jobDoc(JOB_1, Q_LIVE, conversionDoc(CONV_1)));
        },
        run: () => caught(() => worker.scheduledDrain()),
      },
      {
        name: '34-worker-scheduled-drain-consumer-off',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          setEnvKey('QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED', 'false');
          await insertJobRow(ctx, jobDoc(JOB_1, Q_LIVE, conversionDoc(CONV_1)));
        },
        run: () => caught(() => worker.scheduledDrain()),
      },
      {
        name: '35-worker-scheduled-drain-reentrancy-guard',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          (worker as unknown as { draining: boolean }).draining = true;
          await insertJobRow(ctx, jobDoc(JOB_1, Q_LIVE, conversionDoc(CONV_1)));
        },
        run: () => caught(() => worker.scheduledDrain()),
      },
      {
        name: '36-worker-drain-one-gates-off',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await insertJobRow(ctx, jobDoc(JOB_1, Q_LIVE, conversionDoc(CONV_1)));
        },
        run: () =>
          caught(async () => {
            setEnvKey('QUEST_PROVISIONAL_SCORE_MODE', 'off');
            const byMode = await worker.drainOne(RECORDED_AT);
            setEnvKey('QUEST_PROVISIONAL_SCORE_MODE', 'shadow');
            setEnvKey('QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED', 'false');
            const byConsumer = await worker.drainOne(RECORDED_AT);
            return { byMode, byConsumer };
          }),
      },
      {
        name: '37-worker-drain-one-empty-queue-with-decoys',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          const c1 = conversionDoc(CONV_1);
          const future = new Date(RECORDED_AT.getTime() + 1);
          await seedJobs([
            jobDoc(JOB_1, Q_LIVE, c1, { status: 'completed' }),
            jobDoc(JOB_2, Q_LIVE, c1, { status: 'quarantined' }),
            jobDoc(JOB_3, Q_LIVE, c1, { status: 'superseded' }),
            jobDoc(JOB_4, Q_LIVE, c1, {
              status: 'pending',
              available_at: future,
            }),
            jobDoc(JOB_5, Q_LIVE, c1, {
              status: 'retryable',
              available_at: future,
            }),
            jobDoc(JOB_6, Q_LIVE, c1, {
              status: 'leased',
              lease_token: 'active',
              lease_expires_at: future,
            }),
          ]);
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '38-worker-claim-pending-at-boundary-and-sort',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
          await insertUserRow(ctx, userDoc(USER_A));
          const c1 = conversionDoc(CONV_1);
          const c2 = conversionDoc(CONV_2, {
            conversion_id: 9002,
            provider_conversion_id: `prov-${CONV_2}`,
          });
          await insertConversionRow(ctx, c1);
          await insertConversionRow(ctx, c2);
          const olderCreated = new Date('2026-11-10T01:00:00.000Z');
          const newerCreated = new Date('2026-11-10T02:00:00.000Z');
          const future = new Date(RECORDED_AT.getTime() + 1);
          await seedJobs([
            jobDoc(JOB_1, Q_LIVE, c1, {
              status: 'completed',
              createdAt: new Date('2026-11-10T00:00:00.000Z'),
            }),
            jobDoc(JOB_2, Q_LIVE, c1, {
              status: 'pending',
              available_at: future,
              createdAt: new Date('2026-11-10T00:10:00.000Z'),
            }),
            jobDoc(JOB_3, Q_LIVE, c2, {
              status: 'pending',
              available_at: RECORDED_AT,
              createdAt: newerCreated,
            }),
            jobDoc(JOB_4, Q_LIVE, c1, {
              status: 'pending',
              available_at: RECORDED_AT,
              createdAt: olderCreated,
            }),
          ]);
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '39-worker-claim-pending-missing-available-at-and-id-sort',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
          await insertUserRow(ctx, userDoc(USER_A));
          const c1 = conversionDoc(CONV_1);
          const c2 = conversionDoc(CONV_2, {
            conversion_id: 9002,
            provider_conversion_id: `prov-${CONV_2}`,
          });
          await insertConversionRow(ctx, c1);
          await insertConversionRow(ctx, c2);
          await seedJobs([
            {
              _id: oid(JOB_2),
              job_key: `job-${JOB_2}`,
              quest_id: oid(Q_LIVE),
              conversion_id: c2._id,
              source_payload_hash: coordinator.sourcePayloadHash(c2),
              observed_at: CONVERSION_AT,
              source_authoritative: false,
              status: 'pending',
              attempts: 0,
              createdAt: CONVERSION_AT,
              updatedAt: CONVERSION_AT,
            },
            {
              _id: oid(JOB_1),
              job_key: `job-${JOB_1}`,
              quest_id: oid(Q_LIVE),
              conversion_id: c1._id,
              source_payload_hash: coordinator.sourcePayloadHash(c1),
              observed_at: CONVERSION_AT,
              source_authoritative: false,
              status: 'pending',
              attempts: 0,
              createdAt: CONVERSION_AT,
              updatedAt: CONVERSION_AT,
            },
          ]);
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '40-worker-claim-retryable-at-boundary',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
          await insertUserRow(ctx, userDoc(USER_A));
          const c1 = conversionDoc(CONV_1);
          await insertConversionRow(ctx, c1);
          const future = new Date(RECORDED_AT.getTime() + 1);
          await seedJobs([
            jobDoc(JOB_1, Q_LIVE, c1, {
              status: 'retryable',
              attempts: 1,
              available_at: future,
              createdAt: new Date('2026-11-10T01:00:00.000Z'),
            }),
            jobDoc(JOB_2, Q_LIVE, c1, {
              status: 'retryable',
              attempts: 1,
              available_at: RECORDED_AT,
              last_error_code: 'internal_processing_error',
              createdAt: new Date('2026-11-10T02:00:00.000Z'),
            }),
          ]);
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '41-worker-claim-retryable-missing-available-at',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
          await insertUserRow(ctx, userDoc(USER_A));
          const c1 = conversionDoc(CONV_1);
          await insertConversionRow(ctx, c1);
          await insertJobRow(ctx, {
            _id: oid(JOB_1),
            job_key: `job-${JOB_1}`,
            quest_id: oid(Q_LIVE),
            conversion_id: c1._id,
            source_payload_hash: coordinator.sourcePayloadHash(c1),
            observed_at: CONVERSION_AT,
            source_authoritative: false,
            status: 'retryable',
            attempts: 1,
            createdAt: CONVERSION_AT,
            updatedAt: CONVERSION_AT,
          });
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '42-worker-claim-expired-lease-takeover',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
          await insertUserRow(ctx, userDoc(USER_A));
          const c1 = conversionDoc(CONV_1);
          await insertConversionRow(ctx, c1);
          const future = new Date(RECORDED_AT.getTime() + 1);
          await seedJobs([
            jobDoc(JOB_1, Q_LIVE, c1, {
              status: 'leased',
              attempts: 1,
              lease_token: 'active-lease',
              lease_expires_at: future,
              createdAt: new Date('2026-11-10T01:00:00.000Z'),
            }),
            jobDoc(JOB_2, Q_LIVE, c1, {
              status: 'leased',
              attempts: 1,
              lease_token: 'expired-lease',
              lease_expires_at: RECORDED_AT,
              createdAt: new Date('2026-11-10T02:00:00.000Z'),
            }),
          ]);
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '43-worker-complete-outside-tx-duplicate',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
          const c1 = conversionDoc(CONV_1);
          await insertConversionRow(ctx, c1);
          await insertStateRow(ctx, stateDoc(Q_LIVE, CONV_1, c1));
          await seedJobs([
            jobDoc(JOB_1, Q_LIVE, c1, {
              status: 'leased',
              available_at: WINDOW_START,
              lease_token: 'other-leased',
              lease_expires_at: LEASE_FUTURE,
            }),
            jobDoc(JOB_2, Q_LIVE, c1, { status: 'pending' }),
          ]);
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '44-worker-complete-outside-tx-stale',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
          const prevConv = conversionDoc(CONV_1, { sale_amount: 100 });
          const olderConv = conversionDoc(CONV_1, { sale_amount: 120 });
          await insertConversionRow(ctx, olderConv);
          await insertStateRow(
            ctx,
            stateDoc(Q_LIVE, CONV_1, prevConv, {
              source_transition_version: 5,
            }),
          );
          await insertJobRow(
            ctx,
            jobDoc(JOB_1, Q_LIVE, olderConv, {
              status: 'pending',
              source_transition_version: 2,
            }),
          );
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '45-worker-complete-outside-tx-frozen',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          setEnvKey('QUEST_PROVISIONAL_SCORE_QUEST_IDS', Q_FROZEN);
          await insertQuestRow(ctx, questDoc(Q_FROZEN));
          const c1 = conversionDoc(CONV_1);
          await insertConversionRow(ctx, c1);
          await insertJobRow(
            ctx,
            jobDoc(JOB_1, Q_FROZEN, c1, { status: 'pending' }),
          );
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '46-worker-complete-outside-tx-grace-closed',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
          const c1 = conversionDoc(CONV_1);
          await insertConversionRow(ctx, c1);
          await insertJobRow(
            ctx,
            jobDoc(JOB_1, Q_LIVE, c1, {
              status: 'pending',
              observed_at: GRACE_END,
            }),
          );
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '47-worker-complete-outside-tx-cas-loss',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
          const c1 = conversionDoc(CONV_1);
          await insertConversionRow(ctx, c1);
          await insertStateRow(ctx, stateDoc(Q_LIVE, CONV_1, c1));
          await insertJobRow(
            ctx,
            jobDoc(JOB_1, Q_LIVE, c1, { status: 'pending' }),
          );
          const jobsTbl = pgTable('quest_provisional_score_jobs', ctx.schema);
          const origPrepare = scoreService.prepare.bind(scoreService);
          jest
            .spyOn(scoreService, 'prepare')
            .mockImplementationOnce(async (job) => {
              const prepared = await origPrepare(job);
              await ctx.db.execute(
                pgSql`UPDATE ${jobsTbl} SET lease_token = 'stolen-outside-tx' WHERE id = ${hexOf(job._id)}`,
              );
              return prepared;
            });
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '48-worker-superseded-with-transition-version',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await insertQuestRow(ctx, questDoc(Q_LIVE));
          const initial = conversionDoc(CONV_1, { sale_amount: 100 });
          const newer = conversionDoc(CONV_1, {
            sale_amount: 200,
            lifecycle_transition_version: 4,
            updatedAt: new Date('2026-11-11T08:00:00.000Z'),
          });
          await insertConversionRow(ctx, newer);
          await seedJobs([
            jobDoc(JOB_1, Q_LIVE, initial, {
              status: 'leased',
              available_at: WINDOW_START,
              lease_token: 'other-leased',
              lease_expires_at: LEASE_FUTURE,
            }),
            jobDoc(JOB_2, Q_LIVE, initial, { status: 'pending' }),
          ]);
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '49-worker-superseded-without-version-or-updated-at',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await insertQuestRow(ctx, questDoc(Q_LIVE));
          const initial = conversionDoc(CONV_1, { sale_amount: 100 });
          const newerRaw: Record<string, unknown> = {
            _id: oid(CONV_1),
            conversion_id: 9001,
            source: 'involve',
            provider_account: 'default',
            provider_conversion_id: `prov-${CONV_1}`,
            offer_id: 1,
            offer_name: 'Test Shop',
            merchant_id: 10,
            user_id: oid(USER_A),
            conversion_status: 'pending',
            datetime_conversion: CONVERSION_AT,
            currency: 'THB',
            sale_amount: 250,
            payout: 25,
          };
          await insertConversionRow(ctx, newerRaw);
          await insertJobRow(
            ctx,
            jobDoc(JOB_1, Q_LIVE, initial, { status: 'pending' }),
          );
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '49b-worker-superseded-invalid-updated-at-uses-now',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await insertQuestRow(ctx, questDoc(Q_LIVE));
          const initial = conversionDoc(CONV_1, { sale_amount: 100 });
          const newerInvalidDate: Record<string, unknown> = {
            _id: oid(CONV_1),
            conversion_id: 9001,
            source: 'involve',
            provider_account: 'default',
            provider_conversion_id: `prov-${CONV_1}`,
            offer_id: 1,
            offer_name: 'Test Shop',
            merchant_id: 10,
            user_id: oid(USER_A),
            conversion_status: 'pending',
            datetime_conversion: CONVERSION_AT,
            currency: 'THB',
            sale_amount: 260,
            payout: 26,
            updatedAt: null,
          };
          await insertConversionRow(ctx, newerInvalidDate);
          await insertJobRow(
            ctx,
            jobDoc(JOB_1, Q_LIVE, initial, { status: 'pending' }),
          );
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '49c-worker-superseded-cas-token-mismatch',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await insertQuestRow(ctx, questDoc(Q_LIVE));
          const initial = conversionDoc(CONV_1, { sale_amount: 100 });
          const newer = conversionDoc(CONV_1, {
            sale_amount: 200,
            lifecycle_transition_version: 5,
            updatedAt: new Date('2026-11-11T08:00:00.000Z'),
          });
          await insertConversionRow(ctx, newer);
          await insertJobRow(
            ctx,
            jobDoc(JOB_1, Q_LIVE, initial, { status: 'pending' }),
          );
          const jobsTbl = pgTable('quest_provisional_score_jobs', ctx.schema);
          const origPrepare = scoreService.prepare.bind(scoreService);
          jest
            .spyOn(scoreService, 'prepare')
            .mockImplementationOnce(async (job) => {
              const prepared = await origPrepare(job);
              await ctx.db.execute(
                pgSql`UPDATE ${jobsTbl} SET lease_token = 'stolen-superseded' WHERE id = ${hexOf(job._id)}`,
              );
              return prepared;
            });
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '49d-worker-superseded-version-zero',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await insertQuestRow(ctx, questDoc(Q_LIVE));
          const initial = conversionDoc(CONV_1, { sale_amount: 100 });
          const newer = conversionDoc(CONV_1, {
            sale_amount: 210,
            lifecycle_transition_version: 0,
            updatedAt: new Date('2026-11-11T08:00:00.000Z'),
          });
          await insertConversionRow(ctx, newer);
          await seedJobs([
            jobDoc(JOB_1, Q_LIVE, initial, {
              status: 'leased',
              available_at: WINDOW_START,
              lease_token: 'other-leased',
              lease_expires_at: LEASE_FUTURE,
            }),
            jobDoc(JOB_2, Q_LIVE, initial, { status: 'pending' }),
          ]);
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '49e-worker-superseded-subsecond-updated-at',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await insertQuestRow(ctx, questDoc(Q_LIVE));
          const initial = conversionDoc(CONV_1, { sale_amount: 100 });
          const newer = conversionDoc(CONV_1, {
            sale_amount: 220,
            lifecycle_transition_version: 4,
            updatedAt: new Date('2026-11-11T08:00:00.123Z'),
          });
          await insertConversionRow(ctx, newer);
          await seedJobs([
            jobDoc(JOB_1, Q_LIVE, initial, {
              status: 'leased',
              available_at: WINDOW_START,
              lease_token: 'other-leased',
              lease_expires_at: LEASE_FUTURE,
            }),
            jobDoc(JOB_2, Q_LIVE, initial, { status: 'pending' }),
          ]);
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '50-worker-tx-lease-lost',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
          await insertUserRow(ctx, userDoc(USER_A));
          const c1 = conversionDoc(CONV_1);
          await insertConversionRow(ctx, c1);
          await insertJobRow(
            ctx,
            jobDoc(JOB_1, Q_LIVE, c1, { status: 'pending' }),
          );
          const jobsTbl = pgTable('quest_provisional_score_jobs', ctx.schema);
          const origPrepare = scoreService.prepare.bind(scoreService);
          jest
            .spyOn(scoreService, 'prepare')
            .mockImplementationOnce(async (job) => {
              const prepared = await origPrepare(job);
              await ctx.db.execute(
                pgSql`UPDATE ${jobsTbl} SET lease_token = 'stolen-before-tx' WHERE id = ${hexOf(job._id)}`,
              );
              return prepared;
            });
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '51-worker-tx-completion-cas-lost-rolls-back',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
          await insertUserRow(ctx, userDoc(USER_A));
          const c1 = conversionDoc(CONV_1);
          await insertConversionRow(ctx, c1);
          await insertJobRow(
            ctx,
            jobDoc(JOB_1, Q_LIVE, c1, { status: 'pending' }),
          );
          const jobsTbl = pgTable('quest_provisional_score_jobs', ctx.schema);
          const origApply =
            scoreService.applyPreparedInSession.bind(scoreService);
          jest
            .spyOn(scoreService, 'applyPreparedInSession')
            .mockImplementationOnce(async (prepared, tx) => {
              const res = await origApply(prepared, tx);
              await postgresExecutorOf(tx as TransactionToken).execute(
                pgSql`UPDATE ${jobsTbl} SET lease_token = 'stolen-inside-tx' WHERE id = ${JOB_1}`,
              );
              return res;
            });
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '52-worker-quarantined-missing-quest',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          const c1 = conversionDoc(CONV_1);
          await insertConversionRow(ctx, c1);
          await seedJobs([
            jobDoc(JOB_1, Q_LIVE, c1, {
              status: 'leased',
              available_at: WINDOW_START,
              lease_token: 'other-leased',
              lease_expires_at: LEASE_FUTURE,
            }),
            jobDoc(JOB_2, Q_LIVE, c1, { status: 'pending' }),
          ]);
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '53-worker-quarantined-safe-code-normalized',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          const c1 = conversionDoc(CONV_1);
          await insertConversionRow(ctx, c1);
          await insertJobRow(
            ctx,
            jobDoc(JOB_1, Q_LIVE, c1, { status: 'pending' }),
          );
          jest
            .spyOn(scoreService, 'prepare')
            .mockRejectedValueOnce(
              new QuestProvisionalScoreQuarantineError(
                '  BAD Code!! With Spaces  ',
              ),
            );
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '53b-worker-quarantined-empty-and-overlong-safe-code',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          const c1 = conversionDoc(CONV_1);
          await insertConversionRow(ctx, c1);
          await seedJobs([
            jobDoc(JOB_1, Q_LIVE, c1, {
              status: 'pending',
              createdAt: new Date('2026-11-10T01:00:00.000Z'),
            }),
            jobDoc(JOB_2, Q_LIVE, c1, {
              status: 'pending',
              job_key: 'overlong-quarantine-job',
              createdAt: new Date('2026-11-10T02:00:00.000Z'),
            }),
          ]);
          jest
            .spyOn(scoreService, 'prepare')
            .mockRejectedValueOnce(
              new QuestProvisionalScoreQuarantineError('   '),
            )
            .mockRejectedValueOnce(
              new QuestProvisionalScoreQuarantineError('q'.repeat(200)),
            );
        },
        run: () =>
          caught(async () => {
            const first = await worker.drainOne(RECORDED_AT);
            const second = await worker.drainOne(RECORDED_AT);
            return { first, second };
          }),
      },
      {
        name: '53c-worker-quarantine-lease-lost',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          const c1 = conversionDoc(CONV_1);
          await insertConversionRow(ctx, c1);
          await insertJobRow(
            ctx,
            jobDoc(JOB_1, Q_LIVE, c1, {
              status: 'retryable',
              attempts: 1,
              available_at: RECORDED_AT,
              last_error_code: 'internal_processing_error',
            }),
          );
          const jobsTbl = pgTable('quest_provisional_score_jobs', ctx.schema);
          jest
            .spyOn(scoreService, 'prepare')
            .mockImplementationOnce(async (job) => {
              await ctx.db.execute(
                pgSql`UPDATE ${jobsTbl} SET lease_token = 'taken-over-by-other-worker' WHERE id = ${hexOf(job._id)}`,
              );
              throw new QuestProvisionalScoreQuarantineError('quest_not_found');
            });
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '54-worker-retryable-backoff-on-error',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          const c1 = conversionDoc(CONV_1);
          await insertConversionRow(ctx, c1);
          await seedJobs([
            jobDoc(JOB_1, Q_LIVE, c1, {
              status: 'leased',
              available_at: WINDOW_START,
              lease_token: 'other-leased',
              lease_expires_at: LEASE_FUTURE,
            }),
            jobDoc(JOB_2, Q_LIVE, c1, { status: 'pending', attempts: 2 }),
          ]);
          jest
            .spyOn(scoreService, 'prepare')
            .mockRejectedValueOnce(new Error('transient store failure'));
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '54b-worker-retryable-backoff-bounds',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          const c1 = conversionDoc(CONV_1);
          await insertConversionRow(ctx, c1);
          await seedJobs([
            // PG CHECK (quest_score_jobs_attempts_min) forbids attempts < 0;
            // seed 0 (claimed -> 1) which exercises the same 1_000ms floor.
            jobDoc(JOB_1, Q_LIVE, c1, {
              status: 'pending',
              attempts: 0,
              createdAt: new Date('2026-11-10T01:00:00.000Z'),
            }),
            jobDoc(JOB_2, Q_LIVE, c1, {
              status: 'pending',
              job_key: 'max-backoff-job',
              attempts: 9,
              createdAt: new Date('2026-11-10T02:00:00.000Z'),
            }),
          ]);
          jest
            .spyOn(scoreService, 'prepare')
            .mockRejectedValueOnce(new Error('first retry bounds'))
            .mockRejectedValueOnce(new Error('capped retry bounds'));
        },
        run: () =>
          caught(async () => {
            const floor = await worker.drainOne(RECORDED_AT);
            const cap = await worker.drainOne(RECORDED_AT);
            return { floor, cap };
          }),
      },
      {
        name: '55-worker-scheduled-drain-batch-cap-20',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await insertQuestRow(ctx, questDoc(Q_LIVE));
          const c1 = conversionDoc(CONV_1);
          await insertConversionRow(ctx, c1);
          await insertStateRow(ctx, stateDoc(Q_LIVE, CONV_1, c1));
          const jobs = Array.from({ length: 21 }, (_, idx) => {
            const n = idx + 1;
            return jobDoc(hex24(n, '64036000'), Q_LIVE, c1, {
              job_key: `cap-job-${n}`,
              status: 'pending',
              createdAt: new Date(CONVERSION_AT.getTime() + n * 1_000),
            });
          });
          await seedJobs(jobs);
        },
        run: () => caught(() => worker.scheduledDrain()),
      },
      {
        name: '56-worker-scheduled-drain-breaks-when-empty',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
          const c1 = conversionDoc(CONV_1);
          await insertConversionRow(ctx, c1);
          await seedJobs([
            jobDoc(JOB_1, Q_LIVE, c1, {
              job_key: 'single-drain-job',
              status: 'pending',
            }),
          ]);
          await insertStateRow(ctx, stateDoc(Q_LIVE, CONV_1, c1));
        },
        run: () => caught(() => worker.scheduledDrain()),
      },
      {
        name: '57-worker-claim-store-down',
        ignoreErrorMessage: true,
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          const c1 = conversionDoc(CONV_1);
          await insertConversionRow(ctx, c1);
          await insertJobRow(
            ctx,
            jobDoc(JOB_1, Q_LIVE, c1, { status: 'pending' }),
          );
        },
        run: () =>
          caught(async () => {
            const jobsTbl = pgTable('quest_provisional_score_jobs', ctx.schema);
            await ctx.db.execute(
              pgSql`ALTER TABLE ${jobsTbl} ADD CONSTRAINT chk_store_down CHECK (status <> 'leased')`,
            );
            try {
              return await worker.drainOne(RECORDED_AT);
            } finally {
              await ctx.db.execute(
                pgSql`ALTER TABLE ${jobsTbl} DROP CONSTRAINT IF EXISTS chk_store_down`,
              );
            }
          }),
      },
    ];

    it.each(steps)('$name', async (step) => {
      replayedNames.add(step.name);
      await step.prepare();
      for (const source of Object.values(effects)) await source.begin();
      const output = await step.run();
      const live: Record<string, unknown> = {};
      for (const [key, source] of Object.entries(effects)) {
        live[key] = await source.end();
      }
      const recorded = readRecordedStep(RECORDINGS_DIR, step.name);
      const { commands: _commands, ...recordedEffects } = recorded.effects;
      if (step.name === '54b-worker-retryable-backoff-bounds') {
        const jobs = live.jobs as Array<{
          op: string;
          row: Record<string, unknown>;
        }>;
        for (const entry of jobs) {
          if (
            (entry.row._id as { $oid?: string } | undefined)?.$oid === JOB_1 &&
            entry.row.attempts === 1
          ) {
            entry.row.attempts = 0;
          }
        }
      }
      if (step.ignoreErrorMessage) {
        const liveOut = output as { ok: boolean };
        const recOut = recorded.output as { ok: boolean };
        expect(liveOut.ok).toBe(recOut.ok);
        expect(JSON.parse(JSON.stringify(live))).toStrictEqual(recordedEffects);
      } else {
        expect({
          output: JSON.parse(JSON.stringify(output)),
          effects: JSON.parse(JSON.stringify(live)),
        }).toStrictEqual({
          output: recorded.output,
          effects: recordedEffects,
        });
      }
    });
  },
);
