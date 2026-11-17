import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';

import { OfferStoragePort } from './offer-storage.port';
import {
  SPECIFIC_PAGE_BANNER_MARKET_INDEX_MIGRATE,
  SpecificPageBannerMarketIndexReporter,
} from './specific-page-banner-market-index.reporter';

describe('SpecificPageBannerMarketIndexReporter', () => {
  let reporter: SpecificPageBannerMarketIndexReporter;
  let storage: { ensureSpecificPageBannerMarketIndex: jest.Mock };

  beforeEach(async () => {
    storage = { ensureSpecificPageBannerMarketIndex: jest.fn() };
    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        SpecificPageBannerMarketIndexReporter,
        { provide: OfferStoragePort, useValue: storage },
      ],
    }).compile();

    reporter = moduleRef.get(SpecificPageBannerMarketIndexReporter);
  });

  it('ensureMarketUniqueIndex > given legacy indexes dropped > then logs each name and the ready line', async () => {
    const log = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    storage.ensureSpecificPageBannerMarketIndex.mockResolvedValue({
      dbName: 'test',
      droppedNames: ['target_1', 'uniq_banner_home_market'],
    });

    await reporter.ensureMarketUniqueIndex();

    expect(storage.ensureSpecificPageBannerMarketIndex).toHaveBeenCalledTimes(
      1,
    );
    expect(log).toHaveBeenNthCalledWith(
      1,
      'specific_page_banner_market_index_dropped_legacy name=target_1 db=test',
    );
    expect(log).toHaveBeenNthCalledWith(
      2,
      'specific_page_banner_market_index_dropped_legacy name=uniq_banner_home_market db=test',
    );
    expect(log).toHaveBeenNthCalledWith(
      3,
      'specific_page_banner_market_index_ready db=test',
    );
    log.mockRestore();
  });

  it('ensureMarketUniqueIndex > given nothing dropped > then logs only the ready line', async () => {
    const log = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    storage.ensureSpecificPageBannerMarketIndex.mockResolvedValue({
      dbName: 'test',
      droppedNames: [],
    });

    await reporter.ensureMarketUniqueIndex();

    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      'specific_page_banner_market_index_ready db=test',
    );
    log.mockRestore();
  });

  it('ensureMarketUniqueIndex > given a failure > then warns and names the migrate command', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    storage.ensureSpecificPageBannerMarketIndex.mockRejectedValue(
      new Error('not connected'),
    );

    await reporter.ensureMarketUniqueIndex();

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(SPECIFIC_PAGE_BANNER_MARKET_INDEX_MIGRATE),
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'specific_page_banner_market_index_check_skipped: not connected',
      ),
    );
    warn.mockRestore();
  });

  it('onApplicationBootstrap starts the check and does not wait for it', () => {
    storage.ensureSpecificPageBannerMarketIndex.mockResolvedValue({
      dbName: 'test',
      droppedNames: [],
    });

    expect(reporter.onApplicationBootstrap()).toBeUndefined();
    expect(storage.ensureSpecificPageBannerMarketIndex).toHaveBeenCalledTimes(
      1,
    );
  });
});
