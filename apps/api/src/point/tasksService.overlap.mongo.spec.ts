import {
  Logger,
  type DynamicModule,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import {
  MongooseModule,
  getConnectionToken,
  getModelToken,
} from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types, type Connection, type Model } from 'mongoose';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { AffiliateProviderRegistry } from 'src/affiliate/affiliate-provider.registry';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { LEASE_PORT_PROVIDER } from 'src/data-access/lease.mongo.adapter';
import { LeasePort, type Lease } from 'src/data-access/lease.port';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { InvolveService } from 'src/involve/involve.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { NotificationService } from 'src/notification/notification.service';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { OfferPendingReviewAlertService } from 'src/ops-alert/offer-pending-review-alert.service';
import { ScheduledFlowHealthService } from 'src/ops-alert/scheduled-flow-health.service';
import { SCHEDULER_HEALTH_PORT_PROVIDER } from 'src/ops-alert/scheduler-health.mongo.adapter';
import {
  SCHEDULED_FLOW_HEALTH_COLLECTION,
  ScheduledFlowHealth,
  ScheduledFlowHealthSchema,
} from 'src/ops-alert/schemas/scheduled-flow-health.schema';
import {
  SchedulerHeartbeat,
  SchedulerHeartbeatSchema,
} from 'src/ops-alert/schemas/scheduler-heartbeat.schema';
import {
  QuestProvisionalScoreLease,
  QuestProvisionalScoreLeaseSchema,
} from 'src/quest-provisional-score/schemas/quest-provisional-score-lease.schema';
import { QuestTaskTransactionService } from 'src/quest-task-engine/quest-task-transaction.service';
import {
  QuestConversionTransition,
  QuestConversionTransitionSchema,
} from 'src/quest-task-engine/schemas/quest-conversion-transition.schema';
import { legacyPurchasePointKey } from 'src/tasks/legacy-reward-identity';
import {
  LegacyRewardManifestRecord,
  LegacyRewardManifestSchema,
} from 'src/tasks/schemas/legacy-reward-manifest.schema';
import { TasksController } from 'src/tasks/tasks.controller';
import { TASKS_PORT_PROVIDER } from 'src/tasks/tasks.mongo.adapter';
import { TasksService as TasksRouteService } from 'src/tasks/tasks.service';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { JobService } from 'src/withdraw/cronjob/job.service';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';
import { WithdrawService } from 'src/withdraw/withdraw.service';

import { DAILY_POINTS_PORT_PROVIDER } from './daily-points.mongo.adapter';
import { REFERRAL_PROGRAMME_PORT_PROVIDER } from './referral-programme.mongo.adapter';
import { PointController } from './point.controller';
import { PointService } from './point.service';
import { QuestMediaQaService } from './quest-media-qa.service';
import { QuestRevisionService } from './quest-revision.service';
import { QuestTaskCatalogService } from './quest-task-catalog.service';
import { unsettledBonusFilter } from './referral-bonus-sweep';
import { classifyBonusDebt } from './referral-bonus-watch';
import { ReferralProgrammeService } from './referral-programme.service';
import { Point, PointSchema } from './schemas/point.schema';
import { Quest, QuestSchema } from './schemas/quest.schema';
import {
  ReferralPayout,
  ReferralPayoutSchema,
} from './schemas/referral-payout.schema';
import {
  ReferralProgramme,
  ReferralProgrammeSchema,
} from './schemas/referral-programme.schema';
import { TasksService } from './tasksService';

/**
 * #6403 (fix first): the manual daily points run and the midnight cron at
 * once, on one real replica set (Plan comment 6969196448, section 4).
 *
 * Two service trees, as production runs them: the API (`gogocash-api`: the
 * manual `GET /point/save-points` and `GET /tasks/update-points/:id`) and the
 * worker (`gogocash-worker`: the cron, through `scheduledHandleCron` and the
 * scheduled flow health). Each is its own Nest app with its own connection,
 * so each has its own lease adapter and its own models, and nothing in memory
 * joins them, as nothing does in production.
 *
 * Each tree is held after its reads: when its driver has answered the scan of
 * the conversions it will act on, its next read of the referral settings
 * (`referral-bonus-hook.ts`, the payouts hold, or the purchase writer's rate)
 * waits for the step's hold. In the worst cases both trees wait for each other
 * there, so both act on the same row as read, as two processes do.
 *
 * With `DAILY_POINTS_FENCE_ENABLED` unset the tests pin today's behaviour, and
 * no command reaches the lease's collection. With it set to `1` the API's run
 * meets the worker's lease and answers 409, so it sends nothing to
 * `conversions`. The strings are written out, not imported, so this file also
 * runs on main: there the switch-on tests fail with both worst cases.
 */

jest.mock('src/utils/helper', () => {
  const actual =
    jest.requireActual<typeof import('src/utils/helper')>('src/utils/helper');
  return {
    ...actual,
    rateCurrencyUSD: jest.fn().mockResolvedValue({ THB: 35 }),
  };
});

