import type { CountryRecord } from '@gogocash/contracts';

/**
 * The country registry's port of the data-access layer (Neon move, S1.5,
 * #6395 Part 3). `CountriesService` reads and writes the registry only
 * through it; `MongoCountriesAdapter` is the MongoDB side, and every adapter
 * runs the shared contract in `countries.port.contract.ts`.
 *
 * Rows come back as stored, unchecked: the service checks each field (a
 * locale it does not know is dropped, an unknown fee lane reads as USD).
 */
export type StoredCountryRow = CountryRecord & {
  updated_at?: Date;
  updated_by?: string;
};

/** A whole row to write: the country, when it was written and by whom. */
export type CountryRow = CountryRecord & {
  updated_at: Date;
  updated_by: string;
};

export abstract class CountriesPort {
  /** Every stored row, sorted by `iso2` from A to Z. */
  abstract listByIso2(): Promise<StoredCountryRow[]>;

  /** The stored row with this exact `iso2`, or null. */
  abstract findByIso2(iso2: string): Promise<StoredCountryRow | null>;

  /**
   * Adds one row. A row with the same `iso2` already stored (the registry
   * holds one row per code) is `'duplicate'` and changes nothing; any other
   * failure throws.
   */
  abstract insert(row: CountryRow): Promise<'inserted' | 'duplicate'>;

  /**
   * The boot seed: adds every row whose `iso2` is not stored yet, in one
   * round trip. A stored row keeps every field, so the next boot never
   * undoes an operator's rename. A failure throws.
   */
  abstract insertMissing(rows: readonly CountryRow[]): Promise<void>;

  /**
   * Adds a country code to the admin region with this `slug`, unless the
   * region already lists it; the code goes after the codes already there. A
   * region the store does not hold is not an error and nothing is created:
   * the call changes nothing. Only the named region changes. A failure throws.
   */
  abstract addCountryToRegion(slug: string, iso2: string): Promise<void>;
}
