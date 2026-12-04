import path from 'node:path';

import { HttpException, type Provider } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import type { AdminGeoAccess } from 'src/admin/scope/admin-geo-scope';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { exactCommandLog } from 'src/offer/testing/exact-command-log';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  loggerWarningLog,
  mongoCommandLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { QUEST_BRAND_POPULARITY_PORT_PROVIDER } from './quest-brand-popularity.mongo.adapter';
import { QuestEconomicMutationPolicy } from './quest-economic-mutation-policy.service';
import { QuestRevisionPreflightService } from './quest-revision-preflight.service';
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

/**
 * #6403 Part 2a. What the quest task catalogue and the quest task insights
 * return, warn and write on today's code, for every read the two moved
 * aggregations feed: the brand popularity ranking (an aggregation over
 * `conversions`) orders the legacy brand rows of the public, by-id and admin
 * catalogues and of the insights' allowed task keys; the engagement roll-up
 * (an aggregation over `quest_task_activities`) is the admin insights read.
 * The move behind the two ports must leave every file here unchanged.
 *
 * Each step is a fresh Nest module over the real models, so the catalogue's
 * fifteen-minute ranking cache and the insights' key cache start empty, as
 * they do after a deploy. `exact` is every driver command whole, in the key
 * order it was sent (options, sort, limit and cursor included), so a changed
 * option or stage order fails here even where `commands` would not see it.
 *
 * 12:00 on 17 Nov 2026 in Bangkok is the frozen clock. Every date is an
 * absolute instant and the Bangkok day bounds carry their own offset, so the
 * files do not depend on the process time zone.
 */
const RECORDED_AT = new Date('2026-11-17T05:00:00.000Z');

const QUESTS = 'quests';
const OFFERS = 'offers';
const BRANDS = 'brands';
const CONVERSIONS = 'conversions';
const ACTIVITIES = 'quest_task_activities';
const TOUCHED = [QUESTS, OFFERS, BRANDS, CONVERSIONS, ACTIVITIES];

const FLAGS = [
  'QUEST_REVISION_WORKFLOW_ENABLED',
  'QUEST_TASK_V2_ENABLED',
  'QUEST_REVISION_PUBLISH_READY',
] as const;

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

const oid = (n: number) =>
  new Types.ObjectId(`6403a2a0000000000000${String(n).padStart(4, '0')}`);

const offerOid = (merchant: number) => oid(1000 + merchant);

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

/** Thirty shops, merchants 101 to 130. The store's own order is 101 first. */
function offerRows(): Row[] {
  return Array.from({ length: 30 }, (_, index) => {
    const merchant = 101 + index;
    return {
      _id: offerOid(merchant),
      offer_id: merchant,
      offer_name: `Shop ${merchant}`,
      merchant_id: merchant,
      extra_point: 200 - index,
      status: 'active',
      countries_iso: merchant === 130 ? ['VN'] : ['TH'],
    };
  });
}

function conversionRows(
  merchant: number | null | undefined,
  count: number,
  status: string,
): Row[] {
  return Array.from({ length: count }, () => {
    const row: Row = { conversion_status: status, offer_id: 7 };
    if (merchant !== undefined) row.merchant_id = merchant;
    return row;
  });
}

/**
 * Approved and paid counts per merchant, built so the cut at 25 falls inside
 * a tie: merchants 101, 106 and 108 share the lowest count, and only 101 (the
 * lowest id) keeps a place. 999 has no shop and still takes a place. 104 is
 * paid only and ties 105 (approved only). 102 has only rows that must not
 * count, and the rows with no merchant id would outrank every shop.
 */
function rankedConversionRows(): Row[] {
  const approved: Array<[number, number]> = [
    [103, 40],
    [110, 35],
    [999, 34],
    [107, 30],
    [105, 25],
    [120, 24],
    [121, 23],
    [122, 22],
    [123, 21],
    [124, 20],
    [125, 19],
    [126, 18],
    [127, 17],
    [128, 16],
    [111, 15],
    [112, 14],
    [113, 13],
    [114, 12],
    [115, 11],
    [116, 10],
    [117, 9],
    [118, 8],
    [119, 7],
    [101, 2],
    [106, 2],
    [108, 2],
  ];
  return [
    ...approved.flatMap(([merchant, count]) =>
      conversionRows(merchant, count, 'approved'),
    ),
    ...conversionRows(104, 25, 'paid'),
    ...conversionRows(102, 50, 'pending'),
    ...conversionRows(102, 50, 'rejected'),
    ...conversionRows(102, 50, 'Approved'),
    ...conversionRows(102, 50, ' paid'),
    ...conversionRows(null, 60, 'approved'),
    ...conversionRows(undefined, 60, 'paid'),
  ];
}

