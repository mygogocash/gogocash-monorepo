import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import mongoose, { type Connection, type Model } from 'mongoose';

import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { AFFILIATE_PROVIDERS } from 'src/affiliate/affiliate-provider.interface';
import { AffiliateProviderRegistry } from 'src/affiliate/affiliate-provider.registry';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { useAdminSlice } from 'src/test-support/admin-slice';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  callLog,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import {
  RECORDING_ADMIN,
  commandLog,
  pinObjectIds,
  rowChanges,
  type Row,
} from '../brand-grouping/testing/recorded-effects';
import {
  asCaller,
  failCalls,
  setStepClock,
} from '../brand-grouping/testing/recording-kit';
import {
  brandId,
  fixedId,
  offerId,
  SEEDED_AT,
} from '../testing/offer-routes-app';
import { CommissionManagementController } from './commission-management.controller';
import { COMMISSION_MANAGEMENT_PORT_PROVIDER } from './commission-management.mongo.adapter';
import { CommissionManagementService } from './commission-management.service';
import { withAdminGuardAccounts } from 'src/admin/user-admin/testing/with-admin-guard-accounts';

/**
 * #6402 Part 36: what the four commission management routes answer, recorded
 * on today's code before Part 41 moves `commission-management/` behind the
 * data-access layer: the partner networks, the brand list, Get best rate
 * (which saves the partner's refresh on the programme) and Save link.
 *
 * The controller and the service are listed in `AdminModule` and have no
 * module of their own, so a small module here wires exactly them, the real
 * `AdminScopeModule` and `AdminActivityModule`, the real provider registry,
 * and the Offer and Fee Structure models. The partner networks are stand-ins
 * (`AFFILIATE_PROVIDERS`): each records which programme it was asked to
 * refresh and answers the patch the step gives it, so no step calls a
 * partner.
 *
 * KEPT, per step: the request, the status, the headers and the body (byte for
 * byte); the driver commands on `offers` and the Fee Structure collection;
 * every row change in `offers` (read through a second connection); the new
 * rows in `admin_activity_events`; every log line; and the calls to the
 * partner stand-ins. Only the admin guards are replaced, so the real
 * `RolesGuard` runs. Everything is synthetic.
 */
type Partner = {
  source: string;
  enabled: boolean;
  refresh: (offer: Row) => Promise<Row | null>;
};

const partnerCalls = callLog();
const partners: Record<string, Partner> = {};

function partner(source: string) {
  return {
    source,
    isEnabled: () => partners[source]?.enabled ?? false,
    refreshOffer: async (offer: Row) => {
      partnerCalls.record('refreshOffer', source, String(offer._id));
      const current = partners[source];
      if (!current) throw new Error(`no ${source} partner in this step`);
      return current.refresh(offer);
    },
    syncOffers: async () => {
      throw new Error('Unexpected catalogue sync in a recorded spec');
    },
  };
}

@Module({
  imports: [
    AdminScopeModule,
    AdminActivityModule,
    AdminRoleModule,
    MongooseModule.forFeature([
      { name: Offer.name, schema: OfferSchema },
      { name: FeeRate.name, schema: FeeRateSchema },
    ]),
  ],
  controllers: [CommissionManagementController],
  providers: [
    CommissionManagementService,
    COMMISSION_MANAGEMENT_PORT_PROVIDER,
    AffiliateProviderRegistry,
    // Involve and AccessTrade are registered; Optimise is not, as a network
    // with no provider today.
    {
      provide: AFFILIATE_PROVIDERS,
      useValue: [partner('involve'), partner('accesstrade')],
    },
    RolesGuard,
  ],
})
class CommissionManagementRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');
const ROUTE = '/admin/commission-management';
const id = (n: number) => offerId(n).toHexString();

const caller: Row = structuredClone(RECORDING_ADMIN);
const SUPPORT = { role: 'support' };
const APPROVER = { role: 'approver' };
const VIEWER = { role: 'viewer' };
const THAILAND = { scope: { kind: 'country', countryCodes: ['TH'] } };
const NO_COUNTRY = { scope: { kind: 'country', countryCodes: [] } };
const NO_IDENTITY = { sub: '', username: '' };

