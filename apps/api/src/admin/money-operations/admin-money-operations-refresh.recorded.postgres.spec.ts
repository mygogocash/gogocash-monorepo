import * as path from 'path';
import { Module } from '@nestjs/common';
import type { Pool } from 'pg';
import request from 'supertest';

import { AdminActivityPort } from 'src/admin/activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from 'src/admin/activity/admin-activity.postgres.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AdminActivityEvent } from 'src/admin/activity/schemas/admin-activity-event.schema';
import {
  pgPartnerRereadStandIn,
  seedPgMoneyOpsRuns,
} from 'src/admin/admin-f5-money-operations-pg.helpers';
import { seedPgMoneyConversions } from 'src/admin/admin-f5-money-pg.helpers';
import {
  bootPgAdminApp,
  describePgAdminF5Recorded,
  pgAdminRecordedHttp,
} from 'src/admin/admin-f5-pg-recording-kit';
import { AdminService } from 'src/admin/admin.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { checkEveryStepReplayed } from 'src/test-support/recorded-boot';
import { type RecordedRequest } from 'src/test-support/recorded-response';
import { JobService } from 'src/withdraw/cronjob/job.service';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { RECORDING_ADMIN } from '../brand-grouping/testing/recorded-effects';
import {
  asCaller,
  setStepClock,
} from '../brand-grouping/testing/recording-kit';
import { withEnv } from '../gogopass/testing/recorded-reads';
import { AdminMoneyOperationsController } from './admin-money-operations.controller';
import { AdminMoneyOperationsPort } from './admin-money-operations.port';
import { PostgresAdminMoneyOperationsAdapter } from './admin-money-operations.postgres.adapter';
import {
  AdminMoneyOperationsService,
  partnerRereadLockKey,
} from './admin-money-operations.service';
import {
  AdminMoneyOperation,
  AdminMoneyOperationPreview,
} from './schemas/admin-money-operation.schema';
import { type RereadScript } from './testing/partner-reread-stand-in';
import {
  COHORT,
  CONVERSIONS,
  EMPTY_COHORT,
  FROZEN_COHORT,
  MOVING_COHORT,
  SETTLED_COHORT,
  byId,
  byIdRow,
  partnerRow,
  previewRead,
  storedRow,
} from './testing/recorded-refresh-rows';
import {
  STEP_CLOCK,
  buildIndexFence,
  capturedProvider,
  forgetIndexFence,
  pinPreviewTokens,
  previewToken,
  type Row,
} from './testing/recording-effects';

const captured = capturedProvider(AdminMoneyOperationsService);
const readsRef: {
  current: ReturnType<typeof pgPartnerRereadStandIn> | undefined;
} = {
  current: undefined,
};

@Module({
  imports: [AdminScopeModule],
  controllers: [AdminMoneyOperationsController],
  providers: [
    AdminMoneyOperationsService,
    AdminActivityService,
    {
      provide: AdminActivityPort,
      inject: [POSTGRES_POOL],
      useFactory: (pool: Pool) => new PostgresAdminActivityAdapter(pool),
    },
    {
      provide: AdminMoneyOperationsPort,
      inject: [POSTGRES_POOL],
      useFactory: (pool: Pool) => new PostgresAdminMoneyOperationsAdapter(pool),
    },
    RolesGuard,
    captured.provider,
    { provide: AdminService, useValue: {} },
    { provide: ConversionIngestService, useValue: {} },
    {
      provide: JobService,
      useValue: {
        previewInvolveCohortReRead: (cohort: string, options: Row) =>
          readsRef.current!.standIn.previewInvolveCohortReRead(cohort, options),
        reconcileInvolveHistoricalCohorts: (options: Row) =>
          readsRef.current!.standIn.reconcileInvolveHistoricalCohorts(options),
        syncConversionByConversionId: (conversionId: string) =>
          readsRef.current!.standIn.syncConversionByConversionId(conversionId),
        syncOptimiseConversions: (start: string, end: string) =>
          readsRef.current!.standIn.syncOptimiseConversions(start, end),
        syncAccesstradeConversions: (start: string, end: string) =>
          readsRef.current!.standIn.syncAccesstradeConversions(start, end),
      },
    },
  ],
})
class PartnerRereadPgRecordedModule {}

const MINUTE_MS = 60_000;
const RECONCILE = 'INVOLVE_RECONCILIATION_ENABLED';
const PARTNER = 'ADMIN_PARTNER_REFRESH_APPLY_ENABLED';
const RE_READ_OFF = { [RECONCILE]: 'false' };
const APPLY_ON = { [PARTNER]: '1' };

const BASE = '/admin/money-operations';
const post = (path: string, body: unknown): RecordedRequest => ({
  method: 'POST',
  path: `${BASE}/${path}`,
  body,
});
const MONTH_PREVIEW = 'involve-refresh/preview';
const MONTH_APPLY = 'involve-refresh/apply';
const IDS_PREVIEW = 'involve-reread-ids/preview';
const IDS_APPLY = 'involve-reread-ids/apply';
const PARTNER_PREVIEW = 'partner-refresh/preview';
const PARTNER_APPLY = 'partner-refresh/apply';

/** The number and letter a step's name starts with (`244b`). */
const stepKey = (name: string) => /^\d+[a-z]?/.exec(name)?.[0] ?? '0';
/** The request id of a step's apply: the same text for the same step. */
const requestId = (name: string) =>
  `recorded-request-${stepKey(name).padStart(4, '0')}`;
const REASON = 'Synthetic reason: checked against the partner export';

/** The confirm fields of a step's apply, naming the step's first preview. */
const confirmFor = (name: string, body: Row): Row => ({
  reason: REASON,
  confirm: true,
  preview_token: previewToken(name, 1),
  idempotency_key: requestId(name),
  ...body,
});

const monthPreview = (cohort: unknown = COHORT) =>
  post(MONTH_PREVIEW, { cohort });
const monthApply =
  (body: Row = {}) =>
  (name: string) =>
    post(MONTH_APPLY, confirmFor(name, { cohort: COHORT, ...body }));
const idsPreview = (ids: unknown) => post(IDS_PREVIEW, { conversion_ids: ids });
const idsApply =
  (ids: unknown, body: Row = {}) =>
  (name: string) =>
    post(IDS_APPLY, confirmFor(name, { conversion_ids: ids, ...body }));
const partnerPreview = (body: Row) => post(PARTNER_PREVIEW, body);
const partnerApply = (body: Row) => (name: string) =>
  post(PARTNER_APPLY, confirmFor(name, body));

const APPROVER: Row = { role: 'approver' };
const SUPPORT: Row = { role: 'support' };
const VIEWER: Row = { role: 'viewer' };
const CUSTOM = (...permissions: string[]): Row => ({
  role: 'custom-role-recorded',
  permissions,
});
const COUNTRY = (...codes: string[]): Row => ({
  scope: { kind: 'country', countryCodes: codes },
});
const REGION = (...ids: string[]): Row => ({
  scope: { kind: 'region', regionIds: ids },
});
const SECOND_ADMIN: Row = {
  sub: 'second-admin',
  username: 'second@example.invalid',
};
const NO_IDENTITY: Row = { sub: undefined };

/** What the month preview read (`previewInvolveCohortReRead`) answers. */
const monthRead = (
  rows: Row[],
  extra: Row = {},
  cohort: string = COHORT,
): Row => ({
  cohort,
  cohortInLookback: true,
  rows,
  pagesRead: 1,
  ...extra,
});

/** What the month re-read (`reconcileInvolveHistoricalCohorts`) answers. */
const monthRun = (month: Row = {}, extra: Row = {}): Row => ({
  cohorts: [
    {
      cohort: COHORT,
      start: '2099-10-01',
      end: '2099-10-31',
      ingested: 2,
      skippedFinal: 1,
      skippedBackwards: 1,
      skippedNeverStoredBeforeFloor: 1,
      failedRows: 0,
      ...month,
    },
  ],
  totalIngested: 2,
  ...extra,
});

/** A row the Involve month re-read stores that we did not hold. */
const NEW_MONTH_ROW: Row = {
  _id: storedRow(90),
  conversion_id: 9690,
  source: 'involve',
  offer_id: 401,
  offer_name: 'Synthetic Shop 401',
  payout: 0.019,
  currency: 'THB',
  conversion_status: 'pending',
  datetime_conversion: new Date('2099-10-20T03:00:00.000Z'),
  updatedAt: new Date('2099-11-15T05:00:00.000Z'),
};

/** The month preview and re-read most month steps use. */
const MONTH_SCRIPT: RereadScript = {
  cohortPreview: monthRead([
    previewRead(partnerRow(9601, 'approved', { payout: 24.958 }), 'pending'),
    previewRead(partnerRow(9690, 'pending', { payout: 0.019 }), undefined),
  ]),
  reconcile: {
    writes: [
      {
        update: storedRow(1),
        set: {
          conversion_status: 'approved',
          updatedAt: new Date('2099-11-15T05:00:00.000Z'),
        },
      },
      { insert: NEW_MONTH_ROW },
    ],
    answer: monthRun(),
  },
};

/** A month script whose re-read answers `answer` and writes nothing. */
const runAnswers = (answer: Row): RereadScript => ({
  cohortPreview: MONTH_SCRIPT.cohortPreview,
  reconcile: { answer },
});

/** An IDs-box script: ID 1's re-read moves it to approved. */
const ID_SCRIPT: RereadScript = {
  sync: {
    [byId(1)]: {
      writes: [{ update: byIdRow(1), set: { conversion_status: 'approved' } }],
    },
  },
};

/** A row an Optimise month pull stores that we did not hold. */
const NEW_OPTIMISE_ROW: Row = {
  _id: storedRow(91),
  conversion_id: 9791,
  source: 'optimise',
  offer_id: 701,
  offer_name: 'Synthetic Shop 701',
  payout: 6.369999999999999,
  currency: 'THB',
  conversion_status: 'pending',
  datetime_conversion: new Date('2099-10-21T03:00:00.000Z'),
};
const NETWORK_SCRIPT: RereadScript = {
  network: { writes: [{ insert: NEW_OPTIMISE_ROW }] },
};

type SetupKit = {
  name: string;
  /** An unrecorded request as the caller (with `as`); it must answer `expect`. */
  send(
    req: RecordedRequest,
    options?: { as?: Row; expect?: number[] },
  ): Promise<request.Response>;
  /** The stored runs and previews, through the second connection. */
  operations(): {
    insertOne(row: Row): Promise<unknown>;
    insertMany(rows: Row[]): Promise<unknown>;
    updateOne(
      filter: Row,
      update: { $set?: Row; $unset?: Row } | Array<{ $set?: Row }>,
    ): Promise<unknown>;
  };
  previews(): {
    insertOne(row: Row): Promise<unknown>;
    updateMany(filter: Row, update: { $set?: Row }): Promise<unknown>;
  };
  /** Moves the frozen clock by `ms`. */
  tick(ms: number): void;
};

type Fail = {
  model: string;
  method: string;
  calls: number[];
  how?: 'exec' | 'reject';
};

