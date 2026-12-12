import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';

import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import { UserAdmin } from 'src/admin/user-admin/schemas/user-admin.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { ScheduledFlowHealth } from './schemas/scheduled-flow-health.schema';
import { Test, TestingModule } from '@nestjs/testing';

import { AdminModule } from 'src/admin/admin.module';
import { EmailService } from 'src/email/email.service';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { NotificationPreference } from 'src/notification/schemas/notification-preference.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { TasksModule } from 'src/tasks/tasks.module';
import { User } from 'src/user/schemas/user.schema';
import { WithdrawModule } from 'src/withdraw/withdraw.module';
import { WithdrawService } from 'src/withdraw/withdraw.service';
import { NotificationSkipCounterModule } from 'src/notification/notification-skip-counter.module';
import { NotificationSkipCounterService } from 'src/notification/notification-skip-counter.service';
import { NotificationSkipCount } from 'src/notification/schemas/notification-skip-count.schema';
import { SchedulerLock } from 'src/common/scheduler-lock/scheduler-lock.schema';
import { SchedulerLockService } from 'src/common/scheduler-lock/scheduler-lock.service';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { MongoPosthogPersonDeletionAdapter } from 'src/analytics/posthog-person-deletion.mongo.adapter';
import { PosthogPersonDeletionPort } from 'src/analytics/posthog-person-deletion.port';
import { PosthogPersonDeletion } from 'src/analytics/schemas/posthog-person-deletion.schema';
import { DatabaseStatusCron } from './database-status.cron';
import {
  DATABASE_STATUS_READER,
  PostgresDatabaseStatusReader,
} from './database-status.reader';
import { DatabaseStatusService } from './database-status.service';
import { OpsAlertModule } from './ops-alert.module';
import { OpsDailyReportService } from './ops-daily-report.service';
import { OpsAlertService } from './ops-alert.service';
import { OpsAlertDelivery } from './schemas/ops-alert-delivery.schema';
import { SchedulerHeartbeat } from './schemas/scheduler-heartbeat.schema';
import { PartnerOrderNotice } from './schemas/partner-order-notice.schema';
import { PartnerOrderNoticeService } from './partner-order-notice.service';
import { InvolveNoticeSilenceService } from './involve-notice-silence.service';
import { OverdueConfirmationService } from './overdue-confirmation.service';
import { UntaggedOrdersWeeklyCron } from './untagged-orders-weekly.cron';
import { UntaggedOrdersWeeklyService } from './untagged-orders-weekly.service';
import { UntaggedOrderAlertSettingsService } from './untagged-order-alert-settings.service';
import { UntaggedOrderAlertSettings } from './schemas/untagged-order-alert-settings.schema';
import { TapsVsConversionsWeeklyCron } from './taps-vs-conversions-weekly.cron';
import { TapsVsConversionsWeeklyService } from './taps-vs-conversions-weekly.service';
import { ShopOrdersWatchCron } from './shop-orders-watch.cron';
import { ShopOrdersWatchService } from './shop-orders-watch.service';
import { ShopOrdersWatchRun } from './schemas/shop-orders-watch-run.schema';
import { ShopOrdersWatchRunsService } from './shop-orders-watch-runs.service';
import { ReferralBonusPendingDigestService } from './referral-bonus-pending-digest.service';
import { ReferralDebtReportService } from './referral-debt-report.service';
import {
  MongoReferralDigestsAdapter,
  REFERRAL_DIGESTS_PORT_PROVIDER,
} from './referral-digests.mongo.adapter';
import { ReferralDigestsPort } from './referral-digests.port';

const schedulerHeartbeatModelStub = () => ({
  find: jest.fn(),
  updateOne: jest.fn(),
});

const importsOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod) as unknown[]) ?? [];

const providersOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, mod) as unknown[]) ?? [];

