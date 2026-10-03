// The PG-native law (plan sections 4 and 5): a row written by Postgres code
// keeps µs timestamps, so it is truncated to the millisecond first; then
// toMongo followed by toPg gives the truncated rows back exactly.

import { describe, expect, it } from "vitest";

import { modelFor, type TransformModel } from "../../src/transform/model.ts";
import type { PgCell, PgRows } from "../../src/transform/rows.ts";
import { truncateToMillis } from "../../src/transform/time.ts";
import { toMongo } from "../../src/transform/to-mongo.ts";
import { toPg } from "../../src/transform/to-pg.ts";
import {
  allTypesContract,
  generateNativeRows,
  loadContract,
} from "./generators.ts";
import { forEachCase, propertyCases, propertySeed } from "./prng.ts";

const MODELS: readonly (readonly [string, TransformModel])[] = [
  ["all-types", modelFor(allTypesContract())],
  ["users", modelFor(loadContract("users"))],
  ["usermycashbacks", modelFor(loadContract("usermycashbacks"))],
  ["withdraws", modelFor(loadContract("withdraws"))],
  ["siwenonces", modelFor(loadContract("siwenonces"))],
];

const CASES = propertyCases();
const SEED = propertySeed();
const TIMEOUT = Math.max(60_000, CASES * 5);

describe("PG-native rows through toMongo and back", () => {
  it(
    `equal the truncated rows exactly (${CASES} cases, seed ${SEED})`,
    () => {
      forEachCase("pg-native", CASES, SEED, (rng, index) => {
        const [, model] = MODELS[index % MODELS.length]!;
        const rows = generateNativeRows(rng, model);
        const back = toPg(model, toMongo(model, rows));
        expect(back.parent).toEqual(rows.parent);
        expect(back.children).toEqual(rows.children);
      });
    },
    TIMEOUT,
  );

  it("truncates toward -infinity, as date_trunc does", () => {
    expect(truncateToMillis(1_999n)).toBe(1_000n);
    expect(truncateToMillis(-1n)).toBe(-1_000n);
    expect(truncateToMillis(-1_000n)).toBe(-1_000n);
  });

  it("refuses a sub-millisecond timestamptz cell with a value-free error", () => {
    const model = MODELS[0]![1];
    const rows: PgRows = generateNativeRows(
      { u32: () => 1, int: (min) => min, pick: (items) => items[0]!, chance: () => false, bytes: (n) => new Uint8Array(n) },
      model,
    );
    const cells: Record<string, PgCell> = { ...rows.parent.cells, f_date: 1_700_000_000_000_500n };
    expect(() => toMongo(model, { ...rows, parent: { table: model.table, cells } })).toThrow(
      expect.objectContaining({ code: "sub-millisecond", path: "f_date" }),
    );
    const truncated = { ...cells, f_date: truncateToMillis(1_700_000_000_000_500n) };
    const back = toPg(model, toMongo(model, { ...rows, parent: { table: model.table, cells: truncated } }));
    expect(back.parent.cells.f_date).toBe(1_700_000_000_000_000n);
  });
});
