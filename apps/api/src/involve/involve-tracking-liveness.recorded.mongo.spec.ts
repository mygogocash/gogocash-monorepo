import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { TrackingLivenessController } from 'src/admin/tracking-liveness/tracking-liveness.controller';
import envConfig from 'src/config/env.config';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { ProgrammeRulesService } from 'src/programme-rules/programme-rules.service';
import { useAdminSlice } from 'src/test-support/admin-slice';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  callLog,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  loggerWarningLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';

import {
  commandLog,
  pinObjectIds,
  rowChanges,
  type Row,
} from '../admin/brand-grouping/testing/recorded-effects';
import {
  asCaller,
  failCalls,
  setStepClock,
} from '../admin/brand-grouping/testing/recording-kit';
import {
  INVOLVE_TRACKING_LIVENESS_IN_FLIGHT_INDEX,
  InvolveTrackingLivenessRun,
  InvolveTrackingLivenessRunSchema,
} from './schemas/involve-tracking-liveness-run.schema';
import { InvolveService } from './involve.service';
import { InvolveTrackingLivenessCron } from './involve-tracking-liveness.cron';
import { InvolveTrackingLivenessService } from './involve-tracking-liveness.service';
import * as hopTools from './involve-tracking-hop';
import {
  probeInvolveTrackingHop,
  type InvolveTrackingHopObservation,
} from './involve-tracking-hop';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import { persistHopObservationAndMaybeHide } from './involve-tracking-liveness-persist';

jest.mock('./involve-tracking-hop', () => {
  const actual = jest.requireActual('./involve-tracking-hop');
  return {
    ...actual,
    probeInvolveTrackingHop: jest.fn(),
  };
});

const probeHop = probeInvolveTrackingHop as jest.Mock;

/**
 * #6398 Part 4 (PR A). Admin tracking-liveness routes, cron drain, hop persist
 * branches, aggregations, run indexes, and job enqueue/claim/stale/duplicate,
 * recorded on today's code before the module moves behind the data-access
 * layer. HTTP under `src/test-support/recorded/involve-liveness-p4/`; service
 * steps under `.../involve-liveness-p4/calls/`.
 *
 * STUBBED: Involve feed index, outbound hop probe, ops alerts, programme
 * rules. Pin ObjectId per step — never mock the constructor
 * (docs/agents/lessons/testing/2026-11-22-pin-objectid-index-per-recorded-step-not-the-constructor.md).
 */
const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');
const OID = (n: number) =>
  new Types.ObjectId(`64b1${String(n).padStart(20, '0')}`);
const RUN_ID = (n: number) =>
  new Types.ObjectId(`64b2${String(n).padStart(20, '0')}`);

const MERCHANT_HOP: InvolveTrackingHopObservation = {
  class: 'merchant',
  status: 302,
  host: 'www.synthetic-shop.example.test',
  error: null,
  remap_previous_offer_id: null,
  remap_next_offer_id: null,
};

const PAUSED_HOP: InvolveTrackingHopObservation = {
  class: 'paused_interstitial',
  status: 200,
  host: 'invl.me',
  error: null,
  remap_previous_offer_id: null,
  remap_next_offer_id: null,
};

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const WATCHED = ['offers', 'involve_tracking_liveness_runs'] as const;
const TRACKING = 'https://invl.me/synthetic/track';

const involveCalls = callLog();
const alertCalls = callLog();

const feedRow = {
  offer_id: 5103,
  merchant_id: 103949,
  offer_name: 'Synthetic Trip',
  preview_url: 'https://www.synthetic-shop.example.test/',
  tracking_link: 'https://invl.me/synthetic/replacement',
};

let feedWarm = false;
const feedIndex = () =>
  new Map([
    [5103, { ...feedRow }],
    [4216, { ...feedRow, offer_id: 4216 }],
    [6002, { ...feedRow, offer_id: 6002 }],
  ]);

