import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';

import { OfferStoragePort } from './offer-storage.port';

export const SPECIFIC_PAGE_BANNER_MARKET_INDEX_NAME =
  'uniq_specific_page_banner_target_market';
export const SPECIFIC_PAGE_BANNER_MARKET_INDEX_MIGRATE =
  'migrate:specific-page-banner-market-index';

/**
 * Widen `specific_page_banners` identity from unique `target` to sparse
 * `{ target, market }` so VN all-brands can exist beside TH all-brands.
 *
 * Do not stamp `market: 'TH'` onto untagged rows — same two-step TH read as
 * home banners. Drop the cloned home-banner unique on `market` alone or two
 * VN page targets would collide.
 *
 * The drop and the `createIndex` run in `OfferStoragePort`. This class only
 * logs what the port returns, with the same lines as before.
 */
@Injectable()
export class SpecificPageBannerMarketIndexReporter implements OnApplicationBootstrap {
  private readonly logger = new Logger(
    SpecificPageBannerMarketIndexReporter.name,
  );

  constructor(
    @Inject(OfferStoragePort)
    private readonly storage: OfferStoragePort,
  ) {}

  onApplicationBootstrap(): void {
    void this.ensureMarketUniqueIndex();
  }

  async ensureMarketUniqueIndex(): Promise<void> {
    try {
      const ready = await this.storage.ensureSpecificPageBannerMarketIndex();
      for (const name of ready.droppedNames) {
        this.logger.log(
          `specific_page_banner_market_index_dropped_legacy name=${name} db=${ready.dbName}`,
        );
      }
      this.logger.log(
        `specific_page_banner_market_index_ready db=${ready.dbName}`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `specific_page_banner_market_index_check_skipped: ${message} — market overlay writes can fail with E11000 until \`${SPECIFIC_PAGE_BANNER_MARKET_INDEX_MIGRATE}\` runs.`,
      );
    }
  }
}
