import { Logger } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';

import {
  LANDING_RAIL_MARKET_INDEX_MIGRATE,
  LANDING_RAIL_MARKET_INDEX_NAME,
  LandingRailMarketIndexReporter,
} from './landing-rail-market-index.reporter';
import { LandingRailConfig } from './schemas/landing-rail-config.schema';

describe('LandingRailMarketIndexReporter', () => {
  let reporter: LandingRailMarketIndexReporter;
  let collection: {
    updateMany: jest.Mock;
    indexes: jest.Mock;
    dropIndex: jest.Mock;
    createIndex: jest.Mock;
  };

  beforeEach(async () => {
    collection = {
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
      indexes: jest.fn().mockResolvedValue([{ name: '_id_', key: { _id: 1 } }]),
      dropIndex: jest.fn().mockResolvedValue('ok'),
      createIndex: jest.fn().mockResolvedValue(LANDING_RAIL_MARKET_INDEX_NAME),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        LandingRailMarketIndexReporter,
        {
          provide: getModelToken(LandingRailConfig.name),
          useValue: { collection, db: { name: 'test' } },
        },
      ],
    }).compile();

    reporter = moduleRef.get(LandingRailMarketIndexReporter);
  });

  it('ensureMarketUniqueIndex > given the legacy unique railId index > then drops it and creates the compound unique', async () => {
    const log = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    collection.indexes.mockResolvedValue([
      { name: '_id_', key: { _id: 1 } },
      { name: 'railId_1', key: { railId: 1 }, unique: true },
    ]);

    await reporter.ensureMarketUniqueIndex();

    expect(collection.updateMany).toHaveBeenCalledWith(
      {
        $or: [{ market: { $exists: false } }, { market: null }, { market: '' }],
      },
      { $set: { market: 'TH' } },
    );
    expect(collection.dropIndex).toHaveBeenCalledWith('railId_1');
    expect(collection.createIndex).toHaveBeenCalledWith(
      { railId: 1, market: 1 },
      { unique: true, name: LANDING_RAIL_MARKET_INDEX_NAME },
    );
    expect(log).toHaveBeenCalledWith(expect.stringContaining('db=test'));
    log.mockRestore();
  });

  it('ensureMarketUniqueIndex > given a failure > then warns and names the migrate command', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    collection.indexes.mockRejectedValue(new Error('not connected'));

    await reporter.ensureMarketUniqueIndex();

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(LANDING_RAIL_MARKET_INDEX_MIGRATE),
    );
    warn.mockRestore();
  });

  describe('write fence boot gate (migration P1)', () => {
    const FENCE_KEYS = ['LEGACY_WRITE_FENCE', 'LEGACY_WRITE_FENCE_MODE'];
    let savedFence: Array<[string, string | undefined]> = [];

    beforeEach(() => {
      savedFence = FENCE_KEYS.map((key) => [key, process.env[key]]);
      for (const key of FENCE_KEYS) delete process.env[key];
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    });

    afterEach(() => {
      for (const [key, value] of savedFence) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      jest.restoreAllMocks();
    });

    it('ensureMarketUniqueIndex > given enforce on landingrailconfigs > then no updateMany, and the index work runs as today', async () => {
      process.env.LEGACY_WRITE_FENCE = 'landingrailconfigs';
      process.env.LEGACY_WRITE_FENCE_MODE = 'enforce';
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      collection.indexes.mockResolvedValue([
        { name: '_id_', key: { _id: 1 } },
        { name: 'railId_1', key: { railId: 1 }, unique: true },
      ]);

      await reporter.ensureMarketUniqueIndex();

      expect(collection.updateMany).not.toHaveBeenCalled();
      expect(collection.dropIndex).toHaveBeenCalledWith('railId_1');
      expect(collection.createIndex).toHaveBeenCalledWith(
        { railId: 1, market: 1 },
        { unique: true, name: LANDING_RAIL_MARKET_INDEX_NAME },
      );
      expect(warn.mock.calls.map(([message]) => String(message))).toContain(
        'write-fence boot-writer skipped writer=offer/landing-rail-market-index.reporter.ts#LandingRailMarketIndexReporter.onApplicationBootstrap collection=landingrailconfigs reason=enforce',
      );
    });

    it('ensureMarketUniqueIndex > given both variables unset > then the market backfill runs as before', async () => {
      await reporter.ensureMarketUniqueIndex();

      expect(collection.updateMany).toHaveBeenCalledTimes(1);
    });
  });
});
