// The census engine (#3029, plan §3): the shared module contract every scan
// builds on.
//
//   createCensus({ runKey, scans, options }) -> { namespace, push, finish }
//
// census.mjs feeds it the archive prelude's namespace metadata, then raw
// documents in stream order. For each document the engine checks it with the
// data-model validator (a malformed document is counted by error code and
// never walked), walks it once in post-order, hands every element to every
// scan's visit(), then calls each scan's document(). finish() closes the
// path registry, collects one section per scan, checks the whole result with
// assertValueFree and returns it.
//
// Path registry. A segment is fixed as it is first met, by one of two rules.
//
// A collection whose committed code contract (packages/db/contracts/code,
// matched by collection name in any database) declares paths is reported
// through that contract: a name is printed only when the contract declares
// it at that parent path, and every other name becomes `<key:undeclared>`.
// Schema-like is not enough, because handles, short referral codes and
// domains used as keys read like schema. The children of a path the contract
// declares Mixed (Mongoose Mixed, Object, Map or a TS Record all generate
// "mixed"), or as an object with no declared fields, are `<map>` whatever
// their number. Undeclared names count towards MAP_THRESHOLD and declared
// ones never do, so users (61 declared top-level fields), withdraws (72) and
// offers (113) keep their columns while more than MAP_THRESHOLD distinct
// undeclared names at one level, top level included, become `<map>`.
//
// Every other namespace (no contract, or a raw-only contract with no paths)
// falls back to value-like normalisation (walker.mjs normalizeSegment): a
// nested level that reaches more than MAP_THRESHOLD distinct keys becomes
// `<map>`, and the top level is exempt because no contract says which of its
// names are columns. Nothing that fails normalisation is ever printed.
//
// Both rules decide `<map>` across documents too: once a level passes the
// threshold, later names are `<map>` at walk time and, at finish, every
// earlier undeclared or fallback child of that level is folded into `<map>`
// (declared names stay); scans call ctx.finalPath() in finish() and merge
// what lands on the same path. Memory stays bounded: a level remembers at
// most MAP_THRESHOLD + 1 distinct keys.
//
// Documents in the system databases (admin, config, local) are counted, never
// walked: plan I1 skips them, and admin.system.users holds credential hashes.

import {
  BsonWalkError,
  validateDocument,
} from "../../../packages/data-model/src/bson-walk.ts";

import { readFileSync, readdirSync } from "node:fs";

import { hmacIdsFor } from "./hmac-ids.mjs";
import {
  BASE_VOCABULARY,
  VOCABULARY,
  assertValueFree,
  isReportableNamespace,
} from "./reporter.mjs";
import { CENSUS_SCHEMA } from "./types.mjs";
import {
  ARRAY_SEGMENT,
  MAP_SEGMENT,
  MAP_THRESHOLD,
  UNDECLARED_SEGMENT,
  normalizeSegment,
  pointerOf,
  walkCensusDocument,
} from "./walker.mjs";

const SYSTEM_DATABASES = Object.freeze(["admin", "config", "local"]);

const CODE_CONTRACTS = new URL("../../../packages/db/contracts/code/", import.meta.url);

let committedContracts = null;

/**
 * The committed code contracts, read once. writer-map.mjs has the same
 * loader, but it imports this module, so importing it here would make a
 * cycle.
 */
function committedCodeContracts() {
  committedContracts ??= readdirSync(CODE_CONTRACTS)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => JSON.parse(readFileSync(new URL(name, CODE_CONTRACTS), "utf8")));
  return committedContracts;
}

/**
 * What one code contract declares, as parent pointer -> { names, map }:
 * the names declared directly under that path, and whether its children
 * form a map. Null for a contract with no paths (a raw-only collection),
 * which takes the fallback rules. A declared segment that fails
 * normalisation is never added, so a contract cannot make a value printable.
 */
function declaredTreeOf(contract) {
  const paths = Array.isArray(contract?.paths) ? contract.paths : [];
  const tree = new Map();
  const level = (pointer) => {
    let entry = tree.get(pointer);
    if (entry === undefined) {
      entry = { names: new Set(), map: false, object: false };
      tree.set(pointer, entry);
    }
    return entry;
  };
  for (const path of paths) {
    const segments = path?.segments;
    if (!Array.isArray(segments) || segments.length === 0) continue;
    if (!segments.every((segment) => typeof segment === "string")) continue;
    segments.forEach((segment, k) => {
      if (segment !== ARRAY_SEGMENT && normalizeSegment(segment, 0) === segment) {
        level(pointerOf(segments.slice(0, k))).names.add(segment);
      }
    });
    const types = Array.isArray(path.declared_types) ? path.declared_types : [];
    const own = level(pointerOf(segments));
    if (types.includes("mixed")) own.map = true;
    if (types.includes("object")) own.object = true;
  }
  if (tree.size === 0) return null;
  for (const entry of tree.values()) {
    if (entry.object && entry.names.size === 0) entry.map = true;
  }
  return tree;
}

