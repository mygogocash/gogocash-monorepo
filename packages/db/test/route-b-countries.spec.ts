import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  applyD1Draft,
  applySpikeUniques,
} from "../src/route-b/apply-draft.ts";
import { isDuplicateKey } from "../src/route-b/errors.ts";
import { createRouteBStores } from "../src/route-b/index.ts";
import type { CountryStore } from "../src/route-b/countries/types.ts";
import type { SqlClient, SqlParam } from "../src/route-b/sql.ts";

const TH = {
  iso2: "TH",
  name: "Thailand",
  timezone: "Asia/Bangkok",
  locale_ids: ["en", "th"],
  payout_rails: ["promptpay"],
  fee_lane: "THB",
  updated_at: new Date("2026-01-02T00:00:00.000Z"),
  updated_by: "admin-1",
};

function pgliteSql(db: PGlite): SqlClient {
  const bind = (
    target: PGlite | { query: PGlite["query"] },
  ): SqlClient => ({
    query: async <Row extends Record<string, unknown>>(
      text: string,
      params?: readonly SqlParam[],
    ) => {
      const result = await target.query<Row>(
        text,
        params === undefined ? [] : [...params],
      );
      return { rows: result.rows };
    },
    transaction: (fn) =>
      "transaction" in target
        ? (target as PGlite).transaction((tx) => fn(bind(tx)))
        : fn(bind(target)),
  });
  return bind(db);
}

function runCountrySuite(store: CountryStore, backend: string) {
  it(`${backend}: create, list, unique iso2, seed insert-only`, async () => {
    const created = await store.create({
      ...TH,
      iso2: backend === "mongo" ? "TH" : "VN",
      name: backend === "mongo" ? "Thailand" : "Vietnam",
    });
    expect(created.updated_at).toBeInstanceOf(Date);
    expect(created.locale_ids.length).toBeGreaterThan(0);
    await expect(
      store.create({
        ...TH,
        iso2: created.iso2,
      }),
    ).rejects.toSatisfy((error: unknown) => isDuplicateKey(error));
    const listed = await store.list();
    expect(listed.some((row) => row.iso2 === created.iso2)).toBe(true);
    const seeded = await store.seedInsertOnly([
      { ...TH, iso2: created.iso2 },
      {
        ...TH,
        iso2: backend === "mongo" ? "LA" : "KH",
        name: "other",
      },
    ]);
    expect(seeded).toBe(1);
  });
}

describe("countries store: mongo", () => {
  runCountrySuite(createRouteBStores("mongo").countries, "mongo");
});

describe("countries store: postgres", () => {
  const db = new PGlite({ extensions: { pg_trgm } });
  let store: CountryStore;

  beforeAll(async () => {
    await applyD1Draft(db);
    await applySpikeUniques(db);
    store = createRouteBStores("postgres", pgliteSql(db)).countries;
  }, 120_000);

  afterAll(async () => {
    await db.close();
  });

  runCountrySuite(
    {
      list: () => store.list(),
      findByIso2: (iso2) => store.findByIso2(iso2),
      create: (input) => store.create(input),
      seedInsertOnly: (rows) => store.seedInsertOnly(rows),
    },
    "postgres",
  );

  it("postgres: timestamps:false — countries have no createdAt column", async () => {
    const { rows } = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n
       FROM information_schema.columns
       WHERE table_schema = 'app_config' AND table_name = 'countries'
         AND column_name = 'createdAt'`,
    );
    expect(rows[0]?.n).toBe(0);
  });
});
