import assert from "node:assert/strict";
import { test } from "node:test";

import type { PgCell } from "../../../packages/data-model/src/transform/rows.ts";
import { readCatalog } from "../src/catalog.ts";
import { encodeCopyLine } from "../src/copy-text.ts";
import { pglitePort } from "../src/ports/pglite.ts";
import type { LoaderPort, PgColumnType } from "../src/ports/types.ts";
import {
  decodeCell,
  parseTextArray,
  ReadRowsError,
  scanTable,
  selectExpression,
} from "../src/read-rows.ts";

const SCHEMA = "rr";

/** PG17's timestamptz range in epoch microseconds, as toPg's dateCell bounds it. */
const PG_MIN_MICROS = -210_866_803_200_000n * 1000n;
const PG_LAST_MICROS = (9_224_318_016_000_000n - 1n) * 1000n;

interface Edge {
  readonly type: PgColumnType;
  readonly ddl: string;
  readonly cells: readonly PgCell[];
}

const EDGES: readonly Edge[] = [
  {
    type: "text",
    ddl: 'text COLLATE "C"',
    cells: ["", "plain", "tab\there", "line\nbreak\rret", "back\\slash", "\\N", 'quote"', "ไทย ✓", null],
  },
  { type: "smallint", ddl: "smallint", cells: [-32_768, 0, 7, 32_767, null] },
  { type: "integer", ddl: "integer", cells: [-2_147_483_648, -1, 0, 2_147_483_647, null] },
  {
    type: "bigint",
    ddl: "bigint",
    cells: [-9_223_372_036_854_775_808n, -1n, 0n, 9_223_372_036_854_775_807n, null],
  },
  {
    type: "double precision",
    ddl: "double precision",
    cells: [
      -0,
      0,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      0.1 + 0.2,
      5e-324,
      Number.MAX_VALUE,
      -1.5,
      1e21,
      null,
    ],
  },
  {
    type: "numeric",
    ddl: "numeric",
    cells: ["0", "0.30000000000000004", "-12.50", "123456789012345678901234567890.123456789", null],
  },
  { type: "boolean", ddl: "boolean", cells: [true, false, null] },
  {
    type: "timestamptz",
    ddl: "timestamptz(3)",
    cells: [PG_MIN_MICROS, -315_619_200_000_000n, 0n, 1_767_225_600_000_000n, PG_LAST_MICROS, null],
  },
  {
    type: "bytea",
    ddl: "bytea",
    cells: [
      new Uint8Array([]),
      new Uint8Array([0, 255, 92, 10, 13, 9, 78]),
      new Uint8Array(Buffer.from("\\N")),
      null,
    ],
  },
  {
    type: "text[]",
    ddl: "text[]",
    cells: [
      [],
      ["a"],
      ["", "NULL", "null", "b c", '"q"', "back\\slash", "{x}", "comma,here", "ไทย", "tab\there", " lead"],
      null,
    ],
  },
  {
    type: "json",
    ddl: "json",
    cells: ['{"b":1,"a":[true,null,"\\u0000"]}', '"s"', "[]", '{ "spaced" :  1 }', null],
  },
  {
    // jsonb prints its own normal form; the cells here are already in it.
    type: "jsonb",
    ddl: "jsonb",
    cells: ['{"a": 1, "bb": [true, null]}', '"s"', "[]", null],
  },
];

async function withPort(fn: (port: LoaderPort) => Promise<void>): Promise<void> {
  const port = await pglitePort();
  try {
    await port.exec(`CREATE SCHEMA ${SCHEMA}`);
    await fn(port);
  } finally {
    await port.close();
  }
}

async function* lines(items: readonly string[]): AsyncGenerator<string> {
  yield* items;
}

test("every PgColumnType edge survives encodeCopyLine, COPY, the selectExpression readback and decodeCell", async () => {
  await withPort(async (port) => {
    for (const [index, edge] of EDGES.entries()) {
      const table = { schema: SCHEMA, table: `t${index}` };
      await port.exec(
        `CREATE TABLE ${SCHEMA}.t${index} (k integer PRIMARY KEY, v ${edge.ddl})`,
      );
      const catalog = await readCatalog(port, [table]);
      const columns = catalog.get(`${SCHEMA}.t${index}`)!.columns;
      assert.deepEqual(
        columns.map((column) => [column.name, column.type]),
        [["k", "integer"], ["v", edge.type]],
        `${edge.type} catalog`,
      );
      const sent = await port.copyIn(
        table,
        ["k", "v"],
        lines(edge.cells.map((v, k) => encodeCopyLine({ k, v }, columns))),
      );
      assert.equal(sent, edge.cells.length);
      const back: PgCell[] = [];
      for await (const row of scanTable(port, table, columns, ["k"], 2)) {
        back.push(row.v!);
      }
      assert.deepStrictEqual(back, [...edge.cells], `${edge.type} round trip`);
    }
  });
});