type Opts = {
  /** The recorded request's caller, changed from the head-office Super Admin. */
  as?: Row;
  /** Variables for the set-up and the recorded request. */
  env?: Record<string, string | undefined>;
  /** Variables for the set-up only, when they differ. */
  setupEnv?: Record<string, string | undefined>;
  script?: RereadScript;
  /** Conversions a step adds to the seed. */
  extra?: Row[];
  setup?: (kit: SetupKit) => Promise<void>;
  fail?: Fail[];
  /** Runs before the first call of `model.method` (a write the code awaits). */
  seam?: {
    model: string;
    method: string;
    competitor: (kit: SetupKit) => Promise<unknown>;
  };
  /** The index fence's own steps. */
  fence?: 'build' | 'fails';
  /**
   * Another request ends this step's run as stale while its partner read
   * runs (the stand-in's `during`), as a run past its lock's time would be.
   */
  lateFinish?: true;
};
type Step = [
  name: string,
  req: RecordedRequest | ((name: string) => RecordedRequest),
  opts?: Opts,
];

const read = (model: string, method: string, ...calls: number[]): Fail => ({
  model,
  method,
  calls,
});
const write = (model: string, method: string, ...calls: number[]): Fail => ({
  model,
  method,
  calls,
  how: 'reject',
});
const ACTIVITY = AdminActivityEvent.name;
const RUNS = AdminMoneyOperation.name;
const PREVIEWS = AdminMoneyOperationPreview.name;
const CONVERSION = Conversion.name;

/** Set-up: the month preview of `cohort`, by the caller or by `as`. */
const monthPreviewed =
  (cohort: string = COHORT, as: Row = {}) =>
  async (kit: SetupKit) => {
    await kit.send(monthPreview(cohort), { as });
  };

/** Set-up: the preview, then the apply itself, both as the caller. */
const monthApplied =
  (expect: number[] = [201]) =>
  async (kit: SetupKit) => {
    await kit.send(monthPreview());
    await kit.send(monthApply()(kit.name), { expect });
  };

/** Changes the step's own stored run after `monthApplied`. */
const thenRun =
  (change: (kit: SetupKit) => Record<string, unknown> | unknown[]) =>
  async (kit: SetupKit) => {
    await monthApplied()(kit);
    await kit
      .operations()
      .updateOne(
        { idempotency_key: requestId(kit.name) },
        change(kit) as never,
      );
  };

/** A run of another admin that holds `lockKey`, started `minutes` ago. */
const holding =
  (operation: string, lockKey: string, minutes: number) =>
  async (kit: SetupKit) => {
    await kit.operations().insertOne({
      idempotency_key: 'recorded-request-holder',
      operation,
      lock_key: lockKey,
      status: 'running',
      actor_id: 'second-admin',
      actor_label: 'second@example.invalid',
      reason: 'Synthetic reason of an earlier run',
      params_key: 'recorded params of an earlier run',
      preview_token: 'recorded-token-of-an-earlier-run',
      started_at: new Date(Date.now() - minutes * MINUTE_MS),
    });
  };

const MONTH_LOCK = partnerRereadLockKey('involve', { cohort: COHORT });
const IDS_LOCK = partnerRereadLockKey('involve', {
  conversion_ids: [byId(1), byId(2)],
});

/** Set-up steps one after another. */
const both =
  (...steps: Array<(kit: SetupKit) => Promise<void>>) =>
  async (kit: SetupKit) => {
    for (const step of steps) await step(kit);
  };

/** A stored preview the routes cannot make today (kind, params as named). */
const storedPreview = (paramsKey: string) => async (kit: SetupKit) => {
  await kit.previews().insertOne({
    token: previewToken(kit.name, 1),
    kind: 'partner.refresh',
    actor_id: 'recorder-admin',
    params_key: paramsKey,
    state_hash: 'recorded-state-of-a-stored-preview',
    summary: {},
    expires_at: new Date(Date.now() + 15 * MINUTE_MS),
  });
};

const INDEX_STEPS: Step[] = [
  [
    '01-first-preview-builds-the-index-fence-before-it-writes',
    idsPreview([byId(1)]),
    { fence: 'build' },
  ],
  [
    '02-index-fence-that-cannot-be-built-refuses-with-503-and-saves-nothing',
    idsPreview([byId(1)]),
    { fence: 'fails' },
  ],
  [
    '03-apply-whose-index-fence-cannot-be-built-refuses-with-503-before-any-read',
    idsApply([byId(1)]),
    {
      fence: 'fails',
      setup: async (kit) => {
        await kit.send(idsPreview([byId(1)]));
      },
    },
  ],
];

const MONTH_PREVIEW_STEPS: Step[] = [
  [
    '100-month-preview-reads-the-partner-rows-and-our-month-and-saves-what-it-showed',
    monthPreview(),
    {
      script: {
        cohortPreview: monthRead([
          previewRead(
            partnerRow(9601, 'approved', { payout: 24.958 }),
            'pending',
          ),
          previewRead(partnerRow(9603, 'approved'), 'approved'),
          previewRead(
            partnerRow(9690, 'pending', { payout: 0.019 }),
            undefined,
          ),
        ]),
      },
    },
  ],
  [
    '101-stored-rows-that-move-are-grouped-by-change-with-their-exact-commission-per-currency',
    monthPreview(),
    {
      script: {
        // The changes arrive in the reverse order of their keys.
        cohortPreview: monthRead([
          previewRead(
            partnerRow(9607, 'approved', {
              payout: 12.345678,
              currency: 'usd ',
            }),
            'processing',
          ),
          previewRead(
            partnerRow(9602, 'rejected', { payout: 99.999 }),
            'pending',
          ),
          previewRead(
            partnerRow(9601, 'approved', { payout: 24.958 }),
            'pending',
          ),
          previewRead(
            partnerRow(9608, 'approved', { payout: 0.30000000000000004 }),
            'pending',
          ),
          previewRead(
            partnerRow(9611, 'approved', {
              payout: 2.675,
              currency: undefined,
            }),
            ' PENDING ',
          ),
        ]),
      },
    },
  ],
  [
    '102-stored-rows-the-partner-reports-the-same-are-unchanged-and-paid-reads-as-approved',
    monthPreview(),
    {
      script: {
        cohortPreview: monthRead([
          previewRead(partnerRow(9603, 'approved'), 'approved'),
          previewRead(partnerRow(9604, 'approved'), 'paid'),
          previewRead(partnerRow(9609, ' PAID '), 'approved'),
          previewRead(partnerRow(9601, undefined), 'pending'),
          previewRead(partnerRow(9608, 7), 'pending'),
        ]),
      },
    },
  ],
  [
    '103-held-rows-are-counted-apart-and-never-as-a-change',
    monthPreview(),
    {
      script: {
        cohortPreview: monthRead([
          previewRead(partnerRow(9606, 'approved'), 'quarantined'),
          previewRead(partnerRow(9605, 'rejected'), ' Quarantined '),
        ]),
      },
    },
  ],
  [
    '104-skipped-rows-are-counted-by-the-rule-that-skips-them',
    monthPreview(),
    {
      script: {
        cohortPreview: monthRead([
          previewRead(
            partnerRow(9603, 'pending'),
            'approved',
            'skip_backwards',
          ),
          previewRead(
            partnerRow(9605, 'approved'),
            'rejected',
            'skip_final_outside_lookback',
          ),
          previewRead(
            partnerRow(9680, 'approved'),
            undefined,
            'skip_never_stored_before_floor',
          ),
          previewRead(
            partnerRow(9681, 'pending'),
            undefined,
            'skip_never_stored_before_floor',
          ),
        ]),
      },
    },
  ],
  [
    '105-rows-we-never-stored-are-counted-by-the-status-involve-gives-them-with-their-commission',
    monthPreview(),
    {
      script: {
        // The statuses arrive in the reverse order of their names.
        cohortPreview: monthRead([
          previewRead(
            partnerRow(9694, 'Rejected ', { payout: -24.958 }),
            undefined,
          ),
          previewRead(
            partnerRow(9692, 'pending', { payout: 0.019 }),
            undefined,
          ),
          previewRead(
            partnerRow(9693, undefined, { payout: ' 97.87 ' }),
            undefined,
          ),
          previewRead(
            partnerRow(9691, 'approved', { payout: 24.958 }),
            undefined,
          ),
          previewRead(
            partnerRow(9695, 'approved', {
              payout: 12.345678,
              currency: 'USD',
            }),
            undefined,
          ),
        ]),
      },
    },
  ],
  [
    '106-a-never-stored-payout-the-ingest-would-hold-adds-no-money-and-is-counted-as-unknown',
    monthPreview(),
    {
      script: {
        cohortPreview: monthRead([
          previewRead(
            partnerRow(9681, 'approved', { payout: 74835839.85 }),
            undefined,
          ),
          previewRead(
            partnerRow(9682, 'pending', { payout: 'n/a' }),
            undefined,
          ),
          previewRead(partnerRow(9683, 'pending', { payout: true }), undefined),
          previewRead(partnerRow(9684, 'pending', { payout: 0.03 }), undefined),
        ]),
      },
    },
  ],
  [
    '107-a-never-stored-row-with-no-payout-adds-no-money-and-is-not-unknown',
    monthPreview(),
    {
      script: {
        cohortPreview: monthRead([
          previewRead(
            partnerRow(9685, 'pending', { payout: undefined }),
            undefined,
          ),
          previewRead(partnerRow(9686, 'pending', { payout: null }), undefined),
          previewRead(
            partnerRow(9687, 'pending', { payout: '   ' }),
            undefined,
          ),
          previewRead(partnerRow(9688, 'pending', { payout: '' }), undefined),
        ]),
      },
    },
  ],
  [
    '108-a-never-stored-payout-below-a-millionth-is-written-out-without-an-exponent',
    monthPreview(),
    {
      script: {
        cohortPreview: monthRead([
          previewRead(partnerRow(9671, 'pending', { payout: 1e-7 }), undefined),
          previewRead(
            partnerRow(9672, 'pending', { payout: -1.5e-7 }),
            undefined,
          ),
          previewRead(
            partnerRow(9673, 'pending', { payout: 0.000001 }),
            undefined,
          ),
        ]),
      },
    },
  ],
  [
    '109-an-id-read-twice-is-one-row-the-later-read-unless-it-moves-a-final-status-back',
    monthPreview(),
    {
      script: {
        cohortPreview: monthRead([
          previewRead(
            partnerRow('9661', 'approved', { payout: 24.958 }),
            undefined,
          ),
          previewRead(
            partnerRow(9661, 'pending', { payout: 0.019 }),
            undefined,
          ),
          previewRead(
            partnerRow('9662', 'pending', { payout: 0.019 }),
            undefined,
          ),
          previewRead(
            partnerRow(' 9662 ', 'approved', { payout: 24.958 }),
            undefined,
          ),
          previewRead(
            partnerRow('9663', 'approved', { payout: 2.675 }),
            undefined,
          ),
          previewRead(
            partnerRow('09663', 'rejected', { payout: 99.999 }),
            undefined,
          ),
        ]),
      },
    },
  ],
  [
    '110-rows-with-no-usable-id-are-each-a-row-of-their-own',
    monthPreview(),
    {
      script: {
        cohortPreview: monthRead([
          previewRead(
            partnerRow('abc', 'pending', { payout: 0.019 }),
            undefined,
          ),
          previewRead(
            partnerRow('abc', 'pending', { payout: 0.019 }),
            undefined,
          ),
          previewRead(
            partnerRow(undefined, 'pending', { payout: 0.019 }),
            undefined,
          ),
          previewRead(partnerRow(1.5, 'pending', { payout: 0.019 }), undefined),
          previewRead(
            partnerRow('9007199254740993', 'pending', { payout: 0.019 }),
            undefined,
          ),
          // Past the safe range, both ids read as the same number.
          previewRead(
            partnerRow('9007199254740992', 'pending', { payout: 0.019 }),
            undefined,
          ),
          previewRead(partnerRow('', 'pending', { payout: 0.019 }), undefined),
        ]),
      },
    },
  ],
  [
    '112-samples-stop-at-fifty-and-every-change-is-still-counted',
    monthPreview(),
    {
      script: {
        cohortPreview: monthRead(
          Array.from({ length: 51 }, (_, i) =>
            previewRead(
              partnerRow(9500 + i, 'approved', { payout: 1 }),
              'pending',
            ),
          ),
        ),
      },
    },
  ],
  [
    '113-a-stored-row-whose-partner-payout-is-not-a-plain-decimal-fails-the-preview-with-500',
    monthPreview(),
    {
      script: {
        cohortPreview: monthRead([
          previewRead(
            partnerRow(9601, 'approved', { payout: '12,50' }),
            'pending',
          ),
        ]),
      },
    },
  ],
  [
    '114-a-stored-row-whose-partner-payout-prints-with-an-exponent-fails-the-preview-with-500',
    monthPreview(),
    {
      script: {
        cohortPreview: monthRead([
          previewRead(
            partnerRow(9601, 'approved', { payout: 1e-7 }),
            'pending',
          ),
        ]),
      },
    },
  ],
  [
    '115-a-preview-stopped-at-its-page-cap-says-it-is-cut',
    monthPreview(),
    {
      script: {
        cohortPreview: monthRead(
          [previewRead(partnerRow(9603, 'approved'), 'approved')],
          { pagesRead: 50, truncated: 'page_cap' },
        ),
      },
    },
  ],
  [
    '116-a-month-outside-the-lookback-says-so',
    monthPreview(),
    {
      script: {
        cohortPreview: monthRead(
          [previewRead(partnerRow(9603, 'approved'), 'approved')],
          { cohortInLookback: false },
        ),
      },
    },
  ],
  [
    '117-switch-off-the-preview-still-answers-and-says-the-re-read-is-off',
    monthPreview(),
    { env: RE_READ_OFF, script: MONTH_SCRIPT },
  ],
  [
    '118-switch-set-to-False-keeps-the-re-read-on',
    monthPreview(),
    { env: { [RECONCILE]: 'False' }, script: MONTH_SCRIPT },
  ],
  [
    '119-a-month-we-hold-no-row-of-reads-zero-and-no-verdict',
    monthPreview(EMPTY_COHORT),
    { script: { cohortPreview: monthRead([], {}, EMPTY_COHORT) } },
  ],
  [
    '120-a-month-whose-open-rows-stopped-moving-reads-frozen',
    monthPreview(FROZEN_COHORT),
    { script: { cohortPreview: monthRead([], {}, FROZEN_COHORT) } },
  ],
  [
    '121-a-month-with-no-open-row-reads-resolved',
    monthPreview(SETTLED_COHORT),
    { script: { cohortPreview: monthRead([], {}, SETTLED_COHORT) } },
  ],
  [
    '122-an-older-month-whose-open-row-moved-five-days-ago-reads-settling',
    monthPreview(MOVING_COHORT),
    { script: { cohortPreview: monthRead([], {}, MOVING_COHORT) } },
  ],
  [
    '123-the-month-of-the-clock-is-read',
    monthPreview('2099-11'),
    { script: { cohortPreview: monthRead([], {}, '2099-11') } },
  ],
  [
    '124-the-next-month-is-refused-as-a-future-month-before-anything-is-read',
    monthPreview('2099-12'),
    { script: MONTH_SCRIPT },
  ],
  ['125-month-13-is-refused', monthPreview('2099-13')],
  ['126-a-month-without-its-leading-zero-is-refused', monthPreview('2099-1')],
  ['127-no-month-is-refused', post(MONTH_PREVIEW, {})],
  ['128-a-month-sent-as-a-number-is-refused', monthPreview(209910)],
  [
    '129-another-body-key-is-refused',
    post(MONTH_PREVIEW, { cohort: COHORT, offer_id: 401 }),
  ],
  [
    '130-country-team-is-refused-as-head-office-only',
    monthPreview(),
    { as: COUNTRY('TH'), script: MONTH_SCRIPT },
  ],
  [
    '131-region-team-is-refused-as-head-office-only',
    monthPreview(),
    { as: REGION('sea'), script: MONTH_SCRIPT },
  ],
  [
    '132-country-team-with-no-country-is-refused',
    monthPreview(),
    { as: COUNTRY(), script: MONTH_SCRIPT },
  ],
  [
    '133-approver-previews-a-month',
    monthPreview(),
    { as: APPROVER, script: MONTH_SCRIPT },
  ],
  ['134-support-is-refused', monthPreview(), { as: SUPPORT }],
  ['135-viewer-is-refused', monthPreview(), { as: VIEWER }],
  [
    '136-custom-role-holding-conversion-manage-previews-a-month',
    monthPreview(),
    { as: CUSTOM('conversion:manage'), script: MONTH_SCRIPT },
  ],
  [
    '137-custom-role-without-conversion-manage-is-refused',
    monthPreview(),
    { as: CUSTOM('withdraw:approve') },
  ],
  [
    '138-admin-with-no-identity-is-refused-before-anything-is-read',
    monthPreview(),
    { as: NO_IDENTITY, script: MONTH_SCRIPT },
  ],
  [
    '139-partner-read-fails-and-nothing-is-saved',
    monthPreview(),
    { script: { cohortPreview: 'fails' } },
  ],
  [
    '140-our-month-count-fails-and-nothing-is-saved',
    monthPreview(),
    { script: MONTH_SCRIPT, fail: [read(CONVERSION, 'aggregate', 1)] },
  ],
  [
    '141-preview-write-fails',
    monthPreview(),
    { script: MONTH_SCRIPT, fail: [write(PREVIEWS, 'create', 1)] },
  ],
];