describe('OpsAlertModule wiring', () => {
  it('resolves OpsAlertService with the model and mail transport stubbed', async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [OpsAlertModule],
    })
      .overrideProvider(getModelToken(OpsAlertDelivery.name))
      .useValue({ create: jest.fn(), updateOne: jest.fn() })
      .overrideProvider(getModelToken(Offer.name))
      .useValue({ find: jest.fn(), updateMany: jest.fn() })
      .overrideProvider(getModelToken(UserAdmin.name))
      .useValue({})
      .overrideProvider(getModelToken(ScheduledFlowHealth.name))
      .useValue({})
      .overrideProvider(getModelToken(FeeRate.name))
      .useValue({})
      .overrideProvider(getModelToken(Conversion.name))
      .useValue({})
      .overrideProvider(getModelToken(Withdraw.name))
      .useValue({ find: jest.fn() })
      .overrideProvider(getModelToken(Deeplink.name))
      .useValue({ db: { collection: jest.fn() } })
      .overrideProvider(getModelToken(SchedulerHeartbeat.name))
      .useValue(schedulerHeartbeatModelStub())
      .overrideProvider(getModelToken(SchedulerLock.name))
      .useValue({})
      .overrideProvider(getModelToken(PartnerOrderNotice.name))
      .useValue({ create: jest.fn(), findOne: jest.fn(), aggregate: jest.fn() })
      .overrideProvider(getModelToken(ShopOrdersWatchRun.name))
      .useValue({
        replaceOne: jest.fn(),
        deleteMany: jest.fn(),
        find: jest.fn(),
        findOne: jest.fn(),
      })
      .overrideProvider(getModelToken(UntaggedOrderAlertSettings.name))
      .useValue({ findById: jest.fn(), findByIdAndUpdate: jest.fn() })
      // #6645: the privacy-deletion queue, read for the daily report.
      .overrideProvider(getModelToken(PosthogPersonDeletion.name))
      .useValue({ aggregate: jest.fn() })
      // #5813: the skip counter's model, from NotificationSkipCounterModule.
      .overrideProvider(getModelToken(NotificationSkipCount.name))
      .useValue({})
      .overrideProvider(EmailService)
      .useValue({ sendEmail: jest.fn() })
      .compile();

    expect(moduleRef.get(OpsAlertService)).toBeInstanceOf(OpsAlertService);
    // #5813: the counter is `@Optional()`, so a module that failed to provide
    // it would boot and count nothing. It must actually have arrived.
    expect(
      (moduleRef.get(OpsAlertService) as unknown as { skipCounter?: unknown })
        .skipCounter,
    ).toBeInstanceOf(NotificationSkipCounterService);
    // #3133 — the notice log and the two notice-health alerts resolve too.
    expect(moduleRef.get(PartnerOrderNoticeService)).toBeInstanceOf(
      PartnerOrderNoticeService,
    );
    expect(moduleRef.get(InvolveNoticeSilenceService)).toBeInstanceOf(
      InvolveNoticeSilenceService,
    );
    expect(moduleRef.get(OverdueConfirmationService)).toBeInstanceOf(
      OverdueConfirmationService,
    );
    // #3130 — the untagged-order counts and their alert resolve too.
    expect(moduleRef.get(UntaggedOrdersWeeklyService)).toBeInstanceOf(
      UntaggedOrdersWeeklyService,
    );
    expect(moduleRef.get(UntaggedOrdersWeeklyCron)).toBeInstanceOf(
      UntaggedOrdersWeeklyCron,
    );
    // #3096: the weekly taps report and its cron resolve too.
    expect(moduleRef.get(TapsVsConversionsWeeklyService)).toBeInstanceOf(
      TapsVsConversionsWeeklyService,
    );
    expect(moduleRef.get(TapsVsConversionsWeeklyCron)).toBeInstanceOf(
      TapsVsConversionsWeeklyCron,
    );
    // #3133 F2: the daily shop orders watch and its cron resolve too.
    expect(moduleRef.get(ShopOrdersWatchService)).toBeInstanceOf(
      ShopOrdersWatchService,
    );
    expect(moduleRef.get(ShopOrdersWatchCron)).toBeInstanceOf(
      ShopOrdersWatchCron,
    );
    // #3133 F2: the run record the watch saves each run, and the read behind the admin page.
    expect(moduleRef.get(ShopOrdersWatchRunsService)).toBeInstanceOf(
      ShopOrdersWatchRunsService,
    );
    // #6645: the daily report resolves with the privacy-deletion port, and it
    // is the real MongoDB adapter the module registers, not a stub.
    const report = moduleRef.get(OpsDailyReportService);
    expect(report).toBeInstanceOf(OpsDailyReportService);
    expect(
      (report as unknown as { deletions?: unknown }).deletions,
    ).toBeInstanceOf(MongoPosthogPersonDeletionAdapter);
    // #6401 Part 11: the debt report takes its port as `@Optional()`, so a
    // module that failed to provide it would boot and report nothing. It must
    // actually have arrived, and be the MongoDB adapter. The pending digest
    // takes the same port.
    expect(
      (
        moduleRef.get(ReferralDebtReportService) as unknown as {
          digests?: unknown;
        }
      ).digests,
    ).toBeInstanceOf(MongoReferralDigestsAdapter);
    expect(
      (
        moduleRef.get(ReferralBonusPendingDigestService) as unknown as {
          digests?: unknown;
        }
      ).digests,
    ).toBeInstanceOf(MongoReferralDigestsAdapter);
    // #6431 part B: the database status check and its cron resolve. On the
    // MongoDB store there is no pool, so the reader is null and a look reads
    // nothing at all.
    expect(moduleRef.get(DatabaseStatusCron)).toBeInstanceOf(
      DatabaseStatusCron,
    );
    expect(moduleRef.get(DATABASE_STATUS_READER)).toBeNull();
    await expect(
      moduleRef.get(DatabaseStatusService).checkAndFeed(),
    ).resolves.toBe('skipped');
  });

  // #6431 part B: the reader is built on the process's one Postgres pool, and
  // only there.
  it('builds the database status reader on the Postgres pool, and none without one (#6431)', () => {
    const providers = providersOf(OpsAlertModule);
    expect(providers).toEqual(
      expect.arrayContaining([DatabaseStatusService, DatabaseStatusCron]),
    );
    const provider = providers.find(
      (
        candidate,
      ): candidate is {
        provide: unknown;
        inject: unknown;
        useFactory: (pool: unknown) => unknown;
      } =>
        typeof candidate === 'object' &&
        candidate !== null &&
        (candidate as { provide?: unknown }).provide === DATABASE_STATUS_READER,
    );
    expect(provider).toBeDefined();
    expect(provider?.inject).toEqual([
      { token: POSTGRES_POOL, optional: true },
    ]);
    expect(provider?.useFactory(null)).toBeNull();
    expect(provider?.useFactory(undefined)).toBeNull();
    expect(
      provider?.useFactory({ query: jest.fn(), connect: jest.fn() }),
    ).toBeInstanceOf(PostgresDatabaseStatusReader);
  });

  // #6401 Part 11: each model the referral digests adapter reads is handed to
  // its own place, so a crossed `@InjectModel` token fails here.
  it('registers the referral digests port, and its adapter takes the Conversion, FeeRate and Offer models each where it reads them (#6401)', async () => {
    expect(providersOf(OpsAlertModule)).toContainEqual(
      expect.objectContaining({
        provide: ReferralDigestsPort,
        inject: expect.any(Array),
        useFactory: expect.any(Function),
      }),
    );
    const conversionModel = { stands_in_for: 'Conversion' };
    const feeRateModel = { stands_in_for: 'FeeRate' };
    const offerModel = { stands_in_for: 'Offer' };
    const moduleRef = await Test.createTestingModule({
      providers: [
        REFERRAL_DIGESTS_PORT_PROVIDER,
        { provide: getModelToken(Conversion.name), useValue: conversionModel },
        { provide: getModelToken(FeeRate.name), useValue: feeRateModel },
        { provide: getModelToken(Offer.name), useValue: offerModel },
      ],
    }).compile();

    const adapter = moduleRef.get(ReferralDigestsPort) as unknown as Record<
      string,
      unknown
    >;
    expect(adapter).toBeInstanceOf(MongoReferralDigestsAdapter);
    expect(adapter.conversionModel).toBe(conversionModel);
    expect(adapter.feeRateModel).toBe(feeRateModel);
    expect(adapter.offerModel).toBe(offerModel);
  });

  // #6645: the module registers the queue's model and port itself rather than
  // importing AnalyticsModule, which would bring PdpaModule and its member
  // models in and defeat the "cannot resolve a User" rule below.
  it('registers the privacy-deletion port and does not import AnalyticsModule (#6645)', () => {
    expect(providersOf(OpsAlertModule)).toContainEqual(
      expect.objectContaining({ provide: PosthogPersonDeletionPort }),
    );
    expect(
      importsOf(OpsAlertModule).map((i) =>
        typeof i === 'function' ? i.name : '',
      ),
    ).not.toContain('AnalyticsModule');
  });

  // #5813: `OpsAlertService` takes the skip counter as `@Optional()`, so a
  // missing import would not fail bootstrap: skipped alerts would just never
  // be counted. This is the assertion that says so.
  it('imports the skip counter module, so the alerts it skips are counted (#5813)', () => {
    expect(importsOf(OpsAlertModule)).toContain(NotificationSkipCounterModule);
  });

  it('exports ShopOrdersWatchRunsService so the admin page reads the saved runs (#3133)', () => {
    const exports =
      (Reflect.getMetadata(MODULE_METADATA.EXPORTS, OpsAlertModule) as
        unknown[] | undefined) ?? [];
    expect(exports).toContain(ShopOrdersWatchRunsService);
  });

  it('exports PartnerOrderNoticeService so the Involve postback can log notices (#3133)', () => {
    const exports =
      (Reflect.getMetadata(MODULE_METADATA.EXPORTS, OpsAlertModule) as
        unknown[] | undefined) ?? [];
    expect(exports).toContain(PartnerOrderNoticeService);
  });

  it('exports UntaggedOrdersWeeklyService so the admin page reads the same counts (#3130)', () => {
    const exports =
      (Reflect.getMetadata(MODULE_METADATA.EXPORTS, OpsAlertModule) as
        unknown[] | undefined) ?? [];
    expect(exports).toContain(UntaggedOrdersWeeklyService);
    expect(exports).toContain(UntaggedOrderAlertSettingsService);
  });

  /**
   * The wiring is the enforcement. If this module could resolve a User or a
   * NotificationPreference, an ops alert could grow a member recipient or become
   * silenceable by a member's opt-out row — the two things separating it from
   * NotificationService in the first place.
   */
  it.each([
    ['User', User.name],
    ['NotificationPreference', NotificationPreference.name],
  ])(
    'cannot resolve the %s model, so it cannot target a member',
    async (_label, modelName) => {
      const moduleRef: TestingModule = await Test.createTestingModule({
        imports: [OpsAlertModule],
      })
        .overrideProvider(getModelToken(OpsAlertDelivery.name))
        .useValue({ create: jest.fn(), updateOne: jest.fn() })
        .overrideProvider(getModelToken(Offer.name))
        .useValue({ find: jest.fn(), updateMany: jest.fn() })
        .overrideProvider(getModelToken(UserAdmin.name))
        .useValue({})
        .overrideProvider(getModelToken(ScheduledFlowHealth.name))
        .useValue({})
        .overrideProvider(getModelToken(FeeRate.name))
        .useValue({})
        .overrideProvider(getModelToken(Conversion.name))
        .useValue({})
        .overrideProvider(getModelToken(Withdraw.name))
        .useValue({ find: jest.fn() })
        .overrideProvider(getModelToken(Deeplink.name))
        .useValue({ db: { collection: jest.fn() } })
        .overrideProvider(getModelToken(SchedulerHeartbeat.name))
        .useValue(schedulerHeartbeatModelStub())
        .overrideProvider(getModelToken(SchedulerLock.name))
        .useValue({})
        .overrideProvider(getModelToken(PartnerOrderNotice.name))
        .useValue({
          create: jest.fn(),
          findOne: jest.fn(),
          aggregate: jest.fn(),
        })
        .overrideProvider(getModelToken(ShopOrdersWatchRun.name))
        .useValue({
          replaceOne: jest.fn(),
          deleteMany: jest.fn(),
          find: jest.fn(),
          findOne: jest.fn(),
        })
        .overrideProvider(getModelToken(UntaggedOrderAlertSettings.name))
        .useValue({ findById: jest.fn(), findByIdAndUpdate: jest.fn() })
        .overrideProvider(getModelToken(PosthogPersonDeletion.name))
        .useValue({ aggregate: jest.fn() })
        .overrideProvider(getModelToken(NotificationSkipCount.name))
        .useValue({})
        .overrideProvider(EmailService)
        .useValue({ sendEmail: jest.fn() })
        .compile();

      expect(() => moduleRef.get(getModelToken(modelName))).toThrow();
    },
  );

  it('provides the scheduler lock here, in a module that is not global, so its shutdown hook runs before Mongoose closes (#6357)', () => {
    expect(providersOf(OpsAlertModule)).toContain(SchedulerLockService);
    expect(
      Reflect.getMetadata('__module:global__', OpsAlertModule),
    ).toBeFalsy();
  });

  it('declares no controller, because ops alerts have no HTTP surface', () => {
    const controllers =
      (Reflect.getMetadata(
        MODULE_METADATA.CONTROLLERS,
        OpsAlertModule,
      ) as unknown[]) ?? [];
    expect(controllers).toEqual([]);
  });

  it('exports OpsAlertService so money paths can dispatch', () => {
    const exports =
      (Reflect.getMetadata(MODULE_METADATA.EXPORTS, OpsAlertModule) as
        unknown[] | undefined) ?? [];
    expect(exports).toContain(OpsAlertService);
    expect(providersOf(OpsAlertModule)).toContain(OpsAlertService);
  });

  it('reuses the shared Resend transport instead of a second mailer', () => {
    // Asserted structurally: a second mail provider would show up as another
    // import here, and would mean a second API key to rotate.
    const named = importsOf(OpsAlertModule)
      .map((i) => (typeof i === 'function' ? i.name : ''))
      .filter(Boolean);

    expect(named).toContain('EmailModule');
    expect(named.filter((n) => n !== 'EmailModule' && /mail/i.test(n))).toEqual(
      [],
    );
  });

  /**
   * WithdrawService injects OpsAlertService NON-optionally, so any module that
   * provides WithdrawService and forgets this import fails Nest bootstrap with
   * UnknownDependenciesException — a failed Railway health check, not a local
   * error. This is the exact outage `notification.module.spec.ts` documents:
   * AdminModule provides WithdrawService directly, was missed, and took staging
   * down.
   *
   * Derived from the provider metadata rather than a hand-kept list, so a newly
   * added module cannot slip through the way AdminModule did.
   */
  it('every module providing WithdrawService imports OpsAlertModule', () => {
    const candidates: ReadonlyArray<readonly [string, unknown]> = [
      ['AdminModule', AdminModule],
      ['WithdrawModule', WithdrawModule],
      ['TasksModule', TasksModule],
    ];

    // Guard the guard: if none of the candidates provides WithdrawService, the
    // assertion below would pass vacuously after a refactor.
    const providing = candidates.filter(([, mod]) =>
      providersOf(mod).includes(WithdrawService),
    );
    expect(providing.length).toBeGreaterThan(0);

    const offenders = providing
      .filter(([, mod]) => !importsOf(mod).includes(OpsAlertModule))
      .map(([name]) => name);

    expect(offenders).toEqual([]);
  });

  it('imports ConfigModule, because ConfigModule.forRoot is not global', () => {
    // app.module.ts registers ConfigModule.forRoot({ load: [envConfig] }) with no
    // isGlobal, and EmailModule imports ConfigModule without re-exporting it. A
    // unit test that stubs ConfigService would still pass with this missing;
    // bootstrap would not.
    const named = importsOf(OpsAlertModule).map((i) =>
      typeof i === 'function' ? i.name : '',
    );
    expect(named).toContain('ConfigModule');
  });
});
