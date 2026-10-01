import { describe, expect, it } from "vitest";

import {
  archiveSource,
  ArchiveError,
  readArchive,
} from "../../src/archive/index.ts";
import {
  archiveBytes,
  blockBytes,
  gzip,
  int32le,
  preludeBytes,
  stream,
  TERMINATOR,
} from "../fixtures/archive-writer";
import { concat, doc, str } from "../fixtures/raw-bson-writer";

const CANARY = "canary-value-7f3a";
const NAMESPACES = [{ db: "app", collection: "users" }];
const secret = doc(str("email", CANARY));
const good = archiveBytes({
  namespaces: NAMESPACES,
  blocks: [
    { db: "app", collection: "users", docs: [secret] },
    { db: "app", collection: "users", eof: true },
  ],
});

async function drain(bytes: Uint8Array): Promise<void> {
  for await (const _ of readArchive(archiveSource(stream(bytes, 5)))) void _;
}

async function failure(bytes: Uint8Array): Promise<ArchiveError> {
  try {
    await drain(bytes);
  } catch (error) {
    expect(error).toBeInstanceOf(ArchiveError);
    expect(String((error as Error).message)).not.toContain(CANARY);
    return error as ArchiveError;
  }
  throw new Error("expected the archive to be rejected");
}

describe("integrity: the reader fails loudly and never skips", () => {
  it("accepts the well-formed archive", async () => {
    await expect(drain(good)).resolves.toBeUndefined();
  });

  it("rejects a wrong magic number", async () => {
    const bytes = good.slice();
    bytes[0] = 0x00;
    expect((await failure(bytes)).code).toBe("bad-magic");
  });

  it("rejects a stream that ends inside a frame", async () => {
    expect((await failure(good.subarray(0, good.length - 10))).code).toBe(
      "truncated",
    );
  });

  it("rejects a block whose terminator never comes", async () => {
    const header = blockBytes({
      db: "app",
      collection: "users",
      docs: [secret],
    });
    const bytes = concat(
      preludeBytes({ namespaces: NAMESPACES }),
      header.subarray(0, header.length - 4),
    );
    expect((await failure(bytes)).code).toBe("truncated");
  });

  it("rejects a namespace that never reaches its EOF", async () => {
    const bytes = archiveBytes({
      namespaces: NAMESPACES,
      blocks: [{ db: "app", collection: "users", docs: [secret] }],
    });
    const error = await failure(bytes);
    expect(error.code).toBe("missing-eof");
    expect(error.namespace).toBe("app.users");
  });

  it("rejects data after a namespace's EOF", async () => {
    const bytes = archiveBytes({
      namespaces: NAMESPACES,
      blocks: [
        { db: "app", collection: "users", eof: true },
        { db: "app", collection: "users", docs: [secret] },
      ],
    });
    expect((await failure(bytes)).code).toBe("data-after-eof");
  });

  it("rejects a document length below the BSON minimum", async () => {
    const header = blockBytes({ db: "app", collection: "users", docs: [] });
    const bytes = concat(
      preludeBytes({ namespaces: NAMESPACES }),
      header.subarray(0, header.length - 4),
      int32le(4),
      new Uint8Array(8),
    );
    expect((await failure(bytes)).code).toBe("bad-length");
  });

  it("rejects a frame larger than the server's BSON limit before reading it", async () => {
    const header = blockBytes({ db: "app", collection: "users", docs: [] });
    const bytes = concat(
      preludeBytes({ namespaces: NAMESPACES }),
      header.subarray(0, header.length - 4),
      int32le(16 * 1024 * 1024 + 16 * 1024 + 1),
    );
    expect((await failure(bytes)).code).toBe("frame-too-large");
  });

  it("rejects a document whose last byte is not NUL", async () => {
    const bad = secret.slice();
    bad[bad.length - 1] = 0x01;
    const bytes = archiveBytes({
      namespaces: NAMESPACES,
      blocks: [
        { db: "app", collection: "users", docs: [bad] },
        { db: "app", collection: "users", eof: true },
      ],
    });
    expect((await failure(bytes)).code).toBe("missing-terminator");
  });

  it("rejects a terminator where a block header belongs", async () => {
    expect((await failure(concat(good, TERMINATOR))).code).toBe(
      "terminator-without-header",
    );
  });

  it("rejects a truncated gzip stream", async () => {
    const zipped = gzip(good);
    const error = await failure(zipped.subarray(0, zipped.length - 12));
    expect(["gzip", "truncated"]).toContain(error.code);
  });
});
