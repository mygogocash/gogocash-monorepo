import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { Types } from 'mongoose';

import { Lease, LeaseLostError, LeasePort } from 'src/data-access/lease.port';
import { pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import type { EffectSource } from 'src/test-support/recorded-response';

import { QuestProvisionalScoreCoordinator } from './quest-provisional-score.coordinator';
import { TRACKED_PENDING_POLICY } from './quest-provisional-score.policy';
import { PostgresQuestProvisionalScoreQueueAdapter } from './quest-provisional-score.queue.postgres.adapter';
import {
  clearQuestScorePgTables,
  insertConversionRow,
  insertLeaseRow,
  insertQuestRow,
  insertStateRow,
  listRecordedStepNames,
  loggerCaptureEffect,
  pgRowChanges,
  readRecordedStep,
  startQuestScorePg,
  type QuestScorePgContext,
} from './testing/quest-provisional-score.recorded.postgres.kit';

const UUID_KEY = '__questScoreP5CoordinatorPgUuid';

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
const LEASE_PAST = new Date('2020-01-01T00:00:00.000Z');

const GAP_SCAN_LEASE_KEY = 'quest-provisional-score:gap-scan:v1';

const Q_LIVE = '640300000000000000000001';
const Q_SHADOW = '640300000000000000000002';
const Q_FROZEN = '640300000000000000000003';
const Q_WRONG_POLICY = '640300000000000000000004';
const Q_NOT_ALLOWLISTED = '640300000000000000000005';
const Q_GRACE_AT_OBS = '640300000000000000000006';
const Q_WIN_END_AT_CONV = '640300000000000000000007';
const Q_WIN_START_AFTER = '640300000000000000000008';
const Q_HEX_MIXED = '6403000000000000000000ab';

const USER_A = '640300000000000000000101';

const CONV_1 = '640300000000000000000201';
const CONV_2 = '640300000000000000000202';
const CONV_3 = '640300000000000000000203';
const CONV_4 = '640300000000000000000204';
const CONV_5 = '640300000000000000000205';

const TRACKED_ENV_KEYS = [
  'QUEST_PROVISIONAL_SCORE_MODE',
  'QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED',
  'QUEST_PROVISIONAL_SCORE_QUEST_IDS',
] as const;

const SEEDED_LEASE_DATES = new Set([
  RECORDED_AT.toISOString(),
  LEASE_FUTURE.toISOString(),
  LEASE_PAST.toISOString(),
]);

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/quest-provisional-score-p5-coordinator',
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

class PgTestLeaseAdapter extends LeasePort {
  constructor(private readonly ctx: QuestScorePgContext) {
    super();
  }

  async acquire(key: string, ttlMs: number): Promise<Lease | null> {
    const table = pgTable('quest_provisional_score_leases', this.ctx.schema);
    const idHex = new Types.ObjectId().toHexString();
    const ownerToken = randomUUID();
    const ttlInterval = `${Math.max(1, Math.trunc(ttlMs))} milliseconds`;
    const rows = await this.ctx.db.query<{ owner_token: string }>(pgSql`
      INSERT INTO ${table} (
        id,
        lease_key,
        owner_token,
        expires_at,
        expires_at_stored,
        last_completed_at_stored,
        created_at,
        updated_at
      ) VALUES (
        ${idHex},
        ${key},
        ${ownerToken},
        clock_timestamp() + ${ttlInterval}::interval,
        true,
        false,
        clock_timestamp(),
        ${new Date().toISOString()}::timestamptz
      )
      ON CONFLICT (lease_key) DO UPDATE SET
        owner_token = EXCLUDED.owner_token,
        expires_at = clock_timestamp() + ${ttlInterval}::interval,
        expires_at_stored = true,
        created_at = clock_timestamp(),
        updated_at = ${new Date().toISOString()}::timestamptz
      WHERE ${table}.expires_at <= clock_timestamp()
         OR ${table}.expires_at IS NULL
      RETURNING owner_token
    `);
    if (rows.length === 0) return null;
    return new Lease(key, ownerToken, ttlMs);
  }

  async renew(lease: Lease, ttlMs: number): Promise<boolean> {
    const table = pgTable('quest_provisional_score_leases', this.ctx.schema);
    const ttlInterval = `${Math.max(1, Math.trunc(ttlMs))} milliseconds`;
    const count = await this.ctx.db.execute(pgSql`
      UPDATE ${table}
      SET expires_at = clock_timestamp() + ${ttlInterval}::interval,
          expires_at_stored = true,
          updated_at = ${new Date().toISOString()}::timestamptz
      WHERE lease_key = ${lease.key}
        AND owner_token = ${lease.ownerToken}
    `);
    return count > 0;
  }

  async release(lease: Lease): Promise<boolean> {
    const table = pgTable('quest_provisional_score_leases', this.ctx.schema);
    const count = await this.ctx.db.execute(pgSql`
      UPDATE ${table}
      SET expires_at = clock_timestamp(),
          expires_at_stored = true,
          updated_at = ${new Date().toISOString()}::timestamptz
      WHERE lease_key = ${lease.key}
        AND owner_token = ${lease.ownerToken}
    `);
    return count > 0;
  }

  async assertHeld(lease: Lease): Promise<void> {
    const table = pgTable('quest_provisional_score_leases', this.ctx.schema);
    const rows = await this.ctx.db.query<{ id: string }>(pgSql`
      SELECT id FROM ${table}
      WHERE lease_key = ${lease.key}
        AND owner_token = ${lease.ownerToken}
      LIMIT 1
    `);
    if (rows.length === 0) throw new LeaseLostError();
  }

  async assertInRun(lease: Lease, tx: TransactionToken): Promise<void> {
    const table = pgTable('quest_provisional_score_leases', this.ctx.schema);
    const exec = postgresExecutorOf(tx);
    const ttlInterval = `${Math.max(1, Math.trunc(lease.ttlMs ?? 60_000))} milliseconds`;
    const count = await exec.execute(pgSql`
      UPDATE ${table}
      SET fenced_writes = COALESCE(fenced_writes, 0) + 1,
          expires_at = clock_timestamp() + ${ttlInterval}::interval,
          expires_at_stored = true,
          updated_at = clock_timestamp()
      WHERE lease_key = ${lease.key}
        AND owner_token = ${lease.ownerToken}
    `);
    if (count === 0) throw new LeaseLostError();
  }

  async storageReady(): Promise<boolean> {
    return true;
  }
}

const suite = postgresTestSkipReason() ? describe.skip : describe;

suite(
  '#6403 Part 5b2: QuestProvisionalScoreCoordinator PG19 recorded parity suite',
  () => {
    jest.setTimeout(180_000);

    let ctx: QuestScorePgContext;
    let queue: PostgresQuestProvisionalScoreQueueAdapter;
    let leases: PgTestLeaseAdapter;
    let coordinator: QuestProvisionalScoreCoordinator;

    const savedEnv = new Map<string, string | undefined>();
    const keyMasker = createKeyMasker();
    const replayedNames = new Set<string>();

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
        omitVersion: true,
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
              const createdVal = row.createdAt as
                { $date?: string } | undefined;
              const expiresVal = row.expires_at as
                { $date?: string } | undefined;
              const createdMs =
                createdVal && typeof createdVal.$date === 'string'
                  ? Date.parse(createdVal.$date)
                  : Number.NaN;
              const expiresMs =
                expiresVal && typeof expiresVal.$date === 'string'
                  ? Date.parse(expiresVal.$date)
                  : Number.NaN;
              const freshCreated =
                typeof createdVal?.$date === 'string' &&
                !SEEDED_LEASE_DATES.has(createdVal.$date);
              const freshExpires =
                typeof expiresVal?.$date === 'string' &&
                !SEEDED_LEASE_DATES.has(expiresVal.$date);
              if (freshCreated) {
                row.createdAt = { $fresh: true };
              }
              if (freshExpires) {
                row.expires_at =
                  freshCreated &&
                  Number.isFinite(createdMs) &&
                  Number.isFinite(expiresMs)
                    ? {
                        $fresh: true,
                        released: expiresMs - createdMs < 55_000,
                      }
                    : { $fresh: true };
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
      ctx = await startQuestScorePg('qpsp5b2');
      queue = new PostgresQuestProvisionalScoreQueueAdapter(ctx.pool, {
        schema: ctx.schema,
      });
      leases = new PgTestLeaseAdapter(ctx);
      coordinator = new QuestProvisionalScoreCoordinator(
        queue,
        undefined,
        undefined,
        undefined,
        undefined,
        leases,
      );

      effects = {
        logs: loggerCaptureEffect(),
        jobs: sortedChanges('quest_provisional_score_jobs', {
          omitVersion: true,
        }),
        leases: leaseChanges(),
        states: sortedChanges('quest_conversion_score_states'),
      };
    });

    beforeEach(() => {
      jest.restoreAllMocks();
      freezeClock(RECORDED_AT);
      resetUuids();
      keyMasker.reset();
      setEnvKey('QUEST_PROVISIONAL_SCORE_MODE', 'live');
      setEnvKey('QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED', 'true');
      setEnvKey('QUEST_PROVISIONAL_SCORE_QUEST_IDS', `${Q_LIVE},${Q_SHADOW}`);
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

    const caught = async (fn: () => Promise<unknown>) => {
      try {
        const value = await fn();
        return { ok: true, value };
      } catch (error) {
        return {
          ok: false,
          name: error instanceof Error ? error.name : 'Error',
          message: error instanceof Error ? error.message : String(error),
        };
      }
    };

    function questDoc(
      id: string,
      overrides: Record<string, unknown> = {},
    ): Record<string, unknown> {
      const state =
        id === Q_FROZEN ? 'frozen' : id === Q_SHADOW ? 'shadow' : 'live';
      const overrideScoring =
        (overrides.provisional_scoring as
          Record<string, unknown> | undefined) ?? {};
      const scoring: Record<string, unknown> = {
        policy: TRACKED_PENDING_POLICY,
        state,
        projection_version: 1,
        window_start_at: WINDOW_START,
        window_end_exclusive_at: WINDOW_END,
        arrival_grace_end_at: GRACE_END,
        ...overrideScoring,
      };
      if (state === 'frozen' && !scoring.frozen_at) {
        scoring.frozen_at = FROZEN_AT;
      }
      return {
        _id: oid(id),
        title: `Quest ${id.slice(-4)}`,
        status: 'active',
        reward_model: 'quest_provisional_score',
        ...overrides,
        provisional_scoring: scoring,
      };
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

    async function seedActiveQuests(): Promise<void> {
      await insertQuestRow(ctx, questDoc(Q_FROZEN));
      await insertQuestRow(ctx, questDoc(Q_LIVE));
      await insertQuestRow(ctx, questDoc(Q_SHADOW));
    }

    type Step = {
      name: string;
      ignoreErrorMessage?: boolean;
      prepare?: () => Promise<void>;
      run: () => Promise<unknown>;
    };

    const steps: Step[] = [
      // --- Group A: enqueuePersistedConversion ---
      {
        name: '01-epc-mode-off',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          setEnvKey('QUEST_PROVISIONAL_SCORE_MODE', 'off');
          await seedActiveQuests();
          await insertConversionRow(ctx, conversionDoc(CONV_1));
        },
        run: () =>
          caught(() =>
            coordinator.enqueuePersistedConversion({
              source: 'involve',
              provider_account: 'default',
              provider_conversion_id: `prov-${CONV_1}`,
            }),
          ),
      },
      {
        name: '01b-epc-mode-off-malformed-incoming',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          setEnvKey('QUEST_PROVISIONAL_SCORE_MODE', 'off');
        },
        run: () => caught(() => coordinator.enqueuePersistedConversion({})),
      },
      {
        name: '02-epc-missing-conversion',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
        },
        run: () =>
          caught(() =>
            coordinator.enqueuePersistedConversion({
              source: 'impact',
              provider_account: 'acct-1',
              provider_conversion_id: 'does-not-exist',
            }),
          ),
      },
      {
        name: '03-epc-canonical-address-match',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
          for (const row of [
            conversionDoc(CONV_1, {
              source: 'involve',
              provider_account: 'acct-1',
              provider_conversion_id: 'imp-100',
              conversion_id: 1001,
            }),
            conversionDoc(CONV_2, {
              source: 'impact',
              provider_account: 'acct-2',
              provider_conversion_id: 'imp-100',
              conversion_id: 1002,
            }),
            conversionDoc(CONV_3, {
              source: 'impact',
              provider_account: 'acct-1',
              provider_conversion_id: 'imp-999',
              conversion_id: 1003,
            }),
            conversionDoc(CONV_4, {
              source: 'impact',
              provider_account: 'acct-1',
              provider_conversion_id: 'imp-100',
              conversion_id: 1004,
              updatedAt: new Date('2026-11-12T05:00:00.000Z'),
            }),
          ]) {
            await insertConversionRow(ctx, row);
          }
        },
        run: () =>
          caught(() =>
            coordinator.enqueuePersistedConversion({
              source: 'impact',
              provider_account: 'acct-1',
              provider_conversion_id: 'imp-100',
            }),
          ),
      },
      {
        name: '04-epc-legacy-involve-source-match',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
          for (const row of [
            conversionDoc(CONV_1, {
              conversion_id: 7099,
              source: 'impact',
              provider_account: 'default',
              provider_conversion_id: 'other-impact',
            }),
            conversionDoc(CONV_2, {
              conversion_id: 7003,
              source: 'involve',
              provider_account: 'default',
              provider_conversion_id: 'other-involve',
            }),
            conversionDoc(CONV_3, {
              conversion_id: 7002,
              source: 'involve',
              provider_account: 'default',
              provider_conversion_id: 'stored-different',
            }),
          ]) {
            await insertConversionRow(ctx, row);
          }
        },
        run: () =>
          caught(() =>
            coordinator.enqueuePersistedConversion(
              {
                source: 'involve',
                provider_account: 'acct-x',
                provider_conversion_id: '7002',
              },
              RECORDED_AT,
            ),
          ),
      },
      {
        name: '05-epc-legacy-missing-source-match',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
          await insertConversionRow(
            ctx,
            conversionDoc(CONV_1, {
              conversion_id: 7099,
              source: 'impact',
              provider_account: 'default',
              provider_conversion_id: 'decoy-impact',
            }),
          );
          await insertConversionRow(ctx, {
            _id: oid(CONV_2),
            conversion_id: 7004,
            provider_account: 'default',
            provider_conversion_id: 'raw-legacy',
            offer_id: 1,
            offer_name: 'Legacy Shop',
            merchant_id: 10,
            user_id: oid(USER_A),
            conversion_status: 'pending',
            datetime_conversion: CONVERSION_AT,
            currency: 'THB',
            sale_amount: 120,
            payout: 12,
            createdAt: CONVERSION_AT,
          });
        },
        run: () =>
          caught(() =>
            coordinator.enqueuePersistedConversion({
              source: 'involve',
              conversion_id: 7004,
            }),
          ),
      },
      {
        name: '06-epc-non-involve-skips-legacy-branch',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
          await insertConversionRow(
            ctx,
            conversionDoc(CONV_1, {
              conversion_id: 7005,
              source: 'involve',
              provider_account: 'default',
              provider_conversion_id: 'different-id',
            }),
          );
        },
        run: () =>
          caught(() =>
            coordinator.enqueuePersistedConversion({
              source: 'impact',
              provider_conversion_id: '7005',
            }),
          ),
      },
      {
        name: '07-epc-non-numeric-involve-skips-legacy-branch',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
          await insertConversionRow(
            ctx,
            conversionDoc(CONV_1, {
              conversion_id: 7005,
              source: 'involve',
              provider_account: 'default',
              provider_conversion_id: 'different-id',
            }),
          );
        },
        run: () =>
          caught(() =>
            coordinator.enqueuePersistedConversion({
              source: 'involve',
              provider_conversion_id: 'inv-alpha',
            }),
          ),
      },
      {
        name: '08-epc-store-error',
        ignoreErrorMessage: true,
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          jest
            .spyOn(queue, 'findPersistedConversion')
            .mockRejectedValueOnce(new Error('store down'));
        },
        run: () =>
          caught(() =>
            coordinator.enqueuePersistedConversion({
              source: 'involve',
              conversion_id: 7005,
            }),
          ),
      },

      // --- Group B: enqueueConversionDocument ---
      {
        name: '09-ecd-mode-off',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          setEnvKey('QUEST_PROVISIONAL_SCORE_MODE', 'off');
          await seedActiveQuests();
        },
        run: () =>
          caught(() =>
            coordinator.enqueueConversionDocument(
              conversionDoc(CONV_1),
              RECORDED_AT,
            ),
          ),
      },
      {
        name: '10-ecd-invalid-conversion-id',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
        },
        run: () =>
          caught(() =>
            coordinator.enqueueConversionDocument(
              { ...conversionDoc(CONV_1), _id: 'not-an-oid' },
              RECORDED_AT,
            ),
          ),
      },
      {
        name: '11-ecd-invalid-observed-at',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
        },
        run: () =>
          caught(() =>
            coordinator.enqueueConversionDocument(
              conversionDoc(CONV_1),
              new Date(Number.NaN),
            ),
          ),
      },
      {
        name: '12-ecd-empty-allowlist',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          setEnvKey('QUEST_PROVISIONAL_SCORE_QUEST_IDS', '');
          await seedActiveQuests();
        },
        run: () =>
          caught(() =>
            coordinator.enqueueConversionDocument(
              conversionDoc(CONV_1),
              RECORDED_AT,
            ),
          ),
      },
      {
        name: '12b-ecd-allowlist-filters-non-hex24',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          setEnvKey(
            'QUEST_PROVISIONAL_SCORE_QUEST_IDS',
            `not-a-hex-id, 123456, ${Q_HEX_MIXED.toUpperCase()}, bad_gggggggggggggggggggg`,
          );
          await seedActiveQuests();
          await insertQuestRow(ctx, questDoc(Q_HEX_MIXED));
        },
        run: () =>
          caught(() =>
            coordinator.enqueueConversionDocument(
              conversionDoc(CONV_1),
              RECORDED_AT,
            ),
          ),
      },
      {
        name: '13-ecd-missing-date-no-existing-state',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
          const c1 = conversionDoc(CONV_1, { datetime_conversion: undefined });
          await insertStateRow(
            ctx,
            stateDoc(Q_NOT_ALLOWLISTED, CONV_1, c1, {
              _id: oid(hex24(1, '64039100')),
            }),
          );
          await insertStateRow(
            ctx,
            stateDoc(Q_LIVE, CONV_2, conversionDoc(CONV_2), {
              _id: oid(hex24(2, '64039100')),
            }),
          );
        },
        run: () =>
          caught(() =>
            coordinator.enqueueConversionDocument(
              conversionDoc(CONV_1, { datetime_conversion: undefined }),
              RECORDED_AT,
            ),
          ),
      },
      {
        name: '14-ecd-missing-date-with-existing-state',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
          const c1 = conversionDoc(CONV_1, { datetime_conversion: undefined });
          await insertStateRow(
            ctx,
            stateDoc(Q_NOT_ALLOWLISTED, CONV_1, c1, {
              _id: oid(hex24(1, '64039200')),
            }),
          );
          await insertStateRow(
            ctx,
            stateDoc(Q_LIVE, CONV_2, conversionDoc(CONV_2), {
              _id: oid(hex24(2, '64039200')),
            }),
          );
          await insertStateRow(
            ctx,
            stateDoc(Q_LIVE, CONV_1, c1, {
              _id: oid(hex24(3, '64039200')),
            }),
          );
        },
        run: () =>
          caught(() =>
            coordinator.enqueueConversionDocument(
              conversionDoc(CONV_1, { datetime_conversion: undefined }),
              RECORDED_AT,
            ),
          ),
      },
      {
        name: '15-ecd-quest-predicates-and-decoys',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          setEnvKey(
            'QUEST_PROVISIONAL_SCORE_QUEST_IDS',
            [
              Q_LIVE,
              Q_SHADOW,
              Q_FROZEN,
              Q_WRONG_POLICY,
              Q_GRACE_AT_OBS,
              Q_WIN_END_AT_CONV,
              Q_WIN_START_AFTER,
            ].join(','),
          );
          for (const q of [
            questDoc(Q_NOT_ALLOWLISTED),
            questDoc(Q_WRONG_POLICY, {
              provisional_scoring: { policy: 'legacy_v0', state: 'live' },
            }),
            questDoc(Q_FROZEN),
            questDoc(Q_GRACE_AT_OBS, {
              provisional_scoring: { arrival_grace_end_at: RECORDED_AT },
            }),
            questDoc(Q_WIN_END_AT_CONV, {
              provisional_scoring: { window_end_exclusive_at: CONVERSION_AT },
            }),
            questDoc(Q_WIN_START_AFTER, {
              provisional_scoring: {
                window_start_at: new Date(CONVERSION_AT.getTime() + 1),
              },
            }),
            questDoc(Q_LIVE),
            questDoc(Q_SHADOW),
          ]) {
            await insertQuestRow(ctx, q);
          }
        },
        run: () =>
          caught(() =>
            coordinator.enqueueConversionDocument(
              conversionDoc(CONV_1),
              RECORDED_AT,
            ),
          ),
      },
      {
        name: '15b-ecd-no-matching-quest-returns-zero',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await insertQuestRow(ctx, questDoc(Q_FROZEN));
        },
        run: () =>
          caught(() =>
            coordinator.enqueueConversionDocument(
              conversionDoc(CONV_1),
              RECORDED_AT,
            ),
          ),
      },
      {
        name: '16-ecd-window-boundaries-included',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await insertQuestRow(
            ctx,
            questDoc(Q_LIVE, {
              provisional_scoring: {
                window_start_at: CONVERSION_AT,
                window_end_exclusive_at: new Date(CONVERSION_AT.getTime() + 1),
                arrival_grace_end_at: new Date(RECORDED_AT.getTime() + 1),
              },
            }),
          );
          await insertQuestRow(
            ctx,
            questDoc(Q_SHADOW, {
              provisional_scoring: {
                state: 'shadow',
                window_end_exclusive_at: CONVERSION_AT,
                arrival_grace_end_at: new Date(RECORDED_AT.getTime() + 1),
              },
            }),
          );
        },
        run: () =>
          caught(() =>
            coordinator.enqueueConversionDocument(
              conversionDoc(CONV_1, { datetime_conversion: CONVERSION_AT }),
              RECORDED_AT,
            ),
          ),
      },
      {
        name: '17-ecd-out-of-window-with-existing-state',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
          const outOfWindowConv = conversionDoc(CONV_1, {
            datetime_conversion: new Date(WINDOW_START.getTime() - 1_000),
          });
          await insertStateRow(
            ctx,
            stateDoc(Q_SHADOW, CONV_1, outOfWindowConv),
          );
        },
        run: () =>
          caught(() =>
            coordinator.enqueueConversionDocument(
              conversionDoc(CONV_1, {
                datetime_conversion: new Date(WINDOW_START.getTime() - 1_000),
              }),
              RECORDED_AT,
            ),
          ),
      },
      {
        name: '18-ecd-idempotent-bulkwrite-and-transition-version',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await insertQuestRow(ctx, questDoc(Q_LIVE));
        },
        run: () =>
          caught(async () => {
            const conv = conversionDoc(CONV_1);
            const first = await coordinator.enqueueConversionDocument(
              conv,
              RECORDED_AT,
              { authoritative: true, transitionVersion: 3 },
            );
            const second = await coordinator.enqueueConversionDocument(
              conv,
              RECORDED_AT,
              { authoritative: true, transitionVersion: 3 },
            );
            const third = await coordinator.enqueueConversionDocument(
              conversionDoc(CONV_2),
              RECORDED_AT,
              { authoritative: false, transitionVersion: 0 },
            );
            return { first, second, third };
          }),
      },
      {
        name: '18b-ecd-source-payload-hash-variants',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await insertQuestRow(ctx, questDoc(Q_LIVE));
        },
        run: () =>
          caught(async () => {
            const flagsAndNonFinite =
              await coordinator.enqueueConversionDocument(
                conversionDoc(CONV_1, {
                  currency: 'thb',
                  flagged: true,
                  quest_synthetic_reward: true,
                  sale_amount: Number.NaN,
                  payout: Number.NaN,
                  merchant_id: Number.NaN,
                }),
                RECORDED_AT,
              );
            const invalidAddress = await coordinator.enqueueConversionDocument(
              conversionDoc(CONV_2, {
                source: '',
                provider_account: '',
                provider_conversion_id: '',
              }),
              RECORDED_AT,
            );
            return { flagsAndNonFinite, invalidAddress };
          }),
      },
      {
        name: '18c-ecd-reenqueue-completed-job-later-observed-at',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await insertQuestRow(ctx, questDoc(Q_LIVE));
        },
        run: () =>
          caught(async () => {
            const earlierAt = new Date('2026-11-15T04:00:00.000Z');
            const conv = conversionDoc(CONV_1);
            const first = await coordinator.enqueueConversionDocument(
              conv,
              earlierAt,
            );
            const jobsTbl = pgTable('quest_provisional_score_jobs', ctx.schema);
            await ctx.db.execute(pgSql`
            UPDATE ${jobsTbl}
            SET status = 'completed',
                attempts = 1,
                completed_at = ${'2026-11-15T04:15:00.000Z'}::timestamptz
            WHERE conversion_id = ${CONV_1}
          `);
            const second = await coordinator.enqueueConversionDocument(
              conv,
              RECORDED_AT,
            );
            return { first, second };
          }),
      },
      {
        name: '19-ecd-state-distinct-error',
        ignoreErrorMessage: true,
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          jest
            .spyOn(queue, 'distinctScoredQuestIds')
            .mockRejectedValueOnce(new Error('state distinct failed'));
        },
        run: () =>
          caught(() =>
            coordinator.enqueueConversionDocument(
              conversionDoc(CONV_1),
              RECORDED_AT,
            ),
          ),
      },
      {
        name: '20-ecd-quest-find-error',
        ignoreErrorMessage: true,
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          jest
            .spyOn(queue, 'findEnqueueQuests')
            .mockRejectedValueOnce(new Error('quest find failed'));
        },
        run: () =>
          caught(() =>
            coordinator.enqueueConversionDocument(
              conversionDoc(CONV_1),
              RECORDED_AT,
            ),
          ),
      },
      {
        name: '21-ecd-job-bulkwrite-error',
        ignoreErrorMessage: true,
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
          jest
            .spyOn(queue, 'upsertPendingJobs')
            .mockRejectedValueOnce(new Error('job bulkwrite failed'));
        },
        run: () =>
          caught(() =>
            coordinator.enqueueConversionDocument(
              conversionDoc(CONV_1),
              RECORDED_AT,
            ),
          ),
      },

      // --- Group C: scheduledGapScan ---
      {
        name: '22-scan-mode-off',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          setEnvKey('QUEST_PROVISIONAL_SCORE_MODE', 'off');
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '23-scan-consumer-disabled',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          setEnvKey('QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED', 'false');
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '24-scan-lease-held',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await insertLeaseRow(ctx, {
            _id: oid(hex24(1, '64038000')),
            lease_key: GAP_SCAN_LEASE_KEY,
            owner_token: 'other-holder',
            expires_at: LEASE_FUTURE,
          });
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '25-scan-held-lease-row-missing',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          const origAcquire = leases.acquire.bind(leases);
          jest
            .spyOn(leases, 'acquire')
            .mockImplementationOnce(async (key, ttlMs) => {
              const lease = await origAcquire(key, ttlMs);
              if (lease) {
                const leasesTbl = pgTable(
                  'quest_provisional_score_leases',
                  ctx.schema,
                );
                await ctx.db.execute(pgSql`
                UPDATE ${leasesTbl}
                SET owner_token = 'vanished'
                WHERE lease_key = ${key}
              `);
              }
              return lease;
            });
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '25b-scan-held-lease-read-error',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          jest
            .spyOn(queue, 'findHeldGapScanLease')
            .mockRejectedValueOnce(new Error('lease read failed'));
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '26-scan-empty-overlap-resets-cursor',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          const prevAt = new Date('2026-11-15T04:50:00.000Z');
          await insertLeaseRow(ctx, {
            _id: oid(hex24(1, '64038100')),
            lease_key: 'other:lease',
            owner_token: 'other',
            expires_at: LEASE_FUTURE,
          });
          await insertLeaseRow(ctx, {
            _id: oid(hex24(2, '64038100')),
            lease_key: GAP_SCAN_LEASE_KEY,
            owner_token: 'expired-holder',
            expires_at: LEASE_PAST,
            last_completed_at: prevAt,
            last_completed_id: oid(CONV_1),
            last_error_code: 'conversion_gap_scan_failed',
          });
          await insertConversionRow(
            ctx,
            conversionDoc(CONV_1, { updatedAt: prevAt }),
          );
          await insertConversionRow(
            ctx,
            conversionDoc(CONV_2, {
              conversion_id: 9002,
              updatedAt: new Date(RECORDED_AT.getTime() + 1),
            }),
          );
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '27-scan-cursor-resume-and-sort-order',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
          const from = new Date('2026-11-15T04:55:00.000Z');
          await insertLeaseRow(ctx, {
            _id: oid(hex24(1, '64038200')),
            lease_key: GAP_SCAN_LEASE_KEY,
            owner_token: 'expired-holder',
            expires_at: LEASE_PAST,
            last_completed_at: from,
            last_completed_id: oid(CONV_3),
          });
          for (const row of [
            conversionDoc(CONV_2, { conversion_id: 8002, updatedAt: from }),
            conversionDoc(CONV_3, { conversion_id: 8003, updatedAt: from }),
            conversionDoc(CONV_5, {
              conversion_id: 8005,
              updatedAt: new Date(RECORDED_AT.getTime() + 1),
            }),
            conversionDoc(CONV_1, {
              conversion_id: 8001,
              updatedAt: RECORDED_AT,
              lifecycle_transition_version: 7,
            }),
            conversionDoc(CONV_4, { conversion_id: 8004, updatedAt: from }),
          ]) {
            await insertConversionRow(ctx, row);
          }
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '28-scan-full-page-500-checkpoints-cursor',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await insertQuestRow(ctx, questDoc(Q_LIVE));
          const from = new Date('2026-11-15T04:00:00.000Z');
          const row499At = new Date('2026-11-15T04:10:00.000Z');
          await insertLeaseRow(ctx, {
            _id: oid(hex24(1, '64038300')),
            lease_key: GAP_SCAN_LEASE_KEY,
            owner_token: 'expired-holder',
            expires_at: LEASE_PAST,
            last_completed_at: from,
          });
          const batch: Record<string, unknown>[] = [];
          batch.push(
            conversionDoc(hex24(901, '64037000'), {
              conversion_id: 50901,
              datetime_conversion: CONVERSION_AT,
              updatedAt: from,
            }),
            conversionDoc(hex24(902, '64037000'), {
              conversion_id: 50902,
              datetime_conversion: CONVERSION_AT,
              updatedAt: new Date(RECORDED_AT.getTime() + 1),
            }),
            conversionDoc(hex24(501, '64037000'), {
              conversion_id: 50501,
              datetime_conversion: CONVERSION_AT,
              updatedAt: RECORDED_AT,
            }),
            conversionDoc(hex24(500, '64037000'), {
              conversion_id: 50500,
              datetime_conversion: CONVERSION_AT,
              updatedAt: RECORDED_AT,
              lifecycle_transition_version: 12,
            }),
          );
          for (let i = 1; i <= 499; i += 1) {
            batch.push(
              conversionDoc(hex24(i, '64037000'), {
                conversion_id: 50000 + i,
                datetime_conversion: undefined,
                updatedAt: row499At,
              }),
            );
          }
          for (const row of batch) {
            await insertConversionRow(ctx, row);
          }
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '28b-scan-full-page-sort-updated-at-before-id',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await insertQuestRow(ctx, questDoc(Q_LIVE));
          const from = new Date('2026-11-15T04:00:00.000Z');
          await insertLeaseRow(ctx, {
            _id: oid(hex24(1, '64038400')),
            lease_key: GAP_SCAN_LEASE_KEY,
            owner_token: 'expired-holder',
            expires_at: LEASE_PAST,
            last_completed_at: from,
          });
          await insertConversionRow(
            ctx,
            conversionDoc(hex24(1, '64037100'), {
              conversion_id: 51001,
              datetime_conversion: CONVERSION_AT,
              updatedAt: RECORDED_AT,
            }),
          );
          for (let i = 2; i <= 500; i += 1) {
            await insertConversionRow(
              ctx,
              conversionDoc(hex24(i, '64037100'), {
                conversion_id: 51000 + i,
                datetime_conversion: undefined,
                updatedAt: new Date('2026-11-15T04:10:00.000Z'),
              }),
            );
          }
          await insertConversionRow(
            ctx,
            conversionDoc(hex24(501, '64037100'), {
              conversion_id: 51501,
              datetime_conversion: undefined,
              updatedAt: new Date('2026-11-15T04:20:00.000Z'),
            }),
          );
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '28c-scan-no-cursor-excludes-future-updated-at',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
          await insertConversionRow(
            ctx,
            conversionDoc(CONV_1, {
              conversion_id: 8051,
              updatedAt: new Date('2026-11-15T04:59:00.000Z'),
            }),
          );
          await insertConversionRow(
            ctx,
            conversionDoc(CONV_2, {
              conversion_id: 8052,
              updatedAt: new Date(RECORDED_AT.getTime() + 1),
            }),
          );
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '29-scan-error-stamps-error-code-and-releases',
        ignoreErrorMessage: true,
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          jest
            .spyOn(queue, 'findGapScanConversions')
            .mockRejectedValueOnce(new Error('gap scan query failed'));
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '29b-scan-error-stamp-failure-replaces-error',
        ignoreErrorMessage: true,
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          jest
            .spyOn(queue, 'findGapScanConversions')
            .mockRejectedValueOnce(new Error('gap scan query failed'));
          jest
            .spyOn(queue, 'markGapScanFailed')
            .mockRejectedValueOnce(new Error('lease error stamp failed'));
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '30-scan-heartbeat-lost-fails-closed',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
          await insertConversionRow(
            ctx,
            conversionDoc(CONV_1, {
              conversion_id: 8101,
              updatedAt: new Date('2026-11-15T04:59:00.000Z'),
            }),
          );
          await insertConversionRow(
            ctx,
            conversionDoc(CONV_2, {
              conversion_id: 8102,
              updatedAt: new Date('2026-11-15T04:59:10.000Z'),
            }),
          );
          let capturedHeartbeat: (() => void) | undefined;
          jest.spyOn(globalThis, 'setInterval').mockImplementation(((
            cb: () => void,
          ) => {
            capturedHeartbeat = cb;
            return { unref: () => undefined } as unknown as ReturnType<
              typeof setInterval
            >;
          }) as typeof setInterval);
          jest
            .spyOn(globalThis, 'clearInterval')
            .mockImplementation(() => undefined);
          jest.spyOn(leases, 'renew').mockResolvedValueOnce(false);
          const origEnqueue =
            coordinator.enqueueConversionDocument.bind(coordinator);
          jest
            .spyOn(coordinator, 'enqueueConversionDocument')
            .mockImplementationOnce(async (...args) => {
              const count = await origEnqueue(...args);
              capturedHeartbeat?.();
              await new Promise((resolve) => setImmediate(resolve));
              return count;
            });
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '30b-scan-heartbeat-rejects-non-error-fails-closed',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
          await insertConversionRow(
            ctx,
            conversionDoc(CONV_1, {
              conversion_id: 8104,
              updatedAt: new Date('2026-11-15T04:59:00.000Z'),
            }),
          );
          let capturedHeartbeat: (() => void) | undefined;
          jest.spyOn(globalThis, 'setInterval').mockImplementation(((
            cb: () => void,
          ) => {
            capturedHeartbeat = cb;
            return { unref: () => undefined } as unknown as ReturnType<
              typeof setInterval
            >;
          }) as typeof setInterval);
          jest
            .spyOn(globalThis, 'clearInterval')
            .mockImplementation(() => undefined);
          jest.spyOn(leases, 'renew').mockRejectedValueOnce('string-failure');
          const origEnqueue =
            coordinator.enqueueConversionDocument.bind(coordinator);
          jest
            .spyOn(coordinator, 'enqueueConversionDocument')
            .mockImplementationOnce(async (...args) => {
              const count = await origEnqueue(...args);
              capturedHeartbeat?.();
              await new Promise((resolve) => setImmediate(resolve));
              return count;
            });
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '30c-scan-heartbeat-renewal-succeeds',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
          await insertConversionRow(
            ctx,
            conversionDoc(CONV_1, {
              conversion_id: 8105,
              updatedAt: new Date('2026-11-15T04:59:00.000Z'),
            }),
          );
          let capturedHeartbeat: (() => void) | undefined;
          jest.spyOn(globalThis, 'setInterval').mockImplementation(((
            cb: () => void,
          ) => {
            capturedHeartbeat = cb;
            return { unref: () => undefined } as unknown as ReturnType<
              typeof setInterval
            >;
          }) as typeof setInterval);
          jest
            .spyOn(globalThis, 'clearInterval')
            .mockImplementation(() => undefined);
          const origRenew = leases.renew.bind(leases);
          let renewPromise: Promise<boolean> | undefined;
          jest
            .spyOn(leases, 'renew')
            .mockImplementationOnce(async (lease, ttlMs) => {
              renewPromise = origRenew(lease, ttlMs);
              return renewPromise;
            });
          const origEnqueue =
            coordinator.enqueueConversionDocument.bind(coordinator);
          jest
            .spyOn(coordinator, 'enqueueConversionDocument')
            .mockImplementationOnce(async (...args) => {
              const count = await origEnqueue(...args);
              capturedHeartbeat?.();
              await new Promise((resolve) => setImmediate(resolve));
              await renewPromise;
              return count;
            });
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '30d-scan-pre-checkpoint-heartbeat-lost-fails-closed',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          let capturedHeartbeat: (() => void) | undefined;
          jest.spyOn(globalThis, 'setInterval').mockImplementation(((
            cb: () => void,
          ) => {
            capturedHeartbeat = cb;
            return { unref: () => undefined } as unknown as ReturnType<
              typeof setInterval
            >;
          }) as typeof setInterval);
          jest
            .spyOn(globalThis, 'clearInterval')
            .mockImplementationOnce(() => {
              capturedHeartbeat?.();
            })
            .mockImplementation(() => undefined);
          jest.spyOn(leases, 'renew').mockResolvedValueOnce(false);
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '31-scan-checkpoint-cas-loss',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await seedActiveQuests();
          await insertConversionRow(
            ctx,
            conversionDoc(CONV_1, {
              conversion_id: 8103,
              updatedAt: new Date('2026-11-15T04:59:00.000Z'),
            }),
          );
          const origEnqueue =
            coordinator.enqueueConversionDocument.bind(coordinator);
          jest
            .spyOn(coordinator, 'enqueueConversionDocument')
            .mockImplementationOnce(async (...args) => {
              const count = await origEnqueue(...args);
              const leasesTbl = pgTable(
                'quest_provisional_score_leases',
                ctx.schema,
              );
              await ctx.db.execute(pgSql`
              UPDATE ${leasesTbl}
              SET owner_token = 'stolen-owner'
              WHERE lease_key = ${GAP_SCAN_LEASE_KEY}
            `);
              return count;
            });
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '31b-scan-checkpoint-update-error',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          jest
            .spyOn(queue, 'checkpointGapScan')
            .mockRejectedValueOnce(new Error('checkpoint write failed'));
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '32-scan-post-checkpoint-release-error-warns',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          jest
            .spyOn(leases, 'release')
            .mockRejectedValueOnce(new Error('transient release failure'));
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '33-scan-zero-transition-version-keys-as-null',
        prepare: async () => {
          await clearQuestScorePgTables(ctx);
          await insertQuestRow(ctx, questDoc(Q_LIVE));
          await insertConversionRow(
            ctx,
            conversionDoc(CONV_1, {
              conversion_id: 8201,
              updatedAt: new Date('2026-11-15T04:59:00.000Z'),
              lifecycle_transition_version: 0,
            }),
          );
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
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
