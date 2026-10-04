// Scan 10, the writer map (#3029, plan §3), from the committed code
// contracts in packages/db/contracts/code (#3044), the freeze manifest
// (docs/migration/freeze-manifest.json, #3157) and the domains.json splits
// (packages/db/ddl). It feeds G6 and the §9.3 freeze manifest.
//
// "Reachable from", not "writes". Each code contract lists code_refs: the
// schema file whose createForClass defines the model, and every file that
// opens the collection raw, `.collection('literal')` or `.collection(CONST)`
// (rate_limit_hits is reachable only through RATE_LIMIT_HITS_COLLECTION). A
// ref proves that a file names the collection, not that it writes to it, and
// a model injected elsewhere reaches the collection from files no ref lists.
// The section says so in its `basis` label, and the census runbook repeats it.
//
// Boot seeders, R2-deleting jobs and side-effect jobs. The freeze manifest
// classifies the API's writers by `file#Class.method`: lifecycle_hooks (a
// `data-write` hook is a boot seeder), r2_delete_jobs, side_effect_jobs and
// scheduler_sites. Each row is joined to the collections its file reaches:
// by code ref when the file is one of the collection's code-ref files, and by
// schema import when the file value-imports (`import { X } from`, not
// `import type`) the collection's schema file, which is how an injected model
// reaches it. One import hop, relative or `src/` specifiers only, read from
// the source at load. The join is per file, not per method: a row reaches
// every collection its file reaches, and a cron that delegates to a service
// in another file reaches none. Such a row is listed with both lists empty
// and counted in manifest_rows_unjoined, never dropped. `manifest_join`
// labels the rule.
//
// Field groups. A collection that domains.json splits across Postgres
// schemas (users and offers) gets one field_groups row per group: the table's
// own schema (resolveDomain, as the D1 draft resolves it) with the remaining
// top-level fields, and each split group with its listed fields. A reaching
// file belongs to a group when its source names one of the group's fields as
// a whole identifier; a file that names none of the collection's fields may
// touch any group, so it is listed on every row of the collection under
// files_naming_no_field instead. `field_split` labels the rule: a lexical
// match, so a superset of the files that use the field.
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
// strings taken from committed files (file paths, constant symbols, manifest
// keys and side effects, domain and field names), which are code, not data.
// They join the scan's static vocabulary when the module loads; a ref or a
// manifest row that could break the markdown report is refused, and so is a
// manifest row whose source cannot be read.

import { readFileSync, readdirSync } from "node:fs";
import { posix } from "node:path";

import {
  parseDomains,
  resolveDomain,
} from "../../../packages/db/src/ddl/domains.ts";

import { splitNamespace } from "./engine.mjs";

const CODE_CONTRACTS = new URL(
  "../../../packages/db/contracts/code/",
  import.meta.url,
);
const FREEZE_MANIFEST = new URL(
  "../../../docs/migration/freeze-manifest.json",
  import.meta.url,
);
const DOMAINS = new URL(
  "../../../packages/db/ddl/domains.json",
  import.meta.url,
);
const REPO_ROOT = new URL("../../../", import.meta.url);
/** Manifest keys are relative to the API source root. */
const API_SOURCE_ROOT = "apps/api/src/";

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

/** The committed freeze manifest (#3157). */
export function loadFreezeManifest(file = FREEZE_MANIFEST) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/** The committed domains.json, checked as the D1 draft checks it. */
export function loadDomains(file = DOMAINS) {
  return parseDomains(JSON.parse(readFileSync(file, "utf8")));
}

/** A repository file's source, by repository-relative path. */
const readRepoSource = (file) => readFileSync(new URL(file, REPO_ROOT), "utf8");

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

// The freeze manifest join.

