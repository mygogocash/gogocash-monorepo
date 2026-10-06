import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

import {
  compareG0aFingerprints,
  fingerprintG0a,
  formatG0aLine,
  G0A_NS,
  type G0aFingerprint,
} from "../../src/archive/g0a-fingerprint.ts";
import { archiveBytes, gzip, stream } from "../fixtures/archive-writer";
import { date, doc, objectId, str } from "../fixtures/raw-bson-writer";

const CLI = fileURLToPath(
  new URL("../../bin/g0a-fingerprint.ts", import.meta.url),
);

const LEAKS = [
  "member.fixture@example.test",
  "+66800000001",
  "zzzz-buyer-zzzz",
  "legacy-string-id",
];

const LINE =
  /^\{"v":1,"ns":"gogocash\.usermycashbacks","count":(0|[1-9][0-9]{0,15}),"max_id_time":("[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z"|null),"max_createdAt":("[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z"|null),"max_updatedAt":("[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z"|null),"dbHash":"[0-9a-f]{32}"\}$/;

const dir = mkdtempSync(join(tmpdir(), "g0a-fingerprint-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function oid(seconds: number, fill: number): Uint8Array {
  const bytes = new Uint8Array(12);
  bytes[0] = (seconds >>> 24) & 0xff;
  bytes[1] = (seconds >>> 16) & 0xff;
  bytes[2] = (seconds >>> 8) & 0xff;
  bytes[3] = seconds & 0xff;
  bytes.fill(fill, 4);
  return bytes;
}

const EARLY = 1_720_000_000;
const LATE = 1_725_000_000;
const CREATED_EARLY = 1_720_100_000_000n;
const CREATED_LATE = 1_724_000_000_000n;
const UPDATED_EARLY = 1_721_000_000_000n;
const UPDATED_LATE = 1_723_500_000_123n;

function cashbackDocs(): {
  older: Uint8Array;
  newer: Uint8Array;
  stringId: Uint8Array;
} {
  return {
    older: doc(
      objectId("_id", oid(EARLY, 0xaa)),
      str("email", LEAKS[0]!),
      str("phone", LEAKS[1]!),
      str("buyerToken", LEAKS[2]!),
      date("createdAt", CREATED_EARLY),
      date("updatedAt", UPDATED_LATE),
    ),
    newer: doc(
      objectId("_id", oid(LATE, 0xbb)),
      str("email", LEAKS[0]!),
      date("createdAt", CREATED_LATE),
      date("updatedAt", UPDATED_EARLY),
    ),
    stringId: doc(
      str("_id", LEAKS[3]!),
      str("createdAt", "2099-12-31T23:59:59.999Z"),
      date("updatedAt", 1_704_067_200_000n),
    ),
  };
}

function g0aArchive(
  cashbacks: readonly Uint8Array[],
  extras: readonly Uint8Array[] = [doc(str("email", LEAKS[0]!))],
): Uint8Array {
  return archiveBytes({
    namespaces: [
      { db: G0A_NS.db, collection: G0A_NS.collection },
      { db: "gogocash", collection: "users" },
    ],
    blocks: [
      { db: "gogocash", collection: "users", docs: extras },
      {
        db: G0A_NS.db,
        collection: G0A_NS.collection,
        docs: cashbacks,
      },
      { db: G0A_NS.db, collection: G0A_NS.collection, eof: true },
      { db: "gogocash", collection: "users", eof: true },
    ],
  });
}

function emptyHash(docs: readonly Uint8Array[]): string {
  const hashed = [...docs]
    .map((bytes) => ({ bytes, key: idBytes(bytes) }))
    .sort((a, b) => compareBytes(a.key, b.key));
  const hash = createHash("md5");
  for (const item of hashed) hash.update(item.bytes);
  return hash.digest("hex");
}

function idBytes(bytes: Uint8Array): Uint8Array {
  // Tests compute the expected sort key the same way as the tool: raw `_id`
  // value bytes. The implementation lives next to the walker; this copy is
  // the oracle for "dump order must not change the hash".
  const size = bytes[0]! | (bytes[1]! << 8) | (bytes[2]! << 16) | (bytes[3]! << 24);
  let offset = 4;
  while (offset < size - 1) {
    const type = bytes[offset]!;
    if (type === 0) break;
    let nameEnd = offset + 1;
    while (bytes[nameEnd] !== 0) nameEnd += 1;
    const name = String.fromCharCode(...bytes.subarray(offset + 1, nameEnd));
    const valueStart = nameEnd + 1;
    if (name === "_id") {
      if (type === 0x07) return bytes.subarray(valueStart, valueStart + 12);
      if (type === 0x02) {
        const len =
          bytes[valueStart]! |
          (bytes[valueStart + 1]! << 8) |
          (bytes[valueStart + 2]! << 16) |
          (bytes[valueStart + 3]! << 24);
        return bytes.subarray(valueStart, valueStart + 4 + len);
      }
      return bytes.subarray(valueStart);
    }
    offset = valueStart + 1;
    break;
  }
  return new Uint8Array();
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) {
    if (a[i] !== b[i]) return a[i]! - b[i]!;
  }
  return a.length - b.length;
}

