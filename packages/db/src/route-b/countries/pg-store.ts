import { duplicateFromPg } from "../errors.ts";
import { newDocumentId, nowMillis } from "../pg-native.ts";
import type { SqlClient } from "../sql.ts";
import type {
  CountryRow,
  CountryStore,
  UpsertCountryInput,
} from "./types.ts";

function asDate(value: unknown): Date {
  if (value instanceof Date) return value;
  if (typeof value === "string" || typeof value === "number") {
    return new Date(value);
  }
  throw new Error("DATE_CELL");
}

function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item) => typeof item === "string");
  }
  return [];
}

function rowFrom(row: Record<string, unknown>): CountryRow {
  return {
    _id: String(row.id),
    iso2: String(row.iso2),
    name: String(row.name),
    timezone: String(row.timezone),
    locale_ids: asStringArray(row.locale_ids),
    payout_rails: asStringArray(row.payout_rails),
    fee_lane: String(row.fee_lane),
    updated_at: asDate(row.updated_at),
    updated_by: String(row.updated_by),
  };
}

export class PostgresCountryStore implements CountryStore {
  private readonly sql: SqlClient;
  constructor(sql: SqlClient) {
    this.sql = sql;
  }

  async list(): Promise<CountryRow[]> {
    const result = await this.sql.query<Record<string, unknown>>(
      `SELECT * FROM app_config.countries ORDER BY iso2`,
    );
    return result.rows.map(rowFrom);
  }

  async findByIso2(iso2: string): Promise<CountryRow | null> {
    const result = await this.sql.query<Record<string, unknown>>(
      `SELECT * FROM app_config.countries WHERE iso2 = $1`,
      [iso2],
    );
    const row = result.rows[0];
    return row === undefined ? null : rowFrom(row);
  }

  async create(input: UpsertCountryInput): Promise<CountryRow> {
    const now = nowMillis(input.updated_at);
    const locale = JSON.stringify(input.locale_ids);
    const rails = JSON.stringify(input.payout_rails);
    try {
      const result = await this.sql.query<Record<string, unknown>>(
        `INSERT INTO app_config.countries
           (id, iso2, name, timezone, locale_ids, locale_ids_ejson,
            locale_ids_state, payout_rails, payout_rails_ejson,
            payout_rails_state, fee_lane, updated_at, updated_by)
         VALUES ($1,$2,$3,$4,$5::jsonb,$5::json,'value',$6::jsonb,$6::json,
                 'value',$7,$8,$9)
         RETURNING *`,
        [
          newDocumentId(now.getTime()),
          input.iso2,
          input.name,
          input.timezone,
          locale,
          rails,
          input.fee_lane,
          now,
          input.updated_by,
        ],
      );
      return rowFrom(result.rows[0]!);
    } catch (error) {
      throw duplicateFromPg(error) ?? error;
    }
  }

  async seedInsertOnly(rows: readonly UpsertCountryInput[]): Promise<number> {
    let inserted = 0;
    for (const input of rows) {
      const existing = await this.findByIso2(input.iso2);
      if (existing !== null) continue;
      await this.create(input);
      inserted += 1;
    }
    return inserted;
  }
}