const getNetworks: RecordedRequest = {
  method: 'GET',
  path: `${ROUTE}/networks`,
};
const brands = (query = ''): RecordedRequest => ({
  method: 'GET',
  path: `${ROUTE}/brands${query}`,
});
const fetchBest = (offer: string, network: string): RecordedRequest => ({
  method: 'POST',
  path: `${ROUTE}/fetch-best`,
  body: { offerId: offer, affiliateNetworkId: network },
});
const saveLink = (body: Row): RecordedRequest => ({
  method: 'PATCH',
  path: `${ROUTE}/deeplink`,
  body,
});

/** A row without the listed keys (a stored row that never had them). */
function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

/** One programme row. */
function programme(n: number, row: Row): Row {
  return {
    _id: offerId(n),
    offer_id: 8000 + n,
    merchant_id: 8000 + n,
    currency: 'THB',
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

/**
 * The seeds. Rows are inserted against the answer's order, so the order the
 * answer shows comes from the read's sort. Decoys each differ from a listed
 * row in one clause: switched off, rejected, another partner, no partner.
 */
function seeds(): Row[] {
  return [
    // Decoy (clause `disabled: { $ne: true }`): switched off.
    programme(3, {
      source: 'involve',
      offer_name: 'Synthetic Charlie',
      disabled: true,
      status: 'approved',
      countries_iso: ['TH'],
    }),
    // Decoy (clause `status: { $ne: 'rejected' }`): rejected.
    programme(4, {
      source: 'involve',
      offer_name: 'Synthetic Charlie Rejected',
      disabled: false,
      status: 'rejected',
      countries_iso: ['TH'],
    }),
    // Decoy (clause `source`): another partner. Listed only for its network.
    programme(5, {
      source: 'accesstrade',
      offer_name: 'Synthetic Echo',
      status: 'approved',
      countries_iso: ['TH'],
      commissions: [{ Commission: '6%' }],
      tracking_link: 'https://accesstrade.example.invalid/echo',
    }),
    // Decoy (clause `source: { $in }`): a legacy row with no partner.
    programme(8, {
      offer_name: 'Synthetic Legacy No Source',
      status: 'approved',
      countries_iso: ['TH'],
    }),
    // The same merchant as row 1 and the same shown name, inserted first: it
    // sorts after row 1 only by `offer_name`, so the first-row-wins rule
    // keeps row 1.
    programme(7, {
      source: 'involve',
      merchant_id: 8001,
      offer_name: 'Synthetic Alpha Zulu',
      offer_name_display: 'Synthetic Alpha',
      status: 'approved',
      countries_iso: ['TH'],
      commission_store: 9,
    }),
    // Worldwide by `is_global` only (a Singapore token).
    programme(9, {
      source: 'optimise',
      offer_name: 'Synthetic Global Flag',
      is_global: true,
      countries_iso: ['SG'],
      status: 'approved',
    }),
    // Worldwide by the GLOBAL token only.
    programme(10, {
      source: 'involve',
      offer_name: 'Synthetic Global Token',
      is_global: false,
      countries_iso: ['GLOBAL'],
      status: 'approved',
    }),
    // Worldwide by the INTERNATIONAL token only.
    programme(11, {
      source: 'involve',
      offer_name: 'Synthetic International Token',
      countries_iso: ['INTERNATIONAL'],
      status: 'approved',
    }),
    // Singapore only: outside a Thailand team's markets.
    programme(2, {
      source: 'optimise',
      offer_name: 'Synthetic Bravo',
      countries_iso: ['SG'],
      currency: 'SGD',
      status: 'approved',
      app_deeplink: '  https://app.example.invalid/bravo  ',
      commissions: ['3.5%'],
      max_cap: 40,
    }),
    // No `status` and no `disabled`: both `$ne` clauses keep it.
    programme(6, {
      source: 'involve',
      offer_name: 'Synthetic Delta',
      countries_iso: ['TH'],
      commission_store: 0,
      lookup_value: 'synthetic-delta',
      deeplink_store_id: 'synthetic_line_cps',
    }),
    programme(1, {
      source: 'involve',
      brand_id: brandId(1),
      offer_name: 'Synthetic Alpha',
      offer_name_display: 'Synthetic Alpha',
      status: 'approved',
      disabled: false,
      countries_iso: ['TH'],
      commission_store: 3,
      commissions: [{ Commission: '5%', Note: 'Synthetic note' }],
      max_cap: 100,
      fee_mode: 'auto',
      tracking_link: 'https://involve.example.invalid/alpha',
      commission_tracking: 'CPS',
    }),
  ];
}

/** A programme the Manual fee applies to: typed 3% while the partner paid 5%. */
function manualProgramme(n: number, row: Row = {}): Row {
  return programme(n, {
    source: 'involve',
    brand_id: brandId(2),
    offer_name: `Synthetic Manual ${n}`,
    status: 'approved',
    countries_iso: ['TH'],
    fee_mode: 'manual',
    commission_store: 3,
    commissions: [{ Commission: '5%' }],
    ...row,
  });
}

/** The partner's refresh: a new rate, a link, the model, and fields it may not write. */
const REFRESH: Row = {
  commissions: [{ Commission: '4%' }],
  tracking_link: 'https://involve.example.invalid/alpha-refreshed',
  commission_tracking: 'CPA',
  commission_store: 2.8,
  // Fenced: a partner may not write these.
  brand_id: 'synthetic-not-a-brand',
  offer_name: 'Synthetic Renamed By Partner',
  merchant_domains: ['partner.example.invalid'],
};

const FEE_ROW: Row = {
  _id: fixedId(7, 1),
  system: 30,
  createdAt: SEEDED_AT,
  updatedAt: SEEDED_AT,
};

const MANUAL_FEE_ON = { PROGRAM_MANUAL_FEE_ENABLED: '1' };

/** Partner credentials, synthetic: only whether each is set shows. */
const EVERY_PARTNER_CONNECTED = {
  INVOLVE_SECRET: 'synthetic-value',
  OPTIMISE_API_KEY: 'synthetic-value',
  OPTIMISE_CONTACT_ID: 'synthetic-value',
  ACCESSTRADE_USERNAME: 'synthetic-value',
  ACCESSTRADE_PASSWORD: 'synthetic-value',
  ACCESSTRADE_SITE_ID: 'synthetic-value',
  IMPACT_ACCOUNT_SID: 'synthetic-value',
  IMPACT_AUTH_TOKEN: 'synthetic-value',
  IMPACT_ACTIVE_CONTRACT_GATE: '1',
};
const STEP_ENV = [
  ...Object.keys(EVERY_PARTNER_CONNECTED),
  'PROGRAM_MANUAL_FEE_ENABLED',
];

type Step = {
  offers?: Row[];
  fee?: Row[];
  as?: Row;
  env?: Record<string, string>;
  partners?: Record<string, Partner>;
  around?: (go: () => Promise<void>) => Promise<void>;
};

const refreshTo =
  (patch: Row | null): Partner['refresh'] =>
  async () =>
    patch === null ? null : { ...patch };

describeLocalMongo(
  'admin commission management, recorded responses (#6402 Part 36)',
  () => {
    jest.setTimeout(180_000);
    let side: Connection;
    const collectionOf = (model: string) =>
      connection().model(model).collection.collectionName;
    const offers = () => connection().model(Offer.name) as Model<Offer>;
    const feeRates = () => connection().model(FeeRate.name) as Model<FeeRate>;

    const { replay, connection } = useAdminSlice(
      'admin-commission-management',
      baseMongoUri!,
      {
        module: withAdminGuardAccounts(CommissionManagementRecordedModule),
        guards: [AuthAdminGuard, RateLimitGuard],
        user: caller,
        env: {
          JWT_ADMIN_SECRET: 'recorded-secret',
          ...Object.fromEntries(STEP_ENV.map((key) => [key, undefined])),
        },
        mongo: { monitorCommands: true },
        effects: {
          commands: commandLog(
            () => connection(),
            () => [collectionOf(Offer.name), collectionOf(FeeRate.name)],
          ),
          rows: rowChanges(
            () => side,
            () => [collectionOf(Offer.name)],
          ),
          logs: everyLogEffect(),
          partner: partnerCalls.source,
        },
      },
    );

    beforeAll(async () => {
      side = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().db.databaseName),
          {
            autoIndex: false,
            autoCreate: false,
            serverSelectionTimeoutMS: 10_000,
          },
        )
        .asPromise();
      await Promise.all(
        Object.values(connection().models).map((model) =>
          model.createIndexes(),
        ),
      );
    });

    afterAll(async () => {
      await side?.close();
    });

    async function seed(collection: string, rows: Row[]): Promise<void> {
      await side.collection(collection).deleteMany({});
      if (rows.length > 0) {
        await side
          .collection(collection)
          .insertMany(rows.map((row) => ({ ...row })));
      }
    }

    async function run(name: string, req: RecordedRequest, opts: Step) {
      await seed(collectionOf(Offer.name), opts.offers ?? seeds());
      await seed(collectionOf(FeeRate.name), opts.fee ?? [FEE_ROW]);
      for (const key of Object.keys(partners)) delete partners[key];
      Object.assign(partners, opts.partners ?? {});
      pinObjectIds();
      setStepClock(name, STEP_BASE);
      const saved = new Map(STEP_ENV.map((key) => [key, process.env[key]]));
      for (const key of STEP_ENV) delete process.env[key];
      Object.assign(process.env, opts.env ?? {});
      try {
        await asCaller(caller, opts.as ?? {}, async () => {
          const go = () => replay(name, req);
          await (opts.around ? opts.around(go) : go());
        });
      } finally {
        for (const [key, value] of saved) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    }

    const step = (name: string, req: RecordedRequest, opts: Step = {}) =>
      it(name, () => run(name, req, opts));

    const failing =
      (target: () => object, method: string, calls: number[]) =>
      async (go: () => Promise<void>) => {
        const spy = failCalls(target(), method, calls);
        try {
          await go();
        } finally {
          spy.mockRestore();
        }
      };

    const involveRefreshes = (patch: Row | null): Record<string, Partner> => ({
      involve: { source: 'involve', enabled: true, refresh: refreshTo(patch) },
    });

    // --- the role and permission gates ------------------------------------
    step('01-viewer-is-refused-on-a-support-route', getNetworks, {
      as: VIEWER,
    });
    step('02-support-reads-the-networks-with-none-connected', getNetworks, {
      as: SUPPORT,
    });
    step('03-networks-show-each-partner-connected', getNetworks, {
      as: SUPPORT,
      env: EVERY_PARTNER_CONNECTED,
    });
    step(
      '04-support-is-refused-get-best-rate',
      fetchBest(id(1), 'involve_asia'),
      {
        as: SUPPORT,
      },
    );
    // A built-in Approver passes by rank alone; a custom role passes only
    // with the permission the route names.
    step(
      '05-custom-role-without-brands-manage-is-refused-save-link',
      saveLink({ offerId: id(1), deeplink: 'https://app.example.invalid/x' }),
      { as: { role: 'synthetic-custom-role', permissions: ['brands:view'] } },
    );
    step(
      '06-custom-role-with-brands-manage-saves-a-link',
      saveLink({
        offerId: id(1),
        deeplink: 'https://app.example.invalid/alpha',
      }),
      { as: { role: 'synthetic-custom-role', permissions: ['brands:manage'] } },
    );
    step(
      '07-approver-saves-a-link-by-rank',
      saveLink({
        offerId: id(1),
        deeplink: 'https://app.example.invalid/alpha',
      }),
      { as: { ...APPROVER, permissions: ['brands:view'] } },
    );

    // --- the brand list ---------------------------------------------------
    step('10-brands-with-no-network-list-involve-and-optimise', brands(), {
      as: SUPPORT,
    });
    step('11-brands-of-involve-asia-only', brands('?networkId=involve_asia'), {
      as: SUPPORT,
    });
    step('12-brands-of-optimise-only', brands('?networkId=optimise'), {
      as: SUPPORT,
    });
    step(
      '13-brands-of-accesstrade-list-its-programme',
      brands('?networkId=accesstrade'),
      {
        as: SUPPORT,
      },
    );
    step(
      '14-brands-of-an-unknown-network-are-none',
      brands('?networkId=nope'),
      {
        as: SUPPORT,
      },
    );
    step(
      '15-brands-with-a-blank-network-list-both',
      brands('?networkId=%20%20'),
      {
        as: SUPPORT,
      },
    );
    step(
      '16-country-team-lists-its-market-and-worldwide-programmes',
      brands(),
      {
        as: { ...SUPPORT, ...THAILAND },
      },
    );
    step('17-country-team-with-no-country-lists-nothing', brands(), {
      as: { ...SUPPORT, ...NO_COUNTRY },
    });
    step('18-brands-stop-at-80-merchants', brands('?networkId=involve_asia'), {
      as: SUPPORT,
      offers: Array.from({ length: 81 }, (_, i) =>
        programme(100 + i, {
          source: 'involve',
          offer_name: `Synthetic Many ${String(i).padStart(3, '0')}`,
          countries_iso: ['TH'],
        }),
      ),
    });
    step('19-brands-read-at-most-200-rows', brands('?networkId=involve_asia'), {
      as: SUPPORT,
      offers: [
        // Sorts last: only a read past 200 rows reaches it.
        programme(400, {
          source: 'involve',
          offer_name: 'Synthetic Zulu Last',
          countries_iso: ['TH'],
        }),
        ...Array.from({ length: 200 }, (_, i) =>
          programme(200 + i, {
            source: 'involve',
            merchant_id: 8999,
            offer_name: `Synthetic Same Merchant ${String(i).padStart(3, '0')}`,
            countries_iso: ['TH'],
          }),
        ),
      ],
    });
    step('20-brands-read-fails-answers-500', brands(), {
      as: SUPPORT,
      around: failing(offers, 'find', [1]),
    });

    step(
      '21-brands-skip-blank-partner-rates-and-default-the-currency',
      brands('?networkId=involve_asia'),
      {
        as: SUPPORT,
        offers: [
          programme(30, {
            source: 'involve',
            offer_name: 'Synthetic Blank Rates',
            countries_iso: ['TH'],
            currency: '',
            commissions: [
              { Commission: '', Note: '6%', Cap: null },
              null,
              '  ',
              '7%',
            ],
          }),
          without(
            programme(31, {
              source: 'involve',
              offer_name: 'Synthetic No Currency',
              countries_iso: ['TH'],
            }),
            'currency',
          ),
        ],
      },
    );
    step(
      '22-brands-of-impact-list-its-programme',
      brands('?networkId=impact'),
      {
        as: SUPPORT,
        offers: [
          programme(32, {
            source: 'impact',
            offer_name: 'Synthetic Impact',
            countries_iso: ['TH'],
          }),
          programme(33, {
            source: 'involve',
            offer_name: 'Synthetic Involve',
            countries_iso: ['TH'],
          }),
        ],
      },
    );

    // --- Get best rate ------------------------------------------------------
    step(
      '30-get-best-rate-of-a-bad-id-is-404',
      fetchBest('not-an-id', 'involve_asia'),
      {
        as: APPROVER,
      },
    );
    step(
      '31-get-best-rate-of-a-missing-programme-is-404',
      fetchBest(id(99), 'involve_asia'),
      {
        as: APPROVER,
      },
    );
    step(
      '32-get-best-rate-with-an-empty-network-is-refused',
      fetchBest(id(1), ''),
      {
        as: APPROVER,
      },
    );
    step(
      '33-get-best-rate-with-no-body-is-refused',
      { method: 'POST', path: `${ROUTE}/fetch-best`, body: {} },
      {
        as: APPROVER,
      },
    );
    step(
      '34-country-team-is-refused-a-programme-outside-its-markets',
      fetchBest(id(2), 'optimise'),
      { as: { ...APPROVER, ...THAILAND }, partners: involveRefreshes(REFRESH) },
    );
    step(
      '35-country-team-is-refused-a-worldwide-programme',
      fetchBest(id(10), 'involve_asia'),
      { as: { ...APPROVER, ...THAILAND }, partners: involveRefreshes(REFRESH) },
    );
    step(
      '36-country-team-gets-best-rate-in-its-market',
      fetchBest(id(1), 'involve_asia'),
      { as: { ...APPROVER, ...THAILAND }, partners: involveRefreshes(REFRESH) },
    );
    step(
      '37-get-best-rate-on-another-network-is-refused',
      fetchBest(id(1), 'optimise'),
      {
        as: APPROVER,
        partners: involveRefreshes(REFRESH),
      },
    );
    step(
      '38-get-best-rate-with-a-blank-network-uses-the-programmes-own',
      fetchBest(id(1), '  '),
      { as: APPROVER, partners: involveRefreshes(REFRESH) },
    );
    step(
      '39-get-best-rate-with-the-partner-off-answers-the-stored-programme',
      fetchBest(id(1), 'involve_asia'),
      {
        as: APPROVER,
        partners: {
          involve: {
            source: 'involve',
            enabled: false,
            refresh: refreshTo(REFRESH),
          },
        },
      },
    );
    step(
      '40-get-best-rate-on-a-network-with-no-provider-answers-the-stored-programme',
      fetchBest(id(2), 'optimise'),
      { as: APPROVER },
    );
    step(
      '41-get-best-rate-when-the-partner-answers-nothing-writes-nothing',
      fetchBest(id(1), 'involve_asia'),
      {
        as: APPROVER,
        partners: involveRefreshes(null),
      },
    );
    step(
      '42-get-best-rate-with-only-fenced-fields-writes-nothing',
      fetchBest(id(1), 'involve_asia'),
      {
        as: APPROVER,
        partners: involveRefreshes({
          brand_id: 'synthetic',
          offer_name: 'Synthetic X',
        }),
      },
    );
    step(
      '43-get-best-rate-saves-the-partner-refresh-on-the-programme',
      fetchBest(id(1), 'involve_asia'),
      {
        as: APPROVER,
        partners: involveRefreshes(REFRESH),
      },
    );
    step(
      '44-get-best-rate-suggests-a-link-from-the-programme',
      fetchBest(id(6), 'involve_asia'),
      { as: APPROVER, partners: involveRefreshes({ commissions: ['2%'] }) },
    );
    step(
      '45-get-best-rate-of-an-accesstrade-programme',
      fetchBest(id(5), 'accesstrade'),
      {
        as: APPROVER,
        partners: {
          accesstrade: {
            source: 'accesstrade',
            enabled: true,
            refresh: refreshTo({ commissions: [{ Commission: '7' }] }),
          },
        },
      },
    );
    step(
      '46-get-best-rate-when-the-partner-throws-answers-500',
      fetchBest(id(1), 'involve_asia'),
      {
        as: APPROVER,
        partners: {
          involve: {
            source: 'involve',
            enabled: true,
            refresh: async () => {
              throw new Error('partner stand-in refused');
            },
          },
        },
      },
    );
    step(
      '47-get-best-rate-programme-read-fails-answers-500',
      fetchBest(id(1), 'involve_asia'),
      {
        as: APPROVER,
        partners: involveRefreshes(REFRESH),
        around: failing(offers, 'findById', [1]),
      },
    );
    step(
      '48-get-best-rate-write-fails-answers-500',
      fetchBest(id(1), 'involve_asia'),
      {
        as: APPROVER,
        partners: involveRefreshes(REFRESH),
        around: failing(offers, 'updateOne', [1]),
      },
    );

    // --- Get best rate with the Manual fee switched on -------------------------
    step(
      '50-manual-fee-on-the-member-rate-is-not-written-on-an-auto-programme',
      fetchBest(id(1), 'involve_asia'),
      { as: APPROVER, env: MANUAL_FEE_ON, partners: involveRefreshes(REFRESH) },
    );
    step(
      '51-manual-fee-on-a-manual-programme-above-the-new-limit-is-flagged',
      fetchBest(id(20), 'involve_asia'),
      {
        as: APPROVER,
        env: MANUAL_FEE_ON,
        // A second Manual programme, inserted first: the read before the
        // write and the write itself must find the programme by its id.
        offers: [manualProgramme(21), manualProgramme(20), ...seeds()],
        partners: involveRefreshes(REFRESH),
      },
    );
    step(
      '52-manual-fee-flag-names-get-best-rate-without-an-admin-identity',
      fetchBest(id(20), 'involve_asia'),
      {
        as: { ...APPROVER, ...NO_IDENTITY },
        env: MANUAL_FEE_ON,
        offers: [manualProgramme(20), ...seeds()],
        partners: involveRefreshes(REFRESH),
      },
    );
    step(
      '53-manual-fee-a-rate-still-within-the-limit-is-not-flagged',
      fetchBest(id(20), 'involve_asia'),
      {
        as: APPROVER,
        env: MANUAL_FEE_ON,
        offers: [manualProgramme(20, { commission_store: 2 }), ...seeds()],
        partners: involveRefreshes(REFRESH),
      },
    );
    step(
      '54-manual-fee-the-same-partner-rate-is-not-flagged',
      fetchBest(id(20), 'involve_asia'),
      {
        as: APPROVER,
        env: MANUAL_FEE_ON,
        offers: [manualProgramme(20, { commission_store: 4 }), ...seeds()],
        partners: involveRefreshes({ commissions: [{ Commission: '5%' }] }),
      },
    );
    step(
      '55-manual-fee-with-no-fee-row-takes-the-30-percent-fallback',
      fetchBest(id(20), 'involve_asia'),
      {
        as: APPROVER,
        env: MANUAL_FEE_ON,
        fee: [],
        offers: [manualProgramme(20), ...seeds()],
        partners: involveRefreshes(REFRESH),
      },
    );
    step(
      '56-manual-fee-with-a-20-percent-fee-row-uses-it',
      fetchBest(id(20), 'involve_asia'),
      {
        as: APPROVER,
        env: MANUAL_FEE_ON,
        fee: [{ ...FEE_ROW, system: 20 }],
        offers: [manualProgramme(20, { commission_store: 3.3 }), ...seeds()],
        partners: involveRefreshes(REFRESH),
      },
    );
    step(
      '57-manual-fee-the-fee-read-fails-and-nothing-is-flagged',
      fetchBest(id(20), 'involve_asia'),
      {
        as: APPROVER,
        env: MANUAL_FEE_ON,
        offers: [manualProgramme(20), ...seeds()],
        partners: involveRefreshes(REFRESH),
        around: failing(feeRates, 'findOne', [1]),
      },
    );
    step(
      '58-manual-fee-the-read-before-the-write-fails-and-nothing-is-flagged',
      fetchBest(id(20), 'involve_asia'),
      {
        as: APPROVER,
        env: MANUAL_FEE_ON,
        offers: [manualProgramme(20), ...seeds()],
        partners: involveRefreshes(REFRESH),
        // `findById` runs through `findOne`: call 1 is the programme read,
        // call 2 the read just before the write.
        around: failing(offers, 'findOne', [2]),
      },
    );
    step(
      '59-manual-fee-a-flag-that-cannot-be-saved-is-logged-and-the-answer-stands',
      fetchBest(id(20), 'involve_asia'),
      {
        as: APPROVER,
        env: MANUAL_FEE_ON,
        offers: [manualProgramme(20), ...seeds()],
        partners: involveRefreshes(REFRESH),
        around: failing(
          () => connection().model('AdminActivityEvent'),
          'create',
          [1],
        ),
      },
    );
    step(
      '60-manual-fee-the-flag-reads-the-programme-as-the-write-finds-it',
      fetchBest(id(20), 'involve_asia'),
      {
        as: APPROVER,
        env: MANUAL_FEE_ON,
        // Loaded as Auto; set to Manual by another admin before the write.
        offers: [manualProgramme(20, { fee_mode: 'auto' }), ...seeds()],
        // Another admin sets it to Manual while the partner answers.
        partners: {
          involve: {
            source: 'involve',
            enabled: true,
            refresh: async () => {
              await side
                .collection(collectionOf(Offer.name))
                .updateOne(
                  { _id: offerId(20) },
                  { $set: { fee_mode: 'manual' } },
                );
              return { ...REFRESH };
            },
          },
        },
      },
    );

    step(
      '61-get-best-rate-of-a-programme-with-no-partner-rates-currency-or-source',
      fetchBest(id(34), 'involve_asia'),
      {
        as: APPROVER,
        offers: [
          without(
            programme(34, {
              offer_name: 'Synthetic Bare',
              countries_iso: ['TH'],
            }),
            'currency',
          ),
        ],
        partners: {
          involve: {
            source: 'involve',
            enabled: false,
            refresh: refreshTo(REFRESH),
          },
        },
      },
    );
    step(
      '62-get-best-rate-of-a-manual-programme-is-checked-against-involve-asia',
      fetchBest(id(35), 'optimise'),
      {
        as: APPROVER,
        offers: [
          programme(35, {
            source: 'manual',
            offer_name: 'Synthetic Manual Source',
            countries_iso: ['TH'],
          }),
        ],
      },
    );
    step(
      '63-manual-fee-flag-of-a-programme-with-no-brand-partner-or-market-list',
      fetchBest(id(36), 'involve_asia'),
      {
        as: APPROVER,
        env: MANUAL_FEE_ON,
        offers: [
          without(
            manualProgramme(36, { countries: 'Thailand' }),
            'brand_id',
            'countries_iso',
            'offer_id',
            'source',
          ),
        ],
        partners: involveRefreshes(REFRESH),
      },
    );
    step(
      '64-manual-fee-programme-removed-while-the-partner-answers-is-not-flagged',
      fetchBest(id(20), 'involve_asia'),
      {
        as: APPROVER,
        env: MANUAL_FEE_ON,
        offers: [manualProgramme(20), ...seeds()],
        partners: {
          involve: {
            source: 'involve',
            enabled: true,
            refresh: async () => {
              await side
                .collection(collectionOf(Offer.name))
                .deleteOne({ _id: offerId(20) });
              return { ...REFRESH };
            },
          },
        },
      },
    );

    // --- Save link ----------------------------------------------------------
    step(
      '70-save-link-of-a-text-that-is-not-a-link-is-refused',
      saveLink({ offerId: id(1), deeplink: 'not a link' }),
      { as: APPROVER },
    );
    step(
      '71-save-link-with-an-empty-programme-is-refused',
      saveLink({ offerId: '', deeplink: 'https://app.example.invalid/x' }),
      { as: APPROVER },
    );
    step(
      '72-save-link-of-a-bad-id-is-404',
      saveLink({
        offerId: 'not-an-id',
        deeplink: 'https://app.example.invalid/x',
      }),
      { as: APPROVER },
    );
    step(
      '73-save-link-of-a-missing-programme-is-404',
      saveLink({ offerId: id(99), deeplink: 'https://app.example.invalid/x' }),
      { as: APPROVER },
    );
    step(
      '74-country-team-is-refused-save-link-outside-its-markets',
      saveLink({ offerId: id(2), deeplink: 'https://app.example.invalid/x' }),
      { as: { ...APPROVER, ...THAILAND } },
    );
    step(
      '75-save-link-replaces-the-app-link-of-one-programme',
      saveLink({
        offerId: ` ${id(6)} `,
        deeplink: 'https://app.example.invalid/delta',
      }),
      // Row 3 is inserted first: a write that lost its id would change it.
      { as: APPROVER },
    );
    step(
      '76-country-team-saves-a-link-in-its-market',
      saveLink({
        offerId: id(1),
        deeplink: 'https://app.example.invalid/alpha-th',
      }),
      { as: { ...APPROVER, ...THAILAND } },
    );
    step(
      '77-save-link-write-fails-answers-500',
      saveLink({ offerId: id(1), deeplink: 'https://app.example.invalid/x' }),
      { as: APPROVER, around: failing(offers, 'updateOne', [1]) },
    );
  },
);
