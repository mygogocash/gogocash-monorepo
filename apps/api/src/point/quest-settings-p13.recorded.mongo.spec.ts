import path from 'node:path';
import { createHash } from 'node:crypto';

import { HttpException, Logger } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import mongoose, { Types, type Connection, type Query } from 'mongoose';

import type { AdminGeoAccess } from 'src/admin/scope/admin-geo-scope';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  transactionCommandLog,
  type LoggedCommand,
} from 'src/offer/testing/transaction-command-log';
import { PartnerRegistryService } from 'src/partner/partner-registry.service';
import {
  optionalLocalMongoUri,
  localMongoDatabaseUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  mongoCommandLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { PointService } from './point.service';
import { QuestAutoCloseCron } from './quest-auto-close.cron';
import { QUEST_AUTO_CLOSE_PORT_PROVIDER } from './quest-auto-close.mongo.adapter';
import { QUEST_BRAND_POPULARITY_PORT_PROVIDER } from './quest-brand-popularity.mongo.adapter';
import { QuestEconomicMutationPolicy } from './quest-economic-mutation-policy.service';
import { QuestRevisionPreflightService } from './quest-revision-preflight.service';
import { QUEST_REVISION_PORT_PROVIDER } from './quest-revision.mongo.adapter';
import { QuestRevisionService } from './quest-revision.service';
import { QUEST_TASK_ACTIVITY_PORT_PROVIDER } from './quest-task-activity.mongo.adapter';
import { QUEST_TASK_CATALOG_PORT_PROVIDER } from './quest-task-catalog.mongo.adapter';
import { QuestTaskCatalogService } from './quest-task-catalog.service';
import { QUEST_TASK_INSIGHTS_PORT_PROVIDER } from './quest-task-insights.mongo.adapter';
import { QuestTaskInsightsService } from './quest-task-insights.service';
import {
  QuestTaskActivity,
  QuestTaskActivitySchema,
} from './schemas/quest-task-activity.schema';
import { Quest, QuestSchema } from './schemas/quest.schema';

// Capture the public service answers and their MongoDB and external effects on
// the baseline implementation. Later ports replay these files without edits.
const DIR = path.join(__dirname, '../test-support/recorded/quest-settings-p13');
const RECORDED_AT = new Date('2026-11-30T05:00:00.000Z');
const START = new Date('2026-12-10T00:00:00.000Z');
const END = new Date('2026-12-20T00:00:00.000Z');
const ACTIVE = {
  start_date: new Date('2026-11-01T00:00:00.000Z'),
  end_date: new Date('2026-12-01T00:00:00.000Z'),
};
const WINDOW = { start_date: START, end_date: END };
const FLAGS = {
  CRON_ENABLED: 'true',
  QUEST_AUTO_CLOSE_ENABLED: 'true',
  SCHEDULER_LOCK_ENABLED: '0',
  QUEST_REVISION_WORKFLOW_ENABLED: 'true',
  QUEST_REVISION_PUBLISH_READY: 'true',
  QUEST_TASK_V2_ENABLED: 'true',
  REVENUECAT_ENTITLEMENTS_ENABLED: 'false',
};
const QUESTS = 'quests';
const OFFERS = 'offers';
const BRANDS = 'brands';
const CONVERSIONS = 'conversions';
const ACTIVITIES = 'quest_task_activities';

type Row = Record<string, unknown>;
type Switches = Partial<typeof FLAGS>;

const oid = (n: number) =>
  new Types.ObjectId(`6403a130000000000000${String(n).padStart(4, '0')}`);
const SOURCE = oid(1);
const DRAFT = oid(2);
const ACTOR = oid(3).toHexString();
const REQUEST = 'recorded-revision';
const SECOND_REQUEST = 'recorded-second-revision';

function fixtureRevisionId(key: string): string {
  return createHash('sha256')
    .update(`quest-revision:${SOURCE.toHexString()}:${key}`)
    .digest('hex')
    .slice(0, 24);
}

const generatedRevisionIds = new Map([
  [fixtureRevisionId(REQUEST), '<new revision>'],
  [fixtureRevisionId(SECOND_REQUEST), '<second revision>'],
]);
const PUBLISH_KEY = 'recorded-publication';
const CREATE = {
  request_key: REQUEST,
  expected_campaign_revision: 2,
  expected_config_revision: 3,
  start_date: START,
  end_date: END,
  reason: 'Prepare a synthetic campaign',
};
const PUBLISH = {
  request_key: PUBLISH_KEY,
  expected_campaign_revision: 0,
  expected_config_revision: 0,
};
const countryAccess: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const media = {
  banner_en: 'https://quest.example/banner-en.png',
  banner_th: 'https://quest.example/banner-th.png',
  sub_banner_en: 'https://quest.example/sub-en.png',
  sub_banner_th: 'https://quest.example/sub-th.png',
};

const brandTask = (n: number) => ({
  task_key: `task_recorded_brand_${n}`,
  task_type: 'brand_purchase',
  points: 60 + n,
  enabled: true,
  wording_en: `Shop ${n}`,
  offer: oid(100 + n),
  offer_id: 100 + n,
  merchant_id: 200 + n,
  sort_order: n,
});

const spendTask = {
  task_key: 'task_recorded_spend_target',
  task_type: 'spend_target',
  points: 30,
  enabled: true,
  wording_en: 'Shop through the catalogue',
  spend_scope: 'any_shop_via_ggc',
  target_thb_minor: 15000,
};

const referralTask = {
  task_key: 'task_recorded_referral',
  task_type: 'friend_referral',
  points: 50,
  enabled: true,
  wording_en: 'Invite a friend',
  completion_rule: 'account_created',
};

const offer = (n: number, fields: Row = {}): Row => ({
  _id: oid(100 + n),
  offer_id: 100 + n,
  merchant_id: 200 + n,
  offer_name: `Recorded shop ${n}`,
  extra_point: 60 + n,
  status: 'active',
  countries_iso: ['TH'],
  ...fields,
});

function source(fields: Row = {}): Row {
  return {
    _id: SOURCE,
    name: 'Recorded source',
    quest_type: 'ggq',
    status: 'open',
    publication_status: 'published',
    reward_model: 'task_v2',
    campaign_revision: 2,
    config_revision: 3,
    reward_caps: { max_awards_per_user: 5, max_referrals_per_user: 2 },
    reward_distribution_mode: 'campaign_end',
    reward_distribution_delay_days: 9,
    rewards: [{ rank: 1, reward: 1200, currency: 'THB' }],
    tasks: [brandTask(1)],
    ...ACTIVE,
    ...media,
    ...fields,
  };
}

function draft(fields: Row = {}): Row {
  return {
    ...source(),
    _id: DRAFT,
    revision_of: SOURCE,
    revision_source_campaign_revision: 2,
    revision_source_config_revision: 3,
    revision_number: 1,
    publication_status: 'draft',
    campaign_revision: 0,
    config_revision: 0,
    status: 'scheduled',
    ...WINDOW,
    ...fields,
  };
}

type Seed = {
  quests?: Row[];
  offers?: Row[];
  brands?: Row[];
  conversions?: Row[];
};

function publishSeed(fields: Row = {}, questSource = source()): Seed {
  return { quests: [questSource, draft(fields)], offers: [offer(1)] };
}

const eventInput = {
  questId: SOURCE.toHexString(),
  events: [
    {
      eventType: 'click' as const,
      taskKey: spendTask.task_key,
      taskType: 'spend_target' as const,
    },
  ],
};
const eventActor = {
  actorKey: 'u:recorded-shopper',
  actorKind: 'user' as const,
};

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

async function outcome<T>(run: () => Promise<T>, status = 200, code?: string) {
  try {
    const resolved = await run();
    expect(status).toBe(200);
    return { resolved };
  } catch (error) {
    if (!(error instanceof HttpException)) throw error;
    expect(error.getStatus()).toBe(status);
    const response = error.getResponse();
    if (code) expect(response).toMatchObject({ code });
    return { rejected: { name: error.name, status, response } };
  }
}

function byCommandText(commands: LoggedCommand[]): LoggedCommand[] {
  return [...commands].sort((left, right) => {
    const a = JSON.stringify(left);
    const b = JSON.stringify(right);
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

function isPreflightRead(command: LoggedCommand): boolean {
  if (!('command' in command) || command.op !== 'find') return false;
  const { filter, projection } = JSON.parse(command.command);
  return Boolean(
    (command.collection === QUESTS &&
      projection?._id === 1 &&
      (filter?.$and || filter?.start_date)) ||
    (command.collection === OFFERS &&
      projection?.offer_id === 1 &&
      projection?.merchant_id === 1),
  );
}

// The preflight's three simultaneous reads and the duplicate's owner lookups
// each keep their place between the surrounding sequential calls.
function commandRounds(
  commands: LoggedCommand[],
  groupRaces: boolean,
  preflight: boolean,
): unknown[] {
  if (groupRaces) {
    const firstWrite = commands.findIndex(
      ({ op }) => op === 'findAndModify' || op === 'update',
    );
    expect(firstWrite).toBeGreaterThan(0);
    return [
      { concurrent: byCommandText(commands.slice(0, firstWrite)) },
      ...commandRounds(commands.slice(firstWrite), false, false),
    ];
  }

  const rounds: unknown[] = [];
  for (let index = 0; index < commands.length; index += 1) {
    const command = commands[index];
    if (preflight && isPreflightRead(command)) {
      const members = [command];
      while (
        index + 1 < commands.length &&
        isPreflightRead(commands[index + 1])
      ) {
        members.push(commands[++index]);
      }
      rounds.push(
        members.length === 1 ? command : { concurrent: byCommandText(members) },
      );
      continue;
    }
    const next = commands[index + 1];
    const ownerKey = (entry?: LoggedCommand) =>
      entry &&
      'command' in entry &&
      entry.op === 'find' &&
      entry.collection === QUESTS &&
      typeof JSON.parse(entry.command).filter?.revision_request_key ===
        'string';
    if (
      next?.op === 'find' &&
      command.op === 'find' &&
      (ownerKey(command) || ownerKey(next))
    ) {
      rounds.push({ concurrent: byCommandText([command, next]) });
      index += 1;
    } else {
      rounds.push(command);
    }
  }
  return rounds;
}

describeLocalMongo(
  'quest settings before the port moves (#6403 Part 13)',
  () => {
    jest.setTimeout(120_000);

    let connection: Connection;
    let rows: Connection;
    let failing: Connection;
    let module: TestingModule;
    let registry: jest.Mock;
    let closeQuest: jest.Mock;
    let catalog: QuestTaskCatalogService;
    let revisions: QuestRevisionService;
    let insights: QuestTaskInsightsService;
    let cron: QuestAutoCloseCron;
    let groupRaceCommands = false;
    let groupPreflightReads = false;
    const taskNames = new Map<string, string>();
    const duplicateIndexes: Row[] = [];

    // The closes in quest-id order: the sweep reads its candidates unsorted.
    const closeQuestCallsById = () =>
      [...closeQuest.mock.calls].sort(([a], [b]) =>
        String(a.quest_id).localeCompare(String(b.quest_id)),
      );

    const commands = transactionCommandLog(() => connection);
    const failedCommands = transactionCommandLog(() => failing);
    const concurrentReads = mongoCommandLog(() => connection, [QUESTS, OFFERS]);
    const logs: Array<{ level: string; args: unknown[] }> = [];

    // Keep the generated names consistent across answers, commands and rows.
    // Alias only the two expected draft IDs so a changed identity still fails.
    function nameGeneratedText(text: string): string {
      for (const [id, name] of generatedRevisionIds) {
        text = text.replaceAll(id, name);
      }
      return text.replace(/task_[0-9a-f]{32}\b/g, (key) => {
        if (!taskNames.has(key))
          taskNames.set(key, `<new task ${taskNames.size + 1}>`);
        return taskNames.get(key)!;
      });
    }

    function nameGeneratedValues(value: unknown): unknown {
      if (typeof value === 'string') return nameGeneratedText(value);
      if (value instanceof Types.ObjectId) {
        const name = generatedRevisionIds.get(value.toHexString());
        return name ? { $oid: name } : value;
      }
      if (Array.isArray(value)) return value.map(nameGeneratedValues);
      if (
        value &&
        typeof value === 'object' &&
        Object.getPrototypeOf(value) === Object.prototype
      ) {
        return Object.fromEntries(
          Object.entries(value).map(([key, field]) => [
            key,
            nameGeneratedValues(field),
          ]),
        );
      }
      return value;
    }

    const questChanges = changedRowsIn(() => rows, QUESTS);
    const activityChanges = changedRowsIn(() => rows, ACTIVITIES);

    const replay = recordedServiceCalls(DIR, {
      effects: {
        wire: {
          begin: () => commands.begin(),
          async end() {
            const sent = (await commands.end()) as LoggedCommand[];
            const named = sent.map((entry) =>
              'command' in entry
                ? { ...entry, command: nameGeneratedText(entry.command) }
                : entry,
            );
            return commandRounds(named, groupRaceCommands, groupPreflightReads);
          },
        },
        failedStoreWire: failedCommands,
        preflightReadRound: {
          begin: () =>
            groupPreflightReads ? concurrentReads.begin() : undefined,
          end: () => (groupPreflightReads ? concurrentReads.end() : []),
        },
        quests: {
          begin: () => questChanges.begin(),
          async end() {
            return nameGeneratedValues(await questChanges.end());
          },
        },
        activity: {
          begin: () => activityChanges.begin(),
          async end() {
            const changes = (await activityChanges.end()) as Array<{
              op: string;
              row: Row;
            }>;
            return changes.map(({ op, row }) => ({
              op,
              row: op === 'inserted' ? { ...row, _id: '<new activity>' } : row,
            }));
          },
        },
        partnerRegistry: {
          begin() {},
          end: () => registry.mock.calls,
        },
        closeQuest: {
          begin() {},
          end: () => closeQuestCallsById(),
        },
        duplicates: {
          begin() {},
          end: () => duplicateIndexes,
        },
        logs: {
          begin() {
            logs.length = 0;
            for (const level of ['log', 'warn', 'error'] as const) {
              jest
                .spyOn(Logger.prototype, level)
                .mockImplementation((...args) => {
                  logs.push({ level, args });
                });
            }
          },
          end: () => logs,
        },
      },
    });

    beforeAll(async () => {
      jest.useFakeTimers({
        now: RECORDED_AT,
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
      const database = `recorded_quest_settings_${process.pid}`;
      const connect = (name: string, monitorCommands = false) =>
        mongoose
          .createConnection(localMongoDatabaseUri(baseMongoUri!, name), {
            autoIndex: false,
            autoCreate: false,
            monitorCommands,
          })
          .asPromise();
      connection = await connect(database, true);
      rows = await connect(database);
      failing = await connect(`${database}_failed`, true);
      await failing.collection('bad_rows').insertOne({ _id: oid(500) });
      await createFailingView(failing, 'bad_rows', QUESTS);

      const questModel = connection.model(Quest.name, QuestSchema);
      const activityModel = connection.model(
        QuestTaskActivity.name,
        QuestTaskActivitySchema,
      );
      const models = [
        [questModel, QUESTS],
        [activityModel, ACTIVITIES],
        [connection.model(Offer.name, OfferSchema), OFFERS],
        [connection.model(Brand.name, BrandSchema), BRANDS],
        [connection.model(Conversion.name, ConversionSchema), CONVERSIONS],
      ] as const;
      for (const [model, collection] of models) {
        expect(model.collection.name).toBe(collection);
        await model.createCollection();
      }
      await questModel.createIndexes();
      await activityModel.createIndexes();
    });

    afterEach(async () => {
      jest.restoreAllMocks();
      await module?.close();
    });

    afterAll(async () => {
      try {
        await rows?.dropDatabase();
        await failing?.dropDatabase();
      } finally {
        await Promise.all([
          rows?.close(),
          connection?.close(),
          failing?.close(),
        ]);
        jest.useRealTimers();
      }
      checkEveryStepReplayed(replay.unreplayed(), DIR, jestRunFilter());
    });

    async function wireServices(broken = false) {
      registry = jest.fn().mockResolvedValue({
        actions: [{ action_key: 'recorded-action', settlement_hold_hours: 72 }],
      });
      closeQuest = jest.fn().mockResolvedValue(undefined);
      module = await Test.createTestingModule({
        providers: [
          QuestRevisionService,
          QuestRevisionPreflightService,
          QUEST_REVISION_PORT_PROVIDER,
          QuestTaskCatalogService,
          QUEST_TASK_CATALOG_PORT_PROVIDER,
          QuestTaskInsightsService,
          QUEST_TASK_INSIGHTS_PORT_PROVIDER,
          QuestAutoCloseCron,
          QUEST_AUTO_CLOSE_PORT_PROVIDER,
          QuestEconomicMutationPolicy,
          QUEST_BRAND_POPULARITY_PORT_PROVIDER,
          QUEST_TASK_ACTIVITY_PORT_PROVIDER,
          {
            provide: getModelToken(Quest.name),
            useValue: broken
              ? (failing.models[Quest.name] ??
                failing.model(Quest.name, QuestSchema))
              : connection.models[Quest.name],
          },
          {
            provide: getModelToken(Offer.name),
            useValue: connection.models[Offer.name],
          },
          {
            provide: getModelToken(Brand.name),
            useValue: connection.models[Brand.name],
          },
          {
            provide: getModelToken(Conversion.name),
            useValue: connection.models[Conversion.name],
          },
          {
            provide: getModelToken(QuestTaskActivity.name),
            useValue: connection.models[QuestTaskActivity.name],
          },
          { provide: PartnerRegistryService, useValue: { getByKey: registry } },
          { provide: PointService, useValue: { closeQuest } },
        ],
      }).compile();
      if (groupPreflightReads) {
        const preflight = module.get(QuestRevisionPreflightService);
        const evaluate = preflight.evaluate.bind(preflight);
        jest
          .spyOn(preflight, 'evaluate')
          .mockImplementation((...args) =>
            concurrentReads.concurrently(() => evaluate(...args)),
          );
      }
      revisions = module.get(QuestRevisionService);
      catalog = module.get(QuestTaskCatalogService);
      insights = module.get(QuestTaskInsightsService);
      cron = module.get(QuestAutoCloseCron);
    }

    async function seed(data: Seed) {
      const collections = [
        [QUESTS, data.quests],
        [OFFERS, data.offers],
        [BRANDS, data.brands],
        [CONVERSIONS, data.conversions],
        [ACTIVITIES, undefined],
      ] as const;
      for (const [name, fixtures] of collections) {
        await rows.collection(name).deleteMany({});
        if (fixtures?.length) await rows.collection(name).insertMany(fixtures);
      }
    }

    type Step = {
      seed?: Seed;
      flags?: Switches;
      broken?: boolean;
      race?: boolean;
    };
    function step(
      name: string,
      call: Row,
      run: () => Promise<unknown>,
      options: Step = {},
    ) {
      it(name, () =>
        replay(
          name,
          {
            ...call,
            ...(options.flags ? { switches: options.flags } : {}),
          },
          async () => nameGeneratedValues(await run()),
          async () => {
            jest.setSystemTime(
              new Date(
                RECORDED_AT.getTime() + Number(name.slice(0, 2)) * 60_000,
              ),
            );
            Object.assign(process.env, FLAGS, options.flags);
            taskNames.clear();
            duplicateIndexes.length = 0;
            groupRaceCommands = options.race ?? false;
            groupPreflightReads =
              !groupRaceCommands &&
              (call.method === 'publishRevision' ||
                call.method === 'getAdminCatalog');
            await seed(options.seed ?? {});
            await wireServices(options.broken);
          },
        ),
      );
    }

    type MongoQuery = Query<unknown, unknown> & { op?: string };
    type QueryRunner = (
      query: MongoQuery,
      exec: () => Promise<unknown>,
    ) => Promise<unknown>;

    // Interleave a real rival operation immediately before a named query. The
    // hook lives at the driver-facing query boundary so wiring changes can
    // replay it unchanged.
    async function interleave<T>(
      interceptor: QueryRunner,
      run: () => Promise<T>,
    ) {
      const original = mongoose.Query.prototype.exec;
      const spy = jest
        .spyOn(mongoose.Query.prototype, 'exec')
        .mockImplementation(function (this: MongoQuery) {
          return interceptor(this, () => original.call(this));
        });
      try {
        return await run();
      } finally {
        spy.mockRestore();
      }
    }

    // Raw fixtures use the production indexes. Record the server's duplicate
    // classification, omitting the per-run database name in its message.
    async function trackDuplicate(
      exec: () => Promise<unknown>,
      after?: () => Promise<void>,
    ) {
      try {
        return await exec();
      } catch (error) {
        if (
          error instanceof mongoose.mongo.MongoServerError &&
          error.code === 11000
        ) {
          duplicateIndexes.push({
            code: error.code,
            keyPattern: error.keyPattern,
          });
          await after?.();
        }
        throw error;
      }
    }

    function create(
      args: Partial<typeof CREATE> = {},
      id = SOURCE.toHexString(),
      actor = ACTOR,
    ) {
      return revisions.createRevision(id, { ...CREATE, ...args }, actor);
    }

    function publish(
      args: Partial<typeof PUBLISH> = {},
      id = DRAFT.toHexString(),
      actor = ACTOR,
    ) {
      return revisions.publishRevision(id, { ...PUBLISH, ...args }, actor);
    }

    const createCall = {
      service: 'revision',
      method: 'createRevision',
      sourceId: SOURCE,
      actor: ACTOR,
      input: CREATE,
    };
    const publishCall = {
      service: 'revision',
      method: 'publishRevision',
      id: DRAFT,
      actor: ACTOR,
      input: PUBLISH,
    };

    step(
      '01-create-workflow-off',
      createCall,
      () => outcome(() => create(), 503, 'QUEST_REVISION_WORKFLOW_DISABLED'),
      {
        flags: { QUEST_REVISION_WORKFLOW_ENABLED: 'false' },
      },
    );
    step('02-create-invalid-actor', { ...createCall, actor: 'invalid' }, () =>
      outcome(() => create({}, SOURCE.toHexString(), 'invalid'), 400),
    );
    step('03-create-invalid-id', { ...createCall, sourceId: 'invalid' }, () =>
      outcome(() => create({}, 'invalid'), 400),
    );
    step('04-create-missing-source', createCall, () =>
      outcome(() => create(), 404),
    );
    step(
      '05-create-draft-source',
      createCall,
      () => outcome(() => create(), 400),
      {
        seed: { quests: [source({ publication_status: 'draft' })] },
      },
    );
    step(
      '06-create-stale-revisions',
      createCall,
      () => outcome(() => create(), 409),
      {
        seed: { quests: [source({ campaign_revision: 9 })] },
      },
    );
    step(
      '07-create-past-window',
      { ...createCall, input: { ...CREATE, start_date: ACTIVE.start_date } },
      () => outcome(() => create({ start_date: ACTIVE.start_date }), 400),
      {
        seed: { quests: [source()] },
      },
    );

    step(
      '08-create-source-changes-in-flight',
      createCall,
      () =>
        interleave(
          async (query, exec) => {
            if (
              query.model.modelName === Quest.name &&
              query.getFilter().$and
            ) {
              await rows
                .collection(QUESTS)
                .updateOne({ _id: SOURCE }, { $set: { config_revision: 4 } });
            }
            return exec();
          },
          () => outcome(() => create(), 409),
        ),
      {
        // Another published quest at the expected revision pair: a re-check
        // that drops `_id` would find it and let the create through.
        seed: {
          quests: [source(), { ...source(), _id: oid(8) }],
          offers: [offer(1)],
        },
      },
    );

    const outside = (id: number, fields: Row) => ({
      _id: oid(id),
      quest_type: 'ggq',
      publication_status: 'published',
      ...WINDOW,
      ...fields,
    });
    const overlapDecoys = [
      outside(11, { publication_status: 'draft' }),
      outside(12, {
        end_date: new Date(START.getTime() - 1),
        start_date: ACTIVE.start_date,
      }),
      outside(13, {
        start_date: new Date(END.getTime() + 1),
        end_date: new Date('2026-12-31T00:00:00.000Z'),
      }),
      outside(14, { quest_type: 'sponsor' }),
    ];
    const ownRevisionId = new Types.ObjectId(fixtureRevisionId(REQUEST));

    step(
      '09-create-monthly-overlap-decoys-and-offer-states',
      createCall,
      () =>
        interleave(
          async (query, exec) => {
            if (
              query.model.modelName !== Quest.name ||
              !query.getFilter().start_date
            )
              return exec();
            await rows
              .collection(QUESTS)
              .insertOne({ ...outside(15, {}), _id: ownRevisionId });
            try {
              return await exec();
            } finally {
              await rows.collection(QUESTS).deleteOne({ _id: ownRevisionId });
            }
          },
          () => outcome(() => create()),
        ),
      {
        seed: {
          quests: [
            source({
              tasks: [brandTask(1), brandTask(2), brandTask(3), brandTask(4)],
            }),
            ...overlapDecoys,
          ],
          offers: [
            offer(1),
            offer(2, { disabled: true }),
            offer(3, { status: 'pending_review' }),
            offer(4, { status: 'rejected' }),
          ],
        },
      },
    );

    step(
      '10-create-monthly-overlap-touching-start',
      createCall,
      () => outcome(() => create(), 409),
      {
        seed: {
          quests: [
            source(),
            { _id: oid(16), start_date: ACTIVE.start_date, end_date: START },
          ],
        },
      },
    );
    step(
      '11-create-monthly-overlap-touching-end',
      createCall,
      () => outcome(() => create(), 409),
      {
        seed: {
          quests: [
            source(),
            outside(17, {
              start_date: END,
              end_date: new Date('2026-12-31T00:00:00.000Z'),
            }),
          ],
        },
      },
    );
    step(
      '12-create-sponsor-manual-no-brand-lookup',
      createCall,
      () => outcome(() => create()),
      {
        seed: {
          quests: [
            source({
              quest_type: 'sponsor',
              tasks: [spendTask],
              reward_distribution_mode: 'manual',
            }),
            outside(18, {}),
          ],
        },
      },
    );
    step(
      '13-create-legacy-fallback',
      createCall,
      () => outcome(() => create()),
      {
        seed: {
          quests: [
            source({ reward_model: 'legacy_v1', tasks: [] }),
            // Another lineage's revision row: the next number must ignore it.
            {
              _id: oid(13),
              revision_of: oid(99),
              revision_number: 5,
              publication_status: 'draft',
            },
          ],
          offers: [offer(1)],
        },
      },
    );
    const zeroCreate = {
      expected_campaign_revision: 0,
      expected_config_revision: 0,
    };
    step(
      '14-create-optional-fields-absent-empty-fallback-lookup',
      { ...createCall, input: { ...CREATE, ...zeroCreate } },
      () => outcome(() => create(zeroCreate)),
      {
        seed: { quests: [{ _id: SOURCE, ...ACTIVE }] },
      },
    );
    step(
      '15-create-replay-and-key-conflict',
      {
        ...createCall,
        repeats: [CREATE, { ...CREATE, reason: 'Different payload' }],
      },
      async () => ({
        first: await outcome(() => create()),
        replay: await outcome(() => create()),
        conflict: await outcome(
          () => create({ reason: 'Different payload' }),
          409,
        ),
      }),
      { seed: { quests: [source()], offers: [offer(1)] } },
    );

    type RevisionRival =
      'lineage' | 'other-key-owner' | 'same-draft' | 'five-lineages';

    async function rivalCreate(rival: RevisionRival) {
      let attempts = 0;
      const limit = rival === 'five-lineages' ? 5 : 1;
      const result = await interleave(
        async (query, exec) => {
          const filter = query.getFilter();
          if (
            query.model.modelName !== Quest.name ||
            !filter.revision_request_key ||
            query.op !== 'findOneAndUpdate' ||
            attempts >= limit
          )
            return exec();
          attempts += 1;
          const proposed = (query.getUpdate() as { $setOnInsert: Row })
            .$setOnInsert;
          const winner = oid(30 + attempts);
          const lineage = rival !== 'other-key-owner';
          const winnerRow = {
            ...proposed,
            _id: winner,
            revision_request_key: lineage
              ? `rival-revision-${attempts}`
              : REQUEST,
            revision_number: lineage ? proposed.revision_number : 50,
          };
          await rows.collection(QUESTS).insertOne(winnerRow);
          return trackDuplicate(
            exec,
            rival === 'same-draft'
              ? async () => {
                  await rows.collection(QUESTS).deleteOne({ _id: winner });
                  await rows.collection(QUESTS).insertOne(proposed);
                }
              : undefined,
          );
        },
        () =>
          outcome(
            () => create(),
            ['lineage', 'same-draft'].includes(rival) ? 200 : 409,
          ),
      );
      expect(duplicateIndexes).toHaveLength(limit);
      const collision =
        rival === 'other-key-owner'
          ? { revision_request_key: 1 }
          : { revision_of: 1, revision_number: 1 };
      expect(
        duplicateIndexes.every(({ keyPattern }) =>
          Object.keys(collision).every((key) => (keyPattern as Row)[key] === 1),
        ),
      ).toBe(true);
      return result;
    }

    const createSeed = { quests: [source()], offers: [offer(1)] };
    step(
      '16-create-lineage-race-and-retry',
      { ...createCall, rival: 'lineage' },
      () => rivalCreate('lineage'),
      { seed: createSeed },
    );
    step(
      '17-create-request-key-won-by-another-draft',
      { ...createCall, rival: 'other-key-owner' },
      () => rivalCreate('other-key-owner'),
      { seed: createSeed },
    );
    step(
      '18-create-race-replays-the-same-draft',
      { ...createCall, rival: 'same-draft' },
      () => rivalCreate('same-draft'),
      { seed: createSeed },
    );
    step(
      '19-create-exhausts-five-lineage-attempts',
      { ...createCall, rival: 'five-lineages' },
      () => rivalCreate('five-lineages'),
      { seed: createSeed },
    );

    const unavailable = [
      [
        '20-publish-workflow-off',
        'QUEST_REVISION_WORKFLOW_ENABLED',
        'QUEST_REVISION_WORKFLOW_DISABLED',
      ],
      [
        '21-publish-readiness-off',
        'QUEST_REVISION_PUBLISH_READY',
        'QUEST_REVISION_PUBLISH_NOT_READY',
      ],
      [
        '22-publish-task-v2-off',
        'QUEST_TASK_V2_ENABLED',
        'QUEST_TASK_V2_UNAVAILABLE',
      ],
    ] as const;
    for (const [name, flag, code] of unavailable) {
      step(name, publishCall, () => outcome(() => publish(), 503, code), {
        flags: { [flag]: 'false' },
      });
    }
    step('23-publish-invalid-id', { ...publishCall, id: 'invalid' }, () =>
      outcome(() => publish({}, 'invalid'), 400),
    );
    step('24-publish-missing-draft', publishCall, () =>
      outcome(() => publish(), 404),
    );
    step(
      '25-publish-not-a-revision-draft',
      publishCall,
      () => outcome(() => publish(), 400),
      {
        seed: publishSeed({ publication_status: 'legacy' }),
      },
    );
    step(
      '26-publish-gogopass-incompatible',
      publishCall,
      () => outcome(() => publish(), 400, 'GOGOPASS_QUEST_INCOMPATIBLE'),
      {
        seed: publishSeed(),
        flags: { REVENUECAT_ENTITLEMENTS_ENABLED: 'true' },
      },
    );
    step(
      '27-publish-legacy-reward-model',
      publishCall,
      () => outcome(() => publish(), 400),
      {
        seed: publishSeed({ reward_model: 'legacy_v1' }),
      },
    );
    step(
      '28-publish-stale-campaign-revision',
      publishCall,
      () => outcome(() => publish(), 409),
      {
        seed: publishSeed({ campaign_revision: 1 }),
      },
    );
    step(
      '29-publish-stale-config-revision',
      publishCall,
      () => outcome(() => publish(), 409),
      {
        seed: publishSeed({ config_revision: 1 }),
      },
    );

    const contentBlockers: Array<[string, Row, number?, string?]> = [
      [
        '30-publish-tasks-required',
        { tasks: [{ ...spendTask, enabled: false }] },
      ],
      ['31-publish-tasks-invalid', { tasks: [{ ...spendTask, points: 1 }] }],
      ['32-publish-rewards-required', { rewards: [] }],
      ['33-publish-rewards-invalid', { rewards: [{ rank: 1, reward: -1 }] }],
      ['34-publish-media-required', { banner_th: '' }],
      [
        '35-publish-decision-required',
        { blocked_decisions: ['synthetic-decision'] },
        409,
        'QUEST_REVISION_DECISION_REQUIRED',
      ],
      [
        '36-publish-referral-split-uneven',
        {
          tasks: [
            {
              ...referralTask,
              points: 11,
              completion_rule: 'first_earning_conversion',
            },
          ],
        },
      ],
      [
        '37-publish-referral-task-duplicate',
        {
          tasks: [
            referralTask,
            { ...referralTask, task_key: 'task_recorded_second_referral' },
          ],
        },
        400,
        'QUEST_REFERRAL_TASK_DUPLICATE',
      ],
      [
        '38-publish-referral-cap-required',
        {
          tasks: [referralTask],
          reward_caps: { max_awards_per_user: 5, max_referrals_per_user: null },
        },
        400,
        'QUEST_REFERRAL_CAP_REQUIRED',
      ],
    ];
    for (const [name, fields, status = 400, code] of contentBlockers) {
      step(name, publishCall, () => outcome(() => publish(), status, code), {
        seed: publishSeed(fields),
      });
    }

    step(
      '39-publish-preflight-window-invalid',
      publishCall,
      () => outcome(() => publish(), 400, 'QUEST_REVISION_WINDOW_INVALID'),
      {
        seed: publishSeed({ start_date: ACTIVE.start_date }),
      },
    );
    step(
      '40-publish-preflight-offers-unavailable',
      publishCall,
      () => outcome(() => publish(), 400, 'QUEST_REVISION_OFFERS_UNAVAILABLE'),
      {
        seed: {
          quests: [source(), draft()],
          offers: [offer(1, { disabled: true })],
        },
      },
    );
    step(
      '41-publish-preflight-overlap',
      publishCall,
      () => outcome(() => publish(), 409, 'QUEST_REVISION_WINDOW_OVERLAP'),
      {
        seed: {
          quests: [source(), draft(), outside(40, {})],
          offers: [offer(1)],
        },
      },
    );
    step(
      '42-publish-preflight-source-stale',
      publishCall,
      () => outcome(() => publish(), 409, 'QUEST_CONFIG_REVISION_CONFLICT'),
      {
        seed: {
          offers: [offer(1)],
          quests: [
            source({ campaign_revision: 7 }),
            draft(),
            // A published copy at the draft's expected revisions, under
            // another id: a lookup that drops `_id` would find it.
            { ...source(), _id: oid(42) },
          ],
        },
      },
    );
    step(
      '43-publish-preflight-partner-delay-insufficient',
      publishCall,
      () =>
        outcome(
          () => publish(),
          409,
          'QUEST_REVISION_PARTNER_DISTRIBUTION_DELAY_INSUFFICIENT',
        ),
      {
        seed: publishSeed({
          reward_distribution_mode: 'after_days',
          reward_distribution_delay_days: 0,
          tasks: [
            {
              task_type: 'partner_action',
              task_key: 'task_recorded_partner_action',
              wording_en: 'Complete the recorded action',
              enabled: true,
              points: 20,
              partner_key: 'recorded-partner',
              action_key: 'recorded-action',
            },
          ],
        }),
      },
    );
    step(
      '44-publish-write-replay-and-conflict',
      { ...publishCall, conflictKey: 'other-publication' },
      async () => ({
        published: await outcome(() => publish()),
        replay: await outcome(() => publish()),
        conflict: await outcome(
          () => publish({ request_key: 'other-publication' }),
          409,
        ),
      }),
      {
        // An active offer that no task names: the preflight must not count it.
        seed: { ...publishSeed(), offers: [offer(1), offer(9)] },
      },
    );

    const casDecoys: Array<[string, () => Row]> = [
      ['45-publish-cas-id', () => ({ _id: oid(45) })],
      [
        '46-publish-cas-publication-status',
        () => ({ publication_status: 'published' }),
      ],
      ['47-publish-cas-campaign-revision', () => ({ campaign_revision: 1 })],
      ['48-publish-cas-config-revision', () => ({ config_revision: 1 })],
      [
        '49-publish-cas-source-campaign-revision',
        () => ({ revision_source_campaign_revision: 4 }),
      ],
      [
        '50-publish-cas-source-config-revision',
        () => ({ revision_source_config_revision: 4 }),
      ],
      ['51-publish-cas-start-on-now', () => ({ start_date: new Date() })],
    ];
    for (const [name, decoy] of casDecoys) {
      step(
        name,
        { ...publishCall, rival: name.slice(15) },
        () =>
          interleave(
            async (query, exec) => {
              if (
                query.model.modelName === Quest.name &&
                query.op === 'findOneAndUpdate'
              ) {
                const fields = decoy();
                if (fields._id) {
                  await rows.collection(QUESTS).deleteOne({ _id: DRAFT });
                  await rows.collection(QUESTS).insertOne(draft(fields));
                } else {
                  await rows
                    .collection(QUESTS)
                    .updateOne({ _id: DRAFT }, { $set: fields });
                }
              }
              return exec();
            },
            () =>
              outcome(() => publish(), 409, 'QUEST_CONFIG_REVISION_CONFLICT'),
          ),
        { seed: publishSeed() },
      );
    }
    step(
      '52-publish-key-won-by-another-quest',
      { ...publishCall, rival: 'publish-key' },
      async () => {
        const result = await interleave(
          async (query, exec) => {
            if (
              query.model.modelName !== Quest.name ||
              query.op !== 'findOneAndUpdate'
            )
              return exec();
            await rows.collection(QUESTS).updateOne(
              { _id: oid(52) },
              {
                $set: { publish_request_key: PUBLISH_KEY },
              },
            );
            return trackDuplicate(exec);
          },
          () => outcome(() => publish(), 409),
        );
        expect(duplicateIndexes).toEqual([
          { code: 11000, keyPattern: { publish_request_key: 1 } },
        ]);
        return result;
      },
      {
        seed: {
          quests: [
            source(),
            draft(),
            outside(52, {
              start_date: END,
              end_date: ACTIVE.end_date,
              quest_type: 'sponsor',
            }),
          ],
          offers: [offer(1)],
        },
      },
    );

    step(
      '53-admin-catalogue-evaluates-draft',
      { service: 'catalog', method: 'getAdminCatalog', id: DRAFT },
      () => outcome(() => catalog.getAdminCatalog(DRAFT.toHexString())),
      { seed: publishSeed() },
    );
    step(
      '54-public-catalogue-with-enabled-and-disabled-brands',
      {
        service: 'catalog',
        method: ['getPublicCatalog', 'getPublicCatalogForQuest'],
        id: SOURCE,
      },
      async () => ({
        monthly: await outcome(() => catalog.getPublicCatalog()),
        byId: await outcome(() =>
          catalog.getPublicCatalogForQuest(SOURCE.toHexString()),
        ),
      }),
      {
        seed: {
          quests: [
            source({
              reward_model: 'legacy_v1',
              tasks: [],
              start_date: new Date('2026-11-24T00:00:00Z'),
            }),
            {
              ...source({ reward_model: 'legacy_v1', tasks: [] }),
              _id: oid(54),
            },
          ],
          offers: [
            offer(1, { brand_id: oid(301), extra_point: 90 }),
            offer(2, { brand_id: oid(302) }),
            offer(3),
          ],
          brands: [
            {
              _id: oid(301),
              brand_name: 'Recorded enabled brand',
              disabled: false,
            },
            {
              _id: oid(302),
              brand_name: 'Recorded disabled brand',
              disabled: true,
            },
          ],
          conversions: [
            { _id: oid(401), merchant_id: 202, conversion_status: 'approved' },
          ],
        },
      },
    );

    const insightCall = {
      service: 'insights',
      method: 'recordEvents',
      input: eventInput,
      actor: eventActor,
    };
    const eventSeed = { quests: [source({ tasks: [spendTask] })] };
    step(
      '55-events-without-actor',
      { ...insightCall, actor: null },
      async () => {
        const answer = await insights.recordEvents(eventInput, null);
        expect(answer).toEqual({ recorded: 0, skipped: 1 });
        return answer;
      },
      // A live quest with the task: a dropped gate would reach the actor key.
      { seed: eventSeed },
    );
    step('56-events-for-missing-quest', insightCall, async () => {
      const answer = await insights.recordEvents(eventInput, eventActor);
      expect(answer).toEqual({ recorded: 0, skipped: 1 });
      return answer;
    });
    step(
      '57-events-for-closed-quest',
      insightCall,
      async () => {
        const answer = await insights.recordEvents(eventInput, eventActor);
        expect(answer).toEqual({ recorded: 0, skipped: 1 });
        return answer;
      },
      { seed: { quests: [source({ status: 'close', tasks: [spendTask] })] } },
    );
    step(
      '58-events-repeat-in-one-bangkok-day',
      { ...insightCall, times: 3 },
      async () => {
        const now = new Date();
        const first = await insights.recordEvents(eventInput, eventActor, now);
        jest.setSystemTime(new Date(now.getTime() + 600_000));
        const later = await insights.recordEvents(
          eventInput,
          eventActor,
          new Date(),
        );
        const older = await insights.recordEvents(eventInput, eventActor, now);
        const stored = await rows.collection(ACTIVITIES).findOne({});
        expect(stored).toMatchObject({
          occurrences: 3,
          occurred_at: now,
          last_occurred_at: new Date(),
        });
        return { first, later, older };
      },
      { seed: eventSeed },
    );

    step(
      '59-events-concurrent-on-one-dedupe-key',
      { ...insightCall, concurrent: true },
      async () => {
        const answers = await writeTogether(
          (query) =>
            query.model.modelName === QuestTaskActivity.name &&
            query.op === 'updateOne',
          () =>
            Promise.all([
              insights.recordEvents(eventInput, eventActor),
              insights.recordEvents(eventInput, eventActor),
            ]),
        );
        expect(answers).toEqual(Array(2).fill({ recorded: 1, skipped: 0 }));
        expect(await rows.collection(ACTIVITIES).countDocuments()).toBe(1);
        const saved = await rows.collection(ACTIVITIES).findOne({});
        expect(saved?.occurrences).toBe(2);
        return answers;
      },
      { seed: eventSeed, race: true },
    );

    step(
      '60-insights-country-quest-and-offer-populate',
      {
        service: 'insights',
        method: 'getInsights',
        id: SOURCE,
        access: countryAccess,
      },
      () =>
        outcome(() =>
          insights.getInsights(
            SOURCE.toHexString(),
            undefined,
            undefined,
            countryAccess,
          ),
        ),
      { seed: createSeed },
    );

    const autoCall = { service: 'autoClose', method: 'run' };
    const ended = {
      start_date: ACTIVE.start_date,
      end_date: new Date('2026-11-28T00:00:00Z'),
    };
    const dueQuest = {
      _id: oid(65),
      status: 'open',
      ...ended,
      campaign_revision: 4,
    };
    // One quest the sweep would close, so a dropped gate shows as a close.
    const dueSeed = { quests: [dueQuest] };
    step(
      '61-auto-close-cron-disabled',
      autoCall,
      () => outcome(() => cron.run()),
      {
        seed: dueSeed,
        flags: { CRON_ENABLED: 'false' },
      },
    );
    step(
      '62-auto-close-feature-disabled',
      autoCall,
      () => outcome(() => cron.run()),
      {
        seed: dueSeed,
        flags: { QUEST_AUTO_CLOSE_ENABLED: 'false' },
      },
    );
    step(
      '63-auto-close-scheduler-lock-not-held',
      autoCall,
      () => outcome(() => cron.run()),
      {
        seed: dueSeed,
        flags: { SCHEDULER_LOCK_ENABLED: '1' },
      },
    );

    const closeSeed = {
      quests: [
        { _id: oid(60), status: 'close', ...ended },
        { _id: oid(61), status: 'open', ...ACTIVE },
        { _id: oid(62), status: 'open', ...ended, end_date: 'unreadable' },
        { _id: oid(63), status: 'open', start_date: ACTIVE.start_date },
        {
          _id: oid(64),
          status: 'open',
          ...ended,
          name: 'Field outside candidate projection',
        },
        dueQuest,
        // Starts after it ended: the sweep derives `scheduled` and skips it.
        { _id: oid(66), status: 'open', ...ended, start_date: START },
      ],
    };
    step(
      '64-auto-close-continues-after-refused-close',
      { ...autoCall, method: 'sweep', refused: oid(64) },
      async () => {
        // Refuse the named quest, not the first call: the sweep's query has no
        // sort, so the store decides which quest comes first.
        closeQuest.mockImplementation(async ({ quest_id }) => {
          if (quest_id === oid(64).toHexString())
            throw new Error('Synthetic stale revision');
        });
        const answer = await cron.sweep(new Date());
        expect(answer).toEqual({ closed: 1, refused: 1 });
        // Both closes are tried, in whichever order the store returned them.
        expect(closeQuestCallsById()).toEqual([
          [
            {
              quest_id: oid(64).toHexString(),
              status: 'close',
              expected_campaign_revision: 0,
            },
          ],
          [
            {
              quest_id: oid(65).toHexString(),
              status: 'close',
              expected_campaign_revision: 4,
            },
          ],
        ]);
        return answer;
      },
      { seed: closeSeed },
    );
    step(
      '65-auto-close-run-logs-success',
      autoCall,
      async () => {
        await cron.run();
        expect(closeQuest).toHaveBeenCalledTimes(2);
        expect(logs).toEqual([
          { level: 'log', args: [expect.stringContaining('2 quest(s)')] },
        ]);
      },
      { seed: closeSeed },
    );
    step(
      '66-auto-close-store-read-fails',
      autoCall,
      async () => {
        await cron.run();
        expect(closeQuest).not.toHaveBeenCalled();
        expect(logs).toEqual([
          {
            level: 'error',
            args: [expect.stringContaining('Quest auto-close sweep failed:')],
          },
        ]);
      },
      { broken: true },
    );
    /**
     * Both callers read the old state before either writes. Let the named
     * writer win so the transcript and the losing branch replay consistently.
     */
    async function writeTogether<T>(
      matches: (query: MongoQuery) => boolean,
      run: () => Promise<T>,
      preferred?: (query: MongoQuery) => boolean,
    ) {
      let arrived = 0;
      let releaseLine!: () => void;
      let releaseSecond!: () => void;
      const line = new Promise<void>((resolve) => {
        releaseLine = resolve;
      });
      const firstWrite = new Promise<void>((resolve) => {
        releaseSecond = resolve;
      });
      return interleave(async (query, exec) => {
        if (!matches(query) || arrived >= 2) return exec();
        const position = ++arrived;
        if (position === 2) releaseLine();
        await line;
        if (!(preferred?.(query) ?? position === 1)) {
          await firstWrite;
          return trackDuplicate(exec);
        }
        try {
          return await trackDuplicate(exec);
        } finally {
          releaseSecond();
        }
      }, run);
    }

    const isQuestWrite = (query: MongoQuery) =>
      query.model.modelName === Quest.name && query.op === 'findOneAndUpdate';

    step(
      '67-publish-concurrent-same-key',
      { ...publishCall, concurrent: true },
      async () => {
        const answers = await writeTogether(isQuestWrite, () =>
          Promise.all([outcome(() => publish()), outcome(() => publish())]),
        );
        expect(answers[0]).toEqual(answers[1]);
        const stored = await rows.collection(QUESTS).findOne({ _id: DRAFT });
        expect(stored).toMatchObject({
          publication_status: 'published',
          publish_request_key: PUBLISH_KEY,
          rewards: source().rewards,
          reward_caps: source().reward_caps,
          reward_distribution_delay_days: 9,
          tasks: [brandTask(1)],
        });
        return answers;
      },
      { seed: publishSeed(), race: true },
    );

    step(
      '68-create-concurrent-same-key',
      { ...createCall, concurrent: true },
      async () => {
        const answers = await writeTogether(isQuestWrite, () =>
          Promise.all([outcome(() => create()), outcome(() => create())]),
        );
        expect(answers[0]).toEqual(answers[1]);
        expect(
          await rows.collection(QUESTS).countDocuments({ revision_of: SOURCE }),
        ).toBe(1);
        return answers;
      },
      { seed: createSeed, race: true },
    );

    step(
      '69-create-two-keys-compete-for-one-lineage',
      { ...createCall, concurrentKey: SECOND_REQUEST },
      async () => {
        const answers = await writeTogether(
          isQuestWrite,
          () =>
            Promise.all([
              outcome(() => create()),
              outcome(() => create({ request_key: SECOND_REQUEST })),
            ]),
          (query) => query.getFilter().revision_request_key === REQUEST,
        );
        const drafts = await rows
          .collection(QUESTS)
          .find(
            { revision_of: SOURCE },
            {
              sort: { revision_number: 1 },
            },
          )
          .toArray();
        expect(
          drafts.map(({ revision_request_key, revision_number }) => [
            revision_request_key,
            revision_number,
          ]),
        ).toEqual([
          [REQUEST, 1],
          [SECOND_REQUEST, 2],
        ]);
        expect(duplicateIndexes).toEqual([
          {
            code: 11000,
            keyPattern: { revision_of: 1, revision_number: 1 },
          },
        ]);
        return answers;
      },
      { seed: createSeed, race: true },
    );

    step(
      '70-publish-preflight-source-is-draft',
      publishCall,
      () => outcome(() => publish(), 409, 'QUEST_CONFIG_REVISION_CONFLICT'),
      {
        seed: publishSeed({}, source({ publication_status: 'draft' })),
      },
    );
    step(
      '71-publish-preflight-source-config-stale',
      publishCall,
      () => outcome(() => publish(), 409, 'QUEST_CONFIG_REVISION_CONFLICT'),
      {
        seed: publishSeed({}, source({ config_revision: 4 })),
      },
    );
    for (const [name, revisions] of [
      [
        '72-publish-preflight-zero-campaign-and-missing-config',
        { campaign_revision: 0 },
      ],
      [
        '73-publish-preflight-missing-campaign-and-zero-config',
        { config_revision: 0 },
      ],
    ] as const) {
      step(name, publishCall, () => outcome(() => publish()), {
        seed: publishSeed(
          {
            revision_source_campaign_revision: 0,
            revision_source_config_revision: 0,
          },
          { _id: SOURCE, ...ACTIVE, ...revisions },
        ),
      });
    }
  },
);
