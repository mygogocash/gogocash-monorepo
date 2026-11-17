import { createHash, createHmac } from 'node:crypto';
import path from 'node:path';

import { HttpException, Logger } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { __resetAnalyticsActorSecretCacheForTests } from 'src/analytics/actor-key';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';
import type { EffectSource } from 'src/test-support/recorded-response';

jest.mock('node:crypto', () => {
  const actual = jest.requireActual('node:crypto');
  return {
    ...actual,
    randomBytes(size: number, callback?: unknown) {
      if (size === 12 && typeof callback !== 'function') {
        return Buffer.alloc(12, 0x61);
      }
      return actual.randomBytes(size, callback);
    },
  };
});

import {
  ATTRIBUTION_EVENT_COLLECTION,
  AttributionEvent,
  AttributionEventSchema,
} from './schemas/attribution-event.schema';
import {
  SPONSOR_CAMPAIGN_COLLECTION,
  SponsorCampaign,
  SponsorCampaignSchema,
} from './schemas/sponsor-campaign.schema';
import {
  SPONSOR_LINK_COLLECTION,
  SponsorLink,
  SponsorLinkSchema,
} from './schemas/sponsor-link.schema';
import {
  SPONSORED_MISSION_COLLECTION,
  SponsoredMission,
  SponsoredMissionSchema,
} from './schemas/sponsored-mission.schema';
import { MongoSponsorAttributionAdapter } from './sponsor-attribution.mongo.adapter';
import { SponsorAttributionService } from './sponsor-attribution.service';
import { SponsorGoController } from './sponsor-go.controller';
import { MongoSponsorGoAdapter } from './sponsor-go.mongo.adapter';
import { SponsorGoService } from './sponsor-go.service';
import { SponsorPartnerEventsController } from './sponsor-partner-events.controller';
import { MongoSponsorPartnerEventsAdapter } from './sponsor-partner-events.mongo.adapter';
import { SponsorPartnerEventsService } from './sponsor-partner-events.service';
import {
  SPONSOR_MVP_S_ENABLED_ENV,
  SPONSOR_PARTNER_BEARER_TOKEN_ENV,
  SPONSOR_PARTNER_BEARER_TOKEN_SANDBOX_ENV,
  SPONSOR_PARTNER_EVENTS_API_ENV,
  SPONSOR_PARTNER_HMAC_SECRET_ENV,
  SPONSOR_PARTNER_HMAC_SECRET_SANDBOX_ENV,
} from './sponsor-flags';

/**
 * #6397 Part 4. What the go route, the partner-event route and the
 * attribution observer return, throw, log and write today, before those
 * reads and writes move behind a port. GET /sponsor/missions/live stays
 * with sponsor.service.ts for Part 5. 12:00 on 17 Nov 2026 in Bangkok is
 * the frozen clock. randomBytes(12) is the click id; every other size stays
 * the real generator.
 */
const RECORDED_AT = new Date('2026-11-17T05:00:00.000Z');
const CLICK_NEW = new Date('2026-11-16T05:00:00.000Z');
const CLICK_OLD = new Date('2026-10-01T05:00:00.000Z');
const CLICK_OTHER = new Date('2026-11-17T04:00:00.000Z');
const USER = 'user-6397-a';
const OTHER = 'user-6397-b';
const LINK = '6397b1000000000000000001';
const LINK_SHOP = '6397b1000000000000000002';
const MISSION = '6397b1000000000000000003';
const MISSION_PAUSED = '6397b1000000000000000004';
const CAMPAIGN = '6397b1000000000000000005';
const LIVE_TOKEN = 'pk_live_recorded_6397';
const LIVE_SECRET = 'live_hmac_recorded_6397';
const SANDBOX_TOKEN = 'pk_sandbox_recorded_6397';
const SANDBOX_SECRET = 'sandbox_hmac_recorded_6397';
const ACTOR_SECRET = 'recorded-sponsor-actor-6397';

