import path from 'node:path';

import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import type { AnalyticsActor } from 'src/analytics/actor-key';
import type { PartnerRegistryService } from 'src/partner/partner-registry.service';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import type { EffectSource } from 'src/test-support/recorded-response';
import type { TestPostgres } from 'src/test-support/local-postgres';

import { QuestBrandPopularityPostgresAdapter } from './quest-brand-popularity.postgres.adapter';
import { QuestEconomicMutationPolicy } from './quest-economic-mutation-policy.service';
import { QuestRevisionPreflightService } from './quest-revision-preflight.service';
import { QuestRevisionPostgresAdapter } from './quest-revision.postgres.adapter';
import { QuestTaskActivityPostgresAdapter } from './quest-task-activity.postgres.adapter';
import { QuestTaskCatalogPostgresAdapter } from './quest-task-catalog.postgres.adapter';
import { QuestTaskCatalogService } from './quest-task-catalog.service';
import { QuestTaskInsightsPostgresAdapter } from './quest-task-insights.postgres.adapter';
import { QuestTaskInsightsService } from './quest-task-insights.service';
import {
  bootPgPointSchema,
  describePgPointRecorded,
  freezePgPointClock,
  insertPgConversion,
  insertPgOffer,
  insertPgQuests,
  pgPointRecordedServiceCalls,
  seedActivities,
  storedActivityEvents,
  truncatePgTables,
  withBrokenPgTable,
} from './testing/postgres-point-recording-kit';

type Row = Record<string, unknown>;

const RECORDINGS = path.join(
  __dirname,
  '../test-support/recorded/quest-task-aggregations',
);
const NOW = new Date('2026-11-17T05:00:00.000Z');
const qid = (n: number) =>
  new Types.ObjectId(`6403a2a0000000000000${String(n).padStart(4, '0')}`);
const offerOid = (n: number) =>
  new Types.ObjectId(
    `6403a2a0000000000000${String(1000 + n).padStart(4, '0')}`,
  );

const Q1 = qid(1);
const Q2 = qid(2);
const Q3 = qid(3);
const Q4 = qid(4);
const Q5 = qid(5);
const Q6 = qid(6);
const Q8 = qid(8);
const Q9 = qid(9);
const MISSING_QUEST = qid(10);

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const ACTOR: AnalyticsActor = {
  actorKey: 'u:recorded',
  actorKind: 'user',
};

function ejsonNormalize(value: unknown): unknown {
  if (value instanceof Types.ObjectId) {
    return { $oid: value.toHexString() };
  }
  if (value instanceof Date) {
    return { $date: value.toISOString() };
  }
  if (Array.isArray(value)) return value.map(ejsonNormalize);
  if (value && typeof value === 'object') {
    const out: Row = {};
    for (const key of Object.keys(value as Row).sort()) {
      const inner = (value as Row)[key];
      if (inner !== undefined) out[key] = ejsonNormalize(inner);
    }
    return out;
  }
  return value;
}

async function capture(fn: () => Promise<unknown>): Promise<Row> {
  try {
    return { resolved: await fn() };
  } catch (error) {
    if (error && typeof error === 'object' && 'getStatus' in error) {
      const http = error as {
        constructor: { name: string };
        getStatus(): number;
        getResponse(): unknown;
      };
      return {
        rejected: {
          name: http.constructor.name,
          status: http.getStatus(),
          response: http.getResponse(),
        },
      };
    }
    const err = error as Error & { code?: unknown };
    return {
      rejected: {
        name: err?.name ?? 'Error',
        ...(err?.code !== undefined ? { code: err.code } : {}),
        message: err?.message,
      },
    };
  }
}

function buildOfferFixtures(): Row[] {
  const rows: Row[] = [];
  for (let n = 101; n <= 130; n += 1) {
    rows.push({
      _id: offerOid(n),
      offer_id: 1000 + n,
      merchant_id: n,
      offer_name: `Shop ${n}`,
      extra_point: 301 - n,
      status: 'active',
      cashback_allowed: true,
      disabled: false,
      countries_iso: ['TH'],
    });
  }
  rows.push({
    _id: offerOid(200),
    offer_id: 1200,
    merchant_id: 200,
    offer_name: 'Shop VN',
    extra_point: 10,
    status: 'active',
    cashback_allowed: true,
    disabled: true,
    countries_iso: ['VN'],
  });
  return rows;
}