const activeWindow = {
  start_date: new Date('2026-11-01T00:00:00.000Z'),
  end_date: new Date('2026-11-30T16:59:59.999Z'),
};

const Q_LEGACY = oid(1);
const Q_OVERLAY = oid(2);
const Q_TASK_V2 = oid(3);
const Q_HIDDEN = oid(4);
const Q_CLOSED = oid(5);
const Q_INSIGHTS = oid(6);
const Q_OTHER = oid(7);
const Q_VIETNAM = oid(8);
const Q_QUIET = oid(9);
const Q_MISSING = oid(10);

const brandTask = (merchant: number, key: string, sortOrder: number): Row => ({
  task_key: key,
  task_type: 'brand_purchase',
  offer: offerOid(merchant),
  offer_id: merchant,
  merchant_id: merchant,
  points: 60,
  sort_order: sortOrder,
  enabled: true,
});

function questRows(): Row[] {
  return [
    {
      _id: Q_LEGACY,
      quest_type: 'ggq',
      publication_status: 'published',
      status: 'open',
      config_revision: 3,
      ...activeWindow,
    },
    {
      _id: Q_OVERLAY,
      quest_type: 'sponsor',
      publication_status: 'published',
      status: 'open',
      config_revision: 5,
      ...activeWindow,
      tasks: [brandTask(110, 'task_brand_110', 0)],
    },
    {
      _id: Q_TASK_V2,
      quest_type: 'sponsor',
      publication_status: 'published',
      status: 'open',
      reward_model: 'task_v2',
      ...activeWindow,
      tasks: [brandTask(103, 'task_brand_103', 0)],
    },
    {
      _id: Q_HIDDEN,
      quest_type: 'sponsor',
      publication_status: 'published',
      status: 'open',
      ...activeWindow,
      hidden_backup_offer_ids: [
        offerOid(103).toHexString(),
        offerOid(119).toHexString(),
      ],
    },
    {
      _id: Q_CLOSED,
      quest_type: 'sponsor',
      publication_status: 'published',
      status: 'close',
      ...activeWindow,
    },
    {
      _id: Q_INSIGHTS,
      quest_type: 'sponsor',
      publication_status: 'published',
      status: 'open',
      ...activeWindow,
      tasks: [brandTask(110, 'task_alpha', 0)],
    },
    {
      _id: Q_VIETNAM,
      quest_type: 'sponsor',
      publication_status: 'published',
      status: 'open',
      ...activeWindow,
      tasks: [brandTask(130, 'task_vn', 0)],
    },
    {
      _id: Q_QUIET,
      quest_type: 'sponsor',
      publication_status: 'published',
      status: 'open',
      ...activeWindow,
      tasks: [brandTask(110, 'task_alpha', 0)],
    },
  ];
}

/** The first Bangkok day of the range tests: 10 Nov 2026 starts at 17:00Z on 9 Nov. */
const FROM_DAY_START = new Date('2026-11-09T17:00:00.000Z');
/** The last Bangkok day of the range tests: 12 Nov 2026 ends at 16:59:59.999Z. */
const TO_DAY_END = new Date('2026-11-12T16:59:59.999Z');
const INSIDE = new Date('2026-11-11T03:00:00.000Z');

let activitySerial = 0;
function activity(
  questId: Types.ObjectId,
  taskKey: string,
  eventType: 'view' | 'click',
  actorKey: string,
  actorKind: 'user' | 'anonymous',
  occurrences: number,
  occurredAt: Date,
  taskType?: string,
): Row {
  activitySerial += 1;
  const row: Row = {
    quest_id: questId,
    task_key: taskKey,
    event_type: eventType,
    actor_key: actorKey,
    actor_kind: actorKind,
    day_bucket: occurredAt.toISOString().slice(0, 10),
    dedupe_key: `seed-${activitySerial}`,
    occurrences,
    last_occurred_at: occurredAt,
    occurred_at: occurredAt,
  };
  if (taskType) row.task_type = taskType;
  return row;
}

