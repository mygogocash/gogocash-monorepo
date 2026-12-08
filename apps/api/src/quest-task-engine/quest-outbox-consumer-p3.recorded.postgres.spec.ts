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

import { QuestOutboxConsumerService } from './quest-outbox-consumer.service';
import { PostgresQuestOutboxDrainAdapter } from './quest-outbox-drain.postgres.adapter';

jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomUUID: () => {
      const slot = globalThis as { __questOutboxConsumerP3PgUuids?: number };
      slot.__questOutboxConsumerP3PgUuids =
        (slot.__questOutboxConsumerP3PgUuids ?? 0) + 1;
      return `00000000-0000-4000-8000-${String(
        slot.__questOutboxConsumerP3PgUuids,
      ).padStart(12, '0')}`;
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
    `[quest-outbox-consumer-p3 recorded pg spec] skipped: ${skipReason}`,
  );
}

const RECORDINGS = `${__dirname}/../test-support/recorded/quest-outbox-consumer-p3`;
const CLOCK_BASE = Date.parse('2026-07-17T05:00:00.000Z');
const EARLY = new Date('2026-07-16T00:00:00.000Z');
const FUTURE = new Date('2026-07-18T00:00:00.000Z');
const NOT_READY = 'Quest task-v2 readiness failed.';

const oid = (n: number): Types.ObjectId =>
  new Types.ObjectId(`64030000000000000000${String(n).padStart(4, '0')}`);

function stepClock(name: string): Date {
  const number = /^(\d+)/.exec(name);
  if (!number) throw new Error(`Step ${name} does not start with a number.`);
  return new Date(CLOCK_BASE + Number(number[1]) * 60_000);
}

const replayed = new Set<string>();

/**
 * Excluded recordings:
 * - `17`, `44`: `0048_quest_task_engine_tables.sql` enforces
 *   `attempts integer NOT NULL CHECK (attempts >= 0)`, rejecting BSON text or
 *   negative `attempts`.
 * - `80..83`: full-stack `QuestTaskAwardService` + `PointModule` integration,
 *   which lives under founder-locked `apps/api/src/point/**`.
 */
const NOT_POSTGRES: string[] = [
  '17-a-row-whose-attempts-are-text-fails-every-lease-and-holds-up-the-rows-behind-it.json',
  '44-a-failure-of-a-row-whose-attempts-were-below-zero-waits-one-second.json',
  '80-a-real-sign-up-award-commits-in-the-drains-transaction-with-the-completion.json',
  '81-a-replayed-event-whose-award-committed-pays-nothing-again-and-mails-the-same-key.json',
  '82-a-real-award-that-fails-after-its-last-write-rolls-every-write-back.json',
  '83-two-drains-at-once-pay-the-award-once.json',
];

function unreplayed(): string[] {
  if (!existsSync(RECORDINGS)) return [];
  return readdirSync(RECORDINGS)
    .filter((file) => file.endsWith('.json') && !replayed.has(file))
    .sort();
}

function readRecording(name: string): {
  output: { ok?: unknown; threw?: { name: string; message: string } };
  effects: {
    rows: Record<string, unknown[]>;
  };
} {
  replayed.add(`${name}.json`);
  return JSON.parse(readFileSync(join(RECORDINGS, `${name}.json`), 'utf8'));
}

async function outcome(
  fn: () => Promise<unknown>,
): Promise<{ ok: unknown } | { threw: { name: string; message: string } }> {
  try {
    const value = await fn();
    return { ok: value === undefined ? { $undefined: true } : value };
  } catch (err) {
    const e = err as Error;
    return {
      threw: {
        name: e?.constructor?.name ?? 'Error',
        message: e?.message ?? String(err),
      },
    };
  }
}

