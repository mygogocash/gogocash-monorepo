// The rs0 tier's format observations (test/fixtures/archive-headers.ts) are
// the evidence that settles the reader's UNVERIFIED format rows, so a read
// the reader refused, or bytes that are not one whole archive, must never be
// recorded as a negative observation. Every byte here is synthetic.

import { describe, expect, it } from "vitest";

import { archiveSource, readArchive } from "../../src/archive/index.ts";
import {
  archiveBytes,
  oplogEntry,
  type ArchiveBlock,
} from "../fixtures/archive-writer.ts";
import { formatObservations } from "../fixtures/archive-headers.ts";
import { doc, int32, str } from "../fixtures/raw-bson-writer.ts";

const EMPTY = "app.empty";
const NAMESPACES = [
  { db: "app", collection: "users" },
  { db: "app", collection: "empty" },
];
const planted = "planted-value-9d27";
const users: ArchiveBlock = {
  db: "app",
  collection: "users",
  docs: [doc(int32("_id", 1), str("v", planted))],
};
const eof = (db: string, collection: string): ArchiveBlock => ({
  db,
  collection,
  eof: true,
});
const oplog = (collection: string): ArchiveBlock => ({
  db: "",
  collection,
  docs: [oplogEntry(100, 1, str("v", planted))],
});

async function* once(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
  yield bytes;
}

/** The reader's error code for `bytes`, or null when it reads them whole. */
async function readerError(bytes: Uint8Array): Promise<string | null> {
  try {
    for await (const _event of readArchive(archiveSource(once(bytes))));
    return null;
  } catch (error) {
    return (error as { code?: string }).code ?? "unknown";
  }
}

describe("formatObservations", () => {
  it('records the 8.0.28 layout: the db "" / oplog section and the empty collection\'s EOF', async () => {
    const bytes = archiveBytes({
      namespaces: NAMESPACES,
      blocks: [
        users,
        eof("app", "users"),
        eof("app", "empty"),
        oplog("oplog"),
        eof("", "oplog"),
      ],
    });
    expect(await readerError(bytes)).toBeNull();
    expect(formatObservations(bytes, EMPTY)).toEqual({
      oplog_namespace: { status: "seen", db: "", collection: "oplog" },
      empty_collection_eof: "seen",
    });
  });

  it("records the oplog namespace of a section the reader refuses at its header", async () => {
    const bytes = archiveBytes({
      namespaces: NAMESPACES,
      blocks: [
        users,
        eof("app", "users"),
        eof("app", "empty"),
        oplog("oplog.rs"),
        eof("", "oplog.rs"),
      ],
    });
    expect(await readerError(bytes)).toBe("bad-header");
    expect(formatObservations(bytes, EMPTY)).toEqual({
      oplog_namespace: { status: "seen", db: "", collection: "oplog.rs" },
      empty_collection_eof: "seen",
    });
  });

  it("records an empty collection's EOF that follows the header the reader refuses", async () => {
    const bytes = archiveBytes({
      namespaces: NAMESPACES,
      blocks: [
        users,
        eof("app", "users"),
        oplog("oplog.rs"),
        eof("", "oplog.rs"),
        eof("app", "empty"),
      ],
    });
    expect(await readerError(bytes)).toBe("bad-header");
    expect(formatObservations(bytes, EMPTY)).toEqual({
      oplog_namespace: { status: "seen", db: "", collection: "oplog.rs" },
      empty_collection_eof: "seen",
    });
  });

  it("records an oplog under another database, which the reader would read as documents", () => {
    const bytes = archiveBytes({
      namespaces: [...NAMESPACES, { db: "local", collection: "oplog.rs" }],
      blocks: [
        users,
        eof("app", "users"),
        eof("app", "empty"),
        { db: "local", collection: "oplog.rs", docs: [oplogEntry(100, 1)] },
        eof("local", "oplog.rs"),
      ],
    });
    expect(formatObservations(bytes, EMPTY)).toEqual({
      oplog_namespace: { status: "seen", db: "local", collection: "oplog.rs" },
      empty_collection_eof: "seen",
    });
  });

  it("records absent only after scanning the whole stream", async () => {
    // No oplog section and no EOF for app.empty: the reader fails with
    // missing-eof, and the scan has seen every header.
    const bytes = archiveBytes({
      namespaces: NAMESPACES,
      blocks: [users, eof("app", "users")],
    });
    expect(await readerError(bytes)).toBe("missing-eof");
    expect(formatObservations(bytes, EMPTY)).toEqual({
      oplog_namespace: { status: "absent" },
      empty_collection_eof: "absent",
    });
  });

  it("records unscanned, never absent, when the bytes are not one whole archive", () => {
    const whole = archiveBytes({
      namespaces: NAMESPACES,
      blocks: [
        users,
        eof("app", "users"),
        eof("app", "empty"),
        oplog("oplog"),
        eof("", "oplog"),
      ],
    });
    const unscanned = {
      oplog_namespace: { status: "unscanned" },
      empty_collection_eof: "unscanned",
    };
    // No inflated stream (the gzip assumption failed), a stream cut inside
    // the oplog block, and a wrong magic.
    expect(formatObservations(null, EMPTY)).toEqual(unscanned);
    expect(
      formatObservations(whole.subarray(0, whole.length - 30), EMPTY),
    ).toEqual(unscanned);
    const badMagic = whole.slice();
    badMagic[0] = 0;
    expect(formatObservations(badMagic, EMPTY)).toEqual(unscanned);
  });

  it("is value-free: only namespace names and statuses leave it", () => {
    const bytes = archiveBytes({
      namespaces: NAMESPACES,
      blocks: [
        users,
        eof("app", "users"),
        oplog("oplog.rs"),
        eof("", "oplog.rs"),
        eof("app", "empty"),
      ],
    });
    expect(JSON.stringify(formatObservations(bytes, EMPTY))).not.toContain(
      planted,
    );
  });
});