const FENCE_SWITCH = 'DAILY_POINTS_FENCE_ENABLED';
const LEASES = 'quest_provisional_score_leases';
const LEASE_KEY = 'point:daily-points:v1';
const SECRET = 'overlap-tasks-secret';
const IN_PROGRESS =
  'A daily points run is already in progress. Nothing was run. Try again when it has finished.';
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * The fence's timing, shortened: a renewal every 50 ms, and the cron's wait
 * a try every 50 ms for 300 ms (six retries after the first try). The lease
 * keeps its 60 s. On main the services have no such field and ignore it.
 */
const SHORT_TIMING = {
  leaseMs: 60_000,
  renewEveryMs: 50,
  cronRetryEveryMs: 50,
  cronWaitMs: 300,
};

/** How long a test waits for a signal before it calls the signal missing. */
const SIGNAL_MS = 3_000;

/**
 * OVERLAP_DELAY_MS (default 0) delays each lease take and renewal, and each
 * held settings read, by that many ms, so the races can be repeated at 0, 2
 * and 5 ms. The holds, not the delay, order the trees.
 */
const INJECTED_DELAY_MS = Number(process.env.OVERLAP_DELAY_MS ?? 0);
const injectedDelay = (): Promise<void> =>
  INJECTED_DELAY_MS > 0
    ? new Promise((done) => setTimeout(done, INJECTED_DELAY_MS))
    : Promise.resolve();

const FEE_RATE_ID = new Types.ObjectId('658001000000000000000001');
const PROGRAMME_ID = new Types.ObjectId('658002000000000000000001');
const OFFER_ID = new Types.ObjectId('658003000000000000000001');
const INVITER_ID = new Types.ObjectId('658004000000000000000001');
const MEMBER_ID = new Types.ObjectId('658004000000000000000002');
const PURCHASE_ID = new Types.ObjectId('658005000000000000000001');
const SECOND_PURCHASE_ID = new Types.ObjectId('658005000000000000000002');
const OWED_ID = new Types.ObjectId('658005000000000000000003');

type TreeName = 'api' | 'worker';

type Seen = {
  name: string;
  collection: unknown;
  command: Record<string, unknown>;
};

/** One tree's state, built at boot and cleared before each test. */
type TreeState = {
  name: TreeName;
  /** Every driver command the tree sent since the test began. */
  commands: Seen[];
  /** The Point ledger stand-in's calls. */
  credits: unknown[][];
  /** Each lease take this test: what `acquire` returned. */
  takes: Array<Lease | null>;
  /** Each renewal this test: what `renew` returned. */
  renewals: boolean[];
  /** Run once, at the first settings read after a matching scan. */
  arm?: { after: (seen: Seen) => boolean; hold: () => Promise<void> };
  armed?: () => Promise<void>;
  /** Called on each command the driver answered. */
  onAnswered: Array<(seen: Seen) => void>;
  /** Called after each take and each renewal is recorded. */
  afterTake: Array<() => void>;
  afterRenew: Array<() => void>;
  /** While set, this tree's renewals wait here before they reach the store. */
  renewalsPaused?: Promise<void>;
  /** This tree's renewals that have been sent and not yet answered. */
  renewalsInFlight: Set<Promise<boolean>>;
};

type Tree = TreeState & {
  app: INestApplication;
  connection: Connection;
  points: TasksService;
  route?: TasksRouteService;
  leases: LeasePort;
};

function deferred<T = void>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** `promise`, or a rejection naming what never came after `ms`. */
function within<T>(
  promise: Promise<T>,
  what: string,
  ms = SIGNAL_MS,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`No signal after ${ms} ms: ${what}`)),
      ms,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Holds each tree in play until every one of them has arrived, or finished
 * its run without arriving (a refused run never reaches its reads).
 */
class Rendezvous {
  private readonly arrivedAt = new Map<
    TreeName,
    { promise: Promise<void>; resolve: (value: void) => void }
  >();
  private readonly ended = new Set<TreeName>();
  private readonly open = deferred<void>();

  constructor(private readonly trees: TreeName[]) {
    for (const tree of trees) this.arrivedAt.set(tree, deferred<void>());
  }

  /** Resolves when `tree` has arrived. */
  arrived(tree: TreeName): Promise<void> {
    return this.arrivedAt.get(tree)!.promise;
  }

  async arrive(tree: TreeName): Promise<void> {
    this.arrivedAt.get(tree)!.resolve();
    this.check(tree, 'arrived');
    await within(this.open.promise, `every tree at the rendezvous (${tree})`);
  }

  end(tree: TreeName): void {
    this.check(tree, 'ended');
  }

  private readonly at = new Set<TreeName>();

  private check(tree: TreeName, how: 'arrived' | 'ended'): void {
    if (how === 'ended') this.ended.add(tree);
    else this.at.add(tree);
    if (this.trees.every((t) => this.at.has(t) || this.ended.has(t))) {
      this.open.resolve();
    }
  }
}

/**
 * The run of `tree`, telling `meet` when it has finished. A supertest request
 * is a thenable that sends on `then`, so it is wrapped, not chained.
 */
function tracked<T>(
  tree: Tree,
  meet: Rendezvous,
  run: PromiseLike<T>,
): Promise<T> {
  return Promise.resolve(run).finally(() => meet.end(tree.name));
}

/** The scan of purchases due their points (the award loop's read). */
function isAwardScan(seen: Seen): boolean {
  const filter = seen.command.filter as Record<string, unknown> | undefined;
  return (
    seen.name === 'find' &&
    seen.collection === 'conversions' &&
    JSON.stringify(filter?.add_point) === JSON.stringify({ $ne: true }) &&
    filter?.legacy_point_reconciliation_status === 'ready'
  );
}

