// Value-free summary of an archive: counts, sizes and oplog timestamps only.

import { ArchiveError } from "./format.ts";
import { compareTs, type OplogTs } from "./oplog.ts";
import type { ArchiveEvent, Prelude } from "./read-archive.ts";

export interface NamespaceSummary {
  readonly db: string;
  readonly collection: string;
  readonly type: string;
  docs: number;
  bytes: number;
  maxDocBytes: number;
  eof: boolean;
}

export interface OplogSummary {
  entries: number;
  /** null when the dump saw no writes; never a fabricated timestamp. */
  firstTs: OplogTs | null;
  lastTs: OplogTs | null;
  applyOpsEntries: number;
  partialTxnEntries: number;
}

export interface ArchiveSummary {
  readonly prelude: Prelude;
  readonly namespaces: NamespaceSummary[];
  readonly oplog: OplogSummary;
}

/**
 * Records one oplog timestamp. The first is the earliest and the last is the
 * latest; a timestamp that does not strictly increase is `oplog-not-monotonic`.
 * The census identity uses the same fold, so the two cannot drift.
 */
export function observeOplog(
  oplog: { firstTs: OplogTs | null; lastTs: OplogTs | null },
  ts: OplogTs,
  offset: number,
): void {
  if (oplog.lastTs !== null && compareTs(ts, oplog.lastTs) <= 0) {
    throw new ArchiveError("oplog-not-monotonic", offset);
  }
  oplog.firstTs ??= ts;
  oplog.lastTs = ts;
}

/** Folds every event; throws when oplog timestamps do not strictly increase. */
export async function summarizeArchive(
  events: AsyncIterable<ArchiveEvent>,
): Promise<ArchiveSummary> {
  let prelude: Prelude | null = null;
  const namespaces = new Map<string, NamespaceSummary>();
  const oplog: OplogSummary = {
    entries: 0,
    firstTs: null,
    lastTs: null,
    applyOpsEntries: 0,
    partialTxnEntries: 0,
  };
  const entry = (db: string, collection: string): NamespaceSummary => {
    const name = `${db}.${collection}`;
    let found = namespaces.get(name);
    if (found === undefined) {
      const type =
        prelude?.namespaces.find(
          (ns) => ns.db === db && ns.collection === collection,
        )?.type ?? "collection";
      found = {
        db,
        collection,
        type,
        docs: 0,
        bytes: 0,
        maxDocBytes: 0,
        eof: false,
      };
      namespaces.set(name, found);
    }
    return found;
  };

  for await (const event of events) {
    if (event.kind === "prelude") {
      prelude = event.prelude;
      for (const ns of prelude.namespaces) entry(ns.db, ns.collection);
    } else if (event.kind === "document") {
      const ns = entry(event.db, event.collection);
      ns.docs += 1;
      ns.bytes += event.bytes.length;
      ns.maxDocBytes = Math.max(ns.maxDocBytes, event.bytes.length);
    } else if (event.kind === "oplog") {
      const { ts, applyOps, partialTxn } = event.markers;
      observeOplog(oplog, ts, event.offset);
      oplog.entries += 1;
      if (applyOps) oplog.applyOpsEntries += 1;
      if (partialTxn) oplog.partialTxnEntries += 1;
    } else {
      entry(event.db, event.collection).eof = true;
    }
  }
  if (prelude === null) throw new ArchiveError("truncated", 0);
  return { prelude, namespaces: [...namespaces.values()], oplog };
}
