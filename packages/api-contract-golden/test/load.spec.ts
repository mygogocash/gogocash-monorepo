import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { describe, expect, it } from "vitest";

import { applyD1Draft } from "../../db/src/route-b/apply-draft.ts";
import { loadScenario } from "../src/index.ts";

describe("loadScenario", () => {
  it("writes a scenario's documents through the bridge's binder into the domain schema domains.json names", async () => {
    const db = new PGlite({ extensions: { pg_trgm } });
    try {
      await applyD1Draft(db);
      const query = async (text: string, params?: readonly unknown[]) => {
        const result = await db.query<Record<string, unknown>>(text, params === undefined ? [] : [...params]);
        return { rows: result.rows, rowCount: Math.max(result.affectedRows ?? 0, result.rows.length) };
      };
      await loadScenario({ query: query as never }, {
        name: "two countries",
        now: "2026-09-21T13:33:20.000Z",
        collections: {
          countries: [
            { _id: { $oid: "66f0000000000000000000a1" }, iso2: "TH", locale_ids: ["en", { $numberInt: "7" }] },
            { _id: { $oid: "66f0000000000000000000a2" }, iso2: "SG", name: null },
          ],
          market_home_layout: [],
        },
        exchanges: [],
      });
      const { rows } = await db.query<{ id: string; iso2: string; _null_present: string[]; locale_ids_ejson: unknown }>(
        `SELECT id, iso2, _null_present, "locale_ids_ejson" FROM app_config.countries ORDER BY id`,
      );
      expect(rows.map((row) => [row.id, row.iso2, row._null_present])).toEqual([
        ["66f0000000000000000000a1", "TH", []],
        ["66f0000000000000000000a2", "SG", ["name"]],
      ]);
      expect(rows[0]!.locale_ids_ejson).toEqual(["en", { $numberInt: "7" }]);
    } finally {
      await db.close();
    }
  });
});
