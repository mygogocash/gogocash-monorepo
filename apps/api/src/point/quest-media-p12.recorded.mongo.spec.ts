import { HttpException, Logger } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import mongoose, {
  type ClientSession,
  type Connection,
  type Model,
  Types,
} from 'mongoose';

import type {
  CommandOwnedStoredMediaAsset,
  PreparedCommandOwnedUpload,
  StoredMediaService,
} from 'src/media/stored-media.service';
import {
  transactionCommandLog,
  type LoggedCommand,
} from 'src/offer/testing/transaction-command-log';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import { callLog } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { recordedServiceCalls } from 'src/test-support/recorded-service-call';

import { PointService } from './point.service';
import { sanitizeAdminQuestRecord } from './quest-admin-record';
import { questConfigWarnings } from './quest-config-warnings';
import { MongoQuestMediaCleanupAdapter } from './quest-media-cleanup.mongo.adapter';
import { QuestMediaCleanupService } from './quest-media-cleanup.service';
import { MongoQuestMediaQaAdapter } from './quest-media-qa.mongo.adapter';
import { QuestMediaQaService } from './quest-media-qa.service';
import { MongoQuestMediaWriteAdapter } from './quest-media-write.mongo.adapter';
import {
  QuestMediaWriteService,
  questMediaPayloadHash,
  type QuestMediaWriteInput,
} from './quest-media-write.service';
import type { QuestEconomicCommitFence } from './quest-task.contract';
import {
  QuestMediaCleanup,
  QuestMediaCleanupSchema,
  type QuestMediaCleanupDocument,
} from './schemas/quest-media-cleanup.schema';
import {
  QuestMediaWriteCommand,
  QuestMediaWriteCommandSchema,
  type QuestMediaWriteCommandDocument,
} from './schemas/quest-media-write-command.schema';
import { Quest, QuestSchema } from './schemas/quest.schema';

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

// Baseline for #6403 Parts 12a, 12b-1, 12b-2 and 12c. Each step freezes
// Bangkok noon plus its step number and runs today's services on MongoDB.
const RECORDINGS = `${__dirname}/../test-support/recorded/quest-media-p12`;
const mongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = mongoUri ? describe : describe.skip;
const NOON = Date.parse('2026-11-29T05:00:00.000Z');
const QUESTS = 'quests';
const COMMANDS = 'quest_media_write_commands';
const CLEANUP = 'quest_media_cleanup';
const COLLECTIONS = [QUESTS, COMMANDS, CLEANUP] as const;
type CollectionName = (typeof COLLECTIONS)[number];
type Row = Record<string, unknown>;

const ROLES = [
  'banner_en',
  'banner_th',
  'sub_banner_en',
  'sub_banner_th',
] as const;
type Role = (typeof ROLES)[number];
const REQUEST = 'synthetic-media-p12';
const ATTEMPT = 'synthetic-prior-attempt';
const MARKER = 'synthetic-qa-marker';
const NONCE = 'synthetic-cleanup-nonce';
const QA_KEY = `qa-cleanup:${REQUEST}:${ATTEMPT}`;
const START = new Date('2026-12-01T05:00:00.000Z');
const END = new Date('2026-12-31T05:00:00.000Z');
const OLD = new Date('2026-11-28T05:00:00.000Z');

function oid(number: number): Types.ObjectId {
  return new Types.ObjectId(
    `640312000000000000${number.toString(16).padStart(6, '0')}`,
  );
}

const QUEST = oid(1);
const OTHER_QUEST = oid(2);

function digest(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex');
}

function asset(
  role: Role = 'banner_en',
  requestKey = REQUEST,
  attempt = ATTEMPT,
  suffix = role as string,
): CommandOwnedStoredMediaAsset {
  const objectKey = `quests/${attempt}/${suffix}.png`;
  return {
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: requestKey,
    owner_attempt_token: attempt,
    url: `https://media.example/${objectKey}`,
    bucket: 'synthetic-quest-media',
    object_key: objectKey,
    sha256: digest(`synthetic bytes for ${role}`),
    original_name: `${role}.png`,
    content_type: 'image/png',
  };
}

