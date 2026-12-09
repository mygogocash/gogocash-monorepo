import { createHash } from 'node:crypto';
import path from 'node:path';

import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import type { AdminGeoAccess } from 'src/admin/scope/admin-geo-scope';
import type { PartnerRegistryService } from 'src/partner/partner-registry.service';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import type { EffectSource } from 'src/test-support/recorded-response';
import type { TestPostgres } from 'src/test-support/local-postgres';

import type { PointService } from './point.service';
import { QuestAutoCloseCron } from './quest-auto-close.cron';
import { QuestAutoClosePostgresAdapter } from './quest-auto-close.postgres.adapter';
import { QuestBrandPopularityPostgresAdapter } from './quest-brand-popularity.postgres.adapter';
import { QuestEconomicMutationPolicy } from './quest-economic-mutation-policy.service';
import { QuestRevisionPreflightService } from './quest-revision-preflight.service';
import { QuestRevisionPostgresAdapter } from './quest-revision.postgres.adapter';
import { QuestRevisionService } from './quest-revision.service';
import { QuestTaskActivityPostgresAdapter } from './quest-task-activity.postgres.adapter';
import { QuestTaskCatalogPostgresAdapter } from './quest-task-catalog.postgres.adapter';
import { QuestTaskCatalogService } from './quest-task-catalog.service';
import { QuestTaskInsightsPostgresAdapter } from './quest-task-insights.postgres.adapter';
import { QuestTaskInsightsService } from './quest-task-insights.service';
import {
  bootPgPointSchema,
  describePgPointRecorded,
  freezePgPointClock,
  insertPgBrand,
  insertPgConversion,
  insertPgOffer,
  insertPgQuests,
  pgPointRecordedServiceCalls,
  readPgQuests,
  storedActivityEvents,
  truncatePgTables,
  withBrokenPgTable,
} from './testing/postgres-point-recording-kit';

type Row = Record<string, unknown>;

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

const oid = (n: number) =>
  new Types.ObjectId(`6403a130000000000000${String(n).padStart(4, '0')}`);
const SOURCE = oid(1);
const DRAFT = oid(2);
const ACTOR = oid(3).toHexString();
const REQUEST = 'recorded-revision';
const SECOND_REQUEST = 'recorded-second-revision';
const PUBLISH_KEY = 'recorded-publication';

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

type Switches = Partial<typeof FLAGS>;

async function outcome(
  fn: () => Promise<unknown>,
  expectedStatus?: number,
  expectedCode?: string,
): Promise<unknown> {
  try {
    const value = await fn();
    if (expectedStatus && expectedStatus >= 400) {
      throw new Error(`Expected status ${expectedStatus}, resolved instead`);
    }
    return { resolved: value };
  } catch (error) {
    if (error && typeof error === 'object' && 'getStatus' in error) {
      const http = error as {
        constructor: { name: string };
        getStatus(): number;
        getResponse(): unknown;
      };
      const status = http.getStatus();
      const response = http.getResponse();
      if (expectedStatus !== undefined) expect(status).toBe(expectedStatus);
      if (expectedCode !== undefined) {
        expect(response).toMatchObject({ code: expectedCode });
      }
      return {
        rejected: {
          name: http.constructor.name,
          status,
          response,
        },
      };
    }
    throw error;
  }
}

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

