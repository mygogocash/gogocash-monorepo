// Scan 10, the writer map (#3029, plan §3), from the committed code
// contracts in packages/db/contracts/code (#3044). It feeds G6 and the §9.3
// freeze manifest.
//
// "Reachable from", not "writes". Each code contract lists code_refs: the
// schema file whose createForClass defines the model, and every file that
// opens the collection raw, `.collection('literal')` or `.collection(CONST)`
// (rate_limit_hits is reachable only through RATE_LIMIT_HITS_COLLECTION). A
// ref proves that a file names the collection, not that it writes to it, and
// a model injected elsewhere reaches the collection from files no ref lists.
// The section says so in its `basis` label, and the census runbook repeats it.
// Boot seeders, R2-deleting jobs and side-effect jobs are not separated out:
// the code contracts do not record them.
//
// Reconciliation. Every namespace the archive holds outside the system
// databases is "code-known" when a code contract names its collection,
// "view" for a view, and "unknown" otherwise; each code collection is
// "observed" in the archive or "code-only". A canary namespace
// (ctx.options.canaryNamespaces, the W0 canary scan) is synthetic and stays
// out of the reconciliation: it is listed as "canary" and counted under
// canary_namespaces only, a count the section has only when canaries are on.
//
// Value-free. The section holds collection names, namespaces, counts and
// strings taken from the committed contracts (file paths, constant symbols),
// which are code, not data. They join the scan's static vocabulary when the
// module loads; a ref that could break the markdown report is refused.

import { readFileSync, readdirSync } from "node:fs";

import { splitNamespace } from "./engine.mjs";

const CODE_CONTRACTS = new URL(
  "../../../packages/db/contracts/code/",
  import.meta.url,
);

/** Printable ASCII without the backtick and pipe the markdown report relies on. */
const SAFE_REF = /^[\x21-\x5f\x61-\x7b\x7d\x7e]+$/;
const CONSTANT = /^[A-Z][A-Z0-9_]*$/;
const RESOLUTIONS = Object.freeze(["explicit", "pluralized"]);

/** Every committed code contract, sorted by collection. */
export function loadCodeContracts(dir = CODE_CONTRACTS) {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(readFileSync(new URL(name, dir), "utf8")))
    .sort((a, b) => (a.namespace.collection < b.namespace.collection ? -1 : 1));
}

class WriterMapError extends Error {
  constructor(code, detail) {
    super(`${code}: ${detail}`);
    this.name = "WriterMapError";
    this.code = code;
  }
}

const sortedUnique = (items) => [...new Set(items)].sort();

function entryOf(contract) {
  const collection = contract.namespace.collection;
  for (const ref of contract.code_refs) {
    if (!SAFE_REF.test(ref.file) || !SAFE_REF.test(ref.symbol)) {
      throw new WriterMapError(
        "WRITER_MAP_REF_UNSAFE",
        `a code ref of ${collection} holds a character the report cannot print`,
      );
    }
  }
  const resolution = contract.options?.collection_resolution;
  if (!RESOLUTIONS.includes(resolution)) {
    throw new WriterMapError("WRITER_MAP_RESOLUTION_UNKNOWN", collection);
  }
  const raw = contract.code_refs.filter((ref) => ref.kind === "raw-collection");
  return Object.freeze({
    collection,
    resolution,
    schemaFiles: sortedUnique(
      contract.code_refs
        .filter((ref) => ref.kind === "createForClass")
        .map((ref) => ref.file),
    ),
    rawFiles: sortedUnique(raw.map((ref) => ref.file)),
    constantSymbols: sortedUnique(
      raw.map((ref) => ref.symbol).filter((symbol) => CONSTANT.test(symbol)),
    ),
  });
}

/** The writer-map scan over a given list of code contracts. */
export function writerMapScanFor(contracts) {
  const entries = contracts
    .map(entryOf)
    .sort((a, b) => (a.collection < b.collection ? -1 : 1));
  const byCollection = new Map(
    entries.map((entry) => [entry.collection, entry]),
  );
  const labels = new Set();
  for (const entry of entries) {
    for (const text of [
      ...entry.schemaFiles,
      ...entry.rawFiles,
      ...entry.constantSymbols,
    ])
      labels.add(text);
  }

  return Object.freeze({
    id: "writer_map",
    vocabulary: Object.freeze([
      "basis",
      "reachable-from-code-refs",
      "collections",
      "status",
      "observed",
      "code-only",
      "code-known",
      "unknown",
      "view",
      "canary",
      "canary_namespaces",
      "resolution",
      ...RESOLUTIONS,
      "reachable_from_schema_files",
      "reachable_from_raw_files",
      "constant_symbols",
      "code_collections",
      "code_known_namespaces",
      "unknown_namespaces",
      "code_only_collections",
      "views",
      ...[...labels].sort(),
    ]),

    create(ctx) {
      const types = new Map();
      return {
        namespace(ns, metadata) {
          types.set(ns, metadata.type);
        },

        finish() {
          const skipped = new Set(ctx.options.skipDatabases ?? []);
          const canary = new Set(ctx.options.canaryNamespaces ?? []);
          const observed = new Map();
          const namespaces = [];
          let known = 0;
          let unknown = 0;
          let views = 0;
          let canaries = 0;
          for (const ns of ctx.namespaceNames()) {
            const { db, collection } = splitNamespace(ns);
            if (skipped.has(db)) continue;
            const documents = ctx.totals(ns)?.documents ?? 0;
            let status;
            if (canary.has(ns)) {
              status = "canary";
              canaries += 1;
            } else if (types.get(ns) === "view") {
              status = "view";
              views += 1;
            } else if (byCollection.has(collection)) {
              status = "code-known";
              known += 1;
              const seen = observed.get(collection) ?? {
                namespaces: 0,
                documents: 0,
              };
              seen.namespaces += 1;
              seen.documents += documents;
              observed.set(collection, seen);
            } else {
              status = "unknown";
              unknown += 1;
            }
            namespaces.push({ ns, status, documents });
          }
          const collections = entries.map((entry) => {
            const seen = observed.get(entry.collection);
            return {
              collection: entry.collection,
              status: seen === undefined ? "code-only" : "observed",
              namespaces: seen?.namespaces ?? 0,
              documents: seen?.documents ?? 0,
              resolution: entry.resolution,
              reachable_from_schema_files: [...entry.schemaFiles],
              reachable_from_raw_files: [...entry.rawFiles],
              constant_symbols: [...entry.constantSymbols],
            };
          });
          return {
            basis: "reachable-from-code-refs",
            code_collections: entries.length,
            code_known_namespaces: known,
            unknown_namespaces: unknown,
            views,
            ...(canary.size > 0 ? { canary_namespaces: canaries } : {}),
            code_only_collections: collections.filter(
              (c) => c.status === "code-only",
            ).length,
            namespaces,
            collections,
          };
        },
      };
    },
  });
}

/** Scan 10 over the committed code contracts. */
export const writerMapScan = writerMapScanFor(loadCodeContracts());