const EVENTS = ATTRIBUTION_EVENT_COLLECTION;
const CAMPAIGNS = SPONSOR_CAMPAIGN_COLLECTION;
const LINKS = SPONSOR_LINK_COLLECTION;
const MISSIONS = SPONSORED_MISSION_COLLECTION;
const EVENTS_DOWN = 'attribution_events_down';
const LINKS_DOWN = 'sponsor_links_down';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
const oid = (hex: string) => new Types.ObjectId(hex);

type CommandEvent = {
  commandName: string;
  command: Record<string, unknown>;
};

describeLocalMongo(
  'sponsor go, partner events and attribution, recorded calls (#6397 Part 4)',
  () => {
    jest.setTimeout(180_000);
    let connection: Connection;
    let databaseName = '';
    let events: Model<AttributionEvent>;
    let campaigns: Model<SponsorCampaign>;
    let links: Model<SponsorLink>;
    let missions: Model<SponsoredMission>;
    let eventsDown: Model<AttributionEvent>;
    let linksDown: Model<SponsorLink>;
    let attribution: SponsorAttributionService;
    let attributionDown: SponsorAttributionService;
    let go: SponsorGoService;
    let goDown: SponsorGoService;
    let partner: SponsorPartnerEventsService;
    let partnerDown: SponsorPartnerEventsService;
    let previousEnv: Record<string, string | undefined> = {};

    const conn = () => connection;
    const mask = (text: string) =>
      databaseName ? text.split(databaseName).join('db') : text;
    const replay = recordedServiceCalls(
      path.join(__dirname, '../test-support/recorded/sponsor-a'),
      {
        effects: {
          events: changedRowsIn(conn, EVENTS, { omitInsertedId: true }),
          logs: logEffect(mask),
          commands: commandEffect(conn, [
            EVENTS,
            CAMPAIGNS,
            LINKS,
            MISSIONS,
            EVENTS_DOWN,
            LINKS_DOWN,
          ]),
        },
      },
    );

    const tracking = {
      mintForUser: async () => ({
        deeplink: 'https://track.example/c?aff_sub1=user_id%3Auser-6397-a',
      }),
    };
    const trackingDown = {
      mintForUser: async () => {
        throw new Error('partner down');
      },
    };

    function openGo(
      linkModel: Model<SponsorLink>,
      mint: typeof tracking,
    ): SponsorGoService {
      return new SponsorGoService(
        new MongoSponsorGoAdapter(linkModel, missions, campaigns, events),
        mint as never,
      );
    }

    function openPartner(eventModel: Model<AttributionEvent>) {
      return new SponsorPartnerEventsService(
        new MongoSponsorPartnerEventsAdapter(eventModel, campaigns),
      );
    }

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
      previousEnv = {
        CUSTOMER_FRONTEND_URL: process.env.CUSTOMER_FRONTEND_URL,
        ANALYTICS_ACTOR_HMAC_SECRET: process.env.ANALYTICS_ACTOR_HMAC_SECRET,
        SPONSOR_KILL_ALL: process.env.SPONSOR_KILL_ALL,
        [SPONSOR_MVP_S_ENABLED_ENV]: process.env[SPONSOR_MVP_S_ENABLED_ENV],
        [SPONSOR_PARTNER_EVENTS_API_ENV]:
          process.env[SPONSOR_PARTNER_EVENTS_API_ENV],
        [SPONSOR_PARTNER_BEARER_TOKEN_ENV]:
          process.env[SPONSOR_PARTNER_BEARER_TOKEN_ENV],
        [SPONSOR_PARTNER_HMAC_SECRET_ENV]:
          process.env[SPONSOR_PARTNER_HMAC_SECRET_ENV],
        [SPONSOR_PARTNER_BEARER_TOKEN_SANDBOX_ENV]:
          process.env[SPONSOR_PARTNER_BEARER_TOKEN_SANDBOX_ENV],
        [SPONSOR_PARTNER_HMAC_SECRET_SANDBOX_ENV]:
          process.env[SPONSOR_PARTNER_HMAC_SECRET_SANDBOX_ENV],
      };
      process.env.CUSTOMER_FRONTEND_URL = 'https://app.example.test';
      process.env.ANALYTICS_ACTOR_HMAC_SECRET = ACTOR_SECRET;
      delete process.env.SPONSOR_KILL_ALL;
      process.env[SPONSOR_MVP_S_ENABLED_ENV] = '1';
      process.env[SPONSOR_PARTNER_EVENTS_API_ENV] = '1';
      process.env[SPONSOR_PARTNER_BEARER_TOKEN_ENV] = LIVE_TOKEN;
      process.env[SPONSOR_PARTNER_HMAC_SECRET_ENV] = LIVE_SECRET;
      process.env[SPONSOR_PARTNER_BEARER_TOKEN_SANDBOX_ENV] = SANDBOX_TOKEN;
      process.env[SPONSOR_PARTNER_HMAC_SECRET_SANDBOX_ENV] = SANDBOX_SECRET;
      __resetAnalyticsActorSecretCacheForTests();

      const database = `recorded_sponsor_a_6397_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      databaseName = connection.db!.databaseName;
      events = connection.model(AttributionEvent.name, AttributionEventSchema);
      campaigns = connection.model(SponsorCampaign.name, SponsorCampaignSchema);
      links = connection.model(SponsorLink.name, SponsorLinkSchema);
      missions = connection.model(
        SponsoredMission.name,
        SponsoredMissionSchema,
      );
      await Promise.all([
        events.createCollection(),
        campaigns.createCollection(),
        links.createCollection(),
        missions.createCollection(),
      ]);
      await Promise.all([
        events.createIndexes(),
        campaigns.createIndexes(),
        links.createIndexes(),
        missions.createIndexes(),
      ]);
      await createFailingView(connection, events.collection.name, EVENTS_DOWN);
      await createFailingView(connection, links.collection.name, LINKS_DOWN);
      eventsDown = connection.model(
        `${AttributionEvent.name}Down`,
        AttributionEventSchema,
        EVENTS_DOWN,
      );
      linksDown = connection.model(
        `${SponsorLink.name}Down`,
        SponsorLinkSchema,
        LINKS_DOWN,
      );
      attribution = new SponsorAttributionService(
        new MongoSponsorAttributionAdapter(events, campaigns),
      );
      attributionDown = new SponsorAttributionService(
        new MongoSponsorAttributionAdapter(eventsDown, campaigns),
      );
      go = openGo(links, tracking);
      goDown = openGo(linksDown, tracking);
      partner = openPartner(events);
      partnerDown = openPartner(eventsDown);
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      jest.restoreAllMocks();
      jest.useRealTimers();
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      __resetAnalyticsActorSecretCacheForTests();
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(
          `No step replayed ${orphans.join(', ')} in sponsor-a. A step was dropped or renamed.`,
        );
      }
    });

    async function reset() {
      await Promise.all([
        events.deleteMany({}),
        campaigns.deleteMany({}),
        links.deleteMany({}),
        missions.deleteMany({}),
      ]);
    }

    async function seedGraph() {
      await campaigns.collection.insertOne({
        _id: oid(CAMPAIGN),
        account_id: oid('6397b1000000000000000099'),
        quest_id: 'quest-a',
        month: '2026-11',
        sku: 'spark',
        slot_fee_satang: 0,
        cpa_type: 'fixed_thb',
        attr_window_days: 7,
        multiplier_cap: 1,
        margin_worksheet_url: 'https://example.test/margin',
        status: 'live',
        slot_exception_unpaid_live: false,
        source: 'involve',
        offer_id: 101,
        merchant_id: 202,
        deeplink: 'https://merchant.example/item',
        createdAt: CLICK_OLD,
        updatedAt: CLICK_OLD,
      });
      await missions.collection.insertOne({
        _id: oid(MISSION),
        campaign_id: oid(CAMPAIGN),
        title_th: 'mission',
        cta_label_th: 'go',
        creative_url: 'https://cdn.example/c.webp',
        destination_url: 'https://saas.example/open',
        multiplier: 1,
        sponsored_badge_required: true,
        placement: 'quest_board',
        status: 'live',
        createdAt: CLICK_OLD,
        updatedAt: CLICK_OLD,
      });
      await missions.collection.insertOne({
        _id: oid(MISSION_PAUSED),
        campaign_id: oid(CAMPAIGN),
        title_th: 'paused',
        cta_label_th: 'go',
        creative_url: 'https://cdn.example/c.webp',
        destination_url: 'https://saas.example/paused',
        multiplier: 1,
        sponsored_badge_required: true,
        placement: 'quest_board',
        status: 'paused',
        createdAt: CLICK_OLD,
        updatedAt: CLICK_OLD,
      });
      await links.collection.insertOne({
        _id: oid(LINK),
        mission_id: oid(MISSION),
        code: 'go-live',
        destination_kind: 'saas_redirect',
        affiliate_network: 'involve',
        subid_map_json: {
          network: 'involve',
          click_id_param: 'aff_sub2',
          protected_params: ['aff_sub1'],
          notes: '',
          extra: { keep: 'yes' },
        },
        is_active: true,
        createdAt: CLICK_OLD,
        updatedAt: CLICK_OLD,
      });
      await links.collection.insertOne({
        _id: oid(LINK_SHOP),
        mission_id: oid(MISSION),
        code: 'go-shop',
        destination_kind: 'affiliate_wrap',
        affiliate_network: 'involve',
        subid_map_json: {
          network: 'involve',
          click_id_param: 'aff_sub2',
          protected_params: ['aff_sub', 'aff_sub1'],
          notes: '',
          extra: { keep: 'yes' },
        },
        is_active: true,
        createdAt: CLICK_OLD,
        updatedAt: CLICK_OLD,
      });
      await seedClick('6397b1000000000000000011', USER, CLICK_NEW, 'clk_new');
      await seedClick('6397b1000000000000000012', USER, CLICK_OLD, 'clk_old');
      await seedClick(
        '6397b1000000000000000013',
        OTHER,
        CLICK_OTHER,
        'clk_other',
      );
    }

    async function seedClick(
      id: string,
      userId: string,
      at: Date,
      clickId: string,
    ) {
      await events.collection.insertOne({
        _id: oid(id),
        type: 'click',
        quest_id: userId === USER ? 'quest-a' : 'quest-other',
        mission_id: oid(MISSION),
        sponsor_campaign_id: oid(CAMPAIGN),
        link_id: oid(LINK),
        click_id: clickId,
        user_id_internal: userId,
        billable: false,
        billable_reason: 'click',
        occurred_at: at,
        received_at: at,
        sandbox: false,
        createdAt: at,
        updatedAt: at,
      });
    }

    function priced(over: Record<string, unknown> = {}) {
      return {
        conversion_id: 'conv-1',
        conversion_status: 'approved',
        user_id: USER,
        offer_id: 101,
        merchant_id: 202,
        datetime_conversion: RECORDED_AT.toISOString(),
        ...over,
      };
    }

    function partnerBody(over: Record<string, unknown> = {}) {
      return {
        event: 'activated',
        occurred_at: RECORDED_AT.toISOString(),
        idempotency_key: 'idem-6397-activated',
        quest_id: 'quest-a',
        mission_id: MISSION,
        sponsor_campaign_id: CAMPAIGN,
        click_id: 'clk_new',
        meta: { plan: 'pro', key_action: 'pay', source: 'web' },
        ...over,
      };
    }

    function sign(body: Buffer, secret = LIVE_SECRET) {
      return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
    }

    async function callPartner(
      payload: Record<string, unknown>,
      options: { token?: string; secret?: string; signature?: string } = {},
    ) {
      const raw = Buffer.from(JSON.stringify(payload));
      const token = options.token ?? LIVE_TOKEN;
      const secret = options.secret ?? LIVE_SECRET;
      return stableId(
        await partner.handle({
          authorization: `Bearer ${token}`,
          signature: options.signature ?? sign(raw, secret),
          payload,
          rawBody: raw,
        }),
      );
    }

    it('records the go route, the partner route and the attribution observer', async () => {
      const goController = new SponsorGoController(go);
      const partnerController = new SponsorPartnerEventsController(partner);

      await replay(
        'go-guest-json',
        { route: 'GET /go/:code', accept: 'json' },
        () => goAnswer(goController, 'go-live', '', 'application/json'),
      );
      await replay(
        'go-guest-html',
        { route: 'GET /go/:code', accept: 'html' },
        () => goAnswer(goController, 'go-live', '', 'text/html'),
      );
      await replay(
        'go-kill-switch',
        { route: 'GET /go/:code', user: USER },
        async () => {
          process.env.SPONSOR_KILL_ALL = '1';
          try {
            return await goAnswer(
              goController,
              'go-live',
              USER,
              'application/json',
            );
          } finally {
            delete process.env.SPONSOR_KILL_ALL;
          }
        },
      );
      await replay(
        'go-missing-link',
        { route: 'GET /go/:code', code: 'missing' },
        () => goAnswer(goController, 'missing', USER, 'application/json'),
        async () => {
          await reset();
        },
      );
      await replay(
        'go-mission-not-live',
        { route: 'GET /go/:code', code: 'go-paused' },
        () => goAnswer(goController, 'go-paused', USER, 'application/json'),
        async () => {
          await reset();
          await seedGraph();
          await links.collection.updateOne(
            { _id: oid(LINK) },
            { $set: { code: 'go-paused', mission_id: oid(MISSION_PAUSED) } },
          );
        },
      );
      await replay(
        'go-saas-json',
        { route: 'GET /go/:code', code: 'go-live', user: USER },
        () => goAnswer(goController, 'go-live', USER, 'application/json'),
        async () => {
          await reset();
          await seedGraph();
        },
      );
      await replay(
        'go-saas-html',
        { route: 'GET /go/:code', code: 'go-live', accept: 'html' },
        () => goAnswer(goController, 'go-live', USER, 'text/html'),
        async () => {
          await reset();
          await seedGraph();
        },
      );
      await replay(
        'go-affiliate-mint',
        { route: 'GET /go/:code', code: 'go-shop', user: USER },
        () => goAnswer(goController, 'go-shop', USER, 'application/json'),
        async () => {
          await reset();
          await seedGraph();
        },
      );
      await replay(
        'go-mint-failed',
        { route: 'GET /go/:code', code: 'go-shop' },
        () =>
          goAnswer(
            new SponsorGoController(openGo(links, trackingDown)),
            'go-shop',
            USER,
            'application/json',
          ),
        async () => {
          await reset();
          await seedGraph();
        },
      );
      await replay(
        'go-links-down',
        { route: 'GET /go/:code', code: 'go-live' },
        () =>
          goAnswer(
            new SponsorGoController(goDown),
            'go-live',
            USER,
            'application/json',
          ),
      );

      await replay(
        'partner-raw-body-missing',
        { route: 'POST /v1/partner/events' },
        () =>
          caught(() =>
            partnerController.handle(
              { rawBody: undefined },
              `Bearer ${LIVE_TOKEN}`,
              'sha256=00',
              {},
            ),
          ),
      );
      await replay(
        'partner-flags-off',
        { route: 'POST /v1/partner/events' },
        async () => {
          delete process.env[SPONSOR_MVP_S_ENABLED_ENV];
          try {
            return await caught(() => callPartner(partnerBody()));
          } finally {
            process.env[SPONSOR_MVP_S_ENABLED_ENV] = '1';
          }
        },
      );
      await replay(
        'partner-unauthorized',
        { route: 'POST /v1/partner/events' },
        () =>
          caught(() => callPartner(partnerBody(), { token: 'not-the-token' })),
      );
      await replay(
        'partner-bad-signature',
        { route: 'POST /v1/partner/events' },
        () =>
          caught(() =>
            callPartner(partnerBody(), { signature: 'sha256=deadbeef' }),
          ),
      );
      await replay(
        'partner-invalid-payload',
        { route: 'POST /v1/partner/events' },
        () => caught(() => callPartner({ event: 'nope' })),
      );
      await replay(
        'partner-unexpected-field',
        { route: 'POST /v1/partner/events' },
        () => caught(() => callPartner({ ...partnerBody(), surplus: true })),
      );
      await replay(
        'partner-trial',
        { route: 'POST /v1/partner/events', event: 'trial_started' },
        () => {
          const payload = partnerBody({
            event: 'trial_started',
            idempotency_key: 'idem-6397-trial',
          });
          delete payload.click_id;
          return callPartner(payload);
        },
        async () => {
          await reset();
          await seedGraph();
        },
      );
      await replay(
        'partner-activated',
        { route: 'POST /v1/partner/events', event: 'activated' },
        () => callPartner(partnerBody()),
        async () => {
          await reset();
          await seedGraph();
        },
      );
      await replay(
        'partner-activated-no-click',
        { route: 'POST /v1/partner/events', event: 'activated' },
        () => {
          const payload = partnerBody({
            idempotency_key: 'idem-6397-noclick',
            click_id: 'clk_missing',
          });
          return caught(() => callPartner(payload));
        },
        async () => {
          await reset();
          await seedGraph();
        },
      );
      await replay(
        'partner-replay',
        { route: 'POST /v1/partner/events', duplicate: true },
        () => callPartner(partnerBody({ idempotency_key: 'idem-6397-replay' })),
        async () => {
          await reset();
          await seedGraph();
          const payload = partnerBody({ idempotency_key: 'idem-6397-replay' });
          const raw = Buffer.from(JSON.stringify(payload));
          const bodyHash = createHash('sha256').update(raw).digest('hex');
          await events.collection.insertOne({
            _id: oid('6397b1000000000000000081'),
            type: 'activated',
            quest_id: 'quest-a',
            mission_id: oid(MISSION),
            sponsor_campaign_id: oid(CAMPAIGN),
            click_id: 'clk_new',
            idempotency_key: 'idem-6397-replay',
            signature_valid: true,
            billable: true,
            billable_reason: 'activated',
            occurred_at: RECORDED_AT,
            received_at: RECORDED_AT,
            meta_json: { body_sha256: bodyHash },
            sandbox: false,
            createdAt: RECORDED_AT,
            updatedAt: RECORDED_AT,
          });
        },
      );
      await replay(
        'partner-conflict',
        { route: 'POST /v1/partner/events' },
        () =>
          caught(() =>
            callPartner(partnerBody({ idempotency_key: 'idem-6397-conflict' })),
          ),
        async () => {
          await reset();
          await seedGraph();
          await events.collection.insertOne({
            _id: oid('6397b1000000000000000082'),
            type: 'activated',
            quest_id: 'quest-a',
            mission_id: oid(MISSION),
            sponsor_campaign_id: oid(CAMPAIGN),
            idempotency_key: 'idem-6397-conflict',
            signature_valid: true,
            billable: true,
            billable_reason: 'activated',
            occurred_at: RECORDED_AT,
            received_at: RECORDED_AT,
            meta_json: { body_sha256: 'different' },
            sandbox: false,
            createdAt: RECORDED_AT,
            updatedAt: RECORDED_AT,
          });
        },
      );
      await replay(
        'partner-sandbox',
        { route: 'POST /v1/partner/events', sandbox: true },
        () => {
          const payload = partnerBody({
            event: 'trial_started',
            idempotency_key: 'idem-6397-sandbox',
          });
          delete payload.click_id;
          return callPartner(payload, {
            token: SANDBOX_TOKEN,
            secret: SANDBOX_SECRET,
          });
        },
        async () => {
          await reset();
          await seedGraph();
        },
      );
      await replay(
        'partner-events-down',
        { route: 'POST /v1/partner/events' },
        () =>
          caught(() =>
            partnerDown.handle({
              authorization: `Bearer ${LIVE_TOKEN}`,
              signature: sign(Buffer.from(JSON.stringify(partnerBody()))),
              payload: partnerBody(),
              rawBody: Buffer.from(JSON.stringify(partnerBody())),
            }),
          ),
      );

      await replay(
        'attr-skip-synthetic',
        { call: 'observeConversion', case: 'synthetic' },
        () =>
          attribution.observeConversion(
            priced({ quest_synthetic_reward: true }),
          ),
      );
      await replay(
        'attr-skip-no-conversion',
        { call: 'observeConversion', case: 'no-conversion' },
        () => attribution.observeConversion(priced({ conversion_id: '  ' })),
      );
      await replay(
        'attr-skip-no-user',
        { call: 'observeConversion', case: 'no-user' },
        () =>
          attribution.observeConversion(
            priced({ user_id: undefined, aff_sub1: undefined }),
          ),
      );
      await replay(
        'attr-confirm-no-click',
        { call: 'observeConversion', case: 'no-click' },
        () =>
          attribution.observeConversion(
            priced({ user_id: 'user-nobody', conversion_id: 'conv-noclick' }),
          ),
        async () => {
          await reset();
          await seedGraph();
        },
      );
      await replay(
        'attr-confirm-outside-window',
        { call: 'observeConversion', case: 'outside-window' },
        () =>
          attribution.observeConversion(
            priced({
              conversion_id: 'conv-old',
              datetime_conversion: '2026-11-17T05:00:00.000Z',
              user_id: OTHER,
            }),
          ),
        async () => {
          await reset();
          await events.deleteMany({});
          await campaigns.deleteMany({});
          await seedGraph();
          await events.deleteMany({ user_id_internal: OTHER });
          await seedClick(
            '6397b1000000000000000014',
            OTHER,
            CLICK_OLD,
            'clk_other_old',
          );
        },
      );
      await replay(
        'attr-confirm-wrong-merchant',
        { call: 'observeConversion', case: 'wrong-merchant' },
        () =>
          attribution.observeConversion(
            priced({
              conversion_id: 'conv-merchant',
              merchant_id: 999,
              offer_id: 999,
            }),
          ),
        async () => {
          await reset();
          await seedGraph();
        },
      );
      await replay(
        'attr-confirm-billable',
        { call: 'observeConversion', case: 'confirm' },
        () =>
          attribution.observeConversion(
            priced({ conversion_id: 'conv-billable', sale_amount: 1.15 }),
          ),
        async () => {
          await reset();
          await seedGraph();
        },
      );
      await replay(
        'attr-confirm-again',
        { call: 'observeConversion', case: 'confirm-again' },
        () =>
          attribution.observeConversion(
            priced({
              conversion_id: 'conv-again',
              datetime_conversion: '2026-11-17T04:00:00.000Z',
            }),
          ),
        async () => {
          await reset();
          await seedGraph();
          await events.collection.insertOne({
            _id: oid('6397b1000000000000000071'),
            type: 'confirm',
            conversion_id: 'conv-again',
            quest_id: 'quest-a',
            mission_id: oid(MISSION),
            sponsor_campaign_id: oid(CAMPAIGN),
            link_id: oid(LINK),
            click_id: 'clk_new',
            user_id_internal: USER,
            billable: true,
            billable_reason: 'confirmed',
            occurred_at: CLICK_NEW,
            received_at: CLICK_NEW,
            sandbox: false,
            gmv_satang: 100,
            createdAt: CLICK_NEW,
            updatedAt: CLICK_NEW,
          });
        },
      );
      await replay(
        'attr-track-pending',
        { call: 'observeConversion', case: 'track' },
        () =>
          attribution.observeConversion(
            priced({
              conversion_id: 'conv-pending',
              conversion_status: 'pending',
            }),
          ),
        async () => {
          await reset();
          await seedGraph();
        },
      );
      await replay(
        'attr-reject',
        { call: 'observeConversion', case: 'reject' },
        () =>
          attribution.observeConversion(
            priced({
              conversion_id: 'conv-reject',
              conversion_status: 'rejected',
            }),
          ),
        async () => {
          await reset();
          await seedGraph();
        },
      );
      await replay(
        'attr-events-down',
        { call: 'observeConversion', case: 'store-down' },
        () =>
          attributionDown.observeConversion(
            priced({ conversion_id: 'conv-down' }),
          ),
      );
    });
  },
);

function logEffect(mask: (text: string) => string): EffectSource {
  let errorSpy: jest.SpyInstance | undefined;
  let debugSpy: jest.SpyInstance | undefined;
  let warnSpy: jest.SpyInstance | undefined;
  const lines = (spy: jest.SpyInstance | undefined, level: string) =>
    (spy?.mock.calls ?? []).map((call) => [
      level,
      ...call.map((part) => mask(String(part))),
    ]);
  return {
    begin() {
      errorSpy?.mockRestore();
      debugSpy?.mockRestore();
      warnSpy?.mockRestore();
      errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      debugSpy = jest
        .spyOn(Logger.prototype, 'debug')
        .mockImplementation(() => undefined);
      warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
    },
    end() {
      const found = [
        ...lines(errorSpy, 'error'),
        ...lines(debugSpy, 'debug'),
        ...lines(warnSpy, 'warn'),
      ];
      errorSpy?.mockRestore();
      debugSpy?.mockRestore();
      warnSpy?.mockRestore();
      errorSpy = undefined;
      debugSpy = undefined;
      warnSpy = undefined;
      return found;
    },
  };
}

function commandEffect(
  connection: () => Connection,
  collections: readonly string[],
): EffectSource {
  const names = new Set(collections);
  const seen: unknown[] = [];
  let listener: ((event: CommandEvent) => void) | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        for (const row of summarizeMongoCommand(
          event.commandName,
          event.command,
        )) {
          const collection = (row as { collection?: unknown }).collection;
          if (typeof collection !== 'string' || !names.has(collection))
            continue;
          const find = row as {
            op?: string;
            filter?: unknown;
            limit?: unknown;
          };
          const filter = find.filter;
          const empty =
            filter != null &&
            typeof filter === 'object' &&
            !Array.isArray(filter) &&
            Object.keys(filter as object).length === 0;
          if (find.op === 'find' && empty && find.limit == null) continue;
          seen.push(row);
        }
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) client().off('commandStarted', listener);
      listener = undefined;
      const rows = seen.splice(0);
      rows.sort((left, right) => {
        const a = JSON.stringify(left);
        const b = JSON.stringify(right);
        return a < b ? -1 : a > b ? 1 : 0;
      });
      return rows;
    },
  };
}

function stableId(result: { event_id: string }): { event_id: string } {
  const eventId = result.event_id.startsWith('6397b1')
    ? result.event_id
    : 'generated';
  return { ...result, event_id: eventId };
}

async function goAnswer(
  controller: SponsorGoController,
  code: string,
  userId: string,
  accept: string,
) {
  const out: Record<string, unknown> = {};
  const res = {
    status(status: number) {
      out.status = status;
      return this;
    },
    json(body: unknown) {
      out.body = body;
    },
    redirect(status: number, url: string) {
      out.redirect = { status, url };
    },
  };
  try {
    await controller.redirect(
      code,
      {
        user: userId ? { sub: userId } : undefined,
        headers: { accept },
      } as never,
      res as never,
    );
    return { ok: true as const, ...out };
  } catch (error) {
    return thrown(error);
  }
}

function thrown(error: unknown) {
  if (error instanceof HttpException) {
    const response = error.getResponse();
    return {
      ok: false as const,
      name: error.constructor.name,
      status: error.getStatus(),
      response,
    };
  }
  return {
    ok: false as const,
    name: error instanceof Error ? error.name : 'unknown',
    message: error instanceof Error ? error.message : String(error),
  };
}

async function caught(run: () => Promise<unknown>) {
  try {
    return await run();
  } catch (error) {
    return thrown(error);
  }
}