/** The scan of purchases whose inviter bonus is still owed (the sweep's read). */
function isSweepScan(seen: Seen): boolean {
  const filter = seen.command.filter as Record<string, unknown> | undefined;
  return (
    seen.name === 'find' &&
    seen.collection === 'conversions' &&
    filter?.add_point === true &&
    filter?.legacy_point_reconciliation_status === 'completed'
  );
}

/** The sweep's write that settles the owed row. */
function isSettledWrite(seen: Seen): boolean {
  if (seen.name !== 'update' || seen.collection !== 'conversions') return false;
  const updates = (seen.command.updates ?? []) as Array<{
    q?: { _id?: unknown };
    u?: { $set?: Record<string, unknown> };
  }>;
  return updates.some(
    (entry) =>
      String(entry.q?._id) === OWED_ID.toHexString() &&
      entry.u?.$set?.referral_bonus_dispatch_status === 'settled',
  );
}

/** What every tree needs: the models, the ledger stand-in, the lease. */
function commonProviders(state: TreeState) {
  return {
    imports: [
      MongooseModule.forFeature([
        { name: Conversion.name, schema: ConversionSchema },
        { name: Point.name, schema: PointSchema },
        { name: User.name, schema: UserSchema },
        { name: FeeRate.name, schema: FeeRateSchema },
        { name: ReferralPayout.name, schema: ReferralPayoutSchema },
        { name: Offer.name, schema: OfferSchema },
        { name: ReferralProgramme.name, schema: ReferralProgrammeSchema },
        {
          name: QuestProvisionalScoreLease.name,
          schema: QuestProvisionalScoreLeaseSchema,
        },
      ]),
    ],
    providers: [
      TasksService,
      ReferralProgrammeService,
      REFERRAL_PROGRAMME_PORT_PROVIDER,
      LEASE_PORT_PROVIDER,
      DAILY_POINTS_PORT_PROVIDER,
      {
        // The Point ledger, by its idempotency key, as `addPointsToUser`
        // writes it: a second credit with the same key is a no-op.
        provide: PointService,
        inject: [getModelToken(Point.name)],
        useFactory: (pointModel: Model<Point>) => ({
          hasOtherPurchaseCredit: async () => false,
          addPointsToUser: async (
            userId: string,
            points: number,
            conversionId: number,
            action: string | undefined,
            key: string,
          ) => {
            state.credits.push([userId, points, conversionId, action, key]);
            const entry = {
              user_id: new Types.ObjectId(userId),
              point: points,
              conversion_id: conversionId,
              type: 'add',
              action: action || 'purchase',
              idempotency_key: key,
            };
            try {
              await pointModel
                .findOneAndUpdate(
                  { idempotency_key: key },
                  { $setOnInsert: entry },
                  { upsert: true },
                )
                .exec();
            } catch (error) {
              if ((error as { code?: unknown })?.code !== 11000) throw error;
            }
            return {};
          },
        }),
      },
      {
        provide: NotificationService,
        useValue: { dispatch: async () => ({ status: 'sent' }) },
      },
      {
        provide: AnalyticsService,
        useValue: { capture: async () => undefined },
      },
    ],
  };
}

class ApiTreeModule {}
class WorkerTreeModule {}

/**
 * The API: both manual routes. Its process sets CRON_ENABLED=false, so its
 * run never claws back; this tree has no wallet adjustment store for the same
 * effect, because both trees share one `process.env` here.
 */
function apiTree(state: TreeState): DynamicModule {
  const common = commonProviders(state);
  return {
    module: ApiTreeModule,
    imports: [
      ...common.imports,
      MongooseModule.forFeature([
        // The tasks port reads quests for the special points; the award never does.
        { name: Quest.name, schema: QuestSchema },
        {
          name: QuestConversionTransition.name,
          schema: QuestConversionTransitionSchema,
        },
        {
          name: LegacyRewardManifestRecord.name,
          schema: LegacyRewardManifestSchema,
        },
      ]),
    ],
    controllers: [PointController, TasksController],
    providers: [
      ...common.providers,
      TasksRouteService,
      TASKS_PORT_PROVIDER,
      { provide: InvolveService, useValue: {} },
      { provide: ConversionIngestService, useValue: {} },
      { provide: QuestTaskTransactionService, useValue: {} },
      { provide: AffiliateProviderRegistry, useValue: {} },
      { provide: JobService, useValue: {} },
      { provide: WithdrawService, useValue: {} },
      { provide: OfferPendingReviewAlertService, useValue: {} },
      { provide: QuestMediaQaService, useValue: {} },
      { provide: QuestTaskCatalogService, useValue: {} },
      { provide: QuestRevisionService, useValue: {} },
    ],
  };
}

/** The worker: the cron, its flow health, and the clawback's store. */
function workerTree(state: TreeState): DynamicModule {
  const common = commonProviders(state);
  return {
    module: WorkerTreeModule,
    imports: [
      ...common.imports,
      MongooseModule.forFeature([
        { name: WalletAdjustment.name, schema: WalletAdjustmentSchema },
        { name: SchedulerHeartbeat.name, schema: SchedulerHeartbeatSchema },
        { name: ScheduledFlowHealth.name, schema: ScheduledFlowHealthSchema },
      ]),
    ],
    providers: [
      ...common.providers,
      ScheduledFlowHealthService,
      SCHEDULER_HEALTH_PORT_PROVIDER,
    ],
  };
}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