describe("G0-a archive fingerprint", () => {
  it("emits one value-free line from synthetic usermycashbacks documents", async () => {
    const { older, newer, stringId } = cashbackDocs();
    const fp = await fingerprintG0a(stream(g0aArchive([older, newer, stringId])));
    const line = formatG0aLine(fp);
    expect(line).toMatch(LINE);
    for (const leak of LEAKS) expect(line).not.toContain(leak);
    expect(fp).toEqual({
      v: 1,
      ns: "gogocash.usermycashbacks",
      count: 3,
      max_id_time: new Date(LATE * 1000).toISOString(),
      max_createdAt: new Date(Number(CREATED_LATE)).toISOString(),
      max_updatedAt: new Date(Number(UPDATED_LATE)).toISOString(),
      dbHash: emptyHash([older, newer, stringId]),
    });
    expect(Object.keys(fp)).toEqual([
      "v",
      "ns",
      "count",
      "max_id_time",
      "max_createdAt",
      "max_updatedAt",
      "dbHash",
    ]);
  });

  it("is identical when the same documents are dumped in a different order", async () => {
    const { older, newer, stringId } = cashbackDocs();
    const a = await fingerprintG0a(stream(g0aArchive([older, newer, stringId])));
    const b = await fingerprintG0a(stream(g0aArchive([stringId, newer, older])));
    expect(a).toEqual(b);
  });

  it("changes dbHash when a nested field changes and leaves the timestamps alone", async () => {
    const { older, newer } = cashbackDocs();
    const mutated = doc(
      objectId("_id", oid(EARLY, 0xaa)),
      str("email", LEAKS[0]!),
      str("phone", LEAKS[1]!),
      str("buyerToken", "mutated-token"),
      date("createdAt", CREATED_EARLY),
      date("updatedAt", UPDATED_LATE),
    );
    const before = await fingerprintG0a(stream(g0aArchive([older, newer])));
    const after = await fingerprintG0a(stream(g0aArchive([mutated, newer])));
    expect(after.count).toBe(before.count);
    expect(after.max_id_time).toBe(before.max_id_time);
    expect(after.max_createdAt).toBe(before.max_createdAt);
    expect(after.max_updatedAt).toBe(before.max_updatedAt);
    expect(after.dbHash).not.toBe(before.dbHash);
  });

  it("treats a missing namespace as an empty frozen collection", async () => {
    const bytes = archiveBytes({
      namespaces: [{ db: "gogocash", collection: "users" }],
      blocks: [
        { db: "gogocash", collection: "users", docs: [] },
        { db: "gogocash", collection: "users", eof: true },
      ],
    });
    const fp = await fingerprintG0a(stream(bytes));
    expect(fp.count).toBe(0);
    expect(fp.max_id_time).toBeNull();
    expect(fp.max_createdAt).toBeNull();
    expect(fp.max_updatedAt).toBeNull();
    expect(fp.dbHash).toBe(createHash("md5").digest("hex"));
  });

  it("ignores string createdAt/updatedAt and string _id for the max clocks", async () => {
    const onlyStrings = doc(
      str("_id", LEAKS[3]!),
      str("createdAt", "2099-12-31T23:59:59.999Z"),
      str("updatedAt", "2099-12-31T23:59:59.999Z"),
    );
    const fp = await fingerprintG0a(stream(g0aArchive([onlyStrings])));
    expect(fp.count).toBe(1);
    expect(fp.max_id_time).toBeNull();
    expect(fp.max_createdAt).toBeNull();
    expect(fp.max_updatedAt).toBeNull();
  });
});

