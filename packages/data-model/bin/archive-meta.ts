// archive-meta: the value-free evidence file for one mongodump archive
// (#3046, plan §6.1). Counts, sizes, versions, namespace names and oplog
// timestamps only; never a document value, field name, index definition or
// collection option.
//
//   node bin/archive-meta.ts <archive.gz | ->
//
// Exit 0 with one line of archive-meta/v1 on stdout, 1 for an invalid archive
// (code and offset only), 2 for a usage error.

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";

import {
  archiveSource,
  ArchiveError,
  readArchive,
  summarizeArchive,
} from "../src/archive/index.ts";

async function* measured(
  input: AsyncIterable<Uint8Array>,
  totals: { bytes: number },
  hash?: ReturnType<typeof createHash>,
): AsyncGenerator<Uint8Array> {
  for await (const chunk of input) {
    totals.bytes += chunk.length;
    hash?.update(chunk);
    yield chunk;
  }
}

export async function archiveMeta(input: AsyncIterable<Uint8Array>) {
  const hash = createHash("sha256");
  const compressed = { bytes: 0 };
  const uncompressed = { bytes: 0 };
  const source = measured(
    archiveSource(measured(input, compressed, hash)),
    uncompressed,
  );
  const summary = await summarizeArchive(readArchive(source));
  return {
    schema: "archive-meta/v1",
    format_version: summary.prelude.formatVersion,
    server_version: summary.prelude.serverVersion,
    tool_version: summary.prelude.toolVersion,
    concurrent_collections: summary.prelude.concurrentCollections,
    bytes_compressed: compressed.bytes,
    bytes_uncompressed: uncompressed.bytes,
    sha256: hash.digest("hex"),
    namespaces: summary.namespaces.map((ns) => ({
      db: ns.db,
      collection: ns.collection,
      type: ns.type,
      docs: ns.docs,
      bytes: ns.bytes,
      max_doc_bytes: ns.maxDocBytes,
      eof: ns.eof,
    })),
    oplog: {
      entries: summary.oplog.entries,
      first_ts: summary.oplog.firstTs,
      last_ts: summary.oplog.lastTs,
      apply_ops_entries: summary.oplog.applyOpsEntries,
      partial_txn_entries: summary.oplog.partialTxnEntries,
    },
  };
}

export async function main(argv: readonly string[]): Promise<number> {
  if (argv.length !== 1) {
    console.error("usage: archive-meta <archive.gz | ->");
    return 2;
  }
  const path = argv[0]!;
  const input = path === "-" ? process.stdin : createReadStream(path);
  try {
    console.log(JSON.stringify(await archiveMeta(input)));
    return 0;
  } catch (error) {
    if (error instanceof ArchiveError) {
      console.error(`archive-meta: invalid archive: ${error.message}`);
      return 1;
    }
    const code = (error as NodeJS.ErrnoException).code;
    console.error(`archive-meta: cannot read input${code ? ` (${code})` : ""}`);
    return 2;
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
