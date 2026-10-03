import assert from "node:assert/strict";
import {
  copyFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import { toPg, type PgRows } from "../../../packages/data-model/src/index.ts";
import { keyHex } from "../src/compare/key.ts";
import { runCompare, type CompareRun } from "../src/compare/run-compare.ts";
import {
  sqlTargetReader,
  type TypedRowsReader,
} from "../src/compare/target.ts";
import {
  archiveOf,
  archiveStream,
  binary,
  bool,
  clusterTimeOf,
  deltaOp,
  doc,
  entry,
  int32,
  keyOf,
  objectId,
  seedRawDocs,
  str,
  sub,
} from "./support/archives.ts";
import { applySyncSchema, pgliteConnection } from "./support/pglite.ts";

// Every value below is a sentinel: none may reach a report or a diff.
const STR = "sentinel-str-7f3a";
const NUM = 918_273_645;
const BIN = [0x5e, 0x17, 0xc0, 0xde, 0x5e, 0x17, 0xc0, 0xde];
const STRING_ID = "sentinel-id-c0de";
const NAME = "sentinel_handle_q9";
// A referral code stored as a nested field name in a raw-only namespace.
const CODE_NAME = "GOGO7XQ";
const T0 = { t: 300, i: 1 } as const;

const oid = (n: number) =>
  Uint8Array.from([0x65, 0x50, 0xab, 0xcd, 0, 0, 0, 0, 0, 0, 0, n]);

const vault = (secret: string, amount: number) =>
  doc(
    str("_id", STRING_ID),
    str("secret", secret),
    int32("amount", amount),
    binary("blob", 0, BIN),
  );
const person = (n: number, version: number) =>
  doc(objectId("_id", oid(n)), str("note", `${STR}-${n}`), int32("v", version));
const cashback = (n: number) =>
  doc(objectId("_id", oid(40 + n)), int32("__v", 0), int32(NAME, NUM));
const malformed = doc(
  objectId("_id", oid(9)),
  str("note", STR),
  bool("flag", 2),
);
const ghost = doc(str("_id", `${STRING_ID}-ghost`), str("note", STR));
const invite = (uses: number) =>
  doc(
    objectId("_id", oid(60)),
    sub("referrals", int32(NAME, 1), int32(CODE_NAME, uses)),
  );

const CODE_CONTRACTS = fileURLToPath(
  new URL("../../../packages/db/contracts/code/", import.meta.url),
);

let run: CompareRun;
let dir: string;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "compare-no-values-"));
  copyFileSync(
    join(CODE_CONTRACTS, "usermycashbacks.json"),
    join(dir, "usermycashbacks.json"),
  );
  const conn = await pgliteConnection();
  try {
    await applySyncSchema(conn);
    const cashbacks = [cashback(1), cashback(2)];
    const archive = archiveOf(
      [
        { db: "app", collection: "vault", docs: [vault(STR, NUM)] },
        {
          db: "app",
          collection: "people",
          docs: [person(1, 0), person(2, 0), person(3, 0), malformed],
        },
        { db: "app", collection: "usermycashbacks", docs: cashbacks },
        { db: "app", collection: "invites", docs: [invite(1)] },
      ],
      [entry(T0.t, T0.i, deltaOp("app.people", keyOf(person(3, 0))))],
    );
    const at = clusterTimeOf(250, 1);
    await seedRawDocs(conn, [
      // A value diff and a type diff on sentinel values.
      {
        ns: "app.vault",
        doc: doc(
          str("_id", STRING_ID),
          str("secret", `${STR}-x`),
          str("amount", STR),
          binary("blob", 0, BIN),
        ),
        clusterTime: at,
      },
      // person 2 is missing; person 3 differs inside the window.
      { ns: "app.people", doc: person(1, 0), clusterTime: at },
      { ns: "app.people", doc: person(3, NUM), clusterTime: at },
      // An extra row in a namespace the archive lacks.
      { ns: "app.ghost", doc: ghost, clusterTime: at },
      // A value diff under a code-like name in a raw-only namespace.
      { ns: "app.invites", doc: invite(NUM), clusterTime: at },
      ...cashbacks.map((d) => ({
        ns: "app.usermycashbacks",
        doc: d,
        clusterTime: at,
      })),
    ]);
    const typed: TypedRowsReader = {
      async rows(_ns, model, keys) {
        const out = new Map<string, PgRows>();
        for (const key of keys) {
          const raw = cashbacks.find((d) => keyHex(keyOf(d)) === keyHex(key));
          if (raw === undefined) continue;
          const rows = toPg(model, raw);
          const extras = rows.parent.cells._extra_ejson as string;
          const cells = {
            ...rows.parent.cells,
            _extra_ejson: extras.replace(String(NUM), String(NUM + 1)),
          };
          out.set(keyHex(key), { ...rows, parent: { ...rows.parent, cells } });
        }
        return out;
      },
    };
    run = await runCompare(archiveStream(archive), sqlTargetReader(conn), {
      t0: T0,
      database: "app",
      contractsDir: dir,
      typed,
    });
  } finally {
    await conn.end();
  }
});

