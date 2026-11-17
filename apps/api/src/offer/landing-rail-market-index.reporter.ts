import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';

import { OfferStoragePort } from './offer-storage.port';

export const LANDING_RAIL_MARKET_INDEX_NAME = 'uniq_railid_market';
export const LANDING_RAIL_MARKET_INDEX_MIGRATE =
  'migrate:landing-rail-market-index';

/**
 * Widen `landingrailconfigs` identity from global `railId` to
 * `{ railId, market }` so VN can reuse slugs like `trending`.
 *
 * Observed-and-repaired at boot, matching the legacy `offer_id_1` drop:
 * the old unique index would reject the first VN `trending` on a save
 * the operator had no reason to expect would fail. The database name
 * comes from `MONGO_URI` (preview with no path is `test`) — never
 * hardcoded to `gogocash`.
 *
 * The backfill, the drop and the `createIndex` run in `OfferStoragePort`.
 * This class only logs what the port returns, with the same lines as before.
 */
@Injectable()
export class LandingRailMarketIndexReporter implements OnApplicationBootstrap {
  private readonly logger = new Logger(LandingRailMarketIndexReporter.name);

  constructor(
    @Inject(OfferStoragePort)
    private readonly storage: OfferStoragePort,
  ) {}

  onApplicationBootstrap(): void {
    void this.ensureMarketUniqueIndex();
  }

  async ensureMarketUniqueIndex(): Promise<void> {
    try {
      const ready = await this.storage.ensureLandingRailMarketIndex();
      if (ready.droppedLegacyName) {
        this.logger.log(
          `landing_rail_market_index_dropped_legacy name=${ready.droppedLegacyName} db=${ready.dbName}`,
        );
      }
      this.logger.log(`landing_rail_market_index_ready db=${ready.dbName}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `landing_rail_market_index_check_skipped: ${message} — market overlay writes can fail with E11000 until \`npm run ${LANDING_RAIL_MARKET_INDEX_MIGRATE}\` runs.`,
      );
    }
  }
}
