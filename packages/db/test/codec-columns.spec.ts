import { PGlite } from "@electric-sql/pglite";
import { afterAll, describe, expect, it } from "vitest";

import { emitContract } from "../src/ddl/emit.ts";
import { contract, OBJECT_ID, path, rawOnly } from "./fixtures.ts";

// The codec cells of packages/data-model toPg have D1 columns (#3026): the
// _extra_bson envelope on every table, <c>_neg_zero beside a column whose
// text can be a Double -0 (decision 12), and <c>__subtype beside a bytea
// column. Their names are the codec's, derived from the column's own name,
// so a name the codec cannot keep fails closed instead of being suffixed.

const db = new PGlite();
afterAll(async () => {
  await db.close();
});

const MONEY = { scale: 2, scale_kind: "fixed" } as const;
const STATE = (column: string) =>
  `"${column}" text CHECK ("${column}" IN ('missing', 'null', 'empty', 'value'))`;
const METADATA = [
  "_null_present text[] NOT NULL DEFAULT '{}'",
  "_extra_ejson json",
  "_extra_bson bytea",
  "_extra jsonb",
  "_src_ts bigint",
  "_image_source text",
  "_migrated_at timestamptz(3)",
  "_row_hash bytea",
];

const table = (name: string, columns: string[]) =>
  [
    `CREATE TABLE ${name} (`,
    columns.map((c) => `  ${c}`).join(",\n"),
    ");",
  ].join("\n");

/** The CREATE TABLE statements of `sql`, in order. */
const creates = (sql: string) =>
  sql
    .trim()
    .split("\n\n")
    .filter((statement) => statement.startsWith("CREATE TABLE "));

const codecRows = () =>
  contract("codec_rows", [
    OBJECT_ID,
    path(["bin"], ["binData"]),
    path(["count"], ["double", "int"]),
    path(["dec"], ["decimal"]),
    path(["fee"], ["string", "double"], { money: MONEY }),
    path(["flag"], ["bool"]),
    path(["label"], ["string", "objectId"]),
    path(["lines"], ["array"]),
    path(["lines", "*"], ["object"]),
    path(["lines", "*", "amount"], ["double"], { money: MONEY }),
    path(["lines", "*", "proof"], ["binData"]),
    path(["lines", "*", "qty"], ["double", "int"]),
    path(["memo_minor"], ["string"], { money: MONEY }),
    path(["meta"], ["mixed"]),
    path(["ratio"], ["double"]),
    path(["total"], ["double"], { money: MONEY }),
  ]);

/** The error emitContract throws, as { name, code, message }. */
function emitError(build: () => unknown): Record<string, unknown> {
  try {
    build();
  } catch (error) {
    const { name, message } = error as Error;
    return { name, code: (error as { code?: unknown }).code, message };
  }
  throw new Error("emitContract did not throw");
}