/** collection -> declared tree, for every contract that declares paths. */
function declaredTreesOf(contracts) {
  const trees = new Map();
  for (const contract of contracts) {
    const collection = contract?.namespace?.collection;
    if (typeof collection !== "string") continue;
    const tree = declaredTreeOf(contract);
    if (tree !== null) trees.set(collection, tree);
  }
  return trees;
}

/** Engine failures carry a fixed code and never a value. */
export class CensusError extends Error {
  constructor(code, detail = "") {
    super(detail === "" ? code : `${code}: ${detail}`);
    this.name = "CensusError";
    this.code = code;
  }
}

export function splitNamespace(ns) {
  const dot = ns.indexOf(".");
  return { db: ns.slice(0, dot), collection: ns.slice(dot + 1) };
}

function assertReportableNamespace(ns) {
  if (!isReportableNamespace(ns)) {
    // The name itself is not echoed: it failed the check that would allow it.
    throw new CensusError(
      "NAMESPACE_NOT_REPORTABLE",
      "a namespace must be <db>.<collection> of plain ASCII names",
    );
  }
}

/** The base vocabulary, every scan id and every scan's declared labels. */
export function vocabularyOf(scans) {
  const vocabulary = new Set(BASE_VOCABULARY);
  for (const scan of scans) {
    vocabulary.add(scan.id);
    for (const label of scan.vocabulary ?? []) vocabulary.add(label);
  }
  return vocabulary;
}

const ROOT = Object.freeze({
  segment: null,
  path: Object.freeze([]),
  pointer: "",
});

/** An in-process key for a stored name; invalid UTF-8 names share one. */
const nameKey = (name) => name ?? "\u0000";