const MONTH_APPLY_STEPS: Step[] = [
  [
    '200-apply-re-reads-the-month-between-a-start-and-a-finish-entry',
    monthApply(),
    { script: MONTH_SCRIPT, setup: monthPreviewed() },
  ],
  [
    '201-a-month-the-run-did-not-read-answers-zero-and-no-cut',
    monthApply(),
    {
      script: runAnswers({ cohorts: [], totalIngested: 0 }),
      setup: monthPreviewed(),
    },
  ],
  [
    '202-a-month-whose-partner-read-failed-says-so',
    monthApply(),
    {
      script: runAnswers({
        cohorts: [],
        totalIngested: 0,
        failedCohorts: [COHORT],
      }),
      setup: monthPreviewed(),
    },
  ],
  [
    '203-a-month-left-for-a-later-run-says-so',
    monthApply(),
    {
      script: runAnswers({
        cohorts: [],
        totalIngested: 0,
        deferredCohorts: [COHORT],
      }),
      setup: monthPreviewed(),
    },
  ],
  [
    '204-a-month-cut-by-the-run-budget-says-so',
    monthApply(),
    {
      script: runAnswers(monthRun({ truncated: 'budget', failedRows: 3 })),
      setup: monthPreviewed(),
    },
  ],
  [
    '205-a-run-that-names-only-other-months-answers-zero-for-this-one',
    monthApply(),
    {
      script: runAnswers({
        cohorts: [
          {
            cohort: MOVING_COHORT,
            start: '2099-09-01',
            end: '2099-09-30',
            ingested: 5,
            skippedFinal: 2,
            skippedBackwards: 2,
            skippedNeverStoredBeforeFloor: 2,
            failedRows: 2,
            truncated: 'page_cap',
          },
        ],
        totalIngested: 5,
        failedCohorts: [MOVING_COHORT],
        deferredCohorts: [FROZEN_COHORT],
      }),
      setup: monthPreviewed(),
    },
  ],
  [
    '206-a-run-that-says-the-re-read-is-off-is-refused-with-only-its-start-entry',
    monthApply(),
    {
      script: runAnswers({ cohorts: [], totalIngested: 0, skipped: true }),
      setup: monthPreviewed(),
    },
  ],
  [
    '207-switch-off-refuses-the-apply-before-anything-is-read',
    monthApply(),
    {
      env: RE_READ_OFF,
      setupEnv: {},
      script: MONTH_SCRIPT,
      setup: monthPreviewed(),
    },
  ],
  [
    '208-switch-set-to-False-lets-the-apply-run',
    monthApply(),
    {
      env: { [RECONCILE]: 'False' },
      script: MONTH_SCRIPT,
      setup: monthPreviewed(),
    },
  ],
  [
    '209-a-future-month-is-refused-before-the-run',
    monthApply({ cohort: '2099-12' }),
    { script: MONTH_SCRIPT },
  ],
  [
    '210-approver-is-refused-the-apply',
    monthApply(),
    { as: APPROVER, script: MONTH_SCRIPT, setup: monthPreviewed() },
  ],
  [
    '211-custom-role-holding-conversion-manage-is-refused-the-apply',
    monthApply(),
    {
      as: CUSTOM('conversion:manage'),
      script: MONTH_SCRIPT,
      setup: monthPreviewed(),
    },
  ],
  [
    '212-country-team-super-admin-is-refused-as-head-office-only',
    monthApply(),
    { as: COUNTRY('TH'), script: MONTH_SCRIPT, setup: monthPreviewed() },
  ],
  [
    '212b-country-team-with-the-switch-off-is-refused-as-head-office-only-first',
    monthApply(),
    {
      as: COUNTRY('TH'),
      env: RE_READ_OFF,
      setupEnv: {},
      script: MONTH_SCRIPT,
      setup: monthPreviewed(),
    },
  ],
  [
    '213-admin-with-no-identity-is-refused',
    monthApply(),
    { as: NO_IDENTITY, script: MONTH_SCRIPT, setup: monthPreviewed() },
  ],
  [
    '214-a-reason-of-9-characters-is-refused',
    monthApply({ reason: '123456789' }),
  ],
  [
    '215-a-reason-of-9-characters-with-spaces-around-it-is-refused',
    monthApply({ reason: '   123456789   ' }),
  ],
  [
    '216-a-reason-of-10-characters-after-trimming-runs-and-is-stored-trimmed',
    monthApply({ reason: '  1234567890  ' }),
    { script: MONTH_SCRIPT, setup: monthPreviewed() },
  ],
  [
    '217-a-reason-of-501-characters-is-refused',
    monthApply({ reason: 'r'.repeat(501) }),
  ],
  ['218-confirm-false-is-refused', monthApply({ confirm: false })],
  [
    '219-confirm-sent-as-the-text-true-is-refused',
    monthApply({ confirm: 'true' }),
  ],
  [
    '220-a-preview-token-of-15-characters-is-refused',
    monthApply({ preview_token: 'recorded-token1' }),
  ],
  [
    '221-a-request-id-with-a-dot-is-refused',
    monthApply({ idempotency_key: 'recorded.request.0221' }),
  ],
  [
    '222-no-request-id-is-refused',
    (name) => {
      const body = { ...confirmFor(name, { cohort: COHORT }) };
      delete body.idempotency_key;
      return post(MONTH_APPLY, body);
    },
  ],
  ['223-another-body-key-is-refused', monthApply({ offer_id: 401 })],
  [
    '230-apply-with-no-preview-is-refused-and-writes-nothing',
    monthApply(),
    { script: MONTH_SCRIPT },
  ],
  [
    '231-apply-naming-a-preview-of-another-kind-is-refused',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: async (kit) => {
        await kit.send(idsPreview([byId(1)]));
      },
    },
  ],
  [
    '232-apply-naming-another-admins-preview-is-refused',
    monthApply(),
    { script: MONTH_SCRIPT, setup: monthPreviewed(COHORT, SECOND_ADMIN) },
  ],
  [
    '233-apply-naming-a-preview-of-another-month-is-refused',
    monthApply(),
    {
      script: {
        ...MONTH_SCRIPT,
        cohortPreview: monthRead([], {}, MOVING_COHORT),
      },
      setup: monthPreviewed(MOVING_COHORT),
    },
  ],
  [
    '234-apply-at-the-moment-its-preview-expires-is-refused',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: async (kit) => {
        await monthPreviewed()(kit);
        kit.tick(15 * MINUTE_MS);
      },
    },
  ],
  [
    '235-apply-a-millisecond-before-its-preview-expires-runs',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: async (kit) => {
        await monthPreviewed()(kit);
        kit.tick(15 * MINUTE_MS - 1);
      },
    },
  ],
  [
    '236-the-preview-read-fails-and-nothing-is-written',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: monthPreviewed(),
      fail: [read(PREVIEWS, 'findOne', 1)],
    },
  ],
  [
    '240-the-same-request-id-again-answers-the-first-run-and-reads-only-its-run',
    monthApply(),
    { script: MONTH_SCRIPT, setup: monthApplied() },
  ],
  [
    '240b-the-same-request-id-again-answers-a-refused-run-as-refused',
    monthApply(),
    {
      script: runAnswers({ cohorts: [], totalIngested: 0, skipped: true }),
      setup: monthApplied(),
    },
  ],
  [
    '241-the-same-request-id-for-another-month-is-refused',
    monthApply({ cohort: MOVING_COHORT }),
    { script: MONTH_SCRIPT, setup: monthApplied() },
  ],
  [
    '242-the-same-request-id-from-another-admin-is-refused',
    monthApply(),
    { as: SECOND_ADMIN, script: MONTH_SCRIPT, setup: monthApplied() },
  ],
  [
    '243-the-same-request-id-for-another-route-is-refused',
    monthApply(),
    {
      script: { ...MONTH_SCRIPT, ...ID_SCRIPT },
      setup: async (kit) => {
        await kit.send(idsPreview([byId(1)]));
        await kit.send(idsApply([byId(1)])(kit.name));
      },
    },
  ],
  [
    '243b-the-same-request-id-stored-by-another-operation-with-the-same-params-is-refused',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      // No route stores a run of one operation with another's params today:
      // this run is written as an earlier version could have left it.
      setup: async (kit) => {
        await kit.operations().insertOne({
          idempotency_key: requestId(kit.name),
          operation: 'partner.refresh',
          lock_key: MONTH_LOCK,
          status: 'completed',
          actor_id: 'recorder-admin',
          actor_label: 'recorder@example.invalid',
          reason: REASON,
          params_key: '{"cohort":"2099-10"}',
          preview_token: previewToken(kit.name, 1),
          result: { partner: 'involve', mode: 'cohort', cohort: COHORT },
          started_at: new Date(Date.now() - 10 * MINUTE_MS),
          finished_at: new Date(Date.now() - 9 * MINUTE_MS),
        });
      },
    },
  ],
  [
    '244-a-request-id-whose-run-is-still-running-is-answered-in-progress',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: thenRun(() => ({
        $set: { status: 'running', started_at: new Date() },
        $unset: { result: 1, before: 1, after: 1, finished_at: 1 },
      })),
    },
  ],
  [
    '245-a-request-id-whose-run-ran-89-minutes-is-still-in-progress',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: thenRun(() => ({
        $set: {
          status: 'running',
          started_at: new Date(Date.now() - 89 * MINUTE_MS),
        },
        $unset: { result: 1, before: 1, after: 1, finished_at: 1 },
      })),
    },
  ],
  [
    '246-a-request-id-whose-run-ran-past-90-minutes-is-ended-and-answered-stopped-before-it-finished',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: thenRun(() => ({
        $set: {
          status: 'running',
          started_at: new Date(Date.now() - 91 * MINUTE_MS),
        },
        $unset: { result: 1, before: 1, after: 1, finished_at: 1 },
      })),
    },
  ],
  [
    '247-a-request-id-whose-run-failed-is-answered-failed-earlier',
    monthApply(),
    {
      script: { ...MONTH_SCRIPT, reconcile: 'fails' },
      setup: monthApplied([500]),
    },
  ],
  [
    '248-a-request-id-whose-run-was-ended-and-then-finished-answers-that-late-outcome',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: thenRun(() => [
        {
          $set: {
            late_outcome: { status: '$status', result: '$result' },
            status: 'abandoned',
            error: 'lock expired',
          },
        },
      ]),
    },
  ],
  [
    '249-a-request-id-whose-run-was-ended-and-then-failed-is-answered-failed-earlier',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: thenRun(() => ({
        $set: {
          status: 'abandoned',
          error: 'lock expired',
          late_outcome: { status: 'failed', error: 'partner read failed' },
        },
        $unset: { result: 1 },
      })),
    },
  ],
  [
    '250-a-request-id-whose-run-was-ended-with-no-outcome-is-answered-stopped-before-it-finished',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: thenRun(() => ({
        $set: { status: 'abandoned', error: 'lock expired' },
        $unset: { result: 1 },
      })),
    },
  ],
  [
    '251-another-admins-run-of-the-month-holds-the-lock-and-the-apply-is-refused-in-progress',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: both(holding('involve.refresh', MONTH_LOCK, 30), monthPreviewed()),
    },
  ],
  [
    '252-a-run-of-the-month-past-90-minutes-is-ended-and-the-apply-runs',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: both(holding('involve.refresh', MONTH_LOCK, 91), monthPreviewed()),
    },
  ],
  [
    '253-a-run-of-the-month-89-minutes-old-keeps-its-lock',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: both(holding('involve.refresh', MONTH_LOCK, 89), monthPreviewed()),
    },
  ],
  [
    '253b-a-run-of-the-month-exactly-90-minutes-old-keeps-its-lock',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: both(holding('involve.refresh', MONTH_LOCK, 90), monthPreviewed()),
    },
  ],
  [
    '254-a-partner-refresh-of-the-month-holds-the-same-lock',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: both(holding('partner.refresh', MONTH_LOCK, 31), monthPreviewed()),
    },
  ],
  [
    '255-a-refused-apply-ends-no-stale-run',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: holding('involve.refresh', MONTH_LOCK, 91),
    },
  ],
  [
    '256-a-run-ended-as-stale-while-it-read-keeps-its-late-outcome-and-logs-it',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: monthPreviewed(),
      lateFinish: true,
    },
  ],
  [
    '257-the-run-cannot-be-stored-and-no-month-is-read',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: monthPreviewed(),
      fail: [write(RUNS, 'create', 1)],
    },
  ],
  [
    '258-the-start-entry-cannot-be-written-and-the-month-is-not-read',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: monthPreviewed(),
      fail: [write(ACTIVITY, 'create', 1)],
    },
  ],
  [
    '259-our-month-count-before-the-read-fails-and-the-month-is-not-read',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: monthPreviewed(),
      fail: [read(CONVERSION, 'aggregate', 1)],
    },
  ],
  [
    '260-the-month-re-read-fails-and-the-run-is-failed',
    monthApply(),
    {
      script: { ...MONTH_SCRIPT, reconcile: 'fails' },
      setup: monthPreviewed(),
    },
  ],
  [
    '260b-a-month-re-read-that-fails-with-text-stores-that-text-as-the-runs-error',
    monthApply(),
    {
      script: { ...MONTH_SCRIPT, reconcile: 'fails-with-text' },
      setup: monthPreviewed(),
    },
  ],
  [
    '261-our-month-count-after-the-read-fails-and-the-run-is-failed',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: monthPreviewed(),
      fail: [read(CONVERSION, 'aggregate', 2)],
    },
  ],
  [
    '262-the-finish-entry-cannot-be-written-and-the-run-is-failed',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: monthPreviewed(),
      fail: [write(ACTIVITY, 'create', 2)],
    },
  ],
  [
    '263-a-run-that-cannot-be-marked-completed-is-marked-failed',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: monthPreviewed(),
      fail: [read(RUNS, 'updateOne', 1)],
    },
  ],
  [
    '264-a-run-that-cannot-be-marked-failed-either-stays-running',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: monthPreviewed(),
      fail: [read(RUNS, 'updateOne', 1, 2)],
    },
  ],
  [
    '265-the-request-id-lookup-fails-and-nothing-is-written',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: monthPreviewed(),
      fail: [read(RUNS, 'findOne', 1)],
    },
  ],
  [
    '266-the-lock-holder-lookup-fails-and-nothing-is-written',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: monthPreviewed(),
      fail: [read(RUNS, 'findOne', 2)],
    },
  ],
  [
    '267-a-stale-run-that-cannot-be-ended-fails-the-apply-before-it-runs',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: both(holding('involve.refresh', MONTH_LOCK, 91), monthPreviewed()),
      fail: [read(RUNS, 'updateMany', 1)],
    },
  ],
  [
    '268-the-lookup-after-a-held-lock-fails',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: both(holding('involve.refresh', MONTH_LOCK, 30), monthPreviewed()),
      fail: [read(RUNS, 'findOne', 3)],
    },
  ],
  [
    '269-the-same-request-id-run-by-another-request-between-the-lookup-and-the-write-answers-that-run',
    monthApply(),
    {
      script: MONTH_SCRIPT,
      setup: monthPreviewed(),
      seam: {
        model: RUNS,
        method: 'create',
        competitor: (kit) => kit.send(monthApply()(kit.name)),
      },
    },
  ],
];

