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
