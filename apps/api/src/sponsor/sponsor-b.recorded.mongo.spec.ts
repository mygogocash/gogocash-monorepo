import path from 'node:path';

import { HttpException } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { captureEveryLog } from 'src/test-support/capture-every-log';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import type { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import type { EffectSource } from 'src/test-support/recorded-response';

jest.mock('node:crypto', () => {
  const actual = jest.requireActual('node:crypto');
  return {
    ...actual,
    randomBytes(size: number, callback?: unknown) {
      if (size === 9 && typeof callback !== 'function') {
        return Buffer.alloc(9, 0x62);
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
  SPONSOR_ACCOUNT_COLLECTION,
  SponsorAccount,
  SponsorAccountSchema,
} from './schemas/sponsor-account.schema';
import {
  SPONSOR_CAMPAIGN_COLLECTION,
  SponsorCampaign,
  SponsorCampaignSchema,
} from './schemas/sponsor-campaign.schema';
import {
  SPONSOR_INVOICE_COLLECTION,
  SponsorInvoice,
  SponsorInvoiceSchema,
} from './schemas/sponsor-invoice.schema';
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
import { MongoSponsorAdminAdapter } from './sponsor-admin.mongo.adapter';
import { SponsorAdminController } from './sponsor.admin.controller';
import { SponsorMissionsController } from './sponsor-missions.controller';
import { SponsorService } from './sponsor.service';

/**
 * #6397 Part 5. What the sponsor admin routes and the public live Quest-board
 * feed return, throw, log and write today, before SponsorService reaches its
 * six collections through a port. The recordings are made on the code that
 * still injects the models. A controller method is called directly, so the
 * guards and the body pipes are not part of this: none of them touches the
 * store.
 *
 * 17 Nov 2026 at 15:00 in Bangkok is the frozen clock. randomBytes(9) is the
 * link code; every other size stays the real generator. A created row's
 * `_id` is generated, so a recorded answer shows it as `generated` and the
 * row changes leave it out.
 */
const RECORDED_AT = new Date('2026-11-17T08:00:00.000Z');
const SEED = new Date('2026-10-01T00:00:00.000Z');
const day = (offset: number) =>
  new Date(SEED.getTime() + offset * 24 * 60 * 60 * 1000);

const oid = (hex: string) => new Types.ObjectId(hex);
const id = (suffix: string) => `6397d1${suffix.padStart(18, '0')}`;

const ACCOUNT = id('a1');
const ACCOUNT_ACTIVE = id('a2');
const ACCOUNT_LEGACY = id('a3');
const CAMPAIGN = id('c1');
const CAMPAIGN_DRAFT = id('c2');
const CAMPAIGN_PAID = id('c3');
const CAMPAIGN_OTHER = id('c5');
const MISSION = id('b1');
const MISSION_LIVE = id('b3');
const MISSION_PAUSED = id('b4');
const LINK = id('d1');
const INVOICE_SLOT = id('e1');
const INVOICE_CPA = id('e2');
const GONE = id('ff');

const COLLECTIONS = {
  accounts: SPONSOR_ACCOUNT_COLLECTION,
  campaigns: SPONSOR_CAMPAIGN_COLLECTION,
  missions: SPONSORED_MISSION_COLLECTION,
  links: SPONSOR_LINK_COLLECTION,
  events: ATTRIBUTION_EVENT_COLLECTION,
  invoices: SPONSOR_INVOICE_COLLECTION,
} as const;
type CollectionKey = keyof typeof COLLECTIONS;
const KEYS = Object.keys(COLLECTIONS) as CollectionKey[];
const down = (key: CollectionKey) => `${COLLECTIONS[key]}_down`;
const readonlyView = (key: CollectionKey) => `${COLLECTIONS[key]}_ro`;

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type CommandEvent = {
  commandName: string;
  command: Record<string, unknown>;
};

type Models = {
  accounts: Model<SponsorAccount>;
  campaigns: Model<SponsorCampaign>;
  missions: Model<SponsoredMission>;
  links: Model<SponsorLink>;
  events: Model<AttributionEvent>;
  invoices: Model<SponsorInvoice>;
};

describeLocalMongo(
  'sponsor admin routes and the live board feed, recorded calls (#6397 Part 5)',
  () => {
    jest.setTimeout(300_000);
    let connection: Connection;
    let reader: Connection;
    let databaseName = '';
    let models: Models;
    let downModels: Models;
    let readonlyModels: Models;
    let previousEnv: Record<string, string | undefined> = {};
    const audit: unknown[] = [];
    let auditFails = false;

    const conn = () => connection;
    const readerConn = () => reader;
    const mask = (text: string) =>
      databaseName ? text.split(databaseName).join('db') : text;
    const caught = (run: () => unknown) => caughtWith(mask, run);
    const replay = recordedServiceCalls(
      path.join(__dirname, '../test-support/recorded/sponsor-b'),
      {
        effects: {
          rows: rowsEffect(readerConn),
          audit: auditEffect(audit),
          logs: logEffect(mask),
          commands: commandEffect(conn, [
            ...KEYS.map((key) => COLLECTIONS[key]),
            ...KEYS.map(down),
            ...KEYS.map(readonlyView),
          ]),
        },
      },
    );

    const activity = {
      append: async (entry: unknown) => {
        audit.push(entry);
        if (auditFails) throw new Error('audit store down');
      },
    };

    /**
     * The one place that builds the service. Every override replaces one
     * collection, so a step can fail one read or one write and keep the rest.
     */
    function openService(
      over: Partial<Models> = {},
      withActivity = true,
    ): SponsorService {
      const m = { ...models, ...over };
      return new SponsorService(
        new MongoSponsorAdminAdapter(
          m.accounts,
          m.campaigns,
          m.missions,
          m.links,
          m.events,
          m.invoices,
        ),
        withActivity ? (activity as never) : undefined,
      );
    }

    const admin = (service: SponsorService = openService()) =>
      new SponsorAdminController(service, {
        resolveFromRequest: async () => HQ_ACCESS,
      } as unknown as AdminScopeService);
    const board = (service: SponsorService = openService()) =>
      new SponsorMissionsController(service);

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
        SPONSOR_KILL_ALL: process.env.SPONSOR_KILL_ALL,
        SPONSOR_QUEST_BOARD_PLACEMENT:
          process.env.SPONSOR_QUEST_BOARD_PLACEMENT,
      };
      delete process.env.SPONSOR_KILL_ALL;
      delete process.env.SPONSOR_QUEST_BOARD_PLACEMENT;

      const database = `recorded_sponsor_b_6397_${process.pid}_${Date.now()}`;
      const uri = localMongoDatabaseUri(baseMongoUri!, database);
      connection = await mongoose
        .createConnection(uri, {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      // A second connection reads the row changes and seeds, so the
      // listener on the first sees only what the service sent.
      reader = await mongoose
        .createConnection(uri, { autoIndex: false, autoCreate: false })
        .asPromise();
      databaseName = connection.db!.databaseName;
      models = {
        accounts: connection.model(SponsorAccount.name, SponsorAccountSchema),
        campaigns: connection.model(
          SponsorCampaign.name,
          SponsorCampaignSchema,
        ),
        missions: connection.model(
          SponsoredMission.name,
          SponsoredMissionSchema,
        ),
        links: connection.model(SponsorLink.name, SponsorLinkSchema),
        events: connection.model(AttributionEvent.name, AttributionEventSchema),
        invoices: connection.model(SponsorInvoice.name, SponsorInvoiceSchema),
      };
      await Promise.all(
        KEYS.map((key) => (models[key] as Model<never>).createCollection()),
      );
      await Promise.all(
        KEYS.map((key) => (models[key] as Model<never>).createIndexes()),
      );
      for (const key of KEYS) {
        await createFailingView(connection, COLLECTIONS[key], down(key));
        await connection.db!.createCollection(readonlyView(key), {
          viewOn: COLLECTIONS[key],
          pipeline: [],
        });
      }
      const schemas = {
        accounts: SponsorAccountSchema,
        campaigns: SponsorCampaignSchema,
        missions: SponsoredMissionSchema,
        links: SponsorLinkSchema,
        events: AttributionEventSchema,
        invoices: SponsorInvoiceSchema,
      } as const;
      const names = {
        accounts: SponsorAccount.name,
        campaigns: SponsorCampaign.name,
        missions: SponsoredMission.name,
        links: SponsorLink.name,
        events: AttributionEvent.name,
        invoices: SponsorInvoice.name,
      } as const;
      const viewed = (suffix: string, view: (key: CollectionKey) => string) =>
        Object.fromEntries(
          KEYS.map((key) => [
            key,
            connection.model(`${names[key]}${suffix}`, schemas[key], view(key)),
          ]),
        ) as unknown as Models;
      downModels = viewed('Down', down);
      readonlyModels = viewed('Readonly', readonlyView);
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await reader?.close();
      await connection?.close();
      jest.restoreAllMocks();
      jest.useRealTimers();
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(
          `No step replayed ${orphans.join(', ')} in sponsor-b. A step was dropped or renamed.`,
        );
      }
    });

    // ---- seeds: raw documents, written through the second connection ----

    async function reset() {
      await Promise.all(
        KEYS.map((key) => reader.collection(COLLECTIONS[key]).deleteMany({})),
      );
      audit.length = 0;
      auditFails = false;
    }

    async function put(
      key: CollectionKey,
      doc: Record<string, unknown>,
    ): Promise<void> {
      // An override of `undefined` leaves the field out of the stored row.
      const stored = Object.fromEntries(
        Object.entries(doc).filter(([, value]) => value !== undefined),
      );
      await reader.collection(COLLECTIONS[key]).insertOne(stored);
    }

    const seedAccount = (hex: string, over: Record<string, unknown> = {}) =>
      put('accounts', {
        _id: oid(hex),
        legal_name: 'Acme Co',
        tax_id: '0105500000001',
        billing_email: 'billing@acme.test',
        partner_type: 'ecom',
        status: 'prospect',
        createdAt: SEED,
        updatedAt: SEED,
        __v: 0,
        ...over,
      });

    const seedCampaign = (hex: string, over: Record<string, unknown> = {}) =>
      put('campaigns', {
        _id: oid(hex),
        account_id: oid(ACCOUNT),
        quest_id: 'quest-a',
        month: '2026-11',
        sku: 'spark',
        slot_fee_satang: 500000,
        cpa_type: 'fixed_thb',
        cpa_value_satang: 2500,
        attr_window_days: 7,
        multiplier_cap: 3,
        margin_worksheet_url: 'https://example.test/margin',
        status: 'pending_payment',
        slot_exception_unpaid_live: false,
        createdAt: SEED,
        updatedAt: SEED,
        __v: 0,
        ...over,
      });

    const seedMission = (hex: string, over: Record<string, unknown> = {}) =>
      put('missions', {
        _id: oid(hex),
        campaign_id: oid(CAMPAIGN),
        title_th: 'Sponsored mission TH',
        title_en: 'Sponsored mission',
        cta_label_th: 'Shop now',
        creative_url: 'https://cdn.example/creative.webp',
        destination_url: 'https://saas.example/open',
        multiplier: 2,
        sponsored_badge_required: true,
        placement: 'quest_board',
        status: 'approved',
        createdAt: SEED,
        updatedAt: SEED,
        __v: 0,
        ...over,
      });

    const seedLink = (hex: string, over: Record<string, unknown> = {}) =>
      put('links', {
        _id: oid(hex),
        mission_id: oid(MISSION),
        code: `code-${hex.slice(-2)}`,
        destination_kind: 'saas_redirect',
        affiliate_network: 'involve',
        subid_map_json: {
          network: 'involve',
          click_id_param: 'aff_sub2',
          protected_params: ['aff_sub', 'aff_sub1'],
          notes: 'kept',
        },
        is_active: true,
        createdAt: SEED,
        updatedAt: SEED,
        __v: 0,
        ...over,
      });

    const seedInvoice = (hex: string, over: Record<string, unknown> = {}) =>
      put('invoices', {
        _id: oid(hex),
        campaign_id: oid(CAMPAIGN),
        kind: 'slot',
        amount_satang: 500000,
        vat_satang: 35000,
        currency: 'THB',
        status: 'draft',
        prepared_by: 'kong',
        entity_legal_name: 'GOGO HOLDING (THAILAND) LIMITED PARTNERSHIP',
        entity_reg: '0323568000161',
        createdAt: SEED,
        updatedAt: SEED,
        __v: 0,
        ...over,
      });

    const seedEvent = (hex: string, over: Record<string, unknown> = {}) =>
      put('events', {
        _id: oid(hex),
        type: 'click',
        quest_id: 'quest-a',
        mission_id: oid(MISSION),
        sponsor_campaign_id: oid(CAMPAIGN),
        link_id: oid(LINK),
        click_id: 'clk_1',
        user_id_internal: 'user-secret-1',
        user_ref: 'u:hash-1',
        billable: false,
        billable_reason: 'click',
        occurred_at: SEED,
        received_at: SEED,
        sandbox: false,
        createdAt: SEED,
        updatedAt: SEED,
        __v: 0,
        ...over,
      });

    // ---- helpers for steps ----

    const route = (name: string, extra: Record<string, unknown> = {}) => ({
      route: name,
      ...extra,
    });

    const world =
      (...seeds: Array<() => Promise<void>>) =>
      async () => {
        await reset();
        for (const seed of seeds) await seed();
      };

    /** A created row's `_id` is generated: show it as `generated`. */
    const generated = (row: unknown) => ({
      ...JSON.parse(JSON.stringify(row)),
      _id: 'generated',
    });

    /** After the service reads this row by id, the row is deleted. */
    function vanishAfterFindById(
      model: Model<never>,
      key: CollectionKey,
      hex: string,
    ): jest.SpyInstance {
      const original = model.findById.bind(model);
      return jest.spyOn(model, 'findById').mockImplementation(((
        ...args: unknown[]
      ) => {
        const query = original(...(args as [never]));
        return {
          then: (
            resolve: (value: unknown) => unknown,
            reject: (error: unknown) => unknown,
          ) =>
            Promise.resolve(query)
              .then(async (doc) => {
                await reader
                  .collection(COLLECTIONS[key])
                  .deleteOne({ _id: oid(hex) });
                return doc;
              })
              .then(resolve, reject),
        };
      }) as never);
    }

    /** After the service executes this findOne, the row is deleted. */
    function vanishAfterFindOne(
      model: Model<never>,
      key: CollectionKey,
      hex: string,
    ): jest.SpyInstance {
      const original = model.findOne.bind(model);
      return jest.spyOn(model, 'findOne').mockImplementation(((
        ...args: unknown[]
      ) => {
        const query = original(...(args as [never]));
        const exec = query.exec.bind(query);
        query.exec = (async () => {
          const doc = await exec();
          await reader
            .collection(COLLECTIONS[key])
            .deleteOne({ _id: oid(hex) });
          return doc;
        }) as never;
        return query;
      }) as never);
    }

    const withSpy = async <T>(spy: jest.SpyInstance, run: () => Promise<T>) => {
      try {
        return await run();
      } finally {
        spy.mockRestore();
      }
    };

    // ---- accounts ----

    it('records the sponsor account routes', async () => {
      await replay(
        'accounts-list',
        route('GET /admin/sponsors/accounts'),
        () => caught(() => admin().listAccounts()),
        async () => {
          await reset();
          await seedAccount(ACCOUNT, { createdAt: day(2), updatedAt: day(2) });
          await seedAccount(ACCOUNT_ACTIVE, {
            legal_name: 'Beta Co',
            status: 'active',
            legal_name_th: 'Beta TH',
            dpa_accepted_at: day(3),
            createdAt: day(5),
            updatedAt: day(6),
          });
          // A stored row with no status: the hydrated read shows the default.
          await seedAccount(ACCOUNT_LEGACY, {
            legal_name: 'Legacy Co',
            status: undefined,
            partner_type: 'saas',
            createdAt: day(1),
            updatedAt: day(1),
          });
        },
      );
      await replay(
        'accounts-list-empty',
        route('GET /admin/sponsors/accounts', { rows: 0 }),
        () => caught(() => admin().listAccounts()),
        reset,
      );
      await replay(
        'accounts-list-store-down',
        route('GET /admin/sponsors/accounts', { store: 'down' }),
        () => caught(() => admin(openService(downModels)).listAccounts()),
      );

      const accountBody = {
        legal_name: '  Gamma Co  ',
        legal_name_th: '  Gamma TH  ',
        tax_id: '  0105500000099 ',
        billing_email: '  Billing@GAMMA.test ',
        billing_phone: ' 0811111111 ',
        partner_type: 'saas' as const,
        merchant_catalog_id: ' mc-7 ',
        saas_app_id: ' app-7 ',
      };
      await replay(
        'accounts-create',
        route('POST /admin/sponsors/accounts'),
        () =>
          caught(async () =>
            generated(await admin().createAccount(accountBody)),
          ),
        reset,
      );
      await replay(
        'accounts-create-minimal',
        route('POST /admin/sponsors/accounts', { optional: 'absent' }),
        () =>
          caught(async () =>
            generated(
              await admin().createAccount({
                legal_name: 'Delta Co',
                tax_id: '0105500000100',
                billing_email: 'Delta@Delta.test',
                partner_type: 'ecom',
              }),
            ),
          ),
        reset,
      );
      await replay(
        'accounts-create-bad-partner-type',
        route('POST /admin/sponsors/accounts', { partner_type: 'bogus' }),
        () =>
          caught(() =>
            admin().createAccount({
              ...accountBody,
              partner_type: 'bogus' as never,
            }),
          ),
        reset,
      );
      await replay(
        'accounts-create-no-tax-id',
        route('POST /admin/sponsors/accounts', { tax_id: 'absent' }),
        () =>
          caught(() =>
            admin().createAccount({
              ...accountBody,
              tax_id: undefined as never,
            }),
          ),
        reset,
      );
      await replay(
        'accounts-create-blank-name',
        route('POST /admin/sponsors/accounts', { legal_name: 'blank' }),
        () =>
          caught(() =>
            admin().createAccount({ ...accountBody, legal_name: '   ' }),
          ),
        reset,
      );
      await replay(
        'accounts-create-store-down',
        route('POST /admin/sponsors/accounts', { store: 'readonly' }),
        () =>
          caught(() =>
            admin(
              openService({ accounts: readonlyModels.accounts }),
            ).createAccount(accountBody),
          ),
        reset,
      );

      const patch = (hex: string, body: Record<string, unknown>) =>
        admin().updateAccount(hex, body as never);
      const seedOne = () => world(() => seedAccount(ACCOUNT));
      await replay(
        'accounts-update-invalid-id',
        route('PATCH /admin/sponsors/accounts/:id', { id: 'not-an-id' }),
        () => caught(() => patch('not-an-id', { status: 'active' })),
        seedOne(),
      );
      await replay(
        'accounts-update-missing',
        route('PATCH /admin/sponsors/accounts/:id', { id: GONE }),
        () => caught(() => patch(GONE, { status: 'active' })),
        seedOne(),
      );
      await replay(
        'accounts-update-status',
        route('PATCH /admin/sponsors/accounts/:id', { status: 'active' }),
        () => caught(() => patch(ACCOUNT, { status: 'active' })),
        seedOne(),
      );
      await replay(
        'accounts-update-bad-transition',
        route('PATCH /admin/sponsors/accounts/:id', {
          from: 'active',
          to: 'prospect',
        }),
        () => caught(() => patch(ACCOUNT_ACTIVE, { status: 'prospect' })),
        world(() => seedAccount(ACCOUNT_ACTIVE, { status: 'active' })),
      );
      await replay(
        'accounts-update-fields',
        route('PATCH /admin/sponsors/accounts/:id', { fields: 'all' }),
        () =>
          caught(() =>
            patch(ACCOUNT, {
              status: 'active',
              legal_name: '  New Name  ',
              legal_name_th: '  New name TH ',
              billing_email: '  NEW@Acme.TEST ',
              billing_phone: ' 0812345678 ',
              merchant_catalog_id: ' mc-1 ',
              saas_app_id: ' app-9 ',
            }),
          ),
        seedOne(),
      );
      await replay(
        'accounts-update-partial',
        route('PATCH /admin/sponsors/accounts/:id', { changed: 'phone only' }),
        () =>
          caught(() =>
            patch(ACCOUNT, {
              legal_name: 'Acme Co',
              billing_email: ' BILLING@acme.test ',
              billing_phone: '0899999999',
            }),
          ),
        seedOne(),
      );
      await replay(
        'accounts-update-same-status',
        route('PATCH /admin/sponsors/accounts/:id', { status: 'same' }),
        () => caught(() => patch(ACCOUNT_ACTIVE, { status: 'active' })),
        world(() => seedAccount(ACCOUNT_ACTIVE, { status: 'active' })),
      );
      await replay(
        'accounts-update-empty-body',
        route('PATCH /admin/sponsors/accounts/:id', { body: 'empty' }),
        () => caught(() => patch(ACCOUNT, {})),
        seedOne(),
      );
      await replay(
        'accounts-update-unchanged-values',
        route('PATCH /admin/sponsors/accounts/:id', { values: 'equal' }),
        () =>
          caught(() =>
            patch(ACCOUNT, {
              legal_name: ' Acme Co ',
              billing_email: ' BILLING@acme.test ',
              tax_id: 'ignored',
            }),
          ),
        seedOne(),
      );
      await replay(
        'accounts-update-blank-name',
        route('PATCH /admin/sponsors/accounts/:id', { legal_name: 'blank' }),
        () => caught(() => patch(ACCOUNT, { legal_name: '   ' })),
        seedOne(),
      );
      await replay(
        'accounts-update-name-not-text',
        route('PATCH /admin/sponsors/accounts/:id', { legal_name: 5 }),
        () => caught(() => patch(ACCOUNT, { legal_name: 5 })),
        seedOne(),
      );
      await replay(
        'accounts-update-row-vanished',
        route('PATCH /admin/sponsors/accounts/:id', { race: 'deleted' }),
        () =>
          withSpy(
            vanishAfterFindById(models.accounts as never, 'accounts', ACCOUNT),
            () => caught(() => patch(ACCOUNT, { status: 'active' })),
          ),
        seedOne(),
      );
      await replay(
        'accounts-update-row-vanished-no-change',
        route('PATCH /admin/sponsors/accounts/:id', {
          race: 'deleted',
          body: 'empty',
        }),
        () =>
          withSpy(
            vanishAfterFindById(models.accounts as never, 'accounts', ACCOUNT),
            () => caught(() => patch(ACCOUNT, {})),
          ),
        seedOne(),
      );
      await replay(
        'accounts-update-read-down',
        route('PATCH /admin/sponsors/accounts/:id', { store: 'down' }),
        () =>
          caught(() =>
            admin(openService({ accounts: downModels.accounts })).updateAccount(
              ACCOUNT,
              { status: 'active' },
            ),
          ),
        seedOne(),
      );
      await replay(
        'accounts-update-write-down',
        route('PATCH /admin/sponsors/accounts/:id', { store: 'readonly' }),
        () =>
          caught(() =>
            admin(
              openService({ accounts: readonlyModels.accounts }),
            ).updateAccount(ACCOUNT, { status: 'active' }),
          ),
        seedOne(),
      );
    });

    // ---- campaigns ----

    it('records the sponsor campaign routes', async () => {
      await replay(
        'campaigns-list',
        route('GET /admin/sponsors/campaigns'),
        () => caught(() => admin().listCampaigns()),
        world(
          () =>
            seedCampaign(CAMPAIGN, { createdAt: day(3), updatedAt: day(3) }),
          () =>
            seedCampaign(CAMPAIGN_PAID, {
              status: 'paid',
              cpa_type: 'percent_gmv',
              cpa_value_satang: undefined,
              cpa_percent_bps: 1500,
              source: 'involve',
              offer_id: 101,
              merchant_id: 202,
              deeplink: 'https://merchant.example/item',
              createdAt: day(7),
              updatedAt: day(8),
            }),
          // A stored row without the defaulted fields.
          () =>
            seedCampaign(CAMPAIGN_DRAFT, {
              status: undefined,
              sku: undefined,
              attr_window_days: undefined,
              slot_exception_unpaid_live: undefined,
              createdAt: day(1),
              updatedAt: day(1),
            }),
        ),
      );
      await replay(
        'campaigns-list-store-down',
        route('GET /admin/sponsors/campaigns', { store: 'down' }),
        () => caught(() => admin(openService(downModels)).listCampaigns()),
      );

      const body = (over: Record<string, unknown> = {}) =>
        ({
          account_id: ACCOUNT,
          quest_id: '  quest-new ',
          month: '2026-12',
          slot_fee_satang: 500000,
          cpa_type: 'fixed_thb',
          cpa_value_satang: 2500,
          multiplier_cap: 3,
          margin_worksheet_url: ' https://example.test/margin-new ',
          ...over,
        }) as never;
      const create = (
        over: Record<string, unknown> = {},
        service?: SponsorService,
      ) =>
        caught(async () =>
          generated(await admin(service).createCampaign(body(over))),
        );
      const withAccount = world(() => seedAccount(ACCOUNT));
      await replay(
        'campaigns-create-fixed-full',
        route('POST /admin/sponsors/campaigns', { cpa_type: 'fixed_thb' }),
        () =>
          create({
            sku: 'launch',
            paid_converted_kicker_satang: 1000,
            attr_window_days: 14,
            activated_definition: ' first purchase ',
            source: 'involve',
            offer_id: 101,
            merchant_id: 202,
            deeplink: ' https://merchant.example/item ',
          }),
        withAccount,
      );
      await replay(
        'campaigns-create-percent-minimal',
        route('POST /admin/sponsors/campaigns', { cpa_type: 'percent_gmv' }),
        () =>
          create({
            cpa_type: 'percent_gmv',
            cpa_value_satang: undefined,
            cpa_percent_bps: 1500,
          }),
        withAccount,
      );
      await replay(
        'campaigns-create-invalid-account-id',
        route('POST /admin/sponsors/campaigns', { account_id: 'nope' }),
        () => create({ account_id: 'nope' }),
        withAccount,
      );
      await replay(
        'campaigns-create-account-missing',
        route('POST /admin/sponsors/campaigns', { account_id: GONE }),
        () => create({ account_id: GONE }),
        withAccount,
      );
      await replay(
        'campaigns-create-bad-month',
        route('POST /admin/sponsors/campaigns', { month: '2026-1' }),
        () => create({ month: '2026-1' }),
        withAccount,
      );
      await replay(
        'campaigns-create-negative-fee',
        route('POST /admin/sponsors/campaigns', { slot_fee_satang: -1 }),
        () => create({ slot_fee_satang: -1 }),
        withAccount,
      );
      await replay(
        'campaigns-create-fractional-fee',
        route('POST /admin/sponsors/campaigns', { slot_fee_satang: 1.5 }),
        () => create({ slot_fee_satang: 1.5 }),
        withAccount,
      );
      await replay(
        'campaigns-create-fixed-without-value',
        route('POST /admin/sponsors/campaigns', { cpa_value_satang: 'absent' }),
        () => create({ cpa_value_satang: undefined }),
        withAccount,
      );
      await replay(
        'campaigns-create-percent-without-bps',
        route('POST /admin/sponsors/campaigns', { cpa_percent_bps: 'absent' }),
        () => create({ cpa_type: 'percent_gmv', cpa_value_satang: undefined }),
        withAccount,
      );
      await replay(
        'campaigns-create-unknown-cpa-type',
        route('POST /admin/sponsors/campaigns', { cpa_type: 'bogus' }),
        () => create({ cpa_type: 'bogus' }),
        withAccount,
      );
      await replay(
        'campaigns-create-no-margin-url',
        route('POST /admin/sponsors/campaigns', {
          margin_worksheet_url: 'absent',
        }),
        () => create({ margin_worksheet_url: undefined }),
        withAccount,
      );
      await replay(
        'campaigns-create-account-read-down',
        route('POST /admin/sponsors/campaigns', { store: 'down' }),
        () => create({}, openService({ accounts: downModels.accounts })),
        withAccount,
      );
      await replay(
        'campaigns-create-write-down',
        route('POST /admin/sponsors/campaigns', { store: 'readonly' }),
        () => create({}, openService({ campaigns: readonlyModels.campaigns })),
        withAccount,
      );

      const withCampaign = (over: Record<string, unknown> = {}) =>
        world(() => seedCampaign(CAMPAIGN, over));
      const approve = (hex: string, service?: SponsorService) =>
        caught(() => admin(service).approveCampaign(hex));
      await replay(
        'campaign-approve',
        route('POST /admin/sponsors/campaigns/:id/approve'),
        () => approve(CAMPAIGN_DRAFT),
        world(() => seedCampaign(CAMPAIGN_DRAFT, { status: 'draft' })),
      );
      await replay(
        'campaign-approve-invalid-id',
        route('POST /admin/sponsors/campaigns/:id/approve', { id: 'nope' }),
        () => approve('nope'),
        withCampaign(),
      );
      await replay(
        'campaign-approve-missing',
        route('POST /admin/sponsors/campaigns/:id/approve', { id: GONE }),
        () => approve(GONE),
        withCampaign(),
      );
      await replay(
        'campaign-approve-no-margin-worksheet',
        route('POST /admin/sponsors/campaigns/:id/approve', {
          margin: 'absent',
        }),
        () => approve(CAMPAIGN_DRAFT),
        world(() =>
          seedCampaign(CAMPAIGN_DRAFT, {
            status: 'draft',
            margin_worksheet_url: '   ',
          }),
        ),
      );
      await replay(
        'campaign-approve-already-paid',
        route('POST /admin/sponsors/campaigns/:id/approve', { from: 'paid' }),
        () => approve(CAMPAIGN_PAID),
        world(() => seedCampaign(CAMPAIGN_PAID, { status: 'paid' })),
      );
      await replay(
        'campaign-approve-read-down',
        route('POST /admin/sponsors/campaigns/:id/approve', { store: 'down' }),
        () =>
          approve(
            CAMPAIGN_DRAFT,
            openService({ campaigns: downModels.campaigns }),
          ),
        world(() => seedCampaign(CAMPAIGN_DRAFT, { status: 'draft' })),
      );
      await replay(
        'campaign-approve-write-down',
        route('POST /admin/sponsors/campaigns/:id/approve', {
          store: 'readonly',
        }),
        () =>
          approve(
            CAMPAIGN_DRAFT,
            openService({ campaigns: readonlyModels.campaigns }),
          ),
        world(() => seedCampaign(CAMPAIGN_DRAFT, { status: 'draft' })),
      );
      await replay(
        'campaign-approve-row-vanished',
        route('POST /admin/sponsors/campaigns/:id/approve', {
          race: 'deleted',
        }),
        () =>
          withSpy(
            vanishAfterFindById(
              models.campaigns as never,
              'campaigns',
              CAMPAIGN_DRAFT,
            ),
            () => approve(CAMPAIGN_DRAFT),
          ),
        world(() => seedCampaign(CAMPAIGN_DRAFT, { status: 'draft' })),
      );
    });

    // ---- missions ----

    it('records the sponsor mission routes', async () => {
      await replay(
        'missions-list',
        route('GET /admin/sponsors/missions'),
        () => caught(() => admin().listMissions()),
        world(
          () => seedMission(MISSION, { createdAt: day(4), updatedAt: day(4) }),
          () =>
            seedMission(MISSION_LIVE, {
              status: 'live',
              description_th: 'Details TH',
              merchant_id: 'm-1',
              saas_app_id: 's-1',
              createdAt: day(9),
              updatedAt: day(9),
            }),
          () =>
            seedMission(MISSION_PAUSED, {
              status: 'paused',
              title_en: undefined,
              createdAt: day(2),
              updatedAt: day(2),
            }),
        ),
      );
      await replay(
        'missions-list-store-down',
        route('GET /admin/sponsors/missions', { store: 'down' }),
        () => caught(() => admin(openService(downModels)).listMissions()),
      );

      const body = (over: Record<string, unknown> = {}) =>
        ({
          campaign_id: CAMPAIGN,
          title_th: '  Title TH ',
          cta_label_th: ' Shop now ',
          creative_url: ' https://cdn.example/c.webp ',
          destination_url: ' https://saas.example/signup ',
          multiplier: 2,
          ...over,
        }) as never;
      const create = (
        over: Record<string, unknown> = {},
        service?: SponsorService,
      ) =>
        caught(async () =>
          generated(await admin(service).createMission(body(over))),
        );
      const withCampaign = world(() => seedCampaign(CAMPAIGN));
      await replay(
        'missions-create-full',
        route('POST /admin/sponsors/missions', { optionals: 'present' }),
        () =>
          create({
            merchant_id: ' m-1 ',
            saas_app_id: ' s-1 ',
            title_en: ' Title ',
            description_th: ' Details TH ',
            sponsored_badge_required: false,
          }),
        withCampaign,
      );
      await replay(
        'missions-create-defaults',
        route('POST /admin/sponsors/missions', { optionals: 'absent' }),
        () => create(),
        withCampaign,
      );
      await replay(
        'missions-create-at-the-cap',
        route('POST /admin/sponsors/missions', { multiplier: 3 }),
        () => create({ multiplier: 3 }),
        withCampaign,
      );
      await replay(
        'missions-create-over-the-cap',
        route('POST /admin/sponsors/missions', { multiplier: 3.5 }),
        () => create({ multiplier: 3.5 }),
        withCampaign,
      );
      await replay(
        'missions-create-partner-link',
        route('POST /admin/sponsors/missions', { destination: 'partner link' }),
        () => create({ destination_url: 'https://invl.me/abc123' }),
        withCampaign,
      );
      await replay(
        'missions-create-invalid-campaign-id',
        route('POST /admin/sponsors/missions', { campaign_id: 'nope' }),
        () => create({ campaign_id: 'nope' }),
        withCampaign,
      );
      await replay(
        'missions-create-campaign-missing',
        route('POST /admin/sponsors/missions', { campaign_id: GONE }),
        () => create({ campaign_id: GONE }),
        withCampaign,
      );
      await replay(
        'missions-create-no-title',
        route('POST /admin/sponsors/missions', { title_th: 'absent' }),
        () => create({ title_th: undefined }),
        withCampaign,
      );
      await replay(
        'missions-create-campaign-read-down',
        route('POST /admin/sponsors/missions', { store: 'down' }),
        () => create({}, openService({ campaigns: downModels.campaigns })),
        withCampaign,
      );
      await replay(
        'missions-create-write-down',
        route('POST /admin/sponsors/missions', { store: 'readonly' }),
        () => create({}, openService({ missions: readonlyModels.missions })),
        withCampaign,
      );

      const withMission = (over: Record<string, unknown> = {}) =>
        world(
          () => seedCampaign(CAMPAIGN, { status: 'paid' }),
          () => seedMission(MISSION, over),
        );
      const approve = (hex: string, service?: SponsorService) =>
        caught(() => admin(service).approveMission(hex));
      await replay(
        'mission-approve',
        route('POST /admin/sponsors/missions/:id/approve'),
        () => approve(MISSION),
        withMission({ status: 'draft' }),
      );
      await replay(
        'mission-approve-invalid-id',
        route('POST /admin/sponsors/missions/:id/approve', { id: 'nope' }),
        () => approve('nope'),
        withMission({ status: 'draft' }),
      );
      await replay(
        'mission-approve-missing',
        route('POST /admin/sponsors/missions/:id/approve', { id: GONE }),
        () => approve(GONE),
        withMission({ status: 'draft' }),
      );
      await replay(
        'mission-approve-bad-transition',
        route('POST /admin/sponsors/missions/:id/approve', { from: 'live' }),
        () => approve(MISSION),
        withMission({ status: 'live' }),
      );
      await replay(
        'mission-approve-read-down',
        route('POST /admin/sponsors/missions/:id/approve', { store: 'down' }),
        () => approve(MISSION, openService({ missions: downModels.missions })),
        withMission({ status: 'draft' }),
      );
      await replay(
        'mission-approve-write-down',
        route('POST /admin/sponsors/missions/:id/approve', {
          store: 'readonly',
        }),
        () =>
          approve(MISSION, openService({ missions: readonlyModels.missions })),
        withMission({ status: 'draft' }),
      );
      await replay(
        'mission-approve-row-vanished',
        route('POST /admin/sponsors/missions/:id/approve', { race: 'deleted' }),
        () =>
          withSpy(
            vanishAfterFindById(models.missions as never, 'missions', MISSION),
            () => approve(MISSION),
          ),
        withMission({ status: 'draft' }),
      );
      await replay(
        'mission-pause',
        route('POST /admin/sponsors/missions/:id/pause'),
        () => caught(() => admin().pauseMission(MISSION)),
        withMission({ status: 'live' }),
      );
      await replay(
        'mission-pause-bad-transition',
        route('POST /admin/sponsors/missions/:id/pause', { from: 'draft' }),
        () => caught(() => admin().pauseMission(MISSION)),
        withMission({ status: 'draft' }),
      );
    });

    // ---- the live gate ----

    it('records going live, the unpaid exception and its audit', async () => {
      const superadmin = {
        user: { sub: 'admin-7', username: 'Kunanon', role: 'superadmin' },
      };
      const approver = {
        user: { sub: 'admin-8', username: 'Approver', role: 'approver' },
      };
      const live = (
        body: unknown,
        request: unknown = superadmin,
        hex: string = MISSION,
        service?: SponsorService,
      ) =>
        caught(() =>
          admin(service).goLive(hex, body as never, request as never),
        );
      const gate = (
        campaign: Record<string, unknown>,
        mission: Record<string, unknown> = {},
      ) =>
        world(
          () => seedCampaign(CAMPAIGN, campaign),
          () => seedMission(MISSION, mission),
        );
      const unpaid = { status: 'pending_payment' };
      const live2 = 'POST /admin/sponsors/missions/:id/live';

      await replay(
        'mission-live-paid-campaign',
        route(live2, { campaign: 'paid' }),
        () => live({}),
        gate({ status: 'paid' }),
      );
      await replay(
        'mission-live-from-paused',
        route(live2, { from: 'paused' }),
        () => live({}),
        gate({ status: 'live' }, { status: 'paused' }),
      );
      await replay(
        'mission-live-no-body',
        route(live2, { body: 'absent' }),
        () => live(undefined),
        gate({ status: 'paid' }),
      );
      await replay(
        'mission-live-unpaid-refused',
        route(live2, { campaign: 'pending_payment' }),
        () => live({}),
        gate(unpaid),
      );
      await replay(
        'mission-live-badge-not-required-refused',
        route(live2, { badge: false }),
        () => live({}),
        gate({ status: 'paid' }, { sponsored_badge_required: false }),
      );
      await replay(
        'mission-live-campaign-flag-allows-unpaid',
        route(live2, { campaign: 'exception flag already set' }),
        () => live({}),
        gate({ ...unpaid, slot_exception_unpaid_live: true }),
      );
      await replay(
        'mission-live-exception',
        route(live2, { exception: true }),
        () => live({ exception: true }),
        gate(unpaid),
      );
      await replay(
        'mission-live-exception-on-a-paid-campaign',
        route(live2, { exception: true, campaign: 'paid' }),
        () => live({ exception: true }),
        gate({ status: 'paid' }),
      );
      await replay(
        'mission-live-exception-already-flagged',
        route(live2, { exception: true, flag: 'already set' }),
        () => live({ exception: true }),
        gate({ ...unpaid, slot_exception_unpaid_live: true }),
      );
      await replay(
        'mission-live-exception-without-activity-service',
        route(live2, { exception: true, audit: 'no service' }),
        () =>
          live(
            { exception: true },
            superadmin,
            MISSION,
            openService({}, false),
          ),
        gate(unpaid),
      );
      await replay(
        'mission-live-exception-not-superadmin',
        route(live2, { exception: true, role: 'approver' }),
        () => live({ exception: true }, approver),
        gate(unpaid),
      );
      await replay(
        'mission-live-exception-no-identity',
        route(live2, { exception: true, user: 'absent' }),
        () => live({ exception: true }, {}),
        gate(unpaid),
      );
      await replay(
        'mission-live-exception-audit-fails',
        route(live2, { exception: true, audit: 'store down' }),
        () => live({ exception: true }),
        async () => {
          await gate(unpaid)();
          auditFails = true;
        },
      );
      await replay(
        'mission-live-exception-campaign-write-down',
        route(live2, { exception: true, store: 'campaigns readonly' }),
        () =>
          live(
            { exception: true },
            superadmin,
            MISSION,
            openService({ campaigns: readonlyModels.campaigns }),
          ),
        gate(unpaid),
      );
      await replay(
        'mission-live-exception-mission-write-down',
        route(live2, { exception: true, store: 'missions readonly' }),
        () =>
          live(
            { exception: true },
            superadmin,
            MISSION,
            openService({ missions: readonlyModels.missions }),
          ),
        gate(unpaid),
      );
      await replay(
        'mission-live-mission-write-down',
        route(live2, { store: 'missions readonly' }),
        () =>
          live(
            {},
            superadmin,
            MISSION,
            openService({ missions: readonlyModels.missions }),
          ),
        gate({ status: 'paid' }),
      );
      await replay(
        'mission-live-invalid-id',
        route(live2, { id: 'nope' }),
        () => live({}, superadmin, 'nope'),
        gate({ status: 'paid' }),
      );
      await replay(
        'mission-live-missing',
        route(live2, { id: GONE }),
        () => live({}, superadmin, GONE),
        gate({ status: 'paid' }),
      );
      await replay(
        'mission-live-bad-transition',
        route(live2, { from: 'ended' }),
        () => live({}),
        gate({ status: 'paid' }, { status: 'ended' }),
      );
      await replay(
        'mission-live-campaign-missing',
        route(live2, { campaign: 'gone' }),
        () => live({}),
        gate({ status: 'paid' }, { campaign_id: oid(GONE) }),
      );
      await replay(
        'mission-live-mission-read-down',
        route(live2, { store: 'down' }),
        () =>
          live(
            {},
            superadmin,
            MISSION,
            openService({ missions: downModels.missions }),
          ),
        gate({ status: 'paid' }),
      );
      await replay(
        'mission-live-campaign-read-down',
        route(live2, { store: 'campaigns down' }),
        () =>
          live(
            {},
            superadmin,
            MISSION,
            openService({ campaigns: downModels.campaigns }),
          ),
        gate({ status: 'paid' }),
      );
    });

    // ---- links ----

    it('records the sponsor link routes', async () => {
      const withMission = (campaign: Record<string, unknown> = {}) =>
        world(
          () => seedCampaign(CAMPAIGN, campaign),
          () => seedMission(MISSION, { status: 'live' }),
        );
      const create = (
        input: Record<string, unknown>,
        service?: SponsorService,
      ) =>
        caught(async () =>
          generated(
            await admin(service).createLink({
              mission_id: MISSION,
              destination_kind: 'saas_redirect',
              ...input,
            } as never),
          ),
        );
      const post = 'POST /admin/sponsors/links';
      await replay(
        'link-create-saas-network-from-campaign',
        route(post, { kind: 'saas_redirect', network: 'from campaign' }),
        () => create({}),
        withMission({ source: 'involve' }),
      );
      await replay(
        'link-create-wrap-explicit-network',
        route(post, { kind: 'affiliate_wrap', network: ' Optimise ' }),
        () =>
          create({
            destination_kind: 'affiliate_wrap',
            affiliate_network: ' Optimise ',
          }),
        withMission({ source: 'involve' }),
      );
      await replay(
        'link-create-saas-without-network',
        route(post, { kind: 'saas_redirect', network: 'none' }),
        () => create({}),
        withMission(),
      );
      await replay(
        'link-create-saas-unknown-network',
        route(post, { kind: 'saas_redirect', network: 'unknown' }),
        () => create({ affiliate_network: 'Mystery' }),
        withMission(),
      );
      await replay(
        'link-create-wrap-unknown-network',
        route(post, { kind: 'affiliate_wrap', network: 'unknown' }),
        () =>
          create({
            destination_kind: 'affiliate_wrap',
            affiliate_network: 'mystery',
          }),
        withMission({ source: 'involve' }),
      );
      await replay(
        'link-create-wrap-without-network',
        route(post, { kind: 'affiliate_wrap', network: 'none' }),
        () => create({ destination_kind: 'affiliate_wrap' }),
        withMission(),
      );
      await replay(
        'link-create-bad-kind',
        route(post, { kind: 'bogus' }),
        () => create({ destination_kind: 'bogus' }),
        withMission({ source: 'involve' }),
      );
      await replay(
        'link-create-invalid-mission-id',
        route(post, { mission_id: 'nope' }),
        () => create({ mission_id: 'nope' }),
        withMission(),
      );
      await replay(
        'link-create-mission-missing',
        route(post, { mission_id: GONE }),
        () => create({ mission_id: GONE }),
        withMission(),
      );
      await replay(
        'link-create-campaign-missing',
        route(post, { campaign: 'gone' }),
        () => create({}),
        world(() => seedMission(MISSION, { campaign_id: oid(GONE) })),
      );
      await replay(
        'link-create-code-taken',
        route(post, { code: 'taken' }),
        () => create({}),
        world(
          () => seedCampaign(CAMPAIGN, { source: 'involve' }),
          () => seedMission(MISSION, { status: 'live' }),
          () => seedLink(LINK, { code: 'YmJiYmJiYmJi' }),
        ),
      );
      await replay(
        'link-create-mission-read-down',
        route(post, { store: 'missions down' }),
        () => create({}, openService({ missions: downModels.missions })),
        withMission(),
      );
      await replay(
        'link-create-campaign-read-down',
        route(post, { store: 'campaigns down' }),
        () => create({}, openService({ campaigns: downModels.campaigns })),
        withMission(),
      );
      await replay(
        'link-create-write-down',
        route(post, { store: 'readonly' }),
        () => create({}, openService({ links: readonlyModels.links })),
        withMission({ source: 'involve' }),
      );

      const revoke = (hex: string, service?: SponsorService) =>
        caught(() => admin(service).revokeLink(hex));
      const withLink = (over: Record<string, unknown> = {}) =>
        world(() => seedLink(LINK, over));
      const path = 'POST /admin/sponsors/links/:id/revoke';
      await replay('link-revoke', route(path), () => revoke(LINK), withLink());
      await replay(
        'link-revoke-twice',
        route(path, { already: 'inactive' }),
        () => revoke(LINK),
        withLink({ is_active: false }),
      );
      await replay(
        'link-revoke-invalid-id',
        route(path, { id: 'nope' }),
        () => revoke('nope'),
        withLink(),
      );
      await replay(
        'link-revoke-missing',
        route(path, { id: GONE }),
        () => revoke(GONE),
        withLink(),
      );
      await replay(
        'link-revoke-read-down',
        route(path, { store: 'down' }),
        () => revoke(LINK, openService({ links: downModels.links })),
        withLink(),
      );
      await replay(
        'link-revoke-write-down',
        route(path, { store: 'readonly' }),
        () => revoke(LINK, openService({ links: readonlyModels.links })),
        withLink(),
      );
      await replay(
        'link-revoke-row-vanished',
        route(path, { race: 'deleted' }),
        () =>
          withSpy(
            vanishAfterFindById(models.links as never, 'links', LINK),
            () => revoke(LINK),
          ),
        withLink(),
      );
      await replay(
        'link-revoke-twice-row-vanished',
        route(path, { race: 'deleted', already: 'inactive' }),
        () =>
          withSpy(
            vanishAfterFindById(models.links as never, 'links', LINK),
            () => revoke(LINK),
          ),
        withLink({ is_active: false }),
      );
    });

    // ---- events ----

    it('records the attribution event list', async () => {
      const list = (limit: string | undefined, service?: SponsorService) =>
        caught(() => admin(service).listEvents(limit));
      const route2 = 'GET /admin/sponsors/events';
      const withEvents = world(
        () =>
          seedEvent(id('f1'), {
            click_id: 'clk_old',
            occurred_at: day(1),
            received_at: day(1),
          }),
        () =>
          seedEvent(id('f2'), {
            type: 'confirm',
            conversion_id: 'conv-1',
            gmv_satang: 100000,
            billable: true,
            billable_reason: 'confirmed',
            click_id: 'clk_mid',
            occurred_at: day(5),
            received_at: day(5),
            meta_json: { note: 'kept', nested: { deep: id('f9') } },
          }),
        () =>
          seedEvent(id('f3'), {
            type: 'track',
            click_id: 'clk_new',
            occurred_at: day(9),
            received_at: day(9),
            user_id_internal: undefined,
            user_ref: undefined,
          }),
      );
      await replay(
        'events-list-default',
        route(route2, { limit: 'absent' }),
        () => list(undefined),
        withEvents,
      );
      await replay(
        'events-list-limit-two-of-three',
        route(route2, { limit: '2' }),
        () => list('2'),
        withEvents,
      );
      await replay(
        'events-list-limit-zero',
        route(route2, { limit: '0' }),
        () => list('0'),
        withEvents,
      );
      await replay(
        'events-list-limit-negative',
        route(route2, { limit: '-5' }),
        () => list('-5'),
        withEvents,
      );
      await replay(
        'events-list-limit-above-the-cap',
        route(route2, { limit: '9999' }),
        () => list('9999'),
        withEvents,
      );
      await replay(
        'events-list-limit-at-the-cap',
        route(route2, { limit: '500' }),
        () => list('500'),
        withEvents,
      );
      await replay(
        'events-list-limit-not-a-number',
        route(route2, { limit: 'abc' }),
        () => list('abc'),
        withEvents,
      );
      await replay(
        'events-list-empty',
        route(route2, { rows: 0 }),
        () => list(undefined),
        reset,
      );
      await replay(
        'events-list-store-down',
        route(route2, { store: 'down' }),
        () => list(undefined, openService({ events: downModels.events })),
        withEvents,
      );
    });

    // ---- invoices ----

    it('records the sponsor invoice routes', async () => {
      await replay(
        'invoices-list',
        route('GET /admin/sponsors/invoices'),
        () => caught(() => admin().listInvoices()),
        world(
          () =>
            seedInvoice(INVOICE_SLOT, { createdAt: day(4), updatedAt: day(4) }),
          () =>
            seedInvoice(INVOICE_CPA, {
              kind: 'cpa',
              status: 'issued',
              vat_satang: undefined,
              signed_off_by: 'admin-7',
              signed_off_at: day(8),
              csv_brand_path: 'sponsor/month-close/c/brand.csv',
              csv_internal_path: 'sponsor/month-close/c/internal.csv',
              createdAt: day(9),
              updatedAt: day(9),
            }),
          () =>
            seedInvoice(id('e3'), {
              promptpay_ref: 'PP-1',
              status: 'paid',
              createdAt: day(2),
              updatedAt: day(2),
            }),
        ),
      );
      await replay(
        'invoices-list-store-down',
        route('GET /admin/sponsors/invoices', { store: 'down' }),
        () => caught(() => admin(openService(downModels)).listInvoices()),
      );

      const slot = (
        over: Record<string, unknown> = {},
        service?: SponsorService,
      ) =>
        caught(async () =>
          generated(
            await admin(service).createInvoice({
              campaign_id: CAMPAIGN,
              amount_satang: 500000,
              prepared_by: ' kong ',
              ...over,
            } as never),
          ),
        );
      const cpa = (
        over: Record<string, unknown> = {},
        service?: SponsorService,
      ) =>
        caught(async () =>
          generated(
            await admin(service).createCpaInvoice({
              campaign_id: CAMPAIGN,
              amount_satang: 123400,
              prepared_by: ' kong ',
              ...over,
            } as never),
          ),
        );
      const withCampaign = world(() => seedCampaign(CAMPAIGN));
      const postSlot = 'POST /admin/sponsors/invoices';
      const postCpa = 'POST /admin/sponsors/invoices/cpa';
      await replay(
        'invoice-create-slot-full',
        route(postSlot, { optionals: 'present' }),
        () => slot({ vat_satang: 35000, promptpay_ref: ' PP-9 ' }),
        withCampaign,
      );
      await replay(
        'invoice-create-slot-minimal',
        route(postSlot, { optionals: 'absent', amount_satang: 0 }),
        () => slot({ amount_satang: 0 }),
        withCampaign,
      );
      await replay(
        'invoice-create-slot-negative-amount',
        route(postSlot, { amount_satang: -1 }),
        () => slot({ amount_satang: -1 }),
        withCampaign,
      );
      await replay(
        'invoice-create-slot-fractional-amount',
        route(postSlot, { amount_satang: 1.5 }),
        () => slot({ amount_satang: 1.5 }),
        withCampaign,
      );
      await replay(
        'invoice-create-slot-invalid-campaign-id',
        route(postSlot, { campaign_id: 'nope' }),
        () => slot({ campaign_id: 'nope' }),
        withCampaign,
      );
      await replay(
        'invoice-create-slot-campaign-missing',
        route(postSlot, { campaign_id: GONE }),
        () => slot({ campaign_id: GONE }),
        withCampaign,
      );
      await replay(
        'invoice-create-slot-no-preparer',
        route(postSlot, { prepared_by: 'absent' }),
        () => slot({ prepared_by: undefined }),
        withCampaign,
      );
      await replay(
        'invoice-create-slot-campaign-read-down',
        route(postSlot, { store: 'campaigns down' }),
        () => slot({}, openService({ campaigns: downModels.campaigns })),
        withCampaign,
      );
      await replay(
        'invoice-create-slot-write-down',
        route(postSlot, { store: 'readonly' }),
        () => slot({}, openService({ invoices: readonlyModels.invoices })),
        withCampaign,
      );
      await replay(
        'invoice-create-cpa',
        route(postCpa),
        () => cpa({ vat_satang: 8638 }),
        withCampaign,
      );
      await replay(
        'invoice-create-cpa-negative-amount',
        route(postCpa, { amount_satang: -1 }),
        () => cpa({ amount_satang: -1 }),
        withCampaign,
      );
      await replay(
        'invoice-create-cpa-invalid-campaign-id',
        route(postCpa, { campaign_id: 'nope' }),
        () => cpa({ campaign_id: 'nope' }),
        withCampaign,
      );
      await replay(
        'invoice-create-cpa-campaign-missing',
        route(postCpa, { campaign_id: GONE }),
        () => cpa({ campaign_id: GONE }),
        withCampaign,
      );
      await replay(
        'invoice-create-cpa-write-down',
        route(postCpa, { store: 'readonly' }),
        () => cpa({}, openService({ invoices: readonlyModels.invoices })),
        withCampaign,
      );

      const markPaid = (hex: string, service?: SponsorService) =>
        caught(() => admin(service).markInvoicePaid(hex));
      const withInvoice = (
        invoice: Record<string, unknown> = {},
        campaign: Record<string, unknown> = {},
      ) =>
        world(
          () => seedCampaign(CAMPAIGN, campaign),
          () => seedInvoice(INVOICE_SLOT, invoice),
        );
      const pay = 'POST /admin/sponsors/invoices/:id/mark-paid';
      await replay(
        'invoice-paid-slot-moves-the-campaign',
        route(pay, { kind: 'slot' }),
        () => markPaid(INVOICE_SLOT),
        withInvoice(),
      );
      await replay(
        'invoice-paid-slot-campaign-not-pending',
        route(pay, { kind: 'slot', campaign: 'draft' }),
        () => markPaid(INVOICE_SLOT),
        withInvoice({}, { status: 'draft' }),
      );
      await replay(
        'invoice-paid-slot-campaign-missing',
        route(pay, { kind: 'slot', campaign: 'gone' }),
        () => markPaid(INVOICE_SLOT),
        world(() => seedInvoice(INVOICE_SLOT, { campaign_id: oid(GONE) })),
      );
      await replay(
        'invoice-paid-already-paid',
        route(pay, { status: 'paid' }),
        () => markPaid(INVOICE_SLOT),
        withInvoice({ status: 'paid' }),
      );
      await replay(
        'invoice-paid-cpa-not-issued',
        route(pay, { kind: 'cpa', status: 'pending_signoff' }),
        () => markPaid(INVOICE_SLOT),
        withInvoice({ kind: 'cpa', status: 'pending_signoff' }),
      );
      await replay(
        'invoice-paid-cpa-issued',
        route(pay, { kind: 'cpa', status: 'issued' }),
        () => markPaid(INVOICE_SLOT),
        withInvoice({ kind: 'cpa', status: 'issued' }),
      );
      await replay(
        'invoice-paid-void',
        route(pay, { status: 'void' }),
        () => markPaid(INVOICE_SLOT),
        withInvoice({ status: 'void' }),
      );
      await replay(
        'invoice-paid-invalid-id',
        route(pay, { id: 'nope' }),
        () => markPaid('nope'),
        withInvoice(),
      );
      await replay(
        'invoice-paid-missing',
        route(pay, { id: GONE }),
        () => markPaid(GONE),
        withInvoice(),
      );
      await replay(
        'invoice-paid-read-down',
        route(pay, { store: 'invoices down' }),
        () =>
          markPaid(
            INVOICE_SLOT,
            openService({ invoices: downModels.invoices }),
          ),
        withInvoice(),
      );
      await replay(
        'invoice-paid-invoice-write-down',
        route(pay, { store: 'invoices readonly' }),
        () =>
          markPaid(
            INVOICE_SLOT,
            openService({ invoices: readonlyModels.invoices }),
          ),
        withInvoice(),
      );
      await replay(
        'invoice-paid-campaign-read-down',
        route(pay, { store: 'campaigns down' }),
        () =>
          markPaid(
            INVOICE_SLOT,
            openService({ campaigns: downModels.campaigns }),
          ),
        withInvoice(),
      );
      await replay(
        'invoice-paid-campaign-write-down',
        route(pay, { store: 'campaigns readonly' }),
        () =>
          markPaid(
            INVOICE_SLOT,
            openService({ campaigns: readonlyModels.campaigns }),
          ),
        withInvoice(),
      );
      await replay(
        'invoice-paid-row-vanished',
        route(pay, { race: 'deleted' }),
        () =>
          withSpy(
            vanishAfterFindById(
              models.invoices as never,
              'invoices',
              INVOICE_SLOT,
            ),
            () => markPaid(INVOICE_SLOT),
          ),
        withInvoice(),
      );

      // The campaign route that also marks the slot invoice paid.
      const slotPaid = (
        hex: string,
        body?: { promptpay_ref?: string },
        service?: SponsorService,
      ) => caught(() => admin(service).markSlotPaid(hex, body));
      const slotRoute = 'POST /admin/sponsors/campaigns/:id/mark-slot-paid';
      const withSlot = (
        invoice: Record<string, unknown> | null = {},
        campaign: Record<string, unknown> = {},
      ) =>
        world(
          () => seedCampaign(CAMPAIGN, campaign),
          async () => {
            if (invoice) await seedInvoice(INVOICE_SLOT, invoice);
          },
        );
      await replay(
        'slot-paid-with-invoice-and-ref',
        route(slotRoute, { ref: ' PP-1 ' }),
        () => slotPaid(CAMPAIGN, { promptpay_ref: ' PP-1 ' }),
        withSlot(),
      );
      await replay(
        'slot-paid-with-invoice-no-body',
        route(slotRoute, { body: 'absent' }),
        () => slotPaid(CAMPAIGN, undefined),
        withSlot(),
      );
      await replay(
        'slot-paid-with-invoice-blank-ref',
        route(slotRoute, { ref: '' }),
        () => slotPaid(CAMPAIGN, { promptpay_ref: '' }),
        withSlot(),
      );
      await replay(
        'slot-paid-no-invoice',
        route(slotRoute, { invoice: 'none' }),
        () => slotPaid(CAMPAIGN, {}),
        withSlot(null),
      );
      await replay(
        'slot-paid-invoice-already-paid',
        route(slotRoute, { invoice: 'paid' }),
        () => slotPaid(CAMPAIGN, { promptpay_ref: 'PP-2' }),
        withSlot({ status: 'paid', promptpay_ref: 'PP-OLD' }),
      );
      await replay(
        'slot-paid-invoice-void',
        route(slotRoute, { invoice: 'void' }),
        () => slotPaid(CAMPAIGN, {}),
        withSlot({ status: 'void' }),
      );
      await replay(
        'slot-paid-newest-slot-invoice-only',
        route(slotRoute, { invoices: 'several' }),
        () => slotPaid(CAMPAIGN, {}),
        world(
          () => seedCampaign(CAMPAIGN),
          () => seedInvoice(id('e4'), { createdAt: day(1), updatedAt: day(1) }),
          () =>
            seedInvoice(INVOICE_SLOT, { createdAt: day(6), updatedAt: day(6) }),
          () => seedInvoice(id('e5'), { createdAt: day(3), updatedAt: day(3) }),
          () =>
            seedInvoice(id('e6'), {
              kind: 'cpa',
              createdAt: day(9),
              updatedAt: day(9),
            }),
          () =>
            seedInvoice(id('e7'), {
              campaign_id: oid(CAMPAIGN_OTHER),
              createdAt: day(10),
              updatedAt: day(10),
            }),
        ),
      );
      await replay(
        'slot-paid-bad-campaign-transition',
        route(slotRoute, { from: 'draft' }),
        () => slotPaid(CAMPAIGN, {}),
        withSlot({}, { status: 'draft' }),
      );
      await replay(
        'slot-paid-invalid-id',
        route(slotRoute, { id: 'nope' }),
        () => slotPaid('nope', {}),
        withSlot(),
      );
      await replay(
        'slot-paid-missing',
        route(slotRoute, { id: GONE }),
        () => slotPaid(GONE, {}),
        withSlot(),
      );
      await replay(
        'slot-paid-campaign-read-down',
        route(slotRoute, { store: 'campaigns down' }),
        () =>
          slotPaid(
            CAMPAIGN,
            {},
            openService({ campaigns: downModels.campaigns }),
          ),
        withSlot(),
      );
      await replay(
        'slot-paid-campaign-write-down',
        route(slotRoute, { store: 'campaigns readonly' }),
        () =>
          slotPaid(
            CAMPAIGN,
            {},
            openService({ campaigns: readonlyModels.campaigns }),
          ),
        withSlot(),
      );
      await replay(
        'slot-paid-invoice-read-down',
        route(slotRoute, { store: 'invoices down' }),
        () =>
          slotPaid(
            CAMPAIGN,
            {},
            openService({ invoices: downModels.invoices }),
          ),
        withSlot(),
      );
      await replay(
        'slot-paid-invoice-write-down',
        route(slotRoute, { store: 'invoices readonly' }),
        () =>
          slotPaid(
            CAMPAIGN,
            {},
            openService({ invoices: readonlyModels.invoices }),
          ),
        withSlot(),
      );
      await replay(
        'slot-paid-invoice-vanished',
        route(slotRoute, { race: 'invoice deleted' }),
        () =>
          withSpy(
            vanishAfterFindOne(
              models.invoices as never,
              'invoices',
              INVOICE_SLOT,
            ),
            () => slotPaid(CAMPAIGN, {}),
          ),
        withSlot(),
      );
    });

    // ---- month-close CSV, submit for sign-off and sign-off ----

    it('records the month-close CSVs, the submit and the sign-off', async () => {
      const csvRoute = 'GET /admin/sponsors/campaigns/:id/month-close.csv';
      const csvInternal =
        'GET /admin/sponsors/campaigns/:id/month-close-internal.csv';
      const csv = (
        which: 'brand' | 'internal',
        hex: string,
        service?: SponsorService,
      ) =>
        caught(async () => {
          const out: { headers: Array<[string, string]>; body?: string } = {
            headers: [],
          };
          const res = {
            setHeader: (name: string, value: string) =>
              out.headers.push([name, value]),
            send: (text: string) => {
              out.body = text;
            },
          };
          const controller = admin(service);
          if (which === 'brand') {
            await controller.brandMonthCloseCsv(hex, res as never);
          } else {
            await controller.internalMonthCloseCsv(hex, res as never);
          }
          return out;
        });
      const seedMonth = (campaign: Record<string, unknown> = {}) =>
        world(
          () => seedCampaign(CAMPAIGN, campaign),
          () => seedCampaign(CAMPAIGN_OTHER, { quest_id: 'quest-other' }),
          ...monthEvents(),
        );
      const monthEvents = () => {
        const at = (n: number) => ({
          occurred_at: day(n),
          received_at: day(n),
        });
        const event =
          (hex: string, over: Record<string, unknown>): (() => Promise<void>) =>
          () =>
            seedEvent(hex, over);
        return [
          event(id('f1'), { type: 'click', ...at(1) }),
          event(id('f2'), { type: 'click', ...at(2) }),
          event(id('f3'), { type: 'click', ...at(3) }),
          event(id('f4'), { type: 'track', ...at(4) }),
          event(id('f5'), { type: 'track', ...at(4) }),
          event(id('f6'), {
            type: 'confirm',
            gmv_satang: 100000,
            billable: true,
            ...at(5),
          }),
          event(id('f7'), {
            type: 'confirm',
            gmv_satang: 50500,
            billable: true,
            ...at(6),
          }),
          event(id('f8'), {
            type: 'confirm',
            gmv_satang: 999,
            billable: true,
            sandbox: true,
            ...at(7),
          }),
          event(id('f9'), {
            type: 'confirm',
            gmv_satang: 'not-a-number',
            billable: false,
            ...at(7),
          }),
          event(id('fa'), { type: 'reject', ...at(8) }),
          event(id('fb'), {
            type: 'click',
            mission_id: oid(MISSION_LIVE),
            quest_id: undefined,
            ...at(9),
          }),
          // Another campaign's events are not read.
          event(id('fc'), {
            type: 'confirm',
            sponsor_campaign_id: oid(CAMPAIGN_OTHER),
            gmv_satang: 777777,
            billable: true,
            ...at(9),
          }),
        ];
      };
      await replay(
        'month-close-brand',
        route(csvRoute),
        () => csv('brand', CAMPAIGN),
        seedMonth(),
      );
      await replay(
        'month-close-internal',
        route(csvInternal),
        () => csv('internal', CAMPAIGN),
        seedMonth(),
      );
      await replay(
        'month-close-brand-percent-of-gmv',
        route(csvRoute, { cpa_type: 'percent_gmv' }),
        () => csv('brand', CAMPAIGN),
        seedMonth({
          cpa_type: 'percent_gmv',
          cpa_value_satang: undefined,
          cpa_percent_bps: 1500,
        }),
      );
      await replay(
        'month-close-internal-percent-of-gmv',
        route(csvInternal, { cpa_type: 'percent_gmv' }),
        () => csv('internal', CAMPAIGN),
        seedMonth({
          cpa_type: 'percent_gmv',
          cpa_value_satang: undefined,
          cpa_percent_bps: 1500,
        }),
      );
      await replay(
        'month-close-brand-no-events',
        route(csvRoute, { events: 0 }),
        () => csv('brand', CAMPAIGN),
        world(() => seedCampaign(CAMPAIGN)),
      );
      await replay(
        'month-close-brand-invalid-id',
        route(csvRoute, { id: 'nope' }),
        () => csv('brand', 'nope'),
        seedMonth(),
      );
      await replay(
        'month-close-brand-campaign-missing',
        route(csvRoute, { id: GONE }),
        () => csv('brand', GONE),
        seedMonth(),
      );
      await replay(
        'month-close-internal-campaign-missing',
        route(csvInternal, { id: GONE }),
        () => csv('internal', GONE),
        seedMonth(),
      );
      await replay(
        'month-close-brand-campaign-read-down',
        route(csvRoute, { store: 'campaigns down' }),
        () =>
          csv(
            'brand',
            CAMPAIGN,
            openService({ campaigns: downModels.campaigns }),
          ),
        seedMonth(),
      );
      await replay(
        'month-close-brand-events-read-down',
        route(csvRoute, { store: 'events down' }),
        () =>
          csv('brand', CAMPAIGN, openService({ events: downModels.events })),
        seedMonth(),
      );
      await replay(
        'month-close-internal-events-read-down',
        route(csvInternal, { store: 'events down' }),
        () =>
          csv('internal', CAMPAIGN, openService({ events: downModels.events })),
        seedMonth(),
      );

      const submit = (hex: string, service?: SponsorService) =>
        caught(() => admin(service).submitInvoiceForSignoff(hex));
      const submitRoute = 'POST /admin/sponsors/invoices/:id/submit-signoff';
      const withCpa = (
        invoice: Record<string, unknown> = {},
        campaign: Record<string, unknown> = {},
      ) =>
        world(
          () => seedCampaign(CAMPAIGN, campaign),
          () => seedEvent(id('f1'), { type: 'click' }),
          () =>
            seedEvent(id('f2'), {
              type: 'confirm',
              gmv_satang: 100000,
              billable: true,
            }),
          () => seedInvoice(INVOICE_CPA, { kind: 'cpa', ...invoice }),
        );
      await replay(
        'invoice-submit-signoff',
        route(submitRoute),
        () => submit(INVOICE_CPA),
        withCpa(),
      );
      await replay(
        'invoice-submit-signoff-not-cpa',
        route(submitRoute, { kind: 'slot' }),
        () => submit(INVOICE_CPA),
        withCpa({ kind: 'slot' }),
      );
      await replay(
        'invoice-submit-signoff-bad-transition',
        route(submitRoute, { from: 'issued' }),
        () => submit(INVOICE_CPA),
        withCpa({ status: 'issued' }),
      );
      await replay(
        'invoice-submit-signoff-already-pending',
        route(submitRoute, { from: 'pending_signoff' }),
        () => submit(INVOICE_CPA),
        withCpa({ status: 'pending_signoff' }),
      );
      await replay(
        'invoice-submit-signoff-campaign-missing',
        route(submitRoute, { campaign: 'gone' }),
        () => submit(INVOICE_CPA),
        world(() =>
          seedInvoice(INVOICE_CPA, { kind: 'cpa', campaign_id: oid(GONE) }),
        ),
      );
      await replay(
        'invoice-submit-signoff-invalid-id',
        route(submitRoute, { id: 'nope' }),
        () => submit('nope'),
        withCpa(),
      );
      await replay(
        'invoice-submit-signoff-missing',
        route(submitRoute, { id: GONE }),
        () => submit(GONE),
        withCpa(),
      );
      await replay(
        'invoice-submit-signoff-invoice-read-down',
        route(submitRoute, { store: 'invoices down' }),
        () =>
          submit(INVOICE_CPA, openService({ invoices: downModels.invoices })),
        withCpa(),
      );
      await replay(
        'invoice-submit-signoff-campaign-read-down',
        route(submitRoute, { store: 'campaigns down' }),
        () =>
          submit(INVOICE_CPA, openService({ campaigns: downModels.campaigns })),
        withCpa(),
      );
      await replay(
        'invoice-submit-signoff-events-read-down',
        route(submitRoute, { store: 'events down' }),
        () => submit(INVOICE_CPA, openService({ events: downModels.events })),
        withCpa(),
      );
      await replay(
        'invoice-submit-signoff-write-down',
        route(submitRoute, { store: 'invoices readonly' }),
        () =>
          submit(
            INVOICE_CPA,
            openService({ invoices: readonlyModels.invoices }),
          ),
        withCpa(),
      );
      await replay(
        'invoice-submit-signoff-row-vanished',
        route(submitRoute, { race: 'deleted' }),
        () =>
          withSpy(
            vanishAfterFindById(
              models.invoices as never,
              'invoices',
              INVOICE_CPA,
            ),
            () => submit(INVOICE_CPA),
          ),
        withCpa(),
      );

      const superadmin = {
        user: { sub: 'admin-7', username: 'Kunanonjarat', role: 'superadmin' },
      };
      const signOff = (
        hex: string,
        request: unknown = superadmin,
        service?: SponsorService,
      ) => caught(() => admin(service).signOffInvoice(hex, request as never));
      const signRoute = 'POST /admin/sponsors/invoices/:id/signoff';
      const withPending = (over: Record<string, unknown> = {}) =>
        world(() =>
          seedInvoice(INVOICE_CPA, {
            kind: 'cpa',
            status: 'pending_signoff',
            csv_brand_path: 'sponsor/month-close/c/brand.csv',
            csv_internal_path: 'sponsor/month-close/c/internal.csv',
            ...over,
          }),
        );
      await replay(
        'invoice-signoff',
        route(signRoute),
        () => signOff(INVOICE_CPA),
        withPending(),
      );
      await replay(
        'invoice-signoff-not-cpa',
        route(signRoute, { kind: 'slot' }),
        () => signOff(INVOICE_CPA),
        withPending({ kind: 'slot' }),
      );
      await replay(
        'invoice-signoff-bad-transition',
        route(signRoute, { from: 'draft' }),
        () => signOff(INVOICE_CPA),
        withPending({ status: 'draft' }),
      );
      await replay(
        'invoice-signoff-csv-not-submitted',
        route(signRoute, { csv: 'absent' }),
        () => signOff(INVOICE_CPA),
        withPending({
          csv_brand_path: undefined,
          csv_internal_path: undefined,
        }),
      );
      await replay(
        'invoice-signoff-one-csv-path-missing',
        route(signRoute, { csv: 'internal absent' }),
        () => signOff(INVOICE_CPA),
        withPending({ csv_internal_path: undefined }),
      );
      await replay(
        'invoice-signoff-no-identity',
        route(signRoute, { user: 'absent' }),
        () => signOff(INVOICE_CPA, {}),
        withPending(),
      );
      await replay(
        'invoice-signoff-invalid-id',
        route(signRoute, { id: 'nope' }),
        () => signOff('nope'),
        withPending(),
      );
      await replay(
        'invoice-signoff-missing',
        route(signRoute, { id: GONE }),
        () => signOff(GONE),
        withPending(),
      );
      await replay(
        'invoice-signoff-read-down',
        route(signRoute, { store: 'down' }),
        () =>
          signOff(
            INVOICE_CPA,
            superadmin,
            openService({ invoices: downModels.invoices }),
          ),
        withPending(),
      );
      await replay(
        'invoice-signoff-write-down',
        route(signRoute, { store: 'readonly' }),
        () =>
          signOff(
            INVOICE_CPA,
            superadmin,
            openService({ invoices: readonlyModels.invoices }),
          ),
        withPending(),
      );
      await replay(
        'invoice-signoff-row-vanished',
        route(signRoute, { race: 'deleted' }),
        () =>
          withSpy(
            vanishAfterFindById(
              models.invoices as never,
              'invoices',
              INVOICE_CPA,
            ),
            () => signOff(INVOICE_CPA),
          ),
        withPending(),
      );
    });

    // ---- the public live Quest-board feed ----

    it('records the live Quest-board feed', async () => {
      const feed = (service?: SponsorService) =>
        caught(() => board(service).listLive());
      const liveRoute = 'GET /sponsor/missions/live';
      const mission = (hex: string, over: Record<string, unknown> = {}) =>
        seedMission(hex, { status: 'live', ...over });
      const seedFeed = world(
        () => mission(id('b1'), { updatedAt: day(8), title_en: undefined }),
        () => mission(id('b2'), { updatedAt: day(9) }),
        () =>
          mission(id('b3'), {
            updatedAt: day(5),
            sponsored_badge_required: false,
          }),
        () => mission(id('b4'), { updatedAt: day(6), status: 'paused' }),
        () => mission(id('b5'), { updatedAt: day(7), placement: 'sidebar' }),
        () => mission(id('b6'), { updatedAt: day(4) }),
        () => mission(id('b7'), { updatedAt: day(3) }),
        // b1 has one active link, b2 has two (the first stored wins) and one
        // inactive, b3 and b4 have links the feed never asks for, b6 has only
        // an inactive link, b7 has none.
        () => seedLink(id('d1'), { mission_id: oid(id('b1')), code: 'one' }),
        () =>
          seedLink(id('d2'), {
            mission_id: oid(id('b2')),
            code: 'two-inactive',
            is_active: false,
          }),
        () =>
          seedLink(id('d3'), { mission_id: oid(id('b2')), code: 'two-first' }),
        () =>
          seedLink(id('d4'), { mission_id: oid(id('b2')), code: 'two-second' }),
        () =>
          seedLink(id('d5'), { mission_id: oid(id('b3')), code: 'badge-off' }),
        () => seedLink(id('d6'), { mission_id: oid(id('b4')), code: 'paused' }),
        () =>
          seedLink(id('d7'), {
            mission_id: oid(id('b6')),
            code: 'only-inactive',
            is_active: false,
          }),
      );
      await replay('live-feed', route(liveRoute), () => feed(), seedFeed);
      await replay(
        'live-feed-no-missions',
        route(liveRoute, { missions: 0 }),
        () => feed(),
        reset,
      );
      await replay(
        'live-feed-kill-switch',
        route(liveRoute, { SPONSOR_KILL_ALL: '1' }),
        async () => {
          process.env.SPONSOR_KILL_ALL = '1';
          try {
            return await feed();
          } finally {
            delete process.env.SPONSOR_KILL_ALL;
          }
        },
        seedFeed,
      );
      await replay(
        'live-feed-placement-off',
        route(liveRoute, { SPONSOR_QUEST_BOARD_PLACEMENT: '0' }),
        async () => {
          process.env.SPONSOR_QUEST_BOARD_PLACEMENT = '0';
          try {
            return await feed();
          } finally {
            delete process.env.SPONSOR_QUEST_BOARD_PLACEMENT;
          }
        },
        seedFeed,
      );
      await replay(
        'live-feed-missions-down',
        route(liveRoute, { store: 'missions down' }),
        () => feed(openService({ missions: downModels.missions })),
        seedFeed,
      );
      await replay(
        'live-feed-links-down',
        route(liveRoute, { store: 'links down' }),
        () => feed(openService({ links: downModels.links })),
        seedFeed,
      );
    });
  },
);

// ---- effects and helpers ----

function rowsEffect(reader: () => Connection): EffectSource {
  const sources = KEYS.map(
    (key) =>
      [
        key,
        changedRowsIn(reader, COLLECTIONS[key], { omitInsertedId: true }),
      ] as const,
  );
  return {
    async begin() {
      for (const [, source] of sources) await source.begin();
    },
    async end() {
      const out: Record<string, unknown> = {};
      for (const [key, source] of sources) {
        const changes = (await source.end()) as unknown[];
        if (changes.length > 0) out[key] = changes;
      }
      return out;
    },
  };
}

function auditEffect(calls: unknown[]): EffectSource {
  return {
    begin() {
      calls.length = 0;
    },
    end() {
      return calls.splice(0);
    },
  };
}

function logEffect(mask: (text: string) => string): EffectSource {
  let capture: ReturnType<typeof captureEveryLog> | undefined;
  const text = (part: unknown) =>
    mask(
      part instanceof Error ? `${part.name}: ${part.message}` : String(part),
    );
  return {
    begin() {
      capture?.restore();
      capture = captureEveryLog();
    },
    end() {
      const found = (capture?.calls ?? []).map((call) => [
        call.via,
        ...call.args.map(text),
      ]);
      capture?.restore();
      capture = undefined;
      return found;
    },
  };
}

/** The driver commands of one step, in the order they were sent. */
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
          if (typeof collection === 'string' && names.has(collection)) {
            seen.push(row);
          }
        }
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) client().off('commandStarted', listener);
      listener = undefined;
      return seen.splice(0);
    },
  };
}

function thrown(error: unknown, mask: (text: string) => string) {
  if (error instanceof HttpException) {
    return {
      ok: false as const,
      name: error.constructor.name,
      status: error.getStatus(),
      response: error.getResponse(),
    };
  }
  if (isValidationError(error)) {
    // The path messages are the store's. The top line names the model on a
    // save and not on an update validator, so it is left out.
    return {
      ok: false as const,
      name: 'ValidationError',
      paths: Object.fromEntries(
        Object.entries(error.errors)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([key, value]) => [
            key,
            { kind: value.kind, message: value.message },
          ]),
      ),
    };
  }
  return {
    ok: false as const,
    name: error instanceof Error ? error.name : 'unknown',
    message: mask(error instanceof Error ? error.message : String(error)),
  };
}

function isValidationError(error: unknown): error is {
  errors: Record<string, { kind?: string; message?: string }>;
} {
  return (
    error instanceof Error &&
    error.name === 'ValidationError' &&
    typeof (error as { errors?: unknown }).errors === 'object'
  );
}

async function caughtWith(
  mask: (text: string) => string,
  run: () => unknown,
): Promise<unknown> {
  try {
    return { ok: true as const, body: await run() };
  } catch (error) {
    return thrown(error, mask);
  }
}
