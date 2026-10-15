import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { skipFencedBootWrite } from '../common/migration-write-fence.boot-writers';
import { LandingRailConfig } from './schemas/landing-rail-config.schema';

export const LANDING_RAIL_MARKET_INDEX_NAME = 'uniq_railid_market';
export const LANDING_RAIL_MARKET_INDEX_MIGRATE =
  'migrate:landing-rail-market-index';

const LEGACY_RAIL_ID_KEY = JSON.stringify({ railId: 1 });

/**
 * Widen `landingrailconfigs` identity from global `railId` to
 * `{ railId, market }` so VN can reuse slugs like `trending`.
 *
 * Observed-and-repaired at boot, matching the legacy `offer_id_1` drop:
 * the old unique index would reject the first VN `trending` on a save
 * the operator had no reason to expect would fail. The database name
 * comes from `MONGO_URI` (preview with no path is `test`) — never
 * hardcoded to `gogocash`.
 */
@Injectable()
export class LandingRailMarketIndexReporter implements OnApplicationBootstrap {
  private readonly logger = new Logger(LandingRailMarketIndexReporter.name);

  constructor(
    @InjectModel(LandingRailConfig.name)
    private readonly landingRailConfigModel: Model<LandingRailConfig>,
  ) {}

  onApplicationBootstrap(): void {
    void this.ensureMarketUniqueIndex();
  }

  async ensureMarketUniqueIndex(): Promise<void> {
    try {
      const collection = this.landingRailConfigModel.collection;
      const dbName = this.landingRailConfigModel.db.name;
      // Only the market backfill is a write the fence can refuse; the index
      // checks below are DDL, which the fence leaves to founder flag F2.
      if (
        !skipFencedBootWrite(
          'offer/landing-rail-market-index.reporter.ts#LandingRailMarketIndexReporter.onApplicationBootstrap',
        )
      ) {
        await collection.updateMany(
          {
            $or: [
              { market: { $exists: false } },
              { market: null },
              { market: '' },
            ],
          },
          { $set: { market: 'TH' } },
        );
      }

      const indexes = await collection.indexes();
      const legacy = indexes.find(
        (index) =>
          JSON.stringify(index.key) === LEGACY_RAIL_ID_KEY &&
          index.unique === true &&
          index.name !== LANDING_RAIL_MARKET_INDEX_NAME,
      );
      if (legacy?.name) {
        await collection.dropIndex(legacy.name);
        this.logger.log(
          `landing_rail_market_index_dropped_legacy name=${legacy.name} db=${dbName}`,
        );
      }

      await collection.createIndex(
        { railId: 1, market: 1 },
        { unique: true, name: LANDING_RAIL_MARKET_INDEX_NAME },
      );
      this.logger.log(`landing_rail_market_index_ready db=${dbName}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `landing_rail_market_index_check_skipped: ${message} — market overlay writes can fail with E11000 until \`npm run ${LANDING_RAIL_MARKET_INDEX_MIGRATE}\` runs.`,
      );
    }
  }
}