function createPathRegistry(trees) {
  const spaces = new Map();

  function space(ns) {
    let s = spaces.get(ns);
    if (s === undefined) {
      s = {
        declared: trees.get(splitNamespace(ns).collection) ?? null,
        nodes: new Map(),
        parents: new Map(),
        final: null,
      };
      spaces.set(ns, s);
    }
    return s;
  }

  function nodeFor(s, parent, segment) {
    const pointer = `${parent.pointer}/${segment}`;
    let node = s.nodes.get(pointer);
    if (node === undefined) {
      node = Object.freeze({
        segment,
        path: Object.freeze([...parent.path, segment]),
        pointer,
      });
      s.nodes.set(pointer, node);
    }
    return node;
  }

  function levelOf(s, parent) {
    let level = s.parents.get(parent.pointer);
    if (level === undefined) {
      level = { path: parent.path, children: new Set(), map: false };
      s.parents.set(parent.pointer, level);
    }
    return level;
  }

  /** The contract rule: declared names, `<map>` under Mixed, else `<key:undeclared>`. */
  function declaredSegment(s, parent, name) {
    const declared = s.declared.get(parent.pointer);
    if (name !== null && declared?.names.has(name)) return name;
    const level = levelOf(s, parent);
    if (level.map || declared?.map) {
      level.map = true;
      return MAP_SEGMENT;
    }
    const key = nameKey(name);
    if (!level.children.has(key)) {
      if (level.children.size >= MAP_THRESHOLD) {
        level.map = true;
        return MAP_SEGMENT;
      }
      level.children.add(key);
    }
    return UNDECLARED_SEGMENT;
  }

  /** The fallback rule: value-like normalisation and the nested <map> line. */
  function fallbackSegment(s, parent, name, siblings) {
    // The root is exempt: without a contract nothing says which top-level
    // names are columns. Value-like top-level names are still tokens.
    if (parent === ROOT) return normalizeSegment(name, 0);
    const level = levelOf(s, parent);
    if (level.map) return MAP_SEGMENT;
    if (siblings > MAP_THRESHOLD) {
      level.map = true;
      return MAP_SEGMENT;
    }
    const segment = normalizeSegment(name, siblings);
    if (!level.children.has(segment)) {
      if (level.children.size >= MAP_THRESHOLD) {
        level.map = true;
        return MAP_SEGMENT;
      }
      level.children.add(segment);
    }
    return segment;
  }

  function resolver(ns) {
    const s = space(ns);
    return (parent, name, siblings, isArrayItem) => {
      if (isArrayItem) return nodeFor(s, parent, ARRAY_SEGMENT);
      const segment =
        s.declared === null
          ? fallbackSegment(s, parent, name, siblings)
          : declaredSegment(s, parent, name);
      return nodeFor(s, parent, segment);
    };
  }

  /**
   * Folds levels into `<map>` by their union across every spelling of the
   * same final path, shallowest first, so a parent's fate is settled before
   * any child path is rewritten. A declared name and `*` never fold.
   */
  function close() {
    for (const s of spaces.values()) {
      const finals = new Map();
      const keeps = (parentPath, segment) =>
        segment === ARRAY_SEGMENT ||
        (s.declared?.get(pointerOf(parentPath))?.names.has(segment) ?? false);
      const rewrite = (path) => {
        const out = [];
        for (const segment of path) {
          const level = finals.get(pointerOf(out));
          out.push(level?.map && !keeps(out, segment) ? MAP_SEGMENT : segment);
        }
        return out;
      };
      const levels = [...s.parents.values()].sort((a, b) => a.path.length - b.path.length);
      for (const level of levels) {
        const pointer = pointerOf(rewrite(level.path));
        let merged = finals.get(pointer);
        if (merged === undefined) {
          merged = { children: new Set(), map: false };
          finals.set(pointer, merged);
        }
        if (level.map) merged.map = true;
        for (const child of level.children) {
          if (merged.map) break;
          merged.children.add(child);
          if (merged.children.size > MAP_THRESHOLD) merged.map = true;
        }
      }
      s.final = { rewrite, cache: new Map() };
    }
  }

  function finalPath(ns, path) {
    const s = spaces.get(ns);
    if (s === undefined) return path;
    if (s.final === null) {
      throw new CensusError("FINAL_PATH_BEFORE_FINISH", "call finalPath from finish()");
    }
    const key = pointerOf(path);
    let final = s.final.cache.get(key);
    if (final === undefined) {
      final = Object.freeze(s.final.rewrite(path));
      s.final.cache.set(key, final);
    }
    return final;
  }

  return { resolver, close, finalPath };
}

function normalizeMetadata(metadata) {
  const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  return Object.freeze({
    type: typeof metadata?.type === "string" ? metadata.type : "collection",
    options: isObject(metadata?.options) ? metadata.options : {},
    indexes: Array.isArray(metadata?.indexes)
      ? metadata.indexes.filter(isObject)
      : [],
  });
}

/**
 * A census over raw documents. `runKey` is the per-run HMAC key (32 random
 * bytes; see hmac-ids.mjs). `scans` are ScanModules. `options` reach every
 * scan as ctx.options; `skipDatabases` defaults to SYSTEM_DATABASES and
 * `codeContracts` (the code contracts that decide which names are printed)
 * to the committed ones in packages/db/contracts/code. Pass `[]` only to
 * test the fallback rules: without contracts, schema-like data names print.
 */
