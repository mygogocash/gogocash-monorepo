export interface CountryRow {
  _id: string;
  iso2: string;
  name: string;
  timezone: string;
  locale_ids: string[];
  payout_rails: string[];
  fee_lane: string;
  updated_at: Date;
  updated_by: string;
}

export interface UpsertCountryInput {
  iso2: string;
  name: string;
  timezone: string;
  locale_ids: string[];
  payout_rails: string[];
  fee_lane: string;
  updated_at: Date;
  updated_by: string;
}

export interface CountryStore {
  list(): Promise<CountryRow[]>;
  findByIso2(iso2: string): Promise<CountryRow | null>;
  create(input: UpsertCountryInput): Promise<CountryRow>;
  seedInsertOnly(rows: readonly UpsertCountryInput[]): Promise<number>;
}