const IDS_PREVIEW_STEPS: Step[] = [
  [
    '300-ids-preview-names-the-ids-in-the-order-typed',
    idsPreview([byId(2), byId(1)]),
  ],
  [
    '301-an-id-typed-twice-is-kept-once-in-its-first-place',
    idsPreview([byId(2), byId(1), byId(2)]),
  ],
  [
    '302-twenty-ids-are-previewed',
    idsPreview(Array.from({ length: 20 }, (_, i) => String(9900 + i))),
  ],
  [
    '303-twenty-one-ids-are-refused',
    idsPreview(Array.from({ length: 21 }, (_, i) => String(9900 + i))),
  ],
  [
    '304-twenty-one-ids-with-one-typed-twice-are-refused-by-the-count-typed',
    idsPreview([
      ...Array.from({ length: 20 }, (_, i) => String(9900 + i)),
      '9900',
    ]),
  ],
  ['305-no-id-is-refused', idsPreview([])],
  ['306-an-id-that-is-not-digits-is-refused', idsPreview(['98O1'])],
  ['307-an-id-of-21-digits-is-refused', idsPreview(['1'.repeat(21)])],
  ['308-an-id-of-20-digits-is-previewed', idsPreview(['1'.repeat(20)])],
  ['309-ids-sent-as-one-text-are-refused', idsPreview(byId(1))],
  [
    '310-switch-off-refuses-the-preview',
    idsPreview([byId(1)]),
    { env: RE_READ_OFF },
  ],
  [
    '311-switch-set-to-False-keeps-it-on',
    idsPreview([byId(1)]),
    { env: { [RECONCILE]: 'False' } },
  ],
  [
    '312-country-team-is-refused-as-head-office-only',
    idsPreview([byId(1)]),
    { as: COUNTRY('TH') },
  ],
  [
    '313-region-team-is-refused-as-head-office-only',
    idsPreview([byId(1)]),
    { as: REGION('sea') },
  ],
  ['314-approver-previews-ids', idsPreview([byId(1)]), { as: APPROVER }],
  ['315-support-is-refused', idsPreview([byId(1)]), { as: SUPPORT }],
  [
    '316-custom-role-holding-conversion-manage-previews-ids',
    idsPreview([byId(1)]),
    { as: CUSTOM('conversion:manage') },
  ],
  [
    '317-custom-role-without-conversion-manage-is-refused',
    idsPreview([byId(1)]),
    { as: CUSTOM('withdraw:approve') },
  ],
  [
    '318-admin-with-no-identity-is-refused',
    idsPreview([byId(1)]),
    { as: NO_IDENTITY },
  ],
  [
    '319-preview-write-fails',
    idsPreview([byId(1)]),
    { fail: [write(PREVIEWS, 'create', 1)] },
  ],
  [
    '320-another-body-key-is-refused',
    post(IDS_PREVIEW, { conversion_ids: [byId(1)], partner: 'involve' }),
  ],
];