describe("codec columns in the D1 draft (#3026)", () => {
  it("puts every codec cell toPg can write beside its column, and _extra_bson on every table", async () => {
    const emitted = emitContract(codecRows(), { schema: "f_codec" });
    expect(creates(emitted.sql)).toEqual([
      table(`"f_codec"."codec_rows"`, [
        `id text COLLATE "C" PRIMARY KEY CHECK (id ~ '^[0-9a-f]{24}$')`,
        `"bin" bytea`,
        `"bin__subtype" smallint`,
        `"count__t" smallint`,
        `"count" numeric`,
        `"count_neg_zero" boolean`,
        // numeric has no -0: the codec keeps a Decimal128 -0 in _extra_bson.
        `"dec" numeric`,
        `"fee__t" smallint`,
        `"fee_text" text`,
        `"fee" numeric`,
        `"fee_text_neg_zero" boolean`,
        `"flag" boolean`,
        `"label__t" smallint`,
        `"label" text`,
        `"label_neg_zero" boolean`,
        STATE("lines_state"),
        // A money string with no numeric type is only ever text: no -0.
        `"memo_minor_text" text`,
        `"memo_minor" numeric`,
        `"meta_ejson" json`,
        `"meta" jsonb`,
        STATE("meta_state"),
        // A double precision column keeps -0 itself.
        `"ratio" double precision`,
        `"total" numeric`,
        `"total_neg_zero" boolean`,
        ...METADATA,
      ]),
      table(`"f_codec"."codec_rows__lines"`, [
        `parent_id text COLLATE "C" NOT NULL`,
        `ordinal integer NOT NULL`,
        `"amount" numeric`,
        `"amount_neg_zero" boolean`,
        `"proof" bytea`,
        `"proof__subtype" smallint`,
        `"qty__t" smallint`,
        `"qty" numeric`,
        `"qty_neg_zero" boolean`,
        `_null_present text[] NOT NULL DEFAULT '{}'`,
        `_extra_ejson json`,
        `_extra_bson bytea`,
        `PRIMARY KEY (parent_id, ordinal)`,
      ]),
    ]);
    // The layout lists the Mongo paths' own columns only; the codec cells
    // are derived from them by name.
    const columns = emitted.layout.flatMap((entry) => entry.columns);
    expect(
      columns.filter((c) => /_neg_zero$|__subtype$|^_extra_bson$/.test(c)),
    ).toEqual([]);

    await db.exec(
      `CREATE SCHEMA "f_codec";\n${emitted.sql}\n${emitted.triggers}`,
    );
    const { rows } = await db.query<{
      table_name: string;
      column_name: string;
      data_type: string;
    }>(
      `SELECT table_name, column_name, data_type FROM information_schema.columns
        WHERE table_schema = 'f_codec' AND (column_name LIKE '%neg_zero' OR column_name LIKE '%subtype' OR column_name = '_extra_bson')
        ORDER BY table_name, column_name`,
    );
    expect(
      rows.map(
        (row) => `${row.table_name}.${row.column_name} ${row.data_type}`,
      ),
    ).toEqual([
      "codec_rows._extra_bson bytea",
      "codec_rows.bin__subtype smallint",
      "codec_rows.count_neg_zero boolean",
      "codec_rows.fee_text_neg_zero boolean",
      "codec_rows.label_neg_zero boolean",
      "codec_rows.total_neg_zero boolean",
      "codec_rows__lines._extra_bson bytea",
      "codec_rows__lines.amount_neg_zero boolean",
      "codec_rows__lines.proof__subtype smallint",
      "codec_rows__lines.qty_neg_zero boolean",
    ]);
  });

  it("keys a raw-only table on (id__t, id) with the fidelity columns and _extra_bson, and gives the key no codec cell", async () => {
    const emitted = emitContract(
      rawOnly("rate_limit_hits", "apps/api/src/common/rate-limit.ts"),
      { schema: "f_codec_raw" },
    );
    expect(creates(emitted.sql)).toEqual([
      table(`"f_codec_raw"."rate_limit_hits"`, [
        "id__t smallint NOT NULL",
        `id text COLLATE "C" NOT NULL`,
        ...METADATA,
        "PRIMARY KEY (id__t, id)",
      ]),
    ]);
    await db.exec(`CREATE SCHEMA "f_codec_raw";\n${emitted.sql}`);
  });

  it("reserves _extra_bson before any Mongo field, in parent and child tables", () => {
    const { sql, layout } = emitContract(
      contract("codec_reserved", [
        OBJECT_ID,
        path(["_extra_bson"], ["string"]),
        path(["lines"], ["array"]),
        path(["lines", "*"], ["object"]),
        path(["lines", "*", "_extra_bson"], ["string"]),
        path(["lines", "*", "amount"], ["double"], { money: MONEY }),
      ]),
      { schema: "f_codec_reserved" },
    );
    const [parent, child] = creates(sql);
    expect(parent).toContain(`  "_extra_bson__2" text,\n`);
    expect(parent).toContain(`  _extra_bson bytea,\n`);
    expect(child).toContain(`  "_extra_bson__2" text,\n`);
    expect(child).toContain(`  _extra_bson bytea,\n`);
    expect(
      layout
        .filter((entry) => entry.presenceName === "_extra_bson")
        .map((entry) => entry.column),
    ).toEqual(["_extra_bson__2", "_extra_bson__2"]);
  });

  it("suffixes a Mongo field named like an earlier codec cell", () => {
    const { sql, layout } = emitContract(
      contract("codec_suffix", [
        OBJECT_ID,
        path(["count"], ["double", "int"]),
        path(["count_neg_zero"], ["bool"]),
      ]),
      { schema: "f_codec_suffix" },
    );
    expect(sql).toContain(
      `  "count" numeric,\n  "count_neg_zero" boolean,\n  "count_neg_zero__2" boolean,\n`,
    );
    expect(
      layout.find((entry) => entry.mongoPath === "count_neg_zero")?.columns,
    ).toEqual(["count_neg_zero__2"]);
  });

  it("fails closed when a codec cell cannot keep the codec's name", () => {
    const long = "x".repeat(56);
    const unavailable = (detail: string) => ({
      name: "DraftRuleError",
      code: "CODEC_COLUMN_UNAVAILABLE",
      message: `CODEC_COLUMN_UNAVAILABLE ${detail}`,
    });
    // An earlier Mongo field holds the name, case-insensitively.
    expect(
      emitError(() =>
        emitContract(
          contract("codec_taken", [
            OBJECT_ID,
            path(["COUNT_NEG_ZERO"], ["bool"]),
            path(["count"], ["double", "int"]),
          ]),
          { schema: "f_codec_taken" },
        ),
      ),
    ).toEqual(unavailable("count_neg_zero"));
    // Postgres would truncate a name over 63 bytes.
    expect(
      emitError(() =>
        emitContract(
          contract("codec_long", [OBJECT_ID, path([long], ["double", "int"])]),
          { schema: "f_codec_long" },
        ),
      ),
    ).toEqual(unavailable(`${long}_neg_zero`));
    expect(
      emitError(() =>
        emitContract(
          contract("codec_long_child", [
            OBJECT_ID,
            path(["lines"], ["array"]),
            path(["lines", "*"], ["object"]),
            path(["lines", "*", "amount"], ["double"], { money: MONEY }),
            path(["lines", "*", long], ["binData"]),
          ]),
          { schema: "f_codec_long_child" },
        ),
      ),
    ).toEqual(unavailable(`${long}__subtype`));
  });
});
