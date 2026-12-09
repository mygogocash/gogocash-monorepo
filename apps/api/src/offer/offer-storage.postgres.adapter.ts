import {
  OfferStoragePort,
  type LandingRailStorageReady,
  type SpecificPageBannerStorageReady,
} from './offer-storage.port';

/**
 * `OfferStoragePort` on PostgreSQL (#6440): schema migrations (`0001`–`0064`)
 * create and own all indexes declaratively, so startup index ensure/drop steps
 * are safe no-ops without touching MongoDB.
 */
export class PostgresOfferStorageAdapter extends OfferStoragePort {
  async ensureLandingRailMarketIndex(): Promise<LandingRailStorageReady> {
    return { dbName: 'postgres', droppedLegacyName: null };
  }

  async ensureSpecificPageBannerMarketIndex(): Promise<SpecificPageBannerStorageReady> {
    return { dbName: 'postgres', droppedNames: [] };
  }

  async dropLegacyOfferIndex(): Promise<boolean> {
    return false;
  }
}