const involveStandIn = {
  peekWarmOfferIndex: () => (feedWarm ? feedIndex() : null),
  loadOfferIndex: async () => {
    involveCalls.record('loadOfferIndex');
    return feedIndex();
  },
  findAll: async () => {
    involveCalls.record('findAll');
  },
};

function isParallelListRead(row: Row): boolean {
  const op = String(row.op);
  if (op === 'count' || op === 'aggregate') return row.collection === 'offers';
  if (op === 'find') {
    return (
      row.collection === 'offers' ||
      row.collection === 'involve_tracking_liveness_runs'
    );
  }
  return false;
}

/** Sort only the opening burst from `listHealth` + `summaryCounts`. */
function stabilizeParallelOfferCommands(source: EffectSource): EffectSource {
  const edgeBucket = (row: Row): 0 | 1 | 2 => {
    const op = String(row.op);
    const pipe = row.pipeline as Row[] | undefined;
    if (
      op === 'aggregate' &&
      row.collection === 'offers' &&
      pipe?.some(
        (stage) =>
          (stage as { $group?: { _id?: unknown } }).$group?._id ===
          '$tracking_hop_class',
      )
    ) {
      return 0;
    }
    if (
      op === 'aggregate' &&
      row.collection === 'offers' &&
      pipe?.some((stage) => (stage as Row).$addFields)
    ) {
      return 2;
    }
    return 1;
  };
  const isUnavailableCount = (row: Row): boolean => {
    const pipe = row.pipeline as Row[] | undefined;
    const match = (pipe?.[0]?.$match ?? {}) as Row;
    return (
      row.op === 'aggregate' &&
      row.collection === 'offers' &&
      pipe?.some(
        (stage) => (stage as { $group?: { _id?: unknown } }).$group?._id === 1,
      ) &&
      match.partner_availability === 'unavailable'
    );
  };
  return {
    begin: () => source.begin(),
    end: async () => {
      const rows = (await source.end()) as Row[];
      let burst = 0;
      while (burst < rows.length && isParallelListRead(rows[burst])) {
        burst += 1;
      }
      if (burst <= 1) return rows;
      const head = rows.slice(0, burst).map((row, index) => ({ row, index }));
      const unavailableOrder = new Map<number, number>();
      let unavailableN = 0;
      for (const entry of head) {
        if (isUnavailableCount(entry.row)) {
          unavailableOrder.set(entry.index, unavailableN);
          unavailableN += 1;
        }
      }
      const readRank = (row: Row, index: number): number => {
        const op = String(row.op);
        if (row.collection === 'involve_tracking_liveness_runs') return 321;
        if (op === 'count') return 325;
        if (op !== 'aggregate' || row.collection !== 'offers') return 330;
        const pipe = row.pipeline as Row[];
        const match = (pipe[0]?.$match ?? {}) as Row;
        if (
          pipe.some(
            (stage) =>
              (stage as { $group?: { _id?: unknown } }).$group?._id === 1,
          )
        ) {
          if (match.partner_availability === 'unavailable') {
            const order = unavailableOrder.get(index) ?? 0;
            return order === 0 ? 320 : 322;
          }
          return 325;
        }
        return 330;
      };
      const sorted = head
        .sort((a, b) => {
          const ba = edgeBucket(a.row);
          const bb = edgeBucket(b.row);
          if (ba !== bb) return ba - bb;
          if (ba === 1) {
            const ra = readRank(a.row, a.index);
            const rb = readRank(b.row, b.index);
            if (ra !== rb) return ra - rb;
          }
          return a.index - b.index;
        })
        .map(({ row }) => row);
      return [...sorted, ...rows.slice(burst)];
    },
  };
}

function isMerchantProbe(args: unknown[]): boolean {
  return (
    typeof args[0] === 'string' &&
    args[0].startsWith('event=tracking_liveness_probe ') &&
    args[0].includes(' class=merchant ')
  );
}

function probeOfferId(args: unknown[]): number {
  const match = String(args[0]).match(/offer_id=(\d+)/);
  return match ? Number(match[1]) : 0;
}

const MERCHANT_PROBE_LOG_ORDER = [4216, 6003, 6001];

