import { Long } from "bson";
import { describe, expect, it } from "vitest";

import {
  ArchiveError,
  archiveSource,
  MAX_FRAME,
  parseNamespaceMetadata,
  readArchive,
  summarizeArchive,
  type ArchiveEvent,
} from "../../src/archive/index.ts";
import {
  archiveBytes,
  commitTxnEntry,
  gzip,
  oplogEntry,
  partialTxnEntry,
  sizedDocument,
  stream,
} from "../fixtures/archive-writer";
import { binary, doc, int32, str } from "../fixtures/raw-bson-writer";

const NAMESPACES = [
  { db: "app", collection: "users" },
  { db: "app", collection: "offers" },
  { db: "app", collection: "users_view", type: "view" },
];

const userA = doc(int32("n", 1), str("name", "a"));
const userB = doc(int32("n", 2));
const offer = doc(int32("n", 3));

function sample(oplog: Uint8Array[]): Uint8Array {
  return archiveBytes({
    namespaces: NAMESPACES,
    blocks: [
      { db: "app", collection: "users", docs: [userA] },
      { db: "app", collection: "offers", docs: [offer] },
      { db: "app", collection: "users", docs: [userB] },
      { db: "app", collection: "users", eof: true },
      { db: "app", collection: "offers", eof: true },
      ...(oplog.length > 0
        ? [{ db: "", collection: "oplog", docs: oplog }]
        : []),
      { db: "", collection: "oplog", eof: true },
    ],
  });
}

async function events(bytes: Uint8Array, chunk = 7): Promise<ArchiveEvent[]> {
  const out: ArchiveEvent[] = [];
  for await (const event of readArchive(archiveSource(stream(bytes, chunk))))
    out.push(event);
  return out;
}

const summarize = (bytes: Uint8Array) =>
  summarizeArchive(readArchive(archiveSource(stream(bytes, 4096))));

describe("readArchive", () => {
  for (const [label, encode] of [
    ["plain", (b: Uint8Array) => b],
    ["gzip", gzip],
  ] as const) {
    it(`demuxes the prelude, interleaved blocks and EOFs (${label})`, async () => {
      const got = await events(encode(sample([oplogEntry(100, 1)])));
      const prelude = got[0];
      expect(prelude?.kind).toBe("prelude");
      if (prelude?.kind !== "prelude") return;
      expect(prelude.prelude).toMatchObject({
        formatVersion: "0.1",
        serverVersion: "8.0.28",
        toolVersion: "100.17.0",
        concurrentCollections: 4,
      });
      expect(
        prelude.prelude.namespaces.map((ns) => [ns.collection, ns.type]),
      ).toEqual([
        ["users", "collection"],
        ["offers", "collection"],
        ["users_view", "view"],
      ]);
      const docs = got.filter((e) => e.kind === "document");
      expect(
        docs.map((e) => e.kind === "document" && [e.collection, [...e.bytes]]),
      ).toEqual([
        ["users", [...userA]],
        ["offers", [...offer]],
        ["users", [...userB]],
      ]);
      expect(
        got
          .filter((e) => e.kind === "namespace-eof")
          .map((e) => e.kind === "namespace-eof" && e.collection),
      ).toEqual(["users", "offers", "oplog"]);
    });
  }

  it("hands documents over as raw bytes, without decoding them", async () => {
    // Invalid UTF-8 in a string: decoding would throw or replace it.
    const raw = doc(str("s", new Uint8Array([0xff, 0xfe])));
    const bytes = archiveBytes({
      namespaces: [{ db: "app", collection: "x" }],
      blocks: [
        { db: "app", collection: "x", docs: [raw] },
        { db: "app", collection: "x", eof: true },
      ],
    });
    const got = await events(bytes);
    const only = got.find((e) => e.kind === "document");
    expect(only?.kind === "document" && [...only.bytes]).toEqual([...raw]);
  });

  it("accepts a document just under 16 MiB and an oplog entry past it", async () => {
    const big = sizedDocument(16 * 1024 * 1024 - 1024);
    const entry = oplogEntry(
      1,
      1,
      binary("o", 0, new Uint8Array(16 * 1024 * 1024 + 8 * 1024 - 64)),
    );
    expect(entry.length).toBeLessThanOrEqual(MAX_FRAME);
    const summary = await summarize(
      archiveBytes({
        namespaces: [{ db: "app", collection: "big" }],
        blocks: [
          { db: "app", collection: "big", docs: [big] },
          { db: "app", collection: "big", eof: true },
          { db: "", collection: "oplog", docs: [entry] },
          { db: "", collection: "oplog", eof: true },
        ],
      }),
    );
    expect(
      summary.namespaces.find((ns) => ns.collection === "big")?.maxDocBytes,
    ).toBe(big.length);
    expect(summary.oplog.entries).toBe(1);
  });

  // A renamed oplog section would otherwise be read as user documents and
  // the oplog as empty, which plan §6.1 treats as the T0 fallback (I4).
  const planted = "planted-value-4c1e";
  const eof = (collection: string) => ({
    db: "",
    collection,
    eof: true as const,
  });
  for (const [label, block] of [
    [
      "oplog.rs entries",
      [
        { db: "", collection: "oplog.rs", docs: [oplogEntry(100, 1)] },
        eof("oplog.rs"),
      ],
    ],
    [
      "x documents",
      [{ db: "", collection: "x", docs: [doc(str("v", planted))] }, eof("x")],
    ],
    ["an oplog.rs EOF alone", [eof("oplog.rs")]],
  ] as const) {
    it(`refuses a db "" namespace other than the oplog section (${label})`, async () => {
      const bytes = archiveBytes({
        namespaces: [{ db: "app", collection: "users" }],
        blocks: [{ db: "app", collection: "users", eof: true }, ...block],
      });
      const error = await events(bytes).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(ArchiveError);
      expect(error).toMatchObject({ code: "bad-header" });
      // The code and offset only: no namespace and no payload.
      expect(String((error as Error).message)).toMatch(/^bad-header at \d+$/);
    });
  }

  it("parses namespace metadata as canonical EJSON, keeping numeric types", () => {
    const parsed = parseNamespaceMetadata(
      '{"indexes":[{"v":{"$numberInt":"2"},"key":{"_id":{"$numberInt":"1"}},"expireAfterSeconds":{"$numberLong":"60"}}]}',
    ) as { indexes: { expireAfterSeconds: unknown }[] };
    expect(parsed.indexes[0]?.expireAfterSeconds).toBeInstanceOf(Long);
  });
});