/** Set-up: the IDs preview of `ids`, as the caller. */
const idsPreviewed = (ids: unknown) => async (kit: SetupKit) => {
  await kit.send(idsPreview(ids));
};

const IDS_APPLY_STEPS: Step[] = [
  [
    '400-each-id-is-read-again-and-its-row-says-what-changed',
    idsApply([byId(1), byId(2), byId(5)]),
    { script: ID_SCRIPT, setup: idsPreviewed([byId(1), byId(2), byId(5)]) },
  ],
  [
    '401-an-id-involve-does-not-hold-is-its-own-row-and-the-batch-goes-on',
    idsApply([byId(1), byId(9), byId(2)]),
    {
      script: {
        sync: { ...ID_SCRIPT.sync, [byId(9)]: { throws: 'cardinality' } },
      },
      setup: idsPreviewed([byId(1), byId(9), byId(2)]),
    },
  ],
  [
    '402-a-failed-read-of-one-id-is-its-own-row-and-the-batch-goes-on',
    idsApply([byId(2), byId(1)]),
    {
      script: { sync: { ...ID_SCRIPT.sync, [byId(2)]: { throws: 'other' } } },
      setup: idsPreviewed([byId(2), byId(1)]),
    },
  ],
  [
    '402b-an-id-read-that-fails-with-text-is-logged-with-that-text-and-the-batch-goes-on',
    idsApply([byId(2), byId(1)]),
    {
      script: { sync: { ...ID_SCRIPT.sync, [byId(2)]: { throws: 'text' } } },
      setup: idsPreviewed([byId(2), byId(1)]),
    },
  ],
  [
    '403-an-id-we-did-not-hold-that-the-read-stores-is-a-change',
    idsApply([byId(5)]),
    {
      script: {
        sync: {
          [byId(5)]: {
            writes: [
              {
                insert: {
                  _id: byIdRow(5),
                  conversion_id: 9805,
                  source: 'involve',
                  offer_id: 501,
                  payout: 24.951,
                  currency: 'THB',
                  conversion_status: 'pending',
                },
              },
            ],
          },
        },
      },
      setup: idsPreviewed([byId(5)]),
    },
  ],
  [
    '404-our-status-is-read-from-involve-rows-and-legacy-rows-only',
    idsApply([byId(1), byId(2), byId(3), byId(4)]),
    { setup: idsPreviewed([byId(1), byId(2), byId(3), byId(4)]) },
  ],
  [
    '405-a-held-row-reads-as-held-and-a-row-with-no-status-as-an-empty-status',
    idsApply([byId(6), byId(7)]),
    { setup: idsPreviewed([byId(6), byId(7)]) },
  ],
  [
    '406-an-id-past-the-safe-integer-range-is-read-from-involve-and-no-row-of-ours-is-looked-up',
    idsApply(['9007199254740993']),
    {
      extra: [
        {
          _id: byIdRow(30),
          conversion_id: 9007199254740992,
          source: 'involve',
          conversion_status: 'pending',
          datetime_conversion: new Date('2099-11-02T03:00:00.000Z'),
        },
      ],
      setup: idsPreviewed(['9007199254740993']),
    },
  ],
  [
    '407-ids-in-another-order-than-the-preview-are-refused',
    idsApply([byId(2), byId(1)]),
    { script: ID_SCRIPT, setup: idsPreviewed([byId(1), byId(2)]) },
  ],
  [
    '408-an-id-typed-twice-is-read-once',
    idsApply([byId(1), byId(1), byId(2)]),
    { script: ID_SCRIPT, setup: idsPreviewed([byId(1), byId(1), byId(2)]) },
  ],
  [
    '409-the-same-request-id-again-answers-the-first-batch-and-reads-only-its-run',
    idsApply([byId(1), byId(2)]),
    {
      script: ID_SCRIPT,
      setup: async (kit) => {
        await idsPreviewed([byId(1), byId(2)])(kit);
        await kit.send(idsApply([byId(1), byId(2)])(kit.name));
      },
    },
  ],
  [
    '410-switch-off-refuses-the-apply-before-anything-is-read',
    idsApply([byId(1)]),
    {
      env: RE_READ_OFF,
      setupEnv: {},
      script: ID_SCRIPT,
      setup: idsPreviewed([byId(1)]),
    },
  ],
  [
    '411-switch-set-to-False-lets-the-batch-run',
    idsApply([byId(1)]),
    {
      env: { [RECONCILE]: 'False' },
      script: ID_SCRIPT,
      setup: idsPreviewed([byId(1)]),
    },
  ],
  [
    '412-a-run-of-the-same-ids-past-30-minutes-is-ended-and-the-batch-runs',
    idsApply([byId(1), byId(2)]),
    {
      script: ID_SCRIPT,
      setup: both(
        holding('involve.reread_ids', IDS_LOCK, 31),
        idsPreviewed([byId(1), byId(2)]),
      ),
    },
  ],
  [
    '413-a-run-of-the-same-ids-29-minutes-old-keeps-its-lock',
    idsApply([byId(1), byId(2)]),
    {
      script: ID_SCRIPT,
      setup: both(
        holding('involve.reread_ids', IDS_LOCK, 29),
        idsPreviewed([byId(1), byId(2)]),
      ),
    },
  ],
  [
    '414-a-partner-refresh-of-the-same-ids-31-minutes-old-keeps-the-lock-for-90',
    idsApply([byId(1), byId(2)]),
    {
      script: ID_SCRIPT,
      setup: both(
        holding('partner.refresh', IDS_LOCK, 31),
        idsPreviewed([byId(1), byId(2)]),
      ),
    },
  ],
  [
    '415-the-same-ids-typed-in-another-order-share-one-lock',
    idsApply([byId(2), byId(1)]),
    {
      script: ID_SCRIPT,
      setup: both(
        holding('involve.reread_ids', IDS_LOCK, 29),
        idsPreviewed([byId(2), byId(1)]),
      ),
    },
  ],
  [
    '416-our-status-before-an-id-cannot-be-read-and-the-batch-stops-failed',
    idsApply([byId(1), byId(2)]),
    {
      script: ID_SCRIPT,
      setup: idsPreviewed([byId(1), byId(2)]),
      fail: [read(CONVERSION, 'findOne', 3)],
    },
  ],
  [
    '417-our-status-after-an-id-cannot-be-read-and-the-batch-stops-failed',
    idsApply([byId(1)]),
    {
      script: ID_SCRIPT,
      setup: idsPreviewed([byId(1)]),
      fail: [read(CONVERSION, 'findOne', 2)],
    },
  ],
  [
    '418-an-ids-row-cannot-be-recorded-on-the-run-and-the-batch-stops-failed',
    idsApply([byId(1), byId(2)]),
    {
      script: ID_SCRIPT,
      setup: idsPreviewed([byId(1), byId(2)]),
      fail: [read(RUNS, 'updateOne', 1)],
    },
  ],
  [
    '419-the-start-entry-cannot-be-written-and-no-id-is-read',
    idsApply([byId(1)]),
    {
      script: ID_SCRIPT,
      setup: idsPreviewed([byId(1)]),
      fail: [write(ACTIVITY, 'create', 1)],
    },
  ],
  [
    '420-the-finish-entry-cannot-be-written-and-the-run-is-failed-with-every-id-on-it',
    idsApply([byId(1), byId(2)]),
    {
      script: ID_SCRIPT,
      setup: idsPreviewed([byId(1), byId(2)]),
      fail: [write(ACTIVITY, 'create', 2)],
    },
  ],
  [
    '421-approver-reads-ids-again',
    idsApply([byId(1)]),
    { as: APPROVER, script: ID_SCRIPT, setup: idsPreviewed([byId(1)]) },
  ],
  [
    '422-support-is-refused',
    idsApply([byId(1)]),
    { as: SUPPORT, script: ID_SCRIPT, setup: idsPreviewed([byId(1)]) },
  ],
  [
    '423-custom-role-holding-conversion-manage-reads-ids-again',
    idsApply([byId(1)]),
    {
      as: CUSTOM('conversion:manage'),
      script: ID_SCRIPT,
      setup: async (kit) => {
        await kit.send(idsPreview([byId(1)]), {
          as: CUSTOM('conversion:manage'),
        });
      },
    },
  ],
  [
    '424-custom-role-without-conversion-manage-is-refused',
    idsApply([byId(1)]),
    {
      as: CUSTOM('withdraw:approve'),
      script: ID_SCRIPT,
      setup: idsPreviewed([byId(1)]),
    },
  ],
  [
    '425-country-team-is-refused-as-head-office-only',
    idsApply([byId(1)]),
    { as: COUNTRY('TH'), script: ID_SCRIPT, setup: idsPreviewed([byId(1)]) },
  ],
  [
    '426-admin-with-no-identity-is-refused',
    idsApply([byId(1)]),
    { as: NO_IDENTITY, script: ID_SCRIPT, setup: idsPreviewed([byId(1)]) },
  ],
  [
    '427-twenty-one-ids-are-refused',
    idsApply(Array.from({ length: 21 }, (_, i) => String(9900 + i))),
  ],
  [
    '428-a-preview-of-partner-refresh-for-the-same-ids-cannot-be-used',
    idsApply([byId(1)]),
    {
      script: ID_SCRIPT,
      setup: async (kit) => {
        await kit.send(
          partnerPreview({ partner: 'involve', conversion_ids: [byId(1)] }),
        );
      },
    },
  ],
];