after(() => rmSync(dir, { recursive: true, force: true }));

test("the scenario produces every kind of diff it plants", () => {
  const kinds = new Set(
    run.diffs.map((d) => `${d.target}:${d.kind}:${d.window}`),
  );
  for (const kind of [
    "raw:value:exact",
    "raw:type:exact",
    "raw:missing-in-target:exact",
    "raw:extra-in-target:exact",
    "raw:malformed:exact",
    "raw:unresolved:unresolved",
    "typed:value:exact",
  ]) {
    assert.ok(kinds.has(kind), kind);
  }
  assert.ok(
    run.diffs.some(
      (d) => d.ns === "app.invites" && d.path === "referrals.<key:undeclared>",
    ),
    "the raw-only nested diff is reported, masked",
  );
});

test("the report and the diffs hold no value, id or undeclared name", () => {
  const text = JSON.stringify(run.report) + JSON.stringify(run.diffs);
  const hex = (bytes: Iterable<number>) =>
    Buffer.from([...bytes]).toString("hex");
  const forbidden = [
    "sentinel",
    STR,
    STRING_ID,
    NAME,
    CODE_NAME,
    String(NUM),
    String(NUM + 1),
    hex(BIN),
    Buffer.from(BIN).toString("base64"),
    hex(Buffer.from(STRING_ID)),
    ...[1, 2, 3, 9, 41, 42, 60].map((n) => hex(oid(n))),
    ...[
      vault(STR, NUM),
      person(1, 0),
      person(2, 0),
      person(3, 0),
      ghost,
      cashback(1),
      cashback(2),
      invite(1),
    ].map((d) => keyHex(keyOf(d))),
  ];
  for (const needle of forbidden) {
    assert.ok(
      !text.includes(needle),
      `the output holds a planted value (${forbidden.indexOf(needle)})`,
    );
  }
  for (const diff of run.diffs) {
    assert.ok(diff.id === null || /^hmac:[0-9a-f]{64}$/.test(diff.id));
  }
});

test("no compare source parses, re-serializes or checksums documents", () => {
  const sources = new URL("../src/compare/", import.meta.url);
  const files = readdirSync(sources).filter((name) => name.endsWith(".ts"));
  assert.ok(files.length >= 6);
  const banned = [
    "JSON.stringify",
    "EJSON",
    "stableValue",
    "checksumRows",
    "bsonDocumentChecksum",
    "BSON.deserialize",
  ];
  for (const file of files) {
    const text = readFileSync(new URL(file, sources), "utf8");
    for (const token of banned) {
      assert.ok(!text.includes(token), `${file} uses ${token}`);
    }
  }
});
