import {
  BadGatewayException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';

import { AffiliateProviderRegistry } from './affiliate-provider.registry';
import {
  affiliateSyncFailureLabel,
  syncEnabledAffiliateProviders,
} from './affiliate-sync.util';
import { AffiliateNetworkProvider } from './affiliate-provider.interface';

function fakeProvider(
  source: AffiliateNetworkProvider['source'],
  enabled: boolean,
  syncOffers: AffiliateNetworkProvider['syncOffers'] = jest
    .fn()
    .mockResolvedValue({ upserted: 1 }),
): AffiliateNetworkProvider {
  return {
    source,
    isEnabled: () => enabled,
    syncOffers,
    mintTrackingLink: jest.fn(),
    isTrustedTrackingLink: jest.fn(),
    refreshOffer: jest.fn(),
  };
}

describe('affiliate-sync.util', () => {
  let logSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    logSpy = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('affiliateSyncFailureLabel', () => {
    it('prefers a structured upstream code over the Nest wrapper text', () => {
      expect(
        affiliateSyncFailureLabel(
          new BadGatewayException({ code: 'ACCESSTRADE_UPSTREAM_ERROR' }),
        ),
      ).toBe('ACCESSTRADE_UPSTREAM_ERROR');
    });

    it('appends the upstream status so a wrapped 502 is not mistaken for an outage', () => {
      expect(
        affiliateSyncFailureLabel(
          new BadGatewayException({
            code: 'ACCESSTRADE_UPSTREAM_ERROR',
            upstreamStatusCode: 502,
          }),
        ),
      ).toBe('ACCESSTRADE_UPSTREAM_ERROR (upstream 502)');
    });

    it("appends the partner's error code when the adapter captured one", () => {
      expect(
        affiliateSyncFailureLabel(
          new BadGatewayException({
            code: 'OPTIMISE_UPSTREAM_ERROR',
            upstreamStatusCode: 403,
            upstreamError: 'ACCESS_DENIED',
          }),
        ),
      ).toBe('OPTIMISE_UPSTREAM_ERROR (upstream 403 ACCESS_DENIED)');
    });

    it('names a no-response failure instead of printing status 0', () => {
      expect(
        affiliateSyncFailureLabel(
          new BadGatewayException({
            code: 'OPTIMISE_UPSTREAM_ERROR',
            upstreamStatusCode: 0,
            upstreamError: 'ECONNABORTED',
          }),
        ),
      ).toBe('OPTIMISE_UPSTREAM_ERROR (upstream no response ECONNABORTED)');
    });

    it('ignores upstream detail that is not a plain status or code token', () => {
      expect(
        affiliateSyncFailureLabel(
          new BadGatewayException({
            code: 'OPTIMISE_UPSTREAM_ERROR',
            upstreamStatusCode: 'abc',
            upstreamError: 'apikey=secret value',
          }),
        ),
      ).toBe('OPTIMISE_UPSTREAM_ERROR');
    });

    it('keeps a plain ServiceUnavailable message', () => {
      expect(
        affiliateSyncFailureLabel(
          new ServiceUnavailableException(
            'OPTIMISE_CONTACT_ID is not configured.',
          ),
        ),
      ).toBe('OPTIMISE_CONTACT_ID is not configured.');
    });
  });

  it('logs skipped (disabled) registered providers instead of staying silent', async () => {
    const involve = fakeProvider(
      'involve',
      true,
      jest.fn().mockResolvedValue({ upserted: 4 }),
    );
    const accesstrade = fakeProvider('accesstrade', false);
    const registry = new AffiliateProviderRegistry([involve, accesstrade]);
    const logger = new Logger('TasksService');

    const report = await syncEnabledAffiliateProviders(registry, logger);

    expect(involve.syncOffers).toHaveBeenCalledTimes(1);
    expect(accesstrade.syncOffers).not.toHaveBeenCalled();
    expect(report.providers).toEqual([
      { source: 'involve', status: 'upserted', upserted: 4 },
      { source: 'accesstrade', status: 'skipped', reason: 'disabled' },
    ]);
    expect(logSpy).toHaveBeenCalledWith(
      'affiliate sync: accesstrade skipped (disabled)',
    );
  });

  it('isolates a thrown provider and still syncs the rest', async () => {
    const failing = fakeProvider(
      'optimise',
      true,
      jest
        .fn()
        .mockRejectedValue(
          new BadGatewayException({ code: 'OPTIMISE_UPSTREAM_ERROR' }),
        ),
    );
    const healthy = fakeProvider(
      'involve',
      true,
      jest.fn().mockResolvedValue({ upserted: 2 }),
    );
    const registry = new AffiliateProviderRegistry([failing, healthy]);
    const logger = new Logger('TasksService');

    const report = await syncEnabledAffiliateProviders(registry, logger);

    expect(healthy.syncOffers).toHaveBeenCalledTimes(1);
    expect(report.providers).toEqual([
      {
        source: 'optimise',
        status: 'failed',
        error: 'OPTIMISE_UPSTREAM_ERROR',
      },
      { source: 'involve', status: 'upserted', upserted: 2 },
    ]);
    expect(errorSpy).toHaveBeenCalled();
  });

  it('puts the upstream status and partner code on the failure log line', async () => {
    const failing = fakeProvider(
      'optimise',
      true,
      jest.fn().mockRejectedValue(
        new BadGatewayException({
          code: 'OPTIMISE_UPSTREAM_ERROR',
          upstreamStatusCode: 403,
          upstreamError: 'ACCESS_DENIED',
        }),
      ),
    );
    const registry = new AffiliateProviderRegistry([failing]);
    const logger = new Logger('TasksService');

    const report = await syncEnabledAffiliateProviders(registry, logger);

    expect(errorSpy).toHaveBeenCalledWith(
      'affiliate sync: optimise failed: OPTIMISE_UPSTREAM_ERROR (upstream 403 ACCESS_DENIED)',
      expect.any(String),
    );
    expect(report.providers).toEqual([
      {
        source: 'optimise',
        status: 'failed',
        error: 'OPTIMISE_UPSTREAM_ERROR (upstream 403 ACCESS_DENIED)',
      },
    ]);
  });

  it('keeps other networks syncing when impact is registered but disabled', async () => {
    const involve = fakeProvider(
      'involve',
      true,
      jest.fn().mockResolvedValue({ upserted: 2 }),
    );
    const impact = fakeProvider('impact', false);
    const registry = new AffiliateProviderRegistry([involve, impact]);
    const logger = new Logger('TasksService');

    const report = await syncEnabledAffiliateProviders(registry, logger);

    expect(involve.syncOffers).toHaveBeenCalledTimes(1);
    expect(impact.syncOffers).not.toHaveBeenCalled();
    expect(report.providers).toEqual([
      { source: 'involve', status: 'upserted', upserted: 2 },
      { source: 'impact', status: 'skipped', reason: 'disabled' },
    ]);
  });

  describe('#3112 S3 run options', () => {
    it('passes the run options to every network and calls the monthly sync without any', async () => {
      const involve = fakeProvider('involve', true);
      const optimise = fakeProvider('optimise', true);
      const registry = new AffiliateProviderRegistry([involve, optimise]);
      const logger = new Logger('CatalogueDailyRunCron');

      await syncEnabledAffiliateProviders(registry, logger, undefined, {
        keepPayoutCap: true,
        deadlineAt: Date.now() + 60_000,
      });
      expect(involve.syncOffers).toHaveBeenCalledWith({ keepPayoutCap: true });
      expect(optimise.syncOffers).toHaveBeenCalledWith({ keepPayoutCap: true });

      await syncEnabledAffiliateProviders(registry, logger);
      expect((involve.syncOffers as jest.Mock).mock.calls[1]).toEqual([]);
    });

    it('skips a network not started within the time budget', async () => {
      let clock = 1_000;
      jest.spyOn(Date, 'now').mockImplementation(() => clock);
      const slow = fakeProvider(
        'involve',
        true,
        jest.fn(async () => {
          clock = 5_000;
          return { upserted: 3 };
        }),
      );
      const late = fakeProvider('optimise', true);
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const registry = new AffiliateProviderRegistry([slow, late]);

      const report = await syncEnabledAffiliateProviders(
        registry,
        new Logger('CatalogueDailyRunCron'),
        undefined,
        { keepPayoutCap: true, deadlineAt: 2_000 },
      );

      expect(late.syncOffers).not.toHaveBeenCalled();
      expect(report.providers).toEqual([
        { source: 'involve', status: 'upserted', upserted: 3 },
        { source: 'optimise', status: 'skipped', reason: 'time_budget' },
      ]);
    });
  });
});