async function bootTree(uri: string, name: TreeName): Promise<Tree> {
  const state: TreeState = {
    name,
    commands: [],
    credits: [],
    takes: [],
    renewals: [],
    onAnswered: [],
    afterTake: [],
    afterRenew: [],
    renewalsInFlight: new Set(),
  };
  const superadmin = {
    canActivate: (context: ExecutionContext) => {
      context.switchToHttp().getRequest().user = {
        sub: 'overlap-admin',
        username: 'overlap@gogocash.co',
        role: 'superadmin',
        scope: { kind: 'hq' },
      };
      return true;
    },
  };
  const builder = Test.createTestingModule({
    imports: [
      MongooseModule.forRoot(uri, { retryAttempts: 0, monitorCommands: true }),
      name === 'api' ? apiTree(state) : workerTree(state),
    ],
  });
  for (const guard of [
    AuthAdminGuard,
    RolesGuard,
    FirebaseAuthGuard,
    RateLimitGuard,
    TermsAcceptanceGuard,
  ]) {
    builder.overrideGuard(guard).useValue(superadmin);
  }
  const app = (await builder.compile()).createNestApplication({
    logger: false,
  });
  app.useGlobalFilters(new SanitisedExceptionFilter());
  await app.init();
  const connection = app.get<Connection>(getConnectionToken());

  // Every command, and the answer to each, so a step can hold after a scan.
  const started = new Map<number, Seen>();
  const client = connection.getClient();
  client.on('commandStarted', (event) => {
    const seen: Seen = {
      name: event.commandName,
      collection: (event.command as Record<string, unknown>)[event.commandName],
      command: event.command as Record<string, unknown>,
    };
    started.set(event.requestId, seen);
    state.commands.push(seen);
  });
  client.on('commandSucceeded', (event) => {
    const seen = started.get(event.requestId);
    started.delete(event.requestId);
    if (!seen) return;
    if (state.arm?.after(seen)) {
      state.armed = state.arm.hold;
      state.arm = undefined;
    }
    for (const listener of state.onAnswered.slice()) listener(seen);
  });
  client.on('commandFailed', (event) => started.delete(event.requestId));

  // The tree's first settings read after its scan waits for the step's hold.
  const programme = app.get(ReferralProgrammeService);
  const settings = programme.rewardSettings.bind(programme);
  programme.rewardSettings = async () => {
    const hold = state.armed;
    state.armed = undefined;
    if (hold) {
      await injectedDelay();
      await hold();
    }
    return settings();
  };

  // What each take and renewal of this tree's own lease adapter answered.
  const leases = app.get(LeasePort);
  const acquire = leases.acquire.bind(leases);
  leases.acquire = async (key, ttlMs) => {
    await injectedDelay();
    const taken = await acquire(key, ttlMs);
    state.takes.push(taken);
    for (const listener of state.afterTake.slice()) listener();
    return taken;
  };
  const renew = leases.renew.bind(leases);
  leases.renew = async (lease, ttlMs) => {
    await injectedDelay();
    while (state.renewalsPaused) await state.renewalsPaused;
    const renewing = renew(lease, ttlMs);
    state.renewalsInFlight.add(renewing);
    try {
      const renewed = await renewing;
      state.renewals.push(renewed);
      for (const listener of state.afterRenew.slice()) listener();
      return renewed;
    } finally {
      state.renewalsInFlight.delete(renewing);
    }
  };

  const points = app.get(TasksService);
  Object.assign(points as object, { dailyPointsFenceTiming: SHORT_TIMING });
  let route: TasksRouteService | undefined;
  if (name === 'api') {
    route = app.get(TasksRouteService);
    Object.assign(route as object, { dailyPointsFenceTiming: SHORT_TIMING });
  }
  return Object.assign(state, { app, connection, points, route, leases });
}

/**
 * Holds `tree`'s renewals back from the store, as a stalled holder's are, and
 * resolves once every renewal already sent has its answer. Returns the call
 * that lets them through again.
 */
async function pauseRenewals(tree: Tree): Promise<() => void> {
  const resumed = deferred();
  tree.renewalsPaused = resumed.promise;
  await Promise.allSettled(tree.renewalsInFlight);
  return () => {
    tree.renewalsPaused = undefined;
    resumed.resolve();
  };
}

/** Resolves when `tree`'s driver has answered a command matching `match`. */
function answered(tree: Tree, match: (seen: Seen) => boolean): Promise<void> {
  const done = deferred();
  const listener = (seen: Seen) => {
    if (!match(seen)) return;
    tree.onAnswered.splice(tree.onAnswered.indexOf(listener), 1);
    done.resolve();
  };
  tree.onAnswered.push(listener);
  return done.promise;
}

