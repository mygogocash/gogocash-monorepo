// One synthetic night of the compare (#3017 K8, K9): the gzip archive, its
// .sha256 sidecar in the form scripts/backup/mongo-r2-backup.sh uploads, a
// canary manifest signed with a fresh Ed25519 key, and the Postgres state
// (sync.checkpoint_history and raw.docs) that makes the night COUNTING: the
// two planted canaries are the only diffs, and the manifest lists exactly
// them. Nothing here is real data or a real key; the private key exists only
// in memory and is never written.
//
// The nightly runner's tests (test/service-runner.test.ts) serve these bytes
// from a fake object store and replay the SQL on PGlite. The image workflow
// (.depot/workflows/migration-compare-image.yml) writes the same night with
//
//   node apps/migration-compare/test/support/night-fixture.ts <dir>
//
// and runs it through the image against a postgres:18 sidecar;
// test/image.test.ts proves on PGlite that the written night is COUNTING.

import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

import { MANIFEST_FORMAT } from "../../src/canary/manifest.ts";
import { oplogTsKey } from "../../src/point/history.ts";
import type { PgConnection, SqlParam, SqlQueryable } from "../../src/sql/session.ts";
import {
  archiveOf,
  clusterTimeOf,
  doc,
  entry,
  int32,
  keyOf,
  noopOp,
  objectId,
  str,
} from "./archives.ts";

export const NIGHT = "2026-10-02";
export const DATABASE = "gogocash";
/** The backup's label, the `<env>` of `mongo/<env>-<stamp>.archive.gz`. */
export const ARCHIVE_LABEL = "gogocash-preview";
export const ARCHIVE_KEY = `mongo/${ARCHIVE_LABEL}-${NIGHT}T170000Z.archive.gz`;
/** The snapshot id the local provider imports; PGlite stands in for it. */
export const SNAPSHOT_ID = "00000003-0000001B-1";

/** Where the image workflow's psql session writes its exported snapshot id. */
const SNAPSHOT_FILE = "/tmp/compare-snapshot";
/** The file the workflow creates to let that session commit. */
const DONE_FILE = "/tmp/compare-night-done";
/** How long that session holds its snapshot at most, in seconds. */
const HOLD_SECONDS = 600;

const SYNC_SCHEMA = new URL("./sync-schema.sql", import.meta.url);

