import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ServiceUnavailableException } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { PostgresQuestOutboxAdapter } from './quest-outbox.postgres.adapter';
import { PostgresQuestReconciliationAdapter } from './quest-reconciliation.postgres.adapter';
import { QuestReconciliationService } from './quest-reconciliation.service';

jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomUUID: () => {
      const slot = globalThis as { __questReconciliationP3PgUuids?: number };
      slot.__questReconciliationP3PgUuids =
        (slot.__questReconciliationP3PgUuids ?? 0) + 1;
      return `00000000-0000-4000-8000-${String(
        slot.__questReconciliationP3PgUuids,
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
    `[quest-reconciliation-p3 recorded pg spec] skipped: ${skipReason}`,
  );
}

const RECORDINGS = `${__dirname}/../test-support/recorded/quest-reconciliation-p3`;
const CURSOR_ID = 'quest-task-v2:outbox-reconciliation:v1';
const CLOCK_BASE = Date.parse('2026-07-17T05:00:00.000Z');
const LEASE_MS = 5 * 60_000;
const SETTLE_MS = 2 * 60_000;
const SETTLED_AT = new Date('2026-07-17T04:00:00.000Z');
const SIGNED_UP_AT = new Date('2026-07-12T01:00:00.000Z');
const PURCHASED_AT = new Date('2026-07-10T03:00:00.000Z');
const QUARANTINED_AT = new Date('2026-07-15T00:00:00.000Z');
const VERIFIED_AT = new Date('2026-07-16T02:00:00.000Z');
const RIVAL = 'rival-owner';
const NOT_READY =
  'Quest task-v2 requires a MongoDB replica set or mongos; standalone topology is blocked before mutation.';

const pad3 = (n: number): string => String(n).padStart(3, '0');
const fixedId = (tag: string, n: number): Types.ObjectId =>
  new Types.ObjectId(`64030000000000000000${tag}${pad3(n)}`);

function mintedAt(at: Date, tag: string, n: number): Types.ObjectId {
  const seconds = Math.floor(at.getTime() / 1000)
    .toString(16)
    .padStart(8, '0');
  return new Types.ObjectId(`${seconds}000000000000${tag}${pad3(n)}`);
}

const accountId = (n: number, at: Date = SETTLED_AT) => mintedAt(at, 'a', n);
const conversionId = (n: number, at: Date = SETTLED_AT) => mintedAt(at, 'c', n);
const shifted = (date: Date, ms: number): Date => new Date(date.getTime() + ms);

function stepClock(name: string): Date {
  const number = /^(\d+)/.exec(name);
  if (!number) throw new Error(`Step ${name} does not start with a number.`);
  return new Date(CLOCK_BASE + Number(number[1]) * 60_000);
}

const replayed = new Set<string>();

/**
 * Excluded because `0048_quest_task_engine_tables.sql` enforces
 * `CONSTRAINT quest_conversion_quarantine_auth_payload_object CHECK
 * (authoritative_payload IS NULL OR jsonb_typeof(authoritative_payload) = 'object')`,
 * rejecting BSON array payloads (`[1, 2]`, `[]`, `[{...}]`).
 */
const NOT_POSTGRES: string[] = [
  '04-resolve-hands-a-verified-list-holding-a-document-to-the-lifecycle.json',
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
    readiness?: unknown[];
    lifecycle?: unknown[];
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
  'quest reconciliation, recorded parity on PostgreSQL 19 (#6403 / #6424)',
  () => {
    jest.setTimeout(120_000);

    let server: TestPostgres;
    let schema: string;
    let pool: Pool;
    let outboxAdapter: PostgresQuestOutboxAdapter;
    let reconcileAdapter: PostgresQuestReconciliationAdapter;
    let service: QuestReconciliationService;
    let v2Enabled = true;
    let readinessRefusal: Error | null = null;
    let lifecycleResponder: (
      payload: unknown,
    ) => Promise<unknown> = async () => ({
      outcome: 'applied',
      source_event_id: 'conversion:involve:acc-1:conv-1:v2',
    });
    const readinessCalls: unknown[] = [];
    const lifecycleCalls: unknown[] = [];

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('qrrec');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      outboxAdapter = new PostgresQuestOutboxAdapter(pool, schema);
      reconcileAdapter = new PostgresQuestReconciliationAdapter(pool, schema);
      service = new QuestReconciliationService(
        reconcileAdapter,
        outboxAdapter,
        {
          ingest: async (payload: unknown) => {
            lifecycleCalls.push([payload]);
            return await lifecycleResponder(payload);
          },
        } as never,
        {
          get enabled() {
            return v2Enabled;
          },
          assertReady: async () => {
            readinessCalls.push(['assertReady']);
            if (readinessRefusal) throw readinessRefusal;
          },
        } as never,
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
        globalThis as { __questReconciliationP3PgUuids?: number }
      ).__questReconciliationP3PgUuids = 0;
      v2Enabled = true;
      readinessRefusal = null;
      readinessCalls.length = 0;
      lifecycleCalls.length = 0;
      lifecycleResponder = async () => ({
        outcome: 'applied',
        source_event_id: 'conversion:involve:acc-1:conv-1:v2',
      });
      await pool.query(
        `TRUNCATE
         "${schema}".quest_reconciliation_cursors,
         "${schema}".quest_account_transitions,
         "${schema}".quest_conversion_transitions,
         "${schema}".quest_conversion_quarantine,
         "${schema}".quest_outbox
       RESTART IDENTITY`,
      );
    }

    async function seedQuarantine(
      n: number,
      overrides: {
        status?: string;
        authoritative_payload?: unknown;
        authoritative_verified_at?: Date | null;
        created_at?: Date;
        provider_conversion_id?: string;
      } = {},
    ): Promise<void> {
      const id = fixedId('d', n);
      const createdAt = overrides.created_at ?? QUARANTINED_AT;
      const verifiedAt =
        overrides.authoritative_verified_at === undefined
          ? VERIFIED_AT
          : overrides.authoritative_verified_at;
      const authPayload =
        overrides.authoritative_payload === undefined
          ? {
              source: 'involve',
              provider_account: 'acc-1',
              provider_conversion_id:
                overrides.provider_conversion_id ?? `conv-${n}`,
              to_status: 'approved',
              datetime_conversion: PURCHASED_AT.toISOString(),
            }
          : overrides.authoritative_payload;
      await pool.query(
        `INSERT INTO "${schema}".quest_conversion_quarantine (
         id, ambiguity_key, source, provider_account, provider_conversion_id,
         reason, observed_high_water_version, payload, authoritative_payload,
         authoritative_verified_at, authoritative_source, status,
         created_at, updated_at
       ) VALUES ($1, $2, 'involve', 'acc-1', $3, 'ambiguous_transition', 1, '{}'::jsonb, $4::jsonb, $5::timestamptz, 'pull', $6, $7::timestamptz, $7::timestamptz)`,
        [
          id.toHexString(),
          `involve:acc-1:${overrides.provider_conversion_id ?? `conv-${n}`}`,
          overrides.provider_conversion_id ?? `conv-${n}`,
          authPayload ? JSON.stringify(authPayload) : null,
          verifiedAt ? verifiedAt.toISOString() : null,
          overrides.status ?? 'pending',
          createdAt.toISOString(),
        ],
      );
    }

    async function seedAccount(
      n: number,
      at: Date = SETTLED_AT,
      referrer: Types.ObjectId | null = null,
    ): Promise<void> {
      await pool.query(
        `INSERT INTO "${schema}".quest_account_transitions (
         id, transition_id, user_id, version, registration_source, referrer_id,
         occurred_at, payload_hash, created_at, updated_at
       ) VALUES ($1, $2, $3, 1, 'firebase_google', $4, $5::timestamptz, $6, $7::timestamptz, $7::timestamptz)`,
        [
          accountId(n, at).toHexString(),
          `account:acc-${n}:created:v1`,
          fixedId('b', n).toHexString(),
          referrer ? referrer.toHexString() : null,
          SIGNED_UP_AT.toISOString(),
          `hash-acc-${n}`,
          at.toISOString(),
        ],
      );
    }

    async function seedConversion(
      n: number,
      at: Date = SETTLED_AT,
      opts: { quarantined?: boolean } = {},
    ): Promise<void> {
      const orderId = fixedId('f', n).toHexString();
      await pool.query(
        `INSERT INTO "${schema}".quest_conversion_transitions (
         id, transition_id, source, provider_account, provider_conversion_id,
         conversion_id, transition_version, from_status, to_status, event_type,
         occurred_at, ordering_key, payload_hash, "current", quarantined,
         created_at, updated_at
       ) VALUES ($1, $2, 'involve', 'acc-1', $3, $4, 1, NULL, 'pending', 'pending', $5::timestamptz, $6, $7, $8::jsonb, $9, $10::timestamptz, $10::timestamptz)`,
        [
          conversionId(n, at).toHexString(),
          `conversion:involve:acc-1:conv-${n}:v1`,
          `conv-${n}`,
          orderId,
          PURCHASED_AT.toISOString(),
          `ord-${n}`,
          `hash-conv-${n}`,
          JSON.stringify({ user_id: fixedId('b', n).toHexString() }),
          opts.quarantined ?? false,
          at.toISOString(),
        ],
      );
    }

    async function seedOutboxRow(
      n: number,
      sourceType: 'account_registration' | 'affiliate_conversion',
      sourceEventId: string,
    ): Promise<void> {
      await pool.query(
        `INSERT INTO "${schema}".quest_outbox (
           id, source_type, source_event_id, aggregate_id, event_type,
           transition_version, occurred_at, payload, status, attempts,
           available_at, created_at, updated_at
         ) VALUES ($1, $2, $3, 'agg', 'ev', 1, $4::timestamptz, '{}'::jsonb, 'pending', 0, $4::timestamptz, $4::timestamptz, $4::timestamptz)`,
        [
          fixedId('e', n).toHexString(),
          sourceType,
          sourceEventId,
          SETTLED_AT.toISOString(),
        ],
      );
    }

    async function seedCursor(
      row: {
        owner_token?: string | null;
        lease_expires_at?: Date | null;
        account_high_water_id?: Types.ObjectId | null;
        conversion_high_water_id?: Types.ObjectId | null;
        extra?: Record<string, unknown> | null;
      } = {},
    ): Promise<void> {
      await pool.query(
        `INSERT INTO "${schema}".quest_reconciliation_cursors (
         id, owner_token, lease_expires_at, account_high_water_id, conversion_high_water_id, extra
       ) VALUES ($1, $2, $3::timestamptz, $4, $5, $6::jsonb)`,
        [
          CURSOR_ID,
          row.owner_token ?? null,
          row.lease_expires_at ? row.lease_expires_at.toISOString() : null,
          row.account_high_water_id
            ? row.account_high_water_id.toHexString()
            : null,
          row.conversion_high_water_id
            ? row.conversion_high_water_id.toHexString()
            : null,
          row.extra ? JSON.stringify(row.extra) : null,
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
      if (expected.effects.readiness) {
        expect(readinessCalls).toEqual(expected.effects.readiness);
      }
    }

    it('01..04, 10..20, 80: resolveAuthoritativeQuarantine parity', async () => {
      await runStep(
        '01-resolve-with-no-quarantine-row-reads-once-and-answers-zero',
        () => outcome(() => service.resolveAuthoritativeQuarantine()),
      );
      await runStep(
        '02-resolve-takes-only-the-pending-row-with-a-verified-document-and-date',
        () => outcome(() => service.resolveAuthoritativeQuarantine()),
        async () => {
          await seedQuarantine(1, { status: 'resolved' });
          await seedQuarantine(2, { status: 'dismissed' });
          await seedQuarantine(3, { authoritative_payload: null });
          await seedQuarantine(4, { authoritative_verified_at: null });
          await seedQuarantine(5);
        },
      );
      await runStep(
        '03-resolve-takes-the-oldest-rows-first-up-to-its-limit',
        () => outcome(() => service.resolveAuthoritativeQuarantine(2)),
        async () => {
          await seedQuarantine(1, {
            created_at: shifted(QUARANTINED_AT, 2000),
          });
          await seedQuarantine(2, { created_at: QUARANTINED_AT });
          await seedQuarantine(3, {
            created_at: shifted(QUARANTINED_AT, 1000),
          });
        },
      );
      await runStep(
        '10-resolve-marks-an-applied-payload-resolved-with-its-transition-id',
        () => outcome(() => service.resolveAuthoritativeQuarantine()),
        () => seedQuarantine(10),
      );
      await runStep(
        '11-resolve-marks-a-duplicate-replay-resolved-without-a-transition-id',
        () => outcome(() => service.resolveAuthoritativeQuarantine()),
        async () => {
          lifecycleResponder = async () => ({ outcome: 'duplicate' });
          await seedQuarantine(11);
        },
      );
      await runStep(
        '12-resolve-dismisses-a-payload-that-would-move-a-final-row-back-to-open',
        () => outcome(() => service.resolveAuthoritativeQuarantine()),
        async () => {
          lifecycleResponder = async () => ({
            outcome: 'ignored_regression',
          });
          await seedQuarantine(12);
        },
      );
      await runStep(
        '13-resolve-leaves-pending-every-payload-the-lifecycle-did-not-apply',
        () => outcome(() => service.resolveAuthoritativeQuarantine()),
        async () => {
          lifecycleResponder = async () => ({ outcome: 'quarantined' });
          await seedQuarantine(13);
        },
      );
      await runStep(
        '14-resolve-works-each-row-in-turn-and-counts-only-the-resolved',
        () => outcome(() => service.resolveAuthoritativeQuarantine()),
        async () => {
          lifecycleResponder = async (p: unknown) => {
            const id = (p as { provider_conversion_id?: string })
              ?.provider_conversion_id;
            if (id === 'conv-2') return { outcome: 'ignored_regression' };
            if (id === 'conv-3') return { outcome: 'duplicate' };
            return {
              outcome: 'applied',
              source_event_id: `conversion:involve:acc-1:${id}:v2`,
            };
          };
          await seedQuarantine(1);
          await seedQuarantine(2);
          await seedQuarantine(3);
        },
      );
      await runStep(
        '15-resolve-does-not-count-a-row-another-writer-resolved-first',
        () => outcome(() => service.resolveAuthoritativeQuarantine()),
        async () => {
          lifecycleResponder = async () => {
            await pool.query(
              `UPDATE "${schema}".quest_conversion_quarantine
               SET status = 'resolved', resolution_transition_id = 'resolved-by-a-rival'
               WHERE id = $1`,
              [fixedId('d', 1).toHexString()],
            );
            return {
              outcome: 'applied',
              source_event_id: 'conversion:involve:acc-1:conv-1:v2',
            };
          };
          await seedQuarantine(1);
        },
      );
      await runStep(
        '16-resolve-does-not-dismiss-a-row-another-writer-resolved-first',
        () => outcome(() => service.resolveAuthoritativeQuarantine()),
        async () => {
          lifecycleResponder = async () => {
            await pool.query(
              `UPDATE "${schema}".quest_conversion_quarantine
               SET status = 'resolved', resolution_transition_id = 'resolved-by-a-rival'
               WHERE id = $1`,
              [fixedId('d', 1).toHexString()],
            );
            return { outcome: 'ignored_regression' };
          };
          await seedQuarantine(1);
        },
      );
      await runStep(
        '17-resolve-stops-at-a-lifecycle-failure-and-keeps-the-rows-it-resolved-before',
        () => outcome(() => service.resolveAuthoritativeQuarantine()),
        async () => {
          lifecycleResponder = async (p: unknown) => {
            const id = (p as { provider_conversion_id?: string })
              ?.provider_conversion_id;
            if (id === 'conv-2') {
              throw new Error('lifecycle stand-in: the notice write failed');
            }
            return {
              outcome: 'applied',
              source_event_id: `conversion:involve:acc-1:${id}:v2`,
            };
          };
          await seedQuarantine(1);
          await seedQuarantine(2);
          await seedQuarantine(3);
        },
      );
      // 18: store refusal on resolvePendingQuarantine rejects with the store error
      await resetStore();
      jest.setSystemTime(
        stepClock(
          '18-resolve-whose-resolved-mark-the-store-refuses-rejects-with-the-store-error',
        ),
      );
      await seedQuarantine(1);
      jest
        .spyOn(reconcileAdapter, 'resolvePendingQuarantine')
        .mockRejectedValueOnce(new Error('write refused by test'));
      const out18 = await outcome(() =>
        service.resolveAuthoritativeQuarantine(),
      );
      readRecording(
        '18-resolve-whose-resolved-mark-the-store-refuses-rejects-with-the-store-error',
      );
      expect(out18).toMatchObject({
        threw: { message: 'write refused by test' },
      });
      await runStep(
        '19-resolve-while-task-v2-is-disabled-answers-zero-and-reads-nothing',
        () => outcome(() => service.resolveAuthoritativeQuarantine()),
        async () => {
          v2Enabled = false;
          await seedQuarantine(19);
        },
      );
      await runStep(
        '20-resolve-while-the-store-is-not-ready-is-refused-before-any-read',
        () => outcome(() => service.resolveAuthoritativeQuarantine()),
        async () => {
          readinessRefusal = new ServiceUnavailableException(NOT_READY);
          await seedQuarantine(20);
        },
      );
      await runStep(
        '80-resolve-with-twenty-six-rows-takes-the-oldest-twenty-five',
        () => outcome(() => service.resolveAuthoritativeQuarantine()),
        async () => {
          for (let i = 1; i <= 26; i += 1) {
            await seedQuarantine(i, {
              created_at: shifted(QUARANTINED_AT, i * 1000),
            });
          }
        },
      );
    });

    it('30..39, 40..45: scheduledReconcile lease, high-water, and settle-window parity', async () => {
      await runStep(
        '30-tick-with-no-cursor-creates-it-leased-scans-both-sources-and-releases-it',
        () => outcome(() => service.scheduledReconcile()),
      );
      await runStep(
        '31-tick-takes-a-lease-its-holder-let-expire',
        () => outcome(() => service.scheduledReconcile()),
        () =>
          seedCursor({
            owner_token: RIVAL,
            lease_expires_at: shifted(
              stepClock('31-tick-takes-a-lease-its-holder-let-expire'),
              -1,
            ),
          }),
      );
      await runStep(
        '32-tick-takes-a-lease-that-expires-at-this-moment',
        () => outcome(() => service.scheduledReconcile()),
        () =>
          seedCursor({
            owner_token: RIVAL,
            lease_expires_at: stepClock(
              '32-tick-takes-a-lease-that-expires-at-this-moment',
            ),
          }),
      );
      await runStep(
        '33-tick-leaves-a-lease-held-one-ms-longer-and-reads-nothing',
        () => outcome(() => service.scheduledReconcile()),
        async () => {
          await seedCursor({
            owner_token: RIVAL,
            lease_expires_at: shifted(
              stepClock(
                '33-tick-leaves-a-lease-held-one-ms-longer-and-reads-nothing',
              ),
              1,
            ),
          });
          await seedAccount(1);
        },
      );
      await runStep(
        '34-tick-takes-a-cursor-that-holds-no-lease-time',
        () => outcome(() => service.scheduledReconcile()),
        () => seedCursor({ owner_token: null, lease_expires_at: null }),
      );
      await runStep(
        '35-tick-never-takes-a-lease-time-stored-as-null',
        () => outcome(() => service.scheduledReconcile()),
        async () => {
          await seedCursor({
            owner_token: RIVAL,
            lease_expires_at: null,
            extra: { __null_lease: true },
          });
          await seedQuarantine(1);
        },
      );
      // 36: first tick lease write fails, second tick runs
      await resetStore();
      jest.setSystemTime(
        stepClock(
          '36-tick-whose-lease-write-the-store-refuses-rejects-and-the-next-tick-runs',
        ),
      );
      jest
        .spyOn(reconcileAdapter, 'acquireCursorLease')
        .mockRejectedValueOnce(new Error('write refused by test'));
      const first36 = await outcome(() => service.scheduledReconcile());
      const second36 = await outcome(() => service.scheduledReconcile());
      const rec36 = readRecording(
        '36-tick-whose-lease-write-the-store-refuses-rejects-and-the-next-tick-runs',
      );
      expect(first36).toMatchObject({
        threw: { message: 'write refused by test' },
      });
      expect(second36).toEqual((rec36.output as unknown[])[1]);
      expect(readinessCalls).toEqual(rec36.effects.readiness);
      await runStep(
        '37-a-second-tick-in-the-same-process-returns-while-the-first-runs',
        () =>
          outcome(() =>
            Promise.all([
              service.scheduledReconcile(),
              service.scheduledReconcile(),
            ]),
          ),
        () => seedCursor({ owner_token: null, lease_expires_at: null }),
      );
      await runStep(
        '38-tick-while-task-v2-is-disabled-touches-nothing',
        () => outcome(() => service.scheduledReconcile()),
        async () => {
          v2Enabled = false;
          await seedAccount(1);
        },
      );
      await runStep(
        '39-tick-while-the-store-is-not-ready-is-refused-before-the-lease-each-time',
        () =>
          outcome(async () => {
            await expect(service.scheduledReconcile()).rejects.toThrow(
              ServiceUnavailableException,
            );
            await service.scheduledReconcile();
          }),
        async () => {
          readinessRefusal = new ServiceUnavailableException(NOT_READY);
        },
      );
      await runStep(
        '40-tick-repairs-each-missing-outbox-advances-each-high-water-then-resolves',
        () => outcome(() => service.scheduledReconcile()),
        async () => {
          await seedAccount(1);
          await seedConversion(1);
          await seedQuarantine(40);
        },
      );
      await runStep(
        '41-tick-reads-only-transitions-after-each-stored-high-water',
        () => outcome(() => service.scheduledReconcile()),
        async () => {
          await seedCursor({
            account_high_water_id: accountId(2),
            conversion_high_water_id: conversionId(2),
          });
          await seedAccount(1);
          await seedAccount(2);
          await seedAccount(3);
          await seedConversion(1);
          await seedConversion(2);
          await seedConversion(3);
        },
      );
      await runStep(
        '42-tick-leaves-transitions-minted-inside-the-settle-window',
        () => outcome(() => service.scheduledReconcile()),
        async () => {
          const tickNow = stepClock(
            '42-tick-leaves-transitions-minted-inside-the-settle-window',
          );
          const insideSettle = new Date(tickNow.getTime() - SETTLE_MS + 1000);
          await seedAccount(1, SETTLED_AT);
          await seedAccount(2, insideSettle);
          await seedConversion(1, SETTLED_AT);
          await seedConversion(2, insideSettle);
        },
      );
      await runStep(
        '43-tick-reads-no-quarantined-conversion-transition',
        () => outcome(() => service.scheduledReconcile()),
        async () => {
          await seedConversion(1, SETTLED_AT, { quarantined: true });
          await seedConversion(2, SETTLED_AT, { quarantined: false });
        },
      );
      await runStep(
        '44-tick-advances-past-a-page-whose-outbox-rows-are-all-there',
        () => outcome(() => service.scheduledReconcile()),
        async () => {
          await seedAccount(1);
          await seedAccount(2);
          await seedConversion(1);
          await seedOutboxRow(
            1,
            'account_registration',
            'account:acc-1:created:v1',
          );
          await seedOutboxRow(
            2,
            'account_registration',
            'account:acc-2:created:v1',
          );
          await seedOutboxRow(
            3,
            'affiliate_conversion',
            'conversion:involve:acc-1:conv-1:v1',
          );
        },
      );
      await runStep(
        '45-tick-reads-on-after-a-full-page-of-one-hundred',
        () => outcome(() => service.scheduledReconcile()),
        async () => {
          for (let i = 1; i <= 100; i += 1) {
            await seedAccount(i);
            await seedOutboxRow(
              i,
              'account_registration',
              `account:acc-${i}:created:v1`,
            );
          }
        },
      );
      await runStep(
        '46-tick-whose-lease-is-taken-during-the-scan-stops-and-leaves-the-new-holder-lease',
        () => {
          const orig =
            outboxAdapter.findExistingSourceEventIds.bind(outboxAdapter);
          jest
            .spyOn(outboxAdapter, 'findExistingSourceEventIds')
            .mockImplementationOnce(async (...args) => {
              await pool.query(
                `UPDATE "${schema}".quest_reconciliation_cursors
                 SET owner_token = $2, lease_expires_at = $3::timestamptz
                 WHERE id = $1`,
                [
                  CURSOR_ID,
                  RIVAL,
                  shifted(
                    stepClock(
                      '46-tick-whose-lease-is-taken-during-the-scan-stops-and-leaves-the-new-holder-lease',
                    ),
                    LEASE_MS,
                  ).toISOString(),
                ],
              );
              return orig(...args);
            });
          return outcome(() => service.scheduledReconcile());
        },
        async () => {
          await seedAccount(1);
          await seedConversion(1);
          await seedQuarantine(1);
        },
      );
      await runStep(
        '47-tick-whose-lease-is-taken-while-it-resolves-leaves-the-new-holder-lease',
        () => {
          lifecycleResponder = async () => {
            await pool.query(
              `UPDATE "${schema}".quest_reconciliation_cursors
               SET owner_token = $2, lease_expires_at = $3::timestamptz
               WHERE id = $1`,
              [
                CURSOR_ID,
                RIVAL,
                shifted(
                  stepClock(
                    '47-tick-whose-lease-is-taken-while-it-resolves-leaves-the-new-holder-lease',
                  ),
                  LEASE_MS,
                ).toISOString(),
              ],
            );
            return {
              outcome: 'applied',
              source_event_id: 'conversion:involve:acc-1:conv-1:v2',
            };
          };
          return outcome(() => service.scheduledReconcile());
        },
        () => seedQuarantine(1),
      );
      // 48: store refusal on repair releases the lease and rejects
      await resetStore();
      jest.setSystemTime(
        stepClock(
          '48-tick-whose-repair-the-store-refuses-releases-the-lease-and-rejects',
        ),
      );
      await seedAccount(1);
      await seedConversion(1);
      jest
        .spyOn(outboxAdapter, 'upsertIfAbsent')
        .mockRejectedValueOnce(new Error('write refused by test'));
      const out48 = await outcome(() => service.scheduledReconcile());
      readRecording(
        '48-tick-whose-repair-the-store-refuses-releases-the-lease-and-rejects',
      );
      expect(out48).toMatchObject({
        threw: { message: 'write refused by test' },
      });
      const cursor48 = await pool.query<{ owner_token: string | null }>(
        `SELECT owner_token FROM "${schema}".quest_reconciliation_cursors WHERE id = $1`,
        [CURSOR_ID],
      );
      expect(cursor48.rows[0]?.owner_token).toBeNull();
      await runStep(
        '49-tick-whose-lifecycle-call-fails-releases-the-lease-and-rejects',
        () => outcome(() => service.scheduledReconcile()),
        async () => {
          lifecycleResponder = async () => {
            throw new Error('lifecycle stand-in: the notice write failed');
          };
          await seedQuarantine(1);
        },
      );
      await runStep(
        '85-tick-reads-the-hundred-and-first-row-on-the-second-page',
        () => outcome(() => service.scheduledReconcile()),
        async () => {
          for (let i = 1; i <= 101; i += 1) {
            await seedAccount(i);
            if (i <= 100) {
              await seedOutboxRow(
                i,
                'account_registration',
                `account:acc-${i}:created:v1`,
              );
            }
          }
        },
      );

      // 83: lease duration is 5 minutes
      replayed.add('83-tick-holds-the-lease-for-five-minutes.json');
      await resetStore();
      const tick83 = stepClock('83-tick-holds-the-lease-for-five-minutes');
      jest.setSystemTime(tick83);
      let observedLease: Date | null = null;
      const origAcquire =
        reconcileAdapter.acquireCursorLease.bind(reconcileAdapter);
      jest
        .spyOn(reconcileAdapter, 'acquireCursorLease')
        .mockImplementationOnce(async (owner, nowAt, leaseUntil) => {
          observedLease = leaseUntil;
          return await origAcquire(owner, nowAt, leaseUntil);
        });
      await service.scheduledReconcile();
      expect(observedLease?.getTime()).toBe(tick83.getTime() + LEASE_MS);
    });

    it('60..67, 82, 84, 86: reconcileMissingOutbox parity', async () => {
      await runStep(
        '60-repair-reads-both-sources-from-the-start-past-the-cursor-lease-and-settle-window',
        () => outcome(() => service.reconcileMissingOutbox(10)),
        async () => {
          const tick60 = stepClock(
            '60-repair-reads-both-sources-from-the-start-past-the-cursor-lease-and-settle-window',
          );
          await seedCursor({
            owner_token: RIVAL,
            lease_expires_at: shifted(tick60, LEASE_MS),
            account_high_water_id: accountId(9),
            conversion_high_water_id: conversionId(9),
          });
          await seedAccount(1);
          await seedAccount(2, tick60);
          await seedConversion(1, SETTLED_AT, { quarantined: true });
          await seedConversion(2);
          await seedQuarantine(1);
        },
      );
      await runStep(
        '61-repair-stops-after-its-limit-and-reads-no-more',
        () => outcome(() => service.reconcileMissingOutbox(2)),
        async () => {
          await seedAccount(1);
          await seedAccount(2);
          await seedAccount(3);
        },
      );
      await runStep(
        '62-repair-pages-at-its-limit-and-stops-inside-a-page',
        () => outcome(() => service.reconcileMissingOutbox(3)),
        async () => {
          for (let i = 1; i <= 5; i += 1) {
            await seedAccount(i);
          }
          await seedOutboxRow(
            1,
            'account_registration',
            'account:acc-1:created:v1',
          );
        },
      );
      await runStep(
        '63-repair-with-a-limit-of-zero-reads-nothing',
        () => outcome(() => service.reconcileMissingOutbox(0)),
        async () => {
          await seedAccount(1);
        },
      );
      await runStep(
        '64-repair-does-not-count-an-outbox-row-another-writer-stored-first',
        () => {
          const orig = outboxAdapter.upsertIfAbsent.bind(outboxAdapter);
          jest
            .spyOn(outboxAdapter, 'upsertIfAbsent')
            .mockImplementationOnce(async (row) => {
              await seedOutboxRow(
                1,
                row.source_type as 'account_registration',
                row.source_event_id,
              );
              return orig(row);
            });
          return outcome(() => service.reconcileMissingOutbox(10));
        },
        () => seedAccount(1),
      );
      await runStep(
        '65-repair-builds-a-conversion-outbox-from-the-whole-transition-row',
        () => outcome(() => service.reconcileMissingOutbox(10)),
        () => seedConversion(1),
      );
      await runStep(
        '66-repair-while-task-v2-is-disabled-answers-zero-and-reads-nothing',
        () => outcome(() => service.reconcileMissingOutbox(10)),
        async () => {
          v2Enabled = false;
          await seedAccount(1);
        },
      );
      await runStep(
        '67-repair-while-the-store-is-not-ready-is-refused-before-any-read',
        () => outcome(() => service.reconcileMissingOutbox(10)),
        async () => {
          readinessRefusal = new ServiceUnavailableException(NOT_READY);
        },
      );
      await runStep(
        '82-repair-of-one-takes-the-lowest-id-first',
        () => outcome(() => service.reconcileMissingOutbox(1)),
        async () => {
          await seedAccount(2, shifted(SETTLED_AT, 10_000));
          await seedAccount(1, SETTLED_AT);
        },
      );
      await runStep(
        '84-repair-of-one-conversion-takes-the-lowest-id-first',
        () => outcome(() => service.reconcileMissingOutbox(1)),
        async () => {
          await seedConversion(2, shifted(SETTLED_AT, 10_000));
          await seedConversion(1, SETTLED_AT);
        },
      );
      await runStep(
        '86-repair-with-no-limit-stops-after-one-hundred',
        () => outcome(() => service.reconcileMissingOutbox()),
        async () => {
          for (let i = 1; i <= 101; i += 1) {
            await seedAccount(i);
          }
        },
      );
    });
  },
);
