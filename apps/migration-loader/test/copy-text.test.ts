// COPY text-format encoding (#3022): every PgColumnType the loader writes,
// at its edges, is COPYed into PGlite and read back as ::text, so the line
// format is proven by Postgres itself rather than by a string comparison.
import assert from "node:assert/strict";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { encodeCopyLine } from "../src/copy-text.ts";
import type { CatalogColumn, PgColumnType } from "../src/ports/types.ts";

const col = (name: string, type: PgColumnType, notNull = false): CatalogColumn => ({
  name,
  type,
  notNull,
  hasDefault: false,
});

const COLUMNS: readonly CatalogColumn[] = [
  col("k", "integer", true),
  col("t", "text"),
  col("i2", "smallint"),
  col("i4", "integer"),
  col("i8", "bigint"),
  col("f8", "double precision"),
  col("n", "numeric"),
  col("b", "boolean"),
  col("ts", "timestamptz"),
  col("by", "bytea"),
  col("j", "json"),
  col("jb", "jsonb"),
  col("a", "text[]"),
];

const DDL = `CREATE TABLE edge (
  k integer PRIMARY KEY, t text, i2 smallint, i4 integer, i8 bigint,
  f8 double precision, n numeric, b boolean, ts timestamptz, by bytea,
  j json, jb jsonb, a text[]
)`;

// Exact readbacks: timestamptz as whole microseconds since the Unix epoch,
// arrays as JSON. EXTRACT(EPOCH FROM ts) divides in numeric and rounds near
// PG's upper bound, so the microseconds come from the interval to 2000-01-01
// (an int64 of microseconds, extracted exactly) plus that epoch's offset.
const READBACK = `SELECT k::text AS k, t, i2::text AS i2, i4::text AS i4, i8::text AS i8,
  f8::text AS f8, n::text AS n, b::text AS b,
  (EXTRACT(EPOCH FROM ts - '2000-01-01 00:00:00+00'::timestamptz) * 1000000 + 946684800000000)::numeric(30, 0)::text AS ts,
  by::text AS by, j::text AS j, jb::text AS jb, to_json(a)::text AS a
  FROM edge ORDER BY k`;

type Cells = Record<string, unknown>;

async function roundTrip(rows: readonly Cells[]) {
  const db = new PGlite();
  try {
    await db.exec(DDL);
    const lines = rows.map((cells) => encodeCopyLine(cells as never, COLUMNS));
    for (const line of lines) {
      assert.ok(!line.includes("\n"), "a COPY line never holds a raw newline");
    }
    await db.query(`COPY edge (${COLUMNS.map((c) => c.name).join(", ")}) FROM '/dev/blob'`, [], {
      blob: new Blob([lines.map((line) => `${line}\n`).join("")]),
    });
    const result = await db.query<Record<string, string | null>>(READBACK);
    return result.rows;
  } finally {
    await db.close();
  }
}

test("absent and null cells load as NULL", async () => {
  const [row] = await roundTrip([{ k: 1, t: null }]);
  for (const column of COLUMNS.slice(1)) assert.equal(row![column.name], null, column.name);
});

test("text: backslash, tab, newline, CR, other control characters and look-alike markers survive", async () => {
  const values = [
    "plain",
    "a\tb\nc\rd",
    "back\\slash",
    "\\N",
    "\\.",
    ".",
    "\u0001\u0007\u001f\u007f",
    "\b\f\v",
    "",
    "ไทย and \u{1F600}",
  ];
  const rows = await roundTrip(values.map((t, k) => ({ k, t })));
  assert.deepEqual(
    rows.map((row) => row.t),
    values,
  );
});

test("integers at their limits", async () => {
  const rows = await roundTrip([
    { k: 1, i2: -32768, i4: -2147483648, i8: -9223372036854775808n },
    { k: 2, i2: 32767, i4: 2147483647, i8: 9223372036854775807n },
    { k: 3, i2: 0, i4: 0, i8: 0 },
    { k: 4, i8: Number.MAX_SAFE_INTEGER },
  ]);
  assert.deepEqual(
    rows.map((row) => [row.i2, row.i4, row.i8]),
    [
      ["-32768", "-2147483648", "-9223372036854775808"],
      ["32767", "2147483647", "9223372036854775807"],
      ["0", "0", "0"],
      [null, null, "9007199254740991"],
    ],
  );
});

test("double precision keeps -0, NaN, the infinities and the shortest round-trip text", async () => {
  const values = [-0, 0, Number.NaN, Infinity, -Infinity, 0.1 + 0.2, 5e-324, 1e21, -1.7976931348623157e308, 12.5];
  const rows = await roundTrip(values.map((f8, k) => ({ k, f8 })));
  assert.deepEqual(
    rows.map((row) => row.f8),
    ["-0", "0", "NaN", "Infinity", "-Infinity", "0.30000000000000004", "5e-324", "1e+21", "-1.7976931348623157e+308", "12.5"],
  );
});

