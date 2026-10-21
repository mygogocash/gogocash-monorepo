import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { AffiliateProviderRegistry } from './affiliate-provider.registry';
import type { AffiliateNetworkProvider } from './affiliate-provider.interface';
import {
  CATALOGUE_DAILY_RUN_BUDGET_MS,
  CatalogueDailyRunCron,
  isCatalogueDailyRunEnabled,
} from './catalogue-daily-run.cron';

function provider(
  source: AffiliateNetworkProvider['source'],
  syncOffers = jest.fn().mockResolvedValue({ upserted: 4 }),
): AffiliateNetworkProvider {
  return {
    source,
    isEnabled: () => true,
    syncOffers,
    mintTrackingLink: jest.fn(),
    isTrustedTrackingLink: jest.fn(),
    refreshOffer: jest.fn(),
  };
}

function cron(providers: AffiliateNetworkProvider[]) {
  const alerts = {
    sweepAndAlert: jest.fn().mockResolvedValue({ alerted: 0, status: 'ok' }),
  };
  return {
    cron: new CatalogueDailyRunCron(
      new AffiliateProviderRegistry(providers),
      alerts as never,
    ),
    alerts,
  };
}

describe('#3112 S3 CatalogueDailyRunCron', () => {
  const OLD = { ...process.env };
  afterEach(() => {
    process.env = { ...OLD };
    jest.restoreAllMocks();
  });

  // Default off: turning the daily run on is a deliberate owner step.
  it.each([undefined, '', '0', 'false', 'true', ' 1 ', 'yes'])(
    'does nothing on the cron owner while its own switch is %p',
    async (value) => {
      process.env.CRON_ENABLED = 'true';
      if (value === undefined) delete process.env.CATALOGUE_DAILY_RUN_ENABLED;
      else process.env.CATALOGUE_DAILY_RUN_ENABLED = value;
      const involve = provider('involve');

      await expect(cron([involve]).cron.run()).resolves.toBeUndefined();

      expect(involve.syncOffers).not.toHaveBeenCalled();
    },
  );

  it('reads its switch from the value it is given', () => {
    expect(isCatalogueDailyRunEnabled(undefined)).toBe(false);
    expect(isCatalogueDailyRunEnabled('1')).toBe(true);
  });

  it('does nothing on a stack whose cron gate is off, even with its own switch on', async () => {
    process.env.CRON_ENABLED = 'false';
    process.env.CATALOGUE_DAILY_RUN_ENABLED = '1';
    const involve = provider('involve');

    await cron([involve]).cron.run();

    expect(involve.syncOffers).not.toHaveBeenCalled();
  });

  it('syncs every network keeping stored payout caps, then sends one awaiting-review alert', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.CATALOGUE_DAILY_RUN_ENABLED = '1';
    const involve = provider('involve');
    const optimise = provider('optimise');
    const { cron: job, alerts } = cron([involve, optimise]);

    const report = await job.runOnce();
    await job.run();
    expect(involve.syncOffers).toHaveBeenCalledTimes(2);

    expect(involve.syncOffers).toHaveBeenCalledWith({ keepPayoutCap: true });
    expect(optimise.syncOffers).toHaveBeenCalledWith({ keepPayoutCap: true });
    // One awaiting-review alert per run (two runs here).
    expect(alerts.sweepAndAlert).toHaveBeenCalledTimes(2);
    expect(report?.providers).toEqual([
      { source: 'involve', status: 'upserted', upserted: 4 },
      { source: 'optimise', status: 'upserted', upserted: 4 },
    ]);
  });

  it('skips the networks it cannot start within its time budget', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.CATALOGUE_DAILY_RUN_ENABLED = '1';
    let clock = 0;
    jest.spyOn(Date, 'now').mockImplementation(() => clock);
    const involve = provider(
      'involve',
      jest.fn(async () => {
        clock = CATALOGUE_DAILY_RUN_BUDGET_MS + 1;
        return { upserted: 1 };
      }),
    );
    const optimise = provider('optimise');

    const report = await cron([involve, optimise]).cron.runOnce();

    expect(optimise.syncOffers).not.toHaveBeenCalled();
    expect(report?.providers[1]).toEqual({
      source: 'optimise',
      status: 'skipped',
      reason: 'time_budget',
    });
  });

  it('keeps the scheduler alive when the run throws', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.CATALOGUE_DAILY_RUN_ENABLED = '1';
    const registry = {
      registeredProviders: () => {
        throw new Error('registry broken');
      },
    };
    const job = new CatalogueDailyRunCron(registry as never, {} as never);

    await expect(job.run()).resolves.toBeUndefined();
    await expect(job.runOnce()).resolves.toBeNull();
  });

  /** Asserted from source and metadata: a bare cron on UTC runs at noon Bangkok. */
  it('runs at 05:00 pinned to Bangkok and is attached to the scheduler', () => {
    const source = readFileSync(
      join(__dirname, 'catalogue-daily-run.cron.ts'),
      'utf8',
    );
    expect(source).toContain(
      "@Cron('0 0 5 * * *', { timeZone: 'Asia/Bangkok' })",
    );
    expect(
      Reflect.getMetadata(
        'SCHEDULE_CRON_OPTIONS',
        CatalogueDailyRunCron.prototype.run,
      ),
    ).toMatchObject({ cronTime: '0 0 5 * * *', timeZone: 'Asia/Bangkok' });
  });
});
