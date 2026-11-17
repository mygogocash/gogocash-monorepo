import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';

import {
  LANDING_RAIL_MARKET_INDEX_MIGRATE,
  LandingRailMarketIndexReporter,
} from './landing-rail-market-index.reporter';
import { OfferStoragePort } from './offer-storage.port';

describe('LandingRailMarketIndexReporter', () => {
  let reporter: LandingRailMarketIndexReporter;
  let storage: { ensureLandingRailMarketIndex: jest.Mock };

  beforeEach(async () => {
    storage = { ensureLandingRailMarketIndex: jest.fn() };
    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        LandingRailMarketIndexReporter,
        { provide: OfferStoragePort, useValue: storage },
      ],
    }).compile();

    reporter = moduleRef.get(LandingRailMarketIndexReporter);
  });

  it('ensureMarketUniqueIndex > given a dropped legacy index > then logs that name and the ready line', async () => {
    const log = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    storage.ensureLandingRailMarketIndex.mockResolvedValue({
      dbName: 'test',
      droppedLegacyName: 'railId_1',
    });

    await reporter.ensureMarketUniqueIndex();

    expect(storage.ensureLandingRailMarketIndex).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenNthCalledWith(
      1,
      'landing_rail_market_index_dropped_legacy name=railId_1 db=test',
    );
    expect(log).toHaveBeenNthCalledWith(
      2,
      'landing_rail_market_index_ready db=test',
    );
    log.mockRestore();
  });

  it('ensureMarketUniqueIndex > given nothing dropped > then logs only the ready line', async () => {
    const log = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    storage.ensureLandingRailMarketIndex.mockResolvedValue({
      dbName: 'test',
      droppedLegacyName: null,
    });

    await reporter.ensureMarketUniqueIndex();

    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith('landing_rail_market_index_ready db=test');
    log.mockRestore();
  });

  it('ensureMarketUniqueIndex > given a failure > then warns and names the migrate command', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    storage.ensureLandingRailMarketIndex.mockRejectedValue(
      new Error('not connected'),
    );

    await reporter.ensureMarketUniqueIndex();

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(LANDING_RAIL_MARKET_INDEX_MIGRATE),
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'landing_rail_market_index_check_skipped: not connected',
      ),
    );
    warn.mockRestore();
  });

  it('onApplicationBootstrap starts the check and does not wait for it', () => {
    storage.ensureLandingRailMarketIndex.mockResolvedValue({
      dbName: 'test',
      droppedLegacyName: null,
    });

    expect(reporter.onApplicationBootstrap()).toBeUndefined();
    expect(storage.ensureLandingRailMarketIndex).toHaveBeenCalledTimes(1);
  });
});