/** The manifest roles the map separates out, in report order. */
const ROLES = Object.freeze([
  "boot_seeder",
  "r2_delete_job",
  "scheduler_site",
  "side_effect_job",
]);
/** A manifest key: `<file under apps/api/src>#Class.method`, optionally `@setInterval`. */
const MANIFEST_KEY =
  /^((?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.ts)#[A-Za-z0-9_$]+(?:\.[A-Za-z0-9_$]+)*(?:@[A-Za-z]+)?$/;
const SIDE_EFFECT = /^[a-z][a-z0-9_]*$/;

/** The rows of the manifest the map joins, by key, each with its roles and side effects. */
function manifestRows(manifest) {
  const rows = new Map();
  const add = (key, role, sideEffects = []) => {
    const match =
      typeof key === "string" && SAFE_REF.test(key)
        ? MANIFEST_KEY.exec(key)
        : null;
    if (
      match === null ||
      match[1].split("/").some((part) => part === "." || part === "..")
    ) {
      throw new WriterMapError(
        "WRITER_MAP_MANIFEST_ROW_UNSAFE",
        "a freeze-manifest key is not a plain file#Class.method the report can print",
      );
    }
    if (
      !Array.isArray(sideEffects) ||
      !sideEffects.every((effect) => SIDE_EFFECT.test(effect))
    ) {
      throw new WriterMapError(
        "WRITER_MAP_MANIFEST_ROW_UNSAFE",
        "a freeze-manifest side effect is not a plain label",
      );
    }
    const row = rows.get(key) ?? {
      key,
      file: `${API_SOURCE_ROOT}${match[1]}`,
      roles: new Set(),
      sideEffects: new Set(),
    };
    row.roles.add(role);
    for (const effect of sideEffects)
      if (effect !== "none") row.sideEffects.add(effect);
    rows.set(key, row);
  };
  for (const hook of manifest.lifecycle_hooks ?? []) {
    if (hook.classification === "data-write")
      add(hook.key, "boot_seeder", hook.side_effects);
  }
  for (const key of manifest.r2_delete_jobs ?? []) add(key, "r2_delete_job");
  for (const job of manifest.side_effect_jobs ?? [])
    add(job.key, "side_effect_job", job.side_effects);
  for (const site of manifest.scheduler_sites ?? [])
    add(site.key, "scheduler_site", site.side_effects);
  return [...rows.values()].sort((a, b) => (a.key < b.key ? -1 : 1));
}

/**
 * The repository files a source value-imports, by relative or `src/`
 * specifier: `import { X } from`, `import X from`, `import * as X from` and
 * `export { X } from`, but not `import type` or a list of `type` names only,
 * which TypeScript erases. Each specifier is resolved to `<path>.ts` and
 * `<path>/index.ts`; the caller keeps the candidates it knows.
 */
function valueImports(file, source) {
  const found = [];
  const pattern = /^(?:import|export)\s+([^;'"]*?)\s*from\s*['"]([^'"]+)['"]/gm;
  for (const [, clause, specifier] of source.matchAll(pattern)) {
    if (/^type\s/.test(clause)) continue;
    const named = /^\{([^}]*)\}$/.exec(clause.trim());
    if (named !== null) {
      const names = named[1]
        .split(",")
        .map((name) => name.trim())
        .filter((name) => name !== "");
      if (names.length > 0 && names.every((name) => /^type\s/.test(name)))
        continue;
    }
    let base;
    if (specifier.startsWith("./") || specifier.startsWith("../")) {
      base = posix.normalize(posix.join(posix.dirname(file), specifier));
    } else if (specifier.startsWith("src/")) {
      base = `${API_SOURCE_ROOT}${specifier.slice("src/".length)}`;
    } else {
      continue;
    }
    found.push(base.endsWith(".ts") ? base : `${base}.ts`, `${base}/index.ts`);
  }
  return found;
}

function sourceOf(readSource, file, label) {
  try {
    return readSource(file);
  } catch {
    throw new WriterMapError(
      "WRITER_MAP_SOURCE_UNREADABLE",
      `${label} cannot be read`,
    );
  }
}

/** Each manifest row with the collections its file reaches, by code ref and by schema import. */
function joinManifest(entries, manifest, readSource) {
  const bySchemaFile = new Map();
  const byRefFile = new Map();
  const index = (map, file, collection) => {
    if (!map.has(file)) map.set(file, new Set());
    map.get(file).add(collection);
  };
  for (const entry of entries) {
    for (const file of entry.schemaFiles) {
      index(bySchemaFile, file, entry.collection);
      index(byRefFile, file, entry.collection);
    }
    for (const file of entry.rawFiles) index(byRefFile, file, entry.collection);
  }
  const sources = new Map();
  return manifestRows(manifest).map((row) => {
    if (!sources.has(row.file))
      sources.set(
        row.file,
        sourceOf(readSource, row.file, `the source of ${row.key}`),
      );
    const imported = new Set();
    for (const file of valueImports(row.file, sources.get(row.file))) {
      for (const collection of bySchemaFile.get(file) ?? [])
        imported.add(collection);
    }
    return Object.freeze({
      key: row.key,
      roles: ROLES.filter((role) => row.roles.has(role)),
      side_effects: [...row.sideEffects].sort(),
      collections_by_code_ref: [...(byRefFile.get(row.file) ?? [])].sort(),
      collections_by_schema_import: [...imported].sort(),
    });
  });
}

// Field groups.

const IDENTIFIER_CHAR = /[A-Za-z0-9_$]/;

/** Whether `source` names `field` as a whole identifier or string. */
function names(source, field) {
  for (
    let at = source.indexOf(field);
    at !== -1;
    at = source.indexOf(field, at + 1)
  ) {
    const before = at === 0 ? "" : source[at - 1];
    const after = source[at + field.length] ?? "";
    if (!IDENTIFIER_CHAR.test(before) && !IDENTIFIER_CHAR.test(after))
      return true;
  }
  return false;
}

/** One row per field group of every split collection that has a code contract. */
function fieldGroups(contracts, entries, domains, readSource) {
  const byCollection = new Map(
    contracts.map((contract) => [contract.namespace.collection, contract]),
  );
  const entryOfCollection = new Map(
    entries.map((entry) => [entry.collection, entry]),
  );
  const rows = [];
  for (const collection of Object.keys(domains.splits ?? {}).sort()) {
    const contract = byCollection.get(collection);
    if (contract === undefined) continue;
    const topLevel = new Set(
      contract.paths
        .filter((path) => path.segments.length === 1)
        .map((path) => path.segments[0]),
    );
    const split = Object.entries(domains.splits[collection]);
    const splitFields = new Set(split.flatMap(([, fields]) => fields));
    for (const field of splitFields) {
      if (!topLevel.has(field)) {
        throw new WriterMapError(
          "WRITER_MAP_SPLIT_FIELD_UNKNOWN",
          `a ${collection} split names no top-level field`,
        );
      }
    }
    const groups = [
      [
        resolveDomain(contract, domains),
        [...topLevel].filter((field) => !splitFields.has(field)).sort(),
      ],
      ...split.map(([group, fields]) => [group, [...fields].sort()]),
    ].sort(([a], [b]) => (a < b ? -1 : 1));
    for (const [, fields] of groups) {
      if (!fields.every((field) => SAFE_REF.test(field))) {
        throw new WriterMapError(
          "WRITER_MAP_REF_UNSAFE",
          `a ${collection} field holds a character the report cannot print`,
        );
      }
    }
    const entry = entryOfCollection.get(collection);
    const files = sortedUnique([...entry.schemaFiles, ...entry.rawFiles]);
    const naming = new Map(groups.map(([group]) => [group, []]));
    const namingNone = [];
    for (const file of files) {
      const source = sourceOf(
        readSource,
        file,
        `a code-ref file of ${collection}`,
      );
      const hit = groups.filter(([, fields]) =>
        fields.some((field) => names(source, field)),
      );
      if (hit.length === 0) namingNone.push(file);
      for (const [group] of hit) naming.get(group).push(file);
    }
    for (const [group, fields] of groups) {
      rows.push(
        Object.freeze({
          collection,
          group,
          fields,
          files_naming_a_field: naming.get(group),
          files_naming_no_field: [...namingNone],
        }),
      );
    }
  }
  return rows;
}

/**
 * The writer-map scan over a given list of code contracts. `options` replaces
 * the freeze manifest, the domains and the source reader (a repository-
 * relative path to its text) for tests; by default they are the committed
 * files.
 */
export function writerMapScanFor(
  contracts,
  {
    manifest = loadFreezeManifest(),
    domains = loadDomains(),
    readSource = readRepoSource,
  } = {},
) {
  const entries = contracts
    .map(entryOf)
    .sort((a, b) => (a.collection < b.collection ? -1 : 1));
  const byCollection = new Map(
    entries.map((entry) => [entry.collection, entry]),
  );
  const rows = joinManifest(entries, manifest, readSource);
  const groups = fieldGroups(contracts, entries, domains, readSource);
  // Per collection, the manifest keys that reach it under each role.
  const roleKeys = new Map(
    entries.map((entry) => [
      entry.collection,
      new Map(ROLES.map((role) => [role, []])),
    ]),
  );
  for (const row of rows) {
    for (const collection of new Set([
      ...row.collections_by_code_ref,
      ...row.collections_by_schema_import,
    ])) {
      for (const role of row.roles)
        roleKeys.get(collection).get(role).push(row.key);
    }
  }
  const labels = new Set();
  for (const entry of entries) {
    for (const text of [
      ...entry.schemaFiles,
      ...entry.rawFiles,
      ...entry.constantSymbols,
    ])
      labels.add(text);
    labels.add(entry.collection);
  }
  for (const row of rows) {
    labels.add(row.key);
    for (const effect of row.side_effects) labels.add(effect);
  }
  for (const group of groups) {
    labels.add(group.group);
    for (const field of group.fields) labels.add(field);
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
      "boot_seeders",
      "r2_delete_jobs",
      "side_effect_jobs",
      "scheduler_sites",
      "manifest_join",
      "code-ref-or-schema-import",
      "manifest_rows",
      "manifest_rows_unjoined",
      "key",
      "roles",
      ...ROLES,
      "side_effects",
      "collections_by_code_ref",
      "collections_by_schema_import",
      "field_split",
      "file-names-a-field",
      "field_groups",
      "group",
      "fields",
      "files_naming_a_field",
      "files_naming_no_field",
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
              boot_seeders: [
                ...roleKeys.get(entry.collection).get("boot_seeder"),
              ],
              r2_delete_jobs: [
                ...roleKeys.get(entry.collection).get("r2_delete_job"),
              ],
              side_effect_jobs: [
                ...roleKeys.get(entry.collection).get("side_effect_job"),
              ],
              scheduler_sites: [
                ...roleKeys.get(entry.collection).get("scheduler_site"),
              ],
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
            manifest_join: "code-ref-or-schema-import",
            manifest_rows_unjoined: rows.filter(
              (row) =>
                row.collections_by_code_ref.length === 0 &&
                row.collections_by_schema_import.length === 0,
            ).length,
            manifest_rows: rows.map((row) => ({
              ...row,
              roles: [...row.roles],
              side_effects: [...row.side_effects],
              collections_by_code_ref: [...row.collections_by_code_ref],
              collections_by_schema_import: [
                ...row.collections_by_schema_import,
              ],
            })),
            field_split: "file-names-a-field",
            field_groups: groups.map((group) => ({
              ...group,
              fields: [...group.fields],
              files_naming_a_field: [...group.files_naming_a_field],
              files_naming_no_field: [...group.files_naming_no_field],
            })),
          };
        },
      };
    },
  });
}

/** Scan 10 over the committed code contracts. */
export const writerMapScan = writerMapScanFor(loadCodeContracts());
