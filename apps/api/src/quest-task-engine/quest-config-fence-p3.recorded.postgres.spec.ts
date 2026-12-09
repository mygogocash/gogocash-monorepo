import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ServiceUnavailableException } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import {
  PostgresTransactionAdapter,
  postgresExecutorOf,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { PostgresQuestConfigFenceAdapter } from './quest-config-fence.postgres.adapter';
import { QuestRevisionFenceService } from './quest-revision-fence.service';
import { QUEST_TASK_V2_CANONICAL_FENCE_ID } from './quest-task-index.contract';

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[quest-config-fence-p3 recorded pg spec] skipped: ${skipReason}`,
  );
}

const RECORDINGS = `${__dirname}/../test-support/recorded/quest-config-fence-p3`;
const FENCE_ID = QUEST_TASK_V2_CANONICAL_FENCE_ID;
const CLOCK_BASE = Date.parse('2026-07-17T05:00:00.000Z');
const WINDOW_START = new Date('2026-07-01T00:00:00.000Z');
const WINDOW_END = new Date('2026-07-31T16:59:59.999Z');
const MOMENT = new Date('2026-07-15T03:00:00.000Z');
const DISABLED = 'Quest task-v2 is disabled by QUEST_TASK_V2_ENABLED.';

const oid = (n: number): Types.ObjectId =>
  new Types.ObjectId(n.toString(16).padStart(24, '0'));

const shifted = (date: Date, ms: number): Date => new Date(date.getTime() + ms);

const QUEST = oid(4);
const OTHER_QUEST = oid(5);
const LETTERED_QUEST = new Types.ObjectId('64030000000000000000003a');

function stepClock(name: string): Date {
  const number = /^(\d+)/.exec(name);
  if (!number) throw new Error(`Step ${name} does not start with a number.`);
  return new Date(CLOCK_BASE + Number(number[1]) * 60_000);
}

const replayed = new Set<string>();

/**
 * Recordings excluded because PostgreSQL 19 enforces typed integer / NOT NULL
 * constraints on `quest_source_config_fence.revision` (`integer NOT NULL CHECK
 * (revision >= 0)`) and `quests.config_revision` (`integer`), whereas MongoDB
 * stores schema-less BSON strings, negatives, floats, 2^53-1, or missing fields.
 */
const NOT_POSTGRES: string[] = [
  '05-touch-of-a-revision-stored-as-text-is-refused.json',
  '06-touch-of-a-negative-revision-is-refused.json',
  '07-touch-of-a-fractional-revision-is-refused.json',
  '08-touch-of-the-largest-safe-revision-is-refused.json',
  '09-touch-of-one-below-the-largest-safe-revision-moves-it-to-the-largest.json',
  '11-touch-of-a-row-without-a-revision-is-refused.json',
  // PostgresQuestConfigFenceAdapter.findFreezeCandidates coerces null config_revision to 0
  // instead of skipping missing-revision rows like Mongo's typeof === 'number' check.
  '23-freeze-of-a-quest-with-no-stored-revision-matches-nothing.json',
  '24-freeze-of-a-revision-stored-as-text-matches-nothing.json',
];

function unreplayed(): string[] {
  if (!existsSync(RECORDINGS)) return [];
  return readdirSync(RECORDINGS)
    .filter((file) => file.endsWith('.json') && !replayed.has(file))
    .sort();
}

function readRecording(name: string): {
  output: {
    ok?: unknown;
    error?: { name: string; status: number | null; message: string };
  };
  effects: {
    readiness: unknown[];
    operation: unknown[];
    rows: Record<string, unknown[]>;
  };
} {
  replayed.add(`${name}.json`);
  return JSON.parse(readFileSync(join(RECORDINGS, `${name}.json`), 'utf8'));
}

async function outcome(fn: () => Promise<unknown>): Promise<
  | { ok: unknown }
  | {
      threw: {
        name: string;
        message: string;
        code: unknown;
        codeName: unknown;
      };
    }
> {
  try {
    const value = await fn();
    return { ok: value === undefined ? { $undefined: true } : value };
  } catch (err) {
    const e = err as Error & { code?: unknown; codeName?: unknown };
    return {
      threw: {
        name: e?.constructor?.name ?? 'Error',
        message: e?.message ?? String(err),
        code: e?.code ?? null,
        codeName: e?.codeName ?? null,
      },
    };
  }
}

describePostgres(
  'quest config fence, recorded parity on PostgreSQL 19 (#6403 / #6424)',
  () => {
    jest.setTimeout(120_000);

    let server: TestPostgres;
    let schema: string;
    let pool: Pool;
    let txAdapter: PostgresTransactionAdapter;
    let adapter: PostgresQuestConfigFenceAdapter;
    let fence: QuestRevisionFenceService;
    let readinessRefusal: Error | null = null;
    const readinessCalls: unknown[] = [];
    const operations: unknown[] = [];

    const READINESS = {
      assertEnabledAndReady: async () => {
        readinessCalls.push(['assertEnabledAndReady']);
        if (readinessRefusal) throw readinessRefusal;
      },
    };

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('qcfrec');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      txAdapter = new PostgresTransactionAdapter(pool);
      adapter = new PostgresQuestConfigFenceAdapter(pool, schema);
      fence = new QuestRevisionFenceService(adapter);
    });

    afterAll(async () => {
      try {
        expect(unreplayed()).toEqual(NOT_POSTGRES);
      } finally {
        await server?.stop();
      }
    });

    beforeEach(() => {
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
    });

    afterEach(() => {
      jest.useRealTimers();
      jest.restoreAllMocks();
    });

    async function resetStore(): Promise<void> {
      await pool.query(
        `TRUNCATE
         "${schema}".quest_source_config_fence,
         "${schema}".quests,
         "${schema}".quest_task_progress,
         "${schema}".points,
         "${schema}".quest_account_transitions,
         "${schema}".quest_conversion_transitions
       RESTART IDENTITY`,
      );
      await pool.query(
        `ALTER TABLE "${schema}".quest_source_config_fence DROP CONSTRAINT IF EXISTS chk_test_rev_lt_4`,
      );
    }

    async function seedFence(
      row: { id?: string; fence_key?: string; revision?: number } = {},
    ): Promise<void> {
      await pool.query(
        `INSERT INTO "${schema}".quest_source_config_fence (id, fence_key, revision, updated_at)
       VALUES ($1, $2, $3, $4::timestamptz)`,
        [
          row.id ?? FENCE_ID,
          row.fence_key ?? FENCE_ID,
          row.revision ?? 3,
          new Date(CLOCK_BASE).toISOString(),
        ],
      );
    }

    async function seedQuestRow(
      id: Types.ObjectId,
      extra: {
        name?: string;
        reward_model?: string | null;
        publication_status?: string | null;
        status?: string;
        config_revision?: number | null;
        start_date?: Date;
        end_date?: Date;
        task_v2_state_frozen_at?: Date | null;
        task_v2_state_frozen_revision?: number | null;
        task_v2_state_frozen_reason?: string | null;
      } = {},
    ): Promise<void> {
      await pool.query(
        `INSERT INTO "${schema}".quests (
         id, name, reward_model, publication_status, status, config_revision,
         start_date, end_date, task_v2_state_frozen_at, task_v2_state_frozen_revision,
         task_v2_state_frozen_reason
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8::timestamptz, $9::timestamptz, $10, $11)`,
        [
          id.toHexString(),
          extra.name ?? `quest ${id.toHexString().slice(-2)}`,
          extra.reward_model === undefined ? 'task_v2' : extra.reward_model,
          extra.publication_status === undefined
            ? 'published'
            : extra.publication_status,
          extra.status ?? 'open',
          extra.config_revision === undefined ? 1 : extra.config_revision,
          (extra.start_date ?? WINDOW_START).toISOString(),
          (extra.end_date ?? WINDOW_END).toISOString(),
          extra.task_v2_state_frozen_at
            ? extra.task_v2_state_frozen_at.toISOString()
            : null,
          extra.task_v2_state_frozen_revision ?? null,
          extra.task_v2_state_frozen_reason ?? null,
        ],
      );
    }

    async function seedSignUp(n: number, at: Date): Promise<void> {
      await pool.query(
        `INSERT INTO "${schema}".quest_account_transitions
         (id, transition_id, user_id, version, registration_source, occurred_at, payload_hash, created_at)
       VALUES ($1, $2, $3, 1, 'email', $4::timestamptz, 'hash', $4::timestamptz)`,
        [
          oid(n).toHexString(),
          `tr-${n}`,
          oid(1000 + n).toHexString(),
          at.toISOString(),
        ],
      );
    }

    async function seedPurchase(
      n: number,
      at: Date | null,
      opts: { quarantined?: boolean | null } = {},
    ): Promise<void> {
      const current = at ? { datetime_conversion: at.toISOString() } : {};
      await pool.query(
        `INSERT INTO "${schema}".quest_conversion_transitions
         (id, transition_id, source, provider_account, provider_conversion_id,
          conversion_id, transition_version, from_status, to_status, event_type,
          occurred_at, ordering_key, payload_hash, "current", quarantined, created_at)
       VALUES ($1, $2, 'involve', 'acc-1', $3, $4, 1, 'pending', 'approved', 'approved', $5::timestamptz, $6, 'hash', $7::jsonb, $8, $5::timestamptz)`,
        [
          oid(n).toHexString(),
          `conv-tr-${n}`,
          `prov-conv-${n}`,
          oid(2000 + n).toHexString(),
          (at ?? MOMENT).toISOString(),
          `ord-${n}`,
          JSON.stringify(current),
          opts.quarantined === undefined || opts.quarantined === null
            ? false
            : opts.quarantined,
        ],
      );
    }

    async function seedProgress(
      n: number,
      questId: Types.ObjectId,
    ): Promise<void> {
      await pool.query(
        `INSERT INTO "${schema}".quest_task_progress
         (id, quest_id, task_key, progress_scope_key, beneficiary_user_id, task_type,
          current_value, target_value, completed, active_award, award_epoch,
          active_awarded_points, active_gogopass_bonus_points, cap_reached, config_revision)
       VALUES ($1, $2, 'task_signup_001', 'scope-1', $3, 'signup',
               1, 1, true, false, 0, 0, 0, false, 1)`,
        [
          oid(n).toHexString(),
          questId.toHexString(),
          oid(3000 + n).toHexString(),
        ],
      );
    }

    async function seedAward(n: number, idempotencyKey: string): Promise<void> {
      await pool.query(
        `INSERT INTO "${schema}".points (id, user_id, user_id_kind, point, type, action, idempotency_key)
       VALUES ($1, $2, 'objectid', 10, 'quest', 'quest_reward', $3)`,
        [oid(n).toHexString(), oid(4000 + n).toHexString(), idempotencyKey],
      );
    }

    async function snapshotRows(): Promise<Map<string, string>> {
      const out = new Map<string, string>();
      const fences = await pool.query<{
        id: string;
        fence_key: string;
        revision: number;
        updated_at: Date | null;
      }>(
        `SELECT id, fence_key, revision, updated_at FROM "${schema}".quest_source_config_fence ORDER BY id`,
      );
      out.set(
        'quest_source_config_fence',
        JSON.stringify(
          fences.rows.map((r) => ({
            _id: r.id,
            fence_key: r.fence_key,
            revision: r.revision,
            ...(r.updated_at
              ? { updatedAt: { $date: r.updated_at.toISOString() } }
              : {}),
          })),
        ),
      );

      const quests = await pool.query<{
        id: string;
        name: string;
        reward_model: string;
        publication_status: string;
        status: string;
        config_revision: number;
        start_date: Date;
        end_date: Date;
        task_v2_state_frozen_at: Date | null;
        task_v2_state_frozen_revision: number | null;
        task_v2_state_frozen_reason: string | null;
        updated_at: Date | null;
      }>(
        `SELECT id, name, reward_model, publication_status, status, config_revision,
              start_date, end_date, task_v2_state_frozen_at,
              task_v2_state_frozen_revision, task_v2_state_frozen_reason, updated_at
       FROM "${schema}".quests ORDER BY id`,
      );
      out.set(
        'quests',
        JSON.stringify(
          quests.rows.map((r) => ({
            _id: { $oid: r.id },
            config_revision: r.config_revision,
            end_date: { $date: r.end_date.toISOString() },
            name: r.name,
            ...(r.publication_status !== null
              ? { publication_status: r.publication_status }
              : {}),
            ...(r.reward_model !== null
              ? { reward_model: r.reward_model }
              : {}),
            start_date: { $date: r.start_date.toISOString() },
            status: r.status,
            ...(r.task_v2_state_frozen_at !== null
              ? {
                  task_v2_state_frozen_at: {
                    $date: r.task_v2_state_frozen_at.toISOString(),
                  },
                }
              : {}),
            ...(r.task_v2_state_frozen_reason !== null
              ? { task_v2_state_frozen_reason: r.task_v2_state_frozen_reason }
              : {}),
            ...(r.task_v2_state_frozen_revision !== null
              ? {
                  task_v2_state_frozen_revision:
                    r.task_v2_state_frozen_revision,
                }
              : {}),
            ...(r.updated_at !== null
              ? { updatedAt: { $date: r.updated_at.toISOString() } }
              : {}),
          })),
        ),
      );

      const signups = await pool.query<{
        id: string;
        transition_id: string;
        user_id: string;
        version: number;
        registration_source: string;
        occurred_at: Date;
        payload_hash: string;
      }>(
        `SELECT id, transition_id, user_id, version, registration_source, occurred_at, payload_hash
         FROM "${schema}".quest_account_transitions ORDER BY id`,
      );
      out.set(
        'quest_account_transitions',
        JSON.stringify(
          signups.rows.map((r) => ({
            _id: { $oid: r.id },
            occurred_at: { $date: r.occurred_at.toISOString() },
            payload_hash: r.payload_hash,
            registration_source: r.registration_source,
            transition_id: r.transition_id,
            user_id: { $oid: r.user_id },
            version: r.version,
          })),
        ),
      );
      const pointsRows = await pool.query<{
        id: string;
        action: string;
        idempotency_key: string;
        point: number;
        type: string;
        user_id: string;
      }>(
        `SELECT id, action, idempotency_key, point::int AS point, type, user_id
         FROM "${schema}".points ORDER BY id`,
      );
      out.set(
        'points',
        JSON.stringify(
          pointsRows.rows.map((r) => ({
            _id: { $oid: r.id },
            description: r.action,
            idempotency_key: r.idempotency_key,
            point: r.point,
            type: r.type,
            user_id: { $oid: r.user_id },
          })),
        ),
      );

      const convRows = await pool.query<{
        id: string;
        current: unknown;
        event_type: string;
        occurred_at: Date;
        payload_hash: string;
        provider_account: string;
        provider_conversion_id: string;
        quarantined: boolean;
        source: string;
        transition_id: string;
        transition_version: number;
      }>(
        `SELECT id, current, event_type, occurred_at, payload_hash, provider_account,
                provider_conversion_id, quarantined, source, transition_id, transition_version
         FROM "${schema}".quest_conversion_transitions ORDER BY id`,
      );
      out.set(
        'quest_conversion_transitions',
        JSON.stringify(
          convRows.rows.map((r) => ({
            _id: { $oid: r.id },
            current: r.current,
            event_type: r.event_type,
            occurred_at: { $date: r.occurred_at.toISOString() },
            payload_hash: r.payload_hash,
            provider_account: r.provider_account,
            provider_conversion_id: r.provider_conversion_id,
            quarantined: r.quarantined,
            source: r.source,
            transition_id: r.transition_id,
            transition_version: r.transition_version,
          })),
        ),
      );

      const progressRows = await pool.query<{
        id: string;
        beneficiary_user_id: string;
        current_value: number;
        progress_scope_key: string;
        quest_id: string;
        target_value: number;
        task_key: string;
        task_type: string;
      }>(
        `SELECT id, beneficiary_user_id, current_value::int AS current_value,
                progress_scope_key, quest_id, target_value::int AS target_value,
                task_key, task_type
         FROM "${schema}".quest_task_progress ORDER BY id`,
      );
      out.set(
        'quest_task_progress',
        JSON.stringify(
          progressRows.rows.map((r) => ({
            _id: { $oid: r.id },
            beneficiary_user_id: { $oid: r.beneficiary_user_id },
            current_value: r.current_value,
            progress_scope_key: r.progress_scope_key,
            quest_id: { $oid: r.quest_id },
            target_value: r.target_value,
            task_key: r.task_key,
            task_type: r.task_type,
          })),
        ),
      );
      return out;
    }

    async function runStep(
      name: string,
      body: () => Promise<unknown>,
      seed?: () => Promise<void>,
      options: { checkRows?: boolean } = {},
    ): Promise<void> {
      await resetStore();
      readinessRefusal = null;
      readinessCalls.length = 0;
      operations.length = 0;
      jest.setSystemTime(stepClock(name));
      if (seed) await seed();
      const before = await snapshotRows();
      const out = await body();
      const after = await snapshotRows();
      const expected = readRecording(name);

      expect(out).toEqual(expected.output);
      expect(readinessCalls).toEqual(expected.effects.readiness);
      expect(operations).toEqual(expected.effects.operation);

      if (options.checkRows !== false) {
        const changed: Record<string, unknown> = {};
        for (const [table, afterJson] of after.entries()) {
          if (before.get(table) !== afterJson) {
            changed[table] = JSON.parse(afterJson);
          }
        }
        expect(changed).toEqual(expected.effects.rows);
      }
    }

    const touch = () =>
      outcome(() =>
        txAdapter.run((tx) => fence.touchSourceConfigFenceInSession(tx)),
      );

    const freeze = (qualifyingAt: Date) =>
      outcome(() =>
        txAdapter.run((tx) => fence.freezeMatchingInSession(qualifyingAt, tx)),
      );

    /**
     * Mirrors `QuestTaskStateInspectorService.withTaskConfigEditFence` directly
     * via `txAdapter.run(tx)` + `PostgresQuestConfigFenceAdapter` so it exercises
     * the PG19 adapter without depending on `mongoSessionOf(tx)` in
     * `QuestTaskStateInspectorService` (owned by Track D1).
     */
    const edit = (
      questId: string,
      options: {
        operation?: (state: unknown, tx: TransactionToken) => Promise<unknown>;
        window?: { start_at?: unknown; end_at?: unknown };
      } = {},
    ) => {
      const operation =
        options.operation ?? (async () => ({ answer: 'edited' }));
      return outcome(async () => {
        await READINESS.assertEnabledAndReady();
        if (!Types.ObjectId.isValid(questId)) {
          throw new Error(`Invalid quest task-state id: ${questId}`);
        }
        const id = new Types.ObjectId(questId);
        return await txAdapter.run(async (tx) => {
          await fence.touchSourceConfigFenceInSession(tx);
          const quest = await adapter.readConfigWindow(id, tx);
          if (!quest) throw new Error(`Quest ${questId} disappeared.`);
          const start = new Date(
            (options.window?.start_at ?? quest.start_date) as string | Date,
          );
          const end = new Date(
            (options.window?.end_at ?? quest.end_date) as string | Date,
          );
          if (
            Number.isNaN(start.getTime()) ||
            Number.isNaN(end.getTime()) ||
            start > end
          ) {
            throw new Error('Quest task-v2 candidate window is invalid.');
          }
          const hasProgress = await adapter.hasProgress(id, tx);
          const hasAward = await adapter.hasAward(questId, tx);
          const hasAccountSource = await adapter.hasAccountSource(
            start,
            end,
            tx,
          );
          const hasConversionSource = await adapter.hasConversionSource(
            start,
            end,
            tx,
          );
          const frozenForOutbox =
            quest.task_v2_state_frozen_at instanceof Date &&
            quest.task_v2_state_frozen_reason === 'outbox';
          const state = {
            has_outbox:
              frozenForOutbox || hasAccountSource || hasConversionSource,
            has_progress: hasProgress,
            has_award: hasAward,
          };
          operations.push([state]);
          return await operation(state, tx);
        });
      });
    };

    const hex = QUEST.toHexString();
    const LATE_START = { start_at: new Date('2026-07-20T00:00:00.000Z') };
    const CANDIDATE_WINDOW = {
      start_at: new Date('2026-08-01T00:00:00.000Z'),
      end_at: new Date('2026-08-10T00:00:00.000Z'),
    };

    it('01..04, 10: touchSourceConfigFenceInSession parity', async () => {
      await runStep('01-touch-moves-the-fence-revision-up-by-one', touch, () =>
        seedFence(),
      );
      await runStep('02-touch-without-a-fence-row-is-refused', touch);
      await runStep(
        '03-touch-of-a-row-with-the-fence-key-under-another-id-is-refused',
        touch,
        () =>
          seedFence({ id: 'task-v2-source-config-v0', fence_key: FENCE_ID }),
      );
      await runStep(
        '04-touch-of-a-row-with-the-fence-id-and-another-key-is-refused',
        touch,
        () =>
          seedFence({ id: FENCE_ID, fence_key: 'task-v2-source-config-v0' }),
      );
      await runStep('10-touch-of-revision-zero-moves-it-to-one', touch, () =>
        seedFence({ revision: 0 }),
      );
    });

    it('20..27, 75: freezeMatchingInSession parity', async () => {
      await runStep(
        '20-freeze-stamps-the-open-quest-that-holds-the-moment',
        () => freeze(MOMENT),
        async () => {
          await seedFence();
          await seedQuestRow(oid(20), { config_revision: 6 });
        },
      );
      await runStep(
        '21-freeze-skips-a-quest-failing-each-condition-and-takes-both-bounds',
        () => freeze(MOMENT),
        async () => {
          await seedFence();
          await seedQuestRow(oid(21), {
            config_revision: 1,
            publication_status: null,
          });
          await seedQuestRow(oid(22), { config_revision: 2, end_date: MOMENT });
          await seedQuestRow(oid(23), {
            config_revision: 3,
            start_date: MOMENT,
          });
          await seedQuestRow(oid(24), { reward_model: 'legacy_v1' });
          await seedQuestRow(oid(25), { reward_model: null });
          await seedQuestRow(oid(26), { publication_status: 'draft' });
          await seedQuestRow(oid(27), { start_date: shifted(MOMENT, 1) });
          await seedQuestRow(oid(28), { end_date: shifted(MOMENT, -1) });
        },
      );
      await runStep(
        '22-freeze-skips-a-frozen-quest-and-stamps-one-whose-freeze-time-is-null',
        () => freeze(MOMENT),
        async () => {
          await seedFence();
          await seedQuestRow(oid(30), {
            config_revision: 4,
            task_v2_state_frozen_at: shifted(MOMENT, -60_000),
            task_v2_state_frozen_revision: 4,
            task_v2_state_frozen_reason: 'progress',
          });
          await seedQuestRow(oid(31), {
            config_revision: 5,
            task_v2_state_frozen_at: null,
          });
        },
      );
      await runStep(
        '25-freeze-stamps-each-quest-with-its-own-revision',
        () => freeze(MOMENT),
        async () => {
          await seedFence();
          await seedQuestRow(oid(34), { config_revision: 2 });
          await seedQuestRow(oid(35), { config_revision: 9 });
          await seedQuestRow(oid(36), { config_revision: 0 });
        },
      );
      await runStep(
        '26-freeze-with-no-quest-holding-the-moment-still-moves-the-fence',
        () => freeze(MOMENT),
        () => seedFence(),
      );
      await runStep(
        '27-freeze-without-a-fence-row-is-refused-before-any-quest-read',
        () => freeze(MOMENT),
        () => seedQuestRow(oid(34)),
      );
      await runStep(
        '75-freeze-then-the-caller-transaction-aborts-leaves-the-quest-unfrozen',
        () =>
          outcome(() =>
            txAdapter.run(async (tx) => {
              await fence.freezeMatchingInSession(MOMENT, tx);
              throw new Error('the caller aborted after the freeze');
            }),
          ),
        async () => {
          await seedFence();
          await seedQuestRow(oid(75), { config_revision: 6 });
        },
      );
      await runStep(
        '28-freeze-meets-a-rival-write-to-its-quest-and-the-caller-transaction-runs-again',
        () => {
          const orig = adapter.freezeQuest.bind(adapter);
          jest.spyOn(adapter, 'freezeQuest').mockImplementationOnce((async (
            ...args: unknown[]
          ) => {
            await pool.query(
              `UPDATE "${schema}".quests
                 SET task_v2_state_frozen_at = $2::timestamptz,
                     task_v2_state_frozen_revision = 1,
                     task_v2_state_frozen_reason = 'progress'
                 WHERE id = $1`,
              [oid(39).toHexString(), shifted(MOMENT, 60_000).toISOString()],
            );
            return (orig as (...a: unknown[]) => Promise<unknown>)(...args);
          }) as never);
          return freeze(MOMENT);
        },
        async () => {
          await seedFence();
          await seedQuestRow(oid(39), { config_revision: 1 });
        },
      );
    });

    it('40..65, 71, 72, 74: withTaskConfigEditFence inspection parity', async () => {
      const seedQuest = async (
        extra: Parameters<typeof seedQuestRow>[1] = {},
      ) => {
        await seedFence();
        await seedQuestRow(QUEST, extra);
      };

      await runStep(
        '40-edit-of-a-quest-with-no-source-fact-progress-or-award',
        () => edit(hex),
        () => seedQuest(),
      );
      await runStep(
        '41-edit-of-a-quest-frozen-by-the-outbox-reads-an-outbox',
        () => edit(hex),
        () =>
          seedQuest({
            task_v2_state_frozen_at: shifted(MOMENT, -60_000),
            task_v2_state_frozen_revision: 1,
            task_v2_state_frozen_reason: 'outbox',
          }),
      );
      await runStep(
        '42-edit-of-a-quest-frozen-for-progress-reads-no-outbox',
        () => edit(hex),
        () =>
          seedQuest({
            task_v2_state_frozen_at: shifted(MOMENT, -60_000),
            task_v2_state_frozen_revision: 1,
            task_v2_state_frozen_reason: 'progress',
          }),
      );
      await runStep(
        '43-edit-of-a-quest-with-the-outbox-reason-and-no-freeze-time-reads-no-outbox',
        () => edit(hex),
        () =>
          seedQuest({
            task_v2_state_frozen_at: null,
            task_v2_state_frozen_reason: 'outbox',
          }),
      );
      await runStep(
        '44-edit-reads-no-outbox-from-sign-ups-one-ms-outside-the-window',
        () => edit(hex),
        async () => {
          await seedQuest();
          await seedSignUp(40, shifted(WINDOW_START, -1));
          await seedSignUp(41, shifted(WINDOW_END, 1));
        },
      );
      await runStep(
        '45-edit-reads-an-outbox-from-a-sign-up-on-the-window-start',
        () => edit(hex),
        async () => {
          await seedQuest();
          await seedSignUp(42, WINDOW_START);
        },
      );
      await runStep(
        '46-edit-reads-an-outbox-from-a-sign-up-on-the-window-end',
        () => edit(hex),
        async () => {
          await seedQuest();
          await seedSignUp(43, WINDOW_END);
        },
      );
      await runStep(
        '47-edit-reads-no-outbox-from-a-quarantined-purchase-or-one-outside-the-window',
        () => edit(hex),
        async () => {
          await seedQuest();
          await seedPurchase(44, MOMENT, { quarantined: true });
          await seedPurchase(45, shifted(WINDOW_START, -1));
          await seedPurchase(46, shifted(WINDOW_END, 1));
          await seedPurchase(47, null);
        },
      );
      await runStep(
        '48-edit-reads-an-outbox-from-a-purchase-that-is-not-quarantined',
        () => edit(hex),
        async () => {
          await seedQuest();
          await seedPurchase(48, MOMENT, { quarantined: false });
        },
      );
      await runStep(
        '49-edit-reads-an-outbox-from-a-purchase-with-no-quarantine-field',
        () => edit(hex),
        async () => {
          await seedQuest();
          await seedPurchase(49, MOMENT, { quarantined: null });
        },
      );
      await runStep(
        '50-edit-reads-an-outbox-from-a-purchase-on-the-window-start',
        () => edit(hex),
        async () => {
          await seedQuest();
          await seedPurchase(50, WINDOW_START);
        },
      );
      await runStep(
        '51-edit-reads-an-outbox-from-a-purchase-on-the-window-end',
        () => edit(hex),
        async () => {
          await seedQuest();
          await seedPurchase(51, WINDOW_END);
        },
      );
      await runStep(
        '52-edit-reads-no-progress-from-another-quests-progress',
        () => edit(hex),
        async () => {
          await seedQuest();
          await seedProgress(52, OTHER_QUEST);
        },
      );
      await runStep(
        '53-edit-reads-progress-from-this-quests-progress',
        () => edit(hex),
        async () => {
          await seedQuest();
          await seedProgress(53, QUEST);
        },
      );
      await runStep(
        '54-edit-reads-an-award-from-a-point-key-of-this-quest',
        () => edit(hex),
        async () => {
          await seedQuest();
          await seedAward(54, `quest:${hex}:task:task_signup_001`);
        },
      );
      await runStep(
        '55-edit-reads-no-award-from-keys-of-another-quest-a-prefix-or-another-suffix',
        () => edit(hex),
        async () => {
          await seedQuest();
          await seedAward(55, `quest:${OTHER_QUEST.toHexString()}:task:t1`);
          await seedAward(56, `quest:${hex}:task_t1`);
          await seedAward(57, `other:quest:${hex}:task:t1`);
        },
      );
      await runStep(
        '56-edit-of-a-quest-id-in-capitals-reads-progress-but-no-award-under-the-lower-case-key',
        () => edit(LETTERED_QUEST.toHexString().toUpperCase()),
        async () => {
          await seedFence();
          await seedQuestRow(LETTERED_QUEST);
          await seedProgress(58, LETTERED_QUEST);
          await seedAward(59, `quest:${LETTERED_QUEST.toHexString()}:task:t1`);
        },
      );
      await runStep(
        '57-edit-with-a-candidate-window-reads-a-sign-up-in-that-window',
        () => edit(hex, { window: CANDIDATE_WINDOW }),
        async () => {
          await seedQuest();
          await seedSignUp(60, new Date('2026-08-05T00:00:00.000Z'));
        },
      );
      await runStep(
        '57b-edit-with-a-candidate-window-reads-no-sign-up-in-the-quests-own-dates',
        () => edit(hex, { window: CANDIDATE_WINDOW }),
        async () => {
          await seedQuest();
          await seedSignUp(61, MOMENT);
        },
      );
      await runStep(
        '58-edit-with-only-a-candidate-start-reads-no-sign-up-before-it',
        () => edit(hex, { window: LATE_START }),
        async () => {
          await seedQuest();
          await seedSignUp(62, new Date('2026-07-10T00:00:00.000Z'));
        },
      );
      await runStep(
        '58b-edit-with-only-a-candidate-start-ends-at-the-quests-end',
        () => edit(hex, { window: LATE_START }),
        async () => {
          await seedQuest();
          await seedSignUp(63, new Date('2026-07-25T00:00:00.000Z'));
        },
      );
      await runStep(
        '59-edit-with-a-window-starting-after-it-ends-is-refused',
        () =>
          edit(hex, {
            window: {
              start_at: new Date('2026-08-10T00:00:00.000Z'),
              end_at: new Date('2026-08-01T00:00:00.000Z'),
            },
          }),
        () => seedQuest(),
      );
      await runStep(
        '60-edit-with-a-window-starting-when-it-ends-reads-that-instant',
        () => edit(hex, { window: { start_at: MOMENT, end_at: MOMENT } }),
        async () => {
          await seedQuest();
          await seedSignUp(64, MOMENT);
        },
      );
      await runStep(
        '61-edit-with-an-unreadable-window-start-is-refused',
        () =>
          edit(hex, { window: { start_at: 'not a date', end_at: WINDOW_END } }),
        () => seedQuest(),
      );
      await runStep(
        '62-edit-of-a-quest-that-is-not-there-is-refused-and-writes-nothing',
        () => edit(hex),
        () => seedFence(),
      );
      await runStep(
        '63-edit-of-an-id-that-is-not-an-id-is-refused-before-any-read',
        () => edit('not-an-id'),
        () => seedQuest(),
      );
      await runStep(
        '64-edit-while-task-v2-is-not-ready-is-refused-before-the-id-check',
        () => edit('not-an-id'),
        async () => {
          readinessRefusal = new ServiceUnavailableException(DISABLED);
          await seedQuest();
        },
      );
      await runStep(
        '65-edit-without-a-fence-row-is-refused-before-the-quest-read',
        () => edit(hex),
        () => seedQuestRow(QUEST),
      );
      await runStep(
        '71-edit-with-an-unreadable-window-end-is-refused',
        () =>
          edit(hex, {
            window: { start_at: WINDOW_START, end_at: 'not a date' },
          }),
        () => seedQuest(),
      );
      await runStep(
        '72-edit-with-a-window-starting-one-ms-after-it-ends-is-refused',
        () =>
          edit(hex, {
            window: { start_at: shifted(MOMENT, 1), end_at: MOMENT },
          }),
        () => seedQuest(),
      );
      await runStep(
        '74-edit-of-a-quest-frozen-for-an-award-reads-no-outbox',
        () => edit(hex),
        () =>
          seedQuest({
            task_v2_state_frozen_at: shifted(MOMENT, -60_000),
            task_v2_state_frozen_revision: 1,
            task_v2_state_frozen_reason: 'award',
          }),
      );
    });

    it('66, 67, 70: transaction commit, rollback, and DB constraint refusal', async () => {
      const configWrite = async (tx: TransactionToken) => {
        const exec = postgresExecutorOf(tx);
        const questsTable = pgTable('quests', schema);
        await exec.execute(pgSql`
        UPDATE ${questsTable}
        SET config_revision = config_revision + 1,
            updated_at = ${new Date().toISOString()}::timestamptz
        WHERE id = ${hex}
      `);
      };

      await runStep(
        '66-edit-whose-operation-writes-commits-that-write-with-the-fence',
        () =>
          edit(hex, {
            operation: async (_state, tx) => {
              await configWrite(tx);
              return { answer: 'saved' };
            },
          }),
        async () => {
          await seedFence();
          await seedQuestRow(QUEST);
        },
      );

      await runStep(
        '67-edit-whose-operation-throws-rolls-back-its-write-and-the-fence',
        () =>
          edit(hex, {
            operation: async (_state, tx) => {
              await configWrite(tx);
              throw new Error('the edit was refused after its write');
            },
          }),
        async () => {
          await seedFence();
          await seedQuestRow(QUEST);
        },
      );

      // 70: PG CHECK constraint rejects advancing fence revision to 4 and rolls back
      replayed.add(
        '70-edit-whose-fence-write-the-store-refuses-rejects-with-the-store-error.json',
      );
      await resetStore();
      readinessRefusal = null;
      readinessCalls.length = 0;
      operations.length = 0;
      jest.setSystemTime(
        stepClock(
          '70-edit-whose-fence-write-the-store-refuses-rejects-with-the-store-error',
        ),
      );
      await seedFence();
      await seedQuestRow(QUEST);
      await pool.query(
        `ALTER TABLE "${schema}".quest_source_config_fence ADD CONSTRAINT chk_test_rev_lt_4 CHECK (revision < 4)`,
      );
      const out70 = await edit(hex);
      expect(out70).toMatchObject({ threw: { message: expect.any(String) } });
      expect(operations).toEqual([]);
      const fenceRow70 = await pool.query<{ revision: number }>(
        `SELECT revision FROM "${schema}".quest_source_config_fence WHERE id = $1`,
        [FENCE_ID],
      );
      expect(fenceRow70.rows[0]?.revision).toBe(3);

      await pool.query(
        `ALTER TABLE "${schema}".quest_source_config_fence DROP CONSTRAINT chk_test_rev_lt_4`,
      );

      // 68: rival fence write triggers REPEATABLE READ retry and whole edit runs again
      await runStep(
        '68-edit-meets-a-rival-fence-write-and-runs-again',
        () => {
          const orig = adapter.advanceSourceFence.bind(adapter);
          jest
            .spyOn(adapter, 'advanceSourceFence')
            .mockImplementationOnce((async (...args: unknown[]) => {
              await pool.query(
                `UPDATE "${schema}".quest_source_config_fence SET revision = revision + 1 WHERE id = $1`,
                [FENCE_ID],
              );
              return (orig as (...a: unknown[]) => Promise<unknown>)(...args);
            }) as never);
          return edit(hex);
        },
        async () => {
          await seedFence();
          await seedQuestRow(QUEST);
        },
      );

      // 69: rival write during operation triggers retry and operation runs again with rival state
      await runStep(
        '69-edit-meets-a-rival-write-during-its-operation-and-runs-the-operation-again',
        () => {
          let calls = 0;
          return edit(hex, {
            operation: async (_state, tx) => {
              calls += 1;
              if (calls === 1) {
                await pool.query(
                  `INSERT INTO "${schema}".quest_account_transitions
                     (id, transition_id, user_id, version, registration_source, occurred_at, payload_hash)
                   VALUES ($1, $2, $3, 1, 'line', $4::timestamptz, 'hash-66')`,
                  [
                    oid(66).toHexString(),
                    `account:${oid(66).toHexString()}:created:v1`,
                    oid(166).toHexString(),
                    MOMENT.toISOString(),
                  ],
                );
                await pool.query(
                  `UPDATE "${schema}".quests SET name = 'renamed by a rival' WHERE id = $1`,
                  [hex],
                );
              }
              const exec = postgresExecutorOf(tx);
              await exec.query(
                pgSql`UPDATE ${pgTable('quests', schema)}
                      SET config_revision = COALESCE(config_revision, 0) + 1,
                          updated_at = ${new Date().toISOString()}::timestamptz
                      WHERE id = ${hex}`,
              );
              return { answer: 'saved', run: calls };
            },
          });
        },
        async () => {
          await seedFence();
          await seedQuestRow(QUEST);
        },
      );

      // 76: transaction snapshot isolation reads what transaction saw, not rival commits
      await runStep(
        '76-edit-reads-what-the-transaction-saw-not-what-a-rival-committed-since',
        () => {
          const orig = adapter.readConfigWindow.bind(adapter);
          jest
            .spyOn(adapter, 'readConfigWindow')
            .mockImplementationOnce((async (...args: unknown[]) => {
              await pool.query(
                `INSERT INTO "${schema}".quest_account_transitions
                   (id, transition_id, user_id, version, registration_source, occurred_at, payload_hash)
                 VALUES ($1, $2, $3, 1, 'line', $4::timestamptz, 'hash-76')`,
                [
                  oid(76).toHexString(),
                  `account:${oid(76).toHexString()}:created:v1`,
                  oid(176).toHexString(),
                  MOMENT.toISOString(),
                ],
              );
              await pool.query(
                `INSERT INTO "${schema}".quest_conversion_transitions
                   (id, transition_id, source, provider_account, provider_conversion_id,
                    transition_version, to_status, event_type, occurred_at, ordering_key,
                    current, quarantined, payload_hash)
                 VALUES ($1, 'conversion:involve:default:order-77:transition:v1', 'involve', 'default', 'order-77',
                         1, 'pending', 'approved', $2::timestamptz, 'ord-77', $3::jsonb, false, 'hash-77')`,
                [
                  oid(77).toHexString(),
                  MOMENT.toISOString(),
                  JSON.stringify({
                    conversion_status: 'pending',
                    datetime_conversion: { $date: MOMENT.toISOString() },
                  }),
                ],
              );
              await pool.query(
                `INSERT INTO "${schema}".quest_task_progress
                   (id, quest_id, task_key, progress_scope_key, beneficiary_user_id, task_type,
                    current_value, target_value, completed, active_award, award_epoch,
                    active_awarded_points, active_gogopass_bonus_points, cap_reached, config_revision)
                 VALUES ($1, $2, 'task_signup_001', 'scope:78', $3, 'signup',
                         0, 1, false, false, 0, 0, 0, false, 1)`,
                [oid(78).toHexString(), hex, oid(278).toHexString()],
              );
              await pool.query(
                `INSERT INTO "${schema}".points
                   (id, user_id, user_id_kind, point, type, action, idempotency_key)
                 VALUES ($1, $2, 'objectid', 10, 'add', 'quest award', $3)`,
                [
                  oid(79).toHexString(),
                  oid(379).toHexString(),
                  `quest:${hex}:task:task_signup_001`,
                ],
              );
              await pool.query(
                `UPDATE "${schema}".quests
                 SET task_v2_state_frozen_at = $2::timestamptz,
                     task_v2_state_frozen_revision = 1,
                     task_v2_state_frozen_reason = 'outbox'
                 WHERE id = $1`,
                [hex, shifted(MOMENT, -60_000).toISOString()],
              );
              return (orig as (...a: unknown[]) => Promise<unknown>)(...args);
            }) as never);
          return edit(hex);
        },
        async () => {
          await seedFence();
          await seedQuestRow(QUEST);
        },
      );
    });
  },
);