export function createCensus({ runKey, scans, options = {} }) {
  const hmac = hmacIdsFor(runKey);
  const ids = new Set();
  for (const scan of scans) {
    if (ids.has(scan.id)) throw new CensusError("DUPLICATE_SCAN_ID", "each scan id names one section");
    ids.add(scan.id);
  }
  const vocabulary = vocabularyOf(scans);
  const skipDatabases = Object.freeze([...(options.skipDatabases ?? SYSTEM_DATABASES)]);
  const skip = new Set(skipDatabases);
  const codeContracts = options.codeContracts ?? committedCodeContracts();
  if (!Array.isArray(codeContracts)) {
    throw new CensusError("CODE_CONTRACTS_INVALID", "codeContracts must be an array of code contracts");
  }
  const registry = createPathRegistry(declaredTreesOf(codeContracts));
  const totals = new Map();

  function totalsFor(ns) {
    let t = totals.get(ns);
    if (t === undefined) {
      t = {
        documents: 0,
        bytes: 0,
        maxDocumentBytes: 0,
        walked: 0,
        skipped: 0,
        malformed: 0,
        codes: new Map(),
        hasMetadata: false,
      };
      totals.set(ns, t);
    }
    return t;
  }

  const ctx = Object.freeze({
    hmac,
    normalizeSegment,
    finalPath: (ns, path) => registry.finalPath(ns, path),
    pointer: pointerOf,
    totals(ns) {
      const t = totals.get(ns);
      if (t === undefined) return undefined;
      return Object.freeze({
        documents: t.documents,
        bytes: t.bytes,
        maxDocumentBytes: t.maxDocumentBytes,
        walked: t.walked,
        skipped: t.skipped,
        malformed: t.malformed,
        hasMetadata: t.hasMetadata,
      });
    },
    namespaceNames: () => [...totals.keys()].sort(),
    options: Object.freeze({ ...options, skipDatabases }),
  });

  const instances = scans.map((scan) => ({ scan, instance: scan.create(ctx) }));
  const namespaceHooks = instances.filter((i) => i.instance.namespace).map((i) => i.instance);
  const visitHooks = instances.filter((i) => i.instance.visit).map((i) => i.instance);
  const documentHooks = instances.filter((i) => i.instance.document).map((i) => i.instance);
  let finished = false;

  function assertOpen() {
    if (finished) throw new CensusError("CENSUS_FINISHED", "the census was already finished");
  }

  return {
    /** Registers a namespace from the archive prelude. */
    namespace(ns, metadata) {
      assertOpen();
      assertReportableNamespace(ns);
      totalsFor(ns).hasMetadata = true;
      const normalized = normalizeMetadata(metadata);
      for (const hook of namespaceHooks) hook.namespace(ns, normalized);
    },

    /** Counts, validates and walks one raw document of `ns`. */
    push(ns, raw) {
      assertOpen();
      assertReportableNamespace(ns);
      if (!(raw instanceof Uint8Array)) {
        throw new CensusError("DOCUMENT_NOT_BYTES", "push takes raw BSON bytes");
      }
      const t = totalsFor(ns);
      t.documents += 1;
      t.bytes += raw.length;
      if (raw.length > t.maxDocumentBytes) t.maxDocumentBytes = raw.length;
      if (skip.has(splitNamespace(ns).db)) {
        t.skipped += 1;
        return;
      }
      try {
        validateDocument(raw);
      } catch (error) {
        if (!(error instanceof BsonWalkError)) throw error;
        t.malformed += 1;
        t.codes.set(error.code, (t.codes.get(error.code) ?? 0) + 1);
        return;
      }
      t.walked += 1;
      const walk = walkCensusDocument(raw, {
        root: ROOT,
        child: registry.resolver(ns),
        visit(element) {
          for (const hook of visitHooks) hook.visit(ns, element, element.path);
        },
      });
      const info = Object.freeze({ depth: walk.depth, bytes: raw.length, id: walk.id });
      for (const hook of documentHooks) hook.document(ns, raw, info);
    },

    /** Closes the census and returns the checked, value-free result. */
    finish() {
      assertOpen();
      finished = true;
      registry.close();
      const sections = {};
      for (const { scan, instance } of instances) sections[scan.id] = instance.finish();

      const names = [...totals.keys()].sort();
      const sum = (field) => names.reduce((n, ns) => n + totals.get(ns)[field], 0);
      const blockers = { malformed_documents: sum("malformed") };
      for (const section of Object.values(sections)) {
        const declared = section?.blockers;
        if (declared === null || typeof declared !== "object") continue;
        for (const [name, count] of Object.entries(declared)) {
          if (typeof count === "number") blockers[name] = (blockers[name] ?? 0) + count;
        }
      }
      const result = {
        schema: CENSUS_SCHEMA,
        totals: {
          namespaces: names.length,
          documents: sum("documents"),
          walked_documents: sum("walked"),
          skipped_documents: sum("skipped"),
          malformed_documents: sum("malformed"),
          bytes: sum("bytes"),
        },
        namespaces: names.map((ns) => {
          const t = totals.get(ns);
          return {
            ns,
            documents: t.documents,
            bytes: t.bytes,
            max_document_bytes: t.maxDocumentBytes,
            walked_documents: t.walked,
            skipped_documents: t.skipped,
            malformed_documents: t.malformed,
            malformed: Object.fromEntries([...t.codes.entries()].sort()),
          };
        }),
        blockers: Object.fromEntries(Object.entries(blockers).sort()),
        sections,
      };
      assertValueFree(result, { vocabulary });
      Object.defineProperty(result, VOCABULARY, { value: vocabulary, enumerable: false });
      return result;
    },
  };
}