function plan(role: Role, entry = asset(role)) {
  return { role, folder: 'quests', asset: entry, upload_state: 'confirmed' };
}

function command(overrides: Row = {}): Row {
  return {
    _id: oid(10),
    request_key: REQUEST,
    payload_hash: digest('synthetic prior payload'),
    quest_id: QUEST,
    expected_revision: 0,
    status: 'committed',
    committed_revision: 1,
    attempt_token: ATTEMPT,
    attempts: 1,
    planned_assets: ROLES.map((role) => plan(role)),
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
  // This is the field list read by appendQuestCampaignActivity. The actual
  // presenter below also runs the canonical task mapper used by both routes.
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

/** Label generated row IDs in order of the command that first refers to them. */
function rowIdLabels() {
  const ids = new Map<string, string>();
  function remember(value: unknown): void {
    if (Array.isArray(value)) {
      value.forEach(remember);
    } else if (value && typeof value === 'object') {
      const object = value as Row;
      const id = object.$oid;
      if (typeof id === 'string' && !id.startsWith('640312') && !ids.has(id)) {
        ids.set(id, `<generated-row-${ids.size + 1}>`);
      }
      Object.values(object).forEach(remember);
    }
  }
  function replace(text: string): string {
    for (const [id, marker] of ids) text = text.replaceAll(id, marker);
    return text;
  }
  return {
    reset: () => ids.clear(),
    normalizeCommands(commands: LoggedCommand[]) {
      return commands.map((entry) => {
        if (!('command' in entry)) return entry;
        remember(JSON.parse(entry.command));
        return { ...entry, command: replace(entry.command) };
      });
    },
    normalizeRows(rows: unknown) {
      remember(rows);
      return JSON.parse(replace(JSON.stringify(rows))) as unknown;
    },
  };
}

describeLocalMongo(
  'quest media recorded before the data-access move (#6403 Part 12)',
  () => {
    jest.setTimeout(90_000);

    const database = `quest_media_p12_${process.pid}_${Date.now()}`;
    const mediaCalls = callLog();
    const fenceCalls = callLog();
    const ids = rowIdLabels();
    let connection: Connection;
    let reader: Connection;
    let questModel: Model<Quest>;
    let commandModel: Model<QuestMediaWriteCommand>;
    let cleanupModel: Model<QuestMediaCleanup>;
    let cleanup: QuestMediaCleanupService;
    let writer: QuestMediaWriteService;
    let qa: QuestMediaQaService;
    let prepareHook: (prepared: PreparedCommandOwnedUpload) => Promise<void>;
    let putHook: (prepared: PreparedCommandOwnedUpload) => Promise<void>;
    let deleteHook: (entry: CommandOwnedStoredMediaAsset) => Promise<void>;
    let absenceHook: (entry: CommandOwnedStoredMediaAsset) => Promise<void>;
    let duplicateCount: number;
    const logs: string[][] = [];
    const switches = [
      'NODE_ENV',
      'QUEST_MEDIA_QA_ENABLED',
      'CRON_ENABLED',
      'SCHEDULER_LOCK_ENABLED',
      'APP_ENV',
      'RAILWAY_ENVIRONMENT',
      'RAILWAY_ENVIRONMENT_NAME',
    ] as const;
    const initialSwitches = new Map(
      switches.map((key) => [key, process.env[key]]),
    );
    const transactionLog = transactionCommandLog(() => connection);
    const rowSources = COLLECTIONS.map(
      (name) => [name, changedRowsIn(() => reader, name)] as const,
    );
    const recorded = recordedServiceCalls(RECORDINGS, {
      effects: {
        commands: {
          begin: () => transactionLog.begin(),
          end: async () =>
            ids.normalizeCommands(
              (await transactionLog.end()) as LoggedCommand[],
            ),
        },
        rows: {
          begin: async () => {
            for (const [, source] of rowSources) await source.begin();
          },
          end: async () => {
            const changes = Object.fromEntries(
              await Promise.all(
                rowSources.map(async ([name, source]) => [
                  name,
                  await source.end(),
                ]),
              ),
            );
            return ids.normalizeRows(changes);
          },
        },
        media: mediaCalls.source,
        fence: fenceCalls.source,
        logs: {
          begin: () => {
            logs.length = 0;
            for (const level of ['error', 'warn', 'log'] as const) {
              jest
                .spyOn(Logger.prototype, level)
                .mockImplementation((...args) => {
                  logs.push([
                    level,
                    ...args.map((arg) =>
                      String(arg).replaceAll(database, '<database>'),
                    ),
                  ]);
                });
            }
          },
          end: () => logs.splice(0),
        },
      },
    });

    function raw(name: CollectionName) {
      return reader.collection(name);
    }

    beforeAll(async () => {
      const uri = localMongoDatabaseUri(mongoUri!, database);
      connection = await mongoose
        .createConnection(uri, {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      reader = await mongoose
        .createConnection(uri, { autoIndex: false, autoCreate: false })
        .asPromise();

      questModel = connection.model(Quest.name, QuestSchema, QUESTS);
      commandModel = connection.model(
        QuestMediaWriteCommand.name,
        QuestMediaWriteCommandSchema,
      );
      cleanupModel = connection.model(
        QuestMediaCleanup.name,
        QuestMediaCleanupSchema,
      );
      await questModel.createCollection();
      await commandModel.createCollection();
      await cleanupModel.createCollection();
      await questModel.createIndexes();
      await commandModel.createIndexes();
      await cleanupModel.createIndexes();

      connection.getClient().on('commandFailed', ({ failure }) => {
        if ((failure as { code?: number }).code === 11000) duplicateCount++;
      });
      connection
        .getClient()
        .on('commandSucceeded', ({ reply, commandName }) => {
          if (
            commandName === 'insert' &&
            (reply as { writeErrors?: { code: number }[] }).writeErrors?.some(
              (error: { code: number }) => error.code === 11000,
            )
          ) {
            duplicateCount++;
          }
        });
    });

    afterAll(async () => {
      if (connection) {
        try {
          checkEveryStepReplayed(
            recorded.unreplayed(),
            RECORDINGS,
            jestRunFilter(),
          );
        } finally {
          await reader?.dropDatabase();
          await reader?.close();
          await connection.close();
        }
      }
    });

    afterEach(async () => {
      if (connection) await transactionLog.end();
      jest.restoreAllMocks();
      jest.useRealTimers();
      for (const [key, value] of initialSwitches) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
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
      const commands =
        commandModel as unknown as Model<QuestMediaWriteCommandDocument>;
      const cleanups =
        cleanupModel as unknown as Model<QuestMediaCleanupDocument>;

      cleanup = new QuestMediaCleanupService(
        new MongoQuestMediaCleanupAdapter(cleanups, commands, questModel),
        storedMedia,
      );
      writer = new QuestMediaWriteService(
        storedMedia,
        cleanup,
        new MongoQuestMediaWriteAdapter(commands, questModel),
      );
      qa = new QuestMediaQaService(
        new MongoQuestMediaQaAdapter(commands, questModel, cleanups),
        cleanup,
      );
    }

    function journal(
      overrides: Partial<
        Parameters<QuestMediaCleanupService['journal']>[0]
      > = {},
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
      jest.useFakeTimers({
        now,
        doNotFake: [
          'nextTick',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
          'hrtime',
          'performance',
        ],
      });
      let sequence = 0;
      jest
        .mocked(randomUUID)
        .mockImplementation(
          () =>
            `00000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`,
        );
      jest
        .mocked(delay)
        .mockImplementation(
          jest.requireActual<typeof import('node:timers/promises')>(
            'node:timers/promises',
          ).setTimeout,
        );
      duplicateCount = 0;
      ids.reset();
      process.env.NODE_ENV = 'test';
      process.env.QUEST_MEDIA_QA_ENABLED = 'true';
      process.env.CRON_ENABLED = 'true';
      process.env.SCHEDULER_LOCK_ENABLED = '';
      delete process.env.APP_ENV;
      delete process.env.RAILWAY_ENVIRONMENT;
      delete process.env.RAILWAY_ENVIRONMENT_NAME;
      for (const name of COLLECTIONS) await raw(name).deleteMany({});
      prepareHook = putHook = deleteHook = absenceHook = async () => undefined;
      makeServices();
    }

    function step(
      name: string,
      prepare: () => Action | Promise<Action>,
      options: { cold?: boolean } = {},
    ) {
      it(name, async () => {
        await reset(name);
        const clockAtStart = new Date().toISOString();
        if (!options.cold) {
          await cleanup.journal(journal({ assets: [] }));
          await writer.recoverExpiredCommands();
        }
        const action = await prepare();
        await recorded(name, { at: clockAtStart, ...action.call }, async () => {
          let value: unknown;
          try {
            value = await action.run();
          } catch (error) {
            if (action.expectError === undefined) throw error;
            if (typeof action.expectError === 'number') {
              expect(error).toBeInstanceOf(HttpException);
              expect((error as HttpException).getStatus()).toBe(
                action.expectError,
              );
            } else {
              expect(error).toMatchObject({ message: action.expectError });
            }
            return { error: outcomeError(error) };
          }
          expect(action.expectError).toBeUndefined();
          return { ok: value ?? null };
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
      return async <T>(operation: Parameters<QuestEconomicCommitFence>[0]) => {
        const session = await connection.startSession();
        try {
          const result = await session.withTransaction(async () => {
            fenceCalls.record('commitFence', mode, session.inTransaction());
            // Use the monitored model connection for the session-owned write.
            await connection
              .collection(QUESTS)
              .insertOne(quest({ _id: OTHER_QUEST }), { session });
            const saved = await operation(
              { has_outbox: false, has_progress: false, has_award: false },
              session as ClientSession,
            );
            if (mode === 'abort') {
              expect(saved).not.toBeNull();
              throw new Error('synthetic caller abort');
            }
            return saved;
          });
          return result as T;
        } finally {
          await session.endSession();
        }
      };
    }

    step(
      '01-boot-indexes',
      () => ({
        call: { operation: 'onModuleInit (cleanup and writer)' },
        async run() {
          const writerIndexes = jest.spyOn(commandModel, 'createIndexes');
          const cleanupIndexes = jest.spyOn(cleanupModel, 'createIndexes');
          cleanup.onModuleInit();
          await cleanupIndexes.mock.results[0].value;
          writer.onModuleInit();
          await writerIndexes.mock.results[0].value;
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
      await raw(COMMANDS).insertOne(command());
      await raw(QUESTS).insertOne(
        quest({
          banner_en: asset().url,
          banner_assets: { banner_en: asset() },
          tasks: [{ offer: oid(900), offer_id: 42, extra_point: 12 }],
        }),
      );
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
        if (scenario.campaign !== undefined)
          target.campaign_revision = scenario.campaign;
        if (scenario.config !== undefined)
          Object.assign(target, { config_revision: scenario.config });
        if (scenario.freeze !== undefined)
          Object.assign(target, { task_v2_state_frozen_at: scenario.freeze });
        await raw(QUESTS).insertOne(target);
        const { rival } = scenario;
        if (rival) {
          putHook = async () => {
            const fields = { ...rival };
            if (fields.start_date === 'step-clock')
              fields.start_date = new Date();
            await raw(QUESTS).updateOne({ _id: QUEST }, { $set: fields });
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
      await raw(COMMANDS).insertOne(
        command({ payload_hash: payload.payloadHash, ...overrides }),
      );
      return payload;
    }

    step('11-replay-committed-key', async () => {
      const input = await seedReplay();
      await raw(QUESTS).insertOne(
        quest({
          media_command_key: REQUEST,
          media_attempt_token: ATTEMPT,
          banner_en: asset().url,
        }),
      );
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
      await raw(CLEANUP).insertOne(
        tombstone({
          reason: 'precommit-failure',
          delete_confirm_after: START,
        }),
      );
      return execute(input, 503);
    });

    step('14-replay-failed-after-cleanup', async () => {
      const input = await seedReplay({
        status: 'failed',
        committed_revision: undefined,
      });
      await raw(CLEANUP).insertOne(
        tombstone({
          reason: 'precommit-failure',
          status: 'deleted',
          deleted_at: OLD,
        }),
      );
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
      await raw(QUESTS).insertOne(quest({ campaign_revision: 3 }));
      return execute(await writeInput({ expectedRevision: 2 }), 409);
    });

    step('18-missing-quest-nonzero-revision', async () =>
      execute(await writeInput({ expectedRevision: 2 }), 409),
    );

    step('19-sessionless-lost-cas', async () => {
      await raw(QUESTS).insertOne(quest());
      putHook = async () => {
        await raw(QUESTS).updateOne(
          { _id: QUEST },
          { $set: { campaign_revision: 2 } },
        );
      };
      return execute(await writeInput({ expectedRevision: 1 }), 409);
    });

    function insertRivalQuest() {
      putHook = async () => {
        await raw(QUESTS).insertOne(quest({ campaign_revision: 2 }));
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
        await raw(COMMANDS).updateOne(
          { request_key: REQUEST },
          { $set: { 'planned_assets.0.upload_state': 'confirmed' } },
        );
      };
      return execute(await writeInput(), 'Quest media command fence was lost');
    });

    step(
      '23-index-command-refused',
      async () => {
        const index = 'request_key_1';
        await raw(COMMANDS).dropIndex(index);
        await raw(COMMANDS).createIndex({ request_key: 1 }, { name: index });
        const action = execute(await writeInput(), 503);
        return {
          ...action,
          async run() {
            try {
              return await action.run();
            } finally {
              await raw(COMMANDS).dropIndex(index);
              await raw(COMMANDS).createIndex(
                { request_key: 1 },
                { name: index, unique: true },
              );
            }
          },
        };
      },
      { cold: true },
    );

    step('24-transaction-commit', async () => {
      await raw(QUESTS).insertOne(quest({ config_revision: 2 }));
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
      await raw(QUESTS).insertOne(existing);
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
            expect(await raw(QUESTS).findOne({ _id: QUEST })).toEqual(existing);
            expect(await raw(QUESTS).findOne({ _id: OTHER_QUEST })).toBeNull();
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
            expect(await raw(QUESTS).findOne({ _id: OTHER_QUEST })).toBeNull();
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
          plan(
            'banner_en',
            asset('banner_en', 'synthetic-recovery-compensated'),
          ),
        ],
        lease_expires_at: OLD,
      });
      await raw(COMMANDS).insertMany([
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
      await raw(QUESTS).insertMany(recovered.map(({ quest: entry }) => entry));
      return callService('recoverExpiredCommands', async () => {
        await writer.recoverExpiredCommands();
        expect(
          await raw(COMMANDS).countDocuments({ status: 'committing' }),
        ).toBe(1);
        expect(
          await raw(COMMANDS).findOne({
            request_key: 'synthetic-recovery-key-99',
          }),
        ).toMatchObject({ status: 'committing' });
        expect(await raw(COMMANDS).findOne({ _id: oid(50) })).toMatchObject({
          status: 'failed',
        });
      });
    });

    step('29-recover-replacement-cleanup', async () => {
      const prior = command({
        request_key: 'synthetic-replacement-owner',
        _id: oid(11),
      });
      const previousAsset = asset('banner_en', String(prior.request_key));
      prior.planned_assets = [plan('banner_en', previousAsset)];
      await raw(COMMANDS).insertMany([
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
      await raw(CLEANUP).insertOne(existing);
      const input = journal({ replacementRevision: 2 });
      return callService(
        'journal',
        async () => {
          await cleanup.journal(input);
          expect(await raw(CLEANUP).findOne({ _id: existing._id })).toEqual({
            ...existing,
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
      await raw(CLEANUP).insertMany([
        ...[...entries].reverse(),
        tombstone({ _id: oid(299), cleanup_key: 'synthetic-other-cleanup' }),
        tombstone({ _id: oid(298), status: 'deleted' }),
      ]);
      await raw(COMMANDS).insertOne(
        command({
          planned_assets: [
            plan(
              'banner_en',
              asset('banner_en', REQUEST, ATTEMPT, 'paged-100'),
            ),
          ],
        }),
      );
      return callService(
        'runForKey',
        async () => {
          await cleanup.runForKey(REQUEST);
          expect(await raw(CLEANUP).findOne({ _id: oid(400) })).toMatchObject({
            status: 'deleted',
          });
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
      await raw(COMMANDS).insertOne(
        command({
          planned_assets: assets.map((entry) => plan('banner_en', entry)),
        }),
      );
      await raw(CLEANUP).insertMany([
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
          expect(await raw(CLEANUP).countDocuments({ status: 'deleted' })).toBe(
            3,
          );
          expect(
            await raw(CLEANUP).countDocuments({
              status: 'pending',
              attempts: 0,
            }),
          ).toBe(2);
        },
        { cleanupKey: REQUEST },
      );
    });

    function afterFirstFind<T>(model: Model<T>, rival: () => Promise<unknown>) {
      const find = model.find.bind(model);
      jest.spyOn(model, 'find').mockImplementationOnce((...args) => {
        const query = find(...args);
        const exec = query.exec.bind(query);
        jest.spyOn(query, 'exec').mockImplementationOnce(async () => {
          const result = await exec();
          await rival();
          return result;
        });
        return query;
      });
    }

    step('35-claim-status-lost-after-page-read', async () => {
      await raw(CLEANUP).insertOne(tombstone());
      await raw(COMMANDS).insertOne(command());
      afterFirstFind(cleanupModel, () =>
        raw(CLEANUP).updateOne(
          { _id: oid(20) },
          { $set: { status: 'deleted' } },
        ),
      );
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
        if (override) await raw(COMMANDS).insertOne(command(override));
        await raw(CLEANUP).insertOne(tombstone());
        return callService(
          'runForKey',
          async () => {
            await cleanup.runForKey(REQUEST);
            expect(await raw(CLEANUP).findOne({ _id: oid(20) })).toMatchObject({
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
            await raw(QUESTS).insertOne(
              quest(
                nested
                  ? { banner_assets: { [role]: { url: asset().url } } }
                  : { [role]: asset().url },
              ),
            );
            await raw(COMMANDS).insertOne(command());
            await raw(CLEANUP).insertOne(tombstone());
            return callService(
              'runForKey',
              async () => {
                await cleanup.runForKey(REQUEST);
                expect(
                  await raw(CLEANUP).findOne({ _id: oid(20) }),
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
      await raw(COMMANDS).insertOne(command());
      await raw(CLEANUP).insertOne(tombstone({ reason: 'precommit-failure' }));
      return callService('runForKey', () => cleanup.runForKey(REQUEST), {
        cleanupKey: REQUEST,
      });
    });

    step('59-precommit-confirms-absence-after-quiescence', async () => {
      await raw(COMMANDS).insertOne(command());
      await raw(CLEANUP).insertOne(
        tombstone({
          reason: 'precommit-failure',
          initial_delete_completed_at: OLD,
          delete_confirm_after: new Date(),
        }),
      );
      return callService('runForKey', () => cleanup.runForKey(REQUEST), {
        cleanupKey: REQUEST,
      });
    });

    step('60-delete-refusal-releases-claim', async () => {
      await raw(COMMANDS).insertOne(command());
      await raw(CLEANUP).insertOne(tombstone());
      deleteHook = async () => {
        throw new Error('synthetic object delete refused');
      };
      return callService('runForKey', () => cleanup.runForKey(REQUEST), {
        cleanupKey: REQUEST,
      });
    });

    step('61-absence-refusal-releases-claim', async () => {
      await raw(COMMANDS).insertOne(command());
      await raw(CLEANUP).insertOne(tombstone());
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
      await raw(COMMANDS).insertOne(
        command({
          planned_assets: assets.map((entry) => plan('banner_en', entry)),
        }),
      );
      await raw(CLEANUP).insertMany([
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
        expect(await raw(CLEANUP).countDocuments({ status: 'deleted' })).toBe(
          3,
        );
      });
    });

    step('63-qa-readiness', () =>
      callService('readiness', () => qa.readiness()),
    );
    step('64-qa-status-missing-command', () =>
      callService('status', () => qa.status(REQUEST), { requestKey: REQUEST }),
    );

    step('65-qa-status-escapes-prefix-and-counts-each-branch', async () => {
      const requestKey = 'synthetic-status.[+]';
      await raw(COMMANDS).insertOne(
        command({ request_key: requestKey, qa_marker: MARKER }),
      );
      await raw(QUESTS).insertOne(
        quest({
          media_command_key: requestKey,
          media_attempt_token: ATTEMPT,
          ...Object.fromEntries(ROLES.map((role) => [role, asset(role).url])),
        }),
      );
      await raw(CLEANUP).insertMany([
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
      [
        '69-qa-node-production-without-railway-staging',
        'NODE_ENV',
        'production',
      ],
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
      await raw(COMMANDS).insertOne(
        command({
          qa_marker: MARKER,
          qa_cleanup_nonce_hash: digest(NONCE),
          ...commandFields,
        }),
      );
      if (hasQuest) {
        await raw(QUESTS).insertOne(
          quest({
            qa_marker: MARKER,
            media_command_key: REQUEST,
            media_attempt_token: ATTEMPT,
            ...Object.fromEntries(ROLES.map((role) => [role, asset(role).url])),
            ...questFields,
          }),
        );
      }
    }

    async function seedQaJournal(
      status: 'pending' | 'deleted' = 'pending',
      overrides: Row = {},
    ) {
      await raw(CLEANUP).insertMany(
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
      await raw(COMMANDS).insertMany([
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
        if (entry.object_key === asset().object_key)
          throw new Error('synthetic QA object still present');
      };
      return cleanupAcceptance(503);
    });

    step('76-qa-cleanup-deleted-count-must-be-four', async () => {
      await seedQa();
      await raw(CLEANUP).insertOne(
        tombstone({
          _id: oid(19),
          asset: asset('banner_en', REQUEST, ATTEMPT, 'extra'),
          cleanup_key: QA_KEY,
          reason: 'qa-acceptance',
          status: 'deleted',
        }),
      );
      return cleanupAcceptance(503);
    });

    step('77-qa-cleanup-completion-fence-lost', async () => {
      await seedQa();
      absenceHook = async (entry) => {
        if (entry.object_key === asset('sub_banner_th').object_key) {
          await raw(COMMANDS).updateOne(
            { _id: oid(10) },
            {
              $set: { qa_cleanup_nonce_hash: digest('synthetic-rival-nonce') },
            },
          );
        }
      };
      return cleanupAcceptance(503);
    });

    step('78-qa-cleanup-historical-pending', async () => {
      await seedQa();
      await raw(CLEANUP).insertOne(
        tombstone({ cleanup_key: 'synthetic-historical-cleanup' }),
      );
      return cleanupAcceptance(503);
    });

    function afterDeleteMany<T>(
      model: Model<T>,
      rival: () => Promise<unknown>,
    ) {
      const deleteMany = model.deleteMany.bind(model);
      jest.spyOn(model, 'deleteMany').mockImplementationOnce((...args) => {
        const query = deleteMany(...args);
        const exec = query.exec.bind(query);
        jest.spyOn(query, 'exec').mockImplementationOnce(async () => {
          const result = await exec();
          await rival();
          return result;
        });
        return query;
      });
    }

    step('79-qa-cleanup-tombstones-remain', async () => {
      await seedQa();
      afterDeleteMany(cleanupModel, () =>
        raw(CLEANUP).insertOne(
          tombstone({
            _id: oid(28),
            status: 'deleted',
            cleanup_key: 'synthetic-rival-tombstone',
          }),
        ),
      );
      return cleanupAcceptance(503);
    });

    step('80-qa-cleanup-no-intent-deleted', async () => {
      await seedQa();
      absenceHook = async (entry) => {
        if (entry.object_key !== asset('sub_banner_th').object_key) return;
        // Move the intent after its completion stamp and before the intent delete.
        afterDeleteMany(cleanupModel, () =>
          raw(COMMANDS).updateOne(
            { _id: oid(10) },
            { $set: { qa_marker: 'synthetic-rival-marker' } },
          ),
        );
      };
      return cleanupAcceptance(503);
    });

    step('81-qa-cleanup-historical-intent-remains', async () => {
      await seedQa();
      afterDeleteMany(commandModel, () =>
        raw(COMMANDS).insertOne(
          command({
            _id: oid(12),
            request_key: 'synthetic-rival-intent',
            qa_marker: MARKER,
            qa_cleanup_nonce_hash: digest(NONCE),
          }),
        ),
      );
      return cleanupAcceptance(503);
    });

    step('82-qa-cleanup-full', async () => {
      await seedQa();
      await raw(COMMANDS).insertMany([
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
      await raw(CLEANUP).insertOne(
        tombstone({ _id: oid(27), quest_id: OTHER_QUEST }),
      );
      const action = cleanupAcceptance();
      return {
        ...action,
        async run() {
          const output = await action.run();
          expect(output).toMatchObject({
            intents_deleted: 2,
            tombstones_deleted: 4,
          });
          expect(await raw(COMMANDS).countDocuments({})).toBe(4);
          expect(await raw(CLEANUP).countDocuments({})).toBe(1);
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
      const suffix = Object.keys(fields)[0].replaceAll('_', '-');
      step(`${85 + index}-qa-delete-fence-lost-${suffix}`, async () => {
        await seedQa();
        const journalOriginal = cleanup.journal.bind(cleanup);
        jest.spyOn(cleanup, 'journal').mockImplementationOnce(async (input) => {
          await journalOriginal(input);
          await raw(QUESTS).updateOne({ _id: QUEST }, { $set: fields });
        });
        return cleanupAcceptance(409);
      });
    }

    step('89-qa-delete-fence-lost-quest-id', async () => {
      await seedQa();
      const journalOriginal = cleanup.journal.bind(cleanup);
      jest.spyOn(cleanup, 'journal').mockImplementationOnce(async (input) => {
        await journalOriginal(input);
        const existing = await raw(QUESTS).findOneAndDelete({ _id: QUEST });
        await raw(QUESTS).insertOne({ ...existing, _id: OTHER_QUEST });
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
      await raw(CLEANUP).insertMany([
        tombstone({ status: 'deleted' }),
        tombstone({ _id: oid(21), cleanup_key: 'synthetic-other-cleanup' }),
      ]);
      return callService('hasPending', () => cleanup.hasPending(REQUEST), {
        cleanupKey: REQUEST,
      });
    });

    step('100-has-pending-tombstone', async () => {
      await raw(CLEANUP).insertOne(tombstone());
      return callService('hasPending', () => cleanup.hasPending(REQUEST), {
        cleanupKey: REQUEST,
      });
    });

    for (const [name, fields] of [
      [
        '101-qa-journal-wrong-digest',
        { asset: { ...asset(), sha256: digest('synthetic rival bytes') } },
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
      ['108-qa-journal-wrong-status', { status: 'synthetic-other-status' }],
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
      await raw(CLEANUP).insertOne(
        tombstone({
          _id: oid(24),
          cleanup_key: QA_KEY,
          reason: 'qa-acceptance',
          status: 'deleted',
          asset: asset('banner_en', REQUEST, ATTEMPT, 'synthetic-extra'),
        }),
      );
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
        await raw(QUESTS).insertOne(
          quest({
            media_command_key: REQUEST,
            media_attempt_token: ATTEMPT,
            banner_en: asset().url,
            ...fields,
          }),
        );
        return expectInFlightTimeout(input);
      });
    }

    step('114-economic-zero-config-moved', async () => {
      await raw(QUESTS).insertOne(
        quest({
          campaign_revision: 0,
          config_revision: 4,
          publication_status: 'draft',
        }),
      );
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
  },
);
