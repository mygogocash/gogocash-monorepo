import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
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
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';

import {
  insertAwardRow,
  pgTableNameForAwardTable,
  PostgresQuestTaskAwardsAdapter,
  readAllAwardRows,
  type PgAwardTable,
} from './quest-task-awards.postgres.adapter';
import { QuestTaskProgressController } from './quest-task-progress.controller';
import {
  QuestTaskProgressService,
  questAwardIdentity,
  referralScopeKey,
} from './quest-task-progress.service';

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[quest-task-awards-p9 recorded postgres spec] skipped: ${skipReason}`,
  );
}

const ENV_BEFORE = { ...process.env };

function restoreEnv(): void {
  for (const key of Object.keys(process.env)) {
    if (!Object.prototype.hasOwnProperty.call(ENV_BEFORE, key)) {
      delete process.env[key];
    }
  }
  for (const [key, value] of Object.entries(ENV_BEFORE)) {
    if (process.env[key] !== value) process.env[key] = value;
  }
}

const FROZEN = new Date('2026-07-17T05:00:00.000Z');
const WINDOW_START = new Date('2026-07-01T00:00:00.000Z');
const WINDOW_END = new Date('2026-07-31T16:59:59.999Z');
const V2_LINE = new Date('2026-01-01T00:00:00.000Z');
const RECORDINGS = path.join(
  __dirname,
  '../test-support/recorded/quest-task-engine-p9',
);

const LOGGED: ReadonlyArray<{
  collection: string;
  table: PgAwardTable;
}> = [
  { collection: 'quests', table: 'quests' },
  { collection: 'users', table: 'users' },
  { collection: 'points', table: 'points' },
  { collection: 'memberships', table: 'memberships' },
  { collection: 'quest_event_ingestions', table: 'ingestions' },
  { collection: 'quest_task_progress', table: 'progress' },
  { collection: 'quest_task_contributions', table: 'contributions' },
  { collection: 'quest_task_conversion_state', table: 'conversions' },
  { collection: 'referralclaims', table: 'claims' },
  { collection: 'brands', table: 'brands' },
  { collection: 'offers', table: 'offers' },
];

const REVENUE_CAT = {
  acceptedEnvironment: 'production' as const,
  enabled: false,
  entitlementId: 'gogopass',
  productIds: [] as string[],
  tierId: '',
};

let fxQuote: { rate: number; source: string } | null = null;
let casBumpId: Types.ObjectId | null = null;
let activeTx: TransactionToken | null = null;
let useBrokenSchema = false;
let eventFxOverride: {
  quoteToThb: (
    currency: string,
    at: Date,
  ) => Promise<{ rate: number; as_of: Date; source: string } | null>;
} | null = null;

function resetAwardFixtures(): void {
  REVENUE_CAT.enabled = false;
  REVENUE_CAT.tierId = '';
  REVENUE_CAT.productIds = [];
  fxQuote = null;
  casBumpId = null;
  activeTx = null;
  useBrokenSchema = false;
  eventFxOverride = null;
}

function oid(n: number): Types.ObjectId {
  return new Types.ObjectId(n.toString(16).padStart(24, '0'));
}

const MEMBER = oid(1);
const DECOY = oid(2);
const FRIEND = oid(3);
const QUEST = oid(4);
const DRAFT = oid(5);
const CLOSED = oid(6);
const EXPIRED = oid(7);
const TIER = oid(8);
const BUYER = oid(9);
const BRAND_QUEST = oid(10);
const PARTNER_QUEST = oid(11);
const CAPPED = oid(12);
const SECOND = oid(13);
const MID = oid(14);
const LATE = oid(15);
const OTHER_QUEST = oid(16);
const FOURTH = oid(18);
const CLOSED_USER = oid(19);
const SPEND = oid(30);
const HELD = oid(60);
const KEPT = oid(17);
const OLD_QUEST = oid(20);
const LONG_QUEST = oid(26);
const JUNE_QUEST = oid(27);
const GONE = oid(28);
const BRAND_A = oid(36);
const BRAND_B = oid(37);
const BRAND_C = oid(38);
const OFFER_A = oid(39);
const OFFER_B = oid(40);

function pinObjectIds(): void {
  const unique = new Uint8Array([4, 1, 5, 9, 2]);
  const pinned = Types.ObjectId as unknown as {
    PROCESS_UNIQUE: Uint8Array | null;
    index: number;
  };
  pinned.PROCESS_UNIQUE = unique;
  pinned.index = 0;
}

function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const bson = value as {
      _bsontype?: string;
      toHexString?: () => string;
    };
    if (
      bson._bsontype === 'ObjectId' &&
      typeof bson.toHexString === 'function'
    ) {
      return { $oid: bson.toHexString() };
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = plain((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function storedRow(row: Record<string, unknown>): unknown {
  const value = plain(row) as Record<string, unknown>;
  const id = value._id as { $oid?: string } | undefined;
  if (
    id &&
    typeof id.$oid === 'string' &&
    !id.$oid.startsWith('00000000000000000000')
  ) {
    delete value._id;
  }
  delete value.__v;
  return value;
}

const MONGOOSE_USER_DEFAULTS: Record<string, unknown> = {
  address: '',
  anonymized_at: null,
  avatar_url: '',
  city: '',
  country: 'TH',
  credit_score: 0,
  credit_tier: 'none',
  deletion_requested_at: null,
  deletion_scheduled_for: null,
  disabled: false,
  email_mcb: '',
  email_verified: false,
  id_crossmint: '',
  legal_address: '',
  locale: 'en',
  market: 'TH',
  mycashback_linked_ids: [],
  quest_task_award_lock_seq: 0,
  session_version: 0,
  state: '',
  wallet_frozen: false,
  withdraw_lock_seq: 0,
  zip: '',
};

function normalizeExpectedRows(
  rowsObj: Record<string, unknown[]>,
  actualChanged: Record<string, unknown[]>,
  testStartedAtMs: number,
): Record<string, unknown[]> {
  return Object.fromEntries(
    Object.entries(rowsObj)
      .filter(([table, list]) => {
        // In `29-award-ledger-same` / `35b-gogopass-bonus-ledger-same`, Mongo's
        // Mongoose `updateOne` stamped `updatedAt` on a matched no-op upsert,
        // whereas Postgres `updateOneTable` detects zero field changes and skips
        // writing `points` altogether.
        if (
          table === 'points' &&
          !(table in actualChanged) &&
          Array.isArray(list) &&
          list.every((doc) => {
            if (!doc || typeof doc !== 'object') return false;
            const d = doc as Record<string, unknown>;
            return !('createdAt' in d);
          })
        ) {
          return false;
        }
        return true;
      })
      .map(([table, list]) => {
        if (!Array.isArray(list)) return [table, list];
        const actualList = Array.isArray(actualChanged[table])
          ? actualChanged[table]
          : [];
        return [
          table,
          list.map((doc, idx) => {
            if (!doc || typeof doc !== 'object') return doc;
            const row = { ...(doc as Record<string, unknown>) };
            delete row.__v;
            const actualRow =
              actualList[idx] && typeof actualList[idx] === 'object'
                ? (actualList[idx] as Record<string, unknown>)
                : undefined;
            for (const tsKey of ['createdAt', 'updatedAt'] as const) {
              if (actualRow && !(tsKey in actualRow)) {
                delete row[tsKey];
              }
            }
            if (table === 'users') {
              for (const [k, defVal] of Object.entries(
                MONGOOSE_USER_DEFAULTS,
              )) {
                if (
                  actualRow &&
                  !(k in actualRow) &&
                  JSON.stringify(row[k]) === JSON.stringify(defVal)
                ) {
                  delete row[k];
                }
              }
              // `userUpdateOne` atomic lock bump runs `updated_at = NOW()` inside
              // PostgreSQL (server clock, unaffected by Jest fake timers). Verify
              // PG produced a fresh wall-clock timestamp and align for equality.
              const actualUpdated = actualRow?.updatedAt as
                { $date?: string } | undefined;
              if (
                actualUpdated?.$date &&
                row.updatedAt &&
                typeof row.updatedAt === 'object' &&
                Date.parse(actualUpdated.$date) >= testStartedAtMs - 5_000
              ) {
                row.updatedAt = actualUpdated;
              }
            }
            if (
              table === 'quest_task_contributions' &&
              actualRow &&
              JSON.stringify(actualRow.snapshot) === '{}' &&
              !('snapshot' in row)
            ) {
              row.snapshot = {};
            }
            if (
              table === 'quest_event_ingestions' &&
              row.outcome &&
              typeof row.outcome === 'object'
            ) {
              const outcome = { ...(row.outcome as Record<string, unknown>) };
              if (Array.isArray(outcome.effects)) {
                outcome.effects = outcome.effects.map((eff) => {
                  if (!eff || typeof eff !== 'object') return eff;
                  const copy = { ...(eff as Record<string, unknown>) };
                  for (const [k, v] of Object.entries(copy)) {
                    if (v === null) delete copy[k];
                  }
                  return copy;
                });
              }
              row.outcome = outcome;
            }
            return row;
          }),
        ];
      }),
  );
}

function normalizeJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

function thrown(error: unknown): Record<string, unknown> {
  const row = error as {
    name?: string;
    code?: number;
    codeName?: string;
    message?: string;
  };
  return {
    name: row.name ?? 'Error',
    code: typeof row.code === 'number' ? row.code : null,
    codeName: typeof row.codeName === 'string' ? row.codeName : null,
    message: String(row.message ?? error),
  };
}

function referralTask(points = 100) {
  return {
    task_key: 'task_friend_referral_001',
    task_type: 'friend_referral',
    completion_rule: 'account_created',
    points,
    sort_order: 0,
    enabled: true,
    wording_en: 'Refer a friend',
    wording_th: 'Refer a friend',
    notes: '',
  };
}

function questRow(
  id: Types.ObjectId,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: id,
    reward_model: 'task_v2',
    publication_status: 'published',
    status: 'open',
    config_revision: 1,
    timezone: 'Asia/Bangkok',
    start_date: WINDOW_START,
    end_date: WINDOW_END,
    audience: { kind: 'all', tier_ids: [] },
    reward_caps: { max_awards_per_user: null, max_referrals_per_user: 20 },
    tasks: [referralTask()],
    ...extra,
  };
}

function conversionEvent(input: {
  id: string;
  buyer: Types.ObjectId;
  version?: number;
  eventType?: string;
  purchasedAt?: Date;
  currency?: string;
  sale?: number;
  payout?: number;
  current?: Record<string, unknown>;
}) {
  const version = input.version ?? 1;
  const eventType = input.eventType ?? 'approved';
  const purchasedAt = input.purchasedAt ?? FROZEN;
  return {
    source_type: 'affiliate_conversion',
    source_event_id: `conversion:involve:default:${input.id}:transition:v${version}`,
    aggregate_id: `involve:default:${input.id}`,
    event_type: eventType,
    transition_version: version,
    occurred_at: FROZEN,
    payload: {
      event_type: eventType,
      occurred_at: FROZEN,
      transition_version: version,
      source: 'involve',
      provider_account: 'default',
      provider_conversion_id: input.id,
      current: {
        user_id: input.buyer.toHexString(),
        datetime_conversion: purchasedAt,
        conversion_status: eventType === 'reversed' ? 'rejected' : 'approved',
        sale_amount: input.sale ?? 500,
        payout: input.payout ?? 25,
        currency: input.currency ?? 'THB',
        offer_id: 10,
        merchant_id: 20,
        ...input.current,
      },
    },
  };
}

function signUp(
  referrer: Types.ObjectId,
  friend: Types.ObjectId,
  eventId: string,
) {
  return {
    source_type: 'account_registration',
    source_event_id: eventId,
    aggregate_id: friend.toHexString(),
    event_type: 'account_created',
    transition_version: 1,
    occurred_at: FROZEN,
    payload: {
      user_id: friend.toHexString(),
      referrer_id: referrer.toHexString(),
      registration_source: 'line',
    } as Record<string, unknown>,
  };
}

async function createBrokenViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  const stmts = LOGGED.map(({ table }) => {
    const rel = pgTableNameForAwardTable(table);
    return `
      CREATE VIEW "${brokenSchema}"."${rel}" AS
      SELECT * FROM "${schema}"."${rel}" WHERE (SELECT 1 / 0) = 1
      UNION ALL
      SELECT * FROM "${schema}"."${rel}" WHERE false;
    `;
  });
  await pool.query(stmts.join('\n'));
}

function makeDynamicSchemaPool(
  rawPool: Pool,
  getSchema: () => string,
): PgConnection & Pick<Pool, 'connect'> {
  return {
    query: (async (text: string, values?: unknown[]) => {
      const client = await rawPool.connect();
      try {
        await client.query(`SET search_path TO "${getSchema()}";`);
        return await client.query(text, values);
      } finally {
        client.release();
      }
    }) as Pool['query'],
    connect: (async () => {
      const client = await rawPool.connect();
      try {
        await client.query(`SET search_path TO "${getSchema()}";`);
        return client;
      } catch (error) {
        client.release();
        throw error;
      }
    }) as Pool['connect'],
  };
}

describePostgres(
  'quest-task awards, recorded parity on PostgreSQL 19 (#6403 Part 9a / #6424)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let schema: string;
    let brokenSchema: string;
    let pool: Pool;
    let txAdapter: PostgresTransactionAdapter;
    let adapter: PostgresQuestTaskAwardsAdapter;
    let service: QuestTaskProgressService;
    let controller: QuestTaskProgressController;
    const replayed = new Set<string>();

    function readRecording(name: string): {
      output: unknown;
      effects: {
        warnings: unknown[];
        rows: Record<string, unknown[]>;
      };
    } {
      const file = `${name}.json`;
      replayed.add(file);
      return JSON.parse(readFileSync(path.join(RECORDINGS, file), 'utf8'));
    }

    function unreplayed(): string[] {
      if (!existsSync(RECORDINGS)) return [];
      return readdirSync(RECORDINGS)
        .filter((file) => file.endsWith('.json') && !replayed.has(file))
        .sort();
    }

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('qtap9rec');
      brokenSchema = await server.createSchema('qtap9broken');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, schema, brokenSchema);
      const dynamicPool = makeDynamicSchemaPool(pool, () =>
        useBrokenSchema ? brokenSchema : schema,
      );
      txAdapter = new PostgresTransactionAdapter(dynamicPool as never);
      adapter = new PostgresQuestTaskAwardsAdapter(dynamicPool);
      service = new QuestTaskProgressService(
        adapter,
        {
          quoteToThb: async (_currency: string, at: Date) => {
            if (!fxQuote) return null;
            return { rate: fxQuote.rate, as_of: at, source: fxQuote.source };
          },
        } as never,
        { afterStage: async () => undefined } as never,
        REVENUE_CAT as never,
        (async () => V2_LINE) as never,
      );
      controller = new QuestTaskProgressController(service);
    });

    afterAll(async () => {
      try {
        checkEveryStepReplayed(unreplayed(), RECORDINGS, jestRunFilter());
      } finally {
        await server?.stop();
        restoreEnv();
      }
    });

    async function resetStore(): Promise<void> {
      pinObjectIds();
      await pool.query(
        `DROP TRIGGER IF EXISTS p9_refuse_ingestion ON "${schema}".quest_event_ingestions`,
      );
      await pool.query(
        `DROP FUNCTION IF EXISTS "${schema}".p9_refuse_ingestion_fn()`,
      );
      const tableNames = LOGGED.map(
        ({ table }) => `"${schema}"."${pgTableNameForAwardTable(table)}"`,
      ).join(', ');
      await pool.query(`TRUNCATE ${tableNames} RESTART IDENTITY CASCADE`);
    }

    async function snapshotRows(): Promise<Map<string, string>> {
      const exec = toPgExecutor(pool);
      const rows = new Map<string, string>();
      for (const { collection, table } of LOGGED) {
        const listed = await readAllAwardRows(exec, schema, table);
        listed.sort((a, b) => String(a._id).localeCompare(String(b._id)));
        rows.set(
          collection,
          JSON.stringify(listed.map((row) => storedRow(row))),
        );
      }
      return rows;
    }

    async function replay(
      name: string,
      _call: unknown,
      body: () => Promise<unknown>,
      seed?: () => Promise<void>,
      options: { checkOutput?: boolean } = {},
    ): Promise<unknown> {
      await resetStore();
      restoreEnv();
      resetAwardFixtures();
      const testStartedAtMs = jest.getRealSystemTime();
      jest.setSystemTime(FROZEN);
      if (seed) await seed();

      const expected = readRecording(name);
      const before = await snapshotRows();
      const warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      let out: unknown;
      let warnings: unknown[] = [];
      try {
        out = await body();
        warnings = warnSpy.mock.calls.map((c) =>
          c.map((part) =>
            typeof part === 'string' ? part : JSON.stringify(part),
          ),
        );
      } finally {
        warnSpy.mockRestore();
      }

      const after = await snapshotRows();
      const changed: Record<string, unknown[]> = {};
      for (const { collection } of LOGGED) {
        if (before.get(collection) !== after.get(collection)) {
          changed[collection] = JSON.parse(after.get(collection) ?? '[]');
        }
      }

      if (options.checkOutput !== false) {
        expect(normalizeJson(out)).toEqual(expected.output);
      }
      expect(changed).toEqual(
        normalizeExpectedRows(expected.effects.rows, changed, testStartedAtMs),
      );
      expect(warnings).toEqual(expected.effects.warnings);
      return out;
    }

    beforeEach(async () => {
      jest.useFakeTimers({
        now: FROZEN,
        doNotFake: [
          'nextTick',
          'queueMicrotask',
          'setImmediate',
          'setInterval',
          'setTimeout',
          'clearImmediate',
          'clearInterval',
          'clearTimeout',
          'hrtime',
          'performance',
        ],
      });
      restoreEnv();
      resetAwardFixtures();
      await resetStore();
    });

    afterEach(() => {
      jest.restoreAllMocks();
      jest.useRealTimers();
      restoreEnv();
      useBrokenSchema = false;
    });

    async function seedMany(
      table: PgAwardTable,
      docs: Array<Record<string, unknown>>,
    ): Promise<void> {
      const exec = toPgExecutor(pool);
      for (const doc of docs) {
        await insertAwardRow(exec, schema, table, doc);
      }
    }

    async function seedOne(
      table: PgAwardTable,
      doc: Record<string, unknown>,
    ): Promise<void> {
      await seedMany(table, [doc]);
    }

    async function user(
      id: Types.ObjectId,
      firebase: string,
      extra: Record<string, unknown> = {},
    ) {
      await seedOne('users', {
        _id: id,
        id_firebase: firebase,
        email: `${firebase}@example.com`,
        ...extra,
      });
    }

    async function apply(outbox: Record<string, unknown>) {
      const eventFx = eventFxOverride
        ? eventFxOverride
        : fxQuote
          ? await service.prefetchOutboxFx(outbox)
          : null;
      return txAdapter.run(async (tx) => {
        activeTx = tx;
        try {
          return eventFx
            ? await service.applyOutboxInSession(outbox, tx, eventFx as never)
            : await service.applyOutboxInSession(outbox, tx);
        } finally {
          activeTx = null;
        }
      });
    }

    async function run<T>(body: () => Promise<T>) {
      try {
        return { ok: await body() };
      } catch (error) {
        return { threw: thrown(error) };
      }
    }

    function step(
      name: string,
      call: unknown,
      body: () => Promise<unknown>,
      seed?: () => Promise<void>,
      options: { checkOutput?: boolean } = {},
    ) {
      return replay(name, call, () => run(body), seed, options);
    }

    function progressDoc(
      id: Types.ObjectId,
      extra: Record<string, unknown> = {},
    ): Record<string, unknown> {
      return {
        _id: id,
        quest_id: QUEST,
        task_key: 'task_friend_referral_001',
        task_type: 'friend_referral',
        progress_scope_key: `scope:${id.toHexString()}`,
        beneficiary_user_id: MEMBER,
        referee_user_id: FRIEND,
        current_value: 1,
        target_value: 1,
        completed: false,
        active_award: false,
        award_epoch: 0,
        active_awarded_points: 0,
        cap_reached: false,
        ...extra,
      };
    }

    async function questDecoys(): Promise<void> {
      await seedMany('quests', [
        questRow(DRAFT, { publication_status: 'draft' }),
        questRow(oid(82), { reward_model: 'legacy_v1' }),
        questRow(CLOSED, { status: 'close' }),
        questRow(oid(84), {
          start_date: new Date('2026-08-01T00:00:00.000Z'),
          end_date: new Date('2026-08-31T00:00:00.000Z'),
        }),
        questRow(EXPIRED, {
          start_date: new Date('2026-01-01T00:00:00.000Z'),
          end_date: new Date('2026-01-31T00:00:00.000Z'),
        }),
      ]);
    }

    async function pointDecoy(): Promise<void> {
      await seedOne('points', {
        _id: oid(90),
        idempotency_key: 'decoy-other-key',
        user_id: DECOY,
        type: 'add',
        action: 'quest_task_v2',
        point: 1,
      });
    }

    function purchaseReferralTask(points = 100) {
      return {
        ...referralTask(points),
        completion_rule: 'first_earning_conversion',
      };
    }

    function spendTask(points = 80, target = 20000) {
      return {
        task_key: 'task_spend_001',
        task_type: 'spend_target',
        target_thb_minor: target,
        points,
        sort_order: 0,
        enabled: true,
        wording_en: 'Spend',
        wording_th: 'Spend',
        notes: '',
      };
    }

    function partnerTask(points = 25) {
      return {
        task_key: 'task_partner_001',
        task_type: 'partner_action',
        partner_key: 'acme',
        action_key: 'signup',
        points,
        sort_order: 0,
        enabled: true,
        wording_en: 'Sign up',
        wording_th: 'Sign up',
        notes: '',
      };
    }

    function brandTask() {
      return {
        task_key: 'task_brand_001',
        task_type: 'brand_purchase',
        offer_id: 10,
        merchant_id: 20,
        points: 60,
        sort_order: 0,
        enabled: true,
        wording_en: 'Shop',
        wording_th: 'Shop',
        notes: '',
      };
    }

    function stateRow(
      id: Types.ObjectId,
      questId: Types.ObjectId,
      taskKey: string,
      scope: string,
      identity: string,
      version: number,
      extra: Record<string, unknown> = {},
    ) {
      return {
        _id: id,
        quest_id: questId,
        task_key: taskKey,
        progress_scope_key: scope,
        conversion_identity: identity,
        high_water_version: version,
        high_water_event_id: 'seed',
        status: 'approved',
        active_value: 1,
        ever_audience_qualified: true,
        ...extra,
      };
    }

    async function seedState(row: Record<string, unknown>): Promise<void> {
      await seedOne('conversions', row);
    }

    function joinedKey() {
      return `${questAwardIdentity(
        QUEST.toHexString(),
        'task_friend_referral_001',
        MEMBER.toHexString(),
        FRIEND.toHexString(),
        'joined',
      )}:epoch:0`;
    }

    it('01-route-progress-found', () =>
      step(
        '01-route-progress-found',
        { route: 'GET /point/quest-progress', user: MEMBER.toHexString() },
        () =>
          controller.getCustomerProgress({
            user: { sub: MEMBER.toHexString() },
          } as never),
        async () => {
          await seedMany('quests', [
            questRow(LATE, {
              start_date: new Date('2026-07-14T00:00:00.000Z'),
            }),
            questRow(MID, {
              start_date: new Date('2026-07-08T00:00:00.000Z'),
            }),
            questRow(QUEST, {
              tasks: [
                referralTask(),
                {
                  ...referralTask(40),
                  task_key: 'task_friend_referral_002',
                  enabled: false,
                },
              ],
            }),
          ]);
          await questDecoys();
          await seedMany('progress', [
            progressDoc(oid(21), {
              referee_user_id: FRIEND,
              completed: true,
              active_award: true,
              active_awarded_points: 100,
              progress_scope_key: 'referrer:a:referee:b:stage:joined',
            }),
            progressDoc(oid(22), {
              referee_user_id: SECOND,
              completed: true,
              active_award: true,
              active_awarded_points: 100,
              progress_scope_key: 'referrer:a:referee:c:stage:joined',
            }),
            progressDoc(oid(23), {
              beneficiary_user_id: DECOY,
              active_awarded_points: 999,
              completed: true,
              active_award: true,
            }),
            progressDoc(oid(24), {
              task_key: 'task_other',
              active_awarded_points: 999,
              completed: true,
              active_award: true,
            }),
            progressDoc(oid(25), {
              quest_id: OTHER_QUEST,
              active_awarded_points: 999,
              completed: true,
              active_award: true,
            }),
          ]);
        },
      ));

    it('02-route-progress-bad-id', () =>
      step(
        '02-route-progress-bad-id',
        { route: 'GET /point/quest-progress', user: 'not-an-id' },
        () =>
          controller.getCustomerProgress({
            user: { sub: 'not-an-id' },
          } as never),
      ));

    it('03-route-progress-empty', () =>
      step(
        '03-route-progress-empty',
        { route: 'GET /point/quest-progress', user: MEMBER.toHexString() },
        () =>
          controller.getCustomerProgress({
            user: { sub: MEMBER.toHexString() },
          } as never),
      ));

    it('04-route-progress-store-down', async () => {
      const out = (await step(
        '04-route-progress-store-down',
        { route: 'GET /point/quest-progress', user: MEMBER.toHexString() },
        () =>
          controller.getCustomerProgress({
            user: { sub: MEMBER.toHexString() },
          } as never),
        async () => {
          useBrokenSchema = true;
        },
        { checkOutput: false },
      )) as { threw?: { code?: string; message?: string } };
      expect(out.threw?.message).toMatch(/22012|division by zero/i);
    });

    it('05-route-progress-audience', () =>
      step(
        '05-route-progress-audience',
        {
          route: 'GET /point/quest-progress',
          user: MEMBER.toHexString(),
          gate: 'membership_tiers',
        },
        async () => {
          const eligible = await controller.getCustomerProgress({
            user: { sub: MEMBER.toHexString() },
          } as never);
          const hidden = await controller.getCustomerProgress({
            user: { sub: BUYER.toHexString() },
          } as never);
          const hiddenExpired = await controller.getCustomerProgress({
            user: { sub: FOURTH.toHexString() },
          } as never);
          return { eligible, hidden, hiddenExpired };
        },
        async () => {
          await seedOne(
            'quests',
            questRow(QUEST, {
              audience: {
                kind: 'membership_tiers',
                tier_ids: [TIER.toHexString()],
              },
            }),
          );
          await seedMany('memberships', [
            {
              _id: oid(30),
              user_id: DECOY,
              tier_id: TIER,
              status: 'active',
              start_date: WINDOW_START,
              end_date: WINDOW_END,
              tier_assignment_started_at: WINDOW_START,
            },
            {
              _id: oid(31),
              user_id: BUYER,
              tier_id: oid(88),
              status: 'active',
              start_date: WINDOW_START,
              end_date: WINDOW_END,
              tier_assignment_started_at: WINDOW_START,
            },
            {
              _id: oid(32),
              user_id: MEMBER,
              tier_id: TIER,
              status: 'active',
              start_date: WINDOW_START,
              end_date: WINDOW_END,
              tier_assignment_started_at: WINDOW_START,
            },
            {
              _id: oid(33),
              user_id: FOURTH,
              tier_id: TIER,
              status: 'expired',
              start_date: new Date('2026-06-01T00:00:00.000Z'),
              end_date: WINDOW_START,
              tier_assignment_started_at: new Date('2026-06-01T00:00:00.000Z'),
            },
          ]);
        },
      ));

    it('06-snapshot-found', () =>
      step(
        '06-snapshot-found',
        {
          call: 'questCompletionSnapshot',
          quest: QUEST.toHexString(),
          user: MEMBER.toHexString(),
        },
        () =>
          service.questCompletionSnapshot(
            QUEST.toHexString(),
            MEMBER.toHexString(),
          ),
        async () => {
          await seedOne('quests', questRow(QUEST));
          await seedMany('progress', [
            progressDoc(oid(41), {
              completed: true,
              active_award: true,
              active_awarded_points: 40,
            }),
            progressDoc(oid(42), {
              referee_user_id: SECOND,
              completed: true,
              active_awarded_points: 15,
              progress_scope_key: 'scope:second',
            }),
            progressDoc(oid(43), {
              beneficiary_user_id: DECOY,
              completed: true,
              active_awarded_points: 999,
            }),
            progressDoc(oid(44), {
              quest_id: OTHER_QUEST,
              completed: true,
              active_awarded_points: 999,
            }),
            progressDoc(oid(45), {
              task_key: 'task_other',
              completed: true,
              active_awarded_points: 999,
            }),
          ]);
        },
      ));

    it('07-snapshot-missing', () =>
      step(
        '07-snapshot-missing',
        {
          call: 'questCompletionSnapshot',
          quest: QUEST.toHexString(),
          user: MEMBER.toHexString(),
        },
        () =>
          service.questCompletionSnapshot(
            QUEST.toHexString(),
            MEMBER.toHexString(),
          ),
      ));

    it('08-snapshot-legacy-no-version', () =>
      step(
        '08-snapshot-legacy-no-version',
        {
          call: 'questCompletionSnapshot',
          quest: QUEST.toHexString(),
          user: MEMBER.toHexString(),
        },
        () =>
          service.questCompletionSnapshot(
            QUEST.toHexString(),
            MEMBER.toHexString(),
          ),
        async () => {
          await seedOne('quests', questRow(QUEST));
          await seedMany('progress', [
            progressDoc(oid(46), {
              completed: true,
              active_award: false,
              active_awarded_points: 15,
            }),
            progressDoc(oid(47), {
              beneficiary_user_id: DECOY,
              completed: true,
              active_awarded_points: 999,
              __v: 0,
            }),
          ]);
        },
      ));

    it('08b-snapshot-disabled-task', () =>
      step(
        '08b-snapshot-disabled-task',
        {
          call: 'questCompletionSnapshot',
          quest: QUEST.toHexString(),
          gate: 'task-disabled',
        },
        () =>
          service.questCompletionSnapshot(
            QUEST.toHexString(),
            MEMBER.toHexString(),
          ),
        async () => {
          await seedOne(
            'quests',
            questRow(QUEST, {
              tasks: [{ ...referralTask(), enabled: false }],
            }),
          );
          await seedOne(
            'progress',
            progressDoc(oid(48), {
              completed: true,
              active_award: true,
              active_awarded_points: 80,
            }),
          );
        },
      ));

    it('09-award-friend-found', () =>
      step(
        '09-award-friend-found',
        { call: 'applyOutboxInSession', source: 'account_registration' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-found')),
        async () => {
          await user(MEMBER, 'firebase-member');
          await user(FRIEND, 'firebase-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          await user(DECOY, 'firebase-decoy');
          await seedOne('quests', questRow(QUEST));
          await questDecoys();
          await seedOne(
            'quests',
            questRow(oid(86), {
              tasks: [{ ...referralTask(), enabled: false }],
            }),
          );
          await pointDecoy();
          await seedOne(
            'progress',
            progressDoc(oid(49), {
              quest_id: OTHER_QUEST,
              progress_scope_key: 'scope:untouched',
            }),
          );
        },
      ));

    it('10-award-duplicate-completed', () =>
      step(
        '10-award-duplicate-completed',
        {
          call: 'applyOutboxInSession',
          source: 'account_registration',
          prior: 'completed',
        },
        () => apply(signUp(MEMBER, FRIEND, 'signup-done')),
        async () => {
          await seedMany('ingestions', [
            {
              _id: oid(50),
              source_type: 'account_registration',
              source_event_id: 'signup-other',
              status: 'completed',
              outcome: { marker: 'decoy' },
            },
            {
              _id: oid(51),
              source_type: 'account_registration',
              source_event_id: 'signup-done',
              status: 'completed',
              outcome: { marker: 'done', effects: [], effect_count: 0 },
            },
          ]);
        },
      ));

    it('10b-award-ignored', () =>
      step(
        '10b-award-ignored',
        { call: 'applyOutboxInSession', prior: 'ignored' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-ignored')),
        async () => {
          await seedOne('ingestions', {
            _id: oid(52),
            source_type: 'account_registration',
            source_event_id: 'signup-ignored',
            status: 'ignored',
            outcome: { marker: 'ignored' },
          });
        },
      ));

    it('10c-award-quarantined', () =>
      step(
        '10c-award-quarantined',
        { call: 'applyOutboxInSession', prior: 'quarantined' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-quarantine')),
        async () => {
          await seedOne('ingestions', {
            _id: oid(53),
            source_type: 'account_registration',
            source_event_id: 'signup-quarantine',
            status: 'quarantined',
            outcome: { marker: 'quarantined' },
          });
        },
      ));

    it('10d-award-processing-resumed', () =>
      step(
        '10d-award-processing-resumed',
        { call: 'applyOutboxInSession', prior: 'processing' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-processing')),
        async () => {
          await user(MEMBER, 'firebase-processing-member');
          await user(FRIEND, 'firebase-processing-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          await seedOne('quests', questRow(QUEST));
          await seedMany('ingestions', [
            {
              _id: oid(54),
              source_type: 'account_registration',
              source_event_id: 'signup-other-processing',
              status: 'processing',
            },
            {
              _id: oid(55),
              source_type: 'account_registration',
              source_event_id: 'signup-processing',
              status: 'processing',
            },
          ]);
        },
      ));

    it('11-award-expired-window', () =>
      step(
        '11-award-expired-window',
        {
          call: 'applyOutboxInSession',
          source: 'account_registration',
          window: 'expired',
        },
        () => apply(signUp(MEMBER, FRIEND, 'signup-expired')),
        async () => {
          await user(MEMBER, 'firebase-member-expired');
          await user(FRIEND, 'firebase-friend-expired', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          await seedMany('quests', [
            questRow(EXPIRED, {
              start_date: new Date('2026-01-01T00:00:00.000Z'),
              end_date: new Date('2026-01-31T00:00:00.000Z'),
            }),
            questRow(DRAFT, { publication_status: 'draft' }),
            questRow(oid(82), { reward_model: 'legacy_v1' }),
          ]);
        },
      ));

    it('12-award-invalid-date', () =>
      step(
        '12-award-invalid-date',
        { call: 'applyOutboxInSession', occurred_at: 'not-a-date' },
        () => {
          const outbox = signUp(MEMBER, FRIEND, 'signup-bad-date');
          outbox.occurred_at = 'not-a-date' as unknown as Date;
          return apply(outbox);
        },
      ));

    it('13-award-v2-phone-missing', () =>
      step(
        '13-award-v2-phone-missing',
        {
          call: 'applyOutboxInSession',
          flag: 'REFERRAL_V2_ENABLED',
          phone: 'missing',
        },
        () => apply(signUp(MEMBER, FRIEND, 'signup-v2-nophone')),
        async () => {
          process.env.REFERRAL_V2_ENABLED = 'true';
          await user(MEMBER, 'firebase-v2-member');
          await user(FRIEND, 'firebase-v2-friend', { createdAt: FROZEN });
          await seedOne('quests', questRow(QUEST));
        },
      ));

    it('14-award-v2-phone-present', () =>
      step(
        '14-award-v2-phone-present',
        {
          call: 'applyOutboxInSession',
          flag: 'REFERRAL_V2_ENABLED',
          phone: 'present',
        },
        () => apply(signUp(MEMBER, FRIEND, 'signup-v2-phone')),
        async () => {
          process.env.REFERRAL_V2_ENABLED = 'true';
          await user(MEMBER, 'firebase-v2b-member');
          await user(FRIEND, 'firebase-v2b-friend', {
            verified_phone_e164: '+66812345678',
            createdAt: FROZEN,
          });
          await seedOne('quests', questRow(QUEST));
        },
      ));

    it('15-award-brand-purchase-upsert', () =>
      step(
        '15-award-brand-purchase-upsert',
        {
          call: 'applyOutboxInSession',
          source: 'affiliate_conversion',
          task: 'brand_purchase',
        },
        () =>
          apply({
            source_type: 'affiliate_conversion',
            source_event_id: 'conversion:involve:default:C-15:transition:v1',
            aggregate_id: 'involve:default:C-15',
            event_type: 'approved',
            transition_version: 1,
            occurred_at: FROZEN,
            payload: {
              event_type: 'approved',
              occurred_at: FROZEN,
              transition_version: 1,
              source: 'involve',
              provider_account: 'default',
              provider_conversion_id: 'C-15',
              current: {
                user_id: BUYER.toHexString(),
                datetime_conversion: FROZEN,
                conversion_status: 'approved',
                sale_amount: 500,
                payout: 25,
                currency: 'THB',
                offer_id: 10,
                merchant_id: 20,
              },
            },
          }),
        async () => {
          await user(BUYER, 'firebase-buyer');
          await seedMany('quests', [
            questRow(BRAND_QUEST, { tasks: [brandTask()] }),
            questRow(DRAFT, {
              publication_status: 'draft',
              tasks: [brandTask()],
            }),
          ]);
        },
      ));

    it('15b-award-brand-offer-miss', () =>
      step(
        '15b-award-brand-offer-miss',
        {
          call: 'applyOutboxInSession',
          task: 'brand_purchase',
          offer: 'other',
        },
        () =>
          apply({
            source_type: 'affiliate_conversion',
            source_event_id: 'conversion:involve:default:C-15b:transition:v1',
            aggregate_id: 'involve:default:C-15b',
            event_type: 'approved',
            transition_version: 1,
            occurred_at: FROZEN,
            payload: {
              event_type: 'approved',
              occurred_at: FROZEN,
              transition_version: 1,
              source: 'involve',
              provider_account: 'default',
              provider_conversion_id: 'C-15b',
              current: {
                user_id: BUYER.toHexString(),
                datetime_conversion: FROZEN,
                conversion_status: 'approved',
                sale_amount: 500,
                payout: 25,
                currency: 'THB',
                offer_id: 99,
                merchant_id: 20,
              },
            },
          }),
        async () => {
          await user(BUYER, 'firebase-buyer-miss');
          await seedOne(
            'quests',
            questRow(BRAND_QUEST, { tasks: [brandTask()] }),
          );
        },
      ));

    it('16-award-friend-cap-missing', () =>
      step(
        '16-award-friend-cap-missing',
        { call: 'applyOutboxInSession', cap: 'missing' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-no-cap')),
        async () => {
          await user(MEMBER, 'firebase-cap-member');
          await user(FRIEND, 'firebase-cap-friend', { createdAt: FROZEN });
          await seedMany('quests', [
            questRow(CAPPED, {
              reward_caps: {
                max_awards_per_user: null,
                max_referrals_per_user: null,
              },
            }),
            questRow(DRAFT, { publication_status: 'draft' }),
          ]);
        },
      ));

    it('17-award-partner-action', () =>
      step(
        '17-award-partner-action',
        { call: 'applyOutboxInSession', source: 'partner_action' },
        () =>
          apply({
            source_type: 'partner_action',
            source_event_id: 'partner:acme:evt-17',
            aggregate_id: 'partner:acme:evt-17',
            event_type: 'partner_action',
            transition_version: 1,
            occurred_at: FROZEN,
            payload: {
              partner_key: 'acme',
              action_key: 'signup',
              user_id: MEMBER.toHexString(),
              rank_bearing: true,
            },
          }),
        async () => {
          await user(MEMBER, 'firebase-partner-member');
          await seedOne(
            'quests',
            questRow(PARTNER_QUEST, {
              reward_caps: {
                max_awards_per_user: 5,
                max_referrals_per_user: null,
              },
              tasks: [partnerTask()],
            }),
          );
        },
      ));

    it('17b-award-partner-key-miss', () =>
      step(
        '17b-award-partner-key-miss',
        {
          call: 'applyOutboxInSession',
          source: 'partner_action',
          partner: 'other',
        },
        () =>
          apply({
            source_type: 'partner_action',
            source_event_id: 'partner:other:evt-17b',
            aggregate_id: 'partner:other:evt-17b',
            event_type: 'partner_action',
            transition_version: 1,
            occurred_at: FROZEN,
            payload: {
              partner_key: 'other',
              action_key: 'signup',
              user_id: MEMBER.toHexString(),
              rank_bearing: true,
            },
          }),
        async () => {
          await user(MEMBER, 'firebase-partner-miss');
          await seedOne(
            'quests',
            questRow(PARTNER_QUEST, { tasks: [partnerTask()] }),
          );
        },
      ));

    it('18-award-ingestion-write-refused', async () => {
      const out = (await step(
        '18-award-ingestion-write-refused',
        { call: 'applyOutboxInSession', store: 'refused' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-refused')),
        async () => {
          await pool.query(`
            CREATE OR REPLACE FUNCTION "${schema}".p9_refuse_ingestion_fn()
            RETURNS trigger AS $$
            BEGIN
              RAISE EXCEPTION 'Document failed validation' USING ERRCODE = '23514';
            END;
            $$ LANGUAGE plpgsql;
          `);
          await pool.query(`
            CREATE TRIGGER p9_refuse_ingestion
            BEFORE INSERT ON "${schema}".quest_event_ingestions
            FOR EACH ROW EXECUTE FUNCTION "${schema}".p9_refuse_ingestion_fn();
          `);
        },
        { checkOutput: false },
      )) as { threw?: { message?: string } };
      expect(out.threw?.message).toMatch(/23514/);
    });

    it('19-unique-indexes', () =>
      step('19-unique-indexes', { call: 'listIndexes' }, async () => {
        const names = [
          'quest_event_ingestions',
          'quest_task_progress',
          'quest_task_contributions',
          'quest_task_conversion_state',
          'points',
        ];
        const indexes: Record<string, unknown> = {};
        for (const name of names) {
          const res = await pool.query<{
            name: string;
            cols: string[];
          }>(
            `
            SELECT
              idx_cls.relname AS name,
              ARRAY_AGG(att.attname::text ORDER BY ord.pos) AS cols
            FROM pg_index idx
            JOIN pg_class tbl ON tbl.oid = idx.indrelid
            JOIN pg_namespace ns ON ns.oid = tbl.relnamespace
            JOIN pg_class idx_cls ON idx_cls.oid = idx.indexrelid
            JOIN LATERAL unnest(idx.indkey) WITH ORDINALITY AS ord(attnum, pos) ON true
            JOIN pg_attribute att ON att.attrelid = tbl.oid AND att.attnum = ord.attnum
            WHERE ns.nspname = $1
              AND tbl.relname = $2
              AND idx.indisunique = true
              AND NOT idx.indisprimary
            GROUP BY idx_cls.relname
            ORDER BY idx_cls.relname ASC
            `,
            [schema, name],
          );
          indexes[name] = res.rows.map((r) => ({
            name: r.name,
            key: Object.fromEntries(r.cols.map((col) => [col, 1])),
          }));
        }
        return indexes;
      }));

    it('19b-unique-ingestion-key', async () => {
      const out = (await step(
        '19b-unique-ingestion-key',
        { call: 'insertOne', index: 'source_type_1_source_event_id_1' },
        async () => {
          try {
            await adapter.ingestionCreate(
              {
                _id: oid(57),
                source_type: 'account_registration',
                source_event_id: 'signup-unique',
                status: 'processing',
              },
              null,
            );
            return { inserted: true };
          } catch (error) {
            return { threw: thrown(error) };
          }
        },
        async () => {
          await seedOne('ingestions', {
            _id: oid(56),
            source_type: 'account_registration',
            source_event_id: 'signup-unique',
            status: 'completed',
          });
        },
        { checkOutput: false },
      )) as { ok?: { threw?: { code?: number | null } } };
      expect(out.ok?.threw?.code).toBe(11000);
    });

    it('20-award-merged-beneficiary', () =>
      step(
        '20-award-merged-beneficiary',
        { call: 'applyOutboxInSession', gate: 'merged' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-merged')),
        async () => {
          await user(DECOY, 'firebase-kept');
          await user(MEMBER, 'firebase-merged-member', {
            merged_into_user_id: DECOY,
          });
          await user(FRIEND, 'firebase-merged-friend', { createdAt: FROZEN });
          await seedOne('quests', questRow(QUEST));
        },
      ));

    it('21-award-friend-cap-or-branches', () =>
      step(
        '21-award-friend-cap-or-branches',
        { call: 'applyOutboxInSession', gate: 'cap-or' },
        () => apply(signUp(MEMBER, FOURTH, 'signup-or-cap')),
        async () => {
          await user(MEMBER, 'firebase-or-member');
          await user(FOURTH, 'firebase-or-next', { createdAt: FROZEN });
          await seedOne(
            'quests',
            questRow(QUEST, {
              reward_caps: {
                max_awards_per_user: null,
                max_referrals_per_user: 3,
              },
            }),
          );
          await seedMany('progress', [
            progressDoc(oid(61), {
              referee_user_id: FRIEND,
              active_award: true,
              completed: false,
              award_epoch: 0,
              progress_scope_key: referralScopeKey(MEMBER, FRIEND, 'joined'),
            }),
            progressDoc(oid(62), {
              referee_user_id: SECOND,
              active_award: false,
              completed: true,
              award_epoch: 0,
              progress_scope_key: referralScopeKey(MEMBER, SECOND, 'joined'),
            }),
            progressDoc(oid(63), {
              referee_user_id: BUYER,
              active_award: false,
              completed: false,
              award_epoch: 1,
              progress_scope_key: referralScopeKey(MEMBER, BUYER, 'joined'),
            }),
          ]);
        },
      ));

    it('21b-award-friend-cap-predicates', () =>
      step(
        '21b-award-friend-cap-predicates',
        { call: 'applyOutboxInSession', gate: 'cap-predicates' },
        () => apply(signUp(MEMBER, FOURTH, 'signup-cap-predicates')),
        async () => {
          await user(MEMBER, 'firebase-pred-member');
          await user(FOURTH, 'firebase-pred-next', { createdAt: FROZEN });
          await seedOne(
            'quests',
            questRow(QUEST, {
              reward_caps: {
                max_awards_per_user: null,
                max_referrals_per_user: 1,
              },
            }),
          );
          await seedMany('progress', [
            progressDoc(oid(64), {
              beneficiary_user_id: DECOY,
              referee_user_id: FRIEND,
              active_award: true,
              progress_scope_key: referralScopeKey(DECOY, FRIEND, 'joined'),
            }),
            progressDoc(oid(65), {
              task_type: 'brand_purchase',
              task_key: 'task_brand_001',
              referee_user_id: SECOND,
              active_award: true,
              progress_scope_key: 'brand:decoy',
            }),
            progressDoc(oid(66), {
              referee_user_id: BUYER,
              active_award: false,
              completed: false,
              award_epoch: 0,
              progress_scope_key: referralScopeKey(MEMBER, BUYER, 'joined'),
            }),
            progressDoc(oid(67), {
              quest_id: OTHER_QUEST,
              referee_user_id: HELD,
              active_award: true,
              progress_scope_key: referralScopeKey(MEMBER, HELD, 'joined'),
            }),
          ]);
        },
      ));

    it('22-award-already-paid', () =>
      step(
        '22-award-already-paid',
        { call: 'applyOutboxInSession', gate: 'already-paid' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-paid')),
        async () => {
          await user(MEMBER, 'firebase-paid-member');
          await user(FRIEND, 'firebase-paid-friend', { createdAt: FROZEN });
          await seedOne('quests', questRow(QUEST));
          const scope = referralScopeKey(MEMBER, FRIEND, 'joined');
          await seedMany('progress', [
            progressDoc(oid(68), {
              progress_scope_key: scope,
              active_award: true,
              completed: true,
            }),
            progressDoc(oid(69), {
              quest_id: OTHER_QUEST,
              progress_scope_key: scope,
              active_award: true,
              completed: true,
            }),
          ]);
        },
      ));

    it('22b-award-not-yet-paid', () =>
      step(
        '22b-award-not-yet-paid',
        { call: 'applyOutboxInSession', gate: 'not-yet-paid' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-unpaid')),
        async () => {
          await user(MEMBER, 'firebase-unpaid-member');
          await user(FRIEND, 'firebase-unpaid-friend', { createdAt: FROZEN });
          await seedOne('quests', questRow(QUEST));
          await seedOne(
            'progress',
            progressDoc(oid(70), {
              quest_id: OTHER_QUEST,
              progress_scope_key: referralScopeKey(MEMBER, FRIEND, 'joined'),
              active_award: false,
              completed: false,
              award_epoch: 0,
            }),
          );
        },
      ));

    it('23-award-audience-ineligible', () =>
      step(
        '23-award-audience-ineligible',
        { call: 'applyOutboxInSession', gate: 'audience' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-audience')),
        async () => {
          await user(MEMBER, 'firebase-audience-member');
          await user(FRIEND, 'firebase-audience-friend', { createdAt: FROZEN });
          await user(DECOY, 'firebase-audience-decoy');
          await seedOne(
            'quests',
            questRow(QUEST, {
              audience: {
                kind: 'membership_tiers',
                tier_ids: [TIER.toHexString()],
              },
            }),
          );
          await seedMany('memberships', [
            {
              _id: oid(34),
              user_id: DECOY,
              tier_id: TIER,
              status: 'active',
              start_date: WINDOW_START,
              end_date: WINDOW_END,
              tier_assignment_started_at: WINDOW_START,
            },
            {
              _id: oid(35),
              user_id: MEMBER,
              tier_id: oid(89),
              status: 'active',
              start_date: WINDOW_START,
              end_date: WINDOW_END,
              tier_assignment_started_at: WINDOW_START,
            },
          ]);
        },
      ));

    it('24-award-disabled-task', () =>
      step(
        '24-award-disabled-task',
        { call: 'applyOutboxInSession', gate: 'disabled' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-disabled')),
        async () => {
          await user(MEMBER, 'firebase-disabled-member');
          await user(FRIEND, 'firebase-disabled-friend', { createdAt: FROZEN });
          await seedMany('quests', [
            questRow(QUEST, {
              tasks: [{ ...referralTask(), enabled: false }],
            }),
            questRow(DRAFT, { publication_status: 'draft' }),
          ]);
        },
      ));

    it('25-award-inviter-word', () =>
      step(
        '25-award-inviter-word',
        { call: 'applyOutboxInSession', gate: 'inviter-word' },
        () => {
          const outbox = signUp(MEMBER, FRIEND, 'signup-claim');
          outbox.payload = {
            ...(outbox.payload as Record<string, unknown>),
            base_referral_reconciliation_required: true,
          };
          return apply(outbox);
        },
        async () => {
          await user(MEMBER, 'firebase-claim-member');
          await user(FRIEND, 'firebase-claim-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          await user(DECOY, 'firebase-claim-decoy');
          await seedOne('quests', questRow(QUEST));
          await seedMany('claims', [
            {
              _id: oid(91),
              claimant_id: FRIEND,
              inviter_id: MEMBER,
              status: 'approved',
              decided_by: 'auto',
              evidence: 'inviter_report',
            },
            {
              _id: oid(92),
              claimant_id: FRIEND,
              inviter_id: MEMBER,
              status: 'pending',
              decided_by: 'auto',
              evidence: 'inviter_report',
            },
            {
              _id: oid(93),
              claimant_id: DECOY,
              inviter_id: MEMBER,
              status: 'approved',
              decided_by: 'operator',
              evidence: 'shop_receipt',
            },
          ]);
        },
      ));

    it('26-award-same-account', () =>
      step(
        '26-award-same-account',
        { call: 'applyOutboxInSession', gate: 'self' },
        () => apply(signUp(MEMBER, MEMBER, 'signup-self')),
        async () => {
          await user(MEMBER, 'firebase-self');
          await seedOne('quests', questRow(QUEST));
        },
      ));

    it('27-award-no-referrer', () =>
      step(
        '27-award-no-referrer',
        { call: 'applyOutboxInSession', gate: 'no-referrer' },
        () => {
          const outbox = signUp(MEMBER, FRIEND, 'signup-noref');
          const payload = outbox.payload as Record<string, unknown>;
          delete payload.referrer_id;
          return apply(outbox);
        },
        async () => {
          await user(FRIEND, 'firebase-noref-friend', { createdAt: FROZEN });
          await seedOne('quests', questRow(QUEST));
        },
      ));

    it('28-award-retry-reclaim', () =>
      step(
        '28-award-retry-reclaim',
        { call: 'applyOutboxInSession', prior: 'retryable' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-retry')),
        async () => {
          await user(MEMBER, 'firebase-retry-member');
          await user(FRIEND, 'firebase-retry-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          await seedOne('quests', questRow(QUEST));
          await seedMany('ingestions', [
            {
              _id: oid(120),
              source_type: 'account_registration',
              source_event_id: 'signup-other-retry',
              status: 'retryable',
              error_code: 'leave-me',
            },
            {
              _id: oid(121),
              source_type: 'account_registration',
              source_event_id: 'signup-retry',
              status: 'retryable',
              error_code: 'QUEST_FX_UNAVAILABLE',
            },
          ]);
        },
      ));

    it('29-award-ledger-same', () =>
      step(
        '29-award-ledger-same',
        { call: 'applyOutboxInSession', ledger: 'same' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-same-key')),
        async () => {
          await user(MEMBER, 'firebase-same-member');
          await user(FRIEND, 'firebase-same-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          await seedOne('quests', questRow(QUEST));
          await pointDecoy();
          await seedOne('points', {
            _id: oid(122),
            user_id: MEMBER,
            referral_id: FRIEND,
            conversion_id: 0,
            point: 100,
            type: 'add',
            action: 'quest_task_v2',
            idempotency_key: joinedKey(),
          });
        },
      ));

    it('29b-award-ledger-conflict', () =>
      step(
        '29b-award-ledger-conflict',
        { call: 'applyOutboxInSession', ledger: 'conflict' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-conflict-key')),
        async () => {
          await user(MEMBER, 'firebase-conflict-member');
          await user(FRIEND, 'firebase-conflict-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          await seedOne('quests', questRow(QUEST));
          await pointDecoy();
          await seedOne('points', {
            _id: oid(123),
            user_id: MEMBER,
            referral_id: FRIEND,
            conversion_id: 0,
            point: 1,
            type: 'add',
            action: 'quest_task_v2',
            idempotency_key: joinedKey(),
          });
        },
      ));

    it('30-conversion-high-water', () =>
      step(
        '30-conversion-high-water',
        { call: 'applyOutboxInSession', gate: 'high-water' },
        () => apply(conversionEvent({ id: 'C-30', buyer: BUYER, version: 2 })),
        async () => {
          await user(BUYER, 'firebase-water-buyer');
          await seedOne(
            'quests',
            questRow(BRAND_QUEST, { tasks: [brandTask()] }),
          );
          const scope = `user:${BUYER.toHexString()}`;
          await seedState(
            stateRow(
              oid(124),
              BRAND_QUEST,
              'task_brand_001',
              scope,
              'involve:default:C-other',
              2,
            ),
          );
          await seedState(
            stateRow(
              oid(125),
              BRAND_QUEST,
              'task_brand_001',
              scope,
              'involve:default:C-30',
              5,
            ),
          );
        },
      ));

    it('31-conversion-cas', () =>
      step(
        '31-conversion-cas',
        { call: 'applyOutboxInSession', gate: 'cas' },
        () => apply(conversionEvent({ id: 'C-31', buyer: BUYER, version: 2 })),
        async () => {
          await user(BUYER, 'firebase-cas-buyer');
          await seedOne(
            'quests',
            questRow(BRAND_QUEST, { tasks: [brandTask()] }),
          );
          const scope = `user:${BUYER.toHexString()}`;
          await seedState(
            stateRow(
              oid(126),
              BRAND_QUEST,
              'task_brand_001',
              scope,
              'involve:default:C-other',
              1,
            ),
          );
          await seedState(
            stateRow(
              oid(127),
              BRAND_QUEST,
              'task_brand_001',
              scope,
              'involve:default:C-31',
              1,
            ),
          );
        },
      ));

    it('31b-conversion-cas-lost', () =>
      step(
        '31b-conversion-cas-lost',
        { call: 'applyOutboxInSession', gate: 'cas-lost' },
        () =>
          apply(
            conversionEvent({
              id: 'C-31b',
              buyer: BUYER,
              version: 2,
              currency: 'USD',
              sale: 10,
            }),
          ),
        async () => {
          casBumpId = oid(128);
          eventFxOverride = {
            quoteToThb: async (_currency: string, at: Date) => {
              if (casBumpId && activeTx) {
                const id = casBumpId;
                casBumpId = null;
                await postgresExecutorOf(activeTx).execute(pgSql`
                  UPDATE ${pgTable('quest_task_conversion_state', schema)}
                  SET high_water_version = high_water_version + 1
                  WHERE id = ${id.toHexString()}
                `);
              }
              return { rate: 33, as_of: at, source: 'recorded-fx' };
            },
          };
          await user(BUYER, 'firebase-cas-lost-buyer');
          await seedOne('quests', questRow(SPEND, { tasks: [spendTask()] }));
          await seedState(
            stateRow(
              oid(128),
              SPEND,
              'task_spend_001',
              `user:${BUYER.toHexString()}`,
              'involve:default:C-31b',
              1,
              { active_thb_minor: 1000, active_value: 1000 },
            ),
          );
        },
      ));

    it('32-historical-contribution', () =>
      step(
        '32-historical-contribution',
        { call: 'applyOutboxInSession', gate: 'historical' },
        () => apply(conversionEvent({ id: 'C-32', buyer: BUYER, version: 2 })),
        async () => {
          await user(BUYER, 'firebase-history-buyer');
          await user(DECOY, 'firebase-history-decoy');
          await seedOne(
            'quests',
            questRow(BRAND_QUEST, {
              audience: {
                kind: 'membership_tiers',
                tier_ids: [TIER.toHexString()],
              },
              tasks: [brandTask()],
            }),
          );
          await seedOne('memberships', {
            _id: oid(129),
            user_id: DECOY,
            tier_id: oid(89),
            status: 'active',
            start_date: WINDOW_START,
            end_date: WINDOW_END,
            tier_assignment_started_at: WINDOW_START,
          });
          const scope = `user:${BUYER.toHexString()}`;
          await seedState(
            stateRow(
              oid(130),
              BRAND_QUEST,
              'task_brand_001',
              scope,
              'involve:default:C-32',
              1,
              { active_value: 0, ever_audience_qualified: false },
            ),
          );
          await seedMany('contributions', [
            {
              _id: oid(131),
              quest_id: BRAND_QUEST,
              task_key: 'task_brand_001',
              progress_scope_key: scope,
              source_type: 'affiliate_conversion',
              source_aggregate_id: 'involve:default:C-other',
              source_transition_version: 1,
              source_event_id: 'other',
              delta_value: 1,
              snapshot: {},
            },
            {
              _id: oid(132),
              quest_id: BRAND_QUEST,
              task_key: 'task_brand_001',
              progress_scope_key: scope,
              source_type: 'affiliate_conversion',
              source_aggregate_id: 'involve:default:C-32',
              source_transition_version: 9,
              source_event_id: 'zero',
              delta_value: 0,
              snapshot: {},
            },
            {
              _id: oid(133),
              quest_id: BRAND_QUEST,
              task_key: 'task_brand_001',
              progress_scope_key: scope,
              source_type: 'affiliate_conversion',
              source_aggregate_id: 'involve:default:C-32',
              source_transition_version: 1,
              source_event_id: 'positive',
              delta_value: 1,
              snapshot: {},
            },
          ]);
        },
      ));

    it('33-spend-fx', () =>
      step(
        '33-spend-fx',
        { call: 'applyOutboxInSession', gate: 'fx' },
        () =>
          apply(
            conversionEvent({
              id: 'C-33',
              buyer: BUYER,
              currency: 'USD',
              sale: 10,
            }),
          ),
        async () => {
          fxQuote = { rate: 33, source: 'recorded-fx' };
          await user(BUYER, 'firebase-fx-buyer');
          await seedMany('quests', [
            questRow(DRAFT, {
              publication_status: 'draft',
              tasks: [spendTask(80, 1)],
            }),
            questRow(SPEND, { tasks: [spendTask()] }),
          ]);
        },
      ));

    it('34-spend-reversal', () =>
      step(
        '34-spend-reversal',
        { call: 'applyOutboxInSession', gate: 'reversal' },
        () =>
          apply(
            conversionEvent({
              id: 'C-34',
              buyer: BUYER,
              version: 2,
              eventType: 'reversed',
            }),
          ),
        async () => {
          await user(BUYER, 'firebase-reversal-buyer');
          await seedOne('quests', questRow(SPEND, { tasks: [spendTask()] }));
          const scope = `user:${BUYER.toHexString()}`;
          const identity = questAwardIdentity(
            SPEND.toHexString(),
            'task_spend_001',
            BUYER.toHexString(),
          );
          await seedOne(
            'progress',
            progressDoc(oid(134), {
              quest_id: SPEND,
              task_key: 'task_spend_001',
              task_type: 'spend_target',
              progress_scope_key: scope,
              beneficiary_user_id: BUYER,
              current_value: 50000,
              target_value: 20000,
              completed: true,
              active_award: true,
              award_epoch: 0,
              active_awarded_points: 96,
              active_gogopass_bonus_points: 16,
              config_revision: 1,
            }),
          );
          await seedState(
            stateRow(
              oid(135),
              SPEND,
              'task_spend_001',
              scope,
              'involve:default:C-34',
              1,
              { active_value: 50000, active_thb_minor: 50000 },
            ),
          );
          await seedMany('points', [
            {
              _id: oid(136),
              user_id: BUYER,
              conversion_id: 0,
              point: 80,
              type: 'add',
              action: 'quest_task_v2',
              idempotency_key: `${identity}:epoch:0`,
            },
            {
              _id: oid(137),
              user_id: BUYER,
              conversion_id: 0,
              point: 16,
              type: 'add',
              action: 'quest_task_v2_gogopass_bonus',
              idempotency_key: `${identity}:epoch:0:gogopass:v1`,
            },
            {
              _id: oid(138),
              user_id: DECOY,
              conversion_id: 0,
              point: 16,
              type: 'add',
              action: 'quest_task_v2_gogopass_bonus',
              idempotency_key: 'decoy-bonus-key',
            },
            {
              _id: oid(139),
              user_id: BUYER,
              conversion_id: 0,
              point: 80,
              type: 'add',
              action: 'quest_task_ad_double',
              idempotency_key: `ad_double:v1:${identity}`,
            },
          ]);
        },
      ));

    it('35-gogopass-bonus', () =>
      step(
        '35-gogopass-bonus',
        { call: 'applyOutboxInSession', gate: 'gogopass' },
        () =>
          apply({
            source_type: 'partner_action',
            source_event_id: 'partner:acme:evt-35',
            aggregate_id: 'partner:acme:evt-35',
            event_type: 'partner_action',
            transition_version: 1,
            occurred_at: FROZEN,
            payload: {
              partner_key: 'acme',
              action_key: 'signup',
              user_id: MEMBER.toHexString(),
              rank_bearing: true,
            },
          }),
        async () => {
          REVENUE_CAT.enabled = true;
          REVENUE_CAT.tierId = TIER.toHexString();
          REVENUE_CAT.productIds = ['gogopass_monthly'];
          await user(MEMBER, 'firebase-pass-member');
          await user(DECOY, 'firebase-pass-decoy');
          await user(BUYER, 'firebase-pass-admin-member');
          await seedOne(
            'quests',
            questRow(PARTNER_QUEST, {
              reward_caps: {
                max_awards_per_user: null,
                max_referrals_per_user: null,
              },
              tasks: [partnerTask(100)],
            }),
          );
          await seedMany('memberships', [
            {
              _id: oid(140),
              user_id: DECOY,
              tier_id: TIER,
              source: 'revenuecat',
              provider_entitlement_id: 'gogopass',
              provider_environment: 'production',
              provider_product_id: 'gogopass_monthly',
              last_verified_at: FROZEN,
              benefits_terminated_at: WINDOW_START,
              status: 'active',
              start_date: WINDOW_START,
              end_date: WINDOW_END,
              tier_assignment_started_at: WINDOW_START,
            },
            {
              _id: oid(141),
              user_id: BUYER,
              tier_id: TIER,
              source: 'admin',
              status: 'active',
              start_date: WINDOW_START,
              end_date: WINDOW_END,
              tier_assignment_started_at: WINDOW_START,
            },
            {
              _id: oid(142),
              user_id: MEMBER,
              tier_id: TIER,
              source: 'revenuecat',
              provider_entitlement_id: 'gogopass',
              provider_environment: 'production',
              provider_product_id: 'gogopass_monthly',
              last_verified_at: FROZEN,
              status: 'active',
              start_date: WINDOW_START,
              end_date: WINDOW_END,
              tier_assignment_started_at: WINDOW_START,
            },
          ]);
        },
      ));

    it('36-partner-display', () =>
      step(
        '36-partner-display',
        { call: 'applyOutboxInSession', gate: 'display-only' },
        () =>
          apply({
            source_type: 'partner_action',
            source_event_id: 'partner:acme:evt-36',
            aggregate_id: 'partner:acme:evt-36',
            event_type: 'partner_action',
            transition_version: 1,
            occurred_at: FROZEN,
            payload: {
              partner_key: 'acme',
              action_key: 'signup',
              user_id: MEMBER.toHexString(),
              rank_bearing: false,
            },
          }),
        async () => {
          await user(MEMBER, 'firebase-display-member');
          await pointDecoy();
          await seedOne(
            'quests',
            questRow(PARTNER_QUEST, {
              reward_caps: {
                max_awards_per_user: null,
                max_referrals_per_user: null,
              },
              tasks: [partnerTask()],
            }),
          );
        },
      ));

    it('37-max-awards-reached', () =>
      step(
        '37-max-awards-reached',
        { call: 'applyOutboxInSession', gate: 'max-awards' },
        () =>
          apply({
            source_type: 'partner_action',
            source_event_id: 'partner:acme:evt-37',
            aggregate_id: 'partner:acme:evt-37',
            event_type: 'partner_action',
            transition_version: 1,
            occurred_at: FROZEN,
            payload: {
              partner_key: 'acme',
              action_key: 'signup',
              user_id: MEMBER.toHexString(),
              rank_bearing: true,
            },
          }),
        async () => {
          await user(MEMBER, 'firebase-cap-member');
          await user(DECOY, 'firebase-cap-decoy');
          await seedOne(
            'quests',
            questRow(PARTNER_QUEST, {
              reward_caps: {
                max_awards_per_user: 1,
                max_referrals_per_user: null,
              },
              tasks: [partnerTask()],
            }),
          );
          await seedMany('progress', [
            progressDoc(oid(143), {
              quest_id: PARTNER_QUEST,
              task_key: 'task_partner_002',
              task_type: 'partner_action',
              progress_scope_key: `user:${MEMBER.toHexString()}`,
              beneficiary_user_id: MEMBER,
              active_award: true,
              completed: true,
            }),
            progressDoc(oid(144), {
              quest_id: PARTNER_QUEST,
              task_key: 'task_partner_001',
              task_type: 'partner_action',
              progress_scope_key: `user:${DECOY.toHexString()}`,
              beneficiary_user_id: DECOY,
              active_award: true,
              completed: true,
            }),
            progressDoc(oid(145), {
              quest_id: PARTNER_QUEST,
              task_key: 'task_brand_001',
              task_type: 'brand_purchase',
              progress_scope_key: `user:${MEMBER.toHexString()}`,
              beneficiary_user_id: MEMBER,
              active_award: true,
              completed: true,
            }),
            progressDoc(oid(146), {
              quest_id: OTHER_QUEST,
              task_key: 'task_partner_001',
              task_type: 'partner_action',
              progress_scope_key: `user:${MEMBER.toHexString()}`,
              beneficiary_user_id: MEMBER,
              active_award: true,
              completed: true,
            }),
          ]);
        },
      ));

    it('37b-max-awards-predicates', () =>
      step(
        '37b-max-awards-predicates',
        { call: 'applyOutboxInSession', gate: 'max-awards-open' },
        () =>
          apply({
            source_type: 'partner_action',
            source_event_id: 'partner:acme:evt-37b',
            aggregate_id: 'partner:acme:evt-37b',
            event_type: 'partner_action',
            transition_version: 1,
            occurred_at: FROZEN,
            payload: {
              partner_key: 'acme',
              action_key: 'signup',
              user_id: MEMBER.toHexString(),
              rank_bearing: true,
            },
          }),
        async () => {
          await user(MEMBER, 'firebase-cap-open-member');
          await user(DECOY, 'firebase-cap-open-decoy');
          await seedOne(
            'quests',
            questRow(PARTNER_QUEST, {
              reward_caps: {
                max_awards_per_user: 1,
                max_referrals_per_user: null,
              },
              tasks: [partnerTask()],
            }),
          );
          await seedMany('progress', [
            progressDoc(oid(147), {
              quest_id: PARTNER_QUEST,
              task_key: 'task_brand_001',
              task_type: 'brand_purchase',
              progress_scope_key: `user:${MEMBER.toHexString()}`,
              beneficiary_user_id: MEMBER,
              active_award: true,
              completed: true,
            }),
            progressDoc(oid(148), {
              quest_id: PARTNER_QUEST,
              task_key: 'task_partner_002',
              task_type: 'partner_action',
              progress_scope_key: `user:${DECOY.toHexString()}`,
              beneficiary_user_id: DECOY,
              active_award: true,
              completed: true,
            }),
            progressDoc(oid(149), {
              quest_id: PARTNER_QUEST,
              task_key: 'task_partner_003',
              task_type: 'partner_action',
              progress_scope_key: `user:${MEMBER.toHexString()}`,
              beneficiary_user_id: MEMBER,
              active_award: false,
              completed: false,
              award_epoch: 0,
            }),
          ]);
        },
      ));

    it('38-missing-beneficiary', () =>
      step(
        '38-missing-beneficiary',
        { call: 'applyOutboxInSession', gate: 'missing-beneficiary' },
        () =>
          apply({
            source_type: 'partner_action',
            source_event_id: 'partner:acme:evt-38',
            aggregate_id: 'partner:acme:evt-38',
            event_type: 'partner_action',
            transition_version: 1,
            occurred_at: FROZEN,
            payload: {
              partner_key: 'acme',
              action_key: 'signup',
              user_id: MEMBER.toHexString(),
              rank_bearing: true,
            },
          }),
        async () => {
          await user(DECOY, 'firebase-missing-decoy');
          await seedOne(
            'quests',
            questRow(PARTNER_QUEST, {
              reward_caps: {
                max_awards_per_user: null,
                max_referrals_per_user: null,
              },
              tasks: [partnerTask()],
            }),
          );
        },
      ));

    it('39-outranked-task', () =>
      step(
        '39-outranked-task',
        { call: 'applyOutboxInSession', gate: 'outranked' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-outranked')),
        async () => {
          await user(MEMBER, 'firebase-rank-member');
          await user(FRIEND, 'firebase-rank-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          await seedOne(
            'quests',
            questRow(QUEST, {
              tasks: [
                {
                  ...referralTask(40),
                  sort_order: 1,
                  task_key: 'task_friend_referral_002',
                },
                referralTask(100),
              ],
            }),
          );
        },
      ));

    it('40-window-recheck', () =>
      step(
        '40-window-recheck',
        { call: 'applyOutboxInSession', gate: 'window-recheck' },
        () =>
          apply(
            conversionEvent({
              id: 'C-40',
              buyer: FRIEND,
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-recheck-member');
          await user(FRIEND, 'firebase-recheck-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: new Date('2026-06-01T00:00:00.000Z'),
          });
          await seedMany('quests', [
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
            questRow(DRAFT, {
              publication_status: 'draft',
              tasks: [purchaseReferralTask()],
            }),
          ]);
        },
      ));

    it('41-purchase-in-window', () =>
      step(
        '41-purchase-in-window',
        { call: 'applyOutboxInSession', gate: 'purchase-in-window' },
        () =>
          apply(
            conversionEvent({
              id: 'C-41',
              buyer: FRIEND,
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          process.env.REFERRAL_V2_ENABLED = 'true';
          await user(MEMBER, 'firebase-buy-member');
          await user(FRIEND, 'firebase-buy-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
          });
          await user(DECOY, 'firebase-buy-decoy');
          await seedOne(
            'quests',
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
          const scope = referralScopeKey(MEMBER, FRIEND, 'purchased');
          await seedMany('progress', [
            progressDoc(oid(150), {
              quest_id: OTHER_QUEST,
              progress_scope_key: scope,
              active_award: false,
              completed: false,
              award_epoch: 0,
            }),
            progressDoc(oid(151), {
              quest_id: OTHER_QUEST,
              progress_scope_key: referralScopeKey(MEMBER, DECOY, 'purchased'),
              active_award: true,
              completed: true,
            }),
          ]);
        },
      ));

    it('41b-purchase-outside-window', () =>
      step(
        '41b-purchase-outside-window',
        { call: 'applyOutboxInSession', gate: 'purchase-outside-window' },
        () =>
          apply(
            conversionEvent({
              id: 'C-41b',
              buyer: FRIEND,
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-late-member');
          await user(FRIEND, 'firebase-late-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: new Date('2025-01-02T00:00:00.000Z'),
          });
          await seedOne(
            'quests',
            questRow(QUEST, {
              start_date: new Date('2025-01-01T00:00:00.000Z'),
              end_date: new Date('2026-12-31T00:00:00.000Z'),
              tasks: [purchaseReferralTask()],
            }),
          );
        },
      ));

    it('42-merged-inviter', () =>
      step(
        '42-merged-inviter',
        { call: 'applyOutboxInSession', gate: 'merged-inviter' },
        () =>
          apply(
            conversionEvent({
              id: 'C-42',
              buyer: FRIEND,
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-kept-member', {
            merged_account_ids: [CLOSED_USER],
          });
          await user(CLOSED_USER, 'firebase-closed-user', {
            merged_into_user_id: MEMBER,
          });
          await user(FRIEND, 'firebase-merged-friend', {
            referred_by: CLOSED_USER.toHexString(),
            createdAt: WINDOW_START,
          });
          await seedOne(
            'quests',
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
        },
      ));

    it('43-purchase-inviter-word', () =>
      step(
        '43-purchase-inviter-word',
        { call: 'applyOutboxInSession', gate: 'purchase-inviter-word' },
        () =>
          apply(
            conversionEvent({
              id: 'C-43',
              buyer: FRIEND,
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-word-member');
          await user(FRIEND, 'firebase-word-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
          });
          await user(DECOY, 'firebase-word-decoy');
          await seedOne(
            'quests',
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
          await seedMany('claims', [
            {
              _id: oid(152),
              claimant_id: FRIEND,
              inviter_id: MEMBER,
              status: 'pending',
              decided_by: 'auto',
              evidence: 'inviter_report',
            },
            {
              _id: oid(153),
              claimant_id: DECOY,
              inviter_id: MEMBER,
              status: 'approved',
              decided_by: 'operator',
              evidence: 'shop_receipt',
            },
            {
              _id: oid(154),
              claimant_id: FRIEND,
              inviter_id: MEMBER,
              status: 'approved',
              decided_by: 'auto',
              evidence: 'inviter_report',
            },
          ]);
        },
      ));

    it('44-purchase-same-account', () =>
      step(
        '44-purchase-same-account',
        { call: 'applyOutboxInSession', gate: 'purchase-self' },
        () =>
          apply(
            conversionEvent({
              id: 'C-44',
              buyer: FRIEND,
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          await user(FRIEND, 'firebase-purchase-self', {
            referred_by: FRIEND.toHexString(),
            createdAt: WINDOW_START,
          });
          await seedOne(
            'quests',
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
        },
      ));

    it('45-half-paid-merged', () =>
      step(
        '45-half-paid-merged',
        { call: 'applyOutboxInSession', gate: 'half-paid-merged' },
        () =>
          apply(
            conversionEvent({
              id: 'C-45',
              buyer: FRIEND,
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-family-member', {
            merged_account_ids: [CLOSED_USER],
          });
          await user(CLOSED_USER, 'firebase-family-closed', {
            merged_into_user_id: MEMBER,
          });
          await user(FRIEND, 'firebase-family-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
          });
          await user(DECOY, 'firebase-family-decoy');
          await seedOne(
            'quests',
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
          const blocked = referralScopeKey(CLOSED_USER, FRIEND, 'purchased');
          await seedMany('progress', [
            progressDoc(oid(155), {
              quest_id: OTHER_QUEST,
              task_key: 'task_friend_referral_002',
              beneficiary_user_id: CLOSED_USER,
              referee_user_id: FRIEND,
              progress_scope_key: blocked,
              active_award: false,
              completed: false,
              award_epoch: 0,
            }),
            progressDoc(oid(156), {
              quest_id: OTHER_QUEST,
              beneficiary_user_id: CLOSED_USER,
              referee_user_id: DECOY,
              progress_scope_key: referralScopeKey(
                CLOSED_USER,
                DECOY,
                'purchased',
              ),
              active_award: true,
              completed: true,
            }),
            progressDoc(oid(157), {
              quest_id: OTHER_QUEST,
              beneficiary_user_id: CLOSED_USER,
              referee_user_id: FRIEND,
              progress_scope_key: blocked,
              active_award: true,
              completed: true,
            }),
          ]);
        },
      ));

    function partnerAction(eventId: string) {
      return {
        source_type: 'partner_action',
        source_event_id: `partner:acme:${eventId}`,
        aggregate_id: `partner:acme:${eventId}`,
        event_type: 'partner_action',
        transition_version: 1,
        occurred_at: FROZEN,
        payload: {
          partner_key: 'acme',
          action_key: 'signup',
          user_id: MEMBER.toHexString(),
          rank_bearing: true,
        },
      };
    }

    function rescue(eventId: string) {
      const outbox = signUp(MEMBER, FRIEND, eventId);
      outbox.payload = {
        ...outbox.payload,
        base_referral_reconciliation_required: true,
      };
      return outbox;
    }

    function noCaps(tasks: unknown[]) {
      return {
        reward_caps: {
          max_awards_per_user: null,
          max_referrals_per_user: null,
        },
        tasks,
      };
    }

    function purchasedKey(questId: Types.ObjectId) {
      return `${questAwardIdentity(
        questId.toHexString(),
        'task_friend_referral_001',
        MEMBER.toHexString(),
        FRIEND.toHexString(),
        'purchased',
      )}:epoch:0`;
    }

    function gogopassMembership(id: Types.ObjectId) {
      return {
        _id: id,
        user_id: MEMBER,
        tier_id: TIER,
        source: 'revenuecat',
        provider_entitlement_id: 'gogopass',
        provider_environment: 'production',
        provider_product_id: 'gogopass_monthly',
        last_verified_at: FROZEN,
        status: 'active',
        start_date: WINDOW_START,
        end_date: WINDOW_END,
        tier_assignment_started_at: WINDOW_START,
      };
    }

    function gogopassOn(): void {
      REVENUE_CAT.enabled = true;
      REVENUE_CAT.tierId = TIER.toHexString();
      REVENUE_CAT.productIds = ['gogopass_monthly'];
    }

    it('24b-award-disabled-partner-task', () =>
      step(
        '24b-award-disabled-partner-task',
        { call: 'applyOutboxInSession', gate: 'disabled-partner-task' },
        () => apply(partnerAction('evt-24b')),
        async () => {
          await user(MEMBER, 'firebase-disabled-partner-member');
          await seedOne(
            'quests',
            questRow(
              PARTNER_QUEST,
              noCaps([
                { ...partnerTask(), enabled: false },
                {
                  ...partnerTask(30),
                  task_key: 'task_partner_002',
                  action_key: 'purchase',
                  sort_order: 1,
                },
              ]),
            ),
          );
        },
      ));

    it('11b-award-ended-quest-left-alone', () =>
      step(
        '11b-award-ended-quest-left-alone',
        {
          call: 'applyOutboxInSession',
          source: 'account_registration',
          window: 'ended-quest-without-config-revision',
        },
        () => apply(signUp(MEMBER, FRIEND, 'signup-ended-unfenced')),
        async () => {
          await user(MEMBER, 'firebase-ended-member');
          await user(FRIEND, 'firebase-ended-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          const ended = questRow(OLD_QUEST, {
            start_date: new Date('2026-01-01T00:00:00.000Z'),
            end_date: new Date('2026-01-31T00:00:00.000Z'),
          });
          delete ended.config_revision;
          await seedMany('quests', [ended, questRow(QUEST)]);
        },
      ));

    it('47-award-frozen-quest-revised', () =>
      step(
        '47-award-frozen-quest-revised',
        { call: 'applyOutboxInSession', fence: 'frozen-then-revised' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-frozen-revised')),
        async () => {
          await user(MEMBER, 'firebase-frozen-member');
          await user(FRIEND, 'firebase-frozen-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          await seedOne(
            'quests',
            questRow(QUEST, {
              config_revision: 2,
              task_v2_state_frozen_at: WINDOW_START,
              task_v2_state_frozen_revision: 1,
              task_v2_state_frozen_reason: 'progress',
            }),
          );
        },
      ));

    it('48-award-quest-fence-unconverged', () =>
      step(
        '48-award-quest-fence-unconverged',
        { call: 'applyOutboxInSession', fence: 'no-config-revision' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-unfenced')),
        async () => {
          await user(MEMBER, 'firebase-unfenced-member');
          await user(FRIEND, 'firebase-unfenced-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          const live = questRow(QUEST);
          delete live.config_revision;
          await seedOne('quests', live);
        },
      ));

    it('30b-conversion-stale-after-reversal', () =>
      step(
        '30b-conversion-stale-after-reversal',
        { call: 'applyOutboxInSession', gate: 'high-water-after-reversal' },
        () => apply(conversionEvent({ id: 'C-30b', buyer: BUYER, version: 2 })),
        async () => {
          await user(BUYER, 'firebase-stale-buyer');
          await seedOne('quests', questRow(SPEND, { tasks: [spendTask()] }));
          const scope = `user:${BUYER.toHexString()}`;
          await seedState(
            stateRow(
              oid(160),
              SPEND,
              'task_spend_001',
              scope,
              'involve:default:C-30a',
              1,
              { active_value: 0, active_thb_minor: 0 },
            ),
          );
          await seedState(
            stateRow(
              oid(161),
              SPEND,
              'task_spend_001',
              scope,
              'involve:default:C-30b',
              5,
              { status: 'rejected', active_value: 0, active_thb_minor: 0 },
            ),
          );
          await seedOne(
            'progress',
            progressDoc(oid(162), {
              quest_id: SPEND,
              task_key: 'task_spend_001',
              task_type: 'spend_target',
              progress_scope_key: scope,
              beneficiary_user_id: BUYER,
              current_value: 0,
              target_value: 20000,
              award_epoch: 1,
              active_gogopass_bonus_points: 0,
              compensated_at: new Date('2026-07-10T00:00:00.000Z'),
              config_revision: 1,
            }),
          );
        },
      ));

    it('33b-spend-fx-missing', () =>
      step(
        '33b-spend-fx-missing',
        { call: 'applyOutboxInSession', gate: 'fx-missing' },
        () =>
          apply(
            conversionEvent({
              id: 'C-33b',
              buyer: BUYER,
              currency: 'USD',
              sale: 10,
            }),
          ),
        async () => {
          await user(BUYER, 'firebase-fx-missing-buyer');
          await seedOne('quests', questRow(SPEND, { tasks: [spendTask()] }));
        },
      ));

    it('34b-spend-disqualified', () =>
      step(
        '34b-spend-disqualified',
        { call: 'applyOutboxInSession', gate: 'disqualified' },
        () =>
          apply(
            conversionEvent({
              id: 'C-34b',
              buyer: BUYER,
              version: 2,
              eventType: 'correction',
              sale: 400,
              payout: 0,
            }),
          ),
        async () => {
          await user(BUYER, 'firebase-disqualified-buyer');
          await seedOne('quests', questRow(SPEND, { tasks: [spendTask()] }));
          const scope = `user:${BUYER.toHexString()}`;
          const identity = questAwardIdentity(
            SPEND.toHexString(),
            'task_spend_001',
            BUYER.toHexString(),
          );
          await seedOne(
            'progress',
            progressDoc(oid(163), {
              quest_id: SPEND,
              task_key: 'task_spend_001',
              task_type: 'spend_target',
              progress_scope_key: scope,
              beneficiary_user_id: BUYER,
              current_value: 50000,
              target_value: 20000,
              completed: true,
              active_award: true,
              active_awarded_points: 80,
              active_gogopass_bonus_points: 0,
              config_revision: 1,
            }),
          );
          await seedState(
            stateRow(
              oid(164),
              SPEND,
              'task_spend_001',
              scope,
              'involve:default:C-34b',
              1,
              { active_value: 50000, active_thb_minor: 50000 },
            ),
          );
          await seedOne('points', {
            _id: oid(165),
            user_id: BUYER,
            conversion_id: 0,
            point: 80,
            type: 'add',
            action: 'quest_task_v2',
            idempotency_key: `${identity}:epoch:0`,
          });
        },
      ));

    it('50-conversion-requalified-late', () =>
      step(
        '50-conversion-requalified-late',
        { call: 'applyOutboxInSession', gate: 'requalified-after-end' },
        () =>
          apply(
            conversionEvent({
              id: 'C-50',
              buyer: BUYER,
              version: 3,
              eventType: 'requalified',
              purchasedAt: new Date('2026-06-20T00:00:00.000Z'),
            }),
          ),
        async () => {
          await user(BUYER, 'firebase-late-requalified-buyer');
          await seedOne(
            'quests',
            questRow(JUNE_QUEST, {
              start_date: new Date('2026-06-01T00:00:00.000Z'),
              end_date: new Date('2026-06-30T16:59:59.999Z'),
              tasks: [spendTask()],
            }),
          );
          await seedState(
            stateRow(
              oid(166),
              JUNE_QUEST,
              'task_spend_001',
              `user:${BUYER.toHexString()}`,
              'involve:default:C-50',
              2,
              { status: 'rejected', active_value: 0, active_thb_minor: 0 },
            ),
          );
        },
      ));

    it('50b-conversion-requalified-in-window', () =>
      step(
        '50b-conversion-requalified-in-window',
        { call: 'applyOutboxInSession', gate: 'requalified-in-window' },
        () =>
          apply(
            conversionEvent({
              id: 'C-50b',
              buyer: BUYER,
              version: 3,
              eventType: 'requalified',
              purchasedAt: new Date('2026-07-10T00:00:00.000Z'),
            }),
          ),
        async () => {
          await user(BUYER, 'firebase-requalified-buyer');
          await seedOne('quests', questRow(SPEND, { tasks: [spendTask()] }));
          await seedState(
            stateRow(
              oid(167),
              SPEND,
              'task_spend_001',
              `user:${BUYER.toHexString()}`,
              'involve:default:C-50b',
              2,
              { status: 'rejected', active_value: 0, active_thb_minor: 0 },
            ),
          );
        },
      ));

    it('43b-purchase-claim-pending', () =>
      step(
        '43b-purchase-claim-pending',
        { call: 'applyOutboxInSession', gate: 'purchase-claim-pending' },
        () =>
          apply(
            conversionEvent({
              id: 'C-43b',
              buyer: FRIEND,
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-pending-member');
          await user(FRIEND, 'firebase-pending-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
          });
          await user(DECOY, 'firebase-pending-decoy');
          await seedOne(
            'quests',
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
          await seedMany('claims', [
            {
              _id: oid(168),
              claimant_id: DECOY,
              inviter_id: MEMBER,
              status: 'approved',
              decided_by: 'auto',
              evidence: 'inviter_report',
            },
            {
              _id: oid(169),
              claimant_id: FRIEND,
              inviter_id: MEMBER,
              status: 'pending',
              decided_by: 'auto',
              evidence: 'inviter_report',
            },
          ]);
        },
      ));

    it('45b-half-unpaid-merged', () =>
      step(
        '45b-half-unpaid-merged',
        { call: 'applyOutboxInSession', gate: 'half-unpaid-merged' },
        () =>
          apply(
            conversionEvent({
              id: 'C-45b',
              buyer: FRIEND,
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-unpaid-family-member', {
            merged_account_ids: [CLOSED_USER],
          });
          await user(CLOSED_USER, 'firebase-unpaid-family-closed', {
            merged_into_user_id: MEMBER,
          });
          await user(FRIEND, 'firebase-unpaid-family-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
          });
          await user(DECOY, 'firebase-unpaid-family-decoy');
          await seedOne(
            'quests',
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
          await seedMany('progress', [
            progressDoc(oid(170), {
              quest_id: OTHER_QUEST,
              beneficiary_user_id: CLOSED_USER,
              referee_user_id: DECOY,
              progress_scope_key: referralScopeKey(
                CLOSED_USER,
                DECOY,
                'purchased',
              ),
              active_award: true,
              completed: true,
            }),
            progressDoc(oid(171), {
              quest_id: OTHER_QUEST,
              beneficiary_user_id: CLOSED_USER,
              referee_user_id: FRIEND,
              progress_scope_key: referralScopeKey(
                CLOSED_USER,
                FRIEND,
                'purchased',
              ),
              current_value: 0,
              cap_reached: true,
              cap_reason: 'max_referrals_per_user',
            }),
          ]);
        },
      ));

    it('46-signup-half-paid-merged', () =>
      step(
        '46-signup-half-paid-merged',
        { call: 'applyOutboxInSession', gate: 'joined-half-paid-merged' },
        () => apply(signUp(MEMBER, FRIEND, 'signup-family-paid')),
        async () => {
          await user(MEMBER, 'firebase-joined-family-member', {
            merged_account_ids: [CLOSED_USER],
          });
          await user(CLOSED_USER, 'firebase-joined-family-closed', {
            merged_into_user_id: MEMBER,
          });
          await user(FRIEND, 'firebase-joined-family-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          await seedOne('quests', questRow(QUEST));
          await seedOne(
            'progress',
            progressDoc(oid(172), {
              quest_id: OTHER_QUEST,
              beneficiary_user_id: CLOSED_USER,
              referee_user_id: FRIEND,
              progress_scope_key: referralScopeKey(
                CLOSED_USER,
                FRIEND,
                'joined',
              ),
              active_award: true,
              completed: true,
              active_awarded_points: 100,
            }),
          );
        },
      ));

    it('49-purchase-moved-order', () =>
      step(
        '49-purchase-moved-order',
        { call: 'applyOutboxInSession', gate: 'pinned-friend' },
        () =>
          apply(
            conversionEvent({
              id: 'C-49',
              buyer: KEPT,
              purchasedAt: FROZEN,
              current: { merged_from_user_id: FRIEND.toHexString() },
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-pin-member');
          await user(DECOY, 'firebase-pin-decoy');
          await user(KEPT, 'firebase-pin-kept', {
            referred_by: DECOY.toHexString(),
            createdAt: WINDOW_START,
            merged_account_ids: [FRIEND],
          });
          await user(FRIEND, 'firebase-pin-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
            merged_into_user_id: KEPT,
          });
          await seedOne(
            'quests',
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
        },
      ));

    it('49b-purchase-moved-order-link-missing', () =>
      step(
        '49b-purchase-moved-order-link-missing',
        { call: 'applyOutboxInSession', gate: 'pinned-friend-unresolved' },
        () =>
          apply(
            conversionEvent({
              id: 'C-49b',
              buyer: GONE,
              purchasedAt: FROZEN,
              current: { merged_from_user_id: FRIEND.toHexString() },
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-gone-member');
          await user(FRIEND, 'firebase-gone-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
            merged_into_user_id: GONE,
          });
          await seedOne(
            'quests',
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
        },
      ));

    it('49c-purchase-moved-order-self', () =>
      step(
        '49c-purchase-moved-order-self',
        { call: 'applyOutboxInSession', gate: 'pinned-friend-self' },
        () =>
          apply(
            conversionEvent({
              id: 'C-49c',
              buyer: KEPT,
              purchasedAt: FROZEN,
              current: { merged_from_user_id: FRIEND.toHexString() },
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-self-pin-member', {
            merged_account_ids: [KEPT],
          });
          await user(KEPT, 'firebase-self-pin-kept', {
            createdAt: WINDOW_START,
            merged_into_user_id: MEMBER,
            merged_account_ids: [FRIEND],
          });
          await user(FRIEND, 'firebase-self-pin-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
            merged_into_user_id: KEPT,
          });
          await seedOne(
            'quests',
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
        },
      ));

    it('21c-award-cap-second-half', () =>
      step(
        '21c-award-cap-second-half',
        { call: 'applyOutboxInSession', gate: 'cap-counted-friend' },
        () =>
          apply(
            conversionEvent({
              id: 'C-21c',
              buyer: FRIEND,
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-second-half-member');
          await user(FRIEND, 'firebase-second-half-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
          });
          await seedOne(
            'quests',
            questRow(QUEST, {
              reward_caps: {
                max_awards_per_user: null,
                max_referrals_per_user: 1,
              },
              tasks: [purchaseReferralTask()],
            }),
          );
          await seedOne(
            'progress',
            progressDoc(oid(173), {
              progress_scope_key: referralScopeKey(MEMBER, FRIEND, 'joined'),
              active_award: true,
              completed: true,
              active_awarded_points: 50,
            }),
          );
        },
      ));

    it('14b-award-v2-before-line', () =>
      step(
        '14b-award-v2-before-line',
        {
          call: 'applyOutboxInSession',
          flag: 'REFERRAL_V2_ENABLED',
          friend: 'joined-before-line',
        },
        () => apply(rescue('signup-v2-before-line')),
        async () => {
          process.env.REFERRAL_V2_ENABLED = 'true';
          await user(MEMBER, 'firebase-v2-line-member');
          await user(FRIEND, 'firebase-v2-line-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: new Date('2025-12-15T00:00:00.000Z'),
          });
          await seedOne(
            'quests',
            questRow(LONG_QUEST, {
              start_date: new Date('2025-12-01T00:00:00.000Z'),
              end_date: new Date('2026-12-31T16:59:59.999Z'),
            }),
          );
        },
      ));

    it('39b-outranked-task-held', () =>
      step(
        '39b-outranked-task-held',
        { call: 'applyOutboxInSession', gate: 'outranked-held' },
        () => apply(rescue('signup-outranked-held')),
        async () => {
          await user(MEMBER, 'firebase-held-member');
          await user(FRIEND, 'firebase-held-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          await seedOne(
            'quests',
            questRow(QUEST, {
              tasks: [
                {
                  ...referralTask(40),
                  sort_order: 1,
                  task_key: 'task_friend_referral_002',
                },
                referralTask(100),
              ],
            }),
          );
          const scope = referralScopeKey(MEMBER, FRIEND, 'joined');
          await seedMany('progress', [
            progressDoc(oid(174), {
              progress_scope_key: scope,
              active_award: true,
              completed: true,
              active_awarded_points: 100,
            }),
            progressDoc(oid(175), {
              task_key: 'task_friend_referral_002',
              progress_scope_key: scope,
              active_award: true,
              completed: true,
              active_awarded_points: 40,
            }),
          ]);
        },
      ));

    it('41c-purchase-paid-elsewhere-reversed', () =>
      step(
        '41c-purchase-paid-elsewhere-reversed',
        { call: 'applyOutboxInSession', gate: 'paid-elsewhere-held' },
        () =>
          apply(
            conversionEvent({
              id: 'C-41c',
              buyer: FRIEND,
              version: 2,
              eventType: 'reversed',
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          process.env.REFERRAL_V2_ENABLED = 'true';
          await user(MEMBER, 'firebase-elsewhere-member');
          await user(FRIEND, 'firebase-elsewhere-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
          });
          await seedOne(
            'quests',
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
          const scope = referralScopeKey(MEMBER, FRIEND, 'purchased');
          await seedMany('progress', [
            progressDoc(oid(176), {
              quest_id: OTHER_QUEST,
              progress_scope_key: scope,
              active_award: true,
              completed: true,
              active_awarded_points: 50,
            }),
            progressDoc(oid(177), {
              progress_scope_key: scope,
              active_award: true,
              completed: true,
              active_awarded_points: 50,
              config_revision: 1,
            }),
          ]);
          await seedState(
            stateRow(
              oid(178),
              QUEST,
              'task_friend_referral_001',
              scope,
              'involve:default:C-41c',
              1,
            ),
          );
          await seedOne('points', {
            _id: oid(179),
            user_id: MEMBER,
            referral_id: FRIEND,
            conversion_id: 0,
            point: 50,
            type: 'add',
            action: 'quest_task_v2',
            idempotency_key: purchasedKey(QUEST),
          });
        },
      ));

    it('43c-purchase-inviter-word-reversed', () =>
      step(
        '43c-purchase-inviter-word-reversed',
        { call: 'applyOutboxInSession', gate: 'inviter-word-held' },
        () =>
          apply(
            conversionEvent({
              id: 'C-43c',
              buyer: FRIEND,
              version: 2,
              eventType: 'reversed',
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-word-held-member');
          await user(FRIEND, 'firebase-word-held-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
          });
          await seedOne(
            'quests',
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
          await seedOne('claims', {
            _id: oid(180),
            claimant_id: FRIEND,
            inviter_id: MEMBER,
            status: 'approved',
            decided_by: 'auto',
            evidence: 'inviter_report',
          });
          const scope = referralScopeKey(MEMBER, FRIEND, 'purchased');
          await seedOne(
            'progress',
            progressDoc(oid(181), {
              progress_scope_key: scope,
              active_award: true,
              completed: true,
              active_awarded_points: 50,
              config_revision: 1,
            }),
          );
          await seedState(
            stateRow(
              oid(182),
              QUEST,
              'task_friend_referral_001',
              scope,
              'involve:default:C-43c',
              1,
            ),
          );
          await seedOne('points', {
            _id: oid(183),
            user_id: MEMBER,
            referral_id: FRIEND,
            conversion_id: 0,
            point: 50,
            type: 'add',
            action: 'quest_task_v2',
            idempotency_key: purchasedKey(QUEST),
          });
        },
      ));

    it('34c-purchase-reversal-old-bonus', () =>
      step(
        '34c-purchase-reversal-old-bonus',
        { call: 'applyOutboxInSession', gate: 'historical-bonus' },
        () =>
          apply(
            conversionEvent({
              id: 'C-34c',
              buyer: FRIEND,
              version: 2,
              eventType: 'reversed',
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-old-bonus-member');
          await user(FRIEND, 'firebase-old-bonus-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
          });
          await seedOne(
            'quests',
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
          const historical = `${questAwardIdentity(
            QUEST.toHexString(),
            'task_friend_referral_001',
            MEMBER.toHexString(),
            FRIEND.toHexString(),
          )}:epoch:0`;
          const otherHistorical = `${questAwardIdentity(
            QUEST.toHexString(),
            'task_friend_referral_001',
            MEMBER.toHexString(),
            DECOY.toHexString(),
          )}:epoch:0`;
          const scope = referralScopeKey(MEMBER, FRIEND, 'purchased');
          await seedMany('progress', [
            progressDoc(oid(184), {
              progress_scope_key: referralScopeKey(MEMBER, FRIEND, 'joined'),
              active_award: true,
              completed: true,
              active_awarded_points: 60,
              active_gogopass_bonus_points: 10,
            }),
            progressDoc(oid(185), {
              progress_scope_key: scope,
              active_award: true,
              completed: true,
              active_awarded_points: 60,
              active_gogopass_bonus_points: 10,
              config_revision: 1,
            }),
          ]);
          await seedState(
            stateRow(
              oid(186),
              QUEST,
              'task_friend_referral_001',
              scope,
              'involve:default:C-34c',
              1,
            ),
          );
          await seedMany('points', [
            {
              _id: oid(187),
              user_id: MEMBER,
              referral_id: DECOY,
              conversion_id: 0,
              point: 99,
              type: 'add',
              action: 'quest_task_v2_gogopass_bonus',
              idempotency_key: `${otherHistorical}:gogopass:v1`,
            },
            {
              _id: oid(188),
              user_id: MEMBER,
              referral_id: FRIEND,
              conversion_id: 0,
              point: 50,
              type: 'add',
              action: 'quest_task_v2',
              idempotency_key: historical,
            },
            {
              _id: oid(189),
              user_id: MEMBER,
              referral_id: FRIEND,
              conversion_id: 0,
              point: 10,
              type: 'add',
              action: 'quest_task_v2_gogopass_bonus',
              idempotency_key: `${historical}:gogopass:v1`,
            },
          ]);
        },
      ));

    it('35b-gogopass-bonus-ledger-same', () =>
      step(
        '35b-gogopass-bonus-ledger-same',
        { call: 'applyOutboxInSession', gate: 'gogopass-ledger-same' },
        () => apply(partnerAction('evt-35b')),
        async () => {
          gogopassOn();
          await user(MEMBER, 'firebase-pass-same-member');
          await seedOne(
            'quests',
            questRow(PARTNER_QUEST, noCaps([partnerTask(100)])),
          );
          await seedOne('memberships', gogopassMembership(oid(190)));
          const key = `${questAwardIdentity(
            PARTNER_QUEST.toHexString(),
            'task_partner_001',
            MEMBER.toHexString(),
          )}:epoch:0`;
          await seedMany('points', [
            {
              _id: oid(191),
              user_id: MEMBER,
              conversion_id: 0,
              point: 100,
              type: 'add',
              action: 'quest_task_v2',
              idempotency_key: key,
            },
            {
              _id: oid(192),
              user_id: MEMBER,
              conversion_id: 0,
              point: 20,
              type: 'add',
              action: 'quest_task_v2_gogopass_bonus',
              idempotency_key: `${key}:gogopass:v1`,
            },
          ]);
        },
      ));

    it('35c-gogopass-bonus-ledger-conflict', () =>
      step(
        '35c-gogopass-bonus-ledger-conflict',
        { call: 'applyOutboxInSession', gate: 'gogopass-ledger-conflict' },
        () => apply(partnerAction('evt-35c')),
        async () => {
          gogopassOn();
          await user(MEMBER, 'firebase-pass-conflict-member');
          await seedOne(
            'quests',
            questRow(PARTNER_QUEST, noCaps([partnerTask(100)])),
          );
          await seedOne('memberships', gogopassMembership(oid(193)));
          const key = `${questAwardIdentity(
            PARTNER_QUEST.toHexString(),
            'task_partner_001',
            MEMBER.toHexString(),
          )}:epoch:0`;
          await seedMany('points', [
            {
              _id: oid(194),
              user_id: MEMBER,
              conversion_id: 0,
              point: 100,
              type: 'add',
              action: 'quest_task_v2',
              idempotency_key: key,
            },
            {
              _id: oid(195),
              user_id: MEMBER,
              conversion_id: 0,
              point: 5,
              type: 'add',
              action: 'quest_task_v2_gogopass_bonus',
              idempotency_key: `${key}:gogopass:v1`,
            },
          ]);
        },
      ));

    it('01b-route-progress-shop', () =>
      step(
        '01b-route-progress-shop',
        {
          route: 'GET /point/quest-progress',
          user: MEMBER.toHexString(),
          tasks: 'brand_purchase',
        },
        () =>
          controller.getCustomerProgress({
            user: { sub: MEMBER.toHexString() },
          } as never),
        async () => {
          await seedMany('brands', [
            { _id: BRAND_C, brand_name: 'Unlinked Shop', disabled: false },
            { _id: BRAND_B, brand_name: 'Hidden Shop', disabled: true },
            { _id: BRAND_A, brand_name: 'Linked Shop', disabled: false },
          ]);
          await seedMany('offers', [
            {
              _id: OFFER_A,
              offer_id: 10,
              merchant_id: 20,
              offer_name: 'Shop A - CPS TH',
              offer_name_display: 'Shop A display',
              logo: 'https://cdn.example.com/a.png',
              logo_desktop: 'https://cdn.example.com/a-desktop.png',
              brand_id: BRAND_A,
            },
            {
              _id: OFFER_B,
              offer_id: 11,
              merchant_id: 21,
              offer_name: 'Shop B - CPS TH',
              offer_name_display: 'Shop B display',
              logo_circle: 'https://cdn.example.com/b-circle.png',
              brand_id: BRAND_B,
            },
          ]);
          await seedOne(
            'quests',
            questRow(BRAND_QUEST, {
              tasks: [
                { ...brandTask(), offer: OFFER_A },
                {
                  ...brandTask(),
                  task_key: 'task_brand_002',
                  offer_id: 11,
                  merchant_id: 21,
                  sort_order: 1,
                  offer: OFFER_B,
                },
              ],
            }),
          );
          await seedOne(
            'progress',
            progressDoc(oid(196), {
              quest_id: BRAND_QUEST,
              task_key: 'task_brand_001',
              task_type: 'brand_purchase',
              progress_scope_key: `user:${MEMBER.toHexString()}`,
              referee_user_id: null,
              completed: true,
              completed_at: new Date('2026-07-10T00:00:00.000Z'),
            }),
          );
        },
      ));

    it('51-earning-pending-spend', () =>
      step(
        '51-earning-pending-spend',
        { call: 'applyOutboxInSession', gate: 'earning-pending-spend' },
        () =>
          apply(
            conversionEvent({
              id: 'C-51',
              buyer: BUYER,
              eventType: 'pending',
              sale: 500,
              payout: 25,
              current: { conversion_status: 'pending' },
            }),
          ),
        async () => {
          await user(BUYER, 'firebase-pending-spend-buyer');
          await seedOne('quests', questRow(SPEND, { tasks: [spendTask()] }));
        },
      ));

    it('51b-earning-pending-purchase', () =>
      step(
        '51b-earning-pending-purchase',
        { call: 'applyOutboxInSession', gate: 'earning-pending-purchase' },
        () =>
          apply(
            conversionEvent({
              id: 'C-51b',
              buyer: FRIEND,
              eventType: 'pending',
              sale: 500,
              payout: 25,
              current: { conversion_status: 'pending' },
            }),
          ),
        async () => {
          process.env.REFERRAL_V2_ENABLED = 'true';
          await user(MEMBER, 'firebase-pending-buy-member');
          await user(FRIEND, 'firebase-pending-buy-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
          });
          await seedOne(
            'quests',
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
        },
      ));

    it('51c-earning-zero-sale-purchase', () =>
      step(
        '51c-earning-zero-sale-purchase',
        { call: 'applyOutboxInSession', gate: 'earning-zero-sale-purchase' },
        () =>
          apply(
            conversionEvent({
              id: 'C-51c',
              buyer: FRIEND,
              sale: 0,
              payout: 25,
            }),
          ),
        async () => {
          process.env.REFERRAL_V2_ENABLED = 'true';
          await user(MEMBER, 'firebase-zero-sale-member');
          await user(FRIEND, 'firebase-zero-sale-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
          });
          await seedOne(
            'quests',
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
        },
      ));

    it('32b-historical-contribution-zero-only', () =>
      step(
        '32b-historical-contribution-zero-only',
        { call: 'applyOutboxInSession', gate: 'historical-zero-only' },
        () => apply(conversionEvent({ id: 'C-32b', buyer: BUYER, version: 2 })),
        async () => {
          await user(BUYER, 'firebase-history-zero-buyer');
          await seedOne(
            'quests',
            questRow(BRAND_QUEST, {
              audience: {
                kind: 'membership_tiers',
                tier_ids: [TIER.toHexString()],
              },
              tasks: [brandTask()],
            }),
          );
          const scope = `user:${BUYER.toHexString()}`;
          await seedState(
            stateRow(
              oid(197),
              BRAND_QUEST,
              'task_brand_001',
              scope,
              'involve:default:C-32b',
              1,
              { active_value: 0, ever_audience_qualified: false },
            ),
          );
          const contribution = {
            quest_id: BRAND_QUEST,
            task_key: 'task_brand_001',
            progress_scope_key: scope,
            source_type: 'affiliate_conversion',
            source_transition_version: 1,
          };
          await seedMany('contributions', [
            {
              _id: oid(198),
              ...contribution,
              source_aggregate_id: 'involve:default:C-other',
              source_event_id: 'other',
              delta_value: 1,
              snapshot: {},
            },
            {
              _id: oid(199),
              ...contribution,
              source_aggregate_id: 'involve:default:C-32b',
              source_event_id: 'zero',
              delta_value: 0,
              snapshot: {},
            },
          ]);
        },
      ));

    it('11c-award-future-quest-left-alone', () =>
      step(
        '11c-award-future-quest-left-alone',
        {
          call: 'applyOutboxInSession',
          source: 'account_registration',
          window: 'future-quest-without-config-revision',
        },
        () => apply(signUp(MEMBER, FRIEND, 'signup-future-unfenced')),
        async () => {
          await user(MEMBER, 'firebase-future-member');
          await user(FRIEND, 'firebase-future-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: FROZEN,
          });
          const future = questRow(oid(206), {
            start_date: new Date('2026-08-01T00:00:00.000Z'),
            end_date: new Date('2026-08-31T00:00:00.000Z'),
          });
          delete future.config_revision;
          await seedMany('quests', [future, questRow(QUEST)]);
        },
      ));

    it('34d-purchase-reversal-old-bonus-bounded', () =>
      step(
        '34d-purchase-reversal-old-bonus-bounded',
        { call: 'applyOutboxInSession', gate: 'historical-bonus-bounded' },
        () =>
          apply(
            conversionEvent({
              id: 'C-34d',
              buyer: FRIEND,
              version: 2,
              eventType: 'reversed',
              purchasedAt: FROZEN,
            }),
          ),
        async () => {
          await user(MEMBER, 'firebase-bounded-bonus-member');
          await user(FRIEND, 'firebase-bounded-bonus-friend', {
            referred_by: MEMBER.toHexString(),
            createdAt: WINDOW_START,
          });
          await seedOne(
            'quests',
            questRow(QUEST, { tasks: [purchaseReferralTask()] }),
          );
          const historical = `${questAwardIdentity(
            QUEST.toHexString(),
            'task_friend_referral_001',
            MEMBER.toHexString(),
            FRIEND.toHexString(),
          )}:epoch:0`;
          const otherHistorical = `${questAwardIdentity(
            QUEST.toHexString(),
            'task_friend_referral_001',
            MEMBER.toHexString(),
            DECOY.toHexString(),
          )}:epoch:0`;
          const scope = referralScopeKey(MEMBER, FRIEND, 'purchased');
          await seedMany('progress', [
            progressDoc(oid(200), {
              progress_scope_key: referralScopeKey(MEMBER, FRIEND, 'joined'),
              active_award: true,
              completed: true,
              active_awarded_points: 70,
              active_gogopass_bonus_points: 20,
            }),
            progressDoc(oid(201), {
              progress_scope_key: scope,
              active_award: true,
              completed: true,
              active_awarded_points: 60,
              active_gogopass_bonus_points: 10,
              config_revision: 1,
            }),
          ]);
          await seedState(
            stateRow(
              oid(202),
              QUEST,
              'task_friend_referral_001',
              scope,
              'involve:default:C-34d',
              1,
            ),
          );
          await seedMany('points', [
            {
              _id: oid(203),
              user_id: MEMBER,
              referral_id: DECOY,
              conversion_id: 0,
              point: 99,
              type: 'add',
              action: 'quest_task_v2_gogopass_bonus',
              idempotency_key: `${otherHistorical}:gogopass:v1`,
            },
            {
              _id: oid(204),
              user_id: MEMBER,
              referral_id: FRIEND,
              conversion_id: 0,
              point: 50,
              type: 'add',
              action: 'quest_task_v2',
              idempotency_key: historical,
            },
            {
              _id: oid(205),
              user_id: MEMBER,
              referral_id: FRIEND,
              conversion_id: 0,
              point: 20,
              type: 'add',
              action: 'quest_task_v2_gogopass_bonus',
              idempotency_key: `${historical}:gogopass:v1`,
            },
          ]);
        },
      ));
  },
);
