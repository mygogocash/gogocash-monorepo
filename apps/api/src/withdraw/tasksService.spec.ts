import { Logger } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TasksService } from './tasksService';

describe('Withdraw TasksService', () => {
  it('awaits the rank payout job so cron failures and leases are observable', async () => {
    let release!: () => void;
    const payout = new Promise<void>((resolve) => {
      release = resolve;
    });
    const withdrawService = {
      adminAddRewardConversionForQuest: jest.fn().mockReturnValue(payout),
    };
    const service = new TasksService(
      { syncConversion: jest.fn() } as never,
      withdrawService as never,
    );
    let settled = false;

    const running = service.addConversionReward().then(() => {
      settled = true;
    });
    await Promise.resolve();

    expect(
      withdrawService.adminAddRewardConversionForQuest,
    ).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);
    release();
    await running;
    expect(settled).toBe(true);
  });

  it('propagates rank payout failures instead of returning a false cron success', async () => {
    const service = new TasksService(
      { syncConversion: jest.fn() } as never,
      {
        adminAddRewardConversionForQuest: jest
          .fn()
          .mockRejectedValue(new Error('rank payout failed')),
      } as never,
    );

    await expect(service.addConversionReward()).rejects.toThrow(
      'rank payout failed',
    );
  });

  describe('CRON_ENABLED legacy-cron gate (dual-stack beta safety)', () => {
    const originalCronEnabled = process.env.CRON_ENABLED;

    afterEach(() => {
      if (originalCronEnabled === undefined) delete process.env.CRON_ENABLED;
      else process.env.CRON_ENABLED = originalCronEnabled;
    });

    it('skips the 12h conversion sync when CRON_ENABLED=false', async () => {
      process.env.CRON_ENABLED = 'false';
      const jobService = { syncConversion: jest.fn() };
      const service = new TasksService(
        jobService as never,
        {
          adminAddRewardConversionForQuest: jest.fn(),
        } as never,
      );

      await service.handleCron();

      expect(jobService.syncConversion).not.toHaveBeenCalled();
    });

    it('skips the monthly rank payout when CRON_ENABLED=false', async () => {
      process.env.CRON_ENABLED = 'false';
      const withdrawService = {
        adminAddRewardConversionForQuest: jest.fn(),
      };
      const service = new TasksService(
        { syncConversion: jest.fn() } as never,
        withdrawService as never,
      );

      await service.addConversionReward();

      expect(
        withdrawService.adminAddRewardConversionForQuest,
      ).not.toHaveBeenCalled();
    });

    it('runs the conversion sync when CRON_ENABLED is unset', async () => {
      delete process.env.CRON_ENABLED;
      const jobService = {
        syncConversion: jest.fn().mockResolvedValue(undefined),
      };
      const service = new TasksService(
        jobService as never,
        {
          adminAddRewardConversionForQuest: jest.fn(),
        } as never,
      );

      await service.handleCron();

      expect(jobService.syncConversion).toHaveBeenCalledTimes(1);
    });

    it('skips the historical reconciliation sweep when CRON_ENABLED=false', async () => {
      process.env.CRON_ENABLED = 'false';
      const jobService = {
        reconcileInvolveHistoricalCohorts: jest
          .fn()
          .mockResolvedValue({ cohorts: [], totalIngested: 0 }),
      };
      const service = new TasksService(jobService as never, {} as never);

      await service.handleHistoricalReconciliation();

      expect(
        jobService.reconcileInvolveHistoricalCohorts,
      ).not.toHaveBeenCalled();
      delete process.env.CRON_ENABLED;
    });

    it('skips the historical reconciliation sweep when INVOLVE_RECONCILIATION_ENABLED=false', async () => {
      process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';
      const jobService = {
        reconcileInvolveHistoricalCohorts: jest
          .fn()
          .mockResolvedValue({ cohorts: [], totalIngested: 0 }),
      };
      const service = new TasksService(jobService as never, {} as never);

      await service.handleHistoricalReconciliation();

      expect(
        jobService.reconcileInvolveHistoricalCohorts,
      ).not.toHaveBeenCalled();
      delete process.env.INVOLVE_RECONCILIATION_ENABLED;
    });

    it('runs the historical reconciliation sweep when enabled', async () => {
      delete process.env.CRON_ENABLED;
      delete process.env.INVOLVE_RECONCILIATION_ENABLED;
      const jobService = {
        reconcileInvolveHistoricalCohorts: jest
          .fn()
          .mockResolvedValue({ cohorts: [], totalIngested: 0 }),
      };
      const service = new TasksService(jobService as never, {} as never);

      await service.handleHistoricalReconciliation();

      // #3098 — the 4-month window plus every older month still Pending.
      expect(jobService.reconcileInvolveHistoricalCohorts).toHaveBeenCalledWith(
        {
          monthsBack: 4,
          includeAllPending: true,
        },
      );
    });
  });

  it('coalesces overlapping in-process cron/manual calls onto one bounded run', async () => {
    let release!: () => void;
    const payout = new Promise<void>((resolve) => {
      release = resolve;
    });
    const withdrawService = {
      adminAddRewardConversionForQuest: jest.fn().mockReturnValue(payout),
    };
    const service = new TasksService(
      { syncConversion: jest.fn() } as never,
      withdrawService as never,
    );

    const first = service.addConversionReward();
    const second = service.addConversionReward();
    await Promise.resolve();
    expect(
      withdrawService.adminAddRewardConversionForQuest,
    ).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([first, second]);
  });
});