/**
 * The insights quest's activity, plus a decoy quest with the same task keys.
 * Each task keeps one task type across its rows, so `$first` cannot pick a
 * different one between runs.
 */
function activityRows(): Row[] {
  activitySerial = 0;
  const q = Q_INSIGHTS;
  const alpha = 'brand_purchase';
  return [
    activity(q, 'task_alpha', 'view', 'u:A', 'user', 3, INSIDE, alpha),
    activity(
      q,
      'task_alpha',
      'view',
      'u:A',
      'user',
      2,
      new Date('2026-11-12T03:00:00.000Z'),
      alpha,
    ),
    activity(q, 'task_alpha', 'view', 'a:B', 'anonymous', 1, INSIDE, alpha),
    activity(q, 'task_alpha', 'view', 'u:C', 'user', 4, FROM_DAY_START, alpha),
    activity(q, 'task_alpha', 'click', 'u:A', 'user', 1, INSIDE, alpha),
    activity(
      q,
      'task_alpha',
      'click',
      'a:B',
      'anonymous',
      2,
      TO_DAY_END,
      alpha,
    ),
    activity(q, 'task_alpha', 'click', 'k:E', 'user', 1, INSIDE, alpha),
    activity(
      q,
      'task_alpha',
      'click',
      'k:E',
      'anonymous',
      3,
      new Date('2026-11-12T04:00:00.000Z'),
      alpha,
    ),
    activity(q, 'task_beta', 'view', 'u:A', 'user', 1, INSIDE),
    activity(
      q,
      'task_gamma',
      'click',
      'u:D',
      'user',
      5,
      INSIDE,
      'friend_referral',
    ),
    activity(
      q,
      'task_gamma',
      'click',
      'u:D',
      'user',
      6,
      new Date(FROM_DAY_START.getTime() - 1),
      'friend_referral',
    ),
    activity(
      q,
      'task_gamma',
      'view',
      'a:F',
      'anonymous',
      7,
      new Date(TO_DAY_END.getTime() + 1),
      'friend_referral',
    ),
    activity(Q_OTHER, 'task_alpha', 'view', 'u:A', 'user', 50, INSIDE, alpha),
    activity(Q_OTHER, 'task_alpha', 'click', 'u:A', 'user', 50, INSIDE, alpha),
  ];
}
describeLocalMongo(
  'quest task catalogue and insights, recorded output and effects (#6403 Part 2a)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let failing: Connection;
    let quests: Model<Quest>;
    let offers: Model<Offer>;
    let brands: Model<Brand>;
    let conversions: Model<Conversion>;
    let activities: Model<QuestTaskActivity>;
    let brokenConversions: Model<Conversion>;
    let brokenActivities: Model<QuestTaskActivity>;
    const savedFlags: Record<string, string | undefined> = {};

    const conn = () => connection;
    const replay = recordedServiceCalls(
      path.join(__dirname, '../test-support/recorded/quest-task-aggregations'),
      {
        effects: {
          warnings: loggerWarningLog(),
          // An upsert's `_id` is the server's own, new on every run.
          activities: changedRowsIn(conn, ACTIVITIES, { omitInsertedId: true }),
          commands: mongoCommandLog(conn, TOUCHED),
          exact: exactCommandLog(conn, TOUCHED),
          failingStoreExact: exactCommandLog(
            () => failing,
            [CONVERSIONS, ACTIVITIES],
          ),
        },
      },
    );

    beforeAll(async () => {
      for (const flag of FLAGS) {
        savedFlags[flag] = process.env[flag];
        process.env[flag] = 'false';
      }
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
      const database = `recorded_quest_task_aggregations_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      quests = connection.model(Quest.name, QuestSchema) as never;
      offers = connection.model(Offer.name, OfferSchema) as never;
      brands = connection.model(Brand.name, BrandSchema) as never;
      conversions = connection.model(
        Conversion.name,
        ConversionSchema,
      ) as never;
      activities = connection.model(
        QuestTaskActivity.name,
        QuestTaskActivitySchema,
      ) as never;
      const named: Array<[Model<never>, string]> = [
        [quests as never, QUESTS],
        [offers as never, OFFERS],
        [brands as never, BRANDS],
        [conversions as never, CONVERSIONS],
        [activities as never, ACTIVITIES],
      ];
      for (const [model, name] of named) {
        if (model.collection.name !== name) {
          throw new Error(
            `${model.modelName} is stored in ${model.collection.name}`,
          );
        }
        await model.createCollection();
      }
      await activities.createIndexes();

      failing = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, `${database}_f`),
          {
            autoIndex: false,
            autoCreate: false,
            monitorCommands: true,
          },
        )
        .asPromise();
      await failing
        .collection('failing_rows')
        .insertOne({ _id: 'seed' } as never);
      await createFailingView(failing, 'failing_rows', CONVERSIONS);
      await createFailingView(failing, 'failing_rows', ACTIVITIES);
      brokenConversions = failing.model(
        Conversion.name,
        ConversionSchema,
      ) as never;
      brokenActivities = failing.model(
        QuestTaskActivity.name,
        QuestTaskActivitySchema,
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      await failing?.dropDatabase().catch(() => undefined);
      await failing?.close();
      jest.useRealTimers();
      for (const flag of FLAGS) {
        if (savedFlags[flag] === undefined) delete process.env[flag];
        else process.env[flag] = savedFlags[flag];
      }
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    type Services = {
      catalog: QuestTaskCatalogService;
      insights: QuestTaskInsightsService;
    };

    /**
     * The services as `PointModule` builds them, over the real models. A
     * failing store swaps one model for its failing view.
     */
    async function services(
      options: {
        conversionModel?: Model<Conversion>;
        activityModel?: Model<QuestTaskActivity>;
      } = {},
    ): Promise<Services> {
      const providers: Provider[] = [
        QuestTaskCatalogService,
        QUEST_TASK_CATALOG_PORT_PROVIDER,
        QuestTaskInsightsService,
        QUEST_TASK_INSIGHTS_PORT_PROVIDER,
        QuestEconomicMutationPolicy,
        QUEST_BRAND_POPULARITY_PORT_PROVIDER,
        QUEST_TASK_ACTIVITY_PORT_PROVIDER,
        {
          provide: QuestRevisionPreflightService,
          useValue: { evaluate: async () => ({ checked: true, blockers: [] }) },
        },
        { provide: getModelToken(Quest.name), useValue: quests },
        { provide: getModelToken(Offer.name), useValue: offers },
        { provide: getModelToken(Brand.name), useValue: brands },
        {
          provide: getModelToken(Conversion.name),
          useValue: options.conversionModel ?? conversions,
        },
        {
          provide: getModelToken(QuestTaskActivity.name),
          useValue: options.activityModel ?? activities,
        },
      ];
      const module = await Test.createTestingModule({ providers }).compile();
      return {
        catalog: module.get(QuestTaskCatalogService),
        insights: module.get(QuestTaskInsightsService),
      };
    }

    async function seed(
      parts: {
        conversions?: Row[];
        activities?: Row[];
      } = {},
    ): Promise<void> {
      for (const name of [QUESTS, OFFERS, BRANDS, CONVERSIONS, ACTIVITIES]) {
        await connection.collection(name).deleteMany({});
      }
      await connection.collection(QUESTS).insertMany(questRows() as never);
      await connection.collection(OFFERS).insertMany(offerRows() as never);
      if (parts.conversions?.length) {
        await connection
          .collection(CONVERSIONS)
          .insertMany(parts.conversions as never);
      }
      if (parts.activities?.length) {
        await connection
          .collection(ACTIVITIES)
          .insertMany(parts.activities as never);
      }
    }

    const ranked = () => seed({ conversions: rankedConversionRows() });

    /** A rejection as data: the HTTP answer, or a store error's name and code. */
    async function outcome(run: () => Promise<unknown>): Promise<unknown> {
      try {
        return { resolved: await run() };
      } catch (error) {
        if (error instanceof HttpException) {
          return {
            rejected: {
              name: error.name,
              status: error.getStatus(),
              response: error.getResponse(),
            },
          };
        }
        const failure = error as { name?: unknown; code?: unknown };
        return {
          rejected: {
            name: String(failure?.name),
            code: failure?.code ?? null,
          },
        };
      }
    }

    const call = (service: string, method: string, input: Row = {}) => ({
      service,
      method,
      ...input,
    });

    // ---- the brand popularity ranking (conversions) ----

    it('01 the public catalogue orders the legacy brands by approved conversions, cut at 25', () =>
      replay(
        '01-public-catalogue-ranked',
        call('catalog', 'getPublicCatalog'),
        async () =>
          outcome(async () => (await services()).catalog.getPublicCatalog()),
        ranked,
      ));

    it('02 with no conversion stored, the legacy brands keep the store order', () =>
      replay(
        '02-public-catalogue-no-conversions',
        call('catalog', 'getPublicCatalog'),
        async () =>
          outcome(async () => (await services()).catalog.getPublicCatalog()),
        () => seed(),
      ));

    it('03 a ranking read that fails leaves the store order and no error', () =>
      replay(
        '03-public-catalogue-ranking-read-fails',
        call('catalog', 'getPublicCatalog', { store: 'conversions fail' }),
        async () =>
          outcome(async () =>
            (
              await services({ conversionModel: brokenConversions })
            ).catalog.getPublicCatalog(),
          ),
        ranked,
      ));

    it('04 a second read inside fifteen minutes reuses the ranking', () =>
      replay(
        '04-public-catalogue-cached-ranking',
        call('catalog', 'getPublicCatalog', { times: 2 }),
        async () => {
          const { catalog } = await services();
          const first = await outcome(() => catalog.getPublicCatalog());
          const second = await outcome(() => catalog.getPublicCatalog());
          return { first, second };
        },
        ranked,
      ));

    it('05 a quest by id with a stored brand task keeps it first and ranks the uncovered brands', () =>
      replay(
        '05-quest-catalogue-overlay-ranked',
        call('catalog', 'getPublicCatalogForQuest', {
          id: Q_OVERLAY.toHexString(),
        }),
        async () =>
          outcome(async () =>
            (await services()).catalog.getPublicCatalogForQuest(
              Q_OVERLAY.toHexString(),
            ),
          ),
        ranked,
      ));

    it('06 a task_v2 quest by id renders its stored tasks and sends no ranking read', () =>
      replay(
        '06-quest-catalogue-task-v2-no-ranking',
        call('catalog', 'getPublicCatalogForQuest', {
          id: Q_TASK_V2.toHexString(),
        }),
        async () =>
          outcome(async () =>
            (await services()).catalog.getPublicCatalogForQuest(
              Q_TASK_V2.toHexString(),
            ),
          ),
        ranked,
      ));

    it('07 hidden backup brands leave after the ranking and the rest keep their places', () =>
      replay(
        '07-quest-catalogue-hidden-backups',
        call('catalog', 'getPublicCatalogForQuest', {
          id: Q_HIDDEN.toHexString(),
        }),
        async () =>
          outcome(async () =>
            (await services()).catalog.getPublicCatalogForQuest(
              Q_HIDDEN.toHexString(),
            ),
          ),
        ranked,
      ));

    it('08 a closed quest by id answers 404 and sends no ranking read', () =>
      replay(
        '08-quest-catalogue-closed',
        call('catalog', 'getPublicCatalogForQuest', {
          id: Q_CLOSED.toHexString(),
        }),
        async () =>
          outcome(async () =>
            (await services()).catalog.getPublicCatalogForQuest(
              Q_CLOSED.toHexString(),
            ),
          ),
        ranked,
      ));

    it('09 the admin catalogue of a running legacy quest ranks the brands with the stored names', () =>
      replay(
        '09-admin-catalogue-ranked',
        call('catalog', 'getAdminCatalog', { id: Q_LEGACY.toHexString() }),
        async () =>
          outcome(async () =>
            (await services()).catalog.getAdminCatalog(Q_LEGACY.toHexString()),
          ),
        ranked,
      ));

    it('10 the admin catalogue of a closed quest sends no ranking read', () =>
      replay(
        '10-admin-catalogue-closed',
        call('catalog', 'getAdminCatalog', { id: Q_CLOSED.toHexString() }),
        async () =>
          outcome(async () =>
            (await services()).catalog.getAdminCatalog(Q_CLOSED.toHexString()),
          ),
        ranked,
      ));

    it('11 a country admin reads the catalogue of an in-scope quest, ranked', () =>
      replay(
        '11-admin-catalogue-country-scope',
        call('catalog', 'getAdminCatalog', {
          id: Q_OVERLAY.toHexString(),
          access: TH_ACCESS,
        }),
        async () =>
          outcome(async () =>
            (await services()).catalog.getAdminCatalog(
              Q_OVERLAY.toHexString(),
              TH_ACCESS,
            ),
          ),
        ranked,
      ));

    it('12 an event for a ranked legacy brand key is recorded and an unknown key is skipped', () =>
      replay(
        '12-record-events-legacy-keys',
        call('insights', 'recordEvents', {
          questId: Q_LEGACY.toHexString(),
          events: [
            {
              eventType: 'view',
              taskKey: `legacy:offer:${offerOid(103).toHexString()}`,
              taskType: 'brand_purchase',
            },
            { eventType: 'click', taskKey: 'legacy:points-threshold:300' },
            { eventType: 'click', taskKey: 'task_unknown' },
          ],
          actor: { actorKey: 'u:recorded', actorKind: 'user' },
        }),
        async () =>
          outcome(async () =>
            (await services()).insights.recordEvents(
              {
                questId: Q_LEGACY.toHexString(),
                events: [
                  {
                    eventType: 'view',
                    taskKey: `legacy:offer:${offerOid(103).toHexString()}`,
                    taskType: 'brand_purchase',
                  },
                  {
                    eventType: 'click',
                    taskKey: 'legacy:points-threshold:300',
                  },
                  { eventType: 'click', taskKey: 'task_unknown' },
                ] as never,
              },
              { actorKey: 'u:recorded', actorKind: 'user' },
            ),
          ),
        ranked,
      ));

    // ---- the engagement roll-up (quest_task_activities) ----

    const insightsStep = (
      name: string,
      input: {
        questId: string;
        from?: string;
        to?: string;
        access?: AdminGeoAccess;
      },
      options: { activityModel?: Model<QuestTaskActivity> } = {},
    ) =>
      replay(
        name,
        call('insights', 'getInsights', input),
        async () =>
          outcome(async () =>
            (await services(options)).insights.getInsights(
              input.questId,
              input.from,
              input.to,
              input.access,
            ),
          ),
        () => seed({ activities: activityRows() }),
      );

    it('13 insights with no range count every row of the quest, and none of another quest', () =>
      insightsStep('13-insights-no-range', {
        questId: Q_INSIGHTS.toHexString(),
      }));

    it('14 insights from a Bangkok day count rows from its first instant', () =>
      insightsStep('14-insights-from-day', {
        questId: Q_INSIGHTS.toHexString(),
        from: '2026-11-10',
      }));

    it('15 insights to a Bangkok day count rows up to its last instant', () =>
      insightsStep('15-insights-to-day', {
        questId: Q_INSIGHTS.toHexString(),
        to: '2026-11-12',
      }));

    it('16 insights between two instants include both ends', () =>
      insightsStep('16-insights-between-instants', {
        questId: Q_INSIGHTS.toHexString(),
        from: FROM_DAY_START.toISOString(),
        to: TO_DAY_END.toISOString(),
      }));

    it('17 an unreadable from date is refused before the roll-up', () =>
      insightsStep('17-insights-invalid-from', {
        questId: Q_INSIGHTS.toHexString(),
        from: 'not-a-date',
      }));

    it('18 an unreadable to date is refused before the roll-up', () =>
      insightsStep('18-insights-invalid-to', {
        questId: Q_INSIGHTS.toHexString(),
        to: 'tomorrow-ish',
      }));

    it('19 an invalid quest id is refused before any read', () =>
      insightsStep('19-insights-invalid-quest-id', { questId: 'not-an-id' }));

    it('20 a country admin reads an in-scope quest', () =>
      insightsStep('20-insights-country-in-scope', {
        questId: Q_INSIGHTS.toHexString(),
        access: TH_ACCESS,
      }));

    it('21 a country admin is refused an out-of-scope quest before the roll-up', () =>
      insightsStep('21-insights-country-out-of-scope', {
        questId: Q_VIETNAM.toHexString(),
        access: TH_ACCESS,
      }));

    it('22 a country admin asking for a missing quest gets 404 before the roll-up', () =>
      insightsStep('22-insights-country-missing-quest', {
        questId: Q_MISSING.toHexString(),
        access: TH_ACCESS,
      }));

    it('23 a quest with no activity answers zero totals and no rate', () =>
      insightsStep('23-insights-no-activity', {
        questId: Q_QUIET.toHexString(),
      }));

    it('24 a roll-up that fails rejects with the store error', () =>
      insightsStep(
        '24-insights-roll-up-fails',
        { questId: Q_INSIGHTS.toHexString() },
        { activityModel: brokenActivities },
      ));
  },
);