test("numeric text is loaded as written", async () => {
  const values = ["1.50", "-0", "NaN", "123456789012345678901234567890.0001", "0"];
  const rows = await roundTrip(values.map((n, k) => ({ k, n })));
  assert.deepEqual(
    rows.map((row) => row.n),
    ["1.50", "0", "NaN", "123456789012345678901234567890.0001", "0"],
  );
});

test("boolean", async () => {
  const rows = await roundTrip([
    { k: 1, b: true },
    { k: 2, b: false },
  ]);
  assert.deepEqual(
    rows.map((row) => row.b),
    ["true", "false"],
  );
});

test("timestamptz from epoch microseconds, across PG's whole range including BC", async () => {
  const values = [
    0n,
    -1n,
    1_767_225_600_000_000n,
    1_767_225_600_123_456n,
    -62_135_596_800_000_000n, // 0001-01-01 00:00:00 UTC
    -62_135_596_800_000_001n, // one microsecond into 1 BC
    -210_866_803_200_000_000n, // PG's minimum, 4714-11-24 00:00:00 BC
    9_224_318_015_999_999_999n, // PG's maximum, 294276-12-31 23:59:59.999999
    253_402_300_800_000_000n, // 10000-01-01, a five-digit year
  ];
  const rows = await roundTrip(values.map((ts, k) => ({ k, ts })));
  assert.deepEqual(
    rows.map((row) => row.ts),
    values.map(String),
  );
});

test("bytea as hex, including empty and every byte value", async () => {
  const all = Uint8Array.from({ length: 256 }, (_, i) => i);
  const rows = await roundTrip([
    { k: 1, by: Uint8Array.from([0x00, 0xff]) },
    { k: 2, by: new Uint8Array(0) },
    { k: 3, by: all },
  ]);
  assert.deepEqual(
    rows.map((row) => row.by),
    ["\\x00ff", "\\x", `\\x${Buffer.from(all).toString("hex")}`],
  );
});

test("json keeps its text exactly; jsonb is parsed by Postgres", async () => {
  const json = '{"k":"\\u0000 tab\\t back\\\\ quote\\"","n":[1,2.50]}';
  const rows = await roundTrip([{ k: 1, j: json, jb: '{"b":1,"a":"x\\ny"}' }]);
  assert.equal(rows[0]!.j, json);
  assert.equal(rows[0]!.jb, '{"a": "x\\ny", "b": 1}');
});

test("text[] quotes every element, so commas, braces, quotes, NULL and blanks survive", async () => {
  const values = [[], ["a"], ["b c", "d,e", "{f}", 'g"h', "i\\j", "NULL", "", " k ", "l\tm\nn"]];
  const rows = await roundTrip(values.map((a, k) => ({ k, a })));
  assert.deepEqual(
    rows.map((row) => JSON.parse(row.a!)),
    values,
  );
});

test("a NUL in text, a text[] element, json or jsonb is refused with copy-nul and the column name only", () => {
  for (const [column, value] of [
    ["t", "a\u0000b"],
    ["a", ["ok", "x\u0000"]],
    ["j", '{"k":"\u0000"}'],
    ["jb", '{"k":"\u0000"}'],
  ] as const) {
    assert.throws(
      () => encodeCopyLine({ k: 1, [column]: value } as never, COLUMNS),
      (error: Error & { code?: string; column?: string }) =>
        error.code === "copy-nul" && error.column === column && !error.message.includes("\u0000"),
    );
  }
});

test("a cell of the wrong JS type is refused with cell-type, never coerced", () => {
  for (const [column, value] of [
    ["t", 1],
    ["i2", 1.5],
    ["i2", 40000],
    ["i4", "1"],
    ["i8", 2 ** 64],
    ["f8", "1"],
    ["n", 1.5],
    ["b", "true"],
    ["ts", 1],
    ["by", "00ff"],
    ["j", { a: 1 }],
    ["a", "x"],
  ] as const) {
    assert.throws(
      () => encodeCopyLine({ k: 1, [column]: value } as never, COLUMNS),
      (error: Error & { code?: string; column?: string }) => error.code === "cell-type" && error.column === column,
      `${column} with ${typeof value}`,
    );
  }
});

test("a timestamptz outside PG's range is refused", () => {
  for (const ts of [-210_866_803_200_000_001n, 9_224_318_016_000_000_000n]) {
    assert.throws(
      () => encodeCopyLine({ k: 1, ts } as never, COLUMNS),
      (error: Error & { code?: string }) => error.code === "cell-range",
    );
  }
});