describePgPointRecorded(
  'quest-settings-p13 PG19 recorded parity (#6424)',
  () => {
    jest.setTimeout(120_000);

    let server: TestPostgres;
    let pool: Pool;
    let schema: string;

    let revisionAdapter: QuestRevisionPostgresAdapter;
    let insightsAdapter: QuestTaskInsightsPostgresAdapter;
    let revisions: QuestRevisionService;
    let catalog: QuestTaskCatalogService;
    let insights: QuestTaskInsightsService;
    let cron: QuestAutoCloseCron;

    let closeQuest: jest.Mock;
    const partnerRegistryCalls: unknown[][] = [];
    const logs: Array<{ level: string; args: unknown[] }> = [];
    let duplicateIndexes: Array<{ code: number; keyPattern: Row }> = [];
    let beforeActivities: Row[] = [];
    let brokenQuests = false;
    const taskNames = new Map<string, string>();
    const initialFlags = new Map<string, string | undefined>();

    function nameGeneratedValues(value: unknown): unknown {
      if (value instanceof Types.ObjectId) {
        const hex = value.toHexString();
        const named = generatedRevisionIds.get(hex);
        return named ? { $oid: named } : hex;
      }
      if (typeof value === 'string') {
        const namedRev = generatedRevisionIds.get(value);
        if (namedRev) return namedRev;
        if (
          value.startsWith('task_') &&
          !value.startsWith('task_recorded_') &&
          value.length > 15
        ) {
          let label = taskNames.get(value);
          if (!label) {
            label = `<new task ${taskNames.size + 1}>`;
            taskNames.set(value, label);
          }
          return label;
        }
        return value;
      }
      if (value instanceof Date) return value.toISOString();
      if (Array.isArray(value)) return value.map(nameGeneratedValues);
      if (value && typeof value === 'object') {
        const out: Row = {};
        for (const [key, inner] of Object.entries(value as Row)) {
          if (inner !== undefined) out[key] = nameGeneratedValues(inner);
        }
        return out;
      }
      return value;
    }

    function wireServices() {
      const policy = new QuestEconomicMutationPolicy();
      revisionAdapter = new QuestRevisionPostgresAdapter(pool, schema);
      const partnerRegistry = {
        getByKey: (key: string) => {
          partnerRegistryCalls.push([key]);
          if (key === 'recorded-partner') {
            return {
              partner_key: 'recorded-partner',
              actions: [
                {
                  action_key: 'recorded-action',
                  settlement_hold_hours: 72,
                },
              ],
            };
          }
          return undefined;
        },
      } as unknown as PartnerRegistryService;
      const preflight = new QuestRevisionPreflightService(
        revisionAdapter,
        partnerRegistry,
      );
      catalog = new QuestTaskCatalogService(
        new QuestTaskCatalogPostgresAdapter(pool, schema, {
          includeBrands: true,
        }),
        policy,
        preflight,
        new QuestBrandPopularityPostgresAdapter(pool, schema),
      );
      revisions = new QuestRevisionService(revisionAdapter, catalog, preflight);
      insightsAdapter = new QuestTaskInsightsPostgresAdapter(pool, schema);
      insights = new QuestTaskInsightsService(
        insightsAdapter,
        catalog,
        new QuestTaskActivityPostgresAdapter(pool, schema),
      );
      closeQuest = jest.fn(async () => undefined);
      const autoCloseAdapter = new QuestAutoClosePostgresAdapter(pool, schema);
      cron = new QuestAutoCloseCron(autoCloseAdapter, {
        closeQuest,
      } as unknown as PointService);
    }

    function closeQuestCallsById() {
      return [...closeQuest.mock.calls].sort((a, b) =>
        String((a[0] as Row).quest_id).localeCompare(
          String((b[0] as Row).quest_id),
        ),
      );
    }

    const logEffect: EffectSource = {
      begin: () => {
        logs.length = 0;
        for (const level of ['error', 'warn', 'log'] as const) {
          jest.spyOn(Logger.prototype, level).mockImplementation((...args) => {
            logs.push({ level, args });
          });
        }
      },
      end: () => logs.splice(0),
    };

    const activityEffect: EffectSource = {
      begin: async () => {
        beforeActivities = await storedActivityEvents(pool, schema);
      },
      end: async () => {
        const after = await storedActivityEvents(pool, schema);
        const beforeIds = new Set(
          beforeActivities.map((row) => String(row._id)),
        );
        return after
          .filter((row) => !beforeIds.has(String(row._id)))
          .map((row) => {
            const copy: Row = { ...row };
            if ('createdAt' in copy) {
              copy.created_at = copy.createdAt;
              delete copy.createdAt;
            }
            if ('updatedAt' in copy) {
              copy.updated_at = copy.updatedAt;
              delete copy.updatedAt;
            }
            copy._id = '<new activity>';
            return { op: 'inserted', row: ejsonNormalize(copy) };
          });
      },
    };

    const replay = pgPointRecordedServiceCalls(DIR, {
      effects: {
        activity: activityEffect,
        partnerRegistry: {
          begin: () => {
            partnerRegistryCalls.length = 0;
          },
          end: () => partnerRegistryCalls.splice(0),
        },
        closeQuest: {
          begin: () => undefined,
          end: () => closeQuestCallsById(),
        },
        duplicates: {
          begin: () => undefined,
          end: () => duplicateIndexes.splice(0),
        },
        logs: logEffect,
      },
      normalizeStep(name, live, recorded) {
        if (name === '66-auto-close-store-read-fails') {
          const recLogs =
            (recorded.effects?.logs as Array<{
              level: string;
              args: string[];
            }>) ?? [];
          const liveLogs =
            (live.effects.logs as Array<{ level: string; args: string[] }>) ??
            [];
          if (
            liveLogs.length === 1 &&
            liveLogs[0].level === 'error' &&
            String(liveLogs[0].args[0]).startsWith(
              'Quest auto-close sweep failed:',
            ) &&
            recLogs.length === 1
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
        // PG's quests schema stores audience_tier_ids, reward_caps, and
        // reward_distribution_scheduled_at as flattened nullable columns, so
        // rowToQuest omits empty tier_ids, all-null reward_caps, and null
        // reward_distribution_scheduled_at that Mongoose's Schema defaults keep.
        const hydrateCreateQuest = (node: unknown): unknown => {
          if (Array.isArray(node)) return node.map(hydrateCreateQuest);
          if (!node || typeof node !== 'object') return node;
          const record = node as Row;
          if (
            'publication_status' in record &&
            record.publication_status === 'draft' &&
            'revision_of' in record
          ) {
            const audience = (record.audience as Row | undefined) ?? {
              kind: 'all',
            };
            return {
              ...record,
              audience: { tier_ids: [], ...audience },
              reward_caps: record.reward_caps ?? {
                max_awards_per_user: null,
                max_referrals_per_user: null,
              },
              reward_distribution_scheduled_at:
                record.reward_distribution_scheduled_at ?? null,
            };
          }
          const copy: Row = {};
          for (const [k, v] of Object.entries(record)) {
            copy[k] = hydrateCreateQuest(v);
          }
          return copy;
        };
        if (
          name.startsWith('09-') ||
          name.startsWith('12-') ||
          name.startsWith('13-') ||
          name.startsWith('14-') ||
          name.startsWith('15-') ||
          name.startsWith('16-') ||
          name.startsWith('18-') ||
          name.startsWith('68-') ||
          name.startsWith('69-')
        ) {
          return {
            live: {
              ...live,
              output: hydrateCreateQuest(live.output),
            },
            recorded,
          };
        }
        return { live, recorded };
      },
    });

    async function seed(data: Seed): Promise<void> {
      await truncatePgTables(pool, schema, [
        'quest_task_activities',
        'conversions',
        'quests',
        'offers',
        'brands',
      ]);
      for (const brand of data.brands ?? []) {
        await insertPgBrand(pool, schema, brand);
      }
      for (const offerRow of data.offers ?? []) {
        await insertPgOffer(pool, schema, offerRow);
      }
      if (data.quests?.length) {
        await insertPgQuests(pool, schema, data.quests);
      }
      for (const conv of data.conversions ?? []) {
        await insertPgConversion(pool, schema, conv);
      }
    }

    type StepOpts = {
      seed?: Seed;
      flags?: Switches;
      broken?: boolean;
    };

    function step(
      name: string,
      call: Row,
      run: () => Promise<unknown>,
      options: StepOpts = {},
    ) {
      it(name, async () => {
        const at = new Date(
          RECORDED_AT.getTime() + Number(name.slice(0, 2)) * 60_000,
        );
        freezePgPointClock(at);
        Object.assign(process.env, FLAGS, options.flags);
        taskNames.clear();
        duplicateIndexes = [];
        brokenQuests = options.broken ?? false;
        await seed(options.seed ?? {});
        wireServices();

        const runStep = () =>
          replay(
            name,
            {
              ...call,
              ...(options.flags ? { switches: options.flags } : {}),
            },
            async () => nameGeneratedValues(await run()),
          );

        if (brokenQuests) {
          await withBrokenPgTable(pool, schema, 'quests', runStep);
        } else {
          await runStep();
        }
      });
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

    beforeAll(async () => {
      for (const key of Object.keys(FLAGS)) {
        initialFlags.set(key, process.env[key]);
      }
      ({ server, pool, schema } = await bootPgPointSchema('qsp13'));
    });

    afterAll(async () => {
      jest.useRealTimers();
      for (const [key, value] of initialFlags) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      try {
        checkEveryStepReplayed(replay.unreplayed(), DIR, jestRunFilter());
      } finally {
        await server?.stop();
      }
    });

    afterEach(() => {
      jest.restoreAllMocks();
      jest.useRealTimers();
    });

    step(
      '01-create-workflow-off',
      createCall,
      () => outcome(() => create(), 503, 'QUEST_REVISION_WORKFLOW_DISABLED'),
      { flags: { QUEST_REVISION_WORKFLOW_ENABLED: 'false' } },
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
      { seed: { quests: [source({ publication_status: 'draft' })] } },
    );
    step(
      '06-create-stale-revisions',
      createCall,
      () => outcome(() => create(), 409),
      { seed: { quests: [source({ campaign_revision: 9 })] } },
    );
    step(
      '07-create-past-window',
      { ...createCall, input: { ...CREATE, start_date: ACTIVE.start_date } },
      () => outcome(() => create({ start_date: ACTIVE.start_date }), 400),
      { seed: { quests: [source()] } },
    );

    step(
      '08-create-source-changes-in-flight',
      createCall,
      () => {
        const orig = revisionAdapter.sourceAtRevisions.bind(revisionAdapter);
        jest
          .spyOn(revisionAdapter, 'sourceAtRevisions')
          .mockImplementationOnce(async (...args) => {
            await pool.query(
              `UPDATE "${schema}".quests SET config_revision = 4 WHERE id = $1`,
              [SOURCE.toHexString()],
            );
            return orig(...args);
          });
        return outcome(() => create(), 409);
      },
      {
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
      () => {
        const orig =
          revisionAdapter.publishedQuestOverlapping.bind(revisionAdapter);
        jest
          .spyOn(revisionAdapter, 'publishedQuestOverlapping')
          .mockImplementationOnce(async (...args) => {
            await insertPgQuests(pool, schema, [
              { ...outside(15, {}), _id: ownRevisionId },
            ]);
            try {
              return await orig(...args);
            } finally {
              await pool.query(`DELETE FROM "${schema}".quests WHERE id = $1`, [
                ownRevisionId.toHexString(),
              ]);
            }
          });
        return outcome(() => create());
      },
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
      { seed: { quests: [{ _id: SOURCE, ...ACTIVE }] } },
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
      const origInsert =
        revisionAdapter.insertRevisionDraft.bind(revisionAdapter);
      jest
        .spyOn(revisionAdapter, 'insertRevisionDraft')
        .mockImplementation(async (proposed) => {
          if (attempts < limit) {
            attempts += 1;
            const winner = oid(30 + attempts);
            const lineage = rival !== 'other-key-owner';
            const winnerRow: Row = {
              ...proposed,
              _id: winner,
              revision_request_key: lineage
                ? `rival-revision-${attempts}`
                : REQUEST,
              revision_number: lineage ? proposed.revision_number : 50,
            };
            await insertPgQuests(pool, schema, [winnerRow]);
            const res = await origInsert(proposed);
            if (res.outcome === 'duplicate') {
              const collision =
                rival === 'other-key-owner'
                  ? { revision_request_key: 1 }
                  : { revision_of: 1, revision_number: 1 };
              duplicateIndexes.push({ code: 11000, keyPattern: collision });
              if (rival === 'same-draft') {
                await pool.query(
                  `DELETE FROM "${schema}".quests WHERE id = $1`,
                  [winner.toHexString()],
                );
                const rawTasks = Array.isArray(proposed.tasks)
                  ? proposed.tasks
                  : [];
                await insertPgQuests(pool, schema, [
                  {
                    __v: 0,
                    ...proposed,
                    tasks: rawTasks.map((task) => ({
                      enabled: true,
                      notes: '',
                      sort_order: 0,
                      source_offer_remediation_required: false,
                      wording: '',
                      wording_en: '',
                      wording_th: '',
                      ...(task as Record<string, unknown>),
                    })),
                    createdAt: new Date(),
                  },
                ]);
              }
            }
            return res;
          }
          return origInsert(proposed);
        });

      const result = await outcome(
        () => create(),
        ['lineage', 'same-draft'].includes(rival) ? 200 : 409,
      );
      expect(duplicateIndexes).toHaveLength(limit);
      return result;
    }

    const createSeed: Seed = { quests: [source()], offers: [offer(1)] };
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
      { seed: publishSeed({ publication_status: 'legacy' }) },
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
      { seed: publishSeed({ reward_model: 'legacy_v1' }) },
    );
    step(
      '28-publish-stale-campaign-revision',
      publishCall,
      () => outcome(() => publish(), 409),
      { seed: publishSeed({ campaign_revision: 1 }) },
    );
    step(
      '29-publish-stale-config-revision',
      publishCall,
      () => outcome(() => publish(), 409),
      { seed: publishSeed({ config_revision: 1 }) },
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
      { seed: publishSeed({ start_date: ACTIVE.start_date }) },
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
      { seed: { ...publishSeed(), offers: [offer(1), offer(9)] } },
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
        () => {
          const origPublish =
            revisionAdapter.publishDraft.bind(revisionAdapter);
          jest
            .spyOn(revisionAdapter, 'publishDraft')
            .mockImplementationOnce(async (...args) => {
              const fields = decoy();
              if (fields._id) {
                await pool.query(
                  `UPDATE "${schema}".quests SET id = $1 WHERE id = $2`,
                  [
                    (fields._id as Types.ObjectId).toHexString(),
                    DRAFT.toHexString(),
                  ],
                );
              } else {
                const [col, val] = Object.entries(fields)[0];
                const sqlVal = val instanceof Date ? val.toISOString() : val;
                await pool.query(
                  `UPDATE "${schema}".quests SET "${col}" = $1 WHERE id = $2`,
                  [sqlVal, DRAFT.toHexString()],
                );
              }
              return origPublish(...args);
            });
          return outcome(
            () => publish(),
            409,
            'QUEST_CONFIG_REVISION_CONFLICT',
          );
        },
        { seed: publishSeed() },
      );
    }

    step(
      '52-publish-key-won-by-another-quest',
      { ...publishCall, rival: 'publish-key' },
      async () => {
        const origPublish = revisionAdapter.publishDraft.bind(revisionAdapter);
        jest
          .spyOn(revisionAdapter, 'publishDraft')
          .mockImplementationOnce(async (...args) => {
            await pool.query(
              `UPDATE "${schema}".quests SET publish_request_key = $1 WHERE id = $2`,
              [PUBLISH_KEY, oid(52).toHexString()],
            );
            const res = await origPublish(...args);
            if (res === 'duplicate') {
              duplicateIndexes.push({
                code: 11000,
                keyPattern: { publish_request_key: 1 },
              });
            }
            return res;
          });
        const result = await outcome(() => publish(), 409);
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
    const eventSeed: Seed = { quests: [source({ tasks: [spendTask] })] };
    step(
      '55-events-without-actor',
      { ...insightCall, actor: null },
      async () => {
        const answer = await insights.recordEvents(eventInput, null);
        expect(answer).toEqual({ recorded: 0, skipped: 1 });
        return answer;
      },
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
        const stored = await storedActivityEvents(pool, schema);
        expect(stored[0]).toMatchObject({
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
        const origRecord = insightsAdapter.recordEvent.bind(insightsAdapter);
        let arrived = 0;
        let releaseLine!: () => void;
        let releaseSecond!: () => void;
        const line = new Promise<void>((r) => {
          releaseLine = r;
        });
        const firstDone = new Promise<void>((r) => {
          releaseSecond = r;
        });
        jest
          .spyOn(insightsAdapter, 'recordEvent')
          .mockImplementation(async (...args) => {
            if (arrived < 2) {
              const pos = ++arrived;
              if (pos === 2) releaseLine();
              await line;
              if (pos !== 1) {
                await firstDone;
                return origRecord(...args);
              }
              try {
                return await origRecord(...args);
              } finally {
                releaseSecond();
              }
            }
            return origRecord(...args);
          });

        const answers = await Promise.all([
          insights.recordEvents(eventInput, eventActor),
          insights.recordEvents(eventInput, eventActor),
        ]);
        expect(answers).toEqual(Array(2).fill({ recorded: 1, skipped: 0 }));
        const saved = await storedActivityEvents(pool, schema);
        expect(saved.length).toBe(1);
        expect(saved[0].occurrences).toBe(2);
        return answers;
      },
      { seed: eventSeed },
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
    const dueSeed: Seed = { quests: [dueQuest] };
    step(
      '61-auto-close-cron-disabled',
      autoCall,
      () => outcome(() => cron.run()),
      { seed: dueSeed, flags: { CRON_ENABLED: 'false' } },
    );
    step(
      '62-auto-close-feature-disabled',
      autoCall,
      () => outcome(() => cron.run()),
      { seed: dueSeed, flags: { QUEST_AUTO_CLOSE_ENABLED: 'false' } },
    );
    step(
      '63-auto-close-scheduler-lock-not-held',
      autoCall,
      () => outcome(() => cron.run()),
      { seed: dueSeed, flags: { SCHEDULER_LOCK_ENABLED: '1' } },
    );

    const closeSeed: Seed = {
      quests: [
        { _id: oid(60), status: 'close', ...ended },
        { _id: oid(61), status: 'open', ...ACTIVE },
        {
          _id: oid(62),
          status: 'open',
          start_date: ACTIVE.start_date,
          end_date: null,
        },
        { _id: oid(63), status: 'open', start_date: ACTIVE.start_date },
        {
          _id: oid(64),
          status: 'open',
          ...ended,
          name: 'Field outside candidate projection',
        },
        dueQuest,
        { _id: oid(66), status: 'open', ...ended, start_date: START },
      ],
    };
    step(
      '64-auto-close-continues-after-refused-close',
      { ...autoCall, method: 'sweep', refused: oid(64) },
      async () => {
        closeQuest.mockImplementation(async ({ quest_id }) => {
          if (quest_id === oid(64).toHexString()) {
            throw new Error('Synthetic stale revision');
          }
        });
        const answer = await cron.sweep(new Date());
        expect(answer).toEqual({ closed: 1, refused: 1 });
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

    step(
      '67-publish-concurrent-same-key',
      { ...publishCall, concurrent: true },
      async () => {
        const origPublish = revisionAdapter.publishDraft.bind(revisionAdapter);
        let arrived = 0;
        let releaseLine!: () => void;
        let releaseSecond!: () => void;
        const line = new Promise<void>((r) => {
          releaseLine = r;
        });
        const firstDone = new Promise<void>((r) => {
          releaseSecond = r;
        });
        jest
          .spyOn(revisionAdapter, 'publishDraft')
          .mockImplementation(async (...args) => {
            if (arrived < 2) {
              const pos = ++arrived;
              if (pos === 2) releaseLine();
              await line;
              if (pos !== 1) {
                await firstDone;
                return origPublish(...args);
              }
              try {
                return await origPublish(...args);
              } finally {
                releaseSecond();
              }
            }
            return origPublish(...args);
          });

        const answers = await Promise.all([
          outcome(() => publish()),
          outcome(() => publish()),
        ]);
        expect(answers[0]).toEqual(answers[1]);
        const stored = (await readPgQuests(pool, schema)).find(
          (q) => String(q._id) === DRAFT.toHexString(),
        );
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
      { seed: publishSeed() },
    );

    step(
      '68-create-concurrent-same-key',
      { ...createCall, concurrent: true },
      async () => {
        const origInsert =
          revisionAdapter.insertRevisionDraft.bind(revisionAdapter);
        let arrived = 0;
        let releaseLine!: () => void;
        let releaseSecond!: () => void;
        const line = new Promise<void>((r) => {
          releaseLine = r;
        });
        const firstDone = new Promise<void>((r) => {
          releaseSecond = r;
        });
        jest
          .spyOn(revisionAdapter, 'insertRevisionDraft')
          .mockImplementation(async (...args) => {
            if (arrived < 2) {
              const pos = ++arrived;
              if (pos === 2) releaseLine();
              await line;
              if (pos !== 1) {
                await firstDone;
                return origInsert(...args);
              }
              try {
                return await origInsert(...args);
              } finally {
                releaseSecond();
              }
            }
            return origInsert(...args);
          });

        const answers = await Promise.all([
          outcome(() => create()),
          outcome(() => create()),
        ]);
        expect(answers[0]).toEqual(answers[1]);
        const drafts = (await readPgQuests(pool, schema)).filter(
          (q) => String(q.revision_of) === SOURCE.toHexString(),
        );
        expect(drafts.length).toBe(1);
        return answers;
      },
      { seed: createSeed },
    );

    step(
      '69-create-two-keys-compete-for-one-lineage',
      { ...createCall, concurrentKey: SECOND_REQUEST },
      async () => {
        const origInsert =
          revisionAdapter.insertRevisionDraft.bind(revisionAdapter);
        let arrived = 0;
        let releaseLine!: () => void;
        let releaseSecond!: () => void;
        const line = new Promise<void>((r) => {
          releaseLine = r;
        });
        const firstDone = new Promise<void>((r) => {
          releaseSecond = r;
        });
        jest
          .spyOn(revisionAdapter, 'insertRevisionDraft')
          .mockImplementation(async (proposed) => {
            if (arrived < 2) {
              arrived += 1;
              if (arrived === 2) releaseLine();
              await line;
              const isPreferred = proposed.revision_request_key === REQUEST;
              if (!isPreferred) {
                await firstDone;
                const res = await origInsert(proposed);
                if (res.outcome === 'duplicate') {
                  duplicateIndexes.push({
                    code: 11000,
                    keyPattern: { revision_of: 1, revision_number: 1 },
                  });
                }
                return res;
              }
              try {
                return await origInsert(proposed);
              } finally {
                releaseSecond();
              }
            }
            return origInsert(proposed);
          });

        const answers = await Promise.all([
          outcome(() => create()),
          outcome(() => create({ request_key: SECOND_REQUEST })),
        ]);
        const drafts = (await readPgQuests(pool, schema))
          .filter((q) => String(q.revision_of) === SOURCE.toHexString())
          .sort(
            (a, b) => Number(a.revision_number) - Number(b.revision_number),
          );
        expect(
          drafts.map((d) => [d.revision_request_key, d.revision_number]),
        ).toEqual([
          [REQUEST, 1],
          [SECOND_REQUEST, 2],
        ]);
        expect(duplicateIndexes).toEqual([
          { code: 11000, keyPattern: { revision_of: 1, revision_number: 1 } },
        ]);
        return answers;
      },
      { seed: createSeed },
    );

    step(
      '70-publish-preflight-source-is-draft',
      publishCall,
      () => outcome(() => publish(), 409, 'QUEST_CONFIG_REVISION_CONFLICT'),
      { seed: publishSeed({}, source({ publication_status: 'draft' })) },
    );
    step(
      '71-publish-preflight-source-config-stale',
      publishCall,
      () => outcome(() => publish(), 409, 'QUEST_CONFIG_REVISION_CONFLICT'),
      { seed: publishSeed({}, source({ config_revision: 4 })) },
    );
    for (const [name, revPair] of [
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
          { _id: SOURCE, ...ACTIVE, ...revPair },
        ),
      });
    }
  },
);