/**
 * The prize run has to be able to fire on the day a quest actually says.
 *
 * It used to run once a month, at 00:01 on the 7th, and pay ONE quest. That
 * matched a calendar-month GoGoQuest by coincidence — end of the month plus a
 * seven-day wait for arrivals IS the 7th — but it could never honour a quest
 * ending mid-month, and with two quests due it stranded one for a month.
 *
 * Daily is the smallest cadence that lets "N days after this quest ends" mean
 * what it says. Paying nothing is the normal outcome of a run; the service
 * already logs and returns when no quest is due.
 */
describe('rank payout schedule', () => {
  const source = readFileSync(join(__dirname, 'tasksService.ts'), 'utf8');

  it('fires daily rather than once a month on the 7th', () => {
    expect(source).not.toContain("@Cron('0 1 0 7 * *')");
    expect(source).toContain('addConversionReward');
    expect(source).toMatch(
      /@Cron\((?:CronExpression\.EVERY_DAY|'0 1 0 \* \* \*')/,
    );
  });
});

/**
 * #3110: the nightly re-read follows the owner's status rule only once
 * PARTNER_REREAD_BY_STATUS_ENABLED is 1, re-reads Optimise and AccessTrade
 * only once PARTNER_REREAD_OTHER_NETWORKS_ENABLED is 1 (both off by default,
 * like every new schedule on the cron owner), and records each partner's
 * health so ops hear about a partner API that keeps failing or goes quiet.
 */
describe('partner re-read flags and health (#3110)', () => {
  const KEYS = [
    'CRON_ENABLED',
    'INVOLVE_RECONCILIATION_ENABLED',
    'PARTNER_REREAD_BY_STATUS_ENABLED',
    'PARTNER_REREAD_OTHER_NETWORKS_ENABLED',
    'ENABLE_IMPACT_CONVERSION_INGESTION',
    'IMPACT_ACCOUNT_SID',
    'IMPACT_AUTH_TOKEN',
    'IMPACT_ACTIVE_CONTRACT_GATE',
  ] as const;
  const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));

  beforeEach(() => {
    for (const key of KEYS) delete process.env[key];
  });

  afterEach(() => {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  function build(
    involve: Record<string, unknown> | Error = {
      cohorts: [],
      totalIngested: 3,
      failedCohorts: [],
    },
    others: unknown[] = [],
  ) {
    const jobService = {
      syncConversion: jest.fn().mockResolvedValue({ ingested: 5 }),
      reconcileInvolveHistoricalCohorts:
        involve instanceof Error
          ? jest.fn().mockRejectedValue(involve)
          : jest.fn().mockResolvedValue(involve),
      reconcileOtherNetworkCohorts: jest.fn().mockResolvedValue(others),
    };
    const flowHealth = {
      record: jest.fn((_flow: string, work: () => Promise<unknown>) => work()),
    };
    const partnerHealth = {
      recordRun: jest.fn().mockResolvedValue({ alert: null }),
    };
    const service = new TasksService(
      jobService as never,
      {} as never,
      flowHealth as never,
      partnerHealth as never,
    );
    return { service, jobService, flowHealth, partnerHealth };
  }

  it('asks for the status-based months only when PARTNER_REREAD_BY_STATUS_ENABLED is exactly 1', async () => {
    for (const value of [undefined, '', '0', 'true', 'yes']) {
      if (value === undefined)
        delete process.env.PARTNER_REREAD_BY_STATUS_ENABLED;
      else process.env.PARTNER_REREAD_BY_STATUS_ENABLED = value;
      const off = build();
      await off.service.handleHistoricalReconciliation();
      expect(
        off.jobService.reconcileInvolveHistoricalCohorts,
      ).toHaveBeenCalledWith({ monthsBack: 4, includeAllPending: true });
    }

    process.env.PARTNER_REREAD_BY_STATUS_ENABLED = '1';
    const on = build();
    await on.service.handleHistoricalReconciliation();
    expect(
      on.jobService.reconcileInvolveHistoricalCohorts,
    ).toHaveBeenCalledWith({
      monthsBack: 4,
      includeAllPending: true,
      includeByStatus: true,
    });
  });

  it('re-reads the other networks only when PARTNER_REREAD_OTHER_NETWORKS_ENABLED is exactly 1', async () => {
    process.env.PARTNER_REREAD_OTHER_NETWORKS_ENABLED = 'true';
    const off = build();
    await off.service.handleHistoricalReconciliation();
    expect(off.jobService.reconcileOtherNetworkCohorts).not.toHaveBeenCalled();

    process.env.PARTNER_REREAD_OTHER_NETWORKS_ENABLED = '1';
    const on = build();
    await on.service.handleHistoricalReconciliation();
    expect(on.jobService.reconcileOtherNetworkCohorts).toHaveBeenCalledTimes(1);
  });

  it('runs neither on a stack that does not own the cron', async () => {
    process.env.CRON_ENABLED = 'false';
    process.env.PARTNER_REREAD_BY_STATUS_ENABLED = '1';
    process.env.PARTNER_REREAD_OTHER_NETWORKS_ENABLED = '1';
    const h = build();

    await h.service.handleHistoricalReconciliation();

    expect(
      h.jobService.reconcileInvolveHistoricalCohorts,
    ).not.toHaveBeenCalled();
    expect(h.jobService.reconcileOtherNetworkCohorts).not.toHaveBeenCalled();
    expect(h.partnerHealth.recordRun).not.toHaveBeenCalled();
  });

  it('records a healthy nightly Involve run with the rows it passed on', async () => {
    const h = build({ cohorts: [], totalIngested: 7, failedCohorts: [] });

    await h.service.handleHistoricalReconciliation();

    expect(h.partnerHealth.recordRun).toHaveBeenCalledWith('involve', {
      kind: 'ok',
      ingested: 7,
    });
    expect(h.flowHealth.record).toHaveBeenCalledWith(
      'purchase_pull',
      expect.any(Function),
    );
  });

  it('counts a run with a failed month as a failed run, and tells the flow health', async () => {
    const h = build({
      cohorts: [],
      totalIngested: 4,
      failedCohorts: ['2026-01', '2026-08'],
    });

    await expect(h.service.handleHistoricalReconciliation()).rejects.toThrow(
      /involve.*2026-01, 2026-08/,
    );
    expect(h.partnerHealth.recordRun).toHaveBeenCalledWith('involve', {
      kind: 'failed',
      failedMonths: ['2026-01', '2026-08'],
    });
  });

  it('counts a failed month lookup as a failed run', async () => {
    const h = build({
      cohorts: [],
      totalIngested: 4,
      failedCohorts: [],
      discoveryFailed: true,
    });

    await expect(h.service.handleHistoricalReconciliation()).rejects.toThrow(
      /involve/,
    );
    expect(h.partnerHealth.recordRun).toHaveBeenCalledWith('involve', {
      kind: 'failed',
      failedMonths: [],
    });
  });

  it('records a run that threw as failed and lets the error through', async () => {
    const h = build(new Error('Involve sign-in failed'));

    await expect(h.service.handleHistoricalReconciliation()).rejects.toThrow(
      'Involve sign-in failed',
    );
    expect(h.partnerHealth.recordRun).toHaveBeenCalledWith('involve', {
      kind: 'failed',
      failedMonths: [],
    });
  });

  it('records each other network that ran under its own name, and still fails the run for one bad month', async () => {
    process.env.PARTNER_REREAD_OTHER_NETWORKS_ENABLED = '1';
    const h = build(undefined, [
      {
        network: 'optimise',
        ran: true,
        months: [],
        ingested: 2,
        failedRows: 0,
        failedMonths: [],
        deferredMonths: [],
      },
      {
        network: 'accesstrade',
        ran: true,
        months: [],
        ingested: 0,
        failedRows: 0,
        failedMonths: ['2026-09'],
        deferredMonths: [],
      },
    ]);

    await expect(h.service.handleHistoricalReconciliation()).rejects.toThrow(
      /accesstrade.*2026-09/,
    );
    expect(h.partnerHealth.recordRun).toHaveBeenCalledWith('involve', {
      kind: 'ok',
      ingested: 3,
    });
    expect(h.partnerHealth.recordRun).toHaveBeenCalledWith('optimise', {
      kind: 'ok',
      ingested: 2,
    });
    expect(h.partnerHealth.recordRun).toHaveBeenCalledWith('accesstrade', {
      kind: 'failed',
      failedMonths: ['2026-09'],
    });
  });

  it('does not record a network whose switch is off', async () => {
    process.env.PARTNER_REREAD_OTHER_NETWORKS_ENABLED = '1';
    const h = build(undefined, [
      {
        network: 'optimise',
        ran: false,
        months: [],
        ingested: 0,
        failedRows: 0,
        failedMonths: [],
        deferredMonths: [],
      },
    ]);

    await h.service.handleHistoricalReconciliation();

    expect(h.partnerHealth.recordRun).not.toHaveBeenCalledWith(
      'optimise',
      expect.anything(),
    );
  });

  it('records the 12-hour Involve pull too', async () => {
    const ok = build();
    await ok.service.handleCron();
    expect(ok.partnerHealth.recordRun).toHaveBeenCalledWith('involve', {
      kind: 'ok',
      ingested: 5,
    });

    const down = build();
    down.jobService.syncConversion.mockRejectedValue(new Error('Involve 502'));
    await expect(down.service.handleCron()).rejects.toThrow('Involve 502');
    expect(down.partnerHealth.recordRun).toHaveBeenCalledWith('involve', {
      kind: 'failed',
      failedMonths: [],
    });
  });

  it('#3111 > records Impact as skipped, with one warn line naming what is missing, when its switch is on but a credential or the gate is not', async () => {
    process.env.PARTNER_REREAD_OTHER_NETWORKS_ENABLED = '1';
    process.env.ENABLE_IMPACT_CONVERSION_INGESTION = 'true';
    process.env.IMPACT_ACCOUNT_SID = 'IR123';
    const h = build(undefined, [
      {
        network: 'impact',
        ran: false,
        months: [],
        ingested: 0,
        failedRows: 0,
        failedMonths: [],
        deferredMonths: [],
      },
    ]);
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    await h.service.handleHistoricalReconciliation();

    expect(h.partnerHealth.recordRun).toHaveBeenCalledWith('impact', {
      kind: 'skipped',
      reason: 'switch_on_gate_or_credentials_missing',
    });
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0][0]);
    expect(line).toContain('partner_reread_skipped network=impact');
    expect(line).toContain('IMPACT_AUTH_TOKEN');
    expect(line).toContain('IMPACT_ACTIVE_CONTRACT_GATE');
    expect(line).not.toContain('IMPACT_ACCOUNT_SID=');
    expect(line).not.toContain('IR123');
    warn.mockRestore();
  });

  it('#3111 > leaves Impact unrecorded and quiet while its switch is off', async () => {
    process.env.PARTNER_REREAD_OTHER_NETWORKS_ENABLED = '1';
    process.env.IMPACT_ACCOUNT_SID = 'IR123';
    const h = build(undefined, [
      {
        network: 'impact',
        ran: false,
        months: [],
        ingested: 0,
        failedRows: 0,
        failedMonths: [],
        deferredMonths: [],
      },
    ]);
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    await h.service.handleHistoricalReconciliation();

    expect(h.partnerHealth.recordRun).not.toHaveBeenCalledWith(
      'impact',
      expect.anything(),
    );
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('#3111 > passes the closed reason of an Impact failed month to its health record', async () => {
    process.env.PARTNER_REREAD_OTHER_NETWORKS_ENABLED = '1';
    const h = build(undefined, [
      {
        network: 'impact',
        ran: true,
        months: [],
        ingested: 0,
        failedRows: 0,
        failedMonths: ['2026-07'],
        deferredMonths: [],
        failureReason: 'IMPACT_UPSTREAM_ERROR upstream_status=429',
      },
    ]);

    await expect(h.service.handleHistoricalReconciliation()).rejects.toThrow(
      /impact.*2026-07/,
    );
    expect(h.partnerHealth.recordRun).toHaveBeenCalledWith('impact', {
      kind: 'failed',
      failedMonths: ['2026-07'],
      reason: 'IMPACT_UPSTREAM_ERROR upstream_status=429',
    });
  });

  it('#3111 > records how many Impact Actions were dropped for a missing currency in its run health', async () => {
    process.env.PARTNER_REREAD_OTHER_NETWORKS_ENABLED = '1';
    const h = build(undefined, [
      {
        network: 'impact',
        ran: true,
        months: [],
        ingested: 1,
        failedRows: 0,
        failedMonths: [],
        deferredMonths: [],
        droppedNoCurrency: 2,
      },
    ]);

    await h.service.handleHistoricalReconciliation();

    expect(h.partnerHealth.recordRun).toHaveBeenCalledWith('impact', {
      kind: 'ok',
      ingested: 1,
      droppedNoCurrency: 2,
    });
  });
});