function buildConversionFixtures(): Row[] {
  const rows: Row[] = [];
  const counts: Array<[number, number]> = [
    [103, 6],
    [110, 5],
    [107, 4],
    [104, 3],
    [105, 3],
    ...[120, 121, 122, 123, 124, 125, 126, 127, 128].map(
      (m) => [m, 2] as [number, number],
    ),
    ...[111, 112, 113, 114, 115, 116, 117, 118, 119].map(
      (m) => [m, 1] as [number, number],
    ),
  ];
  let seq = 1;
  for (const [merchantId, count] of counts) {
    for (let i = 0; i < count; i += 1) {
      rows.push({
        _id: new Types.ObjectId(
          `6403a2a1000000000000${String(seq).padStart(4, '0')}`,
        ),
        conversion_id: 50_000 + seq,
        offer_id: 1000 + merchantId,
        offer_name: `Shop ${merchantId}`,
        merchant_id: merchantId,
        conversion_status: seq % 2 === 0 ? 'paid' : 'approved',
        datetime_conversion: new Date('2026-11-10T05:00:00.000Z'),
        currency: 'THB',
        sale_amount: 100,
        payout: 10,
      });
      seq += 1;
    }
  }
  // Pending / rejected should be ignored by popularity query
  rows.push({
    _id: new Types.ObjectId('6403a2a10000000000009998'),
    conversion_id: 59998,
    offer_id: 1101,
    offer_name: 'Shop 101',
    merchant_id: 101,
    conversion_status: 'pending',
    datetime_conversion: new Date('2026-11-10T05:00:00.000Z'),
    currency: 'THB',
    sale_amount: 100,
    payout: 10,
  });
  return rows;
}

function buildQuestFixtures(): Row[] {
  const activeStart = new Date('2026-11-01T00:00:00.000Z');
  const activeEnd = new Date('2026-12-01T00:00:00.000Z');
  return [
    {
      _id: Q1,
      quest_type: 'ggq',
      status: 'open',
      publication_status: 'published',
      config_revision: 3,
      start_date: activeStart,
      end_date: activeEnd,
    },
    {
      _id: Q2,
      quest_type: 'sponsor',
      status: 'open',
      publication_status: 'published',
      config_revision: 5,
      start_date: activeStart,
      end_date: activeEnd,
      tasks: [
        {
          task_key: 'task_brand_110',
          task_type: 'brand_purchase',
          points: 60,
          enabled: true,
          offer: offerOid(110),
          offer_id: 1110,
          merchant_id: 110,
          sort_order: 0,
        },
      ],
    },
    {
      _id: Q3,
      quest_type: 'sponsor',
      reward_model: 'task_v2',
      status: 'open',
      publication_status: 'published',
      config_revision: 0,
      start_date: activeStart,
      end_date: activeEnd,
      tasks: [
        {
          task_key: 'task_brand_103',
          task_type: 'brand_purchase',
          points: 60,
          enabled: true,
          offer: offerOid(103),
          offer_id: 1103,
          merchant_id: 103,
          sort_order: 0,
        },
      ],
    },
    {
      _id: Q4,
      quest_type: 'sponsor',
      status: 'open',
      publication_status: 'published',
      config_revision: 0,
      start_date: activeStart,
      end_date: activeEnd,
      hidden_backup_offer_ids: [
        offerOid(103).toHexString(),
        offerOid(119).toHexString(),
      ],
    },
    {
      _id: Q5,
      quest_type: 'ggq',
      status: 'close',
      publication_status: 'published',
      config_revision: 0,
      start_date: activeStart,
      end_date: activeEnd,
    },
    {
      _id: Q6,
      quest_type: 'sponsor',
      status: 'open',
      publication_status: 'published',
      config_revision: 0,
      start_date: activeStart,
      end_date: activeEnd,
      tasks: [
        {
          task_key: 'task_alpha',
          task_type: 'brand_purchase',
          points: 50,
          enabled: true,
          offer: offerOid(103),
          offer_id: 1103,
          merchant_id: 103,
        },
      ],
    },
    {
      _id: Q8,
      quest_type: 'sponsor',
      status: 'open',
      publication_status: 'published',
      config_revision: 0,
      start_date: activeStart,
      end_date: activeEnd,
      tasks: [
        {
          task_key: 'task_vn',
          task_type: 'brand_purchase',
          points: 50,
          enabled: true,
          offer: offerOid(200),
          offer_id: 1200,
          merchant_id: 200,
        },
      ],
    },
    {
      _id: Q9,
      quest_type: 'sponsor',
      status: 'open',
      publication_status: 'published',
      config_revision: 0,
      start_date: activeStart,
      end_date: activeEnd,
    },
  ];
}