function merchantProbeRank(args: unknown[]): number {
  const id = probeOfferId(args);
  const pinned = MERCHANT_PROBE_LOG_ORDER.indexOf(id);
  return pinned >= 0 ? pinned : 100 + id;
}

function stabilizeHiddenBatchAlerts(source: EffectSource): EffectSource {
  return {
    begin: () => source.begin(),
    end: async () => {
      const calls = (await source.end()) as unknown[][];
      return calls.map((args) => {
        const payload = args[0] as Row | undefined;
        const vars = payload?.vars as Row | undefined;
        if (!vars || typeof vars.items !== 'string') return args;
        const items = String(vars.items)
          .split(', ')
          .sort((a, b) => a.localeCompare(b))
          .join(', ');
        return [{ ...payload, vars: { ...vars, items } }];
      });
    },
  };
}

/** Catalog probe logs race across TZs; recordings pin merchant probe order. */
function stabilizeProbeLogs(source: EffectSource): EffectSource {
  return {
    begin: () => source.begin(),
    end: async () => {
      const logs = (await source.end()) as Array<{
        via: string;
        args: unknown[];
      }>;
      const out: typeof logs = [];
      for (let i = 0; i < logs.length;) {
        if (!isMerchantProbe(logs[i].args)) {
          out.push(logs[i++]);
          continue;
        }
        let j = i + 1;
        while (j < logs.length && isMerchantProbe(logs[j].args)) j += 1;
        out.push(
          ...logs
            .slice(i, j)
            .sort(
              (a, b) => merchantProbeRank(a.args) - merchantProbeRank(b.args),
            ),
        );
        i = j;
      }
      return out;
    },
  };
}

function offerSeed(n: number, extra: Row = {}): Row {
  return {
    _id: OID(n),
    source: 'involve',
    offer_id: 6000 + n,
    merchant_id: 7000 + n,
    offer_name: `Synthetic Brand ${n}`,
    offer_name_display: `Synthetic Brand ${n}`,
    tracking_link: TRACKING,
    preview_url: 'https://www.synthetic-shop.example.test/',
    status: 'approved',
    disabled: false,
    partner_availability: 'available',
    countries_iso: ['TH'],
    commission_store: 5,
    product_type: [],
    cashback_allowed: true,
    ...extra,
  };
}

const BASE_OFFERS: Row[] = [
  offerSeed(1, { tracking_hop_class: 'merchant' }),
  offerSeed(2, {
    offer_id: 4216,
    provider_offer_id: 4216,
    preview_url: 'https://www.trip.com/',
    partner_availability: 'unavailable',
    tracking_hop_class: 'paused_interstitial',
  }),
  offerSeed(3),
  offerSeed(4, {
    source: 'accesstrade',
    tracking_link: 'https://atth.me/synthetic/go',
  }),
];

@Module({
  imports: [
    ConfigModule.forRoot({ load: [envConfig], ignoreEnvFile: true }),
    AdminActivityModule,
    AdminScopeModule,
    AdminRoleModule,
    MongooseModule.forFeature([
      { name: Offer.name, schema: OfferSchema },
      {
        name: InvolveTrackingLivenessRun.name,
        schema: InvolveTrackingLivenessRunSchema,
      },
    ]),
  ],
  controllers: [TrackingLivenessController],
  providers: [
    InvolveTrackingLivenessService,
    InvolveTrackingLivenessCron,
    RolesGuard,
    RateLimitGuard,
    { provide: InvolveService, useValue: involveStandIn },
    {
      provide: OpsAlertService,
      useValue: {
        dispatch: async (...args: unknown[]) => {
          alertCalls.record(args);
          return { status: 'sent' };
        },
      },
    },
    {
      provide: ProgrammeRulesService,
      useValue: { assertGoLiveAllowed: async () => undefined },
    },
  ],
})
class TrackingLivenessRecordedModule {}

const caller: Row = {
  sub: 'recorder-admin',
  username: 'recorder@example.invalid',
  role: 'superadmin',
  scope: { kind: 'hq' },
};

