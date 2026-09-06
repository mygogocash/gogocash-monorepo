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
          new BadGatewayException({
            code: 'ACCESSTRADE_UPSTREAM_ERROR',
            upstreamStatusCode: 502,
          }),
        ),
      ).toBe('ACCESSTRADE_UPSTREAM_ERROR');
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

});