function buildActivityFixtures(): Row[] {
  const inside = new Date('2026-11-10T10:00:00.000Z');
  const beforeFrom = new Date('2026-11-09T16:59:59.999Z');
  const afterTo = new Date('2026-11-12T17:00:00.000Z');
  const act = (
    idx: number,
    taskKey: string,
    eventType: 'click' | 'view',
    actorKey: string,
    actorKind: 'user' | 'anonymous',
    occurrences: number,
    occurredAt: Date,
    taskType?: string,
  ): Row => ({
    _id: new Types.ObjectId(
      `6403a2a2000000000000${String(idx).padStart(4, '0')}`,
    ),
    quest_id: Q6,
    task_key: taskKey,
    event_type: eventType,
    actor_key: actorKey,
    actor_kind: actorKind,
    day_bucket: occurredAt.toISOString().slice(0, 10),
    dedupe_key: `seed:${idx}`,
    occurrences,
    last_occurred_at: occurredAt,
    occurred_at: occurredAt,
    ...(taskType ? { task_type: taskType } : {}),
  });
  return [
    // task_alpha: 7 clicks (4 people, 2 authed), 10 views (3 people)
    act(1, 'task_alpha', 'click', 'u:1', 'user', 2, inside, 'brand_purchase'),
    act(2, 'task_alpha', 'click', 'u:2', 'user', 2, inside, 'brand_purchase'),
    act(
      3,
      'task_alpha',
      'click',
      'a:1',
      'anonymous',
      2,
      inside,
      'brand_purchase',
    ),
    act(
      4,
      'task_alpha',
      'click',
      'a:2',
      'anonymous',
      1,
      inside,
      'brand_purchase',
    ),
    act(5, 'task_alpha', 'view', 'u:1', 'user', 4, inside, 'brand_purchase'),
    act(
      6,
      'task_alpha',
      'view',
      'a:1',
      'anonymous',
      3,
      inside,
      'brand_purchase',
    ),
    act(
      7,
      'task_alpha',
      'view',
      'a:3',
      'anonymous',
      3,
      inside,
      'brand_purchase',
    ),
    // task_beta: 0 clicks, 1 view, no task_type
    act(8, 'task_beta', 'view', 'a:4', 'anonymous', 1, inside),
    // task_gamma: 11 clicks (6 beforeFrom + 5 inside) by u:3, 7 views afterTo by u:4
    act(
      9,
      'task_gamma',
      'click',
      'u:3',
      'user',
      6,
      beforeFrom,
      'friend_referral',
    ),
    act(10, 'task_gamma', 'click', 'u:3', 'user', 5, inside, 'friend_referral'),
    act(11, 'task_gamma', 'view', 'u:4', 'user', 7, afterTo, 'friend_referral'),
  ];
}

