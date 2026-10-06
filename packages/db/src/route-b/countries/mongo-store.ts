import { DuplicateKeyError } from "../errors.ts";
import { newDocumentId, nowMillis } from "../pg-native.ts";
import type {
  CountryRow,
  CountryStore,
  UpsertCountryInput,
} from "./types.ts";

function clone(row: CountryRow): CountryRow {
  return {
    ...row,
    locale_ids: [...row.locale_ids],
    payout_rails: [...row.payout_rails],
  };
}

export class MongoCountryStore implements CountryStore {
  private readonly rows = new Map<string, CountryRow>();

  async list(): Promise<CountryRow[]> {
    return [...this.rows.values()]
      .sort((a, b) => a.iso2.localeCompare(b.iso2))
      .map(clone);
  }

  async findByIso2(iso2: string): Promise<CountryRow | null> {
    const row = [...this.rows.values()].find((item) => item.iso2 === iso2);
    return row === undefined ? null : clone(row);
  }

  async create(input: UpsertCountryInput): Promise<CountryRow> {
    if ([...this.rows.values()].some((row) => row.iso2 === input.iso2)) {
      throw new DuplicateKeyError("uniq_country_iso2");
    }
    const row: CountryRow = {
      _id: newDocumentId(input.updated_at.getTime()),
      iso2: input.iso2,
      name: input.name,
      timezone: input.timezone,
      locale_ids: [...input.locale_ids],
      payout_rails: [...input.payout_rails],
      fee_lane: input.fee_lane,
      updated_at: nowMillis(input.updated_at),
      updated_by: input.updated_by,
    };
    this.rows.set(row._id, row);
    return clone(row);
  }

  async seedInsertOnly(rows: readonly UpsertCountryInput[]): Promise<number> {
    let inserted = 0;
    for (const input of rows) {
      if ([...this.rows.values()].some((row) => row.iso2 === input.iso2)) {
        continue;
      }
      await this.create(input);
      inserted += 1;
    }
    return inserted;
  }
}
