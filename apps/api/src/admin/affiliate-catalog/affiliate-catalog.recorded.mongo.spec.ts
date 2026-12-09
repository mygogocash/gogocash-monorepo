import { BadGatewayException, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import mongoose, { type Connection, type Model } from 'mongoose';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { RolesGuard } from 'src/admin/roles.guard';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { AFFILIATE_PROVIDERS } from 'src/affiliate/affiliate-provider.interface';
import { AffiliateProviderRegistry } from 'src/affiliate/affiliate-provider.registry';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { OfferPendingReviewAlertService } from 'src/ops-alert/offer-pending-review-alert.service';
import { useAdminSlice } from 'src/test-support/admin-slice';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  callLog,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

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
import { offerId, SEEDED_AT } from '../testing/offer-routes-app';
import { AffiliateCatalogAdminController } from './affiliate-catalog-admin.controller';
import { AffiliateCatalogAdminService } from './affiliate-catalog-admin.service';
import { AFFILIATE_CATALOG_PORT_PROVIDER } from './affiliate-catalog.mongo.adapter';

/**
 * #6402 Part 36: what the two affiliate catalogue routes answer, recorded on
 * today's code before Part 41 moves `affiliate-catalog/` behind the
 * data-access layer: the catalogue coverage (one aggregation over `offers`)
 * and the founder's sync, which runs every registered partner's catalogue
 * sync and then answers the same coverage.
 *
 * The controller and the service are listed in `AdminModule` and have no
 * module of their own, so a small module here wires exactly them, the real
 * provider registry and the Offer model. The partners are stand-ins
 * (`AFFILIATE_PROVIDERS`): each records its sync and answers the count or
 * the failure the step gives it, so no step calls a partner and no partner
 * row is written. The pending-review alert is a stand-in too
 * (`OfferPendingReviewAlertService`): it records its sweep and sends no mail.
 *
 * KEPT, per step: the request, the status, the headers and the body (byte for
 * byte); the driver commands on `offers`; every row change in `offers`; the
 * new rows in `admin_activity_events`; every log line; and the calls to the
 * two stand-ins.
 */
type Sync = { enabled: boolean; sync: () => Promise<{ upserted: number }> };

const partnerCalls = callLog();
const syncs: Record<string, Sync> = {};
let sweep: () => Promise<{ alerted: number }> = async () => ({ alerted: 0 });

function partner(source: string) {
  return {
    source,
    isEnabled: () => syncs[source]?.enabled ?? false,
    syncOffers: async (...args: unknown[]) => {
      partnerCalls.record('syncOffers', source, args.length);
      const current = syncs[source];
      if (!current) throw new Error(`no ${source} partner in this step`);
      return current.sync();
    },
    refreshOffer: async () => {
      throw new Error('Unexpected programme refresh in a recorded spec');
    },
  };
}

@Module({
  imports: [
    AdminRoleModule,
    MongooseModule.forFeature([{ name: Offer.name, schema: OfferSchema }]),
  ],
  controllers: [AffiliateCatalogAdminController],
  providers: [
    AffiliateCatalogAdminService,
    AFFILIATE_CATALOG_PORT_PROVIDER,
    AffiliateProviderRegistry,
    {
      provide: AFFILIATE_PROVIDERS,
      useValue: ['involve', 'optimise', 'accesstrade', 'impact'].map(partner),
    },
    {
      provide: OfferPendingReviewAlertService,
      useValue: {
        sweepAndAlert: async () => {
          partnerCalls.record('sweepAndAlert');
          return sweep();
        },
      },
    },
    RolesGuard,
    {
      provide: AdminScopeService,
      useValue: { resolveFromRequest: async () => HQ_ACCESS },
    },
  ],
})
class AffiliateCatalogRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');
const caller: Row = structuredClone(RECORDING_ADMIN);
const VIEWER = { role: 'viewer' };
const APPROVER = { role: 'approver' };

const coverage: RecordedRequest = {
  method: 'GET',
  path: '/admin/affiliate/catalog-coverage',
};
const syncNow: RecordedRequest = {
  method: 'POST',
  path: '/admin/affiliate/sync-offers',
};

const at = (iso: string) => new Date(iso);

function row(n: number, fields: Row): Row {
  return {
    _id: offerId(n),
    offer_id: 6000 + n,
    merchant_id: 6000 + n,
    offer_name: `Synthetic Catalogue Row ${n}`,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...fields,
  };
}

/**
 * The seeds: every arm of the grouping. A `source` stored as null and an empty
 * `source` are grouped as Involve; a missing `status` counts as approved; each
 * source keeps its latest `partner_last_synced_at`; an unknown source is
 * listed after the five known ones. A row with NO `source` field is not here:
 * the grouping's `$eq` does not take a missing field for null, so such a row
 * makes a group of its own, which step 04 records.
 */
function seeds(): Row[] {
  return [
    row(1, {
      source: 'involve',
      status: 'approved',
      partner_last_synced_at: at('2026-11-10T01:00:00.000Z'),
    }),
    row(2, {
      source: 'involve',
      status: 'pending_review',
      partner_last_synced_at: at('2026-11-12T01:00:00.000Z'),
    }),
    row(3, { source: 'involve', status: 'rejected' }),
    // `source` stored as null: grouped as Involve.
    row(4, {
      source: null,
      status: 'approved',
      partner_last_synced_at: at('2026-11-13T01:00:00.000Z'),
    }),
    // An empty `source`: grouped as Involve.
    row(5, { source: '', status: 'pending_review' }),
    // No `status`: counted as approved.
    row(6, { source: 'optimise' }),
    row(7, {
      source: 'optimise',
      status: 'rejected',
      partner_last_synced_at: at('2026-11-09T01:00:00.000Z'),
    }),
    row(8, { source: 'accesstrade', status: 'pending_review' }),
    row(9, { source: 'manual', status: 'approved' }),
    // An unknown source, listed after the five.
    row(10, {
      source: 'synthetic-partner',
      status: 'approved',
      partner_last_synced_at: at('2026-11-08T01:00:00.000Z'),
    }),
    // A last-sync value that is not a date: shown as none.
    row(11, {
      source: 'impact',
      status: 'approved',
      partner_last_synced_at: 'not a date',
    }),
  ];
}

type Step = {
  offers?: Row[];
  as?: Row;
  syncs?: Record<string, Sync>;
  sweep?: () => Promise<{ alerted: number }>;
  around?: (go: () => Promise<void>) => Promise<void>;
};

const upserts = (upserted: number): Sync => ({
  enabled: true,
  sync: async () => ({ upserted }),
});

describeLocalMongo(
  'admin affiliate catalogue, recorded responses (#6402 Part 36)',
  () => {
    jest.setTimeout(180_000);
    let side: Connection;
    const collectionOf = (model: string) =>
      connection().model(model).collection.collectionName;
    const offers = () => connection().model(Offer.name) as Model<Offer>;
    const collections = () => [collectionOf(Offer.name)];

    const { replay, connection } = useAdminSlice(
      'admin-affiliate-catalog',
      baseMongoUri!,
      {
        module: AffiliateCatalogRecordedModule,
        guards: [AuthAdminGuard],
        user: caller,
        env: { JWT_ADMIN_SECRET: 'recorded-secret' },
        mongo: { monitorCommands: true },
        effects: {
          commands: commandLog(() => connection(), collections),
          rows: rowChanges(() => side, collections),
          logs: everyLogEffect(),
          calls: partnerCalls.source,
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

    const step = (name: string, req: RecordedRequest, opts: Step = {}) =>
      it(name, async () => {
        const collection = side.collection(collectionOf(Offer.name));
        await collection.deleteMany({});
        const rows = opts.offers ?? seeds();
        if (rows.length > 0)
          await collection.insertMany(rows.map((r) => ({ ...r })));
        for (const key of Object.keys(syncs)) delete syncs[key];
        Object.assign(syncs, opts.syncs ?? {});
        sweep = opts.sweep ?? (async () => ({ alerted: 0 }));
        pinObjectIds();
        setStepClock(name, STEP_BASE);
        await asCaller(caller, opts.as ?? {}, async () => {
          const go = () => replay(name, req);
          await (opts.around ? opts.around(go) : go());
        });
      });

    // --- coverage ---------------------------------------------------------------
    step('01-viewer-reads-the-coverage-of-an-empty-catalogue', coverage, {
      as: VIEWER,
      offers: [],
    });
    step('02-coverage-counts-every-source-and-status', coverage, {
      as: VIEWER,
      syncs: { involve: upserts(0), accesstrade: upserts(0) },
    });
    // A row with no `source` field makes its own group (`_id` null), which the
    // service lists as Involve. Alone, it is Involve's count.
    step(
      '04-a-row-with-no-source-field-alone-is-counted-as-involve',
      coverage,
      {
        as: VIEWER,
        offers: [
          row(20, {
            status: 'approved',
            partner_last_synced_at: at('2026-11-11T01:00:00.000Z'),
          }),
          row(21, { status: 'pending_review' }),
          row(22, { source: 'optimise', status: 'approved' }),
        ],
      },
    );
    // Not recorded: the same row beside Involve rows. The two groups then share
    // the name Involve and the service answers whichever `$group` returned
    // last, which changes from run to run, so no recording could replay it.
    step('03-coverage-read-fails-answers-500', coverage, {
      as: VIEWER,
      around: async (go) => {
        const spy = failCalls(offers(), 'aggregate', [1]);
        try {
          await go();
        } finally {
          spy.mockRestore();
        }
      },
    });

    // --- the sync -----------------------------------------------------------------
    step('10-viewer-is-refused-the-sync', syncNow, { as: VIEWER });
    step('11-approver-is-refused-the-sync', syncNow, { as: APPROVER });
    step(
      '12-sync-with-every-partner-off-skips-each-and-answers-the-coverage',
      syncNow,
    );
    step(
      '13-sync-runs-each-partner-on-and-keeps-going-past-a-failure',
      syncNow,
      {
        syncs: {
          involve: upserts(3),
          optimise: {
            enabled: true,
            sync: async () => {
              throw new Error('optimise stand-in refused');
            },
          },
          accesstrade: {
            enabled: true,
            sync: async () => {
              throw new BadGatewayException({
                code: 'SYNTHETIC_UPSTREAM_DOWN',
                upstream_status: 502,
              });
            },
          },
          impact: upserts(0),
        },
        sweep: async () => ({ alerted: 2 }),
      },
    );
    step(
      '14-sync-a-failed-alert-sweep-is-logged-and-the-report-stands',
      syncNow,
      {
        syncs: { involve: upserts(1) },
        sweep: async () => {
          throw new Error('alert stand-in refused');
        },
      },
    );
    step('15-sync-the-coverage-read-fails-answers-500', syncNow, {
      syncs: { involve: upserts(1) },
      around: async (go) => {
        const spy = failCalls(offers(), 'aggregate', [1]);
        try {
          await go();
        } finally {
          spy.mockRestore();
        }
      },
    });
  },
);