const CANARY_OID = Uint8Array.from([0x65, 0x70, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
const WIDGET_OID = Uint8Array.from([0x65, 0x71, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
const canaryA = (v: number) => doc(objectId("_id", CANARY_OID), int32("v", v));
const CANARY_B = doc(str("_id", "canary-b"), int32("v", 0));
/** A collection with no code contract, so the night is raw-only. */
const widget = (v: number) => doc(objectId("_id", WIDGET_OID), int32("v", v), str("note", "synthetic note"));

/** T0 is {200, 1}: group 1 is at or before it, group 2 is the next group. */
const GROUP_1 = oplogTsKey({ t: 199, i: 0 });
const GROUP_2 = oplogTsKey({ t: 201, i: 0 });
const RAW_CLUSTER_TIME = clusterTimeOf(150, 1);

export interface NightFixture {
  readonly archiveKey: string;
  readonly archive: Uint8Array;
  /** `<sha256>  -`, as `sha256sum < fifo` writes the backup's sidecar. */
  readonly sha256File: string;
  readonly manifest: Uint8Array;
  /** The detached signature file: base64 of 64 bytes and a newline. */
  readonly signature: string;
  readonly publicKeyPem: string;
  /** The bridge schema, raw.docs as the bridge wrote it, and group 1. */
  readonly seedSql: string;
}

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const bytea = (bytes: Uint8Array) => `'\\x${hex(bytes)}'::bytea`;
const sha256 = (bytes: Uint8Array) => new Uint8Array(createHash("sha256").update(bytes).digest());

function rawDocsInsert(ns: string, raw: Uint8Array): string {
  return (
    "INSERT INTO raw.docs (ns, id, doc, cluster_time, token, sha256) VALUES " +
    `('${ns}', ${bytea(keyOf(raw))}, ${bytea(raw)}, ${RAW_CLUSTER_TIME}, '\\x820102'::bytea, ${bytea(sha256(raw))});`
  );
}

function historyInsert(groupMaxClusterTime: bigint, token: string, lsn: string, ageMinutes: number): string {
  return (
    "INSERT INTO sync.checkpoint_history (group_max_cluster_time, resume_token, lsn_before, committed_at) VALUES " +
    `(${groupMaxClusterTime}, '\\x${token}'::bytea, '${lsn}'::pg_lsn, now() - interval '${ageMinutes} minutes');`
  );
}

/**
 * Group 2, the next group after T0, started `ageMinutes` ago. Its start is
 * the compare point, so it must be at least 5 minutes old for a verdict; a
 * younger one makes the night WAIT TOO_RECENT.
 */
export function nextGroupSql(ageMinutes = 60): string {
  return `${historyInsert(GROUP_2, "02", "0/20", ageMinutes)}\n`;
}

/**
 * The night. With `unplannedDiff` raw.docs holds a widget that differs from
 * the archive, a diff no canary explains, so the night is FAIL instead.
 */
export function nightFixture(options?: { readonly archiveKey?: string; readonly unplannedDiff?: boolean }): NightFixture {
  const archiveKey = options?.archiveKey ?? ARCHIVE_KEY;
  const night = /-(\d{4}-\d{2}-\d{2})T\d{6}Z\.archive\.gz$/.exec(archiveKey)?.[1];
  if (night === undefined) throw new Error("night-fixture: not a nightly archive key");
  const archive = archiveOf(
    [
      { db: DATABASE, collection: "sync_canary", docs: [canaryA(0), CANARY_B] },
      { db: DATABASE, collection: "synthetic_widgets", docs: [widget(0)] },
    ],
    [entry(200, 1, noopOp())],
  );
  const manifest = new TextEncoder().encode(
    JSON.stringify({
      format: MANIFEST_FORMAT,
      night,
      archive_key: archiveKey,
      created_at: `${night}T16:00:00.000Z`,
      entries: [
        { ns: `${DATABASE}.sync_canary`, id: `objectId:${hex(CANARY_OID)}`, target: "raw", path: "v", kind: "value" },
        {
          ns: `${DATABASE}.sync_canary`,
          id: `string:${Buffer.from("canary-b").toString("hex")}`,
          target: "raw",
          path: "",
          kind: "missing-in-target",
        },
      ],
    }),
  );
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  // raw.docs as the bridge wrote it, with the planted canaries: canary A's
  // value changed and canary B withheld.
  const seedSql = [
    readFileSync(SYNC_SCHEMA, "utf8").trimEnd(),
    rawDocsInsert(`${DATABASE}.sync_canary`, canaryA(1)),
    rawDocsInsert(`${DATABASE}.synthetic_widgets`, widget(options?.unplannedDiff === true ? 1 : 0)),
    historyInsert(GROUP_1, "01", "0/10", 120),
    "",
  ].join("\n");
  return {
    archiveKey,
    archive,
    sha256File: `${hex(sha256(archive))}  -\n`,
    manifest,
    signature: `${sign(null, manifest, privateKey).toString("base64")}\n`,
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    seedSql,
  };
}

/**
 * Runs a SQL script one statement at a time: statements end with a semicolon
 * at the end of a line, and a chunk holding only comments is skipped (the
 * split test/support/pglite.ts applies to sync-schema.sql).
 */
export async function runSqlScript(conn: SqlQueryable, sql: string): Promise<void> {
  const statements = sql
    .split(/;[ \t]*$/m)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.replace(/--.*$/gm, "").trim() !== "");
  for (const statement of statements) await conn.query(statement);
}

/**
 * main's connect over one PGlite database. PGlite has one session, so it
 * cannot import an exported snapshot: the local provider's BEGIN becomes a
 * writable BEGIN and its SET TRANSACTION SNAPSHOT hides every group after
 * group 1, as a snapshot exported before group 2 would; the provider's
 * ROLLBACK undoes it. The real import is proven on postgres:18
 * (test/pg/local-snapshot.pg.test.ts).
 */
export function snapshotStandIn(
  conn: SqlQueryable,
  onConnect: (url: string) => void = () => {},
): (url: string) => Promise<PgConnection> {
  return async (url) => {
    onConnect(url);
    return {
      query<Row extends Record<string, unknown>>(text: string, params?: readonly SqlParam[]) {
        if (text === "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY") return conn.query<Row>("BEGIN");
        if (text === `SET TRANSACTION SNAPSHOT '${SNAPSHOT_ID}'`) {
          return conn.query<Row>("DELETE FROM sync.checkpoint_history WHERE seq > 1");
        }
        return conn.query<Row>(text, params);
      },
      // One shared database: the test ends it.
      end: async () => {},
    };
  };
}

/**
 * The psql script the image workflow runs inside the Postgres sidecar, after
 * the seed and before group 2: it exports a snapshot, writes its id to
 * SNAPSHOT_FILE, and holds the transaction open until DONE_FILE exists (at
 * most HOLD_SECONDS), so the image's local provider can import it.
 */
export const HOLD_SQL = [
  "BEGIN ISOLATION LEVEL REPEATABLE READ;",
  "SELECT pg_export_snapshot() AS snapshot \\gset",
  `\\o ${SNAPSHOT_FILE}`,
  "\\qecho :snapshot",
  "\\o",
  `\\! i=0; while [ ! -e ${DONE_FILE} ] && [ "$i" -lt ${HOLD_SECONDS} ]; do sleep 1; i=$((i + 1)); done`,
  "COMMIT;",
  "",
].join("\n");

/** The files writeNightFiles writes, by role. */
export const NIGHT_FILES = {
  archive: "archive.gz",
  sha256: "archive.gz.sha256",
  manifest: "manifest.json",
  signature: "manifest.sig",
  publicKey: "canary.pub.pem",
  seed: "seed.sql",
  nextGroup: "next-group.sql",
  hold: "hold.sql",
} as const;

/** Writes the night's files, readable by any user, into `dir` (created if needed). */
function writeNightFiles(dir: string): void {
  const night = nightFixture();
  mkdirSync(dir, { recursive: true, mode: 0o755 });
  const files: Record<keyof typeof NIGHT_FILES, Uint8Array | string> = {
    archive: night.archive,
    sha256: night.sha256File,
    manifest: night.manifest,
    signature: night.signature,
    publicKey: night.publicKeyPem,
    seed: night.seedSql,
    nextGroup: nextGroupSql(),
    hold: HOLD_SQL,
  };
  for (const [role, name] of Object.entries(NIGHT_FILES) as [keyof typeof NIGHT_FILES, string][]) {
    writeFileSync(join(dir, name), files[role], { mode: 0o644 });
  }
}

if (import.meta.main) {
  const [dir, ...rest] = process.argv.slice(2);
  if (dir === undefined || rest.length > 0 || !isAbsolute(dir)) {
    process.stderr.write("usage: night-fixture.ts <absolute output directory>\n");
    process.exitCode = 2;
  } else {
    writeNightFiles(dir);
    process.stderr.write(`night-fixture: wrote ${Object.keys(NIGHT_FILES).length} files for ${ARCHIVE_KEY}\n`);
  }
}
