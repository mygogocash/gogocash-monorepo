import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ServiceUnavailableException } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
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

function readRecording(name: string): {
  output: { ok?: unknown; threw?: { name: string; message: string } };
  effects: {
    rows: Record<string, unknown[]>;
  };
} {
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
    let v2Enabled = true;
    let readinessRefusal: Error | null = null;
    let processOutboxResponder: (
      event: unknown,
    ) => Promise<unknown> = async () => ({
      outcome: 'applied',
      effects: [],
    });
    const analyticsCalls: unknown[] = [];
    const notificationCalls: unknown[] = [];

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('qocrec');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      txAdapter = new PostgresTransactionAdapter(pool);
      drainAdapter = new PostgresQuestOutboxDrainAdapter(pool, schema);
      service = new QuestOutboxConsumerService(
        txAdapter,
        drainAdapter,
        {
          prefetchOutboxFx: async () => undefined,
          applyOutboxInSession: async (event: unknown) =>
            await processOutboxResponder(event),
        } as never,
        {
          get enabled() {
            return v2Enabled;
          },
          assertReady: async () => {
            if (readinessRefusal) throw readinessRefusal;
          },
        } as never,
        {
          track: async (...args: unknown[]) => {
            analyticsCalls.push(args);
          },
        } as never,
        {
          sendToUser: async (...args: unknown[]) => {
            notificationCalls.push(args);
          },
        } as never,
      );
    });

    afterAll(async () => {
      await server?.stop();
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
      analyticsCalls.length = 0;
      notificationCalls.length = 0;
      processOutboxResponder = async () => ({
        outcome: 'applied',
        effects: [],
      });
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
  },
);