const PARTNER_PREVIEW_STEPS: Step[] = [
  [
    '500-involve-month-preview-reads-the-partner-rows-and-our-month',
    partnerPreview({ partner: 'involve', cohort: COHORT }),
    { script: MONTH_SCRIPT },
  ],
  [
    '501-involve-month-preview-for-one-offer-counts-only-its-rows',
    partnerPreview({ partner: 'involve', cohort: COHORT, offer_id: 401 }),
    {
      script: {
        cohortPreview: monthRead([
          previewRead(
            partnerRow(9601, 'approved', { payout: 24.958 }),
            'pending',
          ),
          previewRead(
            partnerRow(9690, 'pending', { payout: 0.019, offer_id: '401' }),
            undefined,
          ),
          previewRead(
            partnerRow(9691, 'approved', { payout: 99.999, offer_id: 402 }),
            undefined,
          ),
          previewRead(
            partnerRow(9692, 'pending', { payout: 2.675, offer_id: undefined }),
            undefined,
          ),
        ]),
      },
    },
  ],
  [
    '502-apply-switch-set-to-1-says-apply-is-enabled',
    partnerPreview({ partner: 'involve', cohort: COHORT }),
    { env: APPLY_ON, script: MONTH_SCRIPT },
  ],
  [
    '503-apply-switch-set-to-true-says-apply-is-off',
    partnerPreview({ partner: 'involve', cohort: COHORT }),
    { env: { [PARTNER]: 'true' }, script: MONTH_SCRIPT },
  ],
  [
    '504-optimise-month-preview-counts-our-stored-rows-of-the-month',
    partnerPreview({ partner: 'optimise', cohort: COHORT }),
  ],
  [
    '505-optimise-month-preview-for-one-offer-counts-its-rows-only',
    partnerPreview({ partner: 'optimise', cohort: COHORT, offer_id: 701 }),
  ],
  [
    '506-accesstrade-month-preview-counts-its-own-rows',
    partnerPreview({ partner: 'accesstrade', cohort: COHORT }),
  ],
  [
    '507-impact-month-preview-is-refused-before-anything-is-read',
    partnerPreview({ partner: 'impact', cohort: COHORT }),
  ],
  [
    '508-involve-id-batch-preview-names-each-id-once-trimmed',
    partnerPreview({
      partner: 'involve',
      conversion_ids: [` ${byId(1)} `, byId(2), byId(1), ''],
    }),
  ],
  [
    '509-an-id-batch-takes-any-text-up-to-120-characters',
    partnerPreview({
      partner: 'involve',
      conversion_ids: ['ORDER-ABC-1', 'x'.repeat(120)],
    }),
  ],
  [
    '510-optimise-id-batch-is-refused-as-involve-only',
    partnerPreview({ partner: 'optimise', conversion_ids: [byId(1)] }),
  ],
  [
    '511-month-and-ids-together-are-refused',
    partnerPreview({
      partner: 'involve',
      cohort: COHORT,
      conversion_ids: [byId(1)],
    }),
  ],
  [
    '512-neither-month-nor-ids-is-refused',
    partnerPreview({ partner: 'involve' }),
  ],
  [
    '513-ids-that-are-all-blank-are-neither-and-are-refused',
    partnerPreview({ partner: 'involve', conversion_ids: ['  ', ''] }),
  ],
  [
    '514-fifty-ids-are-previewed',
    partnerPreview({
      partner: 'involve',
      conversion_ids: Array.from({ length: 50 }, (_, i) => String(9900 + i)),
    }),
  ],
  [
    '515-fifty-one-ids-are-refused',
    partnerPreview({
      partner: 'involve',
      conversion_ids: Array.from({ length: 51 }, (_, i) => String(9900 + i)),
    }),
  ],
  [
    '516-an-id-of-121-characters-is-refused',
    partnerPreview({ partner: 'involve', conversion_ids: ['x'.repeat(121)] }),
  ],
  [
    '517-offer-0-is-refused',
    partnerPreview({ partner: 'optimise', cohort: COHORT, offer_id: 0 }),
  ],
  [
    '518-an-offer-sent-as-text-is-read-as-a-number',
    partnerPreview({ partner: 'optimise', cohort: COHORT, offer_id: '701' }),
  ],
  [
    '519-an-offer-of-1-5-is-refused',
    partnerPreview({ partner: 'optimise', cohort: COHORT, offer_id: 1.5 }),
  ],
  [
    '520-another-partner-is-refused',
    partnerPreview({ partner: 'tiktok', cohort: COHORT }),
  ],
  [
    '521-a-future-month-is-refused',
    partnerPreview({ partner: 'optimise', cohort: '2099-12' }),
  ],
  [
    '522-month-13-is-refused',
    partnerPreview({ partner: 'optimise', cohort: '2099-13' }),
  ],
  [
    '523-an-empty-id-list-with-a-month-is-month-mode',
    partnerPreview({ partner: 'optimise', cohort: COHORT, conversion_ids: [] }),
  ],
  [
    '524-an-offer-with-an-id-batch-is-left-out-of-the-batch',
    partnerPreview({
      partner: 'involve',
      conversion_ids: [byId(1)],
      offer_id: 401,
    }),
  ],
  [
    '525-country-team-is-refused-as-head-office-only',
    partnerPreview({ partner: 'optimise', cohort: COHORT }),
    { as: COUNTRY('TH') },
  ],
  [
    '526-region-team-is-refused-as-head-office-only',
    partnerPreview({ partner: 'optimise', cohort: COHORT }),
    { as: REGION('sea') },
  ],
  [
    '527-approver-previews-a-partner-refresh',
    partnerPreview({ partner: 'optimise', cohort: COHORT }),
    { as: APPROVER },
  ],
  [
    '528-support-is-refused',
    partnerPreview({ partner: 'optimise', cohort: COHORT }),
    { as: SUPPORT },
  ],
  [
    '529-custom-role-holding-conversion-manage-previews',
    partnerPreview({ partner: 'optimise', cohort: COHORT }),
    { as: CUSTOM('conversion:manage') },
  ],
  [
    '530-custom-role-without-conversion-manage-is-refused',
    partnerPreview({ partner: 'optimise', cohort: COHORT }),
    { as: CUSTOM('withdraw:approve') },
  ],
  [
    '531-admin-with-no-identity-is-refused',
    partnerPreview({ partner: 'optimise', cohort: COHORT }),
    { as: NO_IDENTITY },
  ],
  [
    '532-involve-month-partner-read-fails-and-nothing-is-saved',
    partnerPreview({ partner: 'involve', cohort: COHORT }),
    { script: { cohortPreview: 'fails' } },
  ],
  [
    '533-involve-month-count-fails-and-nothing-is-saved',
    partnerPreview({ partner: 'involve', cohort: COHORT }),
    { script: MONTH_SCRIPT, fail: [read(CONVERSION, 'aggregate', 1)] },
  ],
  [
    '534-optimise-month-count-fails-and-nothing-is-saved',
    partnerPreview({ partner: 'optimise', cohort: COHORT }),
    { fail: [read(CONVERSION, 'countDocuments', 1)] },
  ],
  [
    '535-preview-write-fails',
    partnerPreview({ partner: 'optimise', cohort: COHORT }),
    { fail: [write(PREVIEWS, 'create', 1)] },
  ],
];

/** Set-up: the partner refresh preview of `body`, as the caller. */
const partnerPreviewed = (body: Row) => async (kit: SetupKit) => {
  await kit.send(partnerPreview(body));
};
const INVOLVE_MONTH = { partner: 'involve', cohort: COHORT };
const OPTIMISE_MONTH = { partner: 'optimise', cohort: COHORT };
const INVOLVE_IDS = { partner: 'involve', conversion_ids: [byId(1), byId(2)] };