function readyPurchase(id: Types.ObjectId, conversionId: number) {
  const base = {
    _id: id,
    conversion_id: conversionId,
    source: 'involve',
    provider_account: 'default',
    provider_conversion_id: `prov-${conversionId}`,
    offer_id: 101,
    merchant_id: 501,
    offer_name: 'Shop Alpha',
    user_id: MEMBER_ID,
    aff_sub1: `user_id:${MEMBER_ID.toHexString()}`,
    conversion_status: 'approved',
    currency: 'THB',
    sale_amount: 300,
    payout: 40,
    datetime_conversion: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000),
    legacy_point_reconciliation_status: 'ready',
    legacy_point_reconciliation_version: 1,
  };
  return { ...base, legacy_point_payout_key: legacyPurchasePointKey(base) };
}

/** A completed purchase whose inviter bonus failed `attempts` times. */
function owedPurchase(attempts: number) {
  return {
    ...readyPurchase(OWED_ID, 9203),
    add_point: true,
    legacy_point_reconciliation_status: 'completed',
    legacy_point_amount: 300,
    legacy_point_completed_at: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
    referral_bonus_dispatch_status: 'failed',
    referral_bonus_dispatch_attempts: attempts,
    referral_bonus_dispatch_next_attempt_at: new Date(Date.now() - 60_000),
  };
}

