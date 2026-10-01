import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

import { archiveBytes, gzip, oplogEntry } from "../fixtures/archive-writer";
import { doc, int32, str } from "../fixtures/raw-bson-writer";

const CLI = fileURLToPath(
  new URL("../../bin/archive-meta.ts", import.meta.url),
);
const CANARIES = [
  "canary-value-91bd",
  "canary_field_name",
  "canary-partial-filter",
  "canary-validator",
  "canary-collation",
];

const dir = mkdtempSync(join(tmpdir(), "archive-meta-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function archiveFile(name: string, bytes: Uint8Array): string {
  const path = join(dir, name);
  writeFileSync(path, bytes);
  return path;
}

const planted = archiveBytes({
  namespaces: [
    {
      db: "app",
      collection: "users",
      metadata: JSON.stringify({
        options: {
          validator: { note: CANARIES[3] },
          collation: { locale: CANARIES[4] },
        },
        indexes: [
          { key: { email: 1 }, partialFilterExpression: { tag: CANARIES[2] } },
        ],
      }),
    },
  ],
  blocks: [
    {
      db: "app",
      collection: "users",
      docs: [doc(str(CANARIES[1]!, CANARIES[0]!), int32("n", 1))],
    },
    { db: "app", collection: "users", eof: true },
    {
      db: "",
      collection: "oplog",
      docs: [oplogEntry(100, 1, str("note", CANARIES[0]!))],
    },
    { db: "", collection: "oplog", eof: true },
  ],
});

const run = (path: string) =>
  spawnSync(process.execPath, [CLI, path], { encoding: "utf8" });

describe("archive-meta CLI", () => {
  it("prints archive-meta/v1 with counts and timestamps only", () => {
    const result = run(archiveFile("planted.gz", gzip(planted)));
    expect(result.status, result.stderr).toBe(0);
    for (const canary of CANARIES) {
      expect(result.stdout).not.toContain(canary);
      expect(result.stderr).not.toContain(canary);
    }
    const meta = JSON.parse(result.stdout);
    expect(Object.keys(meta)).toEqual([
      "schema",
      "format_version",
      "server_version",
      "tool_version",
      "concurrent_collections",
      "bytes_compressed",
      "bytes_uncompressed",
      "sha256",
      "namespaces",
      "oplog",
    ]);
    expect(meta.schema).toBe("archive-meta/v1");
    expect(meta.bytes_uncompressed).toBe(planted.length);
    expect(meta.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(meta.namespaces).toEqual([
      {
        db: "app",
        collection: "users",
        type: "collection",
        docs: 1,
        bytes: expect.any(Number),
        max_doc_bytes: expect.any(Number),
        eof: true,
      },
      {
        db: "",
        collection: "oplog",
        type: "collection",
        docs: 0,
        bytes: 0,
        max_doc_bytes: 0,
        eof: true,
      },
    ]);
    expect(meta.oplog).toEqual({
      entries: 1,
      first_ts: { t: 100, i: 1 },
      last_ts: { t: 100, i: 1 },
      apply_ops_entries: 0,
      partial_txn_entries: 0,
    });
  });

  it("reports an invalid archive by code and offset, with exit 1 and no values", () => {
    const result = run(
      archiveFile("cut.gz", gzip(planted.subarray(0, planted.length - 30))),
    );
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(
      /^archive-meta: invalid archive: [a-z-]+ at \d+/,
    );
    for (const canary of CANARIES) expect(result.stderr).not.toContain(canary);
  });

  it("exits 2 on a usage error or an unreadable path", () => {
    expect(
      spawnSync(process.execPath, [CLI], { encoding: "utf8" }).status,
    ).toBe(2);
    const missing = run(join(dir, "does-not-exist.gz"));
    expect(missing.status).toBe(2);
    expect(missing.stderr).toMatch(/cannot read input \(ENOENT\)/);
  });
});