const PARTNER_APPLY_STEPS: Step[] = [
  [
    '600-involve-month-apply-re-reads-the-month-between-a-start-and-a-finish-entry',
    partnerApply(INVOLVE_MONTH),
    {
      env: APPLY_ON,
      script: MONTH_SCRIPT,
      setup: partnerPreviewed(INVOLVE_MONTH),
    },
  ],
  [
    '601-involve-month-apply-for-one-offer-still-re-reads-the-whole-month',
    partnerApply({ ...INVOLVE_MONTH, offer_id: 401 }),
    {
      env: APPLY_ON,
      script: MONTH_SCRIPT,
      setup: partnerPreviewed({ ...INVOLVE_MONTH, offer_id: 401 }),
    },
  ],
  [
    '602-involve-month-apply-whose-run-says-the-re-read-is-off-is-still-completed',
    partnerApply(INVOLVE_MONTH),
    {
      env: APPLY_ON,
      script: runAnswers({ cohorts: [], totalIngested: 0, skipped: true }),
      setup: partnerPreviewed(INVOLVE_MONTH),
    },
  ],
  [
    '603-optimise-month-apply-pulls-the-month-and-counts-it-before-and-after',
    partnerApply(OPTIMISE_MONTH),
    {
      env: APPLY_ON,
      script: NETWORK_SCRIPT,
      setup: partnerPreviewed(OPTIMISE_MONTH),
    },
  ],
  [
    '604-accesstrade-month-apply-pulls-the-month',
    partnerApply({ partner: 'accesstrade', cohort: COHORT }),
    {
      env: APPLY_ON,
      script: { network: {} },
      setup: partnerPreviewed({ partner: 'accesstrade', cohort: COHORT }),
    },
  ],
  [
    '605-optimise-month-apply-for-one-offer-counts-that-offer',
    partnerApply({ ...OPTIMISE_MONTH, offer_id: 701 }),
    {
      env: APPLY_ON,
      script: NETWORK_SCRIPT,
      setup: partnerPreviewed({ ...OPTIMISE_MONTH, offer_id: 701 }),
    },
  ],
  [
    '606-involve-id-batch-apply-reads-each-id-between-a-start-and-a-finish-entry',
    partnerApply(INVOLVE_IDS),
    {
      env: APPLY_ON,
      script: ID_SCRIPT,
      setup: partnerPreviewed(INVOLVE_IDS),
    },
  ],
  [
    '607-an-id-batch-of-one-id-says-ID',
    partnerApply({ partner: 'involve', conversion_ids: [byId(1)] }),
    {
      env: APPLY_ON,
      script: ID_SCRIPT,
      setup: partnerPreviewed({
        partner: 'involve',
        conversion_ids: [byId(1)],
      }),
    },
  ],
  [
    '608-an-id-batch-of-text-reads-involve-and-looks-up-no-row-of-ours',
    partnerApply({ partner: 'involve', conversion_ids: ['ORDER-ABC-1'] }),
    {
      env: APPLY_ON,
      setup: partnerPreviewed({
        partner: 'involve',
        conversion_ids: ['ORDER-ABC-1'],
      }),
    },
  ],
  [
    '608b-an-id-of-text-that-reads-as-a-number-looks-up-no-row-of-ours',
    partnerApply({ partner: 'involve', conversion_ids: ['9801.0'] }),
    {
      env: APPLY_ON,
      setup: partnerPreviewed({
        partner: 'involve',
        conversion_ids: ['9801.0'],
      }),
    },
  ],
  [
    '609-an-id-read-that-fails-in-a-batch-is-its-own-row-and-is-not-synced',
    partnerApply(INVOLVE_IDS),
    {
      env: APPLY_ON,
      script: { sync: { ...ID_SCRIPT.sync, [byId(2)]: { throws: 'other' } } },
      setup: partnerPreviewed(INVOLVE_IDS),
    },
  ],
  [
    '610-apply-switch-unset-refuses-before-anything-is-read',
    partnerApply(OPTIMISE_MONTH),
    { setup: partnerPreviewed(OPTIMISE_MONTH) },
  ],
  [
    '611-apply-switch-set-to-true-refuses',
    partnerApply(OPTIMISE_MONTH),
    { env: { [PARTNER]: 'true' }, setup: partnerPreviewed(OPTIMISE_MONTH) },
  ],
  [
    '612-re-read-switch-off-refuses-even-an-optimise-pull',
    partnerApply(OPTIMISE_MONTH),
    {
      env: { ...APPLY_ON, ...RE_READ_OFF },
      setupEnv: APPLY_ON,
      setup: partnerPreviewed(OPTIMISE_MONTH),
    },
  ],
  [
    '613-the-apply-switch-is-read-before-the-re-read-switch',
    partnerApply(OPTIMISE_MONTH),
    { env: RE_READ_OFF, setupEnv: {}, setup: partnerPreviewed(OPTIMISE_MONTH) },
  ],
  [
    '614-approver-is-refused-the-apply',
    partnerApply(OPTIMISE_MONTH),
    { as: APPROVER, env: APPLY_ON, setup: partnerPreviewed(OPTIMISE_MONTH) },
  ],
  [
    '615-custom-role-holding-conversion-manage-is-refused-the-apply',
    partnerApply(OPTIMISE_MONTH),
    {
      as: CUSTOM('conversion:manage'),
      env: APPLY_ON,
      setup: partnerPreviewed(OPTIMISE_MONTH),
    },
  ],
  [
    '616-country-team-super-admin-is-refused-as-head-office-only',
    partnerApply(OPTIMISE_MONTH),
    {
      as: COUNTRY('TH'),
      env: APPLY_ON,
      setup: partnerPreviewed(OPTIMISE_MONTH),
    },
  ],
  [
    '616b-country-team-with-the-apply-switch-unset-is-refused-as-head-office-only-first',
    partnerApply(OPTIMISE_MONTH),
    { as: COUNTRY('TH'), setup: partnerPreviewed(OPTIMISE_MONTH) },
  ],
  [
    '617-admin-with-no-identity-is-refused',
    partnerApply(OPTIMISE_MONTH),
    { as: NO_IDENTITY, env: APPLY_ON, setup: partnerPreviewed(OPTIMISE_MONTH) },
  ],
  [
    '618-month-and-ids-together-are-refused-before-the-run',
    partnerApply({ ...INVOLVE_MONTH, conversion_ids: [byId(1)] }),
    { env: APPLY_ON },
  ],
  [
    '619-a-future-month-has-no-preview-so-its-apply-is-refused-for-want-of-one',
    partnerApply({ partner: 'optimise', cohort: '2099-12' }),
    { env: APPLY_ON },
  ],
  [
    '620-an-optimise-id-batch-with-a-stored-preview-is-refused-inside-the-run-which-fails',
    partnerApply({ partner: 'optimise', conversion_ids: [byId(1)] }),
    {
      env: APPLY_ON,
      setup: storedPreview(
        `{"conversion_ids":["${byId(1)}"],"partner":"optimise"}`,
      ),
    },
  ],
  [
    '621-an-impact-month-with-a-stored-preview-is-refused-inside-the-run-which-fails',
    partnerApply({ partner: 'impact', cohort: COHORT }),
    {
      env: APPLY_ON,
      setup: storedPreview(
        '{"cohort":"2099-10","offer_id":null,"partner":"impact"}',
      ),
    },
  ],
  [
    '622-the-same-request-id-again-answers-the-first-pull-and-reads-only-its-run',
    partnerApply(OPTIMISE_MONTH),
    {
      env: APPLY_ON,
      script: NETWORK_SCRIPT,
      setup: async (kit) => {
        await partnerPreviewed(OPTIMISE_MONTH)(kit);
        await kit.send(partnerApply(OPTIMISE_MONTH)(kit.name));
      },
    },
  ],
  [
    '623-an-involve-month-apply-holding-the-lock-refuses-a-partner-refresh-of-the-month',
    partnerApply(INVOLVE_MONTH),
    {
      env: APPLY_ON,
      script: MONTH_SCRIPT,
      setup: both(
        holding('involve.refresh', MONTH_LOCK, 30),
        partnerPreviewed(INVOLVE_MONTH),
      ),
    },
  ],
  [
    '624-an-involve-month-apply-past-90-minutes-is-ended-and-the-partner-refresh-runs',
    partnerApply(INVOLVE_MONTH),
    {
      env: APPLY_ON,
      script: MONTH_SCRIPT,
      setup: both(
        holding('involve.refresh', MONTH_LOCK, 91),
        partnerPreviewed(INVOLVE_MONTH),
      ),
    },
  ],
  [
    '625-optimise-start-entry-cannot-be-written-and-nothing-is-pulled',
    partnerApply(OPTIMISE_MONTH),
    {
      env: APPLY_ON,
      script: NETWORK_SCRIPT,
      setup: partnerPreviewed(OPTIMISE_MONTH),
      fail: [write(ACTIVITY, 'create', 1)],
    },
  ],
  [
    '626-optimise-count-before-the-pull-fails-and-nothing-is-pulled',
    partnerApply(OPTIMISE_MONTH),
    {
      env: APPLY_ON,
      script: NETWORK_SCRIPT,
      setup: partnerPreviewed(OPTIMISE_MONTH),
      fail: [read(CONVERSION, 'countDocuments', 1)],
    },
  ],
  [
    '627-optimise-pull-fails-and-the-run-is-failed',
    partnerApply(OPTIMISE_MONTH),
    {
      env: APPLY_ON,
      script: { network: 'fails' },
      setup: partnerPreviewed(OPTIMISE_MONTH),
    },
  ],
  [
    '628-optimise-count-after-the-pull-fails-and-the-run-is-failed',
    partnerApply(OPTIMISE_MONTH),
    {
      env: APPLY_ON,
      script: NETWORK_SCRIPT,
      setup: partnerPreviewed(OPTIMISE_MONTH),
      fail: [read(CONVERSION, 'countDocuments', 2)],
    },
  ],
  [
    '629-optimise-finish-entry-cannot-be-written-and-the-run-is-failed',
    partnerApply(OPTIMISE_MONTH),
    {
      env: APPLY_ON,
      script: NETWORK_SCRIPT,
      setup: partnerPreviewed(OPTIMISE_MONTH),
      fail: [write(ACTIVITY, 'create', 2)],
    },
  ],
  [
    '630-involve-month-start-entry-cannot-be-written-and-the-month-is-not-read',
    partnerApply(INVOLVE_MONTH),
    {
      env: APPLY_ON,
      script: MONTH_SCRIPT,
      setup: partnerPreviewed(INVOLVE_MONTH),
      fail: [write(ACTIVITY, 'create', 1)],
    },
  ],
  [
    '631-involve-month-re-read-fails-and-the-run-is-failed',
    partnerApply(INVOLVE_MONTH),
    {
      env: APPLY_ON,
      script: { ...MONTH_SCRIPT, reconcile: 'fails' },
      setup: partnerPreviewed(INVOLVE_MONTH),
    },
  ],
  [
    '632-involve-month-count-before-fails-and-the-month-is-not-read',
    partnerApply(INVOLVE_MONTH),
    {
      env: APPLY_ON,
      script: MONTH_SCRIPT,
      setup: partnerPreviewed(INVOLVE_MONTH),
      fail: [read(CONVERSION, 'aggregate', 1)],
    },
  ],
  [
    '633-involve-month-finish-entry-cannot-be-written-and-the-run-is-failed',
    partnerApply(INVOLVE_MONTH),
    {
      env: APPLY_ON,
      script: MONTH_SCRIPT,
      setup: partnerPreviewed(INVOLVE_MONTH),
      fail: [write(ACTIVITY, 'create', 2)],
    },
  ],
  [
    '634-id-batch-start-entry-cannot-be-written-and-no-id-is-read',
    partnerApply(INVOLVE_IDS),
    {
      env: APPLY_ON,
      script: ID_SCRIPT,
      setup: partnerPreviewed(INVOLVE_IDS),
      fail: [write(ACTIVITY, 'create', 1)],
    },
  ],
  [
    '635-id-batch-finish-entry-cannot-be-written-and-the-run-is-failed',
    partnerApply(INVOLVE_IDS),
    {
      env: APPLY_ON,
      script: ID_SCRIPT,
      setup: partnerPreviewed(INVOLVE_IDS),
      fail: [write(ACTIVITY, 'create', 2)],
    },
  ],
  [
    '636-an-optimise-pull-ended-as-stale-while-it-ran-keeps-its-late-outcome-and-logs-it',
    partnerApply(OPTIMISE_MONTH),
    {
      env: APPLY_ON,
      script: NETWORK_SCRIPT,
      setup: partnerPreviewed(OPTIMISE_MONTH),
      lateFinish: true,
    },
  ],
];

const STEPS: Step[] = [
  ...INDEX_STEPS,
  ...MONTH_PREVIEW_STEPS,
  ...MONTH_APPLY_STEPS,
  ...IDS_PREVIEW_STEPS,
  ...IDS_APPLY_STEPS,
  ...PARTNER_PREVIEW_STEPS,
  ...PARTNER_APPLY_STEPS,
];

function spyOnSharedCalls(
  targets: Array<{ proto: object; method: string }>,
  calls: number[],
): jest.SpyInstance[] {
  let count = 0;
  return targets.map(({ proto, method }) => {
    const orig = (proto as Record<string, (...args: unknown[]) => unknown>)[
      method
    ];
    return jest
      .spyOn(proto as Record<string, (...args: unknown[]) => unknown>, method)
      .mockImplementation(async function (this: unknown, ...args: unknown[]) {
        count += 1;
        if (calls.includes(count)) {
          throw new Error('mongo down');
        }
        return orig.apply(this, args);
      });
  });
}

function hookPgRefreshFail(fail: Fail): jest.SpyInstance[] {
  if (fail.model === ACTIVITY && fail.method === 'create') {
    return spyOnSharedCalls(
      [
        {
          proto: PostgresAdminActivityAdapter.prototype,
          method: 'insertRequiredChange',
        },
        {
          proto: PostgresAdminActivityAdapter.prototype,
          method: 'insertChange',
        },
        {
          proto: PostgresAdminActivityAdapter.prototype,
          method: 'insertRead',
        },
      ],
      fail.calls,
    );
  }
  if (fail.model === PREVIEWS) {
    const method = fail.method === 'create' ? 'insertPreview' : 'findPreview';
    return spyOnSharedCalls(
      [{ proto: PostgresAdminMoneyOperationsAdapter.prototype, method }],
      fail.calls,
    );
  }
  if (fail.model === RUNS) {
    if (fail.method === 'create') {
      return spyOnSharedCalls(
        [
          {
            proto: PostgresAdminMoneyOperationsAdapter.prototype,
            method: 'startRun',
          },
        ],
        fail.calls,
      );
    }
    if (fail.method === 'updateOne') {
      return spyOnSharedCalls(
        [
          {
            proto: PostgresAdminMoneyOperationsAdapter.prototype,
            method: 'finishRun',
          },
          {
            proto: PostgresAdminMoneyOperationsAdapter.prototype,
            method: 'pushRunProgress',
          },
        ],
        fail.calls,
      );
    }
    if (fail.method === 'updateMany') {
      return spyOnSharedCalls(
        [
          {
            proto: PostgresAdminMoneyOperationsAdapter.prototype,
            method: 'abandonStaleRun',
          },
        ],
        fail.calls,
      );
    }
    if (fail.method === 'findOne') {
      return spyOnSharedCalls(
        [
          {
            proto: PostgresAdminMoneyOperationsAdapter.prototype,
            method: 'findRun',
          },
          {
            proto: PostgresAdminMoneyOperationsAdapter.prototype,
            method: 'findRunningRun',
          },
        ],
        fail.calls,
      );
    }
  }
  if (fail.model === CONVERSION) {
    if (fail.method === 'aggregate') {
      return spyOnSharedCalls(
        [
          {
            proto: PostgresAdminMoneyOperationsAdapter.prototype,
            method: 'aggregateCohortStats',
          },
        ],
        fail.calls,
      );
    }
    if (fail.method === 'countDocuments') {
      return spyOnSharedCalls(
        [
          {
            proto: PostgresAdminMoneyOperationsAdapter.prototype,
            method: 'countConversionsMadeBetween',
          },
        ],
        fail.calls,
      );
    }
    if (fail.method === 'findOne') {
      return spyOnSharedCalls(
        [
          {
            proto: PostgresAdminMoneyOperationsAdapter.prototype,
            method: 'findInvolveConversionStatus',
          },
          {
            proto: PostgresAdminMoneyOperationsAdapter.prototype,
            method: 'findConversion',
          },
        ],
        fail.calls,
      );
    }
  }
  throw new Error(`Unhandled fail hook: ${fail.model}.${fail.method}`);
}

