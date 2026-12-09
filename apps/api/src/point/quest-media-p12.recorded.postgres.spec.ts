import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { HttpException, Logger } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  DirectPgTransactionAdapter,
  pgTable,
} from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  CommandOwnedStoredMediaAsset,
  PreparedCommandOwnedUpload,
  StoredMediaService,
} from 'src/media/stored-media.service';
import { callLog } from 'src/test-support/recorded-response';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import type { TestPostgres } from 'src/test-support/local-postgres';

import { insertQuestRow } from './quest-postgres.mapper';
import { PointService } from './point.service';
import { sanitizeAdminQuestRecord } from './quest-admin-record';
import { questConfigWarnings } from './quest-config-warnings';
import { QuestMediaCleanupPostgresAdapter } from './quest-media-cleanup.postgres.adapter';
import { QuestMediaCleanupService } from './quest-media-cleanup.service';
import { QuestMediaQaPostgresAdapter } from './quest-media-qa.postgres.adapter';
import { QuestMediaQaService } from './quest-media-qa.service';
import { QuestMediaWritePostgresAdapter } from './quest-media-write.postgres.adapter';
import {
  questMediaPayloadHash,
  QuestMediaWriteInput,
  QuestMediaWriteService,
} from './quest-media-write.service';
import type { QuestBannerKey } from './quest-media.validation';
import type { QuestEconomicCommitFence } from './quest-task.contract';
import type { Quest } from './schemas/quest.schema';
import {
  bootPgPointSchema,
  describePgPointRecorded,
  freezePgPointClock,
  insertPgQuestMediaCleanup,
  insertPgQuestMediaCommands,
  insertPgQuests,
  pgPointRecordedServiceCalls,
  readPgQuestMediaCleanup,
  readPgQuestMediaCommands,
  readPgQuests,
  truncatePgTables,
  withBrokenPgTable,
} from './testing/postgres-point-recording-kit';

jest.mock('node:crypto', () => {
  const crypto =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return { ...crypto, randomUUID: jest.fn(crypto.randomUUID) };
});
jest.mock('node:timers/promises', () => {
  const timers = jest.requireActual<typeof import('node:timers/promises')>(
    'node:timers/promises',
  );
  return { ...timers, setTimeout: jest.fn(timers.setTimeout) };
});

type Row = Record<string, unknown>;
type Role = QuestBannerKey;

const RECORDINGS = path.join(
  __dirname,
  '../test-support/recorded/quest-media-p12',
);
const NOON = Date.parse('2026-11-29T05:00:00.000Z');
const OLD = new Date('2026-11-28T05:00:00.000Z');
const START = new Date('2026-12-01T05:00:00.000Z');
const END = new Date('2026-12-31T05:00:00.000Z');
const REQUEST = 'synthetic-media-p12';
const ATTEMPT = 'synthetic-prior-attempt';
const MARKER = 'synthetic-qa-marker';
const NONCE = 'synthetic-cleanup-nonce';
const ROLES = [
  'banner_en',
  'banner_th',
  'sub_banner_en',
  'sub_banner_th',
] as const;

const oid = (n: number) =>
  new Types.ObjectId(`64031200000000000000${n.toString(16).padStart(4, '0')}`);

const QUEST = oid(1);
const OTHER_QUEST = oid(2);
const QA_KEY = `qa-cleanup:${REQUEST}:${ATTEMPT}`;

const NOT_POSTGRES = new Set([
  // Postgres `quest_media_cleanup.status` enforces CHECK (status IN ('pending', 'deleted')),
  // so invalid BSON string 'synthetic-other-status' cannot be seeded in PG.
  '108-qa-journal-wrong-status.json',
]);

const digest = (value: string) =>
  createHash('sha256').update(value).digest('hex');

function asset(
  role: Role = 'banner_en',
  ownerKey = REQUEST,
  ownerAttemptToken = ATTEMPT,
  label?: string,
): CommandOwnedStoredMediaAsset {
  const name = label ? `${label}.png` : `${role}.png`;
  return {
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: ownerKey,
    owner_attempt_token: ownerAttemptToken,
    url: `https://media.example/quests/${ownerAttemptToken}/${name}`,
    bucket: 'synthetic-quest-media',
    object_key: `quests/${ownerAttemptToken}/${name}`,
    sha256: digest(`synthetic bytes for ${role}`),
    original_name: `${role}.png`,
    content_type: 'image/png',
  };
}

function plan(
  role: Role = 'banner_en',
  entry: CommandOwnedStoredMediaAsset = asset(role),
  uploadState: 'planned' | 'confirmed' = 'confirmed',
) {
  return {
    role,
    folder: 'quests' as const,
    asset: entry,
    upload_state: uploadState,
  };
}

function command(overrides: Row = {}): Row {
  return {
    _id: oid(10),
    request_key: REQUEST,
    payload_hash: digest('synthetic payload'),
    quest_id: QUEST,
    expected_revision: 0,
    status: 'committed',
    attempt_token: ATTEMPT,
    attempts: 1,
    planned_assets: ROLES.map((role) => plan(role)),
    superseded_assets: [],
    committed_revision: 1,
    createdAt: OLD,
    updatedAt: OLD,
    ...overrides,
  };
}

function quest(overrides: Row = {}): Row {
  return {
    _id: QUEST,
    name: 'Synthetic media quest',
    status: 'scheduled',
    start_date: START,
    end_date: END,
    campaign_revision: 1,
    createdAt: OLD,
    updatedAt: OLD,
    ...overrides,
  };
}

function tombstone(overrides: Row = {}): Row {
  return {
    _id: oid(20),
    cleanup_key: REQUEST,
    quest_id: QUEST,
    replacement_revision: 1,
    reason: 'replaced-after-commit',
    status: 'pending',
    attempts: 0,
    payload_hash: digest('synthetic prior tombstone'),
    asset: asset(),
    createdAt: OLD,
    updatedAt: OLD,
    ...overrides,
  };
}

function upload(role: Role): QuestMediaWriteInput['uploads'][number] {
  const buffer = Buffer.from(`synthetic bytes for ${role}`);
  return {
    role,
    file: {
      fieldname: role,
      originalname: `${role}.png`,
      mimetype: 'image/png',
      size: buffer.length,
      buffer,
    } as Express.Multer.File,
  };
}

async function writeInput({
  roles = ['banner_en'],
  ...input
}: Partial<QuestMediaWriteInput> & {
  roles?: readonly Role[];
} = {}): Promise<QuestMediaWriteInput> {
  const fields = {
    requestKey: REQUEST,
    questId: QUEST,
    expectedRevision: 0,
    questPatch: {
      name: 'Synthetic edited quest',
      start_date: START,
      end_date: END,
    },
    uploads: roles.map(upload),
    ...input,
  };
  return {
    ...fields,
    payloadHash: input.payloadHash ?? (await questMediaPayloadHash(fields)),
  };
}

function outcomeError(error: unknown) {
  if (error instanceof HttpException) {
    return { status: error.getStatus(), body: error.getResponse() };
  }
  if (!(error instanceof Error)) throw error;
  return { name: error.name, message: error.message };
}

function questAnswer(saved: Quest) {
  const row = saved as unknown as Row & { toObject?: () => Row };
  const presenter = Object.create(PointService.prototype) as {
    adminQuestRecord(value: Row, options: { canonicalize: true }): Row;
  };
  const auditFields = [
    'name',
    'start_date',
    'end_date',
    'description_en',
    'description_th',
    'facebook_post',
    'facebook_page',
    'line',
    'quest_type',
    'status',
  ];
  return {
    answer: row.toObject?.() ?? row,
    sanitized: sanitizeAdminQuestRecord(row),
    warnings: questConfigWarnings(row),
    audit: Object.fromEntries(
      auditFields.map((field) => [
        field,
        row[field] === undefined ? { $undefined: true } : row[field],
      ]),
    ),
    admin: presenter.adminQuestRecord(row, { canonicalize: true }),
  };
}