describe("G0-a fingerprint compare", () => {
  const frozen: G0aFingerprint = {
    v: 1,
    ns: "gogocash.usermycashbacks",
    count: 3,
    max_id_time: "2024-08-29T18:49:04.000Z",
    max_createdAt: "2024-08-29T18:49:04.123Z",
    max_updatedAt: "2024-09-02T03:04:05.678Z",
    dbHash: "0123456789abcdef".repeat(2),
  };

  it("reports frozen when the five comparison fields match across runs", () => {
    const other = { ...frozen, archive_key: "mongo/railway-fixture.archive.gz" };
    expect(compareG0aFingerprints([frozen, other as G0aFingerprint])).toEqual({
      verdict: "frozen",
      fields: [],
    });
  });

  it("names only the fields that differ", () => {
    const later = { ...frozen, count: 4, dbHash: "ff".repeat(16) };
    expect(compareG0aFingerprints([frozen, later])).toEqual({
      verdict: "differs",
      fields: ["count", "dbHash"],
    });
  });
});

describe("g0a-fingerprint CLI", () => {
  const run = (args: string[]) =>
    spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });

  it("prints the G0-a line for a gzip archive and never the planted values", () => {
    const { older, newer, stringId } = cashbackDocs();
    const path = join(dir, "planted.gz");
    writeFileSync(path, gzip(g0aArchive([older, newer, stringId])));
    const result = run([path]);
    expect(result.status, result.stderr).toBe(0);
    const line = result.stdout.trimEnd();
    expect(line).toMatch(LINE);
    expect(result.stdout.split("\n").filter(Boolean)).toHaveLength(1);
    for (const leak of LEAKS) {
      expect(result.stdout).not.toContain(leak);
      expect(result.stderr).not.toContain(leak);
    }
  });

  it("compares fixture fingerprint files without printing values", () => {
    const a = join(dir, "a.json");
    const b = join(dir, "b.json");
    const fp: G0aFingerprint = {
      v: 1,
      ns: "gogocash.usermycashbacks",
      count: 1,
      max_id_time: null,
      max_createdAt: null,
      max_updatedAt: null,
      dbHash: createHash("md5").digest("hex"),
    };
    writeFileSync(a, formatG0aLine(fp));
    writeFileSync(b, JSON.stringify({ ...fp, extra: LEAKS[0] }));
    const frozen = run(["compare", a, b]);
    expect(frozen.status, frozen.stderr).toBe(0);
    expect(frozen.stdout.trimEnd()).toBe(
      '{"v":1,"verdict":"frozen","compared":2}',
    );
    expect(frozen.stdout).not.toContain(LEAKS[0]);

    writeFileSync(
      b,
      formatG0aLine({ ...fp, count: 2, dbHash: "ab".repeat(16) }),
    );
    const differs = run(["compare", a, b]);
    expect(differs.status).toBe(1);
    expect(differs.stdout.trimEnd()).toBe(
      '{"v":1,"verdict":"differs","fields":["count","dbHash"]}',
    );
  });

  it("exits 2 on a usage error", () => {
    expect(run([]).status).toBe(2);
    expect(run(["compare"]).status).toBe(2);
  });
});