describe("summarizeArchive", () => {
  it("reports counts, sizes and the oplog window", async () => {
    const summary = await summarize(
      sample([
        oplogEntry(100, 1),
        partialTxnEntry(100, 2),
        partialTxnEntry(101, 1),
      ]),
    );
    expect(
      summary.namespaces.map((ns) => [ns.collection, ns.docs, ns.eof]),
    ).toEqual([
      ["users", 2, true],
      ["offers", 1, true],
      ["users_view", 0, false],
      ["oplog", 0, true],
    ]);
    expect(summary.namespaces[0]?.bytes).toBe(userA.length + userB.length);
    expect(summary.oplog).toEqual({
      entries: 3,
      firstTs: { t: 100, i: 1 },
      lastTs: { t: 101, i: 1 },
      applyOpsEntries: 2,
      partialTxnEntries: 2,
    });
  });

  it("counts a committed multi-entry transaction's chunks, not its commit, as partialTxn", async () => {
    const summary = await summarize(
      sample([
        partialTxnEntry(200, 1),
        partialTxnEntry(200, 2),
        commitTxnEntry(200, 3),
      ]),
    );
    expect(summary.oplog).toEqual({
      entries: 3,
      firstTs: { t: 200, i: 1 },
      lastTs: { t: 200, i: 3 },
      applyOpsEntries: 3,
      partialTxnEntries: 2,
    });
  });

  it("an empty oplog gives no timestamps, never a fabricated one", async () => {
    const summary = await summarize(sample([]));
    expect(summary.oplog).toEqual({
      entries: 0,
      firstTs: null,
      lastTs: null,
      applyOpsEntries: 0,
      partialTxnEntries: 0,
    });
  });

  it("refuses oplog timestamps that do not strictly increase", async () => {
    await expect(
      summarize(sample([oplogEntry(100, 2), oplogEntry(100, 1)])),
    ).rejects.toMatchObject({
      code: "oplog-not-monotonic",
    });
    await expect(
      summarize(sample([oplogEntry(100, 1), oplogEntry(100, 1)])),
    ).rejects.toMatchObject({
      code: "oplog-not-monotonic",
    });
  });

  it("reads the full uint32 range of a timestamp", async () => {
    const summary = await summarize(
      sample([oplogEntry(0xffff_fff0, 0xffff_ffff)]),
    );
    expect(summary.oplog.firstTs).toEqual({ t: 0xffff_fff0, i: 0xffff_ffff });
  });
});
