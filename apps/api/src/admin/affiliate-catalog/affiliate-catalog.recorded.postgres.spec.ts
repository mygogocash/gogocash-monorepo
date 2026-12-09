import path from 'node:path';

import { BadGatewayException, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Types } from 'mongoose';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { AFFILIATE_PROVIDERS } from 'src/affiliate/affiliate-provider.interface';
import { AffiliateProviderRegistry } from 'src/affiliate/affiliate-provider.registry';
import { pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import { OfferPendingReviewAlertService } from 'src/ops-alert/offer-pending-review-alert.service';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import {
  checkEveryStepReplayed,
  hexOf,
  installAdminF7AppGlobals,
  replayAdminF7Http,
  startAdminF7Pg,
  truncateAdminF7Tables,
  type AdminF7PgContext,
} from '../admin-f7-pg.kit';
import {
  RECORDING_ADMIN,
  type Row,
} from '../brand-grouping/testing/recorded-effects';
import {
  asCaller,
  setStepClock,
} from '../brand-grouping/testing/recording-kit';
import { offerId, SEEDED_AT } from '../testing/offer-routes-app';
import { AffiliateCatalogAdminController } from './affiliate-catalog-admin.controller';
import { AffiliateCatalogAdminService } from './affiliate-catalog-admin.service';
import { AffiliateCatalogPort } from './affiliate-catalog.port';
import { PostgresAffiliateCatalogAdapter } from './affiliate-catalog.postgres.adapter';

const skipReason = postgresTestSkipReason();
const describePg = skipReason === null ? describe : describe.skip;

const RECORDED_DIR = path.join(
  __dirname,
  '../../test-support/recorded/admin-affiliate-catalog',
);

type Sync = { enabled: boolean; sync: () => Promise<{ upserted: number }> };

const syncs: Record<string, Sync> = {};
let sweep: () => Promise<{ alerted: number }> = async () => ({ alerted: 0 });

function partner(source: string) {
  return {
    source,
    isEnabled: () => syncs[source]?.enabled ?? false,
    syncOffers: async () => {
      const current = syncs[source];
      if (!current) throw new Error(`no ${source} partner in this step`);
      return current.sync();
    },
    refreshOffer: async () => {
      throw new Error('Unexpected programme refresh in a recorded spec');
    },
  };
}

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
    row(4, {
      source: null,
      status: 'approved',
      partner_last_synced_at: at('2026-11-13T01:00:00.000Z'),
    }),
    row(5, { source: '', status: 'pending_review' }),
    row(6, { source: 'optimise' }),
    row(7, {
      source: 'optimise',
      status: 'rejected',
      partner_last_synced_at: at('2026-11-09T01:00:00.000Z'),
    }),
    row(8, { source: 'accesstrade', status: 'pending_review' }),
    row(9, { source: 'manual', status: 'approved' }),
    row(10, {
      source: 'synthetic-partner',
      status: 'approved',
      partner_last_synced_at: at('2026-11-08T01:00:00.000Z'),
    }),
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

describePg(
  'admin affiliate catalogue on PostgreSQL 19 (#6402 Part 36 / #6424)',
  () => {
    jest.setTimeout(90_000);
    let ctx: AdminF7PgContext;
    let app: INestApplication;
    const replayed = new Set<string>();
    let failCoverageRead = false;

    beforeAll(async () => {
      ctx = await startAdminF7Pg('admin_aff_cat_pg');
      jest.useFakeTimers({
        now: SEEDED_AT,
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
      process.env.JWT_ADMIN_SECRET = 'recorded-secret';

      const baseCatalogPort = new PostgresAffiliateCatalogAdapter(
        ctx.pool,
        ctx.schema,
      );
      const catalogPort: AffiliateCatalogPort = {
        coverageBySource: async () => {
          if (failCoverageRead) throw new Error('synthetic aggregate failure');
          return baseCatalogPort.coverageBySource();
        },
      };

      const testing = await Test.createTestingModule({
        controllers: [AffiliateCatalogAdminController],
        providers: [
          AffiliateCatalogAdminService,
          { provide: AffiliateCatalogPort, useValue: catalogPort },
          AffiliateProviderRegistry,
          {
            provide: AFFILIATE_PROVIDERS,
            useValue: ['involve', 'optimise', 'accesstrade', 'impact'].map(
              partner,
            ),
          },
          {
            provide: OfferPendingReviewAlertService,
            useValue: {
              sweepAndAlert: async () => sweep(),
            },
          },
          RolesGuard,
          {
            provide: AdminScopeService,
            useValue: { resolveFromRequest: async () => HQ_ACCESS },
          },
        ],
      })
        .overrideGuard(AuthAdminGuard)
        .useValue({
          canActivate: (execCtx: {
            switchToHttp: () => { getRequest: () => { user?: unknown } };
          }) => {
            execCtx.switchToHttp().getRequest().user = caller;
            return true;
          },
        })
        .compile();

      app = testing.createNestApplication({ logger: false });
      installAdminF7AppGlobals(app);
      await app.init();
    });

    afterAll(async () => {
      jest.useRealTimers();
      await app?.close();
      await ctx?.close();
      checkEveryStepReplayed(replayed, RECORDED_DIR);
    });

    const step = (name: string, req: RecordedRequest, opts: Step = {}) =>
      it(name, async () => {
        failCoverageRead = false;
        await truncateAdminF7Tables(ctx, ['offers']);
        const offersTbl = pgTable('offers', ctx.schema);
        for (const r of opts.offers ?? seeds()) {
          const syncedAt =
            r.partner_last_synced_at instanceof Date
              ? r.partner_last_synced_at
              : null;
          await ctx.db.execute(
            pgSql`INSERT INTO ${offersTbl} (
              id, offer_id, merchant_id, offer_name, source, status,
              partner_last_synced_at, created_at, updated_at
            ) VALUES (
              ${hexOf(r._id as Types.ObjectId | string)},
              ${r.offer_id as number},
              ${r.merchant_id as number},
              ${r.offer_name as string},
              ${(r.source as string | null | undefined) ?? null},
              ${(r.status as string | null | undefined) ?? null},
              ${syncedAt},
              ${r.createdAt as Date},
              ${r.updatedAt as Date}
            )`,
          );
        }
        for (const key of Object.keys(syncs)) delete syncs[key];
        Object.assign(syncs, opts.syncs ?? {});
        sweep = opts.sweep ?? (async () => ({ alerted: 0 }));
        setStepClock(name, STEP_BASE);
        await asCaller(caller, opts.as ?? {}, async () => {
          const go = () =>
            replayAdminF7Http(app, RECORDED_DIR, name, req, replayed);
          await (opts.around ? opts.around(go) : go());
        });
      });

    step('01-viewer-reads-the-coverage-of-an-empty-catalogue', coverage, {
      as: VIEWER,
      offers: [],
    });
    step('02-coverage-counts-every-source-and-status', coverage, {
      as: VIEWER,
      syncs: { involve: upserts(0), accesstrade: upserts(0) },
    });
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
    step('03-coverage-read-fails-answers-500', coverage, {
      as: VIEWER,
      around: async (go) => {
        failCoverageRead = true;
        await go();
      },
    });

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
        failCoverageRead = true;
        await go();
      },
    });
  },
);