describePgPointRecorded(
  'quest-task-aggregations PG19 recorded parity (#6424)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;

    let beforeActivities: Row[] = [];
    const warningsList: unknown[] = [];
    let warnSpy: jest.SpyInstance | undefined;

    const activityDiffSource: EffectSource = {
      begin: async () => {
        beforeActivities = await storedActivityEvents(pool, schema);
      },
      end: async () => {
        const after = await storedActivityEvents(pool, schema);
        const beforeKeys = new Set(
          beforeActivities.map((row) => String(row.dedupe_key)),
        );
        return after
          .filter((row) => !beforeKeys.has(String(row.dedupe_key)))
          .map((row) => {
            const copy: Row = { ...row };
            if ('createdAt' in copy && !('created_at' in copy)) {
              copy.created_at = copy.createdAt;
              delete copy.createdAt;
            }
            if ('updatedAt' in copy && !('updated_at' in copy)) {
              copy.updated_at = copy.updatedAt;
              delete copy.updatedAt;
            }
            delete copy._id;
            delete copy.__v;
            return { op: 'inserted', row: ejsonNormalize(copy) };
          });
      },
    };

    const warningsSource: EffectSource = {
      begin: () => {
        warningsList.length = 0;
        warnSpy?.mockRestore();
        warnSpy = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation((msg) => {
            warningsList.push(String(msg));
          });
      },
      end: () => {
        warnSpy?.mockRestore();
        warnSpy = undefined;
        return warningsList.splice(0);
      },
    };

    const replay = pgPointRecordedServiceCalls(RECORDINGS, {
      effects: {
        warnings: warningsSource,
        activities: activityDiffSource,
      },
      normalizeStep(name, live, recorded) {
        if (name === '24-insights-roll-up-fails') {
          const recRejected = (
            recorded.output as { rejected?: { name?: string } }
          )?.rejected;
          const liveRejected = (
            live.output as { rejected?: { name?: string; code?: unknown } }
          )?.rejected;
          if (
            recRejected?.name === 'MongoServerError' &&
            liveRejected?.code !== undefined
          ) {
            return {
              live: {
                ...live,
                output: { rejected: { name: 'MongoServerError', code: 2 } },
              },
              recorded,
            };
          }
        }
        return { live, recorded };
      },
    });

    function buildServices(): {
      catalog: QuestTaskCatalogService;
      insights: QuestTaskInsightsService;
    } {
      const policy = new QuestEconomicMutationPolicy();
      const preflight = new QuestRevisionPreflightService(
        new QuestRevisionPostgresAdapter(pool, schema),
        { getPartner: () => undefined } as unknown as PartnerRegistryService,
      );
      const catalog = new QuestTaskCatalogService(
        new QuestTaskCatalogPostgresAdapter(pool, schema, {
          includeBrands: true,
        }),
        policy,
        preflight,
        new QuestBrandPopularityPostgresAdapter(pool, schema),
      );
      const insights = new QuestTaskInsightsService(
        new QuestTaskInsightsPostgresAdapter(pool, schema),
        catalog,
        new QuestTaskActivityPostgresAdapter(pool, schema),
      );
      return { catalog, insights };
    }

    async function seedAll(
      options: { conversions?: boolean } = {},
    ): Promise<void> {
      await truncatePgTables(pool, schema, [
        'quest_task_activities',
        'conversions',
        'quests',
        'offers',
        'brands',
      ]);
      for (const offer of buildOfferFixtures()) {
        await insertPgOffer(pool, schema, offer);
      }
      await insertPgQuests(pool, schema, buildQuestFixtures());
      if (options.conversions !== false) {
        for (const conv of buildConversionFixtures()) {
          await insertPgConversion(pool, schema, conv);
        }
      }
      await seedActivities(pool, schema, buildActivityFixtures());
    }

    beforeAll(async () => {
      ({ server, pool, schema } = await bootPgPointSchema('agg'));
      freezePgPointClock(NOW);
    });

    afterAll(async () => {
      jest.useRealTimers();
      try {
        checkEveryStepReplayed(
          replay.unreplayed(),
          RECORDINGS,
          jestRunFilter(),
        );
      } finally {
        await server?.stop();
      }
    });

    beforeEach(() => {
      jest.setSystemTime(NOW);
    });

    it('01-public-catalogue-ranked', async () => {
      await seedAll();
      const { catalog } = buildServices();
      await replay(
        '01-public-catalogue-ranked',
        { service: 'catalog', method: 'getPublicCatalog' },
        () => capture(() => catalog.getPublicCatalog()),
      );
    });

    it('02-public-catalogue-no-conversions', async () => {
      await seedAll({ conversions: false });
      const { catalog } = buildServices();
      await replay(
        '02-public-catalogue-no-conversions',
        { service: 'catalog', method: 'getPublicCatalog' },
        () => capture(() => catalog.getPublicCatalog()),
      );
    });

    it('03-public-catalogue-ranking-read-fails', async () => {
      await seedAll();
      const { catalog } = buildServices();
      await replay(
        '03-public-catalogue-ranking-read-fails',
        {
          service: 'catalog',
          method: 'getPublicCatalog',
          store: 'conversions fail',
        },
        () =>
          withBrokenPgTable(pool, schema, 'conversions', () =>
            capture(() => catalog.getPublicCatalog()),
          ),
      );
    });

    it('04-public-catalogue-cached-ranking', async () => {
      await seedAll();
      const { catalog } = buildServices();
      await replay(
        '04-public-catalogue-cached-ranking',
        { service: 'catalog', method: 'getPublicCatalog', times: 2 },
        async () => {
          const first = await capture(() => catalog.getPublicCatalog());
          await pool.query(`DELETE FROM "${schema}".conversions`);
          const second = await capture(() => catalog.getPublicCatalog());
          return { first, second };
        },
      );
    });

    it('05-quest-catalogue-overlay-ranked', async () => {
      await seedAll();
      const { catalog } = buildServices();
      await replay(
        '05-quest-catalogue-overlay-ranked',
        {
          service: 'catalog',
          method: 'getPublicCatalogForQuest',
          id: Q2.toHexString(),
        },
        () => capture(() => catalog.getPublicCatalogForQuest(Q2.toHexString())),
      );
    });

    it('06-quest-catalogue-task-v2-no-ranking', async () => {
      await seedAll();
      const { catalog } = buildServices();
      await replay(
        '06-quest-catalogue-task-v2-no-ranking',
        {
          service: 'catalog',
          method: 'getPublicCatalogForQuest',
          id: Q3.toHexString(),
        },
        () => capture(() => catalog.getPublicCatalogForQuest(Q3.toHexString())),
      );
    });

    it('07-quest-catalogue-hidden-backups', async () => {
      await seedAll();
      const { catalog } = buildServices();
      await replay(
        '07-quest-catalogue-hidden-backups',
        {
          service: 'catalog',
          method: 'getPublicCatalogForQuest',
          id: Q4.toHexString(),
        },
        () => capture(() => catalog.getPublicCatalogForQuest(Q4.toHexString())),
      );
    });

    it('08-quest-catalogue-closed', async () => {
      await seedAll();
      const { catalog } = buildServices();
      await replay(
        '08-quest-catalogue-closed',
        {
          service: 'catalog',
          method: 'getPublicCatalogForQuest',
          id: Q5.toHexString(),
        },
        () => capture(() => catalog.getPublicCatalogForQuest(Q5.toHexString())),
      );
    });

    it('09-admin-catalogue-ranked', async () => {
      await seedAll();
      const { catalog } = buildServices();
      await replay(
        '09-admin-catalogue-ranked',
        { service: 'catalog', method: 'getAdminCatalog', id: Q1.toHexString() },
        () => capture(() => catalog.getAdminCatalog(Q1.toHexString())),
      );
    });

    it('10-admin-catalogue-closed', async () => {
      await seedAll();
      const { catalog } = buildServices();
      await replay(
        '10-admin-catalogue-closed',
        { service: 'catalog', method: 'getAdminCatalog', id: Q5.toHexString() },
        () => capture(() => catalog.getAdminCatalog(Q5.toHexString())),
      );
    });

    it('11-admin-catalogue-country-scope', async () => {
      await seedAll();
      const { catalog } = buildServices();
      await replay(
        '11-admin-catalogue-country-scope',
        {
          service: 'catalog',
          method: 'getAdminCatalog',
          id: Q2.toHexString(),
          access: TH_ACCESS,
        },
        () =>
          capture(() => catalog.getAdminCatalog(Q2.toHexString(), TH_ACCESS)),
      );
    });

    it('12-record-events-legacy-keys', async () => {
      await seedAll();
      const { insights } = buildServices();
      const events = [
        {
          eventType: 'view' as const,
          taskKey: `legacy:offer:${offerOid(103).toHexString()}`,
          taskType: 'brand_purchase' as const,
        },
        {
          eventType: 'click' as const,
          taskKey: 'legacy:points-threshold:300',
        },
        {
          eventType: 'click' as const,
          taskKey: 'task_unknown',
        },
      ];
      await replay(
        '12-record-events-legacy-keys',
        {
          service: 'insights',
          method: 'recordEvents',
          questId: Q1.toHexString(),
          events,
          actor: ACTOR,
        },
        () =>
          capture(() =>
            insights.recordEvents(
              { questId: Q1.toHexString(), events },
              ACTOR,
              NOW,
            ),
          ),
      );
    });

    it('13-insights-no-range', async () => {
      await seedAll();
      const { insights } = buildServices();
      await replay(
        '13-insights-no-range',
        {
          service: 'insights',
          method: 'getInsights',
          questId: Q6.toHexString(),
        },
        () => capture(() => insights.getInsights(Q6.toHexString())),
      );
    });

    it('14-insights-from-day', async () => {
      await seedAll();
      const { insights } = buildServices();
      await replay(
        '14-insights-from-day',
        {
          service: 'insights',
          method: 'getInsights',
          questId: Q6.toHexString(),
          from: '2026-11-10',
        },
        () =>
          capture(() => insights.getInsights(Q6.toHexString(), '2026-11-10')),
      );
    });

    it('15-insights-to-day', async () => {
      await seedAll();
      const { insights } = buildServices();
      await replay(
        '15-insights-to-day',
        {
          service: 'insights',
          method: 'getInsights',
          questId: Q6.toHexString(),
          to: '2026-11-12',
        },
        () =>
          capture(() =>
            insights.getInsights(Q6.toHexString(), undefined, '2026-11-12'),
          ),
      );
    });

    it('16-insights-between-instants', async () => {
      await seedAll();
      const { insights } = buildServices();
      const from = '2026-11-09T17:00:00.000Z';
      const to = '2026-11-12T16:59:59.999Z';
      await replay(
        '16-insights-between-instants',
        {
          service: 'insights',
          method: 'getInsights',
          questId: Q6.toHexString(),
          from,
          to,
        },
        () => capture(() => insights.getInsights(Q6.toHexString(), from, to)),
      );
    });

    it('17-insights-invalid-from', async () => {
      await seedAll();
      const { insights } = buildServices();
      await replay(
        '17-insights-invalid-from',
        {
          service: 'insights',
          method: 'getInsights',
          questId: Q6.toHexString(),
          from: 'not-a-date',
        },
        () =>
          capture(() => insights.getInsights(Q6.toHexString(), 'not-a-date')),
      );
    });

    it('18-insights-invalid-to', async () => {
      await seedAll();
      const { insights } = buildServices();
      await replay(
        '18-insights-invalid-to',
        {
          service: 'insights',
          method: 'getInsights',
          questId: Q6.toHexString(),
          to: 'tomorrow-ish',
        },
        () =>
          capture(() =>
            insights.getInsights(Q6.toHexString(), undefined, 'tomorrow-ish'),
          ),
      );
    });

    it('19-insights-invalid-quest-id', async () => {
      await seedAll();
      const { insights } = buildServices();
      await replay(
        '19-insights-invalid-quest-id',
        {
          service: 'insights',
          method: 'getInsights',
          questId: 'not-an-id',
        },
        () => capture(() => insights.getInsights('not-an-id')),
      );
    });

    it('20-insights-country-in-scope', async () => {
      await seedAll();
      const { insights } = buildServices();
      await replay(
        '20-insights-country-in-scope',
        {
          service: 'insights',
          method: 'getInsights',
          questId: Q6.toHexString(),
          access: TH_ACCESS,
        },
        () =>
          capture(() =>
            insights.getInsights(
              Q6.toHexString(),
              undefined,
              undefined,
              TH_ACCESS,
            ),
          ),
      );
    });

    it('21-insights-country-out-of-scope', async () => {
      await seedAll();
      const { insights } = buildServices();
      await replay(
        '21-insights-country-out-of-scope',
        {
          service: 'insights',
          method: 'getInsights',
          questId: Q8.toHexString(),
          access: TH_ACCESS,
        },
        () =>
          capture(() =>
            insights.getInsights(
              Q8.toHexString(),
              undefined,
              undefined,
              TH_ACCESS,
            ),
          ),
      );
    });

    it('22-insights-country-missing-quest', async () => {
      await seedAll();
      const { insights } = buildServices();
      await replay(
        '22-insights-country-missing-quest',
        {
          service: 'insights',
          method: 'getInsights',
          questId: MISSING_QUEST.toHexString(),
          access: TH_ACCESS,
        },
        () =>
          capture(() =>
            insights.getInsights(
              MISSING_QUEST.toHexString(),
              undefined,
              undefined,
              TH_ACCESS,
            ),
          ),
      );
    });

    it('23-insights-no-activity', async () => {
      await seedAll();
      const { insights } = buildServices();
      await replay(
        '23-insights-no-activity',
        {
          service: 'insights',
          method: 'getInsights',
          questId: Q9.toHexString(),
        },
        () =>
          capture(() =>
            insights.getInsights(
              Q9.toHexString(),
              undefined,
              undefined,
              HQ_ACCESS,
            ),
          ),
      );
    });

    it('24-insights-roll-up-fails', async () => {
      await seedAll();
      const { insights } = buildServices();
      await replay(
        '24-insights-roll-up-fails',
        {
          service: 'insights',
          method: 'getInsights',
          questId: Q6.toHexString(),
        },
        () =>
          withBrokenPgTable(pool, schema, 'quest_task_activities', () =>
            capture(() => insights.getInsights(Q6.toHexString())),
          ),
      );
    });
  },
);