test("timestamptz is read through numeric, so the latest Postgres instant does not overflow", () => {
  const column = { name: "at", type: "timestamptz", notNull: false, hasDefault: false } as const;
  assert.equal(selectExpression(column), 'trunc(EXTRACT(EPOCH FROM "at") * 1000000)::text');
  assert.doesNotMatch(selectExpression(column), /float8|::bigint|double/);
  assert.equal(
    selectExpression({ ...column, name: 'we"ird', type: "double precision" }),
    '"we""ird"::text',
  );
});

test("decodeCell refuses text its type cannot hold, naming no value", () => {
  const bad: readonly [string, PgColumnType][] = [
    ["12a", "integer"],
    ["70000", "smallint"],
    ["2147483648", "integer"],
    ["1.5", "bigint"],
    ["yes", "boolean"],
    ["00ff", "bytea"],
    ["\\x0", "bytea"],
    ["0x1p3", "double precision"],
    ["{a,NULL}", "text[]"],
    ["{{a}}", "text[]"],
    ['{"open}', "text[]"],
    ["a,b", "text[]"],
  ];
  for (const [text, type] of bad) {
    assert.throws(
      () => decodeCell(text, type),
      (error: unknown) =>
        error instanceof ReadRowsError && !error.message.includes(text),
      `${type}`,
    );
  }
  assert.equal(decodeCell(null, "bytea"), null);
});

test("the array literal parser reads quoting and escapes, not JSON", () => {
  assert.deepEqual(parseTextArray("{}"), []);
  assert.deepEqual(parseTextArray('{a,"b c","\\"q\\"","",NULLX}'), ["a", "b c", '"q"', "", "NULLX"]);
  assert.deepEqual(parseTextArray('{"back\\\\slash"}'), ["back\\slash"]);
  assert.throws(() => parseTextArray('["a"]'), ReadRowsError);
});

test("nested scans on one port share one read-only snapshot and end it once", async () => {
  await withPort(async (port) => {
    await port.exec(`CREATE TABLE ${SCHEMA}.a (k integer PRIMARY KEY)`);
    await port.exec(`CREATE TABLE ${SCHEMA}.b (k integer PRIMARY KEY)`);
    await port.exec(`INSERT INTO ${SCHEMA}.a SELECT g FROM generate_series(1, 5) g`);
    await port.exec(`INSERT INTO ${SCHEMA}.b SELECT g FROM generate_series(1, 7) g`);
    const catalog = await readCatalog(port, [
      { schema: SCHEMA, table: "a" },
      { schema: SCHEMA, table: "b" },
    ]);
    const a = scanTable(port, { schema: SCHEMA, table: "a" }, catalog.get(`${SCHEMA}.a`)!.columns, ["k"], 2);
    const b = scanTable(port, { schema: SCHEMA, table: "b" }, catalog.get(`${SCHEMA}.b`)!.columns, ["k"], 3);
    const seen: string[] = [];
    const ai = a[Symbol.asyncIterator]();
    const bi = b[Symbol.asyncIterator]();
    for (;;) {
      const [x, y] = [await ai.next(), await bi.next()];
      if (!x.done) seen.push(`a${x.value.k}`);
      if (!y.done) seen.push(`b${y.value.k}`);
      if (x.done && y.done) break;
    }
    assert.equal(seen.length, 12);
    // Both scans have ended, so the session is out of the scans' REPEATABLE
    // READ, READ ONLY transaction and back at the defaults. This reads the
    // transaction's settings rather than comparing now() with
    // statement_timestamp(), which differ by a clock tick in about one
    // PGlite query in ten even outside any transaction.
    const rows = await port.query(
      "SELECT current_setting('transaction_isolation') AS isolation, current_setting('transaction_read_only') AS read_only",
    );
    assert.deepEqual({ ...rows[0] }, { isolation: "read committed", read_only: "off" });
  });
});