describePgAdminF5Recorded(
  'admin money operations, partner re-reads, recorded responses (#6405 Part 1)',
  () => {
    jest.setTimeout(180_000);
    const caller: Row = structuredClone(RECORDING_ADMIN);
    const schema = 'public';
    let pool!: Pool;
    let replay!: (name: string, req: RecordedRequest) => Promise<void>;
    let unreplayed: (() => string[]) | undefined;
    let server!: () => Parameters<typeof request>[0];
    let closeApp!: () => Promise<void>;

    const kitFor = (name: string): SetupKit => ({
      name,
      async send(req, options = {}) {
        const expected = options.expect ?? [200, 201];
        const method = req.method.toLowerCase() as 'post' | 'get';
        const res = await asCaller(caller, options.as ?? {}, () =>
          request(server())
            [method](req.path)
            .send(req.body as object),
        );
        if (!expected.includes(res.status)) {
          throw new Error(
            `Set-up ${req.method} ${req.path} answered ${res.status}: ${res.text}`,
          );
        }
        return res;
      },
      operations: () => {
        const insertMany = async (rows: Row[]) => {
          for (const row of rows) {
            await pool.query(
              `INSERT INTO "${schema}".admin_money_operations (
                id, idempotency_key, operation, lock_key, status,
                actor_id, actor_label, reason, params_key, preview_token,
                before, after, result, progress, error, late_outcome,
                started_at, finished_at
              ) VALUES (
                $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,
                $11::jsonb,$12::jsonb,$13::jsonb,$14::jsonb,$15,$16::jsonb,
                $17::timestamptz,$18::timestamptz
              )`,
              [
                (row._id as { toHexString?: () => string })?.toHexString?.() ??
                  String(row._id ?? '640500000000000000000099'),
                row.idempotency_key,
                row.operation,
                row.lock_key,
                row.status ?? 'running',
                row.actor_id ?? null,
                row.actor_label ?? null,
                row.reason ?? null,
                row.params_key,
                row.preview_token ?? null,
                row.before !== undefined ? JSON.stringify(row.before) : null,
                row.after !== undefined ? JSON.stringify(row.after) : null,
                row.result !== undefined ? JSON.stringify(row.result) : null,
                JSON.stringify(row.progress ?? []),
                row.error ?? null,
                row.late_outcome !== undefined
                  ? JSON.stringify(row.late_outcome)
                  : null,
                (row.started_at as Date)?.toISOString?.() ??
                  new Date().toISOString(),
                (row.finished_at as Date | undefined)?.toISOString?.() ?? null,
              ],
            );
          }
        };
        return {
          insertOne: (row: Row) => insertMany([row]),
          insertMany,
          updateOne: async (
            filter: Row,
            update: { $set?: Row; $unset?: Row } | Array<{ $set?: Row }>,
          ) => {
            const set = Array.isArray(update)
              ? (update[0]?.$set ?? {})
              : (update.$set ?? {});
            const unset = Array.isArray(update) ? {} : (update.$unset ?? {});
            const clauses: string[] = [];
            const params: unknown[] = [];
            for (const [k, v] of Object.entries(set)) {
              if (k === 'status' || k === 'error') {
                params.push(v);
                clauses.push(`${k} = $${params.length}`);
              } else if (k === 'started_at' || k === 'finished_at') {
                params.push(
                  (v as Date | undefined)?.toISOString?.() ??
                    new Date().toISOString(),
                );
                clauses.push(`${k} = $${params.length}::timestamptz`);
              } else if (k === 'late_outcome') {
                if (
                  v &&
                  typeof v === 'object' &&
                  (v as Row).status === '$status'
                ) {
                  clauses.push(
                    `late_outcome = jsonb_build_object('status', status, 'result', result)`,
                  );
                } else {
                  params.push(JSON.stringify(v));
                  clauses.push(`late_outcome = $${params.length}::jsonb`);
                }
              }
            }
            for (const k of Object.keys(unset)) {
              if (['result', 'before', 'after', 'finished_at'].includes(k)) {
                clauses.push(`${k} = NULL`);
              }
            }
            if (clauses.length === 0) return;
            params.push(filter.idempotency_key);
            await pool.query(
              `UPDATE "${schema}".admin_money_operations
               SET ${clauses.join(', ')}
               WHERE idempotency_key = $${params.length}`,
              params,
            );
          },
        } as unknown as ReturnType<SetupKit['operations']>;
      },
      previews: () =>
        ({
          insertOne: async (row: Row) => {
            await pool.query(
              `INSERT INTO "${schema}".admin_money_operation_previews (
                id, token, kind, actor_id, params_key, state_hash, summary, expires_at
              ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::timestamptz)`,
              [
                (row._id as { toHexString?: () => string })?.toHexString?.() ??
                  String(row._id ?? '640500000000000000000098'),
                row.token,
                row.kind,
                row.actor_id,
                row.params_key,
                row.state_hash,
                JSON.stringify(row.summary ?? {}),
                (row.expires_at as Date)?.toISOString?.() ??
                  new Date(Date.now() + 15 * 60_000).toISOString(),
              ],
            );
          },
          updateMany: async (_filter: Row, update: { $set?: Row }) => {
            const set = update.$set ?? {};
            const clauses: string[] = [];
            const params: unknown[] = [];
            for (const [k, v] of Object.entries(set)) {
              if (k === 'summary') {
                params.push(JSON.stringify(v));
                clauses.push(`summary = $${params.length}::jsonb`);
              } else if (k === 'kind') {
                params.push(v);
                clauses.push(`kind = $${params.length}`);
              }
            }
            if (clauses.length > 0) {
              await pool.query(
                `UPDATE "${schema}".admin_money_operation_previews SET ${clauses.join(', ')}`,
                params,
              );
            }
          },
        }) as unknown as ReturnType<SetupKit['previews']>,
      tick(ms) {
        jest.setSystemTime(new Date(Date.now() + ms));
      },
    });

    beforeAll(async () => {
      const booted = await bootPgAdminApp({
        modules: [PartnerRereadPgRecordedModule],
        guards: [AuthAdminGuard],
        user: caller,
        schema,
        env: { [RECONCILE]: undefined, [PARTNER]: undefined },
      });
      pool = booted.pool;
      closeApp = booted.close;
      readsRef.current = pgPartnerRereadStandIn(pool, schema);
      const runner = pgAdminRecordedHttp(
        () => booted.app.getHttpServer(),
        path.join(
          __dirname,
          '../../test-support/recorded/admin-money-operations-refresh',
        ),
        { pool: () => pool, schema },
      );
      replay = runner;
      unreplayed = runner.unreplayed;
      server = () => booted.app.getHttpServer();
      jest.useFakeTimers({
        doNotFake: [
          'nextTick',
          'setImmediate',
          'setTimeout',
          'clearTimeout',
          'setInterval',
          'clearInterval',
          'performance',
        ],
      });
      await buildIndexFence(captured.get());
    });

    afterAll(async () => {
      try {
        jest.useRealTimers();
        if (unreplayed) {
          checkEveryStepReplayed(
            unreplayed(),
            'admin-money-operations-refresh',
            undefined,
          );
        }
      } finally {
        await closeApp?.();
      }
    });

    it('uses each step number once', () => {
      const numbers = STEPS.map(([name]) => /^\d+[a-z]?/.exec(name)?.[0]);
      expect(numbers.every(Boolean)).toBe(true);
      expect(new Set(numbers).size).toBe(numbers.length);
    });

    it.each(STEPS)('%s', async (name, req, opts = {}) => {
      setStepClock(name, STEP_CLOCK);
      await pool.query(
        `TRUNCATE "${schema}".admin_money_operations, "${schema}".admin_money_operation_previews, "${schema}".admin_activity_events CASCADE`,
      );
      await seedPgMoneyConversions(pool, schema, [
        ...CONVERSIONS,
        ...(opts.extra ?? []),
      ]);
      await seedPgMoneyOpsRuns(pool, schema, []);
      const kit = kitFor(name);
      readsRef.current!.reset({
        ...(opts.script ?? {}),
        ...(opts.lateFinish
          ? {
              during: () =>
                kit.operations().updateOne(
                  { idempotency_key: requestId(name) },
                  {
                    $set: {
                      status: 'abandoned',
                      finished_at: new Date(),
                      error: 'lock expired',
                    },
                  },
                ),
            }
          : {}),
      });
      const spies: jest.SpyInstance[] = [pinPreviewTokens(name)];
      try {
        if (opts.setup) {
          await withEnv(opts.setupEnv ?? opts.env ?? {}, () =>
            opts.setup!(kit),
          );
        }
        if (opts.fence) {
          forgetIndexFence(captured.get());
          if (opts.fence === 'fails') {
            spies.push(
              ...spyOnSharedCalls(
                [
                  {
                    proto: PostgresAdminMoneyOperationsAdapter.prototype,
                    method: 'ensureIndexes',
                  },
                ],
                [1],
              ),
            );
          }
        }
        for (const fail of opts.fail ?? []) {
          spies.push(...hookPgRefreshFail(fail));
        }
        if (opts.seam) {
          const orig = PostgresAdminMoneyOperationsAdapter.prototype.startRun;
          let fired = false;
          const competitor = opts.seam.competitor;
          spies.push(
            jest
              .spyOn(PostgresAdminMoneyOperationsAdapter.prototype, 'startRun')
              .mockImplementation(async function (
                this: PostgresAdminMoneyOperationsAdapter,
                ...args
              ) {
                if (!fired) {
                  fired = true;
                  await competitor(kit);
                }
                return orig.apply(this, args);
              }),
          );
        }
        const recorded = typeof req === 'function' ? req(name) : req;
        await withEnv(opts.env ?? {}, () =>
          asCaller(caller, opts.as ?? {}, () => replay(name, recorded)),
        );
      } finally {
        for (const spy of spies.reverse()) spy.mockRestore();
        if (opts.fence) await buildIndexFence(captured.get());
      }
    });
  },
);