describePostgres(
  'quest outbox consumer, recorded parity on PostgreSQL 19 (#6403 / #6424)',
  () => {
    jest.setTimeout(120_000);

    let server: TestPostgres;
    let schema: string;
    let pool: Pool;
    let txAdapter: PostgresTransactionAdapter;
    let drainAdapter: PostgresQuestOutboxDrainAdapter;
    let service: QuestOutboxConsumerService;
    let serviceNoMail: QuestOutboxConsumerService;
    let v2Enabled = true;
    let readinessRefusal: Error | null = null;
    let prefetchResponder: (event: unknown) => Promise<unknown> = async () =>
      undefined;
    let processOutboxResponder: (
      event: unknown,
      tx: TransactionToken,
      run: number,
    ) => Promise<unknown> = async () => ({
      outcome: 'applied',
      effects: [],
    });
    let snapshotResponder: (
      questId: string,
      userId: string,
    ) => Promise<unknown> = async () => ({
      complete: false,
      tasks_completed: 0,
      points_awarded: 0,
    });
    let captureResponder: (...args: unknown[]) => Promise<void> = async (
      ...args
    ) => {
      analyticsCalls.push(args);
    };
    let notifyResponder: (input: unknown) => Promise<void> = async (input) => {
      notificationCalls.push(input);
    };
    let applyRunCount = 0;
    const analyticsCalls: unknown[] = [];
    const notificationCalls: unknown[] = [];

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('qocrec');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      txAdapter = new PostgresTransactionAdapter(pool);
      drainAdapter = new PostgresQuestOutboxDrainAdapter(pool, schema);
      const progressMock = {
        prefetchOutboxFx: async (event: unknown) =>
          await prefetchResponder(event),
        applyOutboxInSession: async (event: unknown, tx: TransactionToken) => {
          applyRunCount += 1;
          return await processOutboxResponder(event, tx, applyRunCount);
        },
        questCompletionSnapshot: async (questId: string, userId: string) =>
          await snapshotResponder(questId, userId),
      } as never;
      const txServiceMock = {
        get enabled() {
          return v2Enabled;
        },
        assertReady: async () => {
          if (readinessRefusal) throw readinessRefusal;
        },
      } as never;
      const analyticsMock = {
        capture: async (...args: unknown[]) => await captureResponder(...args),
      } as never;
      service = new QuestOutboxConsumerService(
        txAdapter,
        drainAdapter,
        progressMock,
        txServiceMock,
        analyticsMock,
        {
          dispatch: async (input: unknown) => await notifyResponder(input),
        } as never,
      );
      serviceNoMail = new QuestOutboxConsumerService(
        txAdapter,
        drainAdapter,
        progressMock,
        txServiceMock,
        analyticsMock,
      );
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
      (
        globalThis as { __questOutboxConsumerP3PgUuids?: number }
      ).__questOutboxConsumerP3PgUuids = 0;
      v2Enabled = true;
      readinessRefusal = null;
      applyRunCount = 0;
      analyticsCalls.length = 0;
      notificationCalls.length = 0;
      prefetchResponder = async () => undefined;
      processOutboxResponder = async () => ({
        outcome: 'applied',
        effects: [],
      });
      snapshotResponder = async () => ({
        complete: false,
        tasks_completed: 0,
        points_awarded: 0,
      });
      captureResponder = async (...args) => {
        analyticsCalls.push(args);
      };
      notifyResponder = async (input) => {
        notificationCalls.push(input);
      };
      await pool.query(
        `TRUNCATE
         "${schema}".quest_outbox,
         "${schema}".quest_event_ingestions,
         "${schema}".points
       RESTART IDENTITY`,
      );
    }

    async function seedOutbox(
      n: number,
      overrides: {
        source_type?: string;
        source_event_id?: string;
        status?: string;
        attempts?: number;
        available_at?: Date | null;
        lease_expires_at?: Date | null;
        lease_token?: string | null;
        created_at?: Date | null;
      } = {},
    ): Promise<void> {
      const id = oid(n).toHexString();
      const created =
        overrides.created_at === undefined ? EARLY : overrides.created_at;
      const available =
        overrides.available_at === undefined ? EARLY : overrides.available_at;
      await pool.query(
        `INSERT INTO "${schema}".quest_outbox (
         id, source_type, source_event_id, aggregate_id, event_type,
         transition_version, occurred_at, payload, status, attempts,
         lease_token, lease_expires_at, available_at, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, 'account_created', 1, $5::timestamptz, '{}'::jsonb, $6, $7, $8, $9::timestamptz, $10::timestamptz, $11::timestamptz, $11::timestamptz)`,
        [
          id,
          overrides.source_type ?? 'account_registration',
          overrides.source_event_id ?? `evt-${n}`,
          oid(1000 + n).toHexString(),
          EARLY.toISOString(),
          overrides.status ?? 'pending',
          overrides.attempts ?? 0,
          overrides.lease_token ?? null,
          overrides.lease_expires_at
            ? overrides.lease_expires_at.toISOString()
            : null,
          available ? available.toISOString() : null,
          created ? created.toISOString() : null,
        ],
      );
    }

    async function seedIngestion(
      n: number,
      overrides: {
        source_type?: string;
        source_event_id?: string;
        status?: string;
      } = {},
    ): Promise<void> {
      await pool.query(
        `INSERT INTO "${schema}".quest_event_ingestions (
         id, source_type, source_event_id, status
       ) VALUES ($1, $2, $3, $4)`,
        [
          oid(2000 + n).toHexString(),
          overrides.source_type ?? 'account_registration',
          overrides.source_event_id ?? `evt-${n}`,
          overrides.status ?? 'processing',
        ],
      );
    }

    async function runStep(
      name: string,
      body: () => Promise<unknown>,
      seed?: () => Promise<void>,
    ): Promise<void> {
      await resetStore();
      jest.setSystemTime(stepClock(name));
      if (seed) await seed();
      const out = await body();
      const expected = readRecording(name);
      if (expected.output.ok !== undefined) {
        expect(out).toEqual({ ok: expected.output.ok });
      } else if (expected.output.threw) {
        expect(out).toMatchObject({
          threw: {
            name: expected.output.threw.name,
            message: expected.output.threw.message,
          },
        });
      }
    }

    it('01..03: disabled gate, readiness failure, and empty due queue parity', async () => {
      await runStep(
        '01-drain-while-task-v2-is-off-answers-false-and-sends-nothing',
        () => outcome(() => service.drainOne()),
        async () => {
          v2Enabled = false;
          await seedOutbox(1);
        },
      );
      await runStep(
        '02-drain-whose-readiness-check-fails-rejects-before-any-read',
        () => outcome(() => service.drainOne()),
        async () => {
          readinessRefusal = new ServiceUnavailableException(NOT_READY);
          await seedOutbox(2);
        },
      );
      await runStep(
        '03-drain-with-nothing-due-answers-false-and-opens-no-transaction',
        () => outcome(() => service.drainOne()),
        async () => {
          await seedOutbox(3, { status: 'completed' });
          await seedOutbox(4, { status: 'pending', available_at: FUTURE });
        },
      );
    });

    it('10..16, 18, 19: lease selection, null available_at, expired lease takeover, and explicit clock parity', async () => {
      await runStep(
        '10-lease-takes-the-oldest-due-row-past-a-decoy-for-every-predicate',
        () => outcome(() => service.drainOne()),
        async () => {
          await seedOutbox(10, { status: 'completed' });
          await seedOutbox(11, { status: 'pending', available_at: FUTURE });
          await seedOutbox(12, { status: 'pending', available_at: EARLY });
        },
      );
      await runStep(
        '11-lease-takes-a-pending-row-due-exactly-now',
        () => outcome(() => service.drainOne()),
        async () => {
          await seedOutbox(13, {
            status: 'pending',
            available_at: stepClock(
              '11-lease-takes-a-pending-row-due-exactly-now',
            ),
          });
        },
      );
      await runStep(
        '12-lease-takes-a-pending-row-with-no-due-time-and-never-one-due-at-null',
        () => outcome(() => service.drainOne()),
        async () => {
          await seedOutbox(14, { status: 'pending', available_at: null });
        },
      );
      await runStep(
        '13-lease-takes-a-retryable-row-due-exactly-now',
        () => outcome(() => service.drainOne()),
        async () => {
          await seedOutbox(15, {
            status: 'retryable',
            available_at: stepClock(
              '13-lease-takes-a-retryable-row-due-exactly-now',
            ),
          });
        },
      );
      await runStep(
        '14-lease-takes-a-retryable-row-with-no-due-time-and-never-one-due-at-null',
        () => outcome(() => service.drainOne()),
        async () => {
          await seedOutbox(16, { status: 'retryable', available_at: null });
        },
      );
      await runStep(
        '15-lease-takes-over-a-lease-that-expires-exactly-now-with-a-new-token-and-one-more-attempt',
        () => outcome(() => service.drainOne()),
        async () => {
          await seedOutbox(17, {
            status: 'leased',
            attempts: 1,
            lease_token: 'expired-holder',
            lease_expires_at: stepClock(
              '15-lease-takes-over-a-lease-that-expires-exactly-now-with-a-new-token-and-one-more-attempt',
            ),
          });
        },
      );
      await runStep(
        '16-lease-takes-a-row-with-no-creation-time-before-every-dated-row',
        () => outcome(() => service.drainOne()),
        async () => {
          await seedOutbox(18, { created_at: EARLY });
          await seedOutbox(19, { created_at: null });
        },
      );

      const explicitNow = new Date('2026-07-17T06:00:00.000Z');
      await runStep(
        '18-drain-at-an-explicit-time-leases-by-it-and-stamps-the-completion-by-the-clock',
        () => outcome(() => service.drainOne(explicitNow)),
        async () => {
          await seedOutbox(20, { available_at: explicitNow });
        },
      );
      await runStep(
        '19-drain-at-an-explicit-time-sets-the-retry-time-by-the-clock',
        () => outcome(() => service.drainOne(explicitNow)),
        async () => {
          processOutboxResponder = async () => {
            throw new Error('boom');
          };
          await seedOutbox(21, { available_at: explicitNow });
        },
      );
    });

    it('21, 21b, 40..47: completion, retry backoff, and ingestion terminal status preservation', async () => {
      await runStep(
        '21-drain-whose-award-answers-nothing-completes-the-row-and-calls-nothing-after',
        () => outcome(() => service.drainOne()),
        async () => {
          processOutboxResponder = async () => undefined;
          await seedOutbox(30);
        },
      );
      await runStep(
        '21b-drain-whose-award-answers-effects-that-are-not-a-list-completes-the-row-and-calls-nothing-after',
        () => outcome(() => service.drainOne()),
        async () => {
          processOutboxResponder = async () => ({ effects: 'not-a-list' });
          await seedOutbox(31);
        },
      );

      for (const [stepName, attempts, expectedDelaySec] of [
        [
          '40-drain-whose-award-fails-rolls-it-back-and-releases-the-row-for-one-second',
          0,
          1,
        ],
        [
          '41-the-second-failure-waits-two-seconds-and-turns-a-processing-event-retryable',
          1,
          2,
        ],
        [
          '42-the-ninth-failure-waits-256-seconds-and-replaces-the-events-last-error',
          8,
          256,
        ],
        ['43-the-tenth-failure-still-waits-256-seconds', 9, 256],
      ] as const) {
        await runStep(
          stepName,
          () => outcome(() => service.drainOne()),
          async () => {
            processOutboxResponder = async () => {
              throw new Error('award failed');
            };
            await seedOutbox(40 + attempts + 2, { attempts });
            await seedIngestion(40 + attempts + 2, {
              source_event_id: `evt-${40 + attempts + 2}`,
              status: 'processing',
            });
          },
        );
        const row = await pool.query<{
          status: string;
          available_at: Date;
          last_error: string;
        }>(
          `SELECT status, available_at, last_error FROM "${schema}".quest_outbox WHERE id = $1`,
          [oid(40 + attempts + 2).toHexString()],
        );
        expect(row.rows[0].status).toBe('retryable');
        expect(row.rows[0].available_at.getTime()).toBe(
          stepClock(stepName).getTime() + expectedDelaySec * 1000,
        );
        expect(row.rows[0].last_error).toContain('award failed');
      }

      for (const [stepName, status] of [
        ['45-a-failure-leaves-an-event-marked-completed-as-it-is', 'completed'],
        ['46-a-failure-leaves-an-event-marked-ignored-as-it-is', 'ignored'],
        [
          '47-a-failure-leaves-an-event-marked-quarantined-as-it-is',
          'quarantined',
        ],
      ] as const) {
        await runStep(
          stepName,
          () => outcome(() => service.drainOne()),
          async () => {
            processOutboxResponder = async () => {
              throw new Error('award failed');
            };
            await seedOutbox(50, { source_event_id: 'evt-keep-status' });
            await seedIngestion(50, {
              source_event_id: 'evt-keep-status',
              status,
            });
          },
        );
        const ing = await pool.query<{ status: string }>(
          `SELECT status FROM "${schema}".quest_event_ingestions WHERE id = $1`,
          [oid(2050).toHexString()],
        );
        expect(ing.rows[0].status).toBe(status);
      }
    });

    it('20, 22, 30..32b: commit, retry conflict, and lease-loss rollback parity', async () => {
      const QUEST = oid(500).toHexString();
      const MEMBER = oid(600).toHexString();
      const plainKey = (q = QUEST, m = MEMBER, epoch = 0) =>
        `quest:${q}:task:task_signup_001:user:${m}:epoch:${epoch}`;
      const doubleKey = (q = QUEST, m = MEMBER) =>
        `ad_double:v1:quest:${q}:task:task_signup_001:user:${m}`;
      const awardEffect = (overrides: Record<string, unknown> = {}) => ({
        quest_id: QUEST,
        task_key: 'task_signup_001',
        task_type: 'signup',
        beneficiary_user_id: MEMBER,
        completed: true,
        ledger_type: 'add',
        ledger_key: plainKey(),
        points_awarded: 50,
        ...overrides,
      });
      const seedPoint = async (
        n: number,
        key: string,
        opts: { type?: string; action?: string; point?: number } = {},
      ) => {
        await pool.query(
          `INSERT INTO "${schema}".points
             (id, user_id, user_id_kind, point, type, action, idempotency_key)
           VALUES ($1, $2, 'objectid', $3, $4, $5, $6)`,
          [
            oid(300 + n).toHexString(),
            MEMBER,
            opts.point ?? 50,
            opts.type ?? 'add',
            opts.action ?? 'quest_task_v2',
            key,
          ],
        );
      };

      // 20: commit + post-commit mail + analytics
      await runStep(
        '20-drain-commits-the-award-with-the-completion-then-mails-and-counts-after-the-commit',
        () => outcome(() => service.drainOne()),
        async () => {
          processOutboxResponder = async (_e, tx) => {
            const exec = postgresExecutorOf(tx);
            await exec.query(
              pgSql`INSERT INTO ${pgTable('points', schema)}
                    (id, user_id, user_id_kind, point, type, action, idempotency_key)
                    VALUES (${oid(301).toHexString()}, ${MEMBER}, 'objectid', 50, 'add', 'quest_task_v2', ${plainKey()})`,
            );
            return { effects: [awardEffect()], effect_count: 1 };
          };
          snapshotResponder = async () => ({
            complete: true,
            tasks_completed: 1,
            points_awarded: 50,
          });
          await seedOutbox(1, { status: 'retryable', attempts: 2 });
        },
      );
      expect(notificationCalls).toHaveLength(1);
      expect(analyticsCalls).toHaveLength(2);

      // 22: rival update triggers REPEATABLE READ retry and keeps only last outcome
      await runStep(
        '22-drain-whose-completion-meets-a-write-conflict-applies-again-and-keeps-only-the-last-outcome',
        () => outcome(() => service.drainOne()),
        async () => {
          processOutboxResponder = async (event, tx, run) => {
            const owned = event as { _id: Types.ObjectId };
            if (run === 1) {
              await pool.query(
                `UPDATE "${schema}".quest_outbox SET last_error = 'touched' WHERE id = $1`,
                [String(owned._id)],
              );
            }
            const exec = postgresExecutorOf(tx);
            await exec.query(
              pgSql`INSERT INTO ${pgTable('points', schema)}
                    (id, user_id, user_id_kind, point, type, action, idempotency_key)
                    VALUES (${oid(300 + run).toHexString()}, ${MEMBER}, 'objectid', ${run * 10}, 'add', 'quest_task_v2', ${plainKey()})`,
            );
            return {
              effects: [awardEffect({ points_awarded: run * 10 })],
              effect_count: 1,
            };
          };
          await seedOutbox(1);
        },
      );
      const p22 = await pool.query<{ point: number }>(
        `SELECT point::int AS point FROM "${schema}".points`,
      );
      expect(p22.rows).toEqual([{ point: 20 }]);

      // 30: lease stolen before transaction
      await runStep(
        '30-drain-whose-lease-another-drain-takes-before-the-transaction-applies-nothing-and-marks-the-event-retryable',
        () => outcome(() => service.drainOne()),
        async () => {
          prefetchResponder = async (row) => {
            await pool.query(
              `UPDATE "${schema}".quest_outbox
               SET lease_token = 'another-drain', lease_expires_at = $2::timestamptz
               WHERE id = $1`,
              [
                (row as { _id: Types.ObjectId })._id.toHexString(),
                FUTURE.toISOString(),
              ],
            );
            return undefined;
          };
          await seedOutbox(1, { status: 'retryable', attempts: 1 });
        },
      );

      // 30b: completed keeping token before transaction
      await runStep(
        '30b-drain-whose-row-another-writer-completes-keeping-the-token-before-the-transaction-awards-nothing-and-leaves-it-completed',
        () => outcome(() => service.drainOne()),
        async () => {
          prefetchResponder = async (row) => {
            await pool.query(
              `UPDATE "${schema}".quest_outbox SET status = 'completed', completed_at = $2::timestamptz WHERE id = $1`,
              [
                (row as { _id: Types.ObjectId })._id.toHexString(),
                FUTURE.toISOString(),
              ],
            );
            return undefined;
          };
          await seedOutbox(1);
        },
      );

      // 31: lease stolen during award -> rolls award back
      await runStep(
        '31-drain-whose-lease-another-drain-takes-during-the-award-rolls-the-award-back',
        () => outcome(() => service.drainOne()),
        async () => {
          processOutboxResponder = async (event, tx, run) => {
            const owned = event as { _id: Types.ObjectId };
            if (run === 1) {
              await pool.query(
                `UPDATE "${schema}".quest_outbox
                 SET lease_token = 'another-drain', lease_expires_at = $2::timestamptz
                 WHERE id = $1`,
                [String(owned._id), FUTURE.toISOString()],
              );
            }
            const exec = postgresExecutorOf(tx);
            await exec.query(
              pgSql`INSERT INTO ${pgTable('points', schema)}
                    (id, user_id, user_id_kind, point, type, action, idempotency_key)
                    VALUES (${oid(301).toHexString()}, ${MEMBER}, 'objectid', 50, 'add', 'quest_task_v2', ${plainKey()})`,
            );
            return { effects: [awardEffect()], effect_count: 1 };
          };
          await seedOutbox(1);
        },
      );
      expect(
        (await pool.query(`SELECT id FROM "${schema}".points`)).rows,
      ).toHaveLength(0);

      // 32: completion matches nothing (row moved to quarantined inside tx)
      await runStep(
        '32-drain-whose-completion-matches-nothing-rolls-back-and-releases-the-row',
        () => outcome(() => service.drainOne()),
        async () => {
          processOutboxResponder = async (event, tx) => {
            const exec = postgresExecutorOf(tx);
            await exec.query(
              pgSql`UPDATE ${pgTable('quest_outbox', schema)} SET status = 'quarantined' WHERE id = ${String((event as { _id: Types.ObjectId })._id)}`,
            );
            await exec.query(
              pgSql`INSERT INTO ${pgTable('points', schema)}
                    (id, user_id, user_id_kind, point, type, action, idempotency_key)
                    VALUES (${oid(301).toHexString()}, ${MEMBER}, 'objectid', 50, 'add', 'quest_task_v2', ${plainKey()})`,
            );
            return { effects: [awardEffect()], effect_count: 1 };
          };
          await seedOutbox(1);
        },
      );
      expect(
        (await pool.query(`SELECT id FROM "${schema}".points`)).rows,
      ).toHaveLength(0);

      // 32b: swap lease_token inside tx -> completion matches nothing -> rollback
      await runStep(
        '32b-drain-whose-award-swaps-the-lease-token-in-its-session-rolls-back-and-releases-the-row',
        () => outcome(() => service.drainOne()),
        async () => {
          processOutboxResponder = async (event, tx) => {
            const exec = postgresExecutorOf(tx);
            await exec.query(
              pgSql`UPDATE ${pgTable('quest_outbox', schema)} SET lease_token = 'swapped' WHERE id = ${String((event as { _id: Types.ObjectId })._id)}`,
            );
            await exec.query(
              pgSql`INSERT INTO ${pgTable('points', schema)}
                    (id, user_id, user_id_kind, point, type, action, idempotency_key)
                    VALUES (${oid(301).toHexString()}, ${MEMBER}, 'objectid', 50, 'add', 'quest_task_v2', ${plainKey()})`,
            );
            return { effects: [awardEffect()], effect_count: 1 };
          };
          await seedOutbox(1);
        },
      );
      expect(
        (await pool.query(`SELECT id FROM "${schema}".points`)).rows,
      ).toHaveLength(0);

      // 48..53: failure paths
      await runStep(
        '48-a-failure-leaves-an-event-that-completes-between-its-read-and-its-write-completed',
        () => {
          const orig =
            drainAdapter.markIngestionRetryableById.bind(drainAdapter);
          jest
            .spyOn(drainAdapter, 'markIngestionRetryableById')
            .mockImplementationOnce(async (id, msg) => {
              await pool.query(
                `UPDATE "${schema}".quest_event_ingestions SET status = 'completed' WHERE id = $1`,
                [id.toHexString()],
              );
              return orig(id, msg);
            });
          return outcome(() => service.drainOne());
        },
        async () => {
          processOutboxResponder = async () => {
            throw new Error('award failed');
          };
          await seedOutbox(1);
          await seedIngestion(1, {
            source_event_id: 'evt-1',
            status: 'processing',
          });
        },
      );
      expect(
        (
          await pool.query<{ status: string }>(
            `SELECT status FROM "${schema}".quest_event_ingestions WHERE id = $1`,
            [oid(2001).toHexString()],
          )
        ).rows[0]?.status,
      ).toBe('completed');

      await runStep(
        '49-a-failure-whose-event-insert-loses-to-another-drain-falls-back-to-the-guarded-write',
        () => {
          jest
            .spyOn(drainAdapter, 'insertIngestionRetryableIfAbsent')
            .mockImplementationOnce(async () => {
              await seedIngestion(1, {
                source_event_id: 'evt-1',
                status: 'completed',
              });
              return 'duplicate';
            });
          return outcome(() => service.drainOne());
        },
        async () => {
          processOutboxResponder = async () => {
            throw new Error('award failed');
          };
          await seedOutbox(1);
        },
      );
      expect(
        (
          await pool.query<{ status: string }>(
            `SELECT status FROM "${schema}".quest_event_ingestions WHERE source_event_id = 'evt-1'`,
          )
        ).rows[0]?.status,
      ).toBe('completed');

      await runStep(
        '49b-a-failure-whose-event-row-another-drain-inserts-before-its-upsert-leaves-that-row-as-it-is-but-for-its-updated-time',
        () => {
          jest
            .spyOn(drainAdapter, 'insertIngestionRetryableIfAbsent')
            .mockImplementationOnce(async () => {
              await seedIngestion(1, {
                source_event_id: 'evt-1',
                status: 'processing',
              });
              return 'duplicate';
            });
          return outcome(() => service.drainOne());
        },
        async () => {
          processOutboxResponder = async () => {
            throw new Error('award failed');
          };
          await seedOutbox(1);
        },
      );

      // 50: store refusal on ingestion write rejects drain after releasing row
      await resetStore();
      jest.setSystemTime(
        stepClock(
          '50-a-failure-whose-event-write-the-store-refuses-rejects-the-drain-after-releasing-the-row',
        ),
      );
      processOutboxResponder = async () => {
        throw new Error('award failed');
      };
      await seedOutbox(1);
      jest
        .spyOn(drainAdapter, 'insertIngestionRetryableIfAbsent')
        .mockRejectedValueOnce(new Error('write refused by test'));
      const out50 = await outcome(() => service.drainOne());
      readRecording(
        '50-a-failure-whose-event-write-the-store-refuses-rejects-the-drain-after-releasing-the-row',
      );
      expect(out50).toMatchObject({
        threw: { message: 'write refused by test' },
      });
      expect(
        (
          await pool.query<{ status: string }>(
            `SELECT status FROM "${schema}".quest_outbox WHERE id = $1`,
            [oid(1).toHexString()],
          )
        ).rows[0]?.status,
      ).toBe('retryable');

      await runStep(
        '51-a-failure-keeps-the-first-1000-characters-of-its-message',
        () => outcome(() => service.drainOne()),
        async () => {
          processOutboxResponder = async () => {
            throw new Error(
              `${'the award was refused because '.repeat(34)}and this tail is cut`,
            );
          };
          await seedOutbox(1);
        },
      );
      expect(
        (
          await pool.query<{ last_error: string }>(
            `SELECT last_error FROM "${schema}".quest_outbox WHERE id = $1`,
            [oid(1).toHexString()],
          )
        ).rows[0]?.last_error.length,
      ).toBe(1000);

      await runStep(
        '52-a-failure-that-throws-text-keeps-the-text',
        () => outcome(() => service.drainOne()),
        async () => {
          processOutboxResponder = async () => {
            throw 'the award threw text, not an error';
          };
          await seedOutbox(1);
        },
      );
      expect(
        (
          await pool.query<{ last_error: string }>(
            `SELECT last_error FROM "${schema}".quest_outbox WHERE id = $1`,
            [oid(1).toHexString()],
          )
        ).rows[0]?.last_error,
      ).toBe('the award threw text, not an error');

      await runStep(
        '52b-a-failure-that-throws-text-longer-than-1000-characters-keeps-all-of-it',
        () => outcome(() => service.drainOne()),
        async () => {
          processOutboxResponder = async () => {
            throw `${'the award threw text, not an error; '.repeat(30)}and this tail is kept`;
          };
          await seedOutbox(1);
        },
      );
      expect(
        (
          await pool.query<{ last_error: string }>(
            `SELECT last_error FROM "${schema}".quest_outbox WHERE id = $1`,
            [oid(1).toHexString()],
          )
        ).rows[0]?.last_error.length,
      ).toBeGreaterThan(1000);

      await runStep(
        '53-a-quote-fetch-that-throws-opens-no-transaction-and-releases-the-row',
        () => outcome(() => service.drainOne()),
        async () => {
          prefetchResponder = async () => {
            throw new Error('the quote provider is down');
          };
          await seedOutbox(1);
        },
      );

      // 60..64: mail & analytics
      await runStep(
        '60-mail-goes-to-each-added-award-with-points-and-skips-the-rest',
        () => outcome(() => service.drainOne()),
        async () => {
          processOutboxResponder = async () => ({
            effects: [
              awardEffect({ completed: false, ledger_key: 'award-a' }),
              awardEffect({
                completed: false,
                ledger_type: 'remove',
                ledger_key: 'b',
              }),
              awardEffect({
                completed: false,
                ledger_key: 'c',
                points_awarded: 0,
              }),
              awardEffect({
                completed: false,
                ledger_key: 'd',
                points_awarded: -5,
              }),
              awardEffect({
                completed: false,
                ledger_key: 'e',
                beneficiary_user_id: undefined,
              }),
              awardEffect({ completed: false, ledger_key: undefined }),
              awardEffect({
                completed: false,
                ledger_key: 'award-f',
                points_awarded: '7',
              }),
              awardEffect({
                completed: false,
                ledger_key: 'award-g',
                beneficiary_user_id: oid(601).toHexString(),
                points_awarded: 20,
                quest_id: undefined,
              }),
              null,
              awardEffect({
                completed: false,
                ledger_type: undefined,
                ledger_key: 'h',
              }),
            ],
            effect_count: 10,
          });
          await seedOutbox(1);
        },
      );
      expect(notificationCalls).toHaveLength(3);

      await runStep(
        '60b-an-award-with-no-points-field-is-not-mailed-and-a-completion-with-no-quest-is-not-counted',
        () => outcome(() => service.drainOne()),
        async () => {
          processOutboxResponder = async () => ({
            effects: [
              awardEffect({ ledger_key: 'award-a' }),
              awardEffect({
                completed: false,
                ledger_key: 'award-b',
                points_awarded: undefined,
              }),
              awardEffect({
                ledger_type: undefined,
                ledger_key: undefined,
                task_key: 'task_c',
                quest_id: undefined,
              }),
            ],
            effect_count: 3,
          });
          await seedOutbox(1);
        },
      );
      expect(notificationCalls).toHaveLength(1);
      expect(analyticsCalls).toHaveLength(1);

      await runStep(
        '61-mail-that-fails-for-one-award-still-goes-to-the-next',
        () => outcome(() => service.drainOne()),
        async () => {
          notifyResponder = async (input) => {
            const occ = (input as { occurrenceId?: string }).occurrenceId;
            if (occ === 'award-a') throw new Error('mail down');
            notificationCalls.push(input);
          };
          processOutboxResponder = async () => ({
            effects: [
              awardEffect({ completed: false, ledger_key: 'award-a' }),
              awardEffect({
                completed: false,
                ledger_key: 'award-b',
                beneficiary_user_id: oid(601).toHexString(),
              }),
            ],
            effect_count: 2,
          });
          await seedOutbox(1);
        },
      );
      expect(notificationCalls).toHaveLength(1);

      await runStep(
        '62-drain-without-a-mail-service-still-counts-the-award',
        () => outcome(() => serviceNoMail.drainOne()),
        async () => {
          processOutboxResponder = async () => ({
            effects: [awardEffect()],
            effect_count: 1,
          });
          snapshotResponder = async () => ({
            complete: true,
            tasks_completed: 1,
            points_awarded: 50,
          });
          await seedOutbox(1);
        },
      );
      expect(analyticsCalls).toHaveLength(2);

      await runStep(
        '63-analytics-count-each-completed-task-and-check-each-quest-and-member-once',
        () => outcome(() => service.drainOne()),
        async () => {
          const counted = { ledger_type: undefined, ledger_key: undefined };
          const other = oid(501).toHexString();
          const otherMember = oid(601).toHexString();
          processOutboxResponder = async () => ({
            effects: [
              awardEffect({ ...counted, task_key: 'task_a' }),
              awardEffect({ ...counted, task_key: 'task_b' }),
              awardEffect({ ...counted, task_key: 'task_a', quest_id: other }),
              awardEffect({
                ...counted,
                task_key: 'task_a',
                beneficiary_user_id: otherMember,
              }),
              awardEffect({ ...counted, task_key: 'task_c', completed: false }),
              awardEffect({
                ...counted,
                task_key: 'task_d',
                completed: 'true',
              }),
              awardEffect({ ...counted, task_key: undefined }),
              awardEffect({ ...counted, task_key: 'task_e', quest_id: '' }),
              awardEffect({
                ...counted,
                task_key: 'task_f',
                beneficiary_user_id: undefined,
              }),
            ],
            effect_count: 9,
          });
          snapshotResponder = async (qId, uId) => {
            if (qId === other) {
              return {
                complete: false,
                tasks_completed: 1,
                points_awarded: 50,
              };
            }
            if (uId === otherMember) return null;
            return { complete: true, tasks_completed: 2, points_awarded: 100 };
          };
          await seedOutbox(1);
        },
      );
      expect(analyticsCalls).toHaveLength(5);

      await runStep(
        '64-analytics-that-fail-are-logged-by-error-name-and-never-stop-the-drain',
        () => outcome(() => service.drainOne()),
        async () => {
          captureResponder = async () => {
            throw new TypeError('analytics down');
          };
          processOutboxResponder = async () => ({
            effects: [
              awardEffect({
                ledger_type: undefined,
                ledger_key: undefined,
                task_key: 'task_a',
              }),
              awardEffect({
                ledger_type: undefined,
                ledger_key: undefined,
                task_key: 'task_a',
                quest_id: oid(501).toHexString(),
              }),
            ],
            effect_count: 2,
          });
          await seedOutbox(1);
        },
      );

      // 65..68b: ad-double reversal
      const seedReversal = async () => {
        await seedPoint(1, plainKey(QUEST, MEMBER));
        await seedPoint(3, `${plainKey(QUEST, MEMBER)}:compensation`, {
          type: 'remove',
        });
        await seedPoint(2, doubleKey(QUEST, MEMBER), {
          action: 'quest_task_ad_double',
        });
        processOutboxResponder = async () => ({
          effects: [
            awardEffect({
              ledger_type: 'remove',
              ledger_key: `${plainKey(QUEST, MEMBER)}:compensation`,
              completed: false,
            }),
          ],
          effect_count: 1,
        });
        await seedOutbox(1);
      };

      await runStep(
        '65-a-reversed-award-takes-its-ad-double-back-after-the-mail-and-the-counts',
        () => outcome(() => service.drainOne()),
        () => seedReversal(),
      );
      expect(
        (
          await pool.query<{ type: string }>(
            `SELECT type FROM "${schema}".points WHERE idempotency_key = $1`,
            [`${doubleKey(QUEST, MEMBER)}:compensation`],
          )
        ).rows[0]?.type,
      ).toBe('remove');

      await runStep(
        '66-a-reversal-whose-double-was-already-taken-back-adds-no-row-but-moves-its-updated-time',
        () => outcome(() => service.drainOne()),
        async () => {
          await seedReversal();
          await seedPoint(4, `${doubleKey(QUEST, MEMBER)}:compensation`, {
            type: 'remove',
            action: 'quest_task_ad_double',
          });
        },
      );

      await runStep(
        '67-a-reversal-the-store-refuses-is-logged-with-the-outbox-id-and-the-drain-still-succeeds',
        () => {
          jest
            .spyOn(drainAdapter, 'reverseAdDoubleIfAwardReversed')
            .mockRejectedValueOnce(new Error('reversal refused'));
          return outcome(() => service.drainOne());
        },
        () => seedReversal(),
      );

      await runStep(
        '67b-failures-that-are-not-errors-are-logged-as-unknown-error-the-counts-before-the-reversal',
        () => {
          jest
            .spyOn(drainAdapter, 'reverseAdDoubleIfAwardReversed')
            .mockRejectedValueOnce('text refusal');
          return outcome(() => service.drainOne());
        },
        async () => {
          captureResponder = async () => {
            throw 'text-capture-refusal';
          };
          processOutboxResponder = async () => ({
            effects: [
              awardEffect({ ledger_type: undefined, ledger_key: undefined }),
              awardEffect({
                ledger_type: 'remove',
                ledger_key: `${plainKey(QUEST, MEMBER)}:compensation`,
                completed: false,
              }),
            ],
            effect_count: 2,
          });
          snapshotResponder = async () => ({
            complete: true,
            tasks_completed: 1,
            points_awarded: 50,
          });
          await seedOutbox(1);
        },
      );

      await runStep(
        '68-reversal-reads-only-a-plain-task-award-of-the-member-it-names',
        () => outcome(() => service.drainOne()),
        async () => {
          const removal = { ledger_type: 'remove', completed: false };
          processOutboxResponder = async () => ({
            effects: [
              awardEffect({
                ...removal,
                ledger_key: `quest:${QUEST}:task:task_signup_001:referrer:${MEMBER}:referee:${oid(602).toHexString()}:epoch:0:compensation`,
              }),
              awardEffect({
                ...removal,
                ledger_key: `${plainKey(QUEST, oid(601).toHexString())}:compensation`,
              }),
              awardEffect({
                ...removal,
                ledger_key: `${plainKey(QUEST, MEMBER)}:gogopass:v1:compensation`,
              }),
              awardEffect({ ...removal, ledger_key: undefined }),
              awardEffect({ ...removal, beneficiary_user_id: undefined }),
              awardEffect({
                ...removal,
                ledger_key: plainKey(QUEST, MEMBER, 2),
              }),
            ],
            effect_count: 6,
          });
          await seedOutbox(1);
        },
      );

      await runStep(
        '68b-reversal-reads-no-added-award-even-one-whose-current-award-was-taken-back',
        () => outcome(() => service.drainOne()),
        async () => {
          await seedPoint(1, plainKey(QUEST, MEMBER), { point: 100 });
          await seedPoint(2, doubleKey(QUEST, MEMBER), {
            action: 'quest_task_ad_double',
          });
          processOutboxResponder = async () => ({
            effects: [awardEffect({ completed: false })],
            effect_count: 1,
          });
          await seedOutbox(1);
        },
      );

      // 70..75: scheduledDrain
      await runStep(
        '70-scheduled-drain-drains-due-rows-until-none-is-due',
        () => outcome(() => service.scheduledDrain()),
        async () => {
          await seedOutbox(1);
          await seedOutbox(2);
          await seedOutbox(3, { available_at: FUTURE });
        },
      );
      expect(
        (
          await pool.query<{ status: string }>(
            `SELECT status FROM "${schema}".quest_outbox ORDER BY id`,
          )
        ).rows.map((r) => r.status),
      ).toEqual(['completed', 'completed', 'pending']);

      await runStep(
        '71-scheduled-drain-while-task-v2-is-off-does-nothing',
        () => outcome(() => service.scheduledDrain()),
        async () => {
          v2Enabled = false;
          await seedOutbox(1);
        },
      );

      await runStep(
        '72-a-second-tick-while-the-first-runs-drains-nothing',
        () =>
          outcome(() =>
            Promise.all([service.scheduledDrain(), service.scheduledDrain()]),
          ),
        async () => {
          await seedOutbox(1);
          await seedOutbox(2);
        },
      );

      await runStep(
        '73-a-second-tick-after-the-first-ends-drains-a-row-added-between-them',
        () =>
          outcome(async () => {
            await service.scheduledDrain();
            await seedOutbox(2);
            await service.scheduledDrain();
          }),
        () => seedOutbox(1),
      );

      await resetStore();
      jest.setSystemTime(
        stepClock(
          '74-a-tick-after-a-tick-whose-drain-rejects-drains-the-next-row',
        ),
      );
      await seedOutbox(1);
      await seedOutbox(2);
      let call74 = 0;
      processOutboxResponder = async () => {
        call74 += 1;
        if (call74 === 1) throw new Error('award failed');
        return { effects: [], effect_count: 0 };
      };
      jest
        .spyOn(drainAdapter, 'insertIngestionRetryableIfAbsent')
        .mockRejectedValueOnce(new Error('write refused by test'));
      const first74 = await outcome(() => service.scheduledDrain());
      const second74 = await outcome(() => service.scheduledDrain());
      readRecording(
        '74-a-tick-after-a-tick-whose-drain-rejects-drains-the-next-row',
      );
      expect(first74).toMatchObject({
        threw: { message: 'write refused by test' },
      });
      expect(second74).toEqual({ ok: { $undefined: true } });

      await runStep(
        '75-one-tick-drains-twenty-due-rows-and-leaves-the-twenty-first-for-the-next-tick',
        () => outcome(() => service.scheduledDrain()),
        async () => {
          for (let i = 1; i <= 21; i += 1) {
            await seedOutbox(i, {
              available_at: new Date(EARLY.getTime() + i * 1000),
            });
          }
        },
      );
      expect(
        (
          await pool.query<{ status: string }>(
            `SELECT status FROM "${schema}".quest_outbox WHERE status = 'pending'`,
          )
        ).rows,
      ).toHaveLength(1);
    });
  },
);