describeLocalMongo(
  'the manual daily points run and the midnight cron at once (#6403)',
  () => {
    let api: Tree;
    let worker: Tree;
    const savedEnv = new Map<string, string | undefined>();
    const logs = {
      warn: [] as string[],
      error: [] as string[],
      log: [] as string[],
    };
    let logSpies: jest.SpyInstance[] = [];

    beforeAll(async () => {
      for (const key of [
        FENCE_SWITCH,
        'CRON_ENABLED',
        'FIREBASE_API_KEY',
        'PURCHASE_PAYOUT_REPAIR',
        'REFERRAL_BONUS_SETTLE_ENABLED',
        'REFERRAL_BONUS_CLAWBACK_ENABLED',
        'REFERRAL_V2_ENABLED',
        'MAX_CAP_ENFORCE_FROM',
        'PAYOUT_RECORD_DUAL_WRITE_ENABLED',
      ]) {
        savedEnv.set(key, process.env[key]);
        delete process.env[key];
      }
      process.env.FIREBASE_API_KEY = SECRET;
      const uri = localMongoDatabaseUri(
        baseMongoUri!,
        `overlap_6403_${process.pid}_${Date.now()}`,
      );
      worker = await bootTree(uri, 'worker');
      api = await bootTree(uri, 'api');
      // The unique keys the money rows rely on, as production holds them.
      for (const model of [
        Conversion.name,
        Point.name,
        ReferralPayout.name,
        QuestProvisionalScoreLease.name,
      ]) {
        await worker.connection.model(model).createIndexes();
      }
    }, 60_000);

    afterAll(async () => {
      await worker?.connection.dropDatabase();
      await api?.app.close();
      await worker?.app.close();
      for (const [key, value] of savedEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }, 60_000);

    beforeEach(() => {
      logs.warn = [];
      logs.error = [];
      logs.log = [];
      logSpies = (['warn', 'error', 'log'] as const).map((level) =>
        jest
          .spyOn(Logger.prototype, level)
          .mockImplementation((message: unknown) => {
            logs[level].push(
              typeof message === 'string' ? message : JSON.stringify(message),
            );
          }),
      );
    });

    afterEach(() => {
      for (const spy of logSpies) spy.mockRestore();
      logSpies = [];
    });

    /** A fresh database state: the shared seed plus `conversions`. */
    async function reset(conversions: Record<string, unknown>[]) {
      const db = worker.connection;
      for (const name of [
        'conversions',
        'points',
        'referralpayouts',
        'users',
        'feerates',
        'offers',
        'referralprogrammes',
        'walletadjustments',
        LEASES,
        SCHEDULED_FLOW_HEALTH_COLLECTION,
      ]) {
        await db.collection(name).deleteMany({});
      }
      await db.collection('feerates').insertOne({
        _id: FEE_RATE_ID,
        system: 30,
        max_cap: 500,
        referral_bonus_percent: 15,
      });
      await db.collection('referralprogrammes').insertOne({
        _id: PROGRAMME_ID,
        inviter_reward_percent: 12,
        inviter_max_cap: 1,
      });
      await db.collection('offers').insertOne({
        _id: OFFER_ID,
        offer_id: 101,
        merchant_id: 501,
        offer_name: 'Shop Alpha',
        source: 'involve',
        status: 'approved',
        max_cap: 500,
      });
      await db.collection('users').insertMany([
        {
          _id: INVITER_ID,
          id_firebase: 'fb-inviter',
          username: 'inviter',
          email: 'inviter@gogocash.test',
          country: 'TH',
          market: 'TH',
        },
        {
          _id: MEMBER_ID,
          id_firebase: 'fb-member',
          username: 'member',
          email: 'member@gogocash.test',
          country: 'TH',
          market: 'TH',
          wallet_frozen: false,
          disabled: false,
          referred_by: INVITER_ID.toHexString(),
          referral_bonus_eligible: true,
        },
      ]);
      if (conversions.length) {
        await db
          .collection('conversions')
          .insertMany(conversions.map((row) => ({ ...row })));
      }
      for (const tree of [api, worker]) {
        tree.commands.length = 0;
        tree.credits.length = 0;
        tree.takes.length = 0;
        tree.renewals.length = 0;
        tree.onAnswered.length = 0;
        tree.afterTake.length = 0;
        tree.afterRenew.length = 0;
        tree.arm = undefined;
        tree.armed = undefined;
      }
    }

    const cron = () => worker.points.scheduledHandleCron();
    const savePoints = () =>
      request(api.app.getHttpServer()).get('/point/save-points');
    const updatePoints = () =>
      request(api.app.getHttpServer()).get(`/tasks/update-points/${SECRET}`);

    const row = (id: Types.ObjectId) =>
      worker.connection
        .collection('conversions')
        .findOne({ _id: id }) as Promise<Record<string, unknown> | null>;
    const count = (collection: string, filter: Record<string, unknown>) =>
      worker.connection.collection(collection).countDocuments(filter);
    const sentTo = (tree: Tree, collection: string) =>
      tree.commands.filter((seen) => seen.collection === collection);
    const flowHealth = () =>
      worker.connection
        .collection(SCHEDULED_FLOW_HEALTH_COLLECTION)
        .findOne({ _id: 'daily_points' as never }) as Promise<Record<
        string,
        unknown
      > | null>;

    /** The plan's first worst case, on both trees: each bonus attempt fails. */
    async function bothFailAtSix() {
      await reset([owedPurchase(6)]);
      const meet = new Rendezvous(['worker', 'api']);
      for (const tree of [worker, api]) {
        tree.arm = {
          after: isSweepScan,
          hold: async () => {
            await meet.arrive(tree.name);
            throw new Error('The settings read failed.');
          },
        };
      }
      const workerRun = tracked(worker, meet, cron());
      await within(meet.arrived('worker'), 'the worker read its owed row');
      const answer = await tracked(api, meet, savePoints());
      await workerRun;
      return { answer };
    }

    /**
     * The plan's second worst case: the worker pays the bonus, and the API's
     * attempt fails after reading the same row, landing after the worker's
     * settled write.
     */
    async function payThenFailAtSeven() {
      await reset([owedPurchase(7)]);
      const meet = new Rendezvous(['worker', 'api']);
      const workerSettled = answered(worker, isSettledWrite);
      worker.arm = {
        after: isSweepScan,
        hold: () => meet.arrive('worker'),
      };
      api.arm = {
        after: isSweepScan,
        hold: async () => {
          await meet.arrive('api');
          await within(workerSettled, "the worker's settled write");
          throw new Error('The settings read failed.');
        },
      };
      const workerRun = tracked(worker, meet, cron());
      await within(meet.arrived('worker'), 'the worker read its owed row');
      const answer = await tracked(api, meet, savePoints());
      await workerRun;
      return { answer };
    }

    /** Both trees pay one fresh purchase, held after the credit. */
    async function bothPayOnePurchase() {
      await reset([readyPurchase(PURCHASE_ID, 9201)]);
      const meet = new Rendezvous(['worker', 'api']);
      for (const tree of [worker, api]) {
        tree.arm = { after: isAwardScan, hold: () => meet.arrive(tree.name) };
      }
      const workerRun = tracked(worker, meet, cron());
      await within(meet.arrived('worker'), 'the worker credited the purchase');
      const answer = await tracked(api, meet, savePoints());
      await workerRun;
      return { answer };
    }

    describe('with the switch unset: today', () => {
      it('two runs that both fail at 6 attempts leave 8 and failed: the sweep never retries it, and it is never exhausted', async () => {
        const { answer } = await bothFailAtSix();

        expect(answer.status).toBe(200);
        const owed = await row(OWED_ID);
        expect({
          status: owed?.referral_bonus_dispatch_status,
          attempts: owed?.referral_bonus_dispatch_attempts,
        }).toEqual({ status: 'failed', attempts: 8 });
        // Never retried: the sweep's own filter, at any later night, skips it.
        const nextWeek = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
        expect(await count('conversions', unsettledBonusFilter(nextWeek))).toBe(
          0,
        );
        expect([sentTo(api, LEASES), sentTo(worker, LEASES)]).toEqual([[], []]);
      });

      it('at 7, a paying run then a failing one leave a paid bonus marked exhausted and reported as owed', async () => {
        const { answer } = await payThenFailAtSeven();

        expect(answer.status).toBe(200);
        const owed = await row(OWED_ID);
        expect({
          status: owed?.referral_bonus_dispatch_status,
          attempts: owed?.referral_bonus_dispatch_attempts,
          debt: classifyBonusDebt(owed as never, new Date()),
        }).toEqual({
          status: 'exhausted',
          attempts: 8,
          debt: { verdict: 'owed', reason: 'gave_up' },
        });
        // ...and yet it was paid: the bonus row and its payout row exist.
        expect([
          await count('conversions', {
            referral_bonus_source_conversion_id: 9203,
          }),
          await count('referralpayouts', { source_conversion_id: 9203 }),
        ]).toEqual([1, 1]);
        expect([sentTo(api, LEASES), sentTo(worker, LEASES)]).toEqual([[], []]);
      });

      it('both runs credit the same purchase: the keys keep one row each, and the ledger is called twice', async () => {
        const { answer } = await bothPayOnePurchase();

        expect(answer.status).toBe(200);
        expect([api.credits.length, worker.credits.length]).toEqual([1, 1]);
        expect([
          await count('points', {}),
          await count('conversions', {
            referral_bonus_source_conversion_id: 9201,
          }),
          await count('referralpayouts', { source_conversion_id: 9201 }),
        ]).toEqual([1, 1, 1]);
        expect([sentTo(api, LEASES), sentTo(worker, LEASES)]).toEqual([[], []]);
      });
    });

    describe('with DAILY_POINTS_FENCE_ENABLED=1', () => {
      beforeAll(() => {
        process.env[FENCE_SWITCH] = '1';
      });
      afterAll(() => {
        delete process.env[FENCE_SWITCH];
      });

      const inProgress = (path: string) => ({
        statusCode: 409,
        message: IN_PROGRESS,
        code: 'DAILY_POINTS_RUN_IN_PROGRESS',
        timestamp: expect.stringMatching(ISO_TIME),
        path,
      });

      it('the first worst case: one attempt is counted, and the API run answers 409 and sends nothing to conversions', async () => {
        const { answer } = await bothFailAtSix();

        // The row first: on main this is where the worst case shows.
        const owed = await row(OWED_ID);
        expect({
          status: owed?.referral_bonus_dispatch_status,
          attempts: owed?.referral_bonus_dispatch_attempts,
        }).toEqual({ status: 'failed', attempts: 7 });
        expect([answer.status, answer.body]).toEqual([
          409,
          inProgress('/point/save-points'),
        ]);
        expect(sentTo(api, 'conversions')).toEqual([]);
        // The worker held the lease, and let it go when its run ended.
        expect(worker.takes.map(Boolean)).toEqual([true]);
        expect(api.takes).toEqual([null]);
        expect(
          await count(LEASES, {
            lease_key: LEASE_KEY,
            expires_at: { $gt: new Date() },
          }),
        ).toBe(0);
      });

      it('the second worst case: settled is kept, one bonus row and one payout row, and the API run sends nothing to conversions', async () => {
        const { answer } = await payThenFailAtSeven();

        // The row first: on main this is where the worst case shows.
        const owed = await row(OWED_ID);
        expect({
          status: owed?.referral_bonus_dispatch_status,
          attempts: owed?.referral_bonus_dispatch_attempts,
          debt: classifyBonusDebt(owed as never, new Date()),
        }).toEqual({
          status: 'settled',
          attempts: 7,
          debt: { verdict: 'no_debt', reason: 'paid' },
        });
        expect([answer.status, answer.body]).toEqual([
          409,
          inProgress('/point/save-points'),
        ]);
        expect([
          await count('conversions', {
            referral_bonus_source_conversion_id: 9203,
          }),
          await count('referralpayouts', { source_conversion_id: 9203 }),
        ]).toEqual([1, 1]);
        expect(sentTo(api, 'conversions')).toEqual([]);
      });

      it('one purchase: one point, one bonus row and one payout row per key, one ledger call, and the API run sends nothing to conversions', async () => {
        const { answer } = await bothPayOnePurchase();

        expect([api.credits.length, worker.credits.length]).toEqual([0, 1]);
        expect([answer.status, answer.body]).toEqual([
          409,
          inProgress('/point/save-points'),
        ]);
        expect([
          await count('points', {}),
          await count('conversions', {
            referral_bonus_source_conversion_id: 9201,
          }),
          await count('referralpayouts', { source_conversion_id: 9201 }),
        ]).toEqual([1, 1, 1]);
        expect(sentTo(api, 'conversions')).toEqual([]);
      });

      it('GET /tasks/update-points answers the same 409 while the cron holds the lease, and sends nothing to conversions', async () => {
        await reset([readyPurchase(PURCHASE_ID, 9204)]);
        const release = deferred();
        const holding = deferred();
        worker.arm = {
          after: isAwardScan,
          hold: async () => {
            holding.resolve();
            await within(release.promise, 'the tasks route answered');
          },
        };
        const workerRun = cron();
        await within(holding.promise, 'the cron credited the purchase');

        const answer = await updatePoints();
        release.resolve();
        await workerRun;

        expect([answer.status, answer.body]).toEqual([
          409,
          inProgress(`/tasks/update-points/${SECRET}`),
        ]);
        expect(sentTo(api, 'conversions')).toEqual([]);
        expect(api.credits).toEqual([]);
        expect(worker.credits).toHaveLength(1);
      });

      it('the cron that meets a manual run logs it, tries again on its interval, and runs once the manual run lets go', async () => {
        await reset([readyPurchase(PURCHASE_ID, 9205)]);
        const workerWaited = deferred();
        worker.afterTake.push(() => {
          if (worker.takes.filter((take) => take === null).length >= 2) {
            workerWaited.resolve();
          }
        });
        const holding = deferred();
        api.arm = {
          after: isAwardScan,
          hold: async () => {
            holding.resolve();
            await within(workerWaited.promise, 'the cron tried twice');
          },
        };
        // Sent now: a supertest request sends only once it is awaited.
        const manual = Promise.resolve(savePoints());
        await within(holding.promise, 'the manual run credited the purchase');

        await cron();
        const answer = await manual;

        expect(answer.status).toBe(200);
        expect(worker.takes.length).toBeGreaterThanOrEqual(3);
        expect(worker.takes[worker.takes.length - 1]).not.toBeNull();
        expect(worker.takes.slice(0, -1).every((take) => take === null)).toBe(
          true,
        );
        expect(
          logs.warn.filter((line) => line.startsWith('Daily points cron')),
        ).toEqual([
          'Daily points cron: another run holds the lease (point:daily-points:v1). Trying again every 50 ms for up to 300 ms.',
        ]);
        expect(
          logs.log.filter((line) => line.startsWith('Daily points cron')),
        ).toEqual([
          expect.stringMatching(
            /^Daily points cron: took the lease on try \d+, after waiting \d+ ms\.$/,
          ),
        ]);
        // The night is green, and the purchase was paid once.
        expect((await flowHealth())?.last_outcome).toBe('ok');
        expect([api.credits.length, worker.credits.length]).toEqual([1, 0]);
        expect(await count('points', {})).toBe(1);
      });

      it('the cron that still finds the lease taken at its bound records failed and starts nothing', async () => {
        await reset([readyPurchase(PURCHASE_ID, 9206)]);
        await worker.connection.collection(LEASES).insertOne({
          lease_key: LEASE_KEY,
          owner_token: 'another-run',
          expires_at: new Date(Date.now() + 60 * 60 * 1000),
        });

        const outcome = await cron().then(
          () => 'resolved',
          (error: Error) => error.message,
        );

        const reason =
          "Daily points cron: another run still held the lease (point:daily-points:v1) after 300 ms, so tonight's run did not start.";
        expect(outcome).toBe(reason);
        // The first try and six more, 50 ms apart: 300 ms in all.
        expect(worker.takes).toEqual([
          null,
          null,
          null,
          null,
          null,
          null,
          null,
        ]);
        expect(
          logs.warn.filter((line) => line.startsWith('Daily points cron')),
        ).toHaveLength(1);
        expect(logs.error).toContain(reason);
        const health = await flowHealth();
        expect([health?.last_outcome, health?.last_error]).toEqual([
          'failed',
          reason,
        ]);
        expect(sentTo(worker, 'conversions')).toEqual([]);
        expect(worker.credits).toEqual([]);
      });

      it('a 1 s lease left by a crashed holder refuses one run, then admits the next', async () => {
        await reset([readyPurchase(PURCHASE_ID, 9207)]);
        // The crashed holder: it took the lease for 1 s and never let go.
        const crashed = await worker.leases.acquire(LEASE_KEY, 1_000);
        expect(crashed).not.toBeNull();

        const refused = await savePoints();
        await new Promise((done) => setTimeout(done, 1_300));
        const admitted = await savePoints();

        expect([refused.status, refused.body]).toEqual([
          409,
          inProgress('/point/save-points'),
        ]);
        expect(admitted.status).toBe(200);
        expect(api.credits).toHaveLength(1);
        expect((await row(PURCHASE_ID))?.add_point).toBe(true);
      });

      it('a lost renewal stops the run before its next row, and before the sweep, the settle and the clawback', async () => {
        await reset([
          readyPurchase(PURCHASE_ID, 9208),
          readyPurchase(SECOND_PURCHASE_ID, 9209),
        ]);
        const renewLost = deferred();
        api.afterRenew.push(() => {
          if (api.renewals.includes(false)) renewLost.resolve();
        });
        let rival: Lease | null = null;
        let holdFailure: unknown;
        api.arm = {
          after: isAwardScan,
          hold: async () => {
            try {
              // Another process takes the lease while the first row is held:
              // the record expires, and the rival's take wins it. A lease
              // expires only once its holder's renewals stop reaching the
              // store, so the API's are paused across the two steps. `renew`
              // matches the key and the token only: one that landed between
              // them would extend the lease again, and the take would answer
              // null.
              const resume = await pauseRenewals(api);
              try {
                await worker.connection
                  .collection(LEASES)
                  .updateOne(
                    { lease_key: LEASE_KEY },
                    { $set: { expires_at: new Date(0) } },
                  );
                rival = await worker.leases.acquire(LEASE_KEY, 60_000);
              } finally {
                // The next renewal meets the rival's token and is refused.
                resume();
              }
              await within(renewLost.promise, "the API's renewal was refused");
            } catch (error) {
              // The purchase writer swallows a failed rate read, so a hold
              // that failed would otherwise show only as a run that resolved.
              holdFailure = error;
              throw error;
            }
          },
        };

        const outcome = await api.points.handleCron().then(
          () => 'resolved',
          (error: Error) => error.message,
        );

        expect(holdFailure).toBeUndefined();
        expect(outcome).toBe(
          'The daily points run lost its lease (point:daily-points:v1) and stopped before its next step.',
        );
        // The row in flight finished; the next one was never started.
        expect(api.credits).toHaveLength(1);
        expect((await row(PURCHASE_ID))?.add_point).toBe(true);
        expect((await row(SECOND_PURCHASE_ID))?.add_point).toBeUndefined();
        expect(api.commands.filter(isSweepScan)).toEqual([]);
        // The rival keeps the lease: the lost run's release changed nothing.
        expect(rival).not.toBeNull();
        expect(
          await count(LEASES, {
            lease_key: LEASE_KEY,
            owner_token: (rival as Lease | null)?.ownerToken,
            expires_at: { $gt: new Date() },
          }),
        ).toBe(1);
      });
    });
  },
);