const APPROVER: Row = { ...caller, role: 'approver' };

const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const post = (path: string, body?: unknown): RecordedRequest => ({
  method: 'POST',
  path,
  ...(body === undefined ? {} : { body }),
});

describeLocalMongo(
  'involve tracking liveness, recorded before the port (#6398 Part 4 PR A)',
  () => {
    jest.setTimeout(180_000);
    let side: Connection;
    let offers: Model<Offer>;
    let runs: Model<InvolveTrackingLivenessRun>;
    let liveness!: InvolveTrackingLivenessService;
    let cron!: InvolveTrackingLivenessCron;

    const connRef = () => connection();
    const { replay, connection, nestApp } = useAdminSlice(
      'involve-liveness-p4',
      baseMongoUri!,
      {
        module: TrackingLivenessRecordedModule,
        guards: [AuthAdminGuard],
        user: caller,
        env: {
          JWT_ADMIN_SECRET: 'recorded-secret',
          TRACKING_LIVENESS_PROBES_ENABLED: undefined,
          CRON_ENABLED: 'true',
          OPS_ALERT_EMAIL: 'ops@example.test',
          DATA_STORE: 'mongo',
        },
        mongo: { monitorCommands: true },
        bootstrapWork: [
          [InvolveTrackingLivenessService.prototype, 'ensureIndexReady'],
        ],
        effects: {
          logs: everyLogEffect(),
          warnings: loggerWarningLog(),
          commands: stabilizeParallelOfferCommands(
            commandLog(connRef, () => [...WATCHED]),
          ),
          rows: rowChanges(
            () => side,
            () => [...WATCHED],
          ),
          audit: changedRowsIn(connRef, 'admin_activity_events', {
            omitInsertedId: true,
          }),
          involve: involveCalls.source,
          alerts: stabilizeHiddenBatchAlerts(alertCalls.source),
        },
      },
    );

    const OLD_ENV = { ...process.env };

    const callRecordings = `${__dirname}/../test-support/recorded/involve-liveness-p4/calls`;
    const replayCall = recordedServiceCalls(callRecordings, {
      effects: {
        commands: commandLog(connRef, () => [...WATCHED]),
        warnings: loggerWarningLog(),
        rows: rowChanges(
          () => side,
          () => [...WATCHED],
        ),
        audit: changedRowsIn(connRef, 'admin_activity_events', {
          omitInsertedId: true,
        }),
        involve: involveCalls.source,
        alerts: stabilizeHiddenBatchAlerts(alertCalls.source),
        logs: stabilizeProbeLogs(everyLogEffect()),
      },
    });

    beforeAll(async () => {
      side = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().db!.databaseName),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
      offers = connection().model(Offer.name) as Model<Offer>;
      runs = connection().model(
        InvolveTrackingLivenessRun.name,
      ) as Model<InvolveTrackingLivenessRun>;
      liveness = nestApp().get(InvolveTrackingLivenessService);
      cron = nestApp().get(InvolveTrackingLivenessCron);
    });

    afterAll(async () => {
      process.env = { ...OLD_ENV };
      await side?.close().catch(() => undefined);
      checkEveryStepReplayed(
        replayCall.unreplayed(),
        callRecordings,
        jestRunFilter(),
      );
    });

    beforeEach(async () => {
      pinObjectIds([6, 4, 7, 8]);
      const objectId = Types.ObjectId as unknown as {
        PROCESS_UNIQUE: Uint8Array;
        index: number;
      };
      objectId.PROCESS_UNIQUE = new Uint8Array([4, 1, 5, 9, 2]);
      objectId.index = 0;
      probeHop.mockReset();
      probeHop.mockResolvedValue(MERCHANT_HOP);
      if (jest.isMockFunction(hopTools.mapPool)) {
        (hopTools.mapPool as jest.Mock).mockRestore();
      }
      jest
        .spyOn(hopTools, 'mapPool')
        .mockImplementation(async (rows, _concurrency, worker) => {
          const results: unknown[] = [];
          for (const row of rows) results.push(await worker(row));
          return results;
        });
      feedWarm = false;
      await side.collection('offers').deleteMany({});
      await side.collection('involve_tracking_liveness_runs').deleteMany({});
      await side.collection('admin_activity_events').deleteMany({});
      await side
        .collection('offers')
        .insertMany(BASE_OFFERS.map((row) => ({ ...row })));
    });

    async function runStep(
      name: string,
      req: RecordedRequest,
      prep?: () => void | Promise<void>,
    ) {
      setStepClock(name, STEP_BASE);
      if (prep) await prep();
      await replay(name, req);
    }

    async function runCall(
      name: string,
      call: unknown,
      run: () => Promise<unknown>,
      prep?: () => void | Promise<void>,
    ) {
      setStepClock(name, STEP_BASE);
      await replayCall(
        name,
        call,
        run,
        prep
          ? async () => {
              await prep();
            }
          : undefined,
      );
    }

    it('01-list-empty', () =>
      runStep('01-list-empty', get('/admin/tracking-liveness'), async () => {
        await side.collection('offers').deleteMany({});
      }));

    it('02-list-with-summary', () =>
      runStep(
        '02-list-with-summary',
        get('/admin/tracking-liveness?page=1&limit=10'),
      ));

    it('03-list-page-two', () =>
      runStep(
        '03-list-page-two',
        get('/admin/tracking-liveness?page=2&limit=2'),
      ));

    it('04-list-hop-class', () =>
      runStep(
        '04-list-hop-class',
        get('/admin/tracking-liveness?hop_class=paused_interstitial'),
      ));

    it('05-list-never-probed', () =>
      runStep(
        '05-list-never-probed',
        get('/admin/tracking-liveness?hop_class=never_probed'),
      ));

    it('06-list-partner-unavailable', () =>
      runStep(
        '06-list-partner-unavailable',
        get('/admin/tracking-liveness?partner_availability=unavailable'),
      ));

    it('07-list-search-id', () =>
      runStep(
        '07-list-search-id',
        get(`/admin/tracking-liveness?search=${6001}`),
      ));

    it('08-list-search-name', () =>
      runStep(
        '08-list-search-name',
        get('/admin/tracking-liveness?search=Synthetic%20Brand%201'),
      ));

    it('09-list-market', () =>
      runStep('09-list-market', get('/admin/tracking-liveness?market=TH')));

    it('10-get-one', () =>
      runStep(
        '10-get-one',
        get(`/admin/tracking-liveness/${OID(1).toHexString()}`),
      ));

    it('11-get-run', () =>
      runStep(
        '11-get-run',
        get(`/admin/tracking-liveness/runs/${RUN_ID(1).toHexString()}`),
        async () => {
          await side.collection('involve_tracking_liveness_runs').insertOne({
            _id: RUN_ID(1),
            kind: 'catalog_probe',
            status: 'succeeded',
            total: 1,
            completed: 1,
            counts: { merchant: 1 },
            error_code: null,
            actor_type: 'admin',
            actor_id: 'recorder-admin',
            actor_label: 'recorder@example.invalid',
            country_set: 'all',
            started_at: STEP_BASE,
            finished_at: STEP_BASE,
            progressed_at: STEP_BASE,
            createdAt: STEP_BASE,
            updatedAt: STEP_BASE,
          });
        },
      ));

    it('12-get-run-missing', () =>
      runStep(
        '12-get-run-missing',
        get('/admin/tracking-liveness/runs/64b200000000000000009999'),
      ));

    it('13-probe-merchant', () =>
      runStep(
        '13-probe-merchant',
        post(`/admin/tracking-liveness/${OID(1).toHexString()}/probe`),
        () => {
          probeHop.mockResolvedValue(MERCHANT_HOP);
        },
      ));

    it('14-probe-paused-hides', () =>
      runStep(
        '14-probe-paused-hides',
        post(`/admin/tracking-liveness/${OID(1).toHexString()}/probe`),
        () => {
          probeHop.mockResolvedValue(PAUSED_HOP);
        },
      ));

    it('15-probe-skip-auto-hide', () =>
      runStep(
        '15-probe-skip-auto-hide',
        post(`/admin/tracking-liveness/${OID(1).toHexString()}/probe`),
        async () => {
          await side
            .collection('offers')
            .updateOne(
              { _id: OID(1) },
              { $set: { tracking_liveness_skip_auto_hide: true } },
            );
          probeHop.mockResolvedValue(PAUSED_HOP);
        },
      ));

    it('16-probe-unsafe-link', () =>
      runStep(
        '16-probe-unsafe-link',
        post(`/admin/tracking-liveness/${OID(1).toHexString()}/probe`),
        async () => {
          await side
            .collection('offers')
            .updateOne(
              { _id: OID(1) },
              { $set: { tracking_link: 'not-a-url' } },
            );
        },
      ));

    it('17-probe-gate-off', () =>
      asCaller(caller, APPROVER, async () => {
        const prev = process.env.TRACKING_LIVENESS_PROBES_ENABLED;
        process.env.TRACKING_LIVENESS_PROBES_ENABLED = 'false';
        try {
          await runStep(
            '17-probe-gate-off',
            post(`/admin/tracking-liveness/${OID(1).toHexString()}/probe`),
          );
        } finally {
          if (prev === undefined)
            delete process.env.TRACKING_LIVENESS_PROBES_ENABLED;
          else process.env.TRACKING_LIVENESS_PROBES_ENABLED = prev;
        }
      }));

    it('18-catalog-probe-enqueue', () =>
      runStep(
        '18-catalog-probe-enqueue',
        post('/admin/tracking-liveness/catalog-probe'),
      ));

    it('19-catalog-probe-duplicate', () =>
      runStep(
        '19-catalog-probe-duplicate',
        post('/admin/tracking-liveness/catalog-probe'),
        async () => {
          await side.collection('involve_tracking_liveness_runs').insertOne({
            _id: RUN_ID(2),
            kind: 'catalog_probe',
            status: 'queued',
            total: 0,
            completed: 0,
            counts: {},
            error_code: null,
            actor_type: 'admin',
            actor_id: 'recorder-admin',
            actor_label: 'recorder@example.invalid',
            country_set: 'all',
            progressed_at: STEP_BASE,
            createdAt: STEP_BASE,
            updatedAt: STEP_BASE,
          });
        },
      ));

    it('20-relink-scan-enqueue', () =>
      runStep(
        '20-relink-scan-enqueue',
        post('/admin/tracking-liveness/relink-scan'),
      ));

    it('21-catalog-sync-enqueue', () =>
      runStep(
        '21-catalog-sync-enqueue',
        post('/admin/tracking-liveness/catalog-sync'),
      ));

    it('22-relink-one', () =>
      runStep(
        '22-relink-one',
        post(`/admin/tracking-liveness/${OID(2).toHexString()}/relink`),
        () => {
          feedWarm = true;
        },
      ));

    it('23-unhide-merchant', () =>
      runStep(
        '23-unhide-merchant',
        post(`/admin/tracking-liveness/${OID(2).toHexString()}/unhide`, {}),
        () => {
          probeHop.mockResolvedValue(MERCHANT_HOP);
        },
      ));

    it('24-unhide-not-merchant', () =>
      runStep(
        '24-unhide-not-merchant',
        post(`/admin/tracking-liveness/${OID(2).toHexString()}/unhide`, {}),
        () => {
          probeHop.mockResolvedValue(PAUSED_HOP);
        },
      ));

    it('25-unhide-override', () =>
      runStep(
        '25-unhide-override',
        post(`/admin/tracking-liveness/${OID(2).toHexString()}/unhide`, {
          override: true,
          reason: 'Synthetic override reason long enough to pass validation.',
        }),
      ));

    it('26-clear-override', () =>
      runStep(
        '26-clear-override',
        post(`/admin/tracking-liveness/${OID(1).toHexString()}/clear-override`),
        async () => {
          await side.collection('offers').updateOne(
            { _id: OID(1) },
            {
              $set: {
                tracking_liveness_skip_auto_hide: true,
                tracking_liveness_unhide_override_reason: 'Synthetic override',
              },
            },
          );
        },
      ));

    it('27-list-store-failure', () =>
      asCaller(caller, APPROVER, async () => {
        const spy = failCalls(offers, 'countDocuments', [1]);
        try {
          await runStep(
            '27-list-store-failure',
            get('/admin/tracking-liveness'),
          );
        } finally {
          spy.mockRestore();
        }
      }));

    it('28-probe-store-failure', () =>
      asCaller(caller, APPROVER, async () => {
        const spy = failCalls(offers, 'findById', [1]);
        try {
          await runStep(
            '28-probe-store-failure',
            post(`/admin/tracking-liveness/${OID(1).toHexString()}/probe`),
          );
        } finally {
          spy.mockRestore();
        }
      }));

    it('29-run-indexes-ready', () =>
      runCall('29-run-indexes-ready', 'ensureIndexReady', () =>
        liveness.ensureIndexReady(),
      ));

    it('30-run-indexes-present', () =>
      runCall('30-run-indexes-present', 'indexes', async () => {
        const indexes = await runs.collection.indexes();
        const ttl = indexes.find(
          (ix) => ix.name === 'involve_tracking_liveness_finished_ttl',
        );
        const inflight = indexes.find(
          (ix) => ix.name === INVOLVE_TRACKING_LIVENESS_IN_FLIGHT_INDEX,
        );
        if (!ttl?.expireAfterSeconds) throw new Error('missing TTL index');
        if (!inflight?.unique) throw new Error('missing inflight index');
        return indexes.map((ix) => ix.name);
      }));

    it('31-drain-catalog-probe', () =>
      runCall(
        '31-drain-catalog-probe',
        'drainNextRun',
        () => liveness.drainNextRun(),
        async () => {
          await side.collection('involve_tracking_liveness_runs').insertOne({
            _id: RUN_ID(3),
            kind: 'catalog_probe',
            status: 'queued',
            total: 0,
            completed: 0,
            counts: {},
            error_code: null,
            actor_type: 'admin',
            actor_id: 'recorder-admin',
            actor_label: 'recorder@example.invalid',
            country_set: 'all',
            progressed_at: STEP_BASE,
            createdAt: STEP_BASE,
            updatedAt: STEP_BASE,
          });
          probeHop.mockResolvedValue(MERCHANT_HOP);
        },
      ));

    it('32-drain-relink-scan', () =>
      runCall(
        '32-drain-relink-scan',
        'drainNextRun',
        () => liveness.drainNextRun(),
        async () => {
          feedWarm = true;
          await side
            .collection('involve_tracking_liveness_runs')
            .deleteMany({});
          await side.collection('involve_tracking_liveness_runs').insertOne({
            _id: RUN_ID(4),
            kind: 'relink_scan',
            status: 'queued',
            total: 0,
            completed: 0,
            counts: {},
            error_code: null,
            actor_type: 'admin',
            actor_id: 'recorder-admin',
            actor_label: 'recorder@example.invalid',
            country_set: 'all',
            progressed_at: STEP_BASE,
            createdAt: STEP_BASE,
            updatedAt: STEP_BASE,
          });
          await side.collection('offers').updateOne(
            { _id: OID(2) },
            {
              $set: {
                offer_id: 4216,
                provider_offer_id: 4216,
                preview_url: 'https://www.trip.com/',
                partner_availability: 'unavailable',
              },
            },
          );
        },
      ));

    it('33-drain-catalog-sync', () =>
      runCall(
        '33-drain-catalog-sync',
        'drainNextRun',
        () => liveness.drainNextRun(),
        async () => {
          await side
            .collection('involve_tracking_liveness_runs')
            .deleteMany({});
          await side.collection('involve_tracking_liveness_runs').insertOne({
            _id: RUN_ID(5),
            kind: 'catalog_sync',
            status: 'queued',
            total: 0,
            completed: 0,
            counts: {},
            error_code: null,
            actor_type: 'admin',
            actor_id: 'recorder-admin',
            actor_label: 'recorder@example.invalid',
            country_set: 'all',
            progressed_at: STEP_BASE,
            createdAt: STEP_BASE,
            updatedAt: STEP_BASE,
          });
        },
      ));

    it('34-drain-empty', () =>
      runCall('34-drain-empty', 'drainNextRun', () => liveness.drainNextRun()));

    it('35-drain-stale-reap', () =>
      runCall(
        '35-drain-stale-reap',
        'drainNextRun',
        () => liveness.drainNextRun(),
        async () => {
          await side
            .collection('involve_tracking_liveness_runs')
            .deleteMany({});
          const stale = new Date(STEP_BASE.getTime() - 25 * 60_000);
          await side.collection('involve_tracking_liveness_runs').insertOne({
            _id: RUN_ID(6),
            kind: 'catalog_probe',
            status: 'running',
            total: 1,
            completed: 0,
            counts: {},
            error_code: null,
            actor_type: 'admin',
            actor_id: 'recorder-admin',
            actor_label: 'recorder@example.invalid',
            country_set: 'all',
            started_at: stale,
            progressed_at: stale,
            createdAt: stale,
            updatedAt: stale,
          });
        },
      ));

    it('36-drain-probes-disabled', async () => {
      const prev = process.env.TRACKING_LIVENESS_PROBES_ENABLED;
      process.env.TRACKING_LIVENESS_PROBES_ENABLED = 'false';
      try {
        await runCall(
          '36-drain-probes-disabled',
          'drainNextRun',
          () => liveness.drainNextRun(),
          async () => {
            await side
              .collection('involve_tracking_liveness_runs')
              .deleteMany({});
            await side.collection('involve_tracking_liveness_runs').insertOne({
              _id: RUN_ID(8),
              kind: 'catalog_probe',
              status: 'queued',
              total: 0,
              completed: 0,
              counts: {},
              error_code: null,
              actor_type: 'admin',
              actor_id: 'recorder-admin',
              actor_label: 'recorder@example.invalid',
              country_set: 'all',
              progressed_at: STEP_BASE,
              createdAt: STEP_BASE,
              updatedAt: STEP_BASE,
            });
          },
        );
      } finally {
        if (prev === undefined)
          delete process.env.TRACKING_LIVENESS_PROBES_ENABLED;
        else process.env.TRACKING_LIVENESS_PROBES_ENABLED = prev;
      }
    });

    it('37-cron-reentrancy', () =>
      runCall(
        '37-cron-reentrancy',
        'cronDrain',
        async () => {
          const first = cron.drainTrackingLivenessRuns();
          await cron.drainTrackingLivenessRuns();
          await first;
        },
        async () => {
          await side.collection('involve_tracking_liveness_runs').insertOne({
            _id: RUN_ID(9),
            kind: 'catalog_sync',
            status: 'queued',
            total: 0,
            completed: 0,
            counts: {},
            error_code: null,
            actor_type: 'admin',
            actor_id: 'recorder-admin',
            actor_label: 'recorder@example.invalid',
            country_set: 'all',
            progressed_at: STEP_BASE,
            createdAt: STEP_BASE,
            updatedAt: STEP_BASE,
          });
        },
      ));

    it('38-hide-paused-active-catalog', () =>
      runCall(
        '38-hide-paused-active-catalog',
        'hidePausedActiveCatalog',
        () => liveness.hidePausedActiveCatalog(),
        () => {
          probeHop.mockResolvedValue(PAUSED_HOP);
        },
      ));

    it('39-persist-already-unavailable', () =>
      runCall(
        '39-persist-already-unavailable',
        'persistHopObservationAndMaybeHide',
        () =>
          persistHopObservationAndMaybeHide({
            offerModel: offers as never,
            offerId: OID(2),
            observation: PAUSED_HOP,
            actor: { type: 'admin', id: 'recorder', label: 'recorder' },
            now: STEP_BASE,
          }),
      ));
  },
);