type Action = {
  call: Row;
  run: () => unknown;
  expectError?: number | string;
};

describePgPointRecorded('quest-media-p12 PG19 recorded parity (#6424)', () => {
  jest.setTimeout(120_000);

  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let txAdapter: DirectPgTransactionAdapter;

  const mediaCalls = callLog();
  const fenceCalls = callLog();
  const logs: string[][] = [];

  let writeAdapter: QuestMediaWritePostgresAdapter;
  let cleanupAdapter: QuestMediaCleanupPostgresAdapter;
  let qaAdapter: QuestMediaQaPostgresAdapter;
  let cleanup: QuestMediaCleanupService;
  let writer: QuestMediaWriteService;
  let qa: QuestMediaQaService;

  let prepareHook: (prepared: PreparedCommandOwnedUpload) => Promise<void>;
  let putHook: (prepared: PreparedCommandOwnedUpload) => Promise<void>;
  let deleteHook: (entry: CommandOwnedStoredMediaAsset) => Promise<void>;
  let absenceHook: (entry: CommandOwnedStoredMediaAsset) => Promise<void>;
  let duplicateCount = 0;

  const switches = [
    'NODE_ENV',
    'QUEST_MEDIA_QA_ENABLED',
    'CRON_ENABLED',
    'SCHEDULER_LOCK_ENABLED',
    'APP_ENV',
    'RAILWAY_ENVIRONMENT',
    'RAILWAY_ENVIRONMENT_NAME',
  ] as const;
  let initialSwitches: Map<string, string | undefined>;

  const replay = pgPointRecordedServiceCalls(RECORDINGS, {
    effects: {
      media: mediaCalls.source,
      fence: fenceCalls.source,
      logs: {
        begin: () => {
          logs.length = 0;
          for (const level of ['error', 'warn', 'log'] as const) {
            jest
              .spyOn(Logger.prototype, level)
              .mockImplementation((...args) => {
                logs.push([level, ...args.map((arg) => String(arg))]);
              });
          }
        },
        end: () => logs.splice(0),
      },
    },
    normalizeStep(name, live, recorded) {
      if (name === '23-index-command-refused') {
        const recLogs =
          (recorded.effects?.logs as string[][] | undefined) ?? [];
        const liveLogs = (live.effects.logs as string[][] | undefined) ?? [];
        if (
          liveLogs.length === 1 &&
          liveLogs[0][0] === 'error' &&
          liveLogs[0][1].startsWith(
            'Quest media command index setup failed:',
          ) &&
          recLogs.length === 1 &&
          recLogs[0][0] === 'error' &&
          recLogs[0][1].startsWith('Quest media command index setup failed:')
        ) {
          return {
            live: {
              ...live,
              effects: { ...live.effects, logs: recLogs },
            },
            recorded,
          };
        }
      }
      return { live, recorded };
    },
  });

  function makeServices() {
    const media: Pick<
      StoredMediaService,
      | 'prepareCommandOwned'
      | 'putCommandOwned'
      | 'deleteCommandOwnedStrict'
      | 'verifyCommandOwnedAbsentStrict'
    > = {
      async prepareCommandOwned(
        file: Express.Multer.File,
        folder: string,
        requestKey: string,
        attempt: string,
      ) {
        const role = file.fieldname as Role;
        const prepared = {
          asset: asset(role, requestKey, attempt),
          file,
          access: 'public',
        } as const;
        mediaCalls.record(
          'prepareCommandOwned',
          { ...file, buffer: file.buffer.toString('utf8') },
          folder,
          requestKey,
          attempt,
        );
        await prepareHook(prepared);
        return prepared;
      },
      async putCommandOwned(
        prepared: PreparedCommandOwnedUpload,
        timeout: number,
      ) {
        mediaCalls.record(
          'putCommandOwned',
          {
            ...prepared,
            file: {
              ...prepared.file,
              buffer: prepared.file.buffer.toString('utf8'),
            },
          },
          timeout,
        );
        await putHook(prepared);
        return prepared.asset;
      },
      async deleteCommandOwnedStrict(
        entry: CommandOwnedStoredMediaAsset,
        folder: string,
        timeout: number,
      ) {
        mediaCalls.record('deleteCommandOwnedStrict', entry, folder, timeout);
        await deleteHook(entry);
      },
      async verifyCommandOwnedAbsentStrict(
        entry: CommandOwnedStoredMediaAsset,
        folder: string,
        timeout: number,
      ) {
        mediaCalls.record(
          'verifyCommandOwnedAbsentStrict',
          entry,
          folder,
          timeout,
        );
        await absenceHook(entry);
      },
    };
    const storedMedia = media as StoredMediaService;

    cleanupAdapter = new QuestMediaCleanupPostgresAdapter(pool, schema);
    writeAdapter = new QuestMediaWritePostgresAdapter(pool, schema);
    qaAdapter = new QuestMediaQaPostgresAdapter(pool, schema);

    // Track duplicate key conflicts on PG (matching Mongo commandFailed 11000 counter).
    const rawInsertCommand = writeAdapter.insertCommand.bind(writeAdapter);
    writeAdapter.insertCommand = async (row) => {
      const res = await rawInsertCommand(row);
      if (res === 'duplicate') duplicateCount += 1;
      return res;
    };
    const rawCommitQuest = writeAdapter.commitQuestMedia.bind(writeAdapter);
    writeAdapter.commitQuestMedia = async (commit, tx) => {
      try {
        const res = await rawCommitQuest(commit, tx);
        if (res === 'stale' && commit.expectedRevision === 0) {
          const exists = await writeAdapter.currentQuest(commit.questId);
          if (exists) duplicateCount += 1;
        }
        return res;
      } catch (err) {
        if (
          err &&
          typeof err === 'object' &&
          'name' in err &&
          (err as { name?: string }).name === 'DuplicateKeyError'
        ) {
          duplicateCount += 1;
        }
        throw err;
      }
    };

    cleanup = new QuestMediaCleanupService(cleanupAdapter, storedMedia);
    writer = new QuestMediaWriteService(storedMedia, cleanup, writeAdapter);
    qa = new QuestMediaQaService(qaAdapter, cleanup);
  }

  function journal(
    overrides: Partial<Parameters<QuestMediaCleanupService['journal']>[0]> = {},
  ) {
    return {
      cleanupKey: REQUEST,
      questId: QUEST,
      replacementRevision: 1,
      reason: 'replaced-after-commit' as const,
      assets: [asset()],
      ...overrides,
    };
  }

  async function reset(name: string) {
    const stepNumber = Number(name.split('-')[0]);
    const now = new Date(NOON + stepNumber * 60_000);
    freezePgPointClock(now);
    let sequence = 0;
    jest
      .mocked(randomUUID)
      .mockImplementation(
        () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`,
      );
    jest
      .mocked(delay)
      .mockImplementation(
        jest.requireActual<typeof import('node:timers/promises')>(
          'node:timers/promises',
        ).setTimeout,
      );
    duplicateCount = 0;
    process.env.NODE_ENV = 'test';
    process.env.QUEST_MEDIA_QA_ENABLED = 'true';
    process.env.CRON_ENABLED = 'true';
    process.env.SCHEDULER_LOCK_ENABLED = '';
    delete process.env.APP_ENV;
    delete process.env.RAILWAY_ENVIRONMENT;
    delete process.env.RAILWAY_ENVIRONMENT_NAME;
    await truncatePgTables(pool, schema, [
      'quest_media_cleanup',
      'quest_media_write_commands',
      'quests',
    ]);
    prepareHook = putHook = deleteHook = absenceHook = async () => undefined;
    makeServices();
  }

  function step(
    name: string,
    make: () => Action | Promise<Action>,
    options: { cold?: boolean } = {},
  ) {
    it(name, async () => {
      await reset(name);
      if (!options.cold) {
        cleanup.onModuleInit();
        writer.onModuleInit();
        await Promise.resolve();
      }
      const action = await make();
      const at = new Date();
      await replay(name, { at, ...action.call }, async () => {
        try {
          const value = await action.run();
          expect(action.expectError).toBeUndefined();
          return { ok: value ?? null };
        } catch (error) {
          const detail = outcomeError(error);
          if (action.expectError === undefined) throw error;
          expect(
            typeof action.expectError === 'number'
              ? detail.status
              : detail.message,
          ).toBe(action.expectError);
          return { error: detail };
        }
      });
    });
  }

  function execute(
    input: QuestMediaWriteInput,
    expectError?: number | string,
  ): Action {
    const { commitFence, uploads, ...payload } = input;
    return {
      call: {
        operation: 'execute',
        ...payload,
        roles: uploads.map(({ role }) => role),
        commitFence: Boolean(commitFence),
      },
      run: async () => questAnswer(await writer.execute(input)),
      expectError,
    };
  }

  function fence(mode: 'commit' | 'abort'): QuestEconomicCommitFence {
    return async <T>(operation: Parameters<QuestEconomicCommitFence>[0]) =>
      txAdapter.run(async (tx) => {
        fenceCalls.record('commitFence', mode, true);
        await insertQuestRow(
          postgresExecutorOf(tx),
          pgTable('quests', schema),
          quest({ _id: OTHER_QUEST }),
        );
        const saved = await operation(
          { has_outbox: false, has_progress: false, has_award: false },
          tx as never,
        );
        if (mode === 'abort') {
          expect(saved).not.toBeNull();
          throw new Error('synthetic caller abort');
        }
        return saved as T;
      });
  }

  beforeAll(async () => {
    initialSwitches = new Map(switches.map((key) => [key, process.env[key]]));
    ({ server, pool, schema } = await bootPgPointSchema('qmp12'));
    txAdapter = new DirectPgTransactionAdapter(pool);
  });

  afterAll(async () => {
    jest.useRealTimers();
    for (const excluded of NOT_POSTGRES) {
      replay.markExcluded(excluded);
    }
    try {
      checkEveryStepReplayed(replay.unreplayed(), RECORDINGS, jestRunFilter());
    } finally {
      await server?.stop();
    }
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    for (const [key, value] of initialSwitches) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  step(
    '01-boot-indexes',
    () => ({
      call: { operation: 'onModuleInit (cleanup and writer)' },
      async run() {
        const writerIdx = jest.spyOn(writeAdapter, 'ensureIndexes');
        const cleanupIdx = jest.spyOn(cleanupAdapter, 'ensureIndexes');
        cleanup.onModuleInit();
        await cleanupIdx.mock.results[0].value;
        writer.onModuleInit();
        await writerIdx.mock.results[0].value;
      },
    }),
    { cold: true },
  );

  step('02-create-new-quest', async () =>
    execute(
      await writeInput({
        roles: ROLES,
        qaMarker: MARKER,
        qaCleanupNonceHash: digest(NONCE),
        questPatch: {
          name: 'Synthetic live quest',
          start_date: OLD,
          end_date: END,
        },
      }),
    ),
  );

  step('03-replace-owned-banner', async () => {
    await insertPgQuestMediaCommands(pool, schema, [command()]);
    await insertPgQuests(pool, schema, [
      quest({
        banner_en: asset().url,
        banner_assets: { banner_en: asset() },
        tasks: [{ offer: oid(900), offer_id: 42, extra_point: 12 }],
      }),
    ]);
    return execute(
      await writeInput({
        requestKey: 'synthetic-media-p12-replacement',
        expectedRevision: 1,
      }),
    );
  });

  const economicCases: Array<{
    name: string;
    campaign?: number;
    config?: number;
    freeze?: Date | null;
    rival?: Row;
    expectError?: number;
  }> = [
    { name: '04-economic-zero-present', campaign: 0, config: 0 },
    { name: '05-economic-zero-absent' },
    {
      name: '06-economic-nonzero-null-freeze',
      campaign: 2,
      config: 3,
      freeze: null,
    },
    {
      name: '07-economic-stale-config',
      campaign: 2,
      config: 3,
      rival: { config_revision: 4 },
      expectError: 409,
    },
    {
      name: '08-economic-starts-now',
      campaign: 2,
      config: 3,
      rival: { start_date: 'step-clock' },
      expectError: 409,
    },
    {
      name: '09-economic-published',
      campaign: 2,
      config: 3,
      rival: { publication_status: 'published' },
      expectError: 409,
    },
    {
      name: '10-economic-frozen',
      campaign: 2,
      config: 3,
      rival: { task_v2_state_frozen_at: OLD },
      expectError: 409,
    },
  ];

  for (const scenario of economicCases) {
    step(scenario.name, async () => {
      const target = quest({ publication_status: 'draft' });
      delete target.campaign_revision;
      if (scenario.campaign !== undefined) {
        target.campaign_revision = scenario.campaign;
      }
      if (scenario.config !== undefined) {
        Object.assign(target, { config_revision: scenario.config });
      }
      if (scenario.freeze !== undefined) {
        Object.assign(target, { task_v2_state_frozen_at: scenario.freeze });
      }
      await insertPgQuests(pool, schema, [target]);
      const { rival } = scenario;
      if (rival) {
        putHook = async () => {
          if ('config_revision' in rival) {
            await pool.query(
              `UPDATE "${schema}".quests SET config_revision = $1 WHERE id = $2`,
              [rival.config_revision, QUEST.toHexString()],
            );
          } else if ('start_date' in rival) {
            await pool.query(
              `UPDATE "${schema}".quests SET start_date = $1::timestamptz WHERE id = $2`,
              [new Date().toISOString(), QUEST.toHexString()],
            );
          } else if ('publication_status' in rival) {
            await pool.query(
              `UPDATE "${schema}".quests SET publication_status = $1 WHERE id = $2`,
              [rival.publication_status, QUEST.toHexString()],
            );
          } else if ('task_v2_state_frozen_at' in rival) {
            await pool.query(
              `UPDATE "${schema}".quests SET task_v2_state_frozen_at = $1::timestamptz WHERE id = $2`,
              [
                (rival.task_v2_state_frozen_at as Date).toISOString(),
                QUEST.toHexString(),
              ],
            );
          }
        };
      }
      return execute(
        await writeInput({
          expectedRevision: scenario.campaign ?? 0,
          expectedConfigRevision: scenario.config ?? 0,
          economicChange: true,
          requireDraftPublication: true,
          taskV2EconomicChange: true,
          commitFence: fence('commit'),
        }),
        scenario.expectError,
      );
    });
  }

  async function seedReplay(overrides: Row = {}, input = writeInput()) {
    const payload = await input;
    await insertPgQuestMediaCommands(pool, schema, [
      command({ payload_hash: payload.payloadHash, ...overrides }),
    ]);
    return payload;
  }

  step('11-replay-committed-key', async () => {
    const input = await seedReplay();
    await insertPgQuests(pool, schema, [
      quest({
        media_command_key: REQUEST,
        media_attempt_token: ATTEMPT,
        banner_en: asset().url,
      }),
    ]);
    return execute(input);
  });

  step('12-replay-conflicting-payload', async () => {
    await seedReplay();
    return execute(
      await writeInput({
        questPatch: { name: 'Different synthetic payload' },
      }),
      409,
    );
  });

  step('13-replay-failed-cleanup-pending', async () => {
    const input = await seedReplay({
      status: 'failed',
      committed_revision: undefined,
    });
    await insertPgQuestMediaCleanup(pool, schema, [
      tombstone({
        reason: 'precommit-failure',
        delete_confirm_after: START,
      }),
    ]);
    return execute(input, 503);
  });

  step('14-replay-failed-after-cleanup', async () => {
    const input = await seedReplay({
      status: 'failed',
      committed_revision: undefined,
    });
    await insertPgQuestMediaCleanup(pool, schema, [
      tombstone({
        reason: 'precommit-failure',
        status: 'deleted',
        deleted_at: OLD,
      }),
    ]);
    return execute(input);
  });

  function expectInFlightTimeout(input: QuestMediaWriteInput): Action {
    const pending = jest.mocked(delay);
    pending.mockClear();
    const elapsed = [4_999, 1];
    let waits = 0;
    pending.mockImplementation(async (ms) => {
      expect(ms).toBe(25);
      expect(waits).toBeLessThan(elapsed.length);
      jest.setSystemTime(Date.now() + elapsed[waits++]);
    });
    const action = execute(input, 409);
    return {
      ...action,
      async run() {
        try {
          return await action.run();
        } catch (error) {
          expect(error).toMatchObject({ response: { code: 'IN_FLIGHT' } });
          expect(waits).toBe(2);
          throw error;
        }
      },
    };
  }

  step('15-replay-in-flight-timeout', async () =>
    expectInFlightTimeout(
      await seedReplay({
        status: 'uploading',
        committed_revision: undefined,
      }),
    ),
  );

  step('16-two-first-writes-one-key', async () => {
    const input = await writeInput();
    let enteredPrepare!: () => void;
    const firstInPrepare = new Promise<void>((resolve) => {
      enteredPrepare = resolve;
    });
    let releaseFirst!: () => void;
    const firstMayContinue = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let preparations = 0;
    prepareHook = async () => {
      if (++preparations === 1) {
        enteredPrepare();
        await firstMayContinue;
      }
    };
    return {
      call: {
        operation: 'two execute calls',
        requestKey: input.requestKey,
        questId: input.questId,
      },
      async run() {
        const first = writer.execute(input);
        await firstInPrepare;
        try {
          const winner = await writer.execute(input);
          releaseFirst();
          const loser = await first;
          expect(duplicateCount).toBe(1);
          expect(loser.media_attempt_token).toBe(winner.media_attempt_token);
          return {
            winner: questAnswer(winner),
            loser: questAnswer(loser),
            duplicateCount,
          };
        } finally {
          releaseFirst();
          await first.catch(() => undefined);
        }
      },
    };
  });

  step('17-stale-before-upload', async () => {
    await insertPgQuests(pool, schema, [quest({ campaign_revision: 3 })]);
    return execute(await writeInput({ expectedRevision: 2 }), 409);
  });

  step('18-missing-quest-nonzero-revision', async () =>
    execute(await writeInput({ expectedRevision: 2 }), 409),
  );

  step('19-sessionless-lost-cas', async () => {
    await insertPgQuests(pool, schema, [quest()]);
    putHook = async () => {
      await pool.query(
        `UPDATE "${schema}".quests SET campaign_revision = 2 WHERE id = $1`,
        [QUEST.toHexString()],
      );
    };
    return execute(await writeInput({ expectedRevision: 1 }), 409);
  });

  function insertRivalQuest() {
    putHook = async () => {
      await insertPgQuests(pool, schema, [quest({ campaign_revision: 2 })]);
    };
  }

  step('20-sessionless-upsert-meets-rival', async () => {
    insertRivalQuest();
    const action = execute(await writeInput(), 409);
    return {
      ...action,
      async run() {
        try {
          return await action.run();
        } finally {
          expect(duplicateCount).toBe(1);
        }
      },
    };
  });

  step('21-upload-fails', async () => {
    putHook = async () => {
      throw new Error('synthetic upload refused');
    };
    return execute(await writeInput(), 'synthetic upload refused');
  });

  step('22-upload-fence-lost', async () => {
    putHook = async () => {
      await pool.query(
        `UPDATE "${schema}".quest_media_write_commands
           SET planned_assets = jsonb_set(planned_assets, '{0,upload_state}', '"confirmed"')
           WHERE request_key = $1`,
        [REQUEST],
      );
    };
    return execute(await writeInput(), 'Quest media command fence was lost');
  });

  step(
    '23-index-command-refused',
    async () => {
      const input = await writeInput();
      const action = execute(input, 503);
      return {
        ...action,
        run: () =>
          withBrokenPgTable(
            pool,
            schema,
            'quest_media_write_commands',
            async () => action.run(),
          ),
      };
    },
    { cold: true },
  );

  step('24-transaction-commit', async () => {
    await insertPgQuests(pool, schema, [quest({ config_revision: 2 })]);
    return execute(
      await writeInput({
        expectedRevision: 1,
        expectedConfigRevision: 2,
        economicChange: true,
        commitFence: fence('commit'),
      }),
    );
  });

  step('25-transaction-abort-keeps-quest-and-marker', async () => {
    const existing = quest({ config_revision: 2 });
    await insertPgQuests(pool, schema, [existing]);
    const action = execute(
      await writeInput({
        expectedRevision: 1,
        expectedConfigRevision: 2,
        economicChange: true,
        commitFence: fence('abort'),
      }),
      'synthetic caller abort',
    );
    return {
      ...action,
      async run() {
        try {
          return await action.run();
        } finally {
          const rows = await readPgQuests(pool, schema);
          expect(
            rows.find((r) => String(r._id) === QUEST.toHexString()),
          ).toMatchObject({
            _id: QUEST,
            campaign_revision: 1,
            config_revision: 2,
          });
          expect(
            rows.find((r) => String(r._id) === OTHER_QUEST.toHexString()),
          ).toBeUndefined();
        }
      },
    };
  });

  step('26-transaction-duplicate-aborts-once', async () => {
    insertRivalQuest();
    const action = execute(
      await writeInput({ commitFence: fence('commit') }),
      409,
    );
    return {
      ...action,
      async run() {
        try {
          return await action.run();
        } finally {
          expect(duplicateCount).toBe(1);
          const rows = await readPgQuests(pool, schema);
          expect(
            rows.find((r) => String(r._id) === OTHER_QUEST.toHexString()),
          ).toBeUndefined();
        }
      },
    };
  });

  function callService(
    operation: string,
    run: Action['run'],
    args: Row = {},
    expectError?: Action['expectError'],
  ): Action {
    return { call: { operation, ...args }, run, expectError };
  }

  step('27-legacy-crons-off', () => {
    process.env.CRON_ENABLED = 'false';
    return callService('all three legacy crons', async () => {
      await writer.recoverExpiredCommands();
      await writer.recoverCommittedReplacementCleanup();
      await cleanup.retryPending();
    });
  });

  step('28-recover-expired-commands-batch', async () => {
    const recovered = Array.from({ length: 100 }, (_, index) => {
      const token = `synthetic-recovery-attempt-${index}`;
      const requestKey = `synthetic-recovery-key-${index}`;
      return {
        command: command({
          _id: oid(100 + index),
          quest_id: oid(400 + index),
          request_key: requestKey,
          attempt_token: token,
          status: 'committing',
          ...(index % 2 ? { lease_expires_at: new Date() } : {}),
          planned_assets: [],
        }),
        quest: quest({
          _id: oid(400 + index),
          media_command_key: requestKey,
          media_attempt_token: token,
        }),
      };
    });
    const compensated = command({
      _id: oid(50),
      request_key: 'synthetic-recovery-compensated',
      quest_id: QUEST,
      status: 'compensating',
      planned_assets: [
        plan('banner_en', asset('banner_en', 'synthetic-recovery-compensated')),
      ],
      lease_expires_at: OLD,
    });
    await insertPgQuestMediaCommands(pool, schema, [
      ...[...recovered].reverse().map(({ command: entry }) => entry),
      compensated,
      command({
        _id: oid(51),
        request_key: 'synthetic-recovery-future-lease',
        status: 'uploading',
        lease_expires_at: START,
      }),
      command({ _id: oid(52), request_key: 'synthetic-recovery-committed' }),
      command({
        _id: oid(53),
        request_key: 'synthetic-recovery-failed',
        status: 'failed',
      }),
    ]);
    await insertPgQuests(
      pool,
      schema,
      recovered.map(({ quest: entry }) => entry),
    );
    return callService('recoverExpiredCommands', async () => {
      await writer.recoverExpiredCommands();
      const cmds = await readPgQuestMediaCommands(pool, schema);
      expect(cmds.filter((c) => c.status === 'committing').length).toBe(1);
      expect(
        cmds.find((c) => c.request_key === 'synthetic-recovery-key-99'),
      ).toMatchObject({ status: 'committing' });
      expect(
        cmds.find((c) => String(c._id) === oid(50).toHexString()),
      ).toMatchObject({ status: 'failed' });
    });
  });

  step('29-recover-replacement-cleanup', async () => {
    const prior = command({
      request_key: 'synthetic-replacement-owner',
      _id: oid(11),
    });
    const previousAsset = asset('banner_en', String(prior.request_key));
    prior.planned_assets = [plan('banner_en', previousAsset)];
    await insertPgQuestMediaCommands(pool, schema, [
      command({ superseded_assets: [previousAsset] }),
      prior,
      command({
        _id: oid(12),
        request_key: 'synthetic-replacement-stamped',
        superseded_assets: [previousAsset],
        replacement_cleanup_completed_at: OLD,
      }),
      command({
        _id: oid(13),
        request_key: 'synthetic-replacement-uploading',
        superseded_assets: [previousAsset],
        status: 'uploading',
      }),
    ]);
    return callService('recoverCommittedReplacementCleanup', () =>
      writer.recoverCommittedReplacementCleanup(),
    );
  });

  step('30-journal-new-tombstone', () => {
    const input = journal();
    return callService('journal', () => cleanup.journal(input), input);
  });

  step('31-journal-existing-stamps-only', async () => {
    const existing = tombstone({
      attempts: 4,
      last_error: 'synthetic historical refusal',
    });
    await insertPgQuestMediaCleanup(pool, schema, [existing]);
    const input = journal({ replacementRevision: 2 });
    return callService(
      'journal',
      async () => {
        await cleanup.journal(input);
        const rows = await readPgQuestMediaCleanup(pool, schema);
        expect(
          rows.find((r) => String(r._id) === oid(20).toHexString()),
        ).toMatchObject({
          attempts: 4,
          last_error: 'synthetic historical refusal',
          updatedAt: new Date(),
        });
      },
      input,
    );
  });

  step('32-journal-unverified-asset', () => {
    const input = journal({
      assets: [{ ...asset(), owner_attempt_token: '' }],
    });
    return callService(
      'journal',
      () => cleanup.journal(input),
      input,
      'Refusing to tombstone unverified quest media',
    );
  });

  step('33-cleanup-pages-by-id', async () => {
    const entries = Array.from({ length: 101 }, (_, index) =>
      tombstone({
        _id: oid(300 + index),
        asset: asset('banner_en', REQUEST, ATTEMPT, `paged-${index}`),
        ...(index === 100 ? {} : { lease_expires_at: START }),
      }),
    );
    await insertPgQuestMediaCleanup(pool, schema, [
      ...[...entries].reverse(),
      tombstone({ _id: oid(299), cleanup_key: 'synthetic-other-cleanup' }),
      tombstone({ _id: oid(298), status: 'deleted' }),
    ]);
    await insertPgQuestMediaCommands(pool, schema, [
      command({
        planned_assets: [
          plan('banner_en', asset('banner_en', REQUEST, ATTEMPT, 'paged-100')),
        ],
      }),
    ]);
    return callService(
      'runForKey',
      async () => {
        await cleanup.runForKey(REQUEST);
        const rows = await readPgQuestMediaCleanup(pool, schema);
        expect(
          rows.find((r) => String(r._id) === oid(400).toHexString()),
        ).toMatchObject({ status: 'deleted' });
      },
      { cleanupKey: REQUEST },
    );
  });

  step('34-claim-lease-and-confirm-boundaries', async () => {
    const now = new Date();
    const assets = [
      'missing',
      'due-lease',
      'due-confirm',
      'live-lease',
      'wait-confirm',
    ].map((name) => asset('banner_en', REQUEST, ATTEMPT, name));
    await insertPgQuestMediaCommands(pool, schema, [
      command({
        planned_assets: assets.map((entry) => plan('banner_en', entry)),
      }),
    ]);
    await insertPgQuestMediaCleanup(pool, schema, [
      tombstone({ _id: oid(20), asset: assets[0] }),
      tombstone({ _id: oid(21), asset: assets[1], lease_expires_at: now }),
      tombstone({
        _id: oid(22),
        asset: assets[2],
        delete_confirm_after: now,
      }),
      tombstone({
        _id: oid(23),
        asset: assets[3],
        lease_expires_at: START,
        delete_confirm_after: now,
      }),
      tombstone({
        _id: oid(24),
        asset: assets[4],
        lease_expires_at: now,
        delete_confirm_after: START,
      }),
    ]);
    return callService(
      'runForKey',
      async () => {
        await cleanup.runForKey(REQUEST);
        const rows = await readPgQuestMediaCleanup(pool, schema);
        expect(rows.filter((r) => r.status === 'deleted').length).toBe(3);
        expect(
          rows.filter((r) => r.status === 'pending' && r.attempts === 0).length,
        ).toBe(2);
      },
      { cleanupKey: REQUEST },
    );
  });

  step('35-claim-status-lost-after-page-read', async () => {
    await insertPgQuestMediaCleanup(pool, schema, [tombstone()]);
    await insertPgQuestMediaCommands(pool, schema, [command()]);
    const origPending = cleanupAdapter.pendingTombstones.bind(cleanupAdapter);
    jest
      .spyOn(cleanupAdapter, 'pendingTombstones')
      .mockImplementationOnce(async (...args) => {
        const result = await origPending(...args);
        await pool.query(
          `UPDATE "${schema}".quest_media_cleanup SET status = 'deleted' WHERE id = $1`,
          [oid(20).toHexString()],
        );
        return result;
      });
    return callService('runForKey', () => cleanup.runForKey(REQUEST), {
      cleanupKey: REQUEST,
    });
  });

  const ownershipCases: readonly [string, () => Row | undefined][] = [
    ['36-owner-command-missing', () => undefined],
    [
      '37-owner-key-mismatch',
      () => ({ request_key: 'synthetic-other-command-key' }),
    ],
    [
      '38-owner-attempt-mismatch',
      () => ({ attempt_token: 'synthetic-other-attempt' }),
    ],
    [
      '39-owner-object-key-mismatch',
      () => ({
        planned_assets: [
          plan('banner_en', {
            ...asset(),
            object_key: 'quests/synthetic-other-object.png',
          }),
        ],
      }),
    ],
    [
      '40-owner-url-mismatch',
      () => ({
        planned_assets: [
          plan('banner_en', {
            ...asset(),
            url: 'https://media.example/synthetic-other.png',
          }),
        ],
      }),
    ],
    [
      '41-owner-predicates-split-between-plans',
      () => ({
        planned_assets: [
          plan('banner_en', {
            ...asset(),
            object_key: 'quests/synthetic-other-object.png',
          }),
          plan('banner_th', {
            ...asset(),
            url: 'https://media.example/synthetic-other.png',
          }),
        ],
      }),
    ],
  ];

  for (const [name, owner] of ownershipCases) {
    step(name, async () => {
      const override = owner();
      if (override) {
        await insertPgQuestMediaCommands(pool, schema, [command(override)]);
      }
      await insertPgQuestMediaCleanup(pool, schema, [tombstone()]);
      return callService(
        'runForKey',
        async () => {
          await cleanup.runForKey(REQUEST);
          const rows = await readPgQuestMediaCleanup(pool, schema);
          expect(
            rows.find((r) => String(r._id) === oid(20).toHexString()),
          ).toMatchObject({
            status: 'pending',
            last_error: 'Command ownership could not be re-verified',
          });
        },
        { cleanupKey: REQUEST },
      );
    });
  }

  const referenceSlots = [
    ...ROLES,
    'sub_banner_right_en',
    'sub_banner_right_th',
    'card_banner_en',
    'card_banner_th',
  ];
  for (const [index, role] of referenceSlots.entries()) {
    for (const nested of [false, true]) {
      const number = 42 + index * 2 + Number(nested);
      step(
        `${number}-reference-${role.replaceAll('_', '-')}-${nested ? 'asset' : 'flat'}`,
        async () => {
          await insertPgQuests(pool, schema, [
            quest(
              nested
                ? { banner_assets: { [role]: { url: asset().url } } }
                : { [role]: asset().url },
            ),
          ]);
          await insertPgQuestMediaCommands(pool, schema, [command()]);
          await insertPgQuestMediaCleanup(pool, schema, [tombstone()]);
          return callService(
            'runForKey',
            async () => {
              await cleanup.runForKey(REQUEST);
              const rows = await readPgQuestMediaCleanup(pool, schema);
              expect(
                rows.find((r) => String(r._id) === oid(20).toHexString()),
              ).toMatchObject({
                status: 'pending',
                last_error: 'Object is still referenced by a quest',
              });
            },
            { cleanupKey: REQUEST },
          );
        },
      );
    }
  }

  step('58-precommit-first-delete-quiescence', async () => {
    await insertPgQuestMediaCommands(pool, schema, [command()]);
    await insertPgQuestMediaCleanup(pool, schema, [
      tombstone({ reason: 'precommit-failure' }),
    ]);
    return callService('runForKey', () => cleanup.runForKey(REQUEST), {
      cleanupKey: REQUEST,
    });
  });

  step('59-precommit-confirms-absence-after-quiescence', async () => {
    await insertPgQuestMediaCommands(pool, schema, [command()]);
    await insertPgQuestMediaCleanup(pool, schema, [
      tombstone({
        reason: 'precommit-failure',
        initial_delete_completed_at: OLD,
        delete_confirm_after: new Date(),
      }),
    ]);
    return callService('runForKey', () => cleanup.runForKey(REQUEST), {
      cleanupKey: REQUEST,
    });
  });

  step('60-delete-refusal-releases-claim', async () => {
    await insertPgQuestMediaCommands(pool, schema, [command()]);
    await insertPgQuestMediaCleanup(pool, schema, [tombstone()]);
    deleteHook = async () => {
      throw new Error('synthetic object delete refused');
    };
    return callService('runForKey', () => cleanup.runForKey(REQUEST), {
      cleanupKey: REQUEST,
    });
  });

  step('61-absence-refusal-releases-claim', async () => {
    await insertPgQuestMediaCommands(pool, schema, [command()]);
    await insertPgQuestMediaCleanup(pool, schema, [tombstone()]);
    absenceHook = async () => {
      throw new Error('synthetic absence proof refused');
    };
    return callService('runForKey', () => cleanup.runForKey(REQUEST), {
      cleanupKey: REQUEST,
    });
  });

  step('62-retry-due-tombstones', async () => {
    const now = new Date();
    const assets = ['due', 'missing', 'live', 'future', 'deleted'].map(
      (label) => asset('banner_en', REQUEST, ATTEMPT, label),
    );
    await insertPgQuestMediaCommands(pool, schema, [
      command({
        planned_assets: assets.map((entry) => plan('banner_en', entry)),
      }),
    ]);
    await insertPgQuestMediaCleanup(pool, schema, [
      tombstone({ _id: oid(24), asset: assets[4], status: 'deleted' }),
      tombstone({
        _id: oid(23),
        asset: assets[3],
        lease_expires_at: now,
        delete_confirm_after: START,
      }),
      tombstone({
        _id: oid(22),
        asset: assets[2],
        lease_expires_at: START,
        delete_confirm_after: now,
      }),
      tombstone({ _id: oid(21), asset: assets[1] }),
      tombstone({
        _id: oid(20),
        asset: assets[0],
        lease_expires_at: now,
        delete_confirm_after: now,
      }),
    ]);
    return callService('retryPending', async () => {
      await cleanup.retryPending();
      const rows = await readPgQuestMediaCleanup(pool, schema);
      expect(rows.filter((r) => r.status === 'deleted').length).toBe(3);
    });
  });

  step('63-qa-readiness', () => callService('readiness', () => qa.readiness()));
  step('64-qa-status-missing-command', () =>
    callService('status', () => qa.status(REQUEST), { requestKey: REQUEST }),
  );

  step('65-qa-status-escapes-prefix-and-counts-each-branch', async () => {
    const requestKey = 'synthetic-status.[+]';
    await insertPgQuestMediaCommands(pool, schema, [
      command({ request_key: requestKey, qa_marker: MARKER }),
    ]);
    await insertPgQuests(pool, schema, [
      quest({
        media_command_key: requestKey,
        media_attempt_token: ATTEMPT,
        ...Object.fromEntries(ROLES.map((role) => [role, asset(role).url])),
      }),
    ]);
    await insertPgQuestMediaCleanup(pool, schema, [
      tombstone({ _id: oid(20), cleanup_key: requestKey }),
      tombstone({
        _id: oid(21),
        cleanup_key: `qa-cleanup:${requestKey}:${ATTEMPT}`,
      }),
      tombstone({
        _id: oid(22),
        cleanup_key: `qa-cleanup:${requestKey}:${ATTEMPT}`,
        asset: asset('banner_th'),
        status: 'deleted',
      }),
      tombstone({
        _id: oid(23),
        cleanup_key: `qa-cleanup:synthetic-statusX+:${ATTEMPT}`,
      }),
      tombstone({
        _id: oid(24),
        cleanup_key: `before-qa-cleanup:${requestKey}:${ATTEMPT}`,
      }),
    ]);
    return callService(
      'status',
      async () => {
        const status = await qa.status(requestKey);
        expect(status).toMatchObject({ pending_cleanup: 2 });
        return status;
      },
      { requestKey },
    );
  });

  const qaInput = {
    request_key: REQUEST,
    quest_id: QUEST.toHexString(),
    qa_marker: MARKER,
    cleanup_nonce: NONCE,
  };

  function cleanupAcceptance(
    expectError?: number,
    overrides: Partial<typeof qaInput> = {},
  ) {
    const input = { ...qaInput, ...overrides };
    return callService(
      'cleanupAcceptance',
      () => qa.cleanupAcceptance(input),
      input,
      expectError,
    );
  }

  for (const [name, variable, value] of [
    ['66-qa-switch-off', 'QUEST_MEDIA_QA_ENABLED', 'false'],
    ['67-qa-app-production', 'APP_ENV', 'production'],
    ['68-qa-railway-production', 'RAILWAY_ENVIRONMENT_NAME', 'production'],
    ['69-qa-node-production-without-railway-staging', 'NODE_ENV', 'production'],
  ]) {
    step(name, () => {
      process.env[variable] = value;
      return cleanupAcceptance(403);
    });
  }

  async function seedQa({
    commandFields = {},
    questFields = {},
    hasQuest = true,
  }: {
    commandFields?: Row;
    questFields?: Row;
    hasQuest?: boolean;
  } = {}) {
    await insertPgQuestMediaCommands(pool, schema, [
      command({
        qa_marker: MARKER,
        qa_cleanup_nonce_hash: digest(NONCE),
        ...commandFields,
      }),
    ]);
    if (hasQuest) {
      await insertPgQuests(pool, schema, [
        quest({
          qa_marker: MARKER,
          media_command_key: REQUEST,
          media_attempt_token: ATTEMPT,
          ...Object.fromEntries(ROLES.map((role) => [role, asset(role).url])),
          ...questFields,
        }),
      ]);
    }
  }

  async function seedQaJournal(
    status: 'pending' | 'deleted' = 'pending',
    overrides: Row = {},
  ) {
    await insertPgQuestMediaCleanup(
      pool,
      schema,
      ROLES.map((role, index) =>
        tombstone({
          _id: oid(20 + index),
          cleanup_key: QA_KEY,
          reason: 'qa-acceptance',
          status,
          asset: asset(role),
          ...(index === 0 ? overrides : {}),
        }),
      ),
    );
  }

  step('70-qa-cleanup-command-not-found', async () => {
    await insertPgQuestMediaCommands(pool, schema, [
      command({
        _id: oid(11),
        request_key: 'synthetic-other-key',
        qa_marker: MARKER,
      }),
      command({
        _id: oid(12),
        request_key: REQUEST,
        qa_marker: MARKER,
        quest_id: OTHER_QUEST,
      }),
    ]);
    return cleanupAcceptance(404);
  });

  step('71-qa-cleanup-wrong-nonce', async () => {
    await seedQa();
    return cleanupAcceptance(401, { cleanup_nonce: 'synthetic-wrong-nonce' });
  });

  step('72-qa-cleanup-provenance-invalid', async () => {
    await seedQa({
      commandFields: {
        planned_assets: ROLES.map((role) =>
          plan(role, { ...asset(role), owner_key: 'synthetic-rival-owner' }),
        ),
      },
    });
    return cleanupAcceptance(409);
  });

  step('73-qa-cleanup-banner-changed', async () => {
    await seedQa({
      questFields: { banner_th: 'https://media.example/synthetic-rival.png' },
    });
    return cleanupAcceptance(409);
  });

  step('74-qa-cleanup-journal-inexact', async () => {
    await seedQa({ hasQuest: false });
    await seedQaJournal('pending', {
      asset: { ...asset(), bucket: 'synthetic-rival-bucket' },
    });
    return cleanupAcceptance(404);
  });

  step('75-qa-cleanup-pending-object', async () => {
    await seedQa();
    deleteHook = async (entry) => {
      if (entry.object_key === asset().object_key) {
        throw new Error('synthetic QA object still present');
      }
    };
    return cleanupAcceptance(503);
  });

  step('76-qa-cleanup-deleted-count-must-be-four', async () => {
    await seedQa();
    await insertPgQuestMediaCleanup(pool, schema, [
      tombstone({
        _id: oid(19),
        asset: asset('banner_en', REQUEST, ATTEMPT, 'extra'),
        cleanup_key: QA_KEY,
        reason: 'qa-acceptance',
        status: 'deleted',
      }),
    ]);
    return cleanupAcceptance(503);
  });

  step('77-qa-cleanup-completion-fence-lost', async () => {
    await seedQa();
    absenceHook = async (entry) => {
      if (entry.object_key === asset('sub_banner_th').object_key) {
        await pool.query(
          `UPDATE "${schema}".quest_media_write_commands
             SET qa_cleanup_nonce_hash = $1
             WHERE id = $2`,
          [digest('synthetic-rival-nonce'), oid(10).toHexString()],
        );
      }
    };
    return cleanupAcceptance(503);
  });

  step('78-qa-cleanup-historical-pending', async () => {
    await seedQa();
    await insertPgQuestMediaCleanup(pool, schema, [
      tombstone({ cleanup_key: 'synthetic-historical-cleanup' }),
    ]);
    return cleanupAcceptance(503);
  });

  step('79-qa-cleanup-tombstones-remain', async () => {
    await seedQa();
    const origPurgeTomb = qaAdapter.deleteTombstonesOfQuest.bind(qaAdapter);
    jest
      .spyOn(qaAdapter, 'deleteTombstonesOfQuest')
      .mockImplementationOnce(async (...args) => {
        const result = await origPurgeTomb(...args);
        await insertPgQuestMediaCleanup(pool, schema, [
          tombstone({
            _id: oid(28),
            status: 'deleted',
            cleanup_key: 'synthetic-rival-tombstone',
          }),
        ]);
        return result;
      });
    return cleanupAcceptance(503);
  });

  step('80-qa-cleanup-no-intent-deleted', async () => {
    await seedQa();
    absenceHook = async (entry) => {
      if (entry.object_key !== asset('sub_banner_th').object_key) return;
      const origPurgeTomb = qaAdapter.deleteTombstonesOfQuest.bind(qaAdapter);
      jest
        .spyOn(qaAdapter, 'deleteTombstonesOfQuest')
        .mockImplementationOnce(async (...args) => {
          const result = await origPurgeTomb(...args);
          await pool.query(
            `UPDATE "${schema}".quest_media_write_commands
               SET qa_marker = 'synthetic-rival-marker'
               WHERE id = $1`,
            [oid(10).toHexString()],
          );
          return result;
        });
    };
    return cleanupAcceptance(503);
  });

  step('81-qa-cleanup-historical-intent-remains', async () => {
    await seedQa();
    const origPurgeIntents = qaAdapter.deleteQaCommands.bind(qaAdapter);
    jest
      .spyOn(qaAdapter, 'deleteQaCommands')
      .mockImplementationOnce(async (...args) => {
        const result = await origPurgeIntents(...args);
        await insertPgQuestMediaCommands(pool, schema, [
          command({
            _id: oid(12),
            request_key: 'synthetic-rival-intent',
            qa_marker: MARKER,
            qa_cleanup_nonce_hash: digest(NONCE),
          }),
        ]);
        return result;
      });
    return cleanupAcceptance(503);
  });

  step('82-qa-cleanup-full', async () => {
    await seedQa();
    await insertPgQuestMediaCommands(pool, schema, [
      command({
        _id: oid(11),
        request_key: 'synthetic-historical-matching',
        qa_marker: MARKER,
        qa_cleanup_nonce_hash: digest(NONCE),
      }),
      command({
        _id: oid(12),
        request_key: 'synthetic-historical-other-marker',
        qa_marker: 'synthetic-other-marker',
        qa_cleanup_nonce_hash: digest(NONCE),
      }),
      command({
        _id: oid(13),
        request_key: 'synthetic-historical-other-nonce',
        qa_marker: MARKER,
        qa_cleanup_nonce_hash: digest('synthetic-other-nonce'),
      }),
      command({
        _id: oid(14),
        request_key: 'synthetic-historical-other-status',
        qa_marker: MARKER,
        qa_cleanup_nonce_hash: digest(NONCE),
        status: 'failed',
      }),
      command({
        _id: oid(15),
        request_key: 'synthetic-historical-other-quest',
        qa_marker: MARKER,
        qa_cleanup_nonce_hash: digest(NONCE),
        quest_id: OTHER_QUEST,
      }),
    ]);
    await insertPgQuestMediaCleanup(pool, schema, [
      tombstone({ _id: oid(27), quest_id: OTHER_QUEST }),
    ]);
    const action = cleanupAcceptance();
    return {
      ...action,
      async run() {
        const output = await action.run();
        expect(output).toMatchObject({
          intents_deleted: 2,
          tombstones_deleted: 4,
        });
        expect((await readPgQuestMediaCommands(pool, schema)).length).toBe(4);
        expect((await readPgQuestMediaCleanup(pool, schema)).length).toBe(1);
        return output;
      },
    };
  });

  step('83-qa-cleanup-resume-after-quest-delete', async () => {
    await seedQa({ hasQuest: false });
    await seedQaJournal();
    return cleanupAcceptance();
  });

  step('84-qa-cleanup-resume-after-completion-stamp', async () => {
    await seedQa({
      hasQuest: false,
      commandFields: { qa_cleanup_objects_deleted_at: OLD },
    });
    await seedQaJournal('deleted');
    return cleanupAcceptance();
  });

  for (const [index, fields] of [
    { qa_marker: 'synthetic-rival-marker' },
    { media_command_key: 'synthetic-rival-command' },
    { media_attempt_token: 'synthetic-rival-attempt' },
    { campaign_revision: 2 },
  ].entries()) {
    const [fieldName, fieldVal] = Object.entries(fields)[0];
    const suffix = fieldName.replaceAll('_', '-');
    step(`${85 + index}-qa-delete-fence-lost-${suffix}`, async () => {
      await seedQa();
      const journalOriginal = cleanup.journal.bind(cleanup);
      jest.spyOn(cleanup, 'journal').mockImplementationOnce(async (input) => {
        await journalOriginal(input);
        await pool.query(
          `UPDATE "${schema}".quests SET "${fieldName}" = $1 WHERE id = $2`,
          [fieldVal, QUEST.toHexString()],
        );
      });
      return cleanupAcceptance(409);
    });
  }

  step('89-qa-delete-fence-lost-quest-id', async () => {
    await seedQa();
    const journalOriginal = cleanup.journal.bind(cleanup);
    jest.spyOn(cleanup, 'journal').mockImplementationOnce(async (input) => {
      await journalOriginal(input);
      await pool.query(`UPDATE "${schema}".quests SET id = $1 WHERE id = $2`, [
        OTHER_QUEST.toHexString(),
        QUEST.toHexString(),
      ]);
    });
    return cleanupAcceptance(409);
  });

  for (const [name, fields] of [
    ['90-qa-command-wrong-marker', { qa_marker: 'synthetic-other-marker' }],
    ['91-qa-command-wrong-status', { status: 'failed' }],
  ] as const) {
    step(name, async () => {
      await seedQa({ commandFields: fields });
      return cleanupAcceptance(404);
    });
  }

  for (const [name, fields] of [
    ['92-status-quest-wrong-id', { _id: OTHER_QUEST }],
    [
      '93-status-quest-wrong-command',
      { media_command_key: 'synthetic-other-command' },
    ],
    [
      '94-status-quest-wrong-attempt',
      { media_attempt_token: 'synthetic-other-attempt' },
    ],
  ] as const) {
    step(name, async () => {
      await seedQa({ questFields: fields });
      return callService(
        'status',
        async () => {
          const output = await qa.status(REQUEST);
          expect(output.quest).toBeNull();
          return output;
        },
        { requestKey: REQUEST },
      );
    });
  }

  for (const [name, fields] of [
    [
      '95-journal-wrong-cleanup-key',
      { cleanup_key: 'synthetic-other-cleanup' },
    ],
    ['96-journal-wrong-quest', { quest_id: OTHER_QUEST }],
    ['97-journal-wrong-replacement-revision', { replacement_revision: 2 }],
    ['98-journal-wrong-reason', { reason: 'replaced-after-commit' }],
  ] as const) {
    step(name, async () => {
      await seedQa({ hasQuest: false });
      await seedQaJournal('pending', fields);
      return cleanupAcceptance(404);
    });
  }

  step('99-has-pending-requires-key-and-status', async () => {
    await insertPgQuestMediaCleanup(pool, schema, [
      tombstone({ status: 'deleted' }),
      tombstone({ _id: oid(21), cleanup_key: 'synthetic-other-cleanup' }),
    ]);
    return callService('hasPending', () => cleanup.hasPending(REQUEST), {
      cleanupKey: REQUEST,
    });
  });

  step('100-has-pending-tombstone', async () => {
    await insertPgQuestMediaCleanup(pool, schema, [tombstone()]);
    return callService('hasPending', () => cleanup.hasPending(REQUEST), {
      cleanupKey: REQUEST,
    });
  });

  for (const [name, fields] of [
    [
      '101-qa-journal-wrong-digest',
      {
        asset: {
          ...asset(),
          sha256: digest('synthetic rival bytes'),
        },
      },
    ],
    [
      '102-qa-journal-wrong-object-key',
      { asset: { ...asset(), object_key: 'quests/synthetic-rival.png' } },
    ],
    [
      '103-qa-journal-wrong-provider',
      { asset: { ...asset(), provider: 'synthetic-other-provider' } },
    ],
    [
      '104-qa-journal-wrong-ownership',
      { asset: { ...asset(), ownership: 'synthetic-other-ownership' } },
    ],
    [
      '105-qa-journal-wrong-owner-key',
      { asset: { ...asset(), owner_key: 'synthetic-other-owner' } },
    ],
    [
      '106-qa-journal-wrong-owner-attempt',
      {
        asset: { ...asset(), owner_attempt_token: 'synthetic-other-attempt' },
      },
    ],
    [
      '107-qa-journal-wrong-url',
      { asset: { ...asset(), url: 'https://media.example/rival.png' } },
    ],
  ] as const) {
    step(name, async () => {
      await seedQa({ hasQuest: false });
      await seedQaJournal('deleted', fields);
      return cleanupAcceptance(404);
    });
  }

  step('109-qa-journal-extra-row', async () => {
    await seedQa({ hasQuest: false });
    await seedQaJournal('deleted');
    await insertPgQuestMediaCleanup(pool, schema, [
      tombstone({
        _id: oid(24),
        cleanup_key: QA_KEY,
        reason: 'qa-acceptance',
        status: 'deleted',
        asset: asset('banner_en', REQUEST, ATTEMPT, 'synthetic-extra'),
      }),
    ]);
    return cleanupAcceptance(404);
  });

  for (const [name, fields] of [
    ['110-replay-quest-wrong-revision', { campaign_revision: 2 }],
    ['111-replay-quest-wrong-id', { _id: OTHER_QUEST }],
    [
      '112-replay-quest-wrong-request',
      { media_command_key: 'synthetic-other-request' },
    ],
    [
      '113-replay-quest-wrong-attempt',
      { media_attempt_token: 'synthetic-other-attempt' },
    ],
  ] as const) {
    step(name, async () => {
      const input = await seedReplay({ status: 'uploading' });
      await insertPgQuests(pool, schema, [
        quest({
          media_command_key: REQUEST,
          media_attempt_token: ATTEMPT,
          banner_en: asset().url,
          ...fields,
        }),
      ]);
      return expectInFlightTimeout(input);
    });
  }

  step('114-economic-zero-config-moved', async () => {
    await insertPgQuests(pool, schema, [
      quest({
        campaign_revision: 0,
        config_revision: 4,
        publication_status: 'draft',
      }),
    ]);
    return execute(
      await writeInput({
        expectedRevision: 0,
        expectedConfigRevision: 0,
        economicChange: true,
        requireDraftPublication: true,
        taskV2EconomicChange: true,
        commitFence: fence('commit'),
      }),
      409,
    );
  });
});
